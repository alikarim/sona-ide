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
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { defaultCheckboxStyles, defaultInputBoxStyles, defaultSelectBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IWorkspaceFolder } from '../../../../platform/workspace/common/workspace.js';
import { freeName, HOSTS, inProject, nameFrom, nameProblem, supportsWorktree } from './agentNames.js';
import { projectBlocks } from './roleContext.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IAgentRoles, IRole } from './agentRoles.js';
import { IAgentSessions, IAgentWork } from './agentSessions.js';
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
	readonly roleId?: string;
	readonly roleFolder?: string;
}

export interface IStartAgentAnswer extends IGoalForm {
	readonly host: string;
	readonly name: string;
	readonly tasksFrom: readonly string[];
	readonly folder: IWorkspaceFolder;
	readonly isolated: boolean;
	readonly inference?: string;
}

// Retain only a new-agent form that the user left through Edit Roles. Check
// the session and folder before reusing it, and always re-read role instructions.
interface ILaunchDraft extends IGoalForm {
	session: string;
	folder: string;
	host: string;
	typed: string;
	tasksFrom: string[];
	isolated: boolean;
	inference?: string;
	originalGoal: string;
}
let launchDraft: ILaunchDraft | undefined;

export async function askHowToStart(accessor: ServicesAccessor, form: IStartAgentForm): Promise<IStartAgentAnswer | undefined> {
	const sessions = accessor.get(IAgentSessions);
	const session = sessions.id;
	const resume = form.roleId && launchDraft?.session === session && launchDraft.folder === form.roleFolder ? launchDraft : undefined;
	const selected = form.roles.find(r => r.id === form.roleId);
	const contextViewService = accessor.get(IContextViewService);
	const store = new DisposableStore();
	let host = Math.max(0, HOSTS.findIndex(host => host.id === (resume?.host ?? form.host)));
	let folder = Math.max(0, form.folders.findIndex(({ folder }) => folder.uri.toString() === (form.roleFolder ?? form.folder)));
	let typed = form.name ?? resume?.typed ?? freeName(HOSTS[host].id, form.allAgents);
	let ownName = !!form.name || !!resume;
	const tasksFrom = new Set(resume?.tasksFrom ?? form.tasksFrom);
	let input!: InputBox;
	let read!: ReturnType<typeof renderGoalFields>;
	const commands = accessor.get(ICommandService);
	const instantiation = accessor.get(IInstantiationService);
	const roleService = accessor.get(IAgentRoles);
	const contexts = await Promise.all(form.folders.map(async f => projectBlocks(await roleService.context(f.folder.uri.toString()))));
	let edit: { id?: string; folder: string } | undefined;
	let goalFits = true;
	let isolated = resume?.isolated ?? !!form.isolated;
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
			checkout.hidden = !supportsWorktree(HOSTS[host].id);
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
			inference = models.find(m => m.id === (resume?.inference ?? form.inference))?.id;
			const prompt = models.length ? localize('chooseModel', "Choose a model…") : localize('addModel', "Add a model on the Models page first");
			choice.setOptions([{ text: prompt }, ...models.map(m => ({ text: m.label }))], 1 + models.findIndex(m => m.id === inference));
		};
		selectModel();
		store.add(choice.onDidSelect(({ index }) => { inference = models?.[index - 1]?.id; check(); }));
		const checkout = append(body, $('div'));
		checkout.hidden = !supportsWorktree(HOSTS[host].id);
		const label = append(checkout, $('label'));
		const box = append(label, $<HTMLInputElement>('input', { type: 'checkbox' }));
		box.checked = isolated;
		box.disabled = !!form.name;
		store.add(addDisposableListener(box, 'change', () => { isolated = box.checked; }));
		append(label, $('span', undefined, localize('isolated', "Use a separate Git worktree from HEAD (kept after exit)")));
		if (form.folders.length > 1) {
			select(localize('folder', "Folder"), form.folders.map(({ folder }) => folder.name), folder, index => { folder = index; read.refresh(); showOthers(); });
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

		const goal = resume?.originalGoal === form.goal ? resume.goal : form.goal;
		const work = resume ? { ...NO_WORK, objective: resume.work.objective, doneWhen: resume.work.doneWhen, remind: resume.work.remind } : form.work ?? NO_WORK;
		read = renderGoalFields(body, { goal, work }, form.others, form.roles, contextViewService, fits => { goalFits = fits; check(); }, store,
			() => contexts[folder], id => {
				edit = { id, folder: form.folders[folder].folder.uri.toString() };
				launchDraft = form.name ? undefined : {
					...read(), session, folder: edit.folder, typed, tasksFrom: [...tasksFrom],
					host: HOSTS[host].id, isolated, inference, originalGoal: form.goal,
				};
				dialog.close();
			}, selected?.id);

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
	const dialog = instantiation.invokeFunction(createForm, title, localize('startAgent', "Start Agent"), store, renderBody);
	try {
		const started = await dialog.show(() => {
			if (!form.name) {
				input.focus();
				input.select();
			}
		});
		if (edit) {
			await commands.executeCommand('elasticMessage.roles', edit.id, edit.folder);
			return;
		}
		launchDraft = undefined;
		if (session !== sessions.id) { throw new Error('Session changed. Start the agent again.'); }
		const name = started ? form.name ?? nameFrom(typed) : undefined;
		return name && !nameProblem(name, form.allAgents) ? { ...read(), inference: ['model', 'server'].includes(HOSTS[host].id) ? inference : undefined, isolated: supportsWorktree(HOSTS[host].id) && isolated, host: HOSTS[host].id, name, tasksFrom: [...tasksFrom], folder: form.folders[folder].folder } : undefined;
	} finally {
		store.dispose();
	}
}
