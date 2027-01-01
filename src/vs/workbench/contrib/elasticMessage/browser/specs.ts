/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import { checkContract, IVerificationCheck, line, validateVerification } from './verification.js';
import type { IPlan, IPlanTask } from './plan.js';

export interface IRequirement {
	/** Zero-based requirement ID. Older revisions use the original array position. */
	readonly number?: number;
	readonly rule: string;
	readonly given: string;
	readonly when: string;
	readonly then: string;
	readonly test: string;
	readonly design?: string;
}

export interface ISpec {
	readonly verification?: readonly IVerificationCheck[];
	/** Decision on the original proposed work, independent of task verification. */
	readonly planningReview?: { readonly by: string; readonly summary: string };
	readonly title: string;
	readonly objective: string;
	readonly requirements: readonly IRequirement[];
}

// Document positions are stable IDs. Revising a document only appends to its approved history.
export interface IDocument {
	readonly history: readonly ISpec[];
	readonly draft?: ISpec;
}

export const specId = (index: number) => 'SPEC-' + String(index + 1).padStart(3, '0');
export const reqId = (index: number) => 'REQ-' + String(index + 1).padStart(3, '0');

export function requirements(plan: IPlan) {
	return (plan.specs ?? []).flatMap((doc, index) => doc.history.flatMap((spec, revision) =>
		spec.requirements.map((item, number) => ({
			key: `${specId(index)} v${revision + 1} ${reqId(item.number ?? number)}`,
			index, number: item.number ?? number, item, spec, current: revision + 1 === doc.history.length
		}))));
}

export function linked(plan: IPlan, task: IPlanTask) {
	return task.links?.length ? requirements(plan).filter(r => task.links!.includes(r.key)) : [];
}

export function verificationLinks(plan: IPlan) {
	return (plan.specs ?? []).flatMap((doc, index) => doc.history.flatMap((spec, revision) => {
		const prefix = specId(index) + ' v' + (revision + 1) + ' ';
		return (spec.verification ?? []).map(check => ({
			key: prefix + check.id, check, requirements: check.requirements.map(r => prefix + r)
		}));
	}));
}

export function taskChecks(plan: IPlan, t: IPlanTask) {
	return t.checks?.length ? verificationLinks(plan).filter(c => t.checks!.includes(c.key)) : [];
}

export function checkSpecs(plan: IPlan): void {
	if (plan.specs !== undefined && !Array.isArray(plan.specs)) { throw new Error('Invalid specification list.'); }
	const text = (v: unknown): v is string => typeof v === 'string' && !!v.trim() && !/[\r\n]/.test(v);
	for (const doc of plan.specs ?? []) {
		if (!Array.isArray(doc.history) || (!doc.history.length && !doc.draft)) { throw new Error('Missing specification.'); }
		const body = (v: unknown) => typeof v === 'string' && !!v.trim() && !v.includes('\0');
		let high = -1;
		let structured = false;
		let previous = new Set<number>();
		for (const spec of [...doc.history, ...(doc.draft === undefined ? [] : [doc.draft])]) {
			if (spec.planningReview !== undefined && (!text(spec.planningReview?.by) || !text(spec.planningReview?.summary))) { throw new Error('Invalid planning review.'); }
			if (!text(spec.title) || !text(spec.objective) || !Array.isArray(spec.requirements) || !spec.requirements.length) {
				throw new Error('Enter a title and objective and at least one requirement.');
			}
			const used = new Set<number>();
			for (const [position, r] of spec.requirements.entries()) {
				const n = r.number ?? position;
				if (!Number.isSafeInteger(n) || n < 0 || used.has(n) || (n <= high && !previous.has(n))) {
					throw new Error('Invalid, duplicated or retired requirement number.');
				}
				used.add(n);
				if (![r.rule, r.given, r.when, r.then].every(body)) {
					throw new Error('Fill in each requirement and its Given, When and Then steps.');
				}
				if (!line(r.test) || (r.test && !r.test.trim()) || (r.design !== undefined && (!line(r.design) || !r.design.trim()))) {
					throw new Error('Use a single line of up to 4,000 characters for a test reference or design decision.');
				}
				if (doc.history[0]?.planningReview && !spec.verification && !r.test) {
					throw new Error('Goal planning requires a verification method.');
				}
			}
			if (structured || spec.verification !== undefined) {
				validateVerification(spec.verification ?? [], new Set([...used].map(reqId)));
				structured = true;
			}
			previous = used;
			for (const n of used) { high = Math.max(n, high); }
		}
	}
	const refs = requirements(plan);
	const keys = new Set(refs.map(r => r.key));
	const verified = new Set(refs.filter(r => r.spec.verification).map(r => r.key));
	const checks = new Map(verificationLinks(plan).map(c => [c.key, c.requirements]));
	for (const t of plan.tasks) {
		checkContract(t);
		if (t.links !== undefined && (!Array.isArray(t.links) || new Set(t.links).size !== t.links.length || t.links.some(k => !keys.has(k)))) {
			throw new Error('Choose distinct approved requirements.');
		}
		const covered = new Set<string>();
		for (const id of t.checks ?? []) {
			const linked = checks.get(id);
			if (!linked?.some(req => t.links?.includes(req))) { throw new Error('Unknown or unrelated verification check for T' + t.id + '.'); }
			for (const req of linked) { covered.add(req); }
		}
		if (t.links?.some(key => verified.has(key) && !covered.has(key))) {
			throw new Error('Select checks covering each linked requirement for T' + t.id + '.');
		}
	}
}

export function approveDraft(plan: IPlan, index: number): IPlan {
	const doc = plan.specs?.[index];
	if (!doc?.draft) { throw new Error('No draft to approve.'); }
	const history = [...doc.history, doc.draft];
	const specs = plan.specs!.map((d, i) => i === index ? { history } : d);
	const tasks = plan.tasks.map(t => {
		if (t.done || !t.mr?.round || !linked(plan, t).some(r => r.index === index)) { return t; }
		return { ...t, mr: { ...t.mr, round: undefined } };
	});
	return { ...plan, specs, tasks };
}

export function markdown(spec: ISpec, index: number, version: number, draft: boolean): string {
	const lines = ['---', 'id: ' + specId(index), 'title: ' + JSON.stringify(spec.title), 'version: ' + version,
		'status: ' + (draft ? 'draft' : 'approved'), '---', '', '# ' + spec.title, '', '## Objective', '', spec.objective];
	spec.requirements.forEach((r, i) => {
		lines.push('', '## ' + reqId(r.number ?? i), '', r.rule, '', '```gherkin', 'Scenario: ' + reqId(r.number ?? i) + ' ' + spec.title,
			'  Given ' + r.given.replace(/\r?\n/g, '\n    '), '  When ' + r.when.replace(/\r?\n/g, '\n    '), '  Then ' + r.then.replace(/\r?\n/g, '\n    '), '```');
		if (r.test) { lines.push('', 'Test: ' + r.test); }
		if (r.design) { lines.push('', 'Design: ' + r.design); }
	});
	if (spec.verification?.length) {
		lines.push('', '## Verification Plan');
		for (const c of spec.verification) {
			lines.push('', '### ' + c.id + ' · ' + c.title, c.requirements.join(', '),
				'Method · ' + (c.kind ? c.kind + ' · ' : '') + c.method, 'Expected evidence · ' + c.expectedEvidence);
			if (c.invariants.length) { lines.push('Invariants · ' + c.invariants.join(' / ')); }
		}
	}
	return lines.join('\n') + '\n';
}
