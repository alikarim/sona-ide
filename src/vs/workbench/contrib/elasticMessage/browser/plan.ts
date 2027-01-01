/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import { checkLine, contractLines, line, TaskContract } from './verification.js';
import { checkSpecs, IDocument, linked, taskChecks } from './specs.js';
import { isAgentName } from './agentNames.js';
import type { IAgentWork } from './agentSessions.js';
import type { IEmState } from '../../../../platform/elasticMessage/common/elasticMessage.js';

export interface IMergeRequest {
	readonly source: string;
	readonly target: string;
	readonly reviewers: readonly string[];
	readonly round?: { readonly id: string; readonly candidate: string; readonly brief?: string; readonly goal: string };
}

export interface IPlanTask extends TaskContract {
	readonly id: number;
	readonly title: string;
	readonly owner: string;
	readonly doneWhen: string;
	readonly needs: readonly number[];
	readonly done: boolean;
	/** Human verification note for this completed task and its linked versions. */
	readonly evidence?: string;
	readonly sprint?: boolean;
	readonly links?: readonly string[];
	readonly mr?: IMergeRequest;
}

export interface IPlan {
	readonly next: number;
	readonly specs?: readonly IDocument[];
	readonly sprintGoal?: string;
	readonly definition?: string;
	readonly tasks: readonly IPlanTask[];
}

export const emptyPlan: IPlan = { next: 1, tasks: [] };

/** Topological layers are also the columns of the dependency graph. */
export function layers(plan: IPlan): IPlanTask[][] {
	const result: IPlanTask[][] = [];
	const seen = new Set<number>();
	while (seen.size < plan.tasks.length) {
		const layer = plan.tasks.filter(t => !seen.has(t.id) && t.needs.every(id => seen.has(id)));
		if (!layer.length) {
			throw new Error('A task cannot depend on itself, even through another task.');
		}
		result.push(layer);
		layer.forEach(t => seen.add(t.id));
	}
	return result;
}

export const validEvidence = (v: unknown) => line(v, 2000) && !!v.trim();

export function checkPlan(plan: IPlan): void {
	if (!plan || !Number.isSafeInteger(plan.next) || plan.next < 1 || !Array.isArray(plan.tasks)) {
		throw new Error('Cannot read this plan.');
	}
	if ([plan.sprintGoal, plan.definition].some(v => v !== undefined && typeof v !== 'string')) {
		throw new Error('Invalid sprint settings.');
	}
	const ids = new Set(plan.tasks.map(t => t.id));
	if (ids.size !== plan.tasks.length) {
		throw new Error('Two tasks have the same ID.');
	}
	for (const t of plan.tasks) {
		if (!Number.isSafeInteger(t.id) || t.id < 1 || t.id >= plan.next || typeof t.done !== 'boolean' ||
			typeof t.owner !== 'string' || (t.owner && !isAgentName(t.owner)) ||
			!Array.isArray(t.needs) || new Set(t.needs).size !== t.needs.length) {
			throw new Error('Invalid task or owner.');
		}
		if (![t.title, t.doneWhen].every(v => typeof v === 'string' && v.trim())) {
			throw new Error('Enter an objective and a completion criterion.');
		}
		if (t.evidence !== undefined && (!t.done || !validEvidence(t.evidence))) {
			throw new Error('Enter a short verification note for the completed task.');
		}
		if (t.sprint !== undefined && typeof t.sprint !== 'boolean') {
			throw new Error('Invalid sprint selection.');
		}
		if (t.mr !== undefined) {
			const mr: IMergeRequest = t.mr;
			if (!mr || !t.owner || ![mr.source, mr.target].every(v => typeof v === 'string' && /^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/.test(v)
				&& !v.includes('..') && !v.endsWith('.') && v.split('/').every(part => !!part && !part.startsWith('.') && !part.endsWith('.lock'))) || mr.source === mr.target) {
				throw new Error('Choose an owner and distinct local branches using letters, digits, dots, underscores, slashes or hyphens.');
			}
			if (!Array.isArray(mr.reviewers) || !mr.reviewers.length || new Set(mr.reviewers).size !== mr.reviewers.length || mr.reviewers.some(name => !isAgentName(name) || name === t.owner)) {
				throw new Error('Select distinct reviewers other than the owner.');
			}
			if (mr.round !== undefined && (!mr.round || (mr.round.brief !== undefined && typeof mr.round.brief !== 'string') || typeof mr.round.goal !== 'string' || typeof mr.round.id !== 'string' || !/^[a-f0-9-]{36}$/.test(mr.round.id) || typeof mr.round.candidate !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(mr.round.candidate))) {
				throw new Error('Invalid review round.');
			}
		}
		if (t.needs.some((id: number) => !ids.has(id))) {
			throw new Error('Remove the dependency on this task first.');
		}
		if (t.done && t.needs.some((id: number) => !plan.tasks.find(p => p.id === id)?.done)) {
			throw new Error('A completed task still depends on this task.');
		}
	}
	checkSpecs(plan);
	if (plan.tasks.some(t => t.done && !t.evidence && needsEvidence(plan, t))) {
		throw new Error('Record the verification evidence before completing the planned task.');
	}
	layers(plan);
}

export function needsEvidence(plan: IPlan, t: IPlanTask): boolean {
	return !!t.checks?.length || linked(plan, t).some(r => plan.specs?.[r.index].history[0].planningReview !== undefined);
}

export function validPlan(value: unknown): value is IPlan {
	try {
		checkPlan(value as IPlan);
		return true;
	} catch {
		return false;
	}
}

export function objective(t: IPlanTask): string {
	return `[T${t.id}] ${t.title}`;
}

export function sprintTasks(plan: IPlan): Set<number> {
	const selected = new Set<number>();
	for (const t of layers(plan).reverse().flat()) {
		if (t.sprint || selected.has(t.id)) {
			selected.add(t.id);
			t.needs.forEach(id => selected.add(id));
		}
	}
	return selected;
}

export function criteria(plan: IPlan, t: IPlanTask, includeSubmission = true): string {
	const references = linked(plan, t).map(({ key, item }) => [key, item.rule, 'Given ' + item.given, 'When ' + item.when, 'Then ' + item.then, item.test && 'Test ' + item.test, item.design && 'Design ' + item.design].filter(Boolean).join(' '));
	return [t.doneWhen, ...references, ...contractLines(t), ...taskChecks(plan, t).map(c => checkLine(c.key, c.check)), plan.sprintGoal && sprintTasks(plan).has(t.id) && 'Sprint goal: ' + plan.sprintGoal,
		plan.definition && 'Definition of Done: ' + plan.definition,
		includeSubmission && t.mr && `Submit ${t.mr.source} into ${t.mr.target} for unanimous review by ${t.mr.reviewers.join(', ')}. Report the commit and checks. Do not merge.`].filter(Boolean).join(' · ');
}

export function matchesTask(t: IPlanTask, work: IAgentWork | undefined, plan: IPlan = emptyPlan): boolean {
	return !linked(plan, t).some(r => !r.current) && work?.planTask === t.id && work.objective === objective(t) && work.doneWhen === criteria(plan, t);
}

export function situation(plan: IPlan, task: IPlanTask, state: IEmState, work: IAgentWork | undefined) {
	const missing = task.needs.filter(id => !plan.tasks.find(t => t.id === id)?.done);
	const agent = state.agents.find(a => a.name === task.owner);
	if (task.done) {
		return { status: 'Done', reason: 'Verified by you' };
	}
	if (missing.length) {
		return { status: 'Waiting', reason: 'Waiting for ' + missing.map(id => 'T' + id).join(', ') };
	}
	if (matchesTask(task, work, plan)) {
		return { status: 'Assigned', reason: work?.reached ? 'Ready for verification' : !state.connected || !agent || agent.state === 'gone' ? 'Owner offline' : 'Current objective' };
	}
	if (work?.planTask === task.id && work.objective === objective(task)) {
		return { status: 'Assigned', reason: 'Criteria changed. Withdraw and reassign.' };
	}
	if (linked(plan, task).some(r => !r.current)) {
		return { status: 'Waiting', reason: 'Edit the task to review updated requirements' };
	}
	if (!task.owner) {
		return { status: 'Waiting', reason: 'Choose an owner' };
	}
	if (!state.connected || !agent || agent.state === 'gone') {
		return { status: 'Waiting', reason: 'Owner offline' };
	}
	if (work?.planTask && plan.tasks.some(item => item.id === work.planTask && !item.done && matchesTask(item, work, plan))) {
		return { status: 'Waiting', reason: 'Verify T' + work.planTask + ' first' };
	}
	if (work?.objective && !work.reached) {
		return { status: 'Waiting', reason: 'Owner has an open objective' };
	}
	if (agent.state !== 'idle' || state.requests.some(r => r.to === task.owner || r.from === task.owner)) {
		return { status: 'Waiting', reason: 'Owner busy or has an open request' };
	}
	return { status: 'Ready', reason: 'Awaiting your assignment' };
}
