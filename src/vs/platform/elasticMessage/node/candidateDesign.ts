/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'child_process';
import { promisify } from 'util';

// Shared by the review page and the command-line build. Read blobs, without checkout filters or a network fetch.
export async function candidateDesign(cwd: string, commit: string): Promise<Record<string, string>> {
	if (typeof commit !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) { throw new Error('Expected a full candidate commit ID.'); }
	const git = async (...args: string[]) => (await promisify(execFile)('git', ['--no-replace-objects', ...args], {
		cwd, timeout: 5000, maxBuffer: 1024 * 1024, encoding: 'utf8', env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' }
	})).stdout;
	const names = ['sona.models.json', 'sona.data.json', 'sona.mockups.json'];
	const entries = await git('ls-tree', '-z', commit, '--', ...names);
	const result: Record<string, string> = {};
	for (const entry of entries.split('\0').filter(Boolean)) {
		const [metadata, path] = entry.split('\t');
		const [mode, type, oid] = metadata.split(' ');
		if (!names.includes(path) || type !== 'blob' || !['100644', '100755'].includes(mode)) {
			throw new Error('Expected regular design files in the candidate.');
		}
		result[path] = await git('cat-file', 'blob', oid);
	}
	return result;
}
