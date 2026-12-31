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
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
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
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { ILifecycleService } from '../../../services/lifecycle/common/lifecycle.js';
import { IAgentRoles, IListedRole, IRole, LONGEST_ROLE, roleProblem } from './agentRoles.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { builtinBlocks, expandRole, parseContext, projectBlocks } from './roleContext.js';
import { LONGEST_BRIEF } from './agentGoals.js';
import { DraftInput } from './formDraft.js';
import { pageHeight, sectionBar } from './pages.js';

type RoleEdit = { draft: IRole; baseline?: IRole; failed?: string };

export class RolesInput extends DraftInput<Map<string, RoleEdit>> {
	chosen = 'architect';
	readonly saves = new Sequencer();
	edit(id: string, value?: RoleEdit): void {
		const drafts = this.draft ?? new Map<string, RoleEdit>();
		if (value) { drafts.set(id, value); }
		else { drafts.delete(id); }
		this.update(drafts.size ? drafts : undefined);
	}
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
	private readonly discarded = this._register(new MutableDisposable());
	private get tab(): RolesInput | undefined { return this.input as RolesInput | undefined; }
	private get chosen() { return this.tab?.chosen ?? 'architect'; }
	private get pending() { return this.tab?.draft?.get(this.chosen); }
	private get draft() { return this.pending?.draft; }
	private filter = '';
	private folder = '';
	private contextText = '';
	private picker!: HTMLSelectElement;
	private search!: HTMLInputElement;
	private generation = 0;
	private refreshPreview?: () => void;
	private baseline: IRole | undefined;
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
		this._register(sectionBar(parent, this.getId(), this.commands, this.workspace));
		this.page = append(parent, $('.elastic-message-page.sona-roles', { tabindex: -1 }));
		const header = append(this.page, $('.roles-header'));
		append(header, $('h2', undefined, localize('roles', "Roles")));
		this.picker = append(header, $<HTMLSelectElement>('select', { 'aria-label': 'Project folder' }));
		this._register(addDisposableListener(this.picker, 'change', () => this.loadContext(this.picker.value)));
		const context = this._register(new Button(header, { ...defaultButtonStyles, secondary: true }));
		context.label = 'Project Context';
		context.element.classList.add('project-only');
		this._register(context.onDidClick(() => this.commands.executeCommand('elasticMessage.projectContext', this.folder)));
		const add = this._register(new Button(header, defaultButtonStyles));
		add.label = localize('role.add', "New Role");
		this._register(add.onDidClick(() => this.run(async () => (await this.roles.create()).id)));
		this._register(addDisposableListener(this.page, 'keydown', event => {
			if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
				event.preventDefault();
				event.stopPropagation();
				this.save();
			}
		}));
		this.notice = append(this.page, $('p.problem', { role: 'alert' }));
		const columns = append(this.page, $('.columns'));
		const rail = append(columns, $('.roles-rail'));
		this.search = append(rail, $<HTMLInputElement>('input', { type: 'search', placeholder: 'Find a role', 'aria-label': 'Find a role' }));
		this._register(addDisposableListener(this.search, 'input', () => { this.filter = this.search.value.trim().toLowerCase(); this.showList(); }));
		this.list = append(rail, $('.roles', { role: 'group', 'aria-label': localize('roles', "Roles") }));
		this.form = append(columns, $('.role'));
		this._register(this.workspace.onDidChangeWorkspaceFolders(() => this.projects()));
		this._register(this.roles.onDidChangeContext(folder => {
			if (folder === this.folder) { this.loadContext(folder); }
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
		this.page.classList.toggle('no-project', !folders.length);
		return this.loadContext(this.picker.value);
	}

	private async loadContext(folder: string): Promise<void> {
		const generation = ++this.generation;
		this.folder = folder;
		this.contextText = '';
		this.refreshPreview?.();
		try {
			const text = folder ? await this.roles.context(folder) : '';
			if (this.generation !== generation) { return; }
			projectBlocks(text);
			this.contextText = text;
			this.refreshPreview?.();
		} catch (error) {
			if (this.generation === generation) { this.notice.textContent = error.message; }
		}
	}

	async reveal(id?: string, folder?: string): Promise<void> {
		if (folder) { await this.projects(folder); }
		if (id && this.all.some(r => r.id === id)) {
			this.search.value = this.filter = '';
			await this.choose(id);
			this.list.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' });
		}
	}

	override async setInput(input: RolesInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (token.isCancellationRequested || this.input !== input) { return; }
		this.discarded.value = input.onDidDiscard(() => { this.soon.cancel(); this.load(true); });
		await this.projects();
		await this.load(true);
	}

	override clearInput(): void {
		this.save();
		this.discarded.clear();
		super.clearInput();
	}

	protected override setEditorVisible(visible: boolean): void {
		super.setEditorVisible(visible);
		if (!visible) {
			this.save();
		} else if (this.input) {
			this.load(); // another window may have changed them
			this.projects();
		}
	}

	override focus(): void {
		super.focus();
		this.page.focus();
	}

	layout(dimension: Dimension): void {
		this.page.style.height = pageHeight(this.page, dimension);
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
		const tab = this.tab;
		const id = this.chosen;
		if (!tab) { return Promise.resolve(); }
		return tab.saves.queue(async () => {
			const edit = tab.draft?.get(id);
			if (!edit || roleProblem(edit.draft, this.all)) { return; }
			const { draft, baseline } = edit;
			tab.busy = true;
			try {
				await this.roles.save(draft, baseline);
				const saved = { id, name: draft.name.trim(), summary: draft.summary.trim(), instructions: draft.instructions.trim() };
				if (this.tab === tab && this.chosen === id) { this.baseline = saved; }
				const latest = tab.draft?.get(id);
				if (latest === edit) { tab.edit(id); }
				else if (latest) { latest.baseline = saved; }
			} catch (error) {
				edit.failed = error.message;
			} finally {
				tab.busy = false;
			}
			if (this.tab === tab) { this.showState(); }
		});
	}

	private async choose(id: string): Promise<void> {
		const tab = this.tab;
		await this.save();
		if (!tab || this.tab !== tab) { return; }
		tab.chosen = id;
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
		this.baseline = this.pending?.baseline ?? role;
		if (!role) {
			if (this.draft) {
				append(this.form, $('p', undefined, 'Role unavailable. Copy your edits before reverting.'));
				append(this.form, $('pre', undefined, [this.draft.name, this.draft.summary, this.draft.instructions].join('\n')));
			}
			return;
		}
		const details = append(this.form, $('.role-details'));
		const field = (label: string) => {
			const field = append(details, $('.field'));
			append(field, $('.label', undefined, label));
			return field;
		};
		const change = (change: Partial<IRole>) => {
			this.tab?.edit(role.id, { baseline: this.baseline, draft: { id: role.id, name: name.value, summary: summary.value, instructions: instructions.value, ...change } });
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
			const { blocks, descriptions } = parseContext(this.contextText);
			for (const [key, value] of blocks) {
				const token = '{{' + key + '}}';
				const description = descriptions.get(key) || builtinBlocks.get(key)?.hint || value.trim() || 'Empty block. Edit Project Context to fill it.';
				const chip = append(tokens, $<HTMLButtonElement>('button', { type: 'button', title: description, 'aria-description': description }, token));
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
		start.element.classList.add('project-only');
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
			this.tab?.edit(role.id);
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
				this.tab?.edit(role.id);
				await this.run(async () => { await this.roles.remove(role.id); return role.standard ? role.id : 'architect'; });
			}
		}));
		this.showState();
	}

	private showState(): void {
		const role = this.draft ?? this.role;
		if (this.state && role) {
			const problem = this.pending?.failed ?? roleProblem(role, this.all);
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
		const pane = await accessor.get(IEditorService).openEditor(new RolesInput(accessor.get(IDialogService)), { pinned: true, revealIfOpened: true });
		if (pane instanceof RolesEditor) { await pane.reveal(id, folder); }
	}
}
