// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { $, append } from '../../../../base/browser/dom.js';
import type { IRole } from './agentRoles.js';
import { blankRule, blankTask, GoalDraft, removeItem } from './goalPlanning.js';
import { TeamForm } from './teamForm.js';

export function scenarios(body: HTMLElement, form: TeamForm, draft: GoalDraft, changed: () => void): void {
	form.text(body, 'Specification title', draft.title, v => draft.title = v);
	draft.questions.forEach((q, i) => {
		const row = append(body, $('.team-entry.team-row'));
		append(row, $('span.team-message', undefined, 'Open question · ' + q));
		form.button(row, 'Resolved in spec', () => { draft.questions.splice(i, 1); changed(); });
	});
	draft.requirements.forEach((r, i) => {
		const card = append(body, $('section.team-entry'));
		const head = append(card, $('.team-row'));
		append(head, $('h3', undefined, 'R' + (i + 1) + ' · Acceptance scenario'));
		form.button(head, 'Remove requirement', () => { removeItem(draft, 'requirements', i); changed(); });
		form.text(card, 'Requirement', r.rule, v => r.rule = v);
		const row = append(card, $('.team-grid'));
		form.text(row, 'Given', r.given, v => r.given = v);
		form.text(row, 'When', r.when, v => r.when = v);
		form.text(row, 'Then', r.then, v => r.then = v);
		form.text(card, 'Verification method and expected evidence', r.test, v => r.test = v);
		form.text(card, 'Design decision and rationale (optional)', r.design ?? '', v => r.design = v);
	});
	form.button(body, 'Add requirement', () => { draft.requirements.push(blankRule()); changed(); }).disabled = draft.requirements.length >= 100;
}

export function objectives(body: HTMLElement, form: TeamForm, draft: GoalDraft, roles: readonly IRole[], changed: () => void): void {
	const choose = (root: HTMLElement, label: string, items: string[], ids: number[], omit?: number) => {
		const group = append(root, $('fieldset.team-refs'));
		append(group, $('legend', undefined, label));
		items.forEach((item, i) => {
			if (i === omit) { return; }
			form.toggle(group, item, ids.includes(i + 1), v => {
				if (v) { ids.push(i + 1); } else { ids.splice(ids.indexOf(i + 1), 1); }
			});
		});
	};
	draft.tasks.forEach((task, i) => {
		const card = append(body, $('section.team-entry'));
		const row = append(card, $('.team-row'));
		append(row, $('h3', undefined, 'Task ' + (i + 1)));
		form.button(row, 'Remove task', () => { removeItem(draft, 'tasks', i); changed(); });
		const fields = append(card, $('.team-grid'));
		form.text(fields, 'Objective', task.title, v => task.title = v);
		form.select(fields, 'Requested role', task.role, roles.map(r => ({ id: r.id, label: r.name })), v => { task.role = v; changed(); });
		form.text(card, 'Done when', task.doneWhen, v => task.doneWhen = v);
		choose(card, 'Requirements covered', draft.requirements.map((r, n) => 'R' + (n + 1) + ' · ' + r.rule), task.requirements);
		if (draft.tasks.length > 1) {
			choose(card, 'Wait for completed tasks', draft.tasks.map((t, n) => (n + 1) + ' · ' + t.title), task.needs, i);
		}
	});
	form.button(body, 'Add task', () => {
		const task = blankTask();
		if (draft.requirements.length !== 1) { task.requirements = []; }
		draft.tasks.push(task);
		changed();
	}).disabled = draft.tasks.length >= 100;
}

export function workSummary(body: HTMLElement, draft: GoalDraft, roles: readonly IRole[]): void {
	const spec = append(body, $('section.team-entry'));
	append(spec, $('h3', undefined, draft.title));
	append(spec, $('p', undefined, draft.goal));
	for (const [i, r] of draft.requirements.entries()) {
		append(spec, $('strong', undefined, 'R' + (i + 1) + ' · ' + r.rule));
		append(spec, $('p.detail', undefined, 'Given ' + r.given + ' · When ' + r.when + ' · Then ' + r.then));
		append(spec, $('p', undefined, 'Verify · ' + r.test));
		if (r.design) { append(spec, $('p', undefined, 'Design · ' + r.design)); }
		append(spec, $('p.detail', undefined, 'Covered by ' + draft.tasks.flatMap((t, index) => t.requirements.includes(i + 1) ? ['Task ' + (index + 1)] : []).join(', ')));
	}
	for (const [i, t] of draft.tasks.entries()) {
		const card = append(body, $('section.team-entry'));
		append(card, $('h3', undefined, (i + 1) + ' · ' + t.title));
		append(card, $('p.detail', undefined, [roles.find(r => r.id === t.role)?.name, t.requirements.map(n => 'R' + n).join(', '),
			t.needs.length ? 'After ' + t.needs.join(', ') : 'No prerequisites'].join(' · ')));
		append(card, $('p', undefined, 'Done when · ' + t.doneWhen));
	}
}
