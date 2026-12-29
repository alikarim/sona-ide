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
		@ILifecycleService lifecycleService: ILifecycleService,
	) {
		super(RolesEditor.ID, group, telemetryService, themeService, storageService);
		this._register(lifecycleService.onWillShutdown(event => event.join(this.save(), { id: 'join.agentRoles', label: 'Roles' })));
		this._register(roles.onDidChange(() => this.load()));
	}

	protected createEditor(parent: HTMLElement): void {
		this.page = append(parent, $('.elastic-message-page.sona-roles', { tabindex: -1 }));
		append(this.page, $('h2', undefined, localize('roles', "Roles")));
		append(this.page, $('p.detail', undefined, localize('roles.detail', "You choose a role when you start an agent. It gets these instructions at the start and keeps them. A change here is for agents that you give the role from now on. Instructions are advice, not a lock: what an agent may do is set in its own program.")));
		this.notice = append(this.page, $('p.problem', { role: 'alert' }));
		const columns = append(this.page, $('.columns'));
		this.list = append(columns, $('.roles', { role: 'group', 'aria-label': localize('roles', "Roles") }));
		this.form = append(columns, $('.role'));
	}

	override async setInput(input: EditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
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
			const item = append(this.list, $<HTMLButtonElement>('button.item', { type: 'button', 'aria-current': String(id === this.chosen) },
				$('span.name', undefined, changed ? localize('role.changed', "{0} (changed)", name) : name), $('span.detail', undefined, summary)));
			this.inList.add(addDisposableListener(item, 'click', () => this.choose(id)));
			if (focused && id === this.chosen) {
				item.focus();
			}
		}
		const add = this.inList.add(new Button(this.list, { ...defaultButtonStyles, secondary: true }));
		add.label = localize('role.add', "New Role");
		this.inList.add(add.onDidClick(() => this.run(async () => (await this.roles.create()).id)));
	}

	private state: HTMLElement | undefined;
	private restore: Button | undefined;
	private discard: Button | undefined;

	private showRole(): void {
		this.inForm.clear();
		clearNode(this.form);
		this.state = this.restore = this.discard = undefined;
		const role = this.role;
		if (!this.draft) {
			this.baseline = role;
			this.failed = undefined;
		}
		if (!role) {
			return;
		}
		const field = (label: string) => {
			const field = append(this.form, $('.field'));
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
		const instructions = append(field(label), $<HTMLTextAreaElement>('textarea.sona-text', { rows: 14, 'aria-label': label }));
		instructions.value = values.instructions;
		this.inForm.add(addDisposableListener(instructions, 'input', () => change({})));
		this.state = append(this.form, $('p.hint', { 'aria-live': 'polite' }));

		const buttons = append(this.form, $('.buttons'));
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

	async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(IEditorService).openEditor(new RolesInput(), { pinned: true });
	}
}
