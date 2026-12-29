// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import './git-modules.mjs';
const { agentWorktree } = await import('../src/vs/platform/elasticMessage/node/agentWorktree.ts');
const { buildRefs, mergeBuild, validBranch } = await import('../src/vs/platform/elasticMessage/node/mergeBuild.ts');

test('missing check option values print usage before touching Git', () => {
	for (const flag of ['--protect', '--verify-with']) {
		assert.throws(() => execFileSync(process.execPath, [join(import.meta.dirname, 'check-merge.mjs'), 'topic', 'main', flag], { stdio: 'pipe' }),
			error => /Error: Usage: node check-merge/.test(error.stderr.toString()));
	}
});

test('agent checkouts stay separate, resume safely and keep a shared repository', async t => {
	const temp = realpathSync(mkdtempSync(join(tmpdir(), 'sona-local-')));
	t.after(() => rmSync(temp, { recursive: true, force: true }));
	const repo = join(temp, 'project');
	mkdirSync(repo);
	const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' }).trim();
	const commit = cwd => {
		git(cwd, 'add', '.');
		git(cwd, '-c', 'user.name=Example', '-c', 'user.email=example@example.org', 'commit', '--no-gpg-sign', '-qm', 'sample');
	};
	git(repo, 'init', '-q', '-b', 'main');
	writeFileSync(join(repo, 'fixture'), 'two tools');
	commit(repo);
	const open = (name, create = true) => agentWorktree(repo, '1234abcd', name, create);
	git(repo, 'config', 'filter.local.smudge', 'cat');
	await assert.rejects(open('filtered'), /filters/);
	git(repo, 'config', '--unset', 'filter.local.smudge');
	const [builder, checker] = await Promise.all([open('builder'), open('checker')]);
	writeFileSync(join(builder, 'feature'), 'ready');
	commit(builder);
	assert.equal(git(checker, 'status', '--porcelain'), '');
	assert.equal(git(repo, 'status', '--porcelain'), '');
	assert.equal(git(checker, 'show', 'sona/1234abcd/builder:feature'), 'ready');
	const saved = process.env.GIT_DIR;
	try {
		process.env.GIT_DIR = join(repo, 'missing');
		assert.equal(await open('builder', false), builder);
		const attempts = await Promise.allSettled([open('builder', false), open('builder', false)]);
		assert.equal(attempts.filter(r => r.status === 'fulfilled').length, 1);
	} finally {
		if (saved === undefined) { delete process.env.GIT_DIR; } else { process.env.GIT_DIR = saved; }
	}
	await assert.rejects(open('builder'), /already exists/);
	await assert.rejects(open('../other'), /Invalid/);
	await assert.rejects(open('missing', false));
	git(checker, 'switch', '-q', '--detach');
	await assert.rejects(open('checker', false));
	const ref = 'refs/sona/builds/+/sona/1234abcd/builder/+';
	const verifier = join(temp, 'verify.mjs');
	const build = () => execFileSync(process.execPath, [join(import.meta.dirname, 'check-merge.mjs'), 'sona/1234abcd/builder', 'main',
		'--protect', 'fixture', '--verify-with', verifier, process.execPath, '-e', "require('fs').writeFileSync('output','ignored')"],
		{ cwd: repo, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_COMMITTER_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.org', GIT_COMMITTER_EMAIL: 'test@example.org' } });
	writeFileSync(verifier, "import {existsSync} from 'node:fs'; if (existsSync('output') || !existsSync('feature')) process.exit(1);");
	build();
	assert.ok(git(repo, 'for-each-ref', ref));
	writeFileSync(verifier, 'process.exit(1)');
	assert.throws(build);
	assert.equal(git(repo, 'for-each-ref', ref), '');
	writeFileSync(verifier, 'process.exit(0)');
	writeFileSync(join(builder, 'fixture'), 'one tool');
	commit(builder);
	assert.throws(build, /Protected input missing or changed/);
	assert.equal(git(repo, 'for-each-ref', ref), '');
	assert.equal(readFileSync(join(repo, 'fixture'), 'utf8'), 'two tools');
	assert.equal(git(repo, 'worktree', 'list').split('\n').length, 3);
});

test('cancelling verification retires both worktrees and the attempt', { skip: process.platform === 'win32' }, async t => {
	const temp = realpathSync(mkdtempSync(join(tmpdir(), 'sona-cancel-')));
	t.after(() => rmSync(temp, { recursive: true, force: true }));
	const cwd = join(temp, 'repo');
	mkdirSync(cwd);
	const env = { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.org', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.org' };
	const run = (program, ...args) => execFileSync(program, args, { cwd, env, stdio: 'pipe', encoding: 'utf8' }).trim();
	const git = (...args) => run('git', '-c', 'core.hooksPath=/dev/null', ...args);
	git('init', '-q', '-b', 'main');
	git('commit', '--allow-empty', '--no-gpg-sign', '-qm', 'base');
	git('switch', '-qc', 'feature');
	git('commit', '--allow-empty', '--no-gpg-sign', '-qm', 'feature');
	const helper = join(import.meta.dirname, 'check-merge.mjs');
	const verifier = join(temp, 'wait.mjs');
	writeFileSync(verifier, "console.log('verifying'); setTimeout(() => {}, 10000);");
	const check = spawn(process.execPath, [helper, 'feature', 'main', '--verify-with', verifier, process.execPath, '-e', '0'], { cwd, env });
	const closed = once(check, 'close');
	let output = '';
	check.stdout.setEncoding('utf8').on('data', chunk => {
		output += chunk;
		if (output.includes('verifying') && !check.killed) {
			check.kill('SIGTERM');
		}
	});
	const [code] = await closed;
	assert.ok(check.killed);
	assert.equal(code, 1);
	assert.equal(git('for-each-ref', 'refs/sona'), '');
	assert.equal(git('worktree', 'list').split('\n').length, 1);
});

test('only the most recently started check may publish a build', t => {
	const temp = realpathSync(mkdtempSync(join(tmpdir(), 'sona-overlap-')));
	t.after(() => rmSync(temp, { recursive: true, force: true }));
	const cwd = join(temp, 'repo');
	mkdirSync(cwd);
	const env = { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.org', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.org' };
	const run = (program, ...args) => execFileSync(program, args, { cwd, env, stdio: 'pipe', encoding: 'utf8' }).trim();
	const git = (...args) => run('git', '-c', 'core.hooksPath=/dev/null', ...args);
	git('init', '-q', '-b', 'main');
	git('commit', '--allow-empty', '--no-gpg-sign', '-qm', 'base');
	git('switch', '-qc', 'feature');
	git('commit', '--allow-empty', '--no-gpg-sign', '-qm', 'feature');
	const helper = join(import.meta.dirname, 'check-merge.mjs');
	const ref = 'refs/sona/builds/+/feature/+';
	// Run a complete second build inside the first check, with no sleeps or scheduling assumptions.
	const overlap = join(temp, 'overlap.mjs');
	writeFileSync(overlap, `
		import { spawnSync } from 'node:child_process';
		import { writeFileSync } from 'node:fs';
		const [helper, repo, outcome, log] = process.argv.slice(2);
		const child = spawnSync(process.execPath, [helper, 'feature', 'main', process.execPath, '-e', 'process.exit(' + outcome + ')'], { cwd: repo, encoding: 'utf8' });
		writeFileSync(log, JSON.stringify({ status: child.status, stdout: child.stdout }));
	`);
	for (const outcome of [1, 0]) {
		const log = join(temp, 'result-' + outcome);
		assert.throws(() => run(process.execPath, helper, 'feature', 'main', process.execPath, overlap, helper, cwd, String(outcome), log), /newer build superseded/);
		const child = JSON.parse(readFileSync(log, 'utf8'));
		assert.equal(child.status, outcome);
		assert.match(child.stdout, /^Checking /);
		assert.equal(git('for-each-ref', '--format=%(objectname)', ref), outcome ? '' : child.stdout.match(/^Checking (\w+)/)[1]);
		assert.equal(git('for-each-ref', 'refs/sona/attempts'), '');
		assert.equal(git('worktree', 'list').split('\n').length, 1);
	}
});

test('branch prefixes coexist with legacy reviews and failed rebuilds retire only their own result', async t => {
	const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'sona-prefix-')));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const run = (program, ...args) => execFileSync(program, args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
	const git = (...args) => run('git', '-c', 'core.hooksPath=/dev/null', ...args);
	git('init', '-q', '-b', 'main');
	git('config', 'user.name', 'Example');
	git('config', 'user.email', 'example@example.invalid');
	git('commit', '--allow-empty', '--no-gpg-sign', '-qm', 'base');
	git('switch', '-qc', 'feature');
	git('commit', '--allow-empty', '--no-gpg-sign', '-qm', 'change');
	const build = (source, code = 0) => run(process.execPath, join(import.meta.dirname, 'check-merge.mjs'), source, 'main', process.execPath, '-e', 'process.exit(' + code + ')');
	for (const [original, renamed] of [['feature', 'feature/next'], ['topic/next', 'topic']]) {
		if (original !== 'feature') { git('branch', '-m', original); }
		const { candidate, legacy } = buildRefs(original);
		build(original);
		const first = await mergeBuild(cwd, original, 'main');
		// Simulate an existing review from before the new layout.
		git('update-ref', legacy, first.candidate);
		git('update-ref', '-d', candidate);
		assert.deepEqual(await mergeBuild(cwd, original, 'main'), first);
		git('branch', '-m', renamed);
		build(renamed);
		const second = await mergeBuild(cwd, renamed, 'main');
		assert.equal(second.merged, false);
		assert.equal(git('rev-parse', legacy), first.candidate);
		git('branch', '-m', original);
		assert.throws(() => build(original, 1));
		await assert.rejects(mergeBuild(cwd, original, 'main'));
		assert.equal(git('rev-parse', buildRefs(renamed).candidate), second.candidate);
		build(original);
		assert.equal((await mergeBuild(cwd, original, 'main')).merged, false);
	}
});

test('release branches allow version dots without accepting invalid or reserved refs', () => {
	for (const name of ['release/1.2', 'feature/next', 'build-5', 'x.2.0']) {
		assert.equal(validBranch(name), true, name);
	}
	for (const name of ['topic//sub', 'topic/', '.hidden', 'topic/.hidden', 'topic..sub', 'a/b.lock', 'topic.', 'a/+/b', '-option']) {
		assert.equal(validBranch(name), false, name);
	}
});
