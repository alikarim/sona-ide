// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { equals } from '../../../../base/common/objects.js';
import type { IAgentWork } from './agentSessions.js';
import type { IProjectSnapshot } from './projectState.js';
import { matchesTask } from './plan.js';

export const triggers = {
	manual: 'Manual', once: 'Once', interval: 'Every N minutes', 'agent.idle': 'Idle with an open objective',
	'agent.exited': 'Agent exited', 'agent.rate_limited': 'Rate limited', 'agent.reset_due': 'Reset time passed',
	'agent.auth_required': 'Sign-in required', 'agent.access_denied': 'Access denied', 'agent.recovered': 'Provider recovered',
	'delivery.waiting': 'Delivery waiting offline', 'em.uncertain': 'Uncertain work', 'em.escalated': 'Request escalated',
	'plan.changed': 'Plan changed', 'task.unblocked': 'Task became ready', 'task.completed': 'Task completed',
	'process.leftover': 'Process left behind', 'process.long': 'Long-running command'
};
export type Trigger = keyof typeof triggers;
export interface ProjectEvent {
	kind: Trigger | 'manual';
	agent?: string;
	task?: number;
	key?: string;
}
export interface MeetingSpec {
	sender: string;
	attendees: string[];
	rounds: 1 | 2;
	facilitator: 'human' | 'orchestrator';
}
export interface Rule {
	meeting?: MeetingSpec;
	id: string;
	name: string;
	when: Trigger;
	agent?: string;
	task?: number;
	next?: number;
	minutes: number;
	action: 'notify' | 'instruct_agent' | 'orchestrator_cycle' | 'start_meeting';
	text: string;
	logOnly: boolean;
	enabled: boolean;
	cooldown: number;
	max: number;
}
export interface Schedule extends Rule {
	count: number;
	last?: number;
}

export const advisory = (kind: Trigger) => kind.startsWith('em.') || kind === 'delivery.waiting' || kind === 'agent.reset_due' || kind === 'agent.exited';
export const timed = (kind: Trigger) => kind === 'once' || kind === 'interval';
export function validate(r: Rule): string | undefined {
	const within = (n: number, max: number) => Number.isSafeInteger(n) && n > 0 && n <= max;
	if (!r || typeof r.id !== 'string' || !r.id || typeof r.name !== 'string' || !r.name.trim() || r.name.length > 80 || !Object.hasOwn(triggers, r.when)
		|| typeof r.enabled !== 'boolean' || typeof r.logOnly !== 'boolean' || !['instruct_agent', 'notify', 'orchestrator_cycle', 'start_meeting'].includes(r.action)) { return 'Enter a name and choose a trigger and action.'; }
	if (r.agent !== undefined && (typeof r.agent !== 'string' || !r.agent || r.task !== undefined) || r.task !== undefined && !within(r.task, Number.MAX_SAFE_INTEGER)) { return 'Choose one target.'; }
	if (timed(r.when) && (!within(r.next!, 8640000000000000) || !within(r.minutes, 525600))) { return 'Choose a date and a positive interval of up to one year.'; }
	if (!within(r.cooldown, 525600) || !within(r.max, 100)) { return 'Use a positive cooldown and a run limit from 1 to 100.'; }
	if (typeof r.text !== 'string' || !r.text.trim() || r.text.length > 3000) { return 'Enter up to 3,000 characters.'; }
	if (r.action === 'start_meeting') {
		const m = r.meeting;
		const name = (v: unknown) => typeof v === 'string' && !!v && v.length <= 128;
		if (!m || !name(m.sender) || !Array.isArray(m.attendees) || !m.attendees.length || m.attendees.length > 16
			|| m.attendees.some(a => !name(a) || a === m.sender) || new Set(m.attendees).size !== m.attendees.length
			|| ![1, 2].includes(m.rounds) || !['human', 'orchestrator'].includes(m.facilitator)
			|| r.agent || r.task || r.text.length > 1200 || !timed(r.when) && r.when !== 'manual') {
			return 'Choose a sender, 1–16 other attendees and an agenda of up to 1,200 characters.';
		}
	} else if (r.when === 'manual' || r.meeting) { return 'Choose a rule trigger.'; }
	if (r.action !== 'notify' && advisory(r.when) || r.action === 'instruct_agent' && !r.agent && !r.task) { return 'Choose an agent or task. Recovery events only allow notifications.'; }
	return undefined;
}

/** Advance before dispatch. One missed entry covers every skipped occurrence. */
export function due(r: Schedule, at: number, opening: boolean): 'missed' | 'run' | undefined {
	if (!r.enabled || !timed(r.when) || !r.next || r.next > at) { return; }
	const late = at - r.next;
	if (r.when === 'once') { r.enabled = false; }
	else {
		const period = r.minutes * 60000;
		r.next += (Math.floor(late / period) + 1) * period;
	}
	return opening || late >= 60000 ? 'missed' : 'run';
}

export function signals(s: IProjectSnapshot, stopped: (agent: string) => boolean): ProjectEvent[] {
	const out: ProjectEvent[] = [];
	for (const a of s.state.agents) {
		const agent = a.name;
		if (a.state === 'gone') {
			out.push({ kind: 'agent.exited', agent });
			if (a.delivery_waiting) { out.push({ kind: 'delivery.waiting', agent }); }
			continue;
		}
		const warning = s.warnings?.get(agent);
		if (warning) {
			out.push({ kind: ('agent.' + warning.status) as Trigger, agent });
			if (warning.resetsAt && warning.resetsAt <= s.at) { out.push({ kind: 'agent.reset_due', agent }); }
		} else if (a.state === 'idle' && stopped(agent)) { out.push({ kind: 'agent.idle', agent }); }
		if (s.observations.get(agent) === 'long-running') { out.push({ kind: 'process.long', agent }); }
	}
	for (const p of s.inventory?.rows ?? []) {
		if (p.leftover && p.confidence !== 'inferred') { out.push({ kind: 'process.leftover', agent: p.agent, key: String(p.pid) }); }
	}
	for (const r of s.state.requests) {
		if (r.state === 'uncertain' || r.state === 'escalated') { out.push({ kind: r.state === 'uncertain' ? 'em.uncertain' : 'em.escalated', agent: r.to, key: r.id + '/' + r.attempt }); }
	}
	return out;
}

export function transitions(before: IProjectSnapshot, now: IProjectSnapshot): ProjectEvent[] {
	const out: ProjectEvent[] = [];
	if (!equals(before.plan, now.plan)) {
		out.push({ kind: 'plan.changed' });
		for (const task of now.plan?.tasks ?? []) {
			const old = before.plan?.tasks.find(t => t.id === task.id);
			const ready = !task.needs.some(id => !now.plan?.tasks.find(t => t.id === id)?.done);
			if (old && !old.done && (task.done || ready && old.needs.some(id => !before.plan?.tasks.find(t => t.id === id)?.done))) {
				out.push({ kind: task.done ? 'task.completed' : 'task.unblocked', task: task.id, agent: task.owner });
			}
		}
	}
	for (const [agent, w] of before.warnings ?? []) {
		if (!now.warnings?.has(agent) && now.telemetry?.rows.some(r => r.agent === agent && !r.warning && r.observedAt > w.observedAt)
			&& now.state.agents.some(a => a.name === agent && a.pid && a.pid === before.state.agents.find(b => b.name === agent)?.pid)) {
			out.push({ kind: 'agent.recovered', agent });
		}
	}
	return out;
}

type Delivery = 'instruction' | 'message';

export function unavailable(s: IProjectSnapshot, name: string, via: Delivery = 'instruction'): string | undefined {
	const agent = s.state.agents.find(a => a.name === name);
	if (!s.state.connected || !agent?.pid || agent.state !== 'idle') { return 'Agent unavailable or busy'; }
	if (s.warnings?.has(name)) { return 'Provider warning'; }
	if (s.state.requests.some(r => r.from === name || r.to === name)) { return 'Open EM request'; }
	const terminal = s.terminals?.get(name);
	if (terminal && (terminal.exitedAt !== undefined || terminal.pid !== agent.pid || terminal.inputAt !== undefined && s.at - terminal.inputAt < 60000)) { return 'Recent input or terminal changed'; }
	const obs = s.observations.get(name);
	// A PID-matched empty scan is inconclusive on these hosts. A queued EM
	// message uses the adapter's delivery gate. Keep terminal reminders held.
	if (via === 'message' && obs === 'unsupported' && (agent.host === 'agy' || agent.host === 'pi')) { return undefined; }
	if (obs !== 'clear' && obs !== 'no-shell') { return 'Command running or process state unknown'; }
	return undefined;
}

export function guard(s: IProjectSnapshot, name: string, work?: IAgentWork, task?: number, via: Delivery = 'instruction'): string | undefined {
	const reason = unavailable(s, name, via);
	if (reason) { return reason; }
	if (!work?.objective || work.reached) { return 'No open objective'; }
	if (task || work.planTask) {
		const t = s.plan?.tasks.find(t => t.id === (task ?? work.planTask));
		if (!t || t.owner !== name || t.done || !matchesTask(t, work, s.plan) || t.needs.some(id => !s.plan?.tasks.find(x => x.id === id)?.done)) { return 'Assignment changed or blocked'; }
	}
	return undefined;
}
