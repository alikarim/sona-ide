// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { realpath } from 'fs/promises';
import { commitId, IScopeAudit, IScopeRequest, ITaskCheckout, unavailable, validScopeRequest } from '../common/taskScope.js';
import { agentWorktree } from './agentWorktree.js';
import { checkFilters, localGit } from './gitSafety.js';
import { mergeBuild } from './mergeBuild.js';

function summarize(source: IScopeAudit['source'], paths: readonly string[], lists: string[]): IScopeAudit {
	const files = new Set<string>();
	for (const raw of lists) {
		if (!raw) { continue; }
		const names = raw.split('\0');
		if (names.pop() !== '') { return unavailable(source); }
		for (const name of names) {
			if (!name.trim() || name.length > 1024 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\uFFFD]/u.test(name)) { return unavailable(source); }
			files.add(name);
		}
	}
	// Match Git paths exactly. Concurrent assignment warnings separately fold case for safety.
	const literal = (path: string) => path.normalize('NFC').replace(/\/?$/, '/');
	const prefixes = paths.map(literal);
	const outside: string[] = [], inside: string[] = [];
	for (const file of [...files].sort()) {
		const key = literal(file);
		(prefixes.length && !prefixes.some(p => key.startsWith(p)) ? outside : inside).push(file);
	}
	// Prioritize exceptions even when the full list cannot be persisted.
	return { source, status: !paths.length ? 'undeclared' : outside.length ? 'outside' : 'clean',
		total: files.size, truncated: files.size > 200, changed: [...outside, ...inside].slice(0, 200), outside: outside.slice(0, 200) };
}

/** Never accept a checkout path from the renderer. Read names only, with no rename collapsing or external filters. */
export async function taskCheckout(folder: string, session: string, name: string, req: IScopeRequest): Promise<ITaskCheckout> {
	if (!validScopeRequest(req)) { throw new Error('Invalid verification scope.'); }
	const cwd = req.isolated ? await agentWorktree(folder, session, name, false) : await realpath(folder);
	const source = req.candidate ? 'candidate' : req.isolated ? 'worktree' : 'shared';
	const git = (...args: string[]) => localGit(cwd, ...args);
	const diff = (...args: string[]) => git('diff', '--name-only', '-z', '--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', ...args, '--');
	try {
		if (await realpath((await git('rev-parse', '--show-toplevel')).trimEnd()) !== cwd) { throw new Error(); }
		const c = req.candidate;
		if (c) {
			const current = async () => (await mergeBuild(folder, c.source, c.target)).candidate === c.sha;
			if (!await current()) { throw new Error(); }
			const baseline = (await git('rev-parse', c.sha + '^1')).trim();
			const audit = summarize(source, req.paths, [await diff(baseline, c.sha)]);
			if (!await current()) { throw new Error(); }
			return { cwd, head: c.sha, baseline, audit };
		}
		const head = (await git('rev-parse', 'HEAD')).trim();
		if (!commitId(head)) { throw new Error(); }
		if (!req.base) { return { cwd, head, audit: unavailable(source) }; }
		checkFilters(await git('config', '--null', '--name-only', '--list'));
		const lists = await Promise.all([diff(req.base, head), diff('--cached', head), diff(), git('ls-files', '-z', '--others', '--exclude-standard', '--')]);
		if ((await git('rev-parse', 'HEAD')).trim() !== head) { throw new Error(); }
		return { cwd, head, baseline: req.base, audit: summarize(source, req.paths, lists) };
	} catch {
		return { cwd, audit: unavailable(source) };
	}
}
