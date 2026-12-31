// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
// Run manually inside a trusted repository. The check runs with your permissions.
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import './git-modules.mjs';
const { checkFilters, gitEnvironment, gitOptions } = await import('../src/vs/platform/elasticMessage/node/gitSafety.ts');
const { buildRefs, validBranch } = await import('../src/vs/platform/elasticMessage/node/mergeBuild.ts');
const { candidateDesign } = await import('../src/vs/platform/elasticMessage/node/candidateDesign.ts');
import { validateCandidate } from '../src/vs/workbench/contrib/elasticMessage/browser/design.ts';

const [source, target, ...args] = process.argv.slice(2);
const usage = 'Usage: node check-merge.mjs SOURCE TARGET [--protect FILE] [--verify-with SCRIPT.mjs] COMMAND [ARGS...]';
const protectedFiles = [];
let verifier;
while (args[0] === '--protect' || args[0] === '--verify-with') {
	const flag = args.shift();
	const value = args.shift();
	if (!value || value === '--protect' || value === '--verify-with') {
		throw new Error(usage);
	}
	if (flag === '--protect') {
		protectedFiles.push(value);
	} else {
		verifier = resolve(value);
	}
}
const program = args.shift();
if (!program || source === target || ![source, target].every(validBranch)) {
	throw new Error(usage);
}
const gitInput = (input, ...argv) => execFileSync('git', [...gitOptions, ...argv], { encoding: 'utf8', input, stdio: 'pipe', env: gitEnvironment(), timeout: 60000, maxBuffer: 16 * 1024 * 1024 }).trim();
checkFilters(gitInput(undefined, 'config', '--null', '--name-only', '--list'));
const git = (...argv) => gitInput(undefined, ...argv);
const head = name => git('rev-parse', '--verify', 'refs/heads/' + name);
const from = head(source), base = head(target);
const { candidate: ref, attempt, legacy } = buildRefs(source);
// Starting a check retires both the previous candidate and any earlier writer.
// A unique object distinguishes even two checks of identical commits.
const token = gitInput(randomUUID(), 'hash-object', '-w', '--stdin');
const transaction = (...commands) => gitInput(commands.join('\n') + '\n', 'update-ref', '--stdin');
// Let an interrupted build unwind the same worktree and attempt cleanup as a failed check.
let cancelled;
let worker;
let escalation;
const grouped = process.platform !== 'win32';
function stop(signal) {
	if (worker?.pid) {
		try {
			if (grouped) {
				process.kill(-worker.pid, signal);
			} else {
				worker.kill(signal);
			}
		} catch (error) {
			if (error.code !== 'ESRCH') { throw error; }
		}
	}
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
	process.on(signal, () => {
		cancelled = signal;
		if (worker && !escalation) {
			stop('SIGTERM');
			escalation = setTimeout(() => stop('SIGKILL'), 3000);
		}
	});
}
async function checkpoint() {
	await setImmediate();
	if (cancelled) { throw new Error('Check cancelled by ' + cancelled); }
}
async function check(command, argv, cwd) {
	await checkpoint();
	const env = { ...process.env };
	if (command !== process.execPath) { delete env.ELECTRON_RUN_AS_NODE; }
	worker = spawn(command, argv, { cwd, stdio: 'inherit', detached: grouped, env });
	try {
		const [code, signal] = await once(worker, 'close');
		if (cancelled) { throw new Error('Check cancelled by ' + cancelled); }
		if (code !== 0) { throw new Error('Command failed: ' + command + ' (' + (signal ?? code) + ')'); }
	} finally {
		clearTimeout(escalation);
		escalation = undefined;
		worker = undefined;
	}
}

const temp = mkdtempSync(join(tmpdir(), 'sona-build-'));
const dir = join(temp, 'candidate');
let active = false;
try {
	// Retire only the exact old result. A prefix may instead be a directory of other reviews.
	const old = git('for-each-ref', '--format=%(refname)', legacy).split('\n').includes(legacy);
	transaction(`update ${attempt} ${token}`, `delete ${ref}`, ...(old ? [`delete ${legacy}`] : []));
	active = true;
	git('worktree', 'add', '--quiet', '--detach', dir, base);
	try {
		const run = (...a) => git('-C', dir, ...a);
		run('merge', '--no-ff', '--no-edit', '--no-gpg-sign', '-m', 'Review ' + source + ' into ' + target, from);
		const candidate = run('rev-parse', 'HEAD');
		if (run('show', '-s', '--format=%P', candidate) !== base + ' ' + from) {
			throw new Error('No new merge candidate.');
		}
		console.log('Checking', candidate);
		for (const file of protectedFiles) {
			const path = ':(top,literal)' + file;
			if (!file || !run('ls-tree', '-r', '--name-only', base, '--', path) || run('diff', '--no-renames', '--name-only', base, candidate, '--', path)) {
				throw new Error('Protected input missing or changed: ' + file);
			}
			console.log('Protected', file);
		}
		validateCandidate(await candidateDesign(dir, candidate));
		await check(program, args, dir);
		if (verifier) {
			// A fresh checkout excludes untracked output from the first check.
			const clean = join(temp, 'verification');
			git('worktree', 'add', '--quiet', '--detach', clean, candidate);
			try {
				await check(process.execPath, [verifier, candidate], clean);
				if (git('-C', clean, 'rev-parse', 'HEAD') !== candidate || git('-C', clean, 'status', '--porcelain', '--untracked-files=no')) {
					throw new Error('Verification changed tracked inputs.');
				}
				console.log('Independent check passed', candidate);
			} finally {
				git('worktree', 'remove', '--force', clean);
			}
		}
		if (head(source) !== from || head(target) !== base || run('rev-parse', 'HEAD') !== candidate || run('status', '--porcelain', '--untracked-files=no')) {
			throw new Error('Branches or tracked build inputs changed. Check again.');
		}
		await checkpoint();
		// Check ownership and both branch tips in the same Git transaction as publication.
		try {
			transaction(`delete ${attempt} ${token}`, `verify refs/heads/${source} ${from}`,
				`verify refs/heads/${target} ${base}`, `create ${ref} ${candidate}`);
		} catch (error) {
			if (git('for-each-ref', '--format=%(objectname)', attempt) !== token) {
				throw new Error('A newer build superseded this check. Its result was discarded.');
			}
			throw error;
		}
		active = false;
		console.log('Passed', ref, candidate);
	} finally {
		git('worktree', 'remove', '--force', dir);
	}
} finally {
	if (active) {
		// Another attempt may already have replaced this one. Only retire our own token.
		try { git('update-ref', '-d', attempt, token); } catch { /* superseded */ }
	}
	// A failed git add/remove may leave a nonempty checkout. Preserve the
	// original Git error and leave the path visible for manual recovery.
	try {
		rmdirSync(temp);
	} catch (error) {
		console.warn('Could not remove temporary build directory', temp, error.message);
	}
}
