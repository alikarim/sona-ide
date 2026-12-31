// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import './media/elasticMessage.css';
import { $, addDisposableListener, append, clearNode, Dimension } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { toAction } from '../../../../base/common/actions.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize2 } from '../../../../nls.js';
import { Action2 } from '../../../../platform/actions/common/actions.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext } from '../../../common/editor.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IAgentRoles } from './agentRoles.js';
import { IMonitoringSettings, IProjectState, validSettings } from './projectState.js';
import { IHealthHistory } from './healthHistory.js';
import { renderMonitoring } from './monitoringPanel.js';
import { PageInput, pageHeight, sectionBar } from './pages.js';
import { builtinBlocks, MAX_BLOCK_DESCRIPTION, parseContext, serializeBlocks, suggestBlockKey, validBlockLabel, validBlockName } from './roleContext.js';

export class ProjectContextAction extends Action2 {
	constructor() {
		super({ id: 'elasticMessage.projectContext', title: localize2('projectContext', "Project Context"), category: localize2('agents', "Agents"), f1: true });
	}

	async run(accessor: ServicesAccessor, folder?: string): Promise<void> {
		const input = new ProjectContextInput(accessor.get(IAgentRoles), accessor.get(IWorkspaceContextService), accessor.get(IProjectState));
		const pane = await accessor.get(IEditorService).openEditor(input, { pinned: true, revealIfOpened: true });
		if (pane instanceof ProjectContextEditor && typeof folder === 'string' && folder) { await pane.reveal(folder); }
	}
}

/** Keep edits on the input so switching tabs or changing editor groups preserves them. */
export class ProjectContextInput extends PageInput {
	override get typeId() { return 'sona.input.projectContext'; }
	override getName() { return 'Project Context'; }
	override getIcon() { return Codicon.library; }

	private readonly changed = this._register(new Emitter<void>());
	readonly onChange = this.changed.event;
	private baseline = '';
	private original = '';
	contextDirty = false;
	intervals?: IMonitoringSettings;
	private revision = 0;
	folder = '';
	key = 'project';
	monitoring = false;
	blocks = new Map<string, string>();
	labels = new Map<string, string>();
	descriptions = new Map<string, string>();
	label(key: string) { return this.labels.get(key) ?? builtinBlocks.get(key)?.label ?? key; }
	error = '';
	busy = false;

	constructor(private readonly roles: IAgentRoles, private readonly workspace: IWorkspaceContextService, private readonly project: IProjectState) { super(); }
	get folders() { return this.workspace.getWorkspace().folders.filter(f => f.uri.scheme === 'file'); }
	override isDirty() { return this.contextDirty || this.intervals !== undefined; }
	private mark(dirty: boolean) {
		const before = this.isDirty();
		this.contextDirty = dirty;
		if (before !== this.isDirty()) { this._onDidChangeDirty.fire(); }
	}
	editMonitoring(settings?: IMonitoringSettings): void {
		const before = this.isDirty();
		this.intervals = settings;
		if (before !== this.isDirty()) { this._onDidChangeDirty.fire(); }
	}

	edit(): void {
		try {
			const text = serializeBlocks(this.blocks, this.labels, this.descriptions);
			this.error = text.length > 32000 ? 'Keep the combined project context within 32,000 characters.' : '';
			this.mark(text !== this.original);
		} catch (error) {
			this.error = error.message;
			this.mark(true);
		}
	}

	async load(folder: string, discard = false): Promise<void> {
		if (this.isDirty() && (this.busy || !discard)) { return; }
		const revision = ++this.revision;
		const next = this.folders.find(f => f.uri.toString() === folder) ?? this.folders[0];
		this.busy = true;
		this.changed.fire();
		try {
			const path = next?.uri.toString() ?? '';
			const text = path ? await this.roles.context(path) : '';
			if (revision !== this.revision) { return; }
			const { blocks, labels, descriptions } = parseContext(text);
			for (const [key, value] of blocks) { blocks.set(key, value.trimEnd()); }
			this.folder = path;
			this.baseline = text;
			this.blocks = blocks;
			this.labels = labels;
			this.descriptions = descriptions;
			this.original = serializeBlocks(blocks, labels, descriptions);
			if (!blocks.has(this.key)) { this.key = 'project'; }
			this.error = '';
			this.mark(false);
		} catch (error) {
			if (revision === this.revision) { this.error = error.message; }
		} finally {
			if (revision === this.revision) { this.busy = false; this.changed.fire(); }
		}
	}

	override async save(): Promise<this | undefined> {
		if (this.intervals && !validSettings(this.intervals)) {
			this.monitoring = true;
			this.changed.fire();
			return undefined;
		}
		if (!await this.saveContext()) { return undefined; }
		if (this.intervals) {
			this.project.configure(this.intervals);
			this.editMonitoring();
			this.changed.fire();
		}
		return this;
	}

	async saveContext(): Promise<this | undefined> {
		if (this.busy) { return undefined; }
		if (!this.contextDirty) { return this; }
		this.busy = true;
		this.changed.fire();
		try {
			if (!this.folders.some(f => f.uri.toString() === this.folder)) { throw new Error('This project folder is no longer open. Copy your edits before discarding them.'); }
			const text = serializeBlocks(this.blocks, this.labels, this.descriptions);
			await this.roles.saveContext(this.folder, text, this.baseline);
			this.original = this.baseline = text;
			this.error = '';
			this.mark(false);
			return this;
		} catch (error) {
			this.error = error.message;
			return undefined;
		} finally {
			this.busy = false;
			this.changed.fire();
		}
	}

	override async revert(): Promise<void> {
		if (this.busy) { return; }
		this.editMonitoring();
		await this.load(this.folder, true);
	}
}

export class ProjectContextEditor extends EditorPane {
	static readonly ID = 'sona.editor.projectContext';
	private page!: HTMLElement;
	private readonly listeners = this._register(new DisposableStore());
	private readonly controls = this._register(new DisposableStore());

	constructor(group: IEditorGroup,
		@ITelemetryService telemetry: ITelemetryService,
		@IThemeService theme: IThemeService,
		@IStorageService storage: IStorageService,
		@IQuickInputService private readonly quick: IQuickInputService,
		@IContextMenuService private readonly menus: IContextMenuService,
		@IDialogService private readonly dialogs: IDialogService,
		@ICommandService private readonly commands: ICommandService,
		@IProjectState private readonly project: IProjectState,
		@IHealthHistory private readonly history: IHealthHistory,
		@IClipboardService private readonly clipboard: IClipboardService,
		@IWorkspaceContextService workspace: IWorkspaceContextService,
	) {
		super(ProjectContextEditor.ID, group, telemetry, theme, storage);
		this._register(workspace.onDidChangeWorkspaceFolders(() => {
			const input = this.input;
			if (input instanceof ProjectContextInput) {
				if (input.isDirty()) { this.draw(input); } else { input.load(input.folder); }
			}
		}));
	}

	protected createEditor(parent: HTMLElement): void {
		this._register(sectionBar(parent, this.getId(), this.commands));
		this.page = append(parent, $('.elastic-message-page.sona-roles.sona-project-context', { tabindex: -1 }));
	}
	override async setInput(input: ProjectContextInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		this.listeners.clear();
		this.listeners.add(input.onChange(() => this.draw(input)));
		if (!input.isDirty()) { await input.load(input.folder); } else { this.draw(input); }
	}
	override clearInput(): void {
		this.listeners.clear();
		this.controls.clear();
		super.clearInput();
	}
	override focus() { super.focus(); this.page.focus(); }
	layout(size: Dimension) { this.page.style.height = pageHeight(this.page, size); }

	async reveal(folder: string): Promise<void> {
		const input = this.input;
		if (!(input instanceof ProjectContextInput)) { return; }
		if (input.monitoring) { input.monitoring = false; this.draw(input); }
		if (folder === input.folder) { return; }
		if (input.isDirty()) {
			input.error = 'Save or discard edits before switching projects.';
			this.draw(input);
		} else { await input.load(folder); }
	}

	private async editBlock(input: ProjectContextInput, key?: string, changeKey = false) {
		const blocks = input.blocks;
		const current = () => this.input === input && !input.busy && input.blocks === blocks;
		const label = changeKey && key ? input.label(key) : (await this.quick.input({
			title: key ? 'Rename instruction block' : 'New instruction block · Name',
			value: key ? input.label(key) : '', placeHolder: 'Best Practices',
			prompt: key ? 'Renaming keeps {{' + key + '}} unchanged.' : 'Enter a display name. You can edit the suggested placeholder next.',
			validateInput: async value => validBlockLabel(value) ? undefined : 'Enter a name of 1 to 80 characters.'
		}))?.trim();
		if (!label || !current()) { return; }
		let next = key;
		if (!key || changeKey) {
			next = await this.quick.input({
				title: label + ' · Placeholder', value: key ?? suggestBlockKey(label), placeHolder: 'best_practices',
				prompt: 'Enter the placeholder without braces.',
				validateInput: async value => !validBlockName(value) ? 'Start with a lowercase letter. Use lowercase letters, digits, underscores or hyphens, up to 40 characters.' : value !== key && blocks.has(value) ? 'This placeholder is already in use.' : undefined
			});
			if (!next || !current() || next === key || blocks.has(next)) { return; }
		}
		if (!next) { return; }
		if (key && next !== key) {
			const result = await this.dialogs.confirm({ message: 'Change {{' + key + '}} to {{' + next + '}}?', detail: 'Update any roles using the old placeholder manually. Roles can be shared across projects.', primaryButton: 'Change Placeholder' });
			if (!result.confirmed || !current()) { return; }
			input.blocks = new Map(Array.from(blocks, ([id, text]) => [id === key ? next : id, text]));
			input.labels.delete(key);
			const description = input.descriptions.get(key);
			if (description) { input.descriptions.set(next, description); }
			input.descriptions.delete(key);
		} else if (!key) {
			blocks.set(next, '');
		}
		if (label === (builtinBlocks.get(next)?.label ?? next)) { input.labels.delete(next); }
		else { input.labels.set(next, label); }
		input.key = next;
		input.edit();
		this.draw(input);
		this.page.querySelector('textarea')?.focus();
	}

	private async deleteBlock(input: ProjectContextInput, key: string) {
		const blocks = input.blocks;
		const result = await this.dialogs.confirm({ message: 'Delete {{' + key + '}}?', detail: 'Roles using this placeholder will need to be updated. Save Context to apply the deletion.', primaryButton: 'Delete' });
		if (!result.confirmed || this.input !== input || input.busy || input.blocks !== blocks) { return; }
		blocks.delete(key);
		input.labels.delete(key);
		input.descriptions.delete(key);
		if (input.key === key) { input.key = 'project'; }
		input.edit();
		this.draw(input);
	}

	private draw(input: ProjectContextInput): void {
		this.controls.clear();
		clearNode(this.page);
		const button = (parent: HTMLElement, label: string, run: () => unknown, primary = false) => {
			const b = this.controls.add(new Button(parent, { ...defaultButtonStyles, secondary: !primary }));
			b.label = label;
			b.enabled = !input.busy;
			this.controls.add(b.onDidClick(() => run()));
			return b;
		};
		const header = append(this.page, $('.roles-header'));
		append(header, $('h2', undefined, 'Project Context'));
		const folders = input.folders;
		if (!folders.length && !input.isDirty()) {
			append(this.page, $('p.detail', undefined, 'Open a project folder to define reusable instructions for your agents.'));
			button(header, 'Open Folder…', () => this.commands.executeCommand('workbench.action.files.openFolder'), true);
			return;
		}
		if (input.monitoring) {
			button(header, 'Instruction Blocks', () => { input.monitoring = false; this.draw(input); });
			button(header, 'Orchestrator', () => this.commands.executeCommand('elasticMessage.events', 'orchestrator'));
			button(header, 'Open Monitor', () => this.commands.executeCommand('elasticMessage.monitor'));
			renderMonitoring(this.page, this.controls, this.project, this.history, input.intervals, settings => input.editMonitoring(settings));
			return;
		}
		button(header, 'Orchestrator', () => this.commands.executeCommand('elasticMessage.events', 'orchestrator'));
		button(header, 'Monitoring', () => { input.monitoring = true; this.draw(input); });
		const picker = append(header, $<HTMLSelectElement>('select', { 'aria-label': 'Project folder' }));
		for (const f of folders) { append(picker, $('option', { value: f.uri.toString(), title: f.uri.fsPath }, f.name)); }
		picker.value = input.folder;
		picker.disabled = input.busy || input.isDirty();
		this.controls.add(addDisposableListener(picker, 'change', () => input.load(picker.value)));
		button(header, 'Roles', () => this.commands.executeCommand('elasticMessage.roles', undefined, input.folder));
		const save = button(header, 'Save Context', () => input.saveContext(), true);
		const status = append(this.page, $('p.context-status', { role: 'status' }));
		if (!input.blocks.size) {
			save.enabled = false;
			status.textContent = input.error || 'Loading context…';
			if (input.error) { button(header, 'Reload', () => input.load(input.folder)); }
			return;
		}
		const columns = append(this.page, $('.columns'));
		const rail = append(columns, $('.roles-rail'));
		append(rail, $('strong', undefined, 'Instruction blocks'));
		const list = append(rail, $('.roles'));
		const key = input.key;
		const section = builtinBlocks.get(key);
		const title = input.label(key);
		for (const [name] of input.blocks) {
			const row = append(list, $('.block-row'));
			const item = append(row, $<HTMLButtonElement>('button.item', { type: 'button', title: input.descriptions.get(name) || builtinBlocks.get(name)?.hint || '', 'aria-current': String(name === key) },
				$('span.name', undefined, input.label(name)), $('code', undefined, '{{' + name + '}}')));
			this.controls.add(addDisposableListener(item, 'click', () => {
				input.key = name;
				this.draw(input);
				this.page.querySelector('textarea')?.focus();
			}));
			const more = append(row, $<HTMLButtonElement>('button.block-more.codicon.codicon-ellipsis', { type: 'button', 'aria-haspopup': 'menu', 'aria-label': 'More actions for ' + input.label(name), title: 'More Actions' }));
			more.disabled = input.busy;
			const menu = () => {
				if (input.busy) { return; }
				const actions = [
					toAction({ id: 'block.rename', label: 'Rename…', run: () => this.editBlock(input, name) }),
					toAction({ id: 'block.copy', label: 'Copy Placeholder', run: () => this.clipboard.writeText('{{' + name + '}}') })
				];
				if (!builtinBlocks.has(name)) {
					actions.push(toAction({ id: 'block.change', label: 'Change Placeholder…', run: () => this.editBlock(input, name, true) }),
						toAction({ id: 'block.delete', label: 'Delete Block…', run: () => this.deleteBlock(input, name) }));
				}
				this.menus.showContextMenu({ getAnchor: () => more, getActions: () => actions });
			};
			this.controls.add(addDisposableListener(more, 'click', menu));
			this.controls.add(addDisposableListener(row, 'contextmenu', e => { e.preventDefault(); e.stopPropagation(); menu(); }));
		}
		button(rail, 'New Block…', () => this.editBlock(input));
		const form = append(columns, $('.role'));
		const bar = append(form, $('.role-toolbar'));
		append(bar, $('strong', undefined, title));
		button(bar, 'Copy {{' + key + '}}', () => this.clipboard.writeText('{{' + key + '}}'));
		const field = append(form, $('label.block-description'));
		append(field, $('strong', undefined, 'Placeholder description'));
		append(field, $('span.detail', undefined, 'Optional · Shown in Roles and excluded from agent instructions.'));
		const description = append(field, $<HTMLInputElement>('input', {
			'aria-label': 'Placeholder description', maxlength: MAX_BLOCK_DESCRIPTION, placeholder: 'When should a role use this placeholder?'
		}));
		description.value = input.descriptions.get(key) ?? '';
		description.readOnly = input.busy;
		append(form, $('strong', undefined, 'Instructions'));
		append(form, $('p.detail', undefined, section?.hint ?? 'These instructions replace {{' + key + '}} in a role.'));
		const area = append(form, $<HTMLTextAreaElement>('textarea.sona-text', { 'aria-label': title + ' instructions', rows: 18 }));
		area.value = input.blocks.get(key) ?? '';
		area.readOnly = input.busy;
		const bottom = append(form, $('.buttons'));
		const count = append(bottom, $('span.detail'));
		const discard = button(bottom, 'Discard Changes', async () => {
			if ((await this.dialogs.confirm({ message: 'Discard all unsaved project instructions?', primaryButton: 'Discard' })).confirmed) { await input.load(input.folder, true); }
		});
		const update = () => {
			count.textContent = area.value.length.toLocaleString() + ' characters';
			status.textContent = input.error || (input.busy ? 'Updating…' : input.contextDirty ? 'Unsaved changes. Save Context to use these blocks in new assignments.' : 'Only referenced blocks are sent to agents. Keep secrets out of project instructions.');
			status.classList.toggle('problem', !!input.error);
			save.enabled = discard.enabled = !input.busy && input.contextDirty;
			picker.disabled = input.busy || input.isDirty();
		};
		this.controls.add(addDisposableListener(description, 'input', () => {
			const value = description.value.trim();
			if (value) { input.descriptions.set(key, value); } else { input.descriptions.delete(key); }
			const selected = list.querySelector<HTMLElement>('[aria-current=true]');
			if (selected) { selected.title = value || section?.hint || ''; }
			input.edit();
			update();
		}));
		this.controls.add(addDisposableListener(area, 'input', () => {
			input.blocks.set(key, area.value);
			input.edit();
			update();
		}));
		update();
	}
}
