// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { $, addDisposableListener, append } from '../../../../base/browser/dom.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { HOSTS } from './agentNames.js';
import { triggers } from './eventRules.js';
import { member, Part, Team, TeamAlert, TeamEnvironment } from './teams.js';

export const headings = { context: 'Context', members: 'Members', strategy: 'Strategy', orchestration: 'Orchestration' };

/** The controls edit a private copy. Only structural changes replace the form, so typing retains focus. */
export class TeamForm extends DisposableStore {
	constructor(private readonly changed: (redraw: boolean) => void) { super(); }

	button(parent: HTMLElement, label: string, click: () => void): HTMLButtonElement {
		const b = append(parent, $<HTMLButtonElement>('button', { type: 'button' }, label));
		this.add(addDisposableListener(b, 'click', click));
		return b;
	}

	private text(parent: HTMLElement, label: string, value: string, update: (s: string) => void, rows = 0): void {
		const field = append(parent, $('label', undefined, label));
		const control = rows ? append(field, $<HTMLTextAreaElement>('textarea', { rows })) : append(field, $<HTMLInputElement>('input'));
		control.value = value;
		control.setAttribute('aria-label', label);
		this.add(addDisposableListener(control, 'input', () => { update(control.value); this.changed(false); }));
	}

	select(parent: HTMLElement, label: string, value: string, options: readonly { id: string; label: string }[], update: (s: string) => void, showLabel = true): HTMLSelectElement {
		const field = append(parent, $('label', undefined, showLabel ? label : ''));
		const select = append(field, $<HTMLSelectElement>('select', { 'aria-label': label }));
		if (!options.some(o => o.id === value)) { append(select, $('option', { value }, value ? 'Missing · ' + value : 'Choose…')); }
		for (const o of options) { append(select, $('option', { value: o.id }, o.label)); }
		select.value = value;
		this.add(addDisposableListener(select, 'change', () => update(select.value)));
		return select;
	}

	private toggle(parent: HTMLElement, label: string, checked: boolean, update: (checked: boolean) => void): void {
		const field = append(parent, $('label.team-check'));
		const box = append(field, $<HTMLInputElement>('input', { type: 'checkbox', 'aria-label': label }));
		box.checked = checked;
		field.append(label);
		this.add(addDisposableListener(box, 'change', () => { update(box.checked); this.changed(false); }));
	}

	private references(parent: HTMLElement, title: string, selected: string[], choices: string[]): void {
		const row = append(parent, $('fieldset.team-refs'));
		append(row, $('legend', undefined, title));
		const all = new Set([...choices, ...selected]);
		if (!all.size) { append(row, $('span.detail', undefined, 'None available')); }
		for (const id of all) {
			this.toggle(row, id, selected.includes(id), checked => {
				if (checked) { selected.push(id); } else { selected.splice(selected.indexOf(id), 1); }
			});
		}
	}

	private entry<T>(parent: HTMLElement, title: string, list: T[], index: number): HTMLElement {
		const entry = append(parent, $('section.team-entry'));
		const heading = append(entry, $('.team-row'));
		append(heading, $('h3', undefined, title));
		this.button(heading, 'Remove', () => { list.splice(index, 1); this.changed(true); }).setAttribute('aria-label', 'Remove ' + title);
		return entry;
	}

	render(parent: HTMLElement, key: Part, team: Team, env: TeamEnvironment, rename: (kind: 'slot' | 'stage', old: string) => void): void {
		const { members, strategy, orchestration } = team;
		const slots = members.map(m => '@' + m.slot);
		const names = (ids: string[]) => ids.map(id => ({ id, label: id }));
		const field = (node: HTMLElement, label: string, value: string, ids: string[], update: (s: string) => void) =>
			this.select(node, label, value, names(ids), s => { update(s); this.changed(false); });
		if (key === 'context') {
			append(parent, $('p.detail', undefined, 'Start each block with ## and a lowercase key, for example ## accessibility. Team blocks reach every member. Project Context stays with the folder.'));
			this.text(parent, 'Shared instructions', team.context, s => team.context = s, 9);
		} else if (key === 'members') {
			append(parent, $('p.detail', undefined, 'Roles guide behavior. Only the selected senders can delegate tasks to that member. A shared checkout allows edits.'));
			members.forEach((m, i) => {
				const item = this.entry(parent, '@' + m.slot, members, i);
				const row = append(item, $('.team-grid'));
				this.button(row, 'Rename slot…', () => rename('slot', m.slot));
				this.select(row, 'Role', m.role, [{ id: 'none', label: 'No specialist role' }, ...env.roles.map(r => ({ id: r.id, label: r.name }))], s => { m.role = s; this.changed(false); });
				this.select(row, 'Host', m.host, HOSTS, s => { m.host = s; m.model = ''; this.changed(true); });
				if (m.host === 'model' || m.host === 'server') {
					const models = env.models.filter(v => (v.runtime === 'API') === (m.host === 'server'));
					this.select(row, 'Configured model', m.model, models.map(v => ({ id: v.id, label: v.name })), s => { m.model = s; this.changed(false); });
				}
				this.toggle(item, 'Separate Git worktree', m.isolated, b => m.isolated = b);
				this.toggle(item, 'Remind once for an assigned objective', !!m.remind, b => m.remind = b);
				this.references(item, 'Accept tasks from', m.tasksFrom, slots.filter(s => s !== '@' + m.slot));
			});
			this.button(parent, 'Add member', () => {
				let n = 1;
				while (slots.includes('@member-' + n)) { n++; }
				members.push(member('member-' + n, 'codex', 'developer'));
				this.changed(true);
			}).disabled = members.length >= 16;
		} else if (key === 'strategy') {
			this.text(parent, 'Definition of Done', strategy.definition, s => strategy.definition = s, 2);
			const stages = strategy.stages;
			stages.forEach((s, i) => {
				const item = this.entry(parent, 'Stage ' + (i + 1) + ' · ' + s.key, stages, i);
				const row = append(item, $('.team-grid'));
				this.button(row, 'Rename stage…', () => rename('stage', s.key));
				field(row, 'Owner', s.owner, slots, v => s.owner = v);
				this.text(item, 'Objective', s.title, v => s.title = v);
				this.text(item, 'Done when', s.doneWhen, v => s.doneWhen = v, 2);
				this.references(item, 'Requires completed stages', s.needs, stages.filter(other => other !== s).map(other => other.key));
				this.references(item, 'Required candidate reviewers', s.reviewers, slots);
			});
			this.button(parent, 'Add stage', () => {
				let n = 1;
				while (stages.some(s => s.key === 'stage-' + n)) { n++; }
				stages.push({ key: 'stage-' + n, owner: slots[0] ?? '', title: '', doneWhen: '', reviewers: [], needs: [] });
				this.changed(true);
			}).disabled = stages.length >= 100;
		} else {
			const { meetings, alerts } = orchestration;
			const schedules = [{ id: 'manual', label: 'Manual' }, { id: 'once', label: 'Once after start' }, { id: 'interval', label: 'Recurring' }];
			append(parent, $('p.detail', undefined, 'Choose a worker or pair sona in Chat to send questions. Orchestrator minutes require a configured review model. Schedules are relative to session start.'));
			meetings.forEach((m, i) => {
				const item = this.entry(parent, 'Meeting ' + (i + 1), meetings, i);
				const row = append(item, $('.team-grid'));
				this.text(row, 'Meeting name', m.name, s => m.name = s);
				field(row, 'Sender', m.sender ?? '', ['@sona', ...slots], s => m.sender = s);
				this.select(row, 'Facilitator', m.facilitator ?? 'human', [{ id: 'human', label: 'Human' }, { id: 'orchestrator', label: 'Orchestrator' }], s => {
					m.facilitator = s === 'human' ? 'human' : 'orchestrator';
					this.changed(false);
				});
				field(row, 'Rounds', String(m.rounds), ['1', '2'], s => m.rounds = s === '1' ? 1 : 2);
				this.select(row, 'Schedule', m.when, schedules, s => { m.when = s as typeof m.when; this.changed(true); });
				if (m.when !== 'manual') { this.text(row, m.when === 'once' ? 'Delay (minutes)' : 'Every (minutes)', String(m.minutes), s => m.minutes = Number(s)); }
				this.references(item, 'Attendees', m.attendees, slots);
				this.text(item, 'Agenda', m.agenda, s => m.agenda = s, 2);
			});
			this.button(parent, 'Add meeting', () => {
				meetings.push({ name: 'Check-in', sender: slots[0] ?? '', attendees: slots.slice(1), agenda: '', rounds: 1, when: 'manual', minutes: 30 });
				this.changed(true);
			}).disabled = meetings.length >= 100;
			const events: TeamAlert['when'][] = ['agent.idle', 'agent.rate_limited', 'task.unblocked', 'task.completed'];
			alerts.forEach((a, i) => {
				const item = this.entry(parent, 'Notification ' + (i + 1), alerts, i);
				const row = append(item, $('.team-grid'));
				this.select(row, 'Event', a.when, events.map(id => ({ id, label: triggers[id] })), s => {
					a.when = s as TeamAlert['when']; a.target = ''; this.changed(true);
				});
				const byTask = a.when.startsWith('task.');
				field(row, byTask ? 'Stage' : 'Member', a.target, byTask ? strategy.stages.map(s => s.key) : slots, s => a.target = s);
				this.text(item, 'Notification text', a.text, s => a.text = s);
			});
			this.button(parent, 'Add notification', () => {
				alerts.push({ when: 'agent.idle', target: slots[0] ?? '', text: '' });
				this.changed(true);
			}).disabled = alerts.length >= 100;
			const review = append(parent, $('section.team-entry'));
			append(review, $('h3', undefined, 'Supervised Orchestrator'));
			this.text(review, 'Review prompt', orchestration.prompt, s => orchestration.prompt = s, 4);
			const budgets = append(review, $('.team-grid'));
			this.text(budgets, 'Token limit', String(orchestration.tokens), s => orchestration.tokens = Number(s));
			this.text(budgets, 'Cost limit (USD)', String(orchestration.dollars), s => orchestration.dollars = Number(s));
			this.toggle(review, 'Propose investigative questions for approval', orchestration.investigate, b => orchestration.investigate = b);
		}
	}
}
