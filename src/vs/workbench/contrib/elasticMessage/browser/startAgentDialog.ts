/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import './media/elasticMessage.css';
import { $, addDisposableListener, append, clearNode } from '../../../../base/browser/dom.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputBox.js';
import { SelectBox } from '../../../../base/browser/ui/selectBox/selectBox.js';
import { Checkbox } from '../../../../base/browser/ui/toggle/toggle.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IEmAgent } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { defaultCheckboxStyles, defaultInputBoxStyles, defaultSelectBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IWorkspaceFolder } from '../../../../platform/workspace/common/workspace.js';
import { freeName, HOSTS, inProject, nameFrom, nameProblem } from './agentNames.js';
import { IRole } from './agentRoles.js';
import { IAgentWork } from './agentSessions.js';
import { displayName } from './elasticMessageModel.js';
import { createForm } from './forms.js';
import { IGoalForm, NO_WORK, renderGoalFields } from './goalFields.js';

export interface IStartAgentForm {
	readonly agents: readonly IEmAgent[];
	/** Also those that were removed: their names are taken. */
	readonly allAgents: readonly IEmAgent[];
	readonly folders: readonly { readonly folder: IWorkspaceFolder; readonly project: string }[];
	readonly host?: string;
	/** Of an agent that is started again. */
	readonly name?: string;
	/** As it was started before. The person sees it and can change it. */
	readonly folder?: string;
	readonly isolated?: boolean;
	readonly inference?: string;
	readonly models?: readonly { id: string; server: boolean; label: string }[];
	readonly tasksFrom?: readonly string[];
	/** What the other agents of the session are there for. */
	readonly others: readonly IAgentWork[];
	/** Of this session, for all its agents. */
	readonly goal: string;
	readonly work?: IAgentWork;
	readonly roles: readonly IRole[];
}

export interface IStartAgentAnswer extends IGoalForm {
	readonly host: string;
	readonly name: string;
	readonly tasksFrom: readonly string[];
	readonly folder: IWorkspaceFolder;
	readonly isolated: boolean;
	readonly inference?: string;
}

export async function askHowToStart(accessor: ServicesAccessor, form: IStartAgentForm): Promise<IStartAgentAnswer | undefined> {
	const contextViewService = accessor.get(IContextViewService);
	const store = new DisposableStore();
	let host = Math.max(0, HOSTS.findIndex(host => host.id === form.host));
	let folder = Math.max(0, form.folders.findIndex(({ folder }) => folder.uri.toString() === form.folder));
	let typed = form.name ?? freeName(HOSTS[host].id, form.allAgents);
	let ownName = !!form.name;
	const tasksFrom = new Set(form.tasksFrom);
	let input!: InputBox;
	let read!: () => IGoalForm;
	let goalFits = true;
	let isolated = !!form.isolated;
	let inference = form.inference;

	const renderBody = (body: HTMLElement) => {
		const field = (label: string) => {
			const element = append(body, $('.field'));
			append(element, $('.label', undefined, label));
			return element;
		};
		const select = (label: string, options: readonly string[], selected: number, change: (index: number) => void) => {
			const box = store.add(new SelectBox(options.map(text => ({ text })), selected, contextViewService, defaultSelectBoxStyles, { ariaLabel: label }));
			box.render(append(field(label), $('div')));
			store.add(box.onDidSelect(({ index }) => change(index)));
		};

		select(localize('provider', "Provider"), HOSTS.map(host => host.label), host, index => {
			host = index;
			checkout.hidden = HOSTS[host].id !== 'codex';
			selectModel();
			check();
			if (!ownName) {
				input.value = freeName(HOSTS[host].id, form.allAgents);
				ownName = false;
			}
		});
		const modelChoice = field(localize('inference.model', "Model"));
		const isModel = () => ['model', 'server'].includes(HOSTS[host].id);
		const choice = store.add(new SelectBox([], 0, contextViewService, defaultSelectBoxStyles, { ariaLabel: localize('inference.model', "Model") }));
		choice.render(append(modelChoice, $('div')));
		let models: IStartAgentForm['models'];
		const selectModel = () => {
			modelChoice.hidden = !isModel();
			models = (form.models ?? []).filter(m => m.server === (HOSTS[host].id === 'server'));
			inference = models.find(m => m.id === form.inference)?.id;
			const prompt = models.length ? localize('chooseModel', "Choose a model…") : localize('addModel', "Add a model on the Models page first");
			choice.setOptions([{ text: prompt }, ...models.map(m => ({ text: m.label }))], 1 + models.findIndex(m => m.id === inference));
		};
		selectModel();
		store.add(choice.onDidSelect(({ index }) => { inference = models?.[index - 1]?.id; check(); }));
		const checkout = append(body, $('div'));
		checkout.hidden = HOSTS[host].id !== 'codex';
		const label = append(checkout, $('label'));
		const box = append(label, $<HTMLInputElement>('input', { type: 'checkbox' }));
		box.checked = isolated;
		box.disabled = !!form.name;
		store.add(addDisposableListener(box, 'change', () => { isolated = box.checked; }));
		append(label, $('span', undefined, localize('isolated', "Use a separate Git worktree from HEAD (kept after exit)")));
		if (form.folders.length > 1) {
			select(localize('folder', "Folder"), form.folders.map(({ folder }) => folder.name), folder, index => { folder = index; showOthers(); });
		}

		const name = field(localize('name', "Name"));
		input = store.add(new InputBox(name, undefined, { ariaLabel: localize('name', "Name"), inputBoxStyles: defaultInputBoxStyles }));
		input.value = typed;
		input.setEnabled(!form.name);
		const hint = append(name, $('.hint', { 'aria-live': 'polite' }));
		const check = () => {
			const id = form.name ?? nameFrom(typed);
			const problem = nameProblem(id, form.allAgents);
			hint.textContent = problem ?? (id === typed ? localize('name.hint', "With the name of an earlier agent, it continues that conversation.") : localize('name.becomes', "Agents and commands use the name {0}.", id));
			hint.classList.toggle('problem', !!problem);
			dialog.setValid(!problem && goalFits && (!isModel() || !!inference));
			return id;
		};
		store.add(input.onDidChange(value => {
			ownName = true;
			typed = value;
			check();
			showOthers();
		}));

		read = renderGoalFields(body, { goal: form.goal, work: form.work ?? NO_WORK }, form.others, form.roles, contextViewService, fits => { goalFits = fits; check(); }, store);

		const others = field(localize('tasksFrom', "May Receive Tasks From"));
		const list = append(others, $('.others', { role: 'group', 'aria-label': localize('tasksFrom', "May Receive Tasks From") }));
		const rows = store.add(new DisposableStore());
		const showOthers = () => {
			const id = form.name ?? nameFrom(typed);
			const names = form.agents.filter(agent => agent.name !== id && inProject(agent, form.folders[folder].project)).map(agent => agent.name);
			others.style.display = names.length ? '' : 'none';
			for (const name of tasksFrom) {
				if (!names.includes(name)) {
					tasksFrom.delete(name);
				}
			}
			rows.clear();
			clearNode(list);
			for (const name of names) {
				const row = append(list, $('.other'));
				const box = rows.add(new Checkbox(displayName(name), tasksFrom.has(name), defaultCheckboxStyles));
				const changed = () => { if (box.checked) { tasksFrom.add(name); } else { tasksFrom.delete(name); } };
				append(row, box.domNode);
				const text = append(row, $('span', undefined, displayName(name)));
				rows.add(box.onChange(changed));
				rows.add(addDisposableListener(text, 'click', () => { box.checked = !box.checked; changed(); }));
			}
		};
		append(body, $('p.detail', undefined, localize('policy', "All agents of this session may ask it questions and send it messages, but not give it tasks unless you allow it here.")));
		showOthers();
		check();
	};

	const title = form.name ? localize('startAgain', "Start {0} Again", displayName(form.name)) : localize('start', "Start Agent");
	const dialog = createForm(accessor, title, localize('startAgent', "Start Agent"), store, renderBody);
	try {
		const started = await dialog.show(() => {
			if (!form.name) {
				input.focus();
				input.select();
			}
		});
		const name = started ? form.name ?? nameFrom(typed) : undefined;
		return name && !nameProblem(name, form.allAgents) ? { ...read(), inference: ['model', 'server'].includes(HOSTS[host].id) ? inference : undefined, isolated: HOSTS[host].id === 'codex' && isolated, host: HOSTS[host].id, name, tasksFrom: [...tasksFrom], folder: form.folders[folder].folder } : undefined;
	} finally {
		store.dispose();
	}
}
