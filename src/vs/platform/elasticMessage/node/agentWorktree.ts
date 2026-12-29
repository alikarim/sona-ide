// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { execFile } from 'node:child_process';
import { realpath, lstat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { basename, dirname, join } from 'node:path';

/** EM stays in the original project. Only the Codex working directory changes. */
export async function agentWorktree(folder: string, session: string, name: string, create: boolean): Promise<string> {
	if (!/^[a-f0-9]{8}$/.test(session) || !/^[a-z][a-z0-9-]{0,31}$/.test(name)) {
		throw new Error('Invalid worktree identity.');
	}
	const root = await realpath(folder);
	const git = async (cwd: string, ...args: string[]) => (await promisify(execFile)('git',
		['--no-replace-objects', '-c', 'core.hooksPath=/dev/null', ...args],
		{ cwd, encoding: 'utf8', env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' } })).stdout.trimEnd();
	if (await realpath(await git(root, 'rev-parse', '--show-toplevel')) !== root) {
		throw new Error('Select the root of the Git repository for an isolated checkout.');
	}
	const branch = 'sona/' + session + '/' + name;
	const path = join(dirname(root), basename(root) + '-sona-' + session + '-' + name);
	if (path.includes('${')) { throw new Error('Unsupported worktree path.'); }
	if (create) {
		if (await lstat(path).catch(error => { if (error.code !== 'ENOENT') { throw error; } return undefined; })) {
			throw new Error('Worktree path already exists: ' + path);
		}
		await git(root, 'worktree', 'add', '-b', branch, path, 'HEAD');
	}
	const common = async (cwd: string) => realpath(await git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'));
	if (await realpath(path) !== path || await realpath(await git(path, 'rev-parse', '--show-toplevel')) !== path ||
		await common(path) !== await common(root) || await git(path, 'symbolic-ref', 'HEAD') !== 'refs/heads/' + branch) {
		throw new Error('Restore the original worktree and branch before resuming ' + name + '.');
	}
	return path;
}
