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
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { defaultCheckboxStyles, defaultInputBoxStyles, defaultSelectBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { briefOf, IAgentGoals, LONGEST_BRIEF } from './agentGoals.js';
import { IAgentRoles, IRole, STANDARD_ROLES } from './agentRoles.js';
import { IAgentSessions, IAgentWork } from './agentSessions.js';
import { displayName } from './elasticMessageModel.js';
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
export function renderGoalFields(body: HTMLElement, { goal, work }: IGoalForm, others: readonly IAgentWork[], roles: readonly IRole[], contextViewService: IContextViewService, setValid: (valid: boolean) => void, store: DisposableStore): () => IGoalForm {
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
	const roleLabel = localize('goal.role', "Role");
	const select = store.add(new SelectBox(choices.map(({ name }) => ({ text: name || localize('goal.role.none', "No Role") })), chosen, contextViewService, defaultSelectBoxStyles, { ariaLabel: roleLabel }));
	select.render(append(field(roleLabel), $('div')));
	const instructionsLabel = localize('goal.instructions', "Instructions of the Role");
	const instructionsField = field(instructionsLabel);
	const instructions = append(instructionsField, $<HTMLTextAreaElement>('textarea.sona-text', { rows: 5, 'aria-label': instructionsLabel }));
	append(instructionsField, $('p.hint', undefined, localize('goal.instructions.hint', "A change here is for this agent only. The command Agents: Roles changes the roles themselves.")));
	const showRole = () => {
		instructions.value = choices[chosen].instructions;
		instructionsField.style.display = choices[chosen].name ? '' : 'none';
	};
	store.add(select.onDidSelect(({ index }) => { chosen = index; showRole(); check(); }));
	store.add(addDisposableListener(instructions, 'input', () => { choices[chosen] = { ...choices[chosen], instructions: instructions.value }; check(); }));

	const readObjective = text(localize('goal.objective', "Objective"), work.objective, localize('goal.objective.hint', "The one result this agent is to reach now"));
	const readDone = text(localize('goal.done', "Reached When"), work.doneWhen, localize('goal.done.hint', "Something that can be checked, such as a test that passes"));
	const row = append(append(body, $('.field')), $('.other'));
	const label = localize('goal.remind', "Remind It Once If It Stops Before");
	const box = store.add(new Checkbox(label, work.remind, defaultCheckboxStyles));
	append(row, box.domNode);
	store.add(addDisposableListener(append(row, $('span', undefined, label)), 'click', () => box.checked = !box.checked));
	append(body, $('p.detail', undefined, localize('goal.remind.detail', "After 90 seconds of rest without a known reason. A reminder uses some of your plan.")));
	const problem = append(body, $('p.hint.problem', { 'aria-live': 'polite' }));

	const read = () => ({ goal: readGoal(), work: { roleId: choices[chosen].id, role: choices[chosen].name, instructions: choices[chosen].name ? choices[chosen].instructions.trim() : '', objective: readObjective(), doneWhen: readDone(), remind: box.checked } });
	const check = () => {
		const { goal, work } = read();
		// The goal is told to all of them.
		const length = Math.max(...[work, ...others].map(work => briefOf(goal, { ...work, reached: false }).length));
		const fits = length <= LONGEST_BRIEF;
		problem.textContent = fits ? '' : localize('goal.long', "This is too long to tell an agent: {0} of {1} characters in all.", length, LONGEST_BRIEF);
		setValid(fits);
	};
	showRole();
	check();
	return read;
}

/** Changes what an agent is there for. One that runs is told with its next step. */
export async function editGoal(accessor: ServicesAccessor, agent: string): Promise<void> {
	const goals = accessor.get(IAgentGoals);
	const contextViewService = accessor.get(IContextViewService);
	const instantiationService = accessor.get(IInstantiationService);
	const others = (accessor.get(IAgentSessions).record?.agents ?? []).filter(({ name, work }) => work && name !== agent).map(({ work }) => work!);
	const roles = await rolesToChoose(accessor);
	const store = new DisposableStore();
	let read!: () => IGoalForm;
	try {
		const form = instantiationService.invokeFunction(createForm, localize('goal.title', "Goal of {0}", displayName(agent)), localize('goal.save', "Save"), store, (body: HTMLElement) => {
			read = renderGoalFields(body, { goal: goals.goal, work: goals.workOf(agent) ?? NO_WORK }, others, roles, contextViewService, valid => form.setValid(valid), store);
		});
		if (await form.show()) {
			const { goal, work } = read();
			await goals.set(agent, goal, work);
		}
	} finally {
		store.dispose();
	}
}
