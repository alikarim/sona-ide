// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { equals } from '../../../../base/common/objects.js';
import { messageId, participant } from '../../../../platform/elasticMessage/common/clientAccess.js';
import { commitId, IScopeAudit } from '../../../../platform/elasticMessage/common/taskScope.js';
import type { IPlan, IPlanTask } from './plan.js';
import { requirements, specId, verificationLinks } from './specs.js';
import { fields } from './teamSchema.js';
import { line } from './verification.js';

export type FailureStage = 'implementation' | 'specification' | 'planning';
export interface ICheckResult {
	readonly check: string;
	readonly status: 'pass' | 'fail' | 'inconclusive';
	readonly summary: string;
	readonly output?: string;
	readonly exitCode?: number;
	readonly command?: string;
}

export interface IVerifierSource {
	readonly agent: string;
	readonly messages: readonly { readonly request: string; readonly reply: string }[];
}

export interface IVerificationAttempt {
	readonly proposal?: IVerifierSource;
	readonly id: string;
	readonly at: number;
	readonly verifier: string;
	readonly confirmedBy: string;
	readonly links: readonly string[];
	readonly checks: readonly ICheckResult[];
	readonly commit?: string;
	readonly baseline?: string;
	readonly scope?: IScopeAudit;
	readonly failureStage?: FailureStage;
}

export interface IPrerequisiteDecision {
	readonly prerequisite: number;
	readonly previousRefs: readonly string[];
	readonly currentRefs: readonly string[];
	readonly decision: 'accept';
	readonly reason: string;
	readonly at: number;
}

export interface TaskEvidence {
	readonly verification?: readonly IVerificationAttempt[];
	readonly prerequisiteDecisions?: readonly IPrerequisiteDecision[];
	readonly legacyCompletion?: { readonly refs: readonly string[]; readonly evidence?: string };
	readonly planningHold?: boolean;
}

export const singleLine = (value: unknown, limit: number) => line(value, limit) && !!value.trim();
const reference = (v: unknown) => singleLine(v, 300);
const refs = (v: unknown) => Array.isArray(v) && v.length <= 110 && v.every(reference) && new Set(v).size === v.length;
const positive = (v: unknown) => Number.isSafeInteger(v) && Number(v) > 0;
const pathList = (v: unknown) => Array.isArray(v) && v.length <= 200 && v.every(p => singleLine(p, 1024)) && new Set(v).size === v.length;
const scopeShape = fields({
	source: v => v === 'worktree' || v === 'shared' || v === 'candidate',
	status: v => v === 'outside' || v === 'clean' || v === 'unavailable' || v === 'undeclared',
	changed: pathList, outside: pathList, total: v => v === 0 || positive(v), truncated: v => typeof v === 'boolean'
});
const checkShape = fields({
	check: reference, summary: v => singleLine(v, 1000), status: v => v === 'pass' || v === 'fail' || v === 'inconclusive'
}, {
	exitCode: v => Number.isInteger(v) && Number(v) >= 0 && Number(v) <= 255,
	output: v => typeof v === 'string' && v.length <= 4000 && !/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(v),
	command: v => singleLine(v, 1000)
});
const sourceShape = fields({
	agent: v => participant(v) && v !== 'sona',
	messages: v => Array.isArray(v) && v.length > 0 && v.length <= 10 && v.every(fields({ request: messageId, reply: messageId })) &&
		new Set(v.flatMap(m => [m.request, m.reply])).size === 2 * v.length
});
const attemptShape = fields({
	id: v => typeof v === 'string' && /^[a-f0-9-]{36}$/.test(v), at: positive, verifier: v => singleLine(v, 80),
	confirmedBy: v => v === 'You', links: refs, checks: v => Array.isArray(v) && v.length > 0 && v.length <= 10 && v.every(checkShape)
}, { proposal: sourceShape, baseline: commitId, commit: commitId, scope: scopeShape, failureStage: v => v === 'planning' || v === 'specification' || v === 'implementation' });
const decisionShape = fields({ prerequisite: positive, previousRefs: refs, currentRefs: refs, decision: v => v === 'accept', reason: v => singleLine(v, 500), at: positive });

export function resultKeys(task: IPlanTask): readonly string[] {
	return task.checks?.length ? task.checks : ['T' + task.id];
}

export function checkHistory(plan: IPlan): void {
	const rules = new Set(requirements(plan).map(r => r.key));
	const checks = new Map(verificationLinks(plan).map(c => [c.key, c.requirements]));
	for (const t of plan.tasks) {
		if (t.legacyCompletion !== undefined && !fields({ refs }, { evidence: v => singleLine(v, 2000) })(t.legacyCompletion)) { throw new Error('Invalid historical completion.'); }
		if (t.planningHold !== undefined && (t.planningHold !== true || t.done || t.verification?.at(-1)?.failureStage !== 'planning')) { throw new Error('Invalid planning hold.'); }
		const decisions = t.prerequisiteDecisions;
		if (decisions !== undefined && (!Array.isArray(decisions) || decisions.length > 100 || !decisions.every(decisionShape))) {
			throw new Error('Use up to 100 prerequisite decisions with a reason of at most 500 single-line characters.');
		}
		if (t.verification === undefined) { continue; }
		if (!Array.isArray(t.verification) || !t.verification.length || t.verification.length > 50 || !t.verification.every(attemptShape) ||
			new Set(t.verification.map(a => a.id)).size !== t.verification.length) {
			throw new Error('Use up to 50 distinct verification attempts and a single-line summary of up to 1,000 characters per check.');
		}
		for (const a of t.verification as readonly IVerificationAttempt[]) {
			if (a.proposal && (a.proposal.messages.length > a.checks.length || a.verifier !== 'You' && a.verifier !== '@' + a.proposal.agent)) {
				throw new Error('Invalid verifier attribution.');
			}
			const audit = a.scope;
			if (audit && (audit.status === 'unavailable' && audit.total !== 0 || audit.changed.length !== Math.min(audit.total, 200) || audit.truncated !== (audit.total > 200) ||
				(audit.outside.length > 0) !== (audit.status === 'outside') || audit.outside.some(path => !audit.changed.includes(path)))) {
				throw new Error('Invalid scope audit.');
			}
			const keys = a.checks.map(c => c.check);
			if (a.links.some(k => !rules.has(k)) || new Set(keys).size !== keys.length ||
				keys.some(k => k === 'T' + t.id ? keys.length !== 1 : !checks.get(k)?.some(req => a.links.includes(req))) ||
				a.checks.some(c => (c.exitCode !== undefined) !== (c.output !== undefined) || (c.command !== undefined) !== (c.output !== undefined)) ||
				!!a.failureStage !== a.checks.some(c => c.status === 'fail')) { throw new Error('Invalid check, run or failure stage.'); }
		}
		const last: IVerificationAttempt = t.verification.at(-1)!;
		if (t.done && (!t.evidence || !equals(t.links ?? [], last.links) || !equals(resultKeys(t), last.checks.map(c => c.check)) ||
			last.checks.some(c => c.status !== 'pass'))) { throw new Error('Confirm a pass for every current check.'); }
	}
}

/** Edits can change the active definition but cannot rewrite a recorded result. */
export function preserveHistory(before: IPlan, after: IPlan): void {
	for (const [i, doc] of (before.specs ?? []).entries()) {
		if (!equals(doc.history, after.specs?.[i]?.history.slice(0, doc.history.length))) { throw new Error('Approved specifications cannot be rewritten.'); }
	}
	for (const old of before.tasks) {
		const task = after.tasks.find(t => t.id === old.id);
		if (old.verification && !equals(old.verification, task?.verification?.slice(0, old.verification.length)) ||
			old.prerequisiteDecisions && !equals(old.prerequisiteDecisions, task?.prerequisiteDecisions?.slice(0, old.prerequisiteDecisions.length)) ||
			old.legacyCompletion && !equals(old.legacyCompletion, task?.legacyCompletion)) {
			throw new Error('Recorded verification history cannot be removed or rewritten.');
		}
	}
}

const references = (t: IPlanTask) => [...t.links ?? [], ...t.checks ?? []].sort();
export function revisions(plan: IPlan, t: IPlanTask) {
	const previousRefs = references(t);
	const currentRefs = previousRefs.map(key => key.replace(/^SPEC-(\d+) v\d+ /, (prefix, id) => {
		const index = Number(id) - 1;
		const version = plan.specs?.[index]?.history.length;
		return version ? specId(index) + ' v' + version + ' ' : prefix;
	}));
	return { previousRefs, currentRefs };
}

export function stalePrerequisites(plan: IPlan, t: IPlanTask): IPlanTask[] {
	const stale: IPlanTask[] = [];
	const seen = new Set<number>();
	const visit = (consumer: IPlanTask) => {
		for (const id of consumer.needs) {
			const dependency = plan.tasks.find(p => p.id === id);
			if (!dependency?.done) { continue; }
			const { previousRefs, currentRefs } = revisions(plan, dependency);
			if (!equals(previousRefs, currentRefs) && !stale.includes(dependency) && ![consumer, t].some(parent => parent.prerequisiteDecisions?.some(d =>
				d.prerequisite === id && equals(d.previousRefs, previousRefs) && equals(d.currentRefs, currentRefs)))) { stale.push(dependency); }
			if (!seen.has(id)) { seen.add(id); visit(dependency); }
		}
	};
	visit(t);
	return stale;
}

export function acceptPrerequisite(plan: IPlan, task: IPlanTask, prior: IPlanTask, reason: string): IPlan {
	if (!singleLine(reason, 500) || !stalePrerequisites(plan, task).includes(prior)) { throw new Error('Review this prerequisite and enter a short reason.'); }
	const d: IPrerequisiteDecision = { prerequisite: prior.id, ...revisions(plan, prior), reason, at: Date.now(), decision: 'accept' };
	return { ...plan, tasks: plan.tasks.map(t => t === task ? { ...t, prerequisiteDecisions: [...t.prerequisiteDecisions ?? [], d] } : t) };
}

export function reopenSet(plan: IPlan, task: IPlanTask): Set<number> {
	const ids = new Set([task.id]);
	for (let size = 0; size !== ids.size;) {
		size = ids.size;
		for (const t of plan.tasks) { if (t.done && t.needs.some(id => ids.has(id))) { ids.add(t.id); } }
	}
	return ids;
}

export function reopen(plan: IPlan, task: IPlanTask): IPlan {
	const ids = reopenSet(plan, task);
	return { ...plan, tasks: plan.tasks.map(t => {
		if (!ids.has(t.id)) { return t; }
		const legacyCompletion = t.legacyCompletion ?? (!t.verification ? { refs: references(t), ...t.evidence ? { evidence: t.evidence } : {} } : undefined);
		return { ...t, done: false, evidence: undefined, legacyCompletion, mr: t.mr && { ...t.mr, round: undefined } };
	}) };
}

export function failedBrief(plan: IPlan, t: IPlanTask): string {
	// Inconclusive evidence keeps the current objective and its repair criteria in force.
	const last = t.verification?.findLast(a => !!a.failureStage || a.checks.every(c => c.status === 'pass'));
	if (!last || last.failureStage !== 'implementation') { return ''; }
	const failed = last.checks.filter(c => c.status === 'fail');
	const keys = failed.map(c => c.check);
	const invariants = verificationLinks(plan).filter(c => keys.includes(c.key)).flatMap(c => c.check.invariants);
	const detail = [...new Set([...t.invariants ?? [], ...invariants])].join(' / ').slice(0, 400);
	return 'Repair · ' + failed.map(c => c.check + ' · ' + c.summary.slice(0, 120)).join(' / ') + (detail ? ' · Preserve ' + detail : '');
}

export function failedRefs(plan: IPlan, a: IVerificationAttempt): string[] {
	const failed = a.checks.filter(c => c.status === 'fail').map(c => c.check);
	const rules = verificationLinks(plan).filter(c => failed.includes(c.key)).flatMap(c => c.requirements);
	return [...failed, ...a.links.filter(k => !rules.length || rules.includes(k))];
}

export function specFailures(plan: IPlan, index: number) {
	const doc = plan.specs?.[index];
	if (!doc?.draft) { return []; }
	const prefix = specId(index) + ' v' + doc.history.length + ' ';
	return plan.tasks.flatMap(t => {
		const a = t.verification?.at(-1);
		if (a?.failureStage !== 'specification') { return []; }
		const affected = failedRefs(plan, a).filter(k => k.startsWith(prefix));
		return affected.length ? [{ task: t.id, affected, attempt: a }] : [];
	});
}

export function blocked(plan: IPlan, task: IPlanTask): string | undefined {
	if (!task.done && (task.verification?.length ?? 0) >= 50) { return 'Verification history full. Create a follow-up task.'; }
	const missing = task.needs.filter(id => !plan.tasks.find(t => t.id === id)?.done);
	if (missing.length) { return 'Waiting for ' + missing.map(id => 'T' + id).join(', '); }
	const stale = stalePrerequisites(plan, task);
	if (stale.length) { return 'Prerequisite verified against an older spec · ' + stale.map(t => 'T' + t.id).join(', '); }
	const { previousRefs, currentRefs } = revisions(plan, task);
	if (!equals(previousRefs, currentRefs)) { return 'Edit the task to review updated requirements'; }
	if (task.planningHold) { return 'Review the plan and save the revised task before reassignment.'; }
	const refs = previousRefs;
	for (const [i, doc] of (plan.specs ?? []).entries()) {
		if (doc.draft && specFailures(plan, i).some(f => f.task === task.id || f.affected.some(r => refs.includes(r)))) { return 'Waiting for revision of ' + specId(i); }
	}
	return undefined;
}

export function recordAttempt(plan: IPlan, task: IPlanTask, a: IVerificationAttempt): IPlan {
	if (task.done || !plan.tasks.includes(task) || blocked(plan, task) || !equals(a.links, task.links ?? []) ||
		!equals(a.checks.map(c => c.check), resultKeys(task))) { throw new Error('Review the current assignment and all of its checks.'); }
	const passed = a.checks.every(c => c.status === 'pass');
	const evidence = passed ? a.checks.map(c => c.summary).join(' · ').slice(0, 2000) : undefined;
	let specs = plan.specs;
	if (a.failureStage === 'specification') {
		const affected = failedRefs(plan, a);
		let found = false;
		specs = specs?.map((doc, index) => {
			if (!affected.some(key => key.startsWith(specId(index) + ' v' + doc.history.length + ' '))) { return doc; }
			found = true;
			if (doc.draft) { return doc; }
			const { planningReview, ...draft } = doc.history.at(-1)!;
			return { ...doc, draft: structuredClone(draft) };
		});
		if (!found) { throw new Error('Link a current requirement before routing to Specs.'); }
	}
	return { ...plan, specs, tasks: plan.tasks.map(t => t === task ? {
		...t, done: passed, evidence, verification: [...t.verification ?? [], a], planningHold: a.failureStage === 'planning' || undefined,
		mr: a.failureStage && t.mr ? { ...t.mr, round: undefined } : t.mr
	} : t) };
}
