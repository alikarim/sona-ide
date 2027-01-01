// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { fields } from './teamSchema.js';

/** The editor uses local check IDs. Adopted task links include the document and version. */
export interface TaskContract {
	readonly preconditions?: readonly string[];
	readonly writeScope?: readonly string[];
	readonly invariants?: readonly string[];
	readonly deliverables?: readonly string[];
	readonly checks?: readonly string[];
}

export interface IVerificationCheck {
	readonly id: string;
	readonly title: string;
	readonly method: string;
	readonly expectedEvidence: string;
	readonly requirements: readonly string[];
	readonly invariants: readonly string[];
	readonly kind?: 'test' | 'review' | 'inspection' | 'command';
}

export type EditableCheck = { -readonly [K in keyof IVerificationCheck]: IVerificationCheck[K] extends readonly string[] ? string[] : IVerificationCheck[K] };

export const checkKinds = ['test', 'review', 'inspection', 'command'] as const;
export const contractLabels = {
	preconditions: 'Preconditions', writeScope: 'Write scope (advisory)', invariants: 'Invariants', deliverables: 'Deliverables'
};
export const contractKeys = ['preconditions', 'writeScope', 'invariants', 'deliverables'] as const;

export const line = (value: unknown, limit = 4000): value is string =>
	typeof value === 'string' && value.length <= limit && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
const item = (value: unknown) => line(value, 300) && !!value.trim();
const items = (value: unknown) => Array.isArray(value) && value.length <= 10 && value.every(item) && new Set(value).size === value.length;

export const contractShape = { preconditions: items, writeScope: items, invariants: items, deliverables: items, checks: items };
export const verificationShape = fields({
	id: item, title: v => line(v, 300), method: v => line(v, 300), expectedEvidence: v => line(v, 300),
	requirements: items, invariants: items
}, { kind: v => checkKinds.some(kind => v === kind) });

export function blankCheck(number: number, requirements: string[] = []): EditableCheck {
	return { id: 'V-' + String(number).padStart(3, '0'), title: '', method: '', expectedEvidence: '', requirements, invariants: [] };
}

export function validateVerification(checks: readonly IVerificationCheck[], requirements: ReadonlySet<string>): void {
	if (!Array.isArray(checks) || checks.length > 100 || !checks.every(verificationShape)) {
		throw new Error('Check each verification entry. Use up to 100 checks, 300 characters per field and 10 distinct entries per list.');
	}
	const ids = new Set<string>();
	const covered = new Set<string>();
	for (const c of checks) {
		if (!/^V-\d{3}$/.test(c.id) || c.id === 'V-000' || ids.has(c.id)) { throw new Error('Use distinct verification IDs from V-001 to V-999.'); }
		ids.add(c.id);
		if (![c.title, c.method, c.expectedEvidence].every(item)) { throw new Error('Complete the title, method and expected evidence for ' + c.id + '.'); }
		if (!c.requirements.length || c.requirements.some((id: string) => !requirements.has(id))) { throw new Error('Choose valid requirements for ' + c.id + '.'); }
		for (const id of c.requirements) { covered.add(id); }
	}
	for (const id of requirements) {
		if (!covered.has(id)) { throw new Error('Add a verification check for ' + id + '.'); }
	}
}

/** Literal repo-relative files or directory prefixes, without glob interpretation. */
function relative(path: string): boolean {
	return path.trim() === path && !/[\\:*?\[\]]/.test(path) &&
		path.replace(/\/$/, '').split('/').every(part => !!part && part !== '.' && part !== '..');
}

export function checkContract(task: TaskContract) {
	for (const key of [...contractKeys, 'checks'] as const) {
		if (task[key] !== undefined && !items(task[key])) {
			throw new Error('Use at most 10 distinct single-line entries of up to 300 characters for ' + key + '.');
		}
	}
	if (task.writeScope?.some(path => !relative(path))) {
		throw new Error('Use relative paths or directory prefixes with forward slashes. Omit parent segments, wildcards and absolute paths.');
	}
}

export function contractLines(t: TaskContract): string[] {
	return contractKeys.flatMap(k => t[k]?.length ? [contractLabels[k] + ' · ' + t[k].join(' / ')] : []);
}

export function checkLine(key: string, c: IVerificationCheck): string {
	return [key, c.title, c.kind, c.method, 'Expected evidence · ' + c.expectedEvidence,
		c.invariants.length && 'Invariants · ' + c.invariants.join(' / ')].filter(Boolean).join(' · ');
}

/** Conservative on case-insensitive working trees. This is advice, not an execution gate. */
export function scopeWarnings(tasks: readonly (TaskContract & { id: number })[]): string[] {
	const scopes = tasks.map(task => task.writeScope?.map(p => p.normalize('NFC').toLowerCase().replace(/\/?$/, '/')) ?? []);
	const warnings: string[] = [];
	for (const [i, a] of tasks.entries()) {
		if (!scopes[i].length) { continue; }
		for (let j = i + 1; j < tasks.length; j++) {
			const match = scopes[i].findIndex(path => scopes[j].some(other => path.startsWith(other) || other.startsWith(path)));
			if (match >= 0) { warnings.push('T' + a.id + ' and T' + tasks[j].id + ' have overlapping write scopes at ' + a.writeScope![match] + '. Coordinate edits or add a dependency.'); }
		}
	}
	return warnings;
}
