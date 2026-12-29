/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import type { IPlan, IPlanTask } from './plan.js';

export interface IRequirement {
	readonly rule: string;
	readonly given: string;
	readonly when: string;
	readonly then: string;
	readonly test: string;
}

export interface ISpec {
	readonly title: string;
	readonly objective: string;
	readonly requirements: readonly IRequirement[];
}

// Positions are stable IDs. Revising a document only appends to its approved history.
export interface IDocument {
	readonly history: readonly ISpec[];
	readonly draft?: ISpec;
}

export const specId = (index: number) => 'SPEC-' + String(index + 1).padStart(3, '0');
export const reqId = (index: number) => 'REQ-' + String(index + 1).padStart(3, '0');

export function requirements(plan: IPlan) {
	return (plan.specs ?? []).flatMap((doc, index) => doc.history.flatMap((spec, revision) =>
		spec.requirements.map((item, number) => ({
			key: `${specId(index)} v${revision + 1} ${reqId(number)}`,
			index, number, item, spec, current: revision + 1 === doc.history.length
		}))));
}

export function linked(plan: IPlan, task: IPlanTask) {
	return task.links?.length ? requirements(plan).filter(r => task.links!.includes(r.key)) : [];
}

export function checkSpecs(plan: IPlan): void {
	if (plan.specs !== undefined && !Array.isArray(plan.specs)) { throw new Error('Invalid specification list.'); }
	const text = (v: unknown): v is string => typeof v === 'string' && !!v.trim() && !/[\r\n]/.test(v);
	for (const doc of plan.specs ?? []) {
		if (!Array.isArray(doc.history) || (!doc.history.length && !doc.draft)) { throw new Error('Missing specification.'); }
		let count = 0;
		for (const spec of [...doc.history, ...(doc.draft === undefined ? [] : [doc.draft])]) {
			if (!text(spec.title) || !text(spec.objective) || !Array.isArray(spec.requirements) || !spec.requirements.length || spec.requirements.length < count) {
				throw new Error('Enter a title and objective and retain the numbered requirements.');
			}
			count = spec.requirements.length;
			for (const r of spec.requirements) {
				if (![r.rule, r.given, r.when, r.then].every(text) || typeof r.test !== 'string' || (r.test && !text(r.test))) {
					throw new Error('Fill in each requirement and its Given, When and Then steps.');
				}
			}
		}
	}
	const keys = new Set(requirements(plan).map(r => r.key));
	for (const t of plan.tasks) {
		if (t.links !== undefined && (!Array.isArray(t.links) || new Set(t.links).size !== t.links.length || t.links.some(k => !keys.has(k)))) {
			throw new Error('Choose distinct approved requirements.');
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
		lines.push('', '## ' + reqId(i), '', r.rule, '', '```gherkin', 'Scenario: ' + reqId(i) + ' ' + spec.title,
			'  Given ' + r.given, '  When ' + r.when, '  Then ' + r.then, '```');
		if (r.test) { lines.push('', 'Test: ' + r.test); }
	});
	return lines.join('\n') + '\n';
}
