/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import './media/elasticMessage.css';
import { $, addDisposableListener, append, clearNode, Dimension } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../base/browser/ui/inputbox/inputBox.js';
import { RunOnceScheduler, Sequencer } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { defaultButtonStyles, defaultInputBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { ILifecycleService } from '../../../services/lifecycle/common/lifecycle.js';
import { IAgentRoles, IListedRole, IRole, LONGEST_ROLE, roleProblem } from './agentRoles.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { PROJECT_TEMPLATE, expandRole, projectBlocks } from './roleContext.js';
import { LONGEST_BRIEF } from './agentGoals.js';
import { PageInput } from './pages.js';

export class RolesInput extends PageInput {
	override get typeId(): string { return 'sona.input.roles'; }
	override getName(): string { return localize('roles', "Roles"); }
	override getIcon(): ThemeIcon { return Codicon.organization; }
}

/** The list of roles, and the one that is chosen. What is typed is saved by itself. */
export class RolesEditor extends EditorPane {

	static readonly ID = 'sona.editor.roles';

	private page!: HTMLElement;
	private list!: HTMLElement;
	private form!: HTMLElement;
	private notice!: HTMLElement;
	private readonly inList = this._register(new DisposableStore());
	private readonly inForm = this._register(new DisposableStore());
	private all: readonly IListedRole[] = [];
	private chosen = 'architect';
	private filter = '';
	private folder = '';
	private contextText = '';
	private picker!: HTMLSelectElement;
	private add!: Button;
	private search!: HTMLInputElement;
	private contextPanel!: HTMLElement;
	private contextArea!: HTMLTextAreaElement;
	private contextHint!: HTMLElement;
	private contextSave!: Button;
	private generation = 0;
	private refreshPreview?: () => void;
	/** Retain the original comparison base with each draft across role switches. */
	private readonly unsaved = new Map<string, { draft: IRole; baseline: IRole | undefined; failed: string | undefined }>();
	private readonly saves = new Sequencer();
	private baseline: IRole | undefined;
	private failed: string | undefined;
	private draft: IRole | undefined;
	private readonly soon = this._register(new RunOnceScheduler(() => this.save(), 500));

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IAgentRoles private readonly roles: IAgentRoles,
		@IDialogService private readonly dialogService: IDialogService,
		@ICommandService private readonly commands: ICommandService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@ILifecycleService lifecycleService: ILifecycleService,
	) {
		super(RolesEditor.ID, group, telemetryService, themeService, storageService);
		this._register(lifecycleService.onWillShutdown(event => event.join(this.save(), { id: 'join.agentRoles', label: 'Roles' })));
		this._register(roles.onDidChange(() => this.load()));
	}

	protected createEditor(parent: HTMLElement): void {
		this.page = append(parent, $('.elastic-message-page.sona-roles', { tabindex: -1 }));
		const header = append(this.page, $('.roles-header'));
		append(header, $('h2', undefined, localize('roles', "Roles")));
		this.picker = append(header, $<HTMLSelectElement>('select', { 'aria-label': 'Project folder' }));
		this._register(addDisposableListener(this.picker, 'change', () => this.loadContext(this.picker.value)));
		const context = this._register(new Button(header, { ...defaultButtonStyles, secondary: true }));
		context.label = 'Project Context';
		this._register(context.onDidClick(() => this.toggleContext()));
		const add = this.add = this._register(new Button(header, defaultButtonStyles));
		add.label = localize('role.add', "New Role");
		this._register(add.onDidClick(() => this.run(async () => (await this.roles.create()).id)));
		this._register(addDisposableListener(this.page, 'keydown', event => {
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
				event.preventDefault();
				event.stopPropagation();
				if (this.contextPanel.hidden) { this.save(); }
				else if (this.contextSave.enabled) { this.contextSave.element.click(); }
			}
		}));
		this.notice = append(this.page, $('p.problem', { role: 'alert' }));
		const columns = append(this.page, $('.columns'));
		const rail = append(columns, $('.roles-rail'));
		this.search = append(rail, $<HTMLInputElement>('input', { type: 'search', placeholder: 'Find a role', 'aria-label': 'Find a role' }));
		this._register(addDisposableListener(this.search, 'input', () => { this.filter = this.search.value.trim().toLowerCase(); this.showList(); }));
		this.list = append(rail, $('.roles', { role: 'group', 'aria-label': localize('roles', "Roles") }));
		this.form = append(columns, $('.role'));
		this.contextPanel = append(columns, $('.role.role-context'));
		this.contextPanel.hidden = true;
		append(this.contextPanel, $('h3', undefined, 'Project Context'));
		append(this.contextPanel, $('p.detail', undefined, 'Write reusable instructions under each heading. Add a block such as ## security and insert {{security}} in any role. Only referenced blocks are sent. Keep secrets out of prompts.'));
		this.contextArea = append(this.contextPanel, $<HTMLTextAreaElement>('textarea.sona-text', { 'aria-label': 'Project instructions', rows: 20 }));
		this.contextHint = append(this.contextPanel, $('p.hint', { role: 'status' }));
		const commands = append(this.contextPanel, $('.buttons'));
		this.contextSave = this._register(new Button(commands, defaultButtonStyles));
		this.contextSave.label = 'Save Context';
		this._register(this.contextSave.onDidClick(async () => {
			if (!this.workspace.getWorkspace().folders.some(f => f.uri.toString() === this.folder)) {
				this.contextHint.textContent = 'This folder is no longer open. Copy your changes before closing.';
				return;
			}
			const text = this.contextArea.value;
			this.contextSave.enabled = false;
			this.contextArea.readOnly = true;
			try {
				await this.roles.saveContext(this.folder, text, this.contextText);
				this.contextText = text;
				this.refreshPreview?.();
				this.toggleContext(false);
			} catch (error) {
				this.contextHint.textContent = error.message;
				this.contextHint.classList.add('problem');
			} finally {
				this.contextSave.enabled = true;
				this.contextArea.readOnly = false;
			}
		}));
		const cancel = this._register(new Button(commands, { ...defaultButtonStyles, secondary: true }));
		cancel.label = 'Cancel';
		this._register(cancel.onDidClick(() => { if (!this.contextArea.readOnly) { this.toggleContext(false); } }));
		this._register(this.workspace.onDidChangeWorkspaceFolders(() => {
			if (this.contextPanel.hidden) { this.projects(); }
		}));
	}

	private projects(folder = this.folder): Promise<void> {
		const folders = this.workspace.getWorkspace().folders.filter(f => f.uri.scheme === 'file');
		clearNode(this.picker);
		for (const f of folders) {
			append(this.picker, $('option', { value: f.uri.toString(), title: f.uri.fsPath }, f.name));
		}
		if (folders.some(f => f.uri.toString() === folder)) { this.picker.value = folder; }
		this.picker.hidden = !folders.length;
		return this.loadContext(this.picker.value);
	}

	private async loadContext(folder: string): Promise<void> {
		const generation = ++this.generation;
		this.folder = folder;
		this.contextText = '';
		this.refreshPreview?.();
		this.contextSave.enabled = false;
		try {
			const text = folder ? await this.roles.context(folder) : '';
			if (this.generation !== generation) { return; }
			projectBlocks(text);
			this.contextText = text;
			this.contextSave.enabled = true;
			this.refreshPreview?.();
		} catch (error) {
			if (this.generation === generation) { this.notice.textContent = error.message; }
		}
	}

	private toggleContext(open = true): void {
		if (open && (!this.folder || !this.contextSave.enabled)) {
			this.notice.textContent = 'Open a project folder to edit its context.';
			return;
		}
		if (open && !this.contextPanel.hidden) { this.contextArea.focus(); return; }
		this.form.hidden = open;
		this.contextPanel.hidden = !open;
		this.picker.disabled = open;
		this.list.parentElement!.inert = open;
		this.add.enabled = !open;
		if (open) {
			this.save();
			this.contextArea.value = this.contextText || PROJECT_TEMPLATE;
			this.contextHint.classList.remove('problem');
			this.contextHint.textContent = 'Saved locally for this project. Changes apply to future role assignments.';
			this.contextArea.focus();
		} else {
			this.projects();
			this.form.querySelector('textarea')?.focus();
		}
	}

	async reveal(id?: string, folder?: string): Promise<void> {
		if (!this.contextPanel.hidden) { return; }
		if (folder) { await this.projects(folder); }
		if (id && this.all.some(r => r.id === id)) {
			this.search.value = this.filter = '';
			await this.choose(id);
			this.list.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' });
		}
	}

	override async setInput(input: EditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		await this.projects();
		await this.load(true);
	}

	override clearInput(): void {
		this.save();
		super.clearInput();
	}

	protected override setEditorVisible(visible: boolean): void {
		super.setEditorVisible(visible);
		if (!visible) {
			this.save();
		} else if (this.input) {
			this.load(); // another window may have changed them
			if (this.contextPanel.hidden) { this.projects(); }
		}
	}

	override focus(): void {
		super.focus();
		this.page.focus();
	}

	layout(dimension: Dimension): void {
		this.page.style.height = `${dimension.height}px`;
	}

	private async load(anew = false): Promise<void> {
		const before = this.role;
		try {
			this.all = await this.roles.all();
			this.notice.textContent = '';
		} catch (error) {
			this.all = [];
			this.notice.textContent = error.message;
		}
		this.showList();
		const now = this.role;
		// While the person types, only the list follows.
		if (anew || !now || now.id !== before?.id || !this.draft && !this.form.contains(this.form.ownerDocument.activeElement)) {
			this.showRole();
		} else {
			this.showState();
		}
	}

	private get role(): IListedRole | undefined {
		return this.all.find(({ id }) => id === this.chosen);
	}

	private save(): Promise<void> {
		this.soon.cancel();
		return this.saves.queue(async () => {
			const draft = this.draft;
			if (!draft || roleProblem(draft, this.all)) {
				return;
			}
			try {
				await this.roles.save(draft, this.baseline);
				this.baseline = { id: draft.id, name: draft.name.trim(), summary: draft.summary.trim(), instructions: draft.instructions.trim() };
				if (this.draft === draft) {
					this.draft = undefined;
				}
				this.failed = undefined;
			} catch (error) {
				this.failed = error.message;
			}
			this.showState();
		});
	}

	private async choose(id: string): Promise<void> {
		await this.save();
		if (this.draft) {
			this.unsaved.set(this.chosen, { draft: this.draft, baseline: this.baseline, failed: this.failed });
		}
		const pending = this.unsaved.get(id);
		this.unsaved.delete(id);
		this.draft = pending?.draft;
		this.baseline = pending?.baseline;
		this.failed = pending?.failed;
		this.chosen = id;
		await this.load(true);
	}

	private async run(change: () => Promise<string>): Promise<void> {
		try {
			await this.save();
			this.search.value = this.filter = '';
			await this.choose(await change());
		} catch (error) {
			this.notice.textContent = error.message;
		}
	}

	private showList(): void {
		const focused = this.list.contains(this.list.ownerDocument.activeElement);
		this.inList.clear();
		clearNode(this.list);
		if (!this.all.length) {
			return;
		}
		for (const { id, name, summary, changed } of this.all) {
			if (!(name + ' ' + summary).toLowerCase().includes(this.filter)) { continue; }
			const item = append(this.list, $<HTMLButtonElement>('button.item', { type: 'button', 'aria-current': String(id === this.chosen) },
				$('span.name', undefined, changed ? localize('role.changed', "{0} (changed)", name) : name), $('span.detail', undefined, summary)));
			this.inList.add(addDisposableListener(item, 'click', () => this.choose(id)));
			if (focused && id === this.chosen) {
				item.focus();
			}
		}
		if (!this.list.childElementCount) { append(this.list, $('p.detail', undefined, 'No matching roles')); }
	}

	private state: HTMLElement | undefined;
	private restore: Button | undefined;
	private discard: Button | undefined;

	private showRole(): void {
		this.inForm.clear();
		clearNode(this.form);
		this.state = this.restore = this.discard = undefined;
		this.refreshPreview = undefined;
		const role = this.role;
		if (!this.draft) {
			this.baseline = role;
			this.failed = undefined;
		}
		if (!role) {
			return;
		}
		const details = append(this.form, $('.role-details'));
		const field = (label: string) => {
			const field = append(details, $('.field'));
			append(field, $('.label', undefined, label));
			return field;
		};
		const change = (change: Partial<IRole>) => {
			this.failed = undefined;
			this.draft = { id: role.id, name: name.value, summary: summary.value, instructions: instructions.value, ...change };
			this.showState();
			this.soon.schedule();
		};
		const input = (label: string, value: string, longest: number) => {
			const input = this.inForm.add(new InputBox(field(label), undefined, { ariaLabel: label, inputBoxStyles: defaultInputBoxStyles }));
			input.value = value;
			input.inputElement.maxLength = longest;
			this.inForm.add(input.onDidChange(() => change({})));
			return input;
		};
		const values = this.draft ?? role;
		const name = input(localize('role.name', "Name"), values.name, 40);
		const summary = input(localize('role.summary', "What It Is For"), values.summary, 120);
		const label = localize('role.instructions', "Instructions");
		const bar = append(this.form, $('.role-toolbar'));
		append(bar, $('strong', undefined, label));
		const mode = this.inForm.add(new Button(bar, { ...defaultButtonStyles, secondary: true }));
		const tokens = append(this.form, $('.role-tokens'));
		const instructions = append(this.form, $<HTMLTextAreaElement>('textarea.sona-text', { rows: 18, 'aria-label': label, spellcheck: false }));
		instructions.value = values.instructions;
		const preview = append(this.form, $('pre.role-preview', { 'aria-label': 'Resolved instructions' }));
		preview.hidden = true;
		const status = append(this.form, $('p.role-resolution', { role: 'status' }));
		const tokenListeners = this.inForm.add(new DisposableStore());
		const resolve = () => {
			try {
				const expanded = expandRole(instructions.value, projectBlocks(this.contextText));
				preview.textContent = expanded || 'No instructions for this role.';
				status.textContent = expanded.length > LONGEST_BRIEF ? 'Resolved instructions exceed the brief limit. Shorten the role or its project blocks.' : (preview.hidden ? 'Select a block to insert it. ' : '') + expanded.length.toLocaleString() + ' characters after expansion. Existing agents keep their copy.';
				status.classList.toggle('problem', expanded.length > LONGEST_BRIEF);
			} catch (error) {
				status.textContent = error.message;
				status.classList.add('problem');
				preview.textContent = '';
			}
		};
		this.refreshPreview = () => {
			tokenListeners.clear();
			clearNode(tokens);
			append(tokens, $('span', undefined, 'Insert'));
			for (const [key, value] of projectBlocks(this.contextText)) {
				const token = '{{' + key + '}}';
				const chip = append(tokens, $<HTMLButtonElement>('button', { type: 'button', title: value.trim() || 'Empty block. Edit Project Context to fill it.' }, token));
				tokenListeners.add(addDisposableListener(chip, 'click', () => {
					instructions.setRangeText(token, instructions.selectionStart, instructions.selectionEnd, 'end');
					instructions.focus();
					change({});
					resolve();
				}));
			}
			resolve();
		};
		this.refreshPreview();
		mode.label = 'Preview';
		this.inForm.add(mode.onDidClick(() => {
			preview.hidden = !preview.hidden;
			instructions.hidden = tokens.hidden = !preview.hidden;
			mode.label = preview.hidden ? 'Preview' : 'Edit Instructions';
			resolve();
			if (preview.hidden) { instructions.focus(); }
		}));
		this.inForm.add(addDisposableListener(instructions, 'input', () => { change({}); resolve(); }));
		this.state = append(this.form, $('p.hint', { 'aria-live': 'polite' }));

		const buttons = append(this.form, $('.buttons'));
		const start = this.inForm.add(new Button(buttons, defaultButtonStyles));
		start.label = 'Start Agent…';
		this.inForm.add(start.onDidClick(async () => {
			await this.save();
			if (this.draft || this.chosen !== role.id) { return; }
			try {
				await this.commands.executeCommand('elasticMessage.startAgent', undefined, role.id, this.folder);
			} catch (error) { this.notice.textContent = error.message; }
		}));
		const discard = this.discard = this.inForm.add(new Button(buttons, { ...defaultButtonStyles, secondary: true }));
		discard.label = localize('role.discard', "Discard draft");
		this.inForm.add(discard.onDidClick(async () => {
			this.soon.cancel();
			this.draft = undefined;
			await this.load(true);
		}));
		const copy = this.inForm.add(new Button(buttons, { ...defaultButtonStyles, secondary: true }));
		copy.label = localize('role.copyIt', "Copy");
		this.inForm.add(copy.onDidClick(() => this.run(async () => (await this.roles.create(this.role ?? role)).id)));
		const remove = this.inForm.add(new Button(buttons, { ...defaultButtonStyles, secondary: true }));
		remove.label = role.standard ? localize('role.restore', "Restore") : localize('role.delete', "Delete");
		this.restore = role.standard ? remove : undefined;
		this.inForm.add(remove.onDidClick(async () => {
			const { confirmed } = await this.dialogService.confirm({
				type: 'warning',
				message: role.standard ? localize('role.restore.ask', "Restore the role {0}?", role.name) : localize('role.delete.ask', "Delete the role {0}?", role.name),
				detail: role.standard ? localize('role.restore.detail', "Your changes to it are lost. Agents that have it keep their instructions.") : localize('role.delete.detail', "Agents that have it keep their instructions."),
				primaryButton: role.standard ? localize('role.restore', "Restore") : localize('role.delete', "Delete"),
			});
			if (confirmed) {
				this.soon.cancel();
				this.draft = undefined;
				await this.run(async () => { await this.roles.remove(role.id); return role.standard ? role.id : 'architect'; });
			}
		}));
		this.showState();
	}

	private showState(): void {
		const role = this.draft ?? this.role;
		if (this.state && role) {
			const problem = this.failed ?? roleProblem(role, this.all);
			this.state.textContent = problem ? localize('role.notSaved', "Not saved. {0}", problem)
				: this.draft ? localize('role.saving', "Saving…") : localize('role.saved', "Saved. {0} of {1} characters.", role.instructions.length, LONGEST_ROLE);
			this.state.classList.toggle('problem', !!problem);
			if (this.discard) {
				this.discard.element.style.display = this.draft && problem ? '' : 'none';
			}
		}
		if (this.restore) {
			this.restore.enabled = !!this.role?.changed;
		}
	}
}

export class RolesAction extends Action2 {
	constructor() {
		super({
			id: 'elasticMessage.roles',
			title: localize2('roles', "Roles"),
			category: localize2('agents', "Agents"),
			f1: true,
			menu: { id: MenuId.ViewContainerTitle, group: '2_roles', order: 1, when: ContextKeyExpr.equals('viewContainer', 'workbench.view.elasticMessage') },
		});
	}

	async run(accessor: ServicesAccessor, id?: string, folder?: string): Promise<void> {
		const pane = await accessor.get(IEditorService).openEditor(new RolesInput(), { pinned: true, revealIfOpened: true });
		if (pane instanceof RolesEditor) { await pane.reveal(id, folder); }
	}
}
