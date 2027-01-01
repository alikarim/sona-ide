// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { equals } from '../../../../base/common/objects.js';
import type { ISessionRecord } from './agentSessions.js';
import type { Rule, Schedule } from './eventRules.js';
import type { ReviewSettings } from './orchestration.js';
import type { TeamSnapshot } from './teamSchema.js';
import { coordination, slotName, Team, TeamAlert, validateTemplate } from './teams.js';

export function pendingMembers(record: ISessionRecord, snapshot: TeamSnapshot) {
	validateTemplate(snapshot.template);
	return snapshot.pending.map(name => {
		const agent = record.agents.find(a => a.name === name);
		const slot = snapshot.template.members.find(m => m.slot === name);
		if (!agent || !slot || record.removed.includes(name) || agent.host !== slot.host || (agent.inference ?? '') !== slot.model ||
			!!agent.isolated !== slot.isolated || !equals(agent.tasksFrom, slot.tasksFrom.map(slotName)) ||
			(agent.work?.roleId ?? 'none') !== slot.role) {
			throw new Error('The saved settings for @' + name + ' changed. Inspect the session before continuing.');
		}
		return agent;
	});
}

/** Build paused defaults from the approved copy, including when profile storage was lost.
 * Edits in Events and Orchestrator take precedence after the first install. */
export function initialAutomation(snapshot: TeamSnapshot) {
	const { template, started } = snapshot;
	validateTemplate(template);
	const { review, rules } = coordination(template, slotName, key => template.strategy.stages.findIndex(s => s.key === key) + 1, true);
	const schedules: Schedule[] = rules.map(r => ({
		...r, count: 0, logOnly: false, enabled: false,
		next: r.when === 'once' || r.when === 'interval' ? started + r.minutes * 60000 : undefined
	}));
	return { review, schedules };
}

/** Copy only author-controlled configuration. Live grants, run times, conversation text,
 * review evidence, checked-out paths, model credentials and agent briefs stay behind. */
export function captureTeam(record: ISessionRecord, rules: readonly Rule[], review: ReviewSettings, now: number) {
	const active = record.agents.filter(a => !record.removed.includes(a.name));
	if (!active.length) { throw new Error('This session has no members to capture.'); }
	if (new Set(active.map(a => a.folder)).size !== 1) { throw new Error('A Team uses one project folder. This session spans multiple folders.'); }
	const ref = (name: string) => name ? '@' + name : '';
	const tasks = record.plan?.tasks ?? [];
	const key = (id: number) => 'stage-' + id;
	const team: Team = {
		name: 'Session copy',
		context: record.team?.template.context ?? '',
		members: active.map(a => ({
			slot: a.name, role: a.work?.roleId ?? 'none', host: a.host, model: a.inference ?? '', isolated: !!a.isolated,
			tasksFrom: a.tasksFrom.map(ref), remind: !!a.work?.remind
		})),
		strategy: {
			definition: record.plan?.definition ?? '',
			stages: tasks.map(t => ({
				key: key(t.id), title: t.title, doneWhen: t.doneWhen, owner: ref(t.owner),
				needs: t.needs.map(key), reviewers: t.mr?.reviewers.map(ref) ?? []
			}))
		},
		orchestration: { meetings: [], alerts: [], prompt: review.prompt, tokens: review.tokens, dollars: review.dollars, investigate: review.investigate }
	};
	const skipped: string[] = [];
	for (const r of rules) {
		const m = r.meeting;
		if (r.action === 'start_meeting' && m && (r.when === 'manual' || r.when === 'interval' || r.when === 'once')) {
			// An elapsed one-off can be convened again only by hand.
			const when = r.when === 'once' && (!r.next || r.next <= now) ? 'manual' : r.when;
			team.orchestration.meetings.push({
				name: r.name, agenda: r.text, sender: m.sender === '@sona' ? '@sona' : ref(m.sender), attendees: m.attendees.map(ref), facilitator: m.facilitator,
				rounds: m.rounds, when, minutes: when === 'once' ? Math.ceil((r.next! - now) / 60000) : r.when === 'interval' ? r.minutes : 30
			});
		} else if (r.action === 'notify' && ((r.agent && (r.when === 'agent.idle' || r.when === 'agent.rate_limited')) ||
			(r.task && (r.when === 'task.unblocked' || r.when === 'task.completed')))) {
			team.orchestration.alerts.push({ when: r.when as TeamAlert['when'], target: r.agent ? ref(r.agent) : key(r.task!), text: r.text });
		} else { skipped.push(r.name); }
	}
	return { team, skipped };
}
