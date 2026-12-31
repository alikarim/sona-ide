/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import './media/elasticMessage.css';
import { $, addDisposableListener, append, clearNode, Dimension } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2 } from '../../../../platform/actions/common/actions.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { DraftInput, FormDraft, FormPane } from './formDraft.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IElasticMessageService } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import { pageHeight, sectionBar } from './pages.js';

interface InferenceEdit { endpoints: number }

export class InferenceInput extends DraftInput<FormDraft<InferenceEdit>> {
	override get typeId(): string { return 'sona.input.inference'; }
	override getName(): string { return 'Models'; }
	override getIcon(): ThemeIcon { return Codicon.chip; }
}

export class InferenceAction extends Action2 {
	constructor() {
		super({ id: 'elasticMessage.inference', title: localize2('manageModels', "Manage Models"), category: localize2('agents', "Agents"), f1: true });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(IEditorService).openEditor(new InferenceInput(accessor.get(IDialogService)), { pinned: true, revealIfOpened: true });
	}
}


export class InferenceEditor extends FormPane<InferenceEdit> {
	static readonly ID = 'sona.editor.inference';
	private page!: HTMLElement;
	private notice!: HTMLElement;
	private content!: HTMLElement;
	private readonly controls = this._register(new DisposableStore());

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetry: ITelemetryService,
		@IThemeService theme: IThemeService,
		@ICommandService private readonly commands: ICommandService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IStorageService storage: IStorageService,
		@IElasticMessageService private readonly engine: IElasticMessageService,
	) {
		super(InferenceEditor.ID, group, telemetry, theme, storage);
	}

	protected createEditor(parent: HTMLElement): void {
		this._register(sectionBar(parent, this.getId(), this.commands, this.workspace));
		this.page = append(parent, $('.elastic-message-page.sona-plan.sona-inference', { tabindex: -1 }));
		const header = append(this.page, $('.model-row'));
		append(header, $('h1', undefined, localize('models', "Models")));
		const refresh = append(header, $('button', undefined, localize('refresh', "Refresh")));
		this._register(addDisposableListener(refresh, 'click', () => this.update()));
		this.notice = append(this.page, $('.notice', { role: 'status' }));
		this.content = append(this.page, $('div'));
	}

	protected showForm(): void { void this.update(); }

	layout(size: Dimension): void { this.page.style.height = pageHeight(this.page, size); }
	override focus(): void { super.focus(); this.page.focus(); }

	private async update(change?: () => Promise<void>): Promise<void> {
		const input = this.editor;
		if (!input || input.busy) { return; }
		input.busy = true;
		this.content.inert = true;
		this.notice.textContent = localize('working', "Working…");
		try {
			await change?.();
			if (change) { input.update(undefined); }
			const draft = input.draft;
			const catalog = await this.engine.getInferenceCatalog();
			if (this.controls.isDisposed || input !== this.editor) { return; }
			this.notice.textContent = catalog.warnings.join(' ');
			this.controls.clear();
			clearNode(this.content);
			const button = (parent: HTMLElement, label: string, click: () => void) => {
				const element = append(parent, $<HTMLButtonElement>('button', { type: 'button' }, label));
				this.controls.add(addDisposableListener(element, 'click', click));
				return element;
			};
			const root = this.content;
			const powerButtons: HTMLButtonElement[] = [];
			const markDirty = () => {
				for (const control of powerButtons) { control.disabled = true; }
				this.notice.textContent = localize('dirty', "Save or revert your changes before loading or unloading models.");
			};
			this.controls.add(addDisposableListener(root, 'input', markDirty));
			append(root, $('p', undefined, localize('usage', "In Start Agent, choose Local Model or OpenAI-Compatible Server. Agents using the same local model share its server.")));
			for (const m of catalog.models) {
				const row = append(root, $('.model-row.entry'));
				const info = append(row, $('div'));
				append(info, $('strong', undefined, m.name));
				append(info, $('div.detail', undefined, m.path));
				append(info, $('div', undefined, localize('counts', "{0} active · {1} queued · {2} requests", m.active, m.queued, m.requests)));
				append(row, $('span', undefined, m.runtime));
				if (m.runtime !== 'API') {
					append(row, $('span', undefined, (m.bytes / 1073741824).toFixed(2) + ' GiB'));
					powerButtons.push(button(row, m.loaded ? localize('unload', "Unload") : localize('load', "Load"),
						() => this.update(() => this.engine.setInferenceLoaded(m.id, !m.loaded))));
				}
			}
			append(root, $('p.detail', undefined, localize('install', "Install into {0} and refresh this page.", catalog.directory)));
			append(root, $('code', undefined, 'sona pull owner/repo:Q4_K_M'));
			const s = catalog.settings;
			const field = (parent: HTMLElement, label: string, value: string, placeholder = '') => {
				const el = append(parent, $('label', undefined, label));
				const input = append(el, $<HTMLInputElement>('input', { placeholder }));
				input.value = value;
				return input;
			};
			append(root, $('h2', undefined, localize('inference', "Inference settings")));
			const folder = field(root, localize('folder', "Additional model folder"), s.folder, localize('absolute', "Absolute path to GGUF files or MLX folders"));
			const grid = append(root, $('.model-grid'));
			const numeric = (label: string, value: number, min: number, max: number, step = 1) => {
				const input = field(grid, label, String(value));
				Object.assign(input, { type: 'number', min, max, step, required: true });
				return input;
			};
			const context = numeric(localize('context', "Context per agent"), s.context, 8192, 262144);
			const slots = numeric(localize('slots', "Parallel requests per model"), s.slots, 1, 8);
			const temperature = numeric(localize('temp', "Temperature"), s.temperature, 0, 2, 0.01);
			const cache = numeric(localize('cache', "Prompt cache per model (MiB)"), s.cacheMiB, 0, 65536);
			const budget = numeric(localize('budget', "Weights and cache budget (GiB)"), s.budgetGiB, 1, 4096);
			const idle = numeric(localize('idle', "Unload after (minutes)"), s.idleMinutes, 1, 1440);
			const prompt = append(append(root, $('label', undefined, localize('prompt', "Additional system prompt"))), $<HTMLTextAreaElement>('textarea', { rows: 3, maxlength: 16000 }));
			prompt.value = s.prompt;
			append(root, $('h2', undefined, localize('servers', "OpenAI-compatible servers")));
			append(root, $('p.detail', undefined, localize('privacy', "Selecting a server sends agent messages and tool results to it. Use an environment variable for the API key.")));
			const list = append(root, $('div'));
			const endpoints = new Map<HTMLElement, () => typeof s.endpoints[number]>();
			const add = (e = { url: '', model: '', keyEnv: '' }) => {
				const row = append(list, $('.model-row'));
				const url = field(row, localize('url', "Base URL"), e.url, 'http://localhost:8080/v1');
				const model = field(row, localize('model', "Model ID"), e.model);
				const key = field(row, localize('key', "Key variable (optional)"), e.keyEnv, 'SONA_KEY_API');
				button(row, localize('remove', "Remove"), () => { endpoints.delete(row); row.remove(); changed(); });
				endpoints.set(row, () => ({ url: url.value.trim(), model: model.value.trim(), keyEnv: key.value.trim() }));
			};
			if (draft) {
				for (let i = 0; i < draft.data.endpoints; i++) { add(); }
			} else { s.endpoints.forEach(add); }
			const edit = { endpoints: endpoints.size };
			const changed = () => {
				edit.endpoints = endpoints.size;
				root.dispatchEvent(new Event('input'));
			};
			button(root, localize('add', "Add server"), () => { add(); changed(); });
			append(root, $('p.detail', undefined, localize('saved', "Saving unloads idle models across windows. Restart agents after changing context size. Refresh keeps unsaved changes. Use Revert File to discard them.")));
			button(root, localize('save', "Save settings"), () => {
				for (const input of [context, slots, temperature, cache, budget, idle]) {
					if (!input.reportValidity()) { return; }
				}
				this.update(() => this.engine.saveInferenceSettings({
					folder: folder.value.trim(), context: context.valueAsNumber, slots: slots.valueAsNumber, temperature: temperature.valueAsNumber,
					cacheMiB: cache.valueAsNumber, budgetGiB: budget.valueAsNumber, idleMinutes: idle.valueAsNumber, prompt: prompt.value,
					endpoints: [...endpoints.values()].map(read => read())
				}));
			}).classList.add('primary');
			this.track(root, edit, draft);
			if (draft) { markDirty(); }
		} catch (error) {
			this.notice.textContent = error.message;
		} finally {
			input.busy = false;
			this.content.inert = false;
		}
	}
}
