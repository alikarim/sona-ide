// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import type { ICandidateFile } from '../common/elasticMessage.js';
import { localGit } from './gitSafety.js';
import { mergeBuild } from './mergeBuild.js';

const maxFiles = 64;
const maxBlob = 256 * 1024;
const maxTotal = 2 * 1024 * 1024;

/** Compare the tested merge to its first parent. Read objects by ID only.
 * No checkout, filters, replacement objects, external diff or filesystem reads by filename. */
export async function candidateDiff(folder: string, source: string, target: string, commit: string): Promise<ICandidateFile[]> {
	const verify = async () => {
		if ((await mergeBuild(folder, source, target)).candidate !== commit) {
			throw new Error('The tested candidate changed. Check the build again.');
		}
	};
	await verify();
	const git = (...args: string[]) => localGit(folder, ...args);
	const raw = await git('diff-tree', '-r', '--no-commit-id', '--raw', '-z', '--no-abbrev', '--no-renames', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', commit + '^1', commit, '--');
	const fields = raw.split('\0');
	if (fields.pop() !== '' || fields.length % 2 || fields.length > maxFiles * 2) {
		throw new Error('Cannot show the complete file list. Review up to 64 files at a time or inspect the candidate with Git.');
	}
	let remaining = maxTotal;
	const files: ICandidateFile[] = [];
	for (let i = 0; i < fields.length; i += 2) {
		const match = /^:(\d{6}) (\d{6}) ([a-f0-9]{40}|[a-f0-9]{64}) ([a-f0-9]{40}|[a-f0-9]{64}) ([ADMT])$/.exec(fields[i]);
		const path = fields[i + 1];
		if (!match || !path || /[\p{Cc}\p{Cf}\uFFFD]/u.test(path)) {
			throw new Error('A path or change cannot be shown safely. Inspect the candidate with Git.');
		}
		const [, beforeMode, afterMode, oldId, newId, status] = match;
		const entry = { path, status, beforeMode, afterMode };
		if (![beforeMode, afterMode].every(mode => ['100644', '100755', '000000'].includes(mode))) {
			files.push({ ...entry, skipped: 'Link, submodule or special file' });
			continue;
		}
		const read = async (id: string) => {
			if (/^0+$/.test(id)) { return { text: '' }; }
			const bytes = Number(await git('cat-file', '-s', id));
			if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > maxBlob || bytes > remaining) {
				return { skipped: 'File exceeds the review size limit' };
			}
			remaining -= bytes;
			const text = await git('cat-file', 'blob', id);
			if (text.includes('\0') || Buffer.byteLength(text) !== bytes || text.includes('\uFFFD')) {
				return { skipped: 'Binary or unsupported text encoding' };
			}
			return { text };
		};
		const before = await read(oldId);
		const after = before.skipped ? before : await read(newId);
		files.push(after.skipped ? { ...entry, skipped: after.skipped } : { ...entry, before: before.text, after: after.text });
	}
	await verify();
	return files;
}
