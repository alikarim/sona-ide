/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import './media/elasticMessage.css';
import { $, addDisposableListener, append, clearNode, Dimension } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize2 } from '../../../../nls.js';
import { Action2 } from '../../../../platform/actions/common/actions.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IEditorOpenContext, IUntypedEditorInput } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { PageInput, pageHeight, sectionBar } from './pages.js';
import { examples, files, IEntity, IRows, IScreen, models, samples, screens, starter } from './design.js';

export class ModelsInput extends PageInput {
	override get typeId(): string { return 'sona.input.models'; }
	override getName(): string { return 'Data Models'; }
	override getIcon(): ThemeIcon { return Codicon.database; }
}

export class ModelsAction extends Action2 {
	constructor() {
		super({ id: 'elasticMessage.models', title: localize2('models', "Data Models"), category: localize2('agents', "Agents"), f1: true });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(IEditorService).openEditor(new ModelsInput(), { pinned: true, revealIfOpened: true });
	}
}

export class PreviewInput extends PageInput {
	override get typeId(): string { return 'sona.input.preview'; }
	override getName(): string { return 'Preview'; }
	override getIcon(): ThemeIcon { return Codicon.preview; }
}

export class PreviewAction extends Action2 {
	constructor() {
		super({ id: 'elasticMessage.preview', title: localize2('preview', "Preview"), category: localize2('agents', "Agents"), f1: true });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(IEditorService).openEditor(new PreviewInput(), { pinned: true, revealIfOpened: true });
	}
}

export class CandidateInput extends PageInput {
	constructor(readonly round: string, readonly commit: string, readonly brief: string, readonly blobs: Record<string, string>) { super(); }
	override get typeId(): string { return 'sona.input.candidate'; }
	override get resource(): URI { return URI.from({ scheme: 'sona', path: this.typeId + '/' + this.round }); }
	override matches(other: EditorInput | IUntypedEditorInput): boolean { return other instanceof CandidateInput && other.round === this.round && other.commit === this.commit; }
	override getName(): string { return 'Review ' + this.commit.slice(0, 9); }
	override getIcon(): ThemeIcon { return Codicon.gitPullRequest; }
}

type FileKind = keyof typeof files;
const kinds: FileKind[] = ['models', 'data', 'mockups'];

abstract class DesignEditor extends EditorPane {
	static readonly ID: string;
	private readonly controls = this._register(new DisposableStore());
	private readonly reload = this._register(new RunOnceScheduler(() => this.refresh(), 150));
	private page!: HTMLElement;
	private readonly verify = this._register(new RunOnceScheduler(() => this.checkSavedFiles(), 3000));
	private versions: Partial<Record<FileKind, string>> = {};
	private folder?: URI;
	private generation = 0;
	private tab = 'ERD';
	private screen = '';
	private phone = false;
	private showModels = false;
	private focusHeading = false;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetry: ITelemetryService,
		@IThemeService theme: IThemeService,
		@ICommandService private readonly commands: ICommandService,
		@IStorageService storage: IStorageService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IFileService private readonly fs: IFileService,
		@IEditorService private readonly editors: IEditorService,
	) {
		super(new.target.ID, group, telemetry, theme, storage);
		this._register(workspace.onDidChangeWorkspaceFolders(() => this.reload.schedule()));
		this._register(fs.onDidFilesChange(e => {
			const folder = this.folder;
			if (folder && kinds.some(k => e.contains(joinPath(folder, files[k])))) { this.reload.schedule(); }
		}));
	}

	protected createEditor(parent: HTMLElement): void {
		this._register(sectionBar(parent, this.getId(), this.commands));
		this.page = append(parent, $('.elastic-message-page.sona-plan.sona-design', { tabindex: -1 }));
	}

	override async setInput(input: EditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (token.isCancellationRequested) { return; }
		if (input instanceof CandidateInput) {
			this.screen = '';
			this.showModels = !Object.hasOwn(input.blobs, files.mockups);
			this.tab = 'ERD';
		}
		await this.refresh();
	}

	layout(size: Dimension): void { this.page.style.height = pageHeight(this.page, size); }
	override focus(): void { super.focus(); this.page.focus(); }

	private button(parent: HTMLElement, title: string, action: () => void | Promise<void>, selected?: boolean) {
		const button = append(parent, $<HTMLButtonElement>('button', { type: 'button' }, title));
		if (selected !== undefined) { button.setAttribute('aria-pressed', String(selected)); }
		this.controls.add(addDisposableListener(button, 'click', async () => {
			try { await action(); } catch (error) { append(parent, $('.notice', { role: 'alert' }, error.message)); }
		}));
		return button;
	}

	protected override setEditorVisible(visible: boolean): void {
		super.setEditorVisible(visible);
		if (visible && this.folder) { this.verify.schedule(); } else { this.verify.cancel(); }
	}

	// A workspace watcher can miss an external save during startup. Only re-read files if their metadata changed.
	private async checkSavedFiles(): Promise<void> {
		const folder = this.folder;
		if (!folder || !this.isVisible() || this._store.isDisposed) { return; }
		const generation = this.generation;
		const changes = await Promise.all(kinds.map(async kind => {
			const stat = await this.fs.stat(joinPath(folder, files[kind])).catch(() => undefined);
			return stat?.etag !== this.versions[kind];
		}));
		if (generation !== this.generation || !this.isVisible() || this._store.isDisposed) { return; }
		if (changes.some(Boolean)) { this.reload.schedule(); } else { this.verify.schedule(); }
	}

	private async refresh(): Promise<void> {
		if (!this.page || this._store.isDisposed) { return; }
		const generation = ++this.generation;
		const candidate = this.input instanceof CandidateInput ? this.input : undefined;
		if (this.getId() === CandidateEditor.ID && !candidate) { return; }
		const folders = candidate ? [] : this.workspace.getWorkspace().folders.filter(f => f.uri.scheme === 'file');
		const folder = this.folder = folders.find(f => f.uri.toString() === this.folder?.toString())?.uri ?? folders[0]?.uri;
		const preview = candidate ? !this.showModels : this.getId() === PreviewEditor.ID;
		const versions: Partial<Record<FileKind, string>> = {};
		const values: Partial<Record<FileKind, unknown>> = {};
		const errors: Partial<Record<FileKind, string>> = {};
		const found = new Set<FileKind>();
		if (candidate) {
			for (const kind of kinds) {
				if (!Object.hasOwn(candidate.blobs, files[kind])) { continue; }
				found.add(kind);
				try { values[kind] = JSON.parse(candidate.blobs[files[kind]]); } catch (error) { errors[kind] = error.message; }
			}
		} else if (folder) {
			await Promise.all(kinds.map(async kind => {
				const uri = joinPath(folder, files[kind]);
				try {
					if (!await this.fs.exists(uri)) { return; }
					found.add(kind);
					const stat = await this.fs.stat(uri);
					versions[kind] = stat.etag;
					if (!stat.isFile || stat.isSymbolicLink) { throw new Error('Expected a regular file.'); }
					const content = await this.fs.readFile(uri, { limits: { size: 1024 * 1024 } });
					values[kind] = JSON.parse(content.value.toString());
				} catch (error) { errors[kind] = error.message; }
			}));
		}
		if (generation !== this.generation || this._store.isDisposed) { return; }
		this.versions = versions;
		if (this.isVisible() && folder) { this.verify.schedule(); }
		const focus = this.page.ownerDocument.activeElement;
		const restore = focus && this.page.contains(focus) ? focus : undefined;
		const key = restore?.textContent;
		const region = restore?.closest('.tabs, .frame')?.className;
		const scroll = this.page.scrollTop;
		this.controls.clear();
		clearNode(this.page);
		const body = append(this.page, $('div'));
		if (candidate) {
			append(body, $('p.tag', undefined, 'Read-only candidate · ' + candidate.commit));
			append(body, $('p', undefined, candidate.brief));
		}
		const header = append(body, $('.line'));
		append(header, $('h2', undefined, preview ? 'Preview' : 'Data Models'));
		if (folders.length > 1) {
			const picker = append(header, $<HTMLSelectElement>('select', { 'aria-label': 'Project folder' }));
			for (const f of folders) { append(picker, $('option', { value: f.uri.toString() }, f.name)); }
			picker.value = folder!.toString();
			this.controls.add(addDisposableListener(picker, 'change', () => { this.folder = URI.parse(picker.value); this.refresh(); }));
		}
		if (candidate) {
			this.button(header, 'Preview', () => { this.showModels = false; this.refresh(); }, preview);
			this.button(header, 'Data Models', () => { this.showModels = true; this.refresh(); }, !preview);
			if (!found.has(preview ? 'mockups' : 'models')) {
				append(body, $('p.detail', undefined, 'This commit contains no ' + (preview ? files.mockups : files.models)));
			}
		} else {
			this.button(header, 'Refresh', () => this.refresh());
		}
		const demo = !candidate && !found.has('models') && !found.has('data') && (!preview || !found.has('mockups'));
		if (demo) {
			append(body, $('p.detail', undefined, 'Example only · ' + (folder ? 'Create the missing project files below or supply your own.' : 'Open a local project to edit these examples.')));
		}
		const actions = append(body, $('.line'));
		if (folder) {
			for (const kind of preview ? kinds : kinds.slice(0, 2)) {
				const uri = joinPath(folder, files[kind]);
				const exists = found.has(kind);
				this.button(actions, (exists ? 'Edit ' : 'Create ') + files[kind], async () => {
					if (!exists) {
						if (kind !== 'models' && found.has('models') && !entities.length) { throw new Error('Fix the model before generating starter files.'); }
						await this.fs.createFile(uri, VSBuffer.fromString(JSON.stringify(starter(kind, entities), null, 2) + '\n'), { overwrite: false });
						this.reload.schedule();
					}
					await this.editors.openEditor({ resource: uri, options: { pinned: true } });
				});
			}
		}
		const problem = (kind: FileKind, reason: string) => append(body, $('.notice', { role: 'alert' }, files[kind] + ' · ' + reason));
		let entities: IEntity[] = [];
		let data: IRows = {};
		try {
			if (!demo && errors.models) { throw new Error(errors.models); }
			entities = demo ? models(examples.models) : found.has('models') ? models(values.models) : [];
		} catch (error) { problem('models', error.message); }
		if (!entities.length && found.has('data') && !found.has('models')) {
			problem('data', 'Add sona.models.json to describe the mock records.');
		}
		if (entities.length) {
			try {
				if (!demo && errors.data) { throw new Error(errors.data); }
				data = samples(demo ? examples.data : found.has('data') ? values.data : {}, entities);
			} catch (error) { problem('data', error.message); data = samples({}, entities); }
		}
		const tabs = append(body, $('.line.tabs'));
		if (preview && (!candidate || found.has('mockups'))) {
			try {
				if (errors.mockups) { throw new Error(errors.mockups); }
				if (!demo && !found.has('mockups')) { append(body, $('p.detail', undefined, 'Suggested screens · create sona.mockups.json to save them.')); }
				const pages = screens(found.has('mockups') ? values.mockups : starter('mockups', entities), entities);
				const active = pages.find(p => p.title === this.screen) ?? pages[0];
				for (const p of pages) {
					this.button(tabs, p.title, () => { this.focusHeading = true; this.screen = p.title; this.refresh(); }, p === active);
				}
				this.button(header, 'Desktop', () => { this.phone = false; this.refresh(); }, !this.phone);
				this.button(header, 'Phone', () => { this.phone = true; this.refresh(); }, this.phone);
				this.wireframe(body, active, entities, data);
			} catch (error) { problem('mockups', error.message); }
		} else if (!preview && entities.length) {
			for (const title of ['ERD', 'Schema', 'Mock data']) {
				this.button(tabs, title, () => { this.tab = title; this.refresh(); }, this.tab === title);
			}
			if (this.tab === 'ERD') { this.diagram(body, entities); }
			for (const e of entities) {
				if (this.tab === 'Schema') {
					const card = append(body, $('article', undefined, $('strong', undefined, e.name)));
					for (const [field, type] of Object.entries(e.fields)) {
						const foreign = Object.hasOwn(e.references ?? {}, field) ? e.references![field] : '';
						append(card, $('p', undefined, [field, type, field === e.primaryKey && 'Primary key', foreign && 'References ' + foreign].filter(Boolean).join(' · ')));
					}
				} else if (this.tab === 'Mock data') {
					append(body, $('h3', undefined, e.name + ' · ' + data[e.name].length));
					this.rows(body, e, data, false);
				}
			}
		}
		this.page.scrollTop = scroll;
		if (restore) {
			const heading = this.focusHeading && body.querySelector<HTMLElement>('.frame h2, .frame[tabindex]');
			const control = Array.from(body.querySelectorAll<HTMLElement>('button,select,.frame h2,.frame[tabindex]')).find(el =>
				el.tagName === restore.tagName && el.textContent === key && el.closest('.tabs, .frame')?.className === region);
			(heading || control || this.page).focus({ preventScroll: !heading });
		}
		this.focusHeading = false;
	}

	private rows(parent: HTMLElement, e: IEntity, data: IRows, cards: boolean): void {
		const rows = data[e.name];
		if (!rows.length) { append(parent, $('p.detail', undefined, 'No records for ' + e.name)); return; }
		const fields = Object.keys(e.fields);
		const list = append(parent, $(cards ? '.tiles' : '.scroll'));
		const table = cards ? undefined : append(list, $('table', undefined, $('thead', undefined, $('tr', undefined, ...fields.map(f => $('th', undefined, f))))));
		const body = table ? append(table, $('tbody')) : undefined;
		for (const row of rows.slice(0, 100)) {
			if (body) { append(body, $('tr', undefined, ...fields.map(f => $('td', undefined, String(row[f]))))); }
			else {
				const card = append(list, $('article'));
				for (const f of fields) { append(card, $('div', undefined, $('span.detail', undefined, f + '  '), String(row[f]))); }
			}
		}
		if (rows.length > 100) { append(parent, $('p.detail', undefined, 'Showing the first 100 rows.')); }
	}

	private wireframe(parent: HTMLElement, screen: IScreen, entities: IEntity[], data: IRows): void {
		const frame = append(parent, $(this.phone ? '.frame.phone' : '.frame'));
		if (!screen.blocks.some(b => b.kind === 'heading')) {
			frame.tabIndex = -1;
			frame.setAttribute('aria-label', screen.title);
		}
		for (const block of screen.blocks) {
			switch (block.kind) {
				case 'heading': append(frame, $('h2', { tabindex: -1 }, block.text)); break;
				case 'text': append(frame, $('p', undefined, block.text)); break;
				case 'input': append(frame, $('label.field', undefined, block.text, $('input', { type: 'text', disabled: true }))); break;
				case 'button': this.button(frame, block.text, () => { this.focusHeading = true; this.screen = block.target ?? ''; this.refresh(); }).disabled = !block.target; break;
				case 'table':
				case 'cards': {
					const e = entities.find(e => e.name === block.entity);
					if (e) { this.rows(frame, e, data, block.kind === 'cards'); }
					else { append(frame, $('.notice', undefined, 'Missing model · ' + block.entity)); }
					break;
				}
			}
		}
	}

	private diagram(parent: HTMLElement, entities: IEntity[]): void {
		const edges = entities.flatMap(e => Object.entries(e.references ?? {}).map(([field, target]) => ({ e, field, target })));
		append(parent, $('p.detail', undefined, `${entities.length} ${entities.length === 1 ? 'entity' : 'entities'} · ${edges.length} ${edges.length === 1 ? 'relationship' : 'relationships'} · PK primary key · FK foreign key`));
		const gutter = edges.length ? 34 + Math.min(edges.length, 25) * 10 : 0;
		const canvas = append(append(parent, $('.scroll')), $('.diagram'));
		canvas.style.paddingLeft = gutter + 'px';
		const ports = new Map<string, number>();
		let y = 0;
		for (const e of entities) {
			const box = append(canvas, $('.entity'));
			append(box, $('strong', undefined, e.name));
			y += 32;
			for (const [field, type] of Object.entries(e.fields)) {
				const pk = field === e.primaryKey;
				const fk = Object.hasOwn(e.references ?? {}, field);
				const row = append(box, $('.column', undefined, $('span', undefined, [pk && 'PK', fk && 'FK'].filter(Boolean).join(' ')), $('code', undefined, field), $('span.detail', undefined, type)));
				if (fk) { row.title = 'References ' + e.references![field]; }
				ports.set(e.name + '.' + field, y + 16);
				y += 32;
			}
			y += 24;
		}
		const ns = 'http://www.w3.org/2000/svg';
		const svg = canvas.ownerDocument.createElementNS(ns, 'svg');
		svg.setAttribute('width', String(gutter));
		svg.setAttribute('height', String(y));
		svg.setAttribute('aria-hidden', 'true');
		canvas.appendChild(svg);
		for (const [i, { e, field, target }] of edges.entries()) {
			const dest = entities.find(item => item.name === target)!;
			const start = ports.get(e.name + '.' + field)!;
			const end = ports.get(target + '.' + dest.primaryKey)!;
			const x = gutter - 20 - i % 25 * 10;
			const line = canvas.ownerDocument.createElementNS(ns, 'path');
			line.setAttribute('d', `M${gutter} ${start} H${x} V${end} H${gutter} m-6 -4 l6 4 -6 4`);
			svg.appendChild(line);
			append(parent, $('p', undefined, `${e.name}.${field} → ${target}.${dest.primaryKey}`));
		}
	}
}

export class ModelsEditor extends DesignEditor {
	static override readonly ID = 'sona.editor.models';
}

export class PreviewEditor extends DesignEditor {
	static override readonly ID = 'sona.editor.preview';
}

export class CandidateEditor extends DesignEditor {
	static override readonly ID = 'sona.editor.candidate';
}
