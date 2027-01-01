/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import './media/elasticMessage.css';
import { $, addDisposableListener, append } from '../../../../base/browser/dom.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputBox.js';
import { SelectBox } from '../../../../base/browser/ui/selectBox/selectBox.js';
import { Checkbox } from '../../../../base/browser/ui/toggle/toggle.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultCheckboxStyles, defaultInputBoxStyles, defaultSelectBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { briefOf, IAgentGoals, LONGEST_BRIEF } from './agentGoals.js';
import { IAgentRoles, IRole, STANDARD_ROLES } from './agentRoles.js';
import { IAgentSessions, memberContext, IAgentWork } from './agentSessions.js';
import { displayName } from './elasticMessageModel.js';
import { expandRole, memberInstructions, projectBlocks } from './roleContext.js';
import { createForm } from './forms.js';

export interface IGoalForm {
	readonly goal: string;
	readonly work: IAgentWork;
}

export const NO_WORK: IAgentWork = { role: '', objective: '', doneWhen: '', remind: false };

/** The roles to choose from. If the person's own cannot be read, an agent can start all the same. */
export function rolesToChoose(accessor: ServicesAccessor): Promise<readonly IRole[]> {
	const notificationService = accessor.get(INotificationService);
	return accessor.get(IAgentRoles).all().catch(error => { notificationService.warn(error.message); return STANDARD_ROLES; });
}

/**
 * The part of a form that says what an agent is there for. All of it may stay empty. Answers what stands in it now.
 * `setValid` hears whether all of it can be told.
 */
export function renderGoalFields(body: HTMLElement, { goal, work }: IGoalForm, others: readonly IAgentWork[], roles: readonly IRole[], contextViewService: IContextViewService, setValid: (valid: boolean) => void, store: DisposableStore, blocks: () => ReadonlyMap<string, string>, openRoles?: (id?: string) => void, initialRole?: string): (() => IGoalForm) & { refresh(): void } {
	const field = (label: string) => {
		const field = append(body, $('.field'));
		append(field, $('.label', undefined, label));
		return field;
	};
	const text = (label: string, value: string, placeholder: string) => {
		const input = store.add(new InputBox(field(label), undefined, { ariaLabel: label, placeholder, inputBoxStyles: defaultInputBoxStyles }));
		input.value = value;
		store.add(input.onDidChange(() => check()));
		return () => input.value.trim();
	};
	const readGoal = text(localize('goal.session', "Goal of This Session"), goal, localize('goal.session.hint', "What all agents here work toward"));

	// The role that the agent has may be gone from the list, or have another text by now. It keeps what it was given.
	const none = { id: undefined, name: '', instructions: '' };
	const given = { id: work.roleId, name: work.role, instructions: work.instructions ?? '' };
	const choices = [none, ...roles.map(({ id, name, instructions }) => ({ id, name, instructions }))];
	let chosen = choices.findIndex(({ id, name }) => given.id ? id === given.id : name === given.name);
	if (chosen < 0) {
		chosen = choices.push(given) - 1;
	} else if (chosen > 0) {
		choices[chosen] = given;
	}
	if (initialRole) {
		chosen = Math.max(0, choices.findIndex(choice => choice.id === initialRole));
	}
	const roleLabel = localize('goal.role', "Role");
	const select = store.add(new SelectBox(choices.map(({ name }) => ({ text: name || localize('goal.role.none', "No Role") })), chosen, contextViewService, defaultSelectBoxStyles, { ariaLabel: roleLabel }));
	const rowRole = append(field(roleLabel), $('.sona-role-picker'));
	select.render(append(rowRole, $('div')));
	let problemText = '';
	let resolved = '';
	let showRole: () => void;
	const resolve = () => {
		const choice = choices[chosen];
		problemText = '';
		try {
			resolved = choice === given ? given.instructions : expandRole(choice.instructions, blocks());
		} catch (error) {
			problemText = error.message;
			resolved = '';
		}
	};
	if (openRoles) {
		const link = append(rowRole, $<HTMLButtonElement>('button.sona-role-link', { type: 'button' }, localize('roles.open', "Edit Roles")));
		store.add(addDisposableListener(link, 'click', () => openRoles(choices[chosen].id)));
		showRole = resolve;
	} else {
		const label = localize('goal.instructions', "Instructions of the Role");
		const wrapper = field(label);
		const instructions = append(wrapper, $<HTMLTextAreaElement>('textarea.sona-text', { rows: 9, 'aria-label': label }));
		append(wrapper, $('p.hint', undefined, localize('goal.instructions.hint', "Only this agent receives these edits. Use Roles to change the template.")));
		const edits = new Map<number, string>();
		showRole = () => {
			resolve();
			resolved = edits.get(chosen) ?? resolved;
			instructions.value = resolved;
			instructions.disabled = !!problemText;
			wrapper.hidden = !choices[chosen].name;
		};
		store.add(addDisposableListener(instructions, 'input', () => {
			resolved = instructions.value;
			edits.set(chosen, resolved);
			check();
		}));
	}
	store.add(select.onDidSelect(({ index }) => { chosen = index; showRole(); check(); }));

	const readObjective = text(localize('goal.objective', "Objective"), work.objective, localize('goal.objective.hint', "The one result this agent is to reach now"));
	const readDone = text(localize('goal.done', "Reached When"), work.doneWhen, localize('goal.done.hint', "Something that can be checked, such as a test that passes"));
	const row = append(append(body, $('.field')), $('.other'));
	const label = localize('goal.remind', "Remind It Once If It Stops Before");
	const box = store.add(new Checkbox(label, work.remind, defaultCheckboxStyles));
	append(row, box.domNode);
	store.add(addDisposableListener(append(row, $('span', undefined, label)), 'click', () => box.checked = !box.checked));
	append(body, $('p.detail', undefined, localize('goal.remind.detail', "After 90 seconds of rest without a known reason. A reminder uses some of your plan.")));
	const problem = append(body, $('p.hint.problem', { 'aria-live': 'polite' }));

	const read = () => ({ goal: readGoal(), work: { roleId: choices[chosen].id, role: choices[chosen].name, instructions: choices[chosen].name ? resolved.trim() : '', objective: readObjective(), doneWhen: readDone(), remind: box.checked } });
	const check = () => {
		const { goal, work } = read();
		// The goal is told to all of them.
		const length = Math.max(...[work, ...others].map(work => briefOf(goal, { ...work, reached: false }).length));
		const fits = !problemText && length <= LONGEST_BRIEF;
		problem.textContent = fits ? '' : problemText || localize('goal.long', "This is too long to tell an agent: {0} of {1} characters in all.", length, LONGEST_BRIEF);
		setValid(fits);
	};
	showRole();
	check();
	return Object.assign(read, { refresh: () => { showRole(); check(); } });
}

/** Changes what an agent is there for. One that runs is told with its next step. */
export async function editGoal(accessor: ServicesAccessor, agent: string): Promise<void> {
	const goals = accessor.get(IAgentGoals);
	const contextViewService = accessor.get(IContextViewService);
	const instantiationService = accessor.get(IInstantiationService);
	const others = (accessor.get(IAgentSessions).record?.agents ?? []).filter(({ name, work }) => work && name !== agent).map(({ work }) => work!);
	const roleService = accessor.get(IAgentRoles);
	const folder = accessor.get(IAgentSessions).record?.agents.find(a => a.name === agent)?.folder;
	const roles = await rolesToChoose(accessor);
	const blocks = projectBlocks(folder ? await roleService.context(folder) : '');
	const store = new DisposableStore();
	let read!: () => IGoalForm;
	try {
		const form = instantiationService.invokeFunction(createForm, localize('goal.title', "Goal of {0}", displayName(agent)), localize('goal.save', "Save"), store, (body: HTMLElement) => {
			read = renderGoalFields(body, { goal: goals.goal, work: goals.workOf(agent) ?? NO_WORK }, others, roles, contextViewService, valid => form.setValid(valid), store, () => blocks);
		});
		if (await form.show()) {
			const { goal, work } = read();
			await goals.set(agent, goal, work);
		}
	} finally {
		store.dispose();
	}
}

/** Compare the pinned assignment with the current template. Names can be reused after deletion. */
export function roleUpdate(work: IAgentWork, roles: readonly IRole[], context: string, team = ''): IAgentWork | undefined {
	if (!work.roleId) { return undefined; }
	const role = roles.find(r => r.id === work.roleId);
	if (!role) { throw new Error(localize('role.missing', "The assigned role was removed. Use Goal to choose a role.")); }
	const instructions = memberInstructions(team, context)(role.instructions);
	if (role.name === work.role && instructions === (work.instructions ?? '')) { return undefined; }
	return { ...work, role: role.name, instructions };
}

export async function refreshInstructions(accessor: ServicesAccessor, agent: string): Promise<void> {
	const goals = accessor.get(IAgentGoals);
	const sessions = accessor.get(IAgentSessions);
	const roles = accessor.get(IAgentRoles);
	const dialogs = accessor.get(IDialogService);
	const before = goals.workOf(agent);
	const goal = goals.goal;
	const session = sessions.id;
	const folder = sessions.record?.agents.find(a => a.name === agent)?.folder;
	if (!before || !folder) { return; }
	const current = () => sessions.id === session && goals.goal === goal && goals.workOf(agent) === before &&
		sessions.record?.agents.some(a => a.name === agent && a.folder === folder) === true && !sessions.record.removed.includes(agent);
	const read = async () => roleUpdate(before, await roles.all(), await roles.context(folder), memberContext(sessions.record, agent));
	const next = await read();
	if (!next || !current()) { return; }
	const question = await dialogs.confirm({
		message: localize('role.refresh', "Refresh the brief for {0}?", displayName(agent)),
		detail: localize('role.replace', "Replace the assigned role and any individual edits with the following instructions. The objective stays the same. This does not start a new turn.\n\n{0}\n{1}", next.role, next.instructions ?? ''),
		primaryButton: localize('role.confirm', "Refresh Brief")
	});
	if (!question.confirmed) { return; }
	const latest = await read();
	if (!current() || latest?.role !== next.role || latest.instructions !== next.instructions) {
		throw new Error(localize('role.stale', "The role, project context or assignment changed. Review the brief again."));
	}
	await goals.set(agent, goal, next, current);
}
