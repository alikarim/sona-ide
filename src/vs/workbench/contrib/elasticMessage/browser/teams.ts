// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import type { IInferenceModel } from '../../../../platform/elasticMessage/common/inference.js';
import { briefOf } from './agentGoals.js';
import { HOSTS, isAgentName, supportsWorktree } from './agentNames.js';
import type { IRole } from './agentRoles.js';
import type { IAgentWork } from './agentSessions.js';
import { Rule, validate } from './eventRules.js';
import { initialReview, validReview } from './orchestration.js';
import { checkPlan, criteria, IPlan, IPlanTask, layers, objective } from './plan.js';
import { LONGEST_BRIEF, memberInstructions, validBlockLabel } from './roleContext.js';

/** Templates contain slot references, never session identities, grants or completion evidence. */
export interface Member {
	slot: string;
	role: string;
	host: string;
	model: string;
	isolated: boolean;
	remind?: boolean;
	tasksFrom: string[];
}
export interface Stage {
	key: string;
	title: string;
	owner: string;
	doneWhen: string;
	needs: string[];
	reviewers: string[];
}
export interface CheckIn {
	name: string;
	sender?: string;
	facilitator?: 'human' | 'orchestrator';
	attendees: string[];
	agenda: string;
	rounds: 1 | 2;
	when: 'manual' | 'once' | 'interval';
	minutes: number;
}
export interface TeamAlert {
	when: 'agent.idle' | 'agent.rate_limited' | 'task.unblocked' | 'task.completed';
	target: string;
	text: string;
}
export interface Team {
	name: string;
	context: string;
	members: Member[];
	strategy: { definition: string; stages: Stage[] };
	orchestration: { meetings: CheckIn[]; alerts: TeamAlert[]; prompt: string; tokens: number; dollars: number; investigate: boolean };
}
export const parts = ['context', 'members', 'strategy', 'orchestration'] as const;
export type Part = typeof parts[number];
export interface TeamEnvironment {
	roles: readonly IRole[];
	models: readonly Pick<IInferenceModel, 'id' | 'name' | 'runtime'>[];
	context: string;
	gitRoot: boolean;
}

export const member = (slot: string, host: string, role: string, isolated = false): Member =>
	({ slot, host, role, isolated, remind: false, tasksFrom: [], model: '' });

export function starterTeams(): Team[] {
	const pair: Team = {
		name: 'Review pair', context: '',
		members: [member('builder', 'codex', 'developer', true), member('reviewer', 'claude', 'mergeReviewer')],
		strategy: { definition: 'Record the checks and wait for human approval before merging.', stages: [
			{ key: 'fix', title: 'Reproduce and fix the reported bug', owner: '@builder', doneWhen: 'The regression test passes and the reviewer approves the candidate.', needs: [], reviewers: ['@reviewer'] }
		] },
		orchestration: { meetings: [], alerts: [], prompt: initialReview.prompt, tokens: initialReview.tokens, dollars: initialReview.dollars, investigate: false }
	};
	const feature = structuredClone(pair);
	feature.name = 'Frontend feature';
	feature.context = '## interface\nCheck keyboard access, focus order and narrow layouts.';
	feature.members.unshift(member('lead', 'claude', 'architect'));
	feature.members[1].tasksFrom = ['@lead'];
	feature.strategy.stages = [
		{ key: 'design', title: 'Describe the interaction and error states', owner: '@lead', doneWhen: 'Examples cover keyboard and pointer use.', needs: [], reviewers: [] },
		{ key: 'build', title: 'Implement the agreed interaction', owner: '@builder', doneWhen: 'The interaction passes the checks and candidate review.', needs: ['design'], reviewers: ['@reviewer'] }
	];
	feature.orchestration.meetings.push({ name: 'Kickoff', sender: '@lead', attendees: ['@builder', '@reviewer'], agenda: 'What is unclear about the acceptance checks?', rounds: 1, when: 'manual', minutes: 30 });
	feature.orchestration.alerts.push({ when: 'task.unblocked', target: 'build', text: 'Implementation is ready to start.' });
	const planning = structuredClone(pair);
	planning.name = 'Planning pair';
	planning.members = [member('lead', 'claude', 'architect'), member('tester', 'pi', 'tester')];
	planning.strategy = {
		definition: 'Confirm the acceptance examples with the project owner.',
		stages: [{ key: 'scope', title: 'Identify failure cases', owner: '@tester', doneWhen: 'Each example has an expected outcome.', needs: [], reviewers: [] }]
	};
	planning.orchestration.meetings.push({ name: 'Review examples', sender: '@lead', attendees: ['@tester'], agenda: 'Which acceptance examples still need a decision?', rounds: 1, when: 'manual', minutes: 30 });
	return [pair, feature, planning];
}

export function slotName(ref: string): string {
	if (!ref.startsWith('@') || !isAgentName(ref.slice(1)) || ref === '@sona') { throw new Error('Use a worker slot such as @builder.'); }
	return ref.slice(1);
}

function roster(team: Team) {
	if (team.members.length < 1 || team.members.length > 16) { throw new Error('Choose 1–16 members.'); }
	const slots = new Map<string, Member>();
	for (const item of team.members) {
		if (!isAgentName(item.slot) || item.slot === 'sona' || slots.has('@' + item.slot)) {
			throw new Error('Use unique agent names for slots. Check “' + item.slot + '”.');
		}
		slots.set('@' + item.slot, item);
	}
	const resolve = (ref: string) => {
		const slot = slots.get(ref);
		if (!slot) { throw new Error('Unknown slot “' + ref + '”. Use @ followed by a member slot.'); }
		return slot.slot;
	};
	const members = team.members.map(m => {
		if (!m.role.trim()) { throw new Error('Choose a role for @' + m.slot + '.'); }
		if (!HOSTS.some(h => h.id === m.host)) { throw new Error('Unknown host for @' + m.slot + '.'); }
		const managed = m.host === 'model' || m.host === 'server';
		if (managed ? !/^[a-f0-9]{24}$/.test(m.model) : !!m.model) { throw new Error('Choose a model matching the host for @' + m.slot + '.'); }
		if (m.isolated && !supportsWorktree(m.host)) { throw new Error('@' + m.slot + ' needs a CLI host for a separate worktree.'); }
		const tasksFrom = m.tasksFrom.map(resolve);
		if (tasksFrom.includes(m.slot) || new Set(tasksFrom).size !== tasksFrom.length) { throw new Error('Remove self-delegation or duplicate sources for @' + m.slot + '.'); }
		return { name: m.slot, host: m.host, inference: managed ? m.model : undefined, isolated: m.isolated, tasksFrom };
	});
	return { members, resolve, slots };
}

export interface TeamTarget { session: string; branch: string }
function strategy(team: Team, binding?: ReturnType<typeof roster>, target?: TeamTarget) {
	const resolve = binding?.resolve ?? slotName;
	const { stages, definition } = team.strategy;
	if (stages.length > 100 || stages.length && !definition.trim()) { throw new Error('Add a Definition of Done for up to 100 stages.'); }
	const ids = new Map(stages.map((s, i) => [s.key, i + 1]));
	if (ids.size !== stages.length || stages.some(s => !/^[a-z][a-z0-9-]{0,31}$/.test(s.key))) { throw new Error('Give each stage a unique lowercase key.'); }
	const stageId = (key: string) => {
		const id = ids.get(key);
		if (!id) { throw new Error('Unknown stage “' + key + '”.'); }
		return id;
	};
	const tasks: IPlanTask[] = stages.map(s => {
		const owner = resolve(s.owner);
		const reviewers = s.reviewers.map(resolve);
		if (reviewers.length && binding) {
			const { slots } = binding;
			const builder = slots.get(s.owner)!;
			if (!builder.isolated || s.reviewers.some(r => !supportsWorktree(slots.get(r)!.host))) {
				throw new Error('Candidate review needs an isolated builder and reviewers with Git access.');
			}
			if (s.reviewers.some(r => slots.get(r)!.role !== 'mergeReviewer')) {
				throw new Error('Choose the Merge Request Reviewer role for each required reviewer.');
			}
		}
		return {
			id: stageId(s.key), owner, title: s.title, doneWhen: s.doneWhen, done: false, needs: s.needs.map(stageId),
			// Branch names are placeholders for plan validation. Materialize real refs only at launch.
			mr: reviewers.length ? { source: 'sona/' + (target?.session ?? 'preview') + '/' + owner, target: target?.branch ?? 'main', reviewers } : undefined
		};
	});
	const plan: IPlan = { definition, next: tasks.length + 1, tasks };
	checkPlan(plan);
	return { plan, stageId, waves: layers(plan) };
}

export function coordination(team: Team, resolve = slotName, stageId?: (key: string) => number, launching = false) {
	const alertStage = (key: string) => {
		if (!/^[a-z][a-z0-9-]{0,31}$/.test(key)) { throw new Error('Choose the stage for the notification.'); }
		return stageId?.(key) ?? 1;
	};
	const { meetings, alerts, prompt, tokens, dollars, investigate } = team.orchestration;
	const review = { ...initialReview, prompt, tokens, dollars, investigate, enabled: false };
	if (!validReview(review)) { throw new Error('Check the Orchestrator prompt and spending limits.'); }
	if (meetings.length + alerts.length > 50) { throw new Error('A session can hold up to 50 meetings and notifications.'); }
	const rules: Rule[] = [];
	for (const m of meetings) {
		if (m.when !== 'manual' && (!Number.isSafeInteger(m.minutes) || m.minutes < 1 || m.minutes > 525600)) {
			throw new Error((m.when === 'once' ? 'Delay' : 'Interval') + ' must be 1–525,600 whole minutes.');
		}
		if (launching && !m.sender) { throw new Error('Choose a worker sender or paired @sona for ' + m.name + ' before launch.'); }
		const rule: Rule = {
			id: 'meeting-' + rules.length, name: m.name, when: m.when, text: m.agenda, minutes: m.minutes,
			meeting: { sender: m.sender === '@sona' ? '@sona' : m.sender ? resolve(m.sender) : 'sona', attendees: m.attendees.map(resolve), rounds: m.rounds, facilitator: m.facilitator ?? 'human' },
			action: 'start_meeting', max: m.when === 'interval' ? 10 : 1, cooldown: 1, enabled: false, logOnly: true
		};
		// Validate relative schedules without saving a live wall-clock deadline.
		const issue = validate({ ...rule, next: 1 });
		if (issue) { throw new Error(issue); }
		rules.push(rule);
	}
	for (const a of alerts) {
		const rule: Rule = {
			id: 'alert-' + rules.length, name: a.when, when: a.when, action: 'notify', text: a.text,
			...a.when.startsWith('task.') ? { task: alertStage(a.target) } : { agent: resolve(a.target) },
			minutes: 0, max: 10, cooldown: 1, enabled: false, logOnly: true
		};
		const issue = validate(rule);
		if (issue) { throw new Error(issue); }
		rules.push(rule);
	}
	return { review, rules };
}

/** Personal templates have no dependency on a particular machine or folder. */
export function validateTemplate(team: Team, part?: Part): void {
	if (part === 'context') { memberInstructions(team.context); return; }
	if (part === 'members') { roster(team); return; }
	if (part === 'strategy') { strategy(team); return; }
	if (part === 'orchestration') { coordination(team); return; }
	if (!validBlockLabel(team.name)) { throw new Error('Name the Team in 1–80 characters.'); }
	memberInstructions(team.context);
	const binding = roster(team);
	const { stageId } = strategy(team, binding);
	coordination(team, binding.resolve, stageId);
}

/** Resolve the complete configuration before making any session changes. */
export function prepareTeam(team: Team, env: TeamEnvironment, target?: TeamTarget) {
	if (!validBlockLabel(team.name)) { throw new Error('Name the Team in 1–80 characters.'); }
	const expand = memberInstructions(team.context, env.context);
	const binding = roster(team);
	const members = binding.members.map((member, i) => {
		const m = team.members[i];
		const role = m.role === 'none' ? { id: undefined, name: 'Team member', instructions: '' } : env.roles.find(r => r.id === m.role);
		if (!role) { throw new Error('Choose an available role for @' + m.slot + '.'); }
		if (member.inference && !env.models.some(v => v.id === m.model && (v.runtime === 'API') === (m.host === 'server'))) {
			throw new Error('Choose a configured model matching the host for @' + m.slot + '.');
		}
		if (m.isolated && !env.gitRoot) { throw new Error('@' + m.slot + ' needs a Git root for a separate worktree.'); }
		const instructions = expand(role.instructions);
		const work: IAgentWork = { roleId: role.id, role: role.name, instructions, objective: '', doneWhen: '', remind: !!m.remind };
		if (briefOf('', work).length > LONGEST_BRIEF) { throw new Error('Shorten the expanded brief for @' + m.slot + '.'); }
		return { ...member, work };
	});
	const { plan, stageId, waves } = strategy(team, binding, target);
	for (const t of plan.tasks) {
		const work = members.find(m => m.name === t.owner)!.work;
		if (briefOf('', { ...work, objective: objective(t), doneWhen: criteria(plan, t) }).length > LONGEST_BRIEF) {
			throw new Error('Shorten the brief for stage ' + team.strategy.stages[t.id - 1].key + '.');
		}
	}
	return { members, plan, waves, ...coordination(team, binding.resolve, stageId, true) };
}

/** Keep structured references attached to the same member or stage during a rename.
 * Text written by the user, including prompts, is not rewritten. */
export function renameBinding(team: Team, kind: 'slot' | 'stage', old: string, name: string): void {
	if (old === name) { return; }
	const slot = kind === 'slot';
	const names = slot ? team.members.map(m => m.slot) : team.strategy.stages.map(s => s.key);
	if (!names.includes(old) || names.includes(name) || !(slot ? isAgentName(name) && name !== 'sona' : /^[a-z][a-z0-9-]{0,31}$/.test(name))) {
		throw new Error('Use a unique lowercase name of up to 32 characters starting with a letter.');
	}
	const before = slot ? '@' + old : old;
	const after = slot ? '@' + name : name;
	const replace = (s: string) => s === before ? after : s;
	const { meetings, alerts } = team.orchestration;
	if (slot) {
		for (const m of team.members) {
			if (m.slot === old) { m.slot = name; }
			m.tasksFrom = m.tasksFrom.map(replace);
		}
		for (const stage of team.strategy.stages) {
			stage.owner = replace(stage.owner);
			stage.reviewers = stage.reviewers.map(replace);
		}
		for (const meeting of meetings) {
			if (meeting.sender) { meeting.sender = replace(meeting.sender); }
			meeting.attendees = meeting.attendees.map(replace);
		}
	} else {
		for (const stage of team.strategy.stages) {
			stage.key = replace(stage.key);
			stage.needs = stage.needs.map(replace);
		}
	}
	for (const alert of alerts) {
		if (alert.when.startsWith('agent.') === slot) { alert.target = replace(alert.target); }
	}
}
