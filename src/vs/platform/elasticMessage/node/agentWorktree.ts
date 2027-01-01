// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { SESSION_ID } from '../common/sessionId.js';
import { realpath, lstat } from 'node:fs/promises';
import { checkFilters, localGit } from './gitSafety.js';
import { basename, dirname, join, sep } from 'node:path';

const active = new Set<string>();
const agentName = /^[a-z][a-z0-9-]{0,31}$/;
const common = async (cwd: string) => realpath((await localGit(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir')).trimEnd());
const checkoutPath = (root: string, session: string, name: string) => join(dirname(root), basename(root) + '-sona-' + session + '-' + name);

/** EM stays in the original project. Only the host working directory changes. */
export async function agentWorktree(folder: string, session: string, name: string, create: boolean, expectedHead?: string): Promise<string> {
	if (!SESSION_ID.test(session) || !agentName.test(name)) {
		throw new Error('Invalid worktree identity.');
	}
	const root = await realpath(folder);
	const key = JSON.stringify([root, session, name]);
	if (active.has(key)) { throw new Error('Worktree operation already running.'); }
	active.add(key);
	try {
		return await checkout(root, session, name, create, expectedHead);
	} finally {
		active.delete(key);
	}
}

async function checkout(root: string, session: string, name: string, create: boolean, expectedHead?: string): Promise<string> {
	const git = async (cwd: string, ...args: string[]) => (await localGit(cwd, ...args)).trimEnd();
	if (await realpath(await git(root, 'rev-parse', '--show-toplevel')) !== root) {
		throw new Error('Select the root of the Git repository for an isolated checkout.');
	}
	const branch = 'sona/' + session + '/' + name;
	const path = checkoutPath(root, session, name);
	if (path.includes('${')) { throw new Error('Unsupported worktree path.'); }
	if (create) {
		if (await lstat(path).catch(error => { if (error.code !== 'ENOENT') { throw error; } return undefined; })) {
			throw new Error('Worktree path already exists: ' + path);
		}
		checkFilters(await git(root, 'config', '--null', '--name-only', '--list'));
		if (expectedHead && (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(expectedHead) || await git(root, 'rev-parse', 'HEAD') !== expectedHead)) {
			throw new Error('The project HEAD changed. Review the Team again.');
		}
		await git(root, 'worktree', 'add', '-b', branch, '--', path, expectedHead ?? 'HEAD');
	}
	if (await realpath(path) !== path || await realpath(await git(path, 'rev-parse', '--show-toplevel')) !== path ||
		await common(path) !== await common(root) || await git(path, 'symbolic-ref', 'HEAD') !== 'refs/heads/' + branch) {
		throw new Error('Restore the original worktree and branch before resuming ' + name + '.');
	}
	return path;
}

/** Only consider a session sibling when a listener actually uses it. A directory
 * match remains an inference, even when Git confirms the checkout and branch. */
export async function listenerWorktrees(session: string, folders: readonly string[], agents: readonly { name: string; project: string }[], dirs?: ReadonlyMap<number, string>): Promise<string[]> {
	if (!SESSION_ID.test(session) || !dirs?.size || !agents.length) { return []; }
	const paths = [...dirs.values()].filter(dir => dir.includes('-sona-' + session + '-'));
	if (!paths.length) { return []; }
	const trees: string[] = [];
	for (const folder of new Set(folders)) {
		try {
			const root = await realpath(folder);
			const candidates = agents.filter(a => a.project === root && agentName.test(a.name)).filter(a => {
				const tree = checkoutPath(root, session, a.name);
				return paths.some(dir => dir === tree || dir.startsWith(tree + sep));
			});
			if (!candidates.length) { continue; }
			const repository = await common(root);
			const records = (await localGit(root, 'worktree', 'list', '--porcelain', '-z')).split('\0\0').map(record => record.split('\0'));
			for (const { name } of candidates) {
				const path = checkoutPath(root, session, name);
				const branch = 'branch refs/heads/sona/' + session + '/' + name;
				if (!records.some(fields => fields[0] === 'worktree ' + path && fields.includes(branch))) { continue; }
				// Git can still list a deleted or replaced checkout until the next prune.
				if (await realpath(path).catch(() => undefined) === path &&
					(await lstat(join(path, '.git')).catch(() => undefined))?.isFile() &&
					await common(path).catch(() => undefined) === repository) {
					trees.push(path);
				}
			}
		} catch { /* A missing project or unavailable Git must not suppress the ordinary process scan. */ }
	}
	return trees;
}

/** Removal keeps the branch. Git also gets a final opportunity to refuse dirty or locked trees. */
export async function inspectWorktree(folder: string, session: string, name: string, removeHead?: string, canRemove?: () => Promise<boolean>) {
	if (!SESSION_ID.test(session) || !agentName.test(name)) { throw new Error('Invalid worktree identity.'); }
	const root = await realpath(folder);
	const key = JSON.stringify([root, session, name]);
	if (active.has(key)) { throw new Error('Worktree operation already running.'); }
	active.add(key);
	try {
		const path = await checkout(root, session, name, false);
		checkFilters(await localGit(path, 'config', '--null', '--name-only', '--list'));
		const head = (await localGit(path, 'rev-parse', 'HEAD')).trim();
		const dirty = await localGit(path, 'status', '--porcelain=v1', '--untracked-files=all', '--ignored', '--ignore-submodules=none');
		const ahead = (await localGit(root, 'rev-list', '--count', 'HEAD..' + head)).trim();
		const reason = dirty ? 'Local, untracked or ignored files remain.' : ahead !== '0' ? 'Commits are missing from the project HEAD.' : '';
		if (removeHead !== undefined) {
			if (reason || removeHead !== head || !await canRemove?.()) { throw new Error(reason || 'Worktree or agent changed. Check again.'); }
			if (await checkout(root, session, name, false) !== path || (await localGit(path, 'rev-parse', 'HEAD')).trim() !== head) {
				throw new Error('Checkout changed during removal.');
			}
			await localGit(root, 'worktree', 'remove', '--', path);
		}
		return { path, head, reason };
	} finally {
		active.delete(key);
	}
}

/** Read-only launch check. Use the same root, branch and sibling convention as checkout(). */
export async function teamBase(folder: string, session: string, isolated: readonly { name: string; prepared: boolean }[]) {
	if (!SESSION_ID.test(session) || isolated.some(m => !agentName.test(m.name))) { throw new Error('Invalid Team checkout identity.'); }
	const root = await realpath(folder);
	if (!isolated.length) { return { branch: '', head: '' }; }
	if (await realpath((await localGit(root, 'rev-parse', '--show-toplevel')).trimEnd()) !== root) {
		throw new Error('Choose the root of the Git repository.');
	}
	checkFilters(await localGit(root, 'config', '--null', '--name-only', '--list'));
	const head = (await localGit(root, 'rev-parse', '--verify', 'HEAD^{commit}')).trim();
	const branch = (await localGit(root, 'branch', '--show-current')).trim();
	const branches = new Set((await localGit(root, 'for-each-ref', '--format=%(refname)', 'refs/heads/sona/' + session + '/')).trim().split('\n'));
	for (const m of isolated) {
		const path = checkoutPath(root, session, m.name);
		if (m.prepared) {
			await checkout(root, session, m.name, false);
		} else if (path.includes('${') || branches.has('refs/heads/sona/' + session + '/' + m.name) ||
			await lstat(path).catch(error => { if (error.code !== 'ENOENT') { throw error; } return undefined; })) {
			throw new Error('Check the reserved branch and worktree path for @' + m.name + '.');
		}
	}
	return { branch, head };
}
