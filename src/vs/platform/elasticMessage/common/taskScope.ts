// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.

export interface IScopeAudit {
	readonly source: 'shared' | 'worktree' | 'candidate';
	readonly status: 'clean' | 'outside' | 'unavailable' | 'undeclared';
	readonly changed: readonly string[];
	readonly outside: readonly string[];
	readonly total: number;
	readonly truncated: boolean;
}

export interface ITaskCheckout {
	readonly cwd: string;
	readonly head?: string;
	readonly baseline?: string;
	readonly audit: IScopeAudit;
}

export function commitId(value: unknown): value is string {
	return typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
}

export function relativePath(path: unknown): path is string {
	return typeof path === 'string' && path.trim() === path && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\\:*?\[\]]/u.test(path) &&
		path.replace(/\/$/, '').split('/').every(part => !!part && part !== '.' && part !== '..');
}

export const scopePrefix = (p: string) => p.normalize('NFC').toLowerCase().replace(/\/?$/, '/');

export function unavailable(source: IScopeAudit['source']): IScopeAudit {
	return { source, status: 'unavailable', changed: [], outside: [], total: 0, truncated: false };
}

export interface IScopeRequest {
	readonly isolated: boolean;
	readonly paths: readonly string[];
	readonly base?: string;
	readonly candidate?: { source: string; target: string; sha: string };
}

export function validScopeRequest(value: unknown): value is IScopeRequest {
	const v = value as IScopeRequest;
	const c = v?.candidate;
	return !!v && typeof v === 'object' && Object.keys(v).every(k => ['isolated', 'paths', 'base', 'candidate'].includes(k)) &&
		typeof v.isolated === 'boolean' && Array.isArray(v.paths) && v.paths.length <= 10 && v.paths.every(p => relativePath(p) && p.length <= 300) &&
		(v.base === undefined || commitId(v.base)) && (c === undefined || !!c && commitId(c.sha) &&
			[c.source, c.target].every(s => typeof s === 'string' && /^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/.test(s) && !s.includes('..')));
}
