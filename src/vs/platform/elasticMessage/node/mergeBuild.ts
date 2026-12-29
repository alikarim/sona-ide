/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/


import { execFile } from 'child_process';
import { promisify } from 'util';

export function validBranch(value: unknown): value is string {
	return typeof value === 'string' && /^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/.test(value)
		&& !value.includes('..') && !value.endsWith('.') && value.split('/').every(part => !!part && !part.startsWith('.') && !part.endsWith('.lock'));
}

// '+' is outside the supported branch alphabet. The first marker separates legacy
// records and the last keeps a branch's result distinct from its sub-branches.
export function buildRefs(source: string) {
	return {
		candidate: 'refs/sona/builds/+/' + source + '/+',
		attempt: 'refs/sona/attempts/+/' + source + '/+',
		legacy: 'refs/sona/builds/' + source,
	};
}

/** Local Git reads only. Never use a command or a path from a review message. */
export async function mergeBuild(cwd: string, source: string, target: string): Promise<{ candidate: string; merged: boolean }> {
	if (source === target || ![source, target].every(validBranch)) {
		throw new Error('Invalid branch pair.');
	}
	const git = async (...args: string[]) => (await promisify(execFile)('git', ['--no-replace-objects', ...args], {
		cwd, timeout: 5000, encoding: 'utf8', env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' }
	})).stdout.trim();
	const names = buildRefs(source);
	const current = await git('for-each-ref', '--format=%(refname)', names.candidate);
	const refs = [current === names.candidate ? names.candidate : names.legacy, 'refs/heads/' + source, 'refs/heads/' + target];
	const snapshot = await git('rev-parse', ...refs);
	const [candidate, head, destination] = snapshot.split('\n');
	const [base, incoming, extra] = (await git('show', '-s', '--format=%P', candidate)).split(' ');
	if (extra || incoming !== head || (base !== destination && candidate !== destination) || snapshot !== await git('rev-parse', ...refs)) {
		throw new Error('Branches changed. Build and review again.');
	}
	return { candidate, merged: candidate === destination };
}
