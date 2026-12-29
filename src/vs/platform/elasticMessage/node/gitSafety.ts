// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export function gitEnvironment(): NodeJS.ProcessEnv {
	const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
	return { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '' };
}

export const gitOptions = ['--no-replace-objects', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'submodule.recurse=false', '-c', 'core.attributesFile=/dev/null'];

export async function localGit(cwd: string, ...args: string[]): Promise<string> {
	const { stdout } = await promisify(execFile)('git', [...gitOptions, ...args], {
		cwd, env: gitEnvironment(), encoding: 'utf8', timeout: args[0] === 'worktree' ? 60000 : 5000,
		killSignal: 'SIGKILL', maxBuffer: 1024 * 1024
	});
	return stdout;
}

export function checkFilters(names: string): void {
	if (names.split('\0').some(name => /^filter\..+\.(clean|smudge|process)$/i.test(name))) {
		throw new Error('External Git filters are configured. Use a repository without checkout filters for isolated builds.');
	}
}
