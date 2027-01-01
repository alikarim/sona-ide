// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { $, append } from '../../../../base/browser/dom.js';
import { TeamForm } from './teamForm.js';
import { blankCheck, checkKinds, contractKeys, contractLabels, EditableCheck, TaskContract } from './verification.js';

export function entries(value: string): string[] {
	return value.split('\n').filter(s => s.trim());
}

export function contractSection(parent: HTMLElement, task: TaskContract) {
	const section = append(parent, $<HTMLDetailsElement>('details'));
	section.open = contractKeys.some(k => task[k]?.length);
	append(section, $('summary', undefined, 'Task details · optional'));
	append(section, $('p.detail', undefined, 'One entry per line, up to 10 per field and 300 characters each. Write scope advises on overlap. It does not restrict file access.'));
	return section;
}

export function contractForm(parent: HTMLElement, form: TeamForm, task: TaskContract, change: (patch: TaskContract) => void) {
	const section = contractSection(parent, task);
	for (const key of contractKeys) {
		form.text(section, contractLabels[key], task[key]?.join('\n') ?? '', v => change({ [key]: entries(v) }), 2);
	}
}

/** Both the planning draft and a later specification revision edit the same structure. */
export function verificationForm(parent: HTMLElement, form: TeamForm, checks: EditableCheck[], requirements: string[], redraw: () => void) {
	append(parent, $('h3.verification-title', undefined, 'Verification Plan'));
	append(parent, $('p.detail', undefined, 'Link every requirement. Describe the expected result before implementation. Sona does not run commands from these fields.'));
	for (const c of checks) {
		const card = append(parent, $('section.team-entry'));
		const head = append(card, $('.team-row'));
		append(head, $('h3', undefined, c.id));
		form.button(head, 'Remove check', () => { checks.splice(checks.indexOf(c), 1); redraw(); });
		const row = append(card, $('.team-grid'));
		form.text(row, 'Check title', c.title, v => c.title = v);
		form.select(row, 'Check kind', c.kind ?? '', [{ id: '', label: 'Unspecified' }, ...checkKinds.map(kind => ({ id: kind, label: kind }))], value => {
			const kind = checkKinds.find(k => k === value);
			if (kind) { c.kind = kind; } else { delete c.kind; }
			redraw();
		});
		form.text(card, 'Verification method', c.method, v => c.method = v);
		form.text(card, 'Expected evidence', c.expectedEvidence, v => c.expectedEvidence = v);
		form.text(card, 'Check invariants (one per line)', c.invariants.join('\n'), v => c.invariants = entries(v), 2);
		const links = append(card, $('fieldset.team-refs'));
		append(links, $('legend', undefined, 'Verifies'));
		for (const id of requirements) {
			form.toggle(links, id, c.requirements.includes(id), v => {
				if (v) { c.requirements.push(id); } else { c.requirements.splice(c.requirements.indexOf(id), 1); }
			});
		}
	}
	form.button(append(parent, $('.team-row')), 'Add verification check', () => {
		let number = 1;
		while (checks.some(c => c.id === blankCheck(number).id)) { number++; }
		checks.push(blankCheck(number, requirements.length === 1 ? [...requirements] : []));
		redraw();
	}).disabled = checks.length >= 100;
}
