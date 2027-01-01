/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import './media/elasticMessage.css';
import { $, addDisposableListener, append, Dimension, getWindow, reset } from '../../../../base/browser/dom.js';
import { SelectBox } from '../../../../base/browser/ui/selectBox/selectBox.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { defaultSelectBoxStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { EditorInputCapabilities, IEditorOpenContext, IUntypedEditorInput } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IProjectState } from './projectState.js';

/** One of Sona's own pages, which opens like a file. There is one of each kind. */
export abstract class PageInput extends EditorInput {
	override get capabilities(): EditorInputCapabilities { return super.capabilities | EditorInputCapabilities.Singleton; }
	override get resource(): URI { return URI.from({ scheme: 'sona', path: this.typeId }); }
	override matches(other: EditorInput | IUntypedEditorInput): boolean { return super.matches(other) || other instanceof EditorInput && other.typeId === this.typeId; }
}

const sections = [
	[['projectContext', localize('context', "Project Context")], ['roles', localize('roles', "Roles")], ['teams', localize('teams', "Teams")], ['inference', localize('models', "Models")]],
	[['specs', localize('specs', "Specs")], ['models', localize('dataModels', "Data Models")], ['preview', localize('preview', "Preview")]],
	[['plan', localize('planning', "Plan and merge requests")], ['goalPlanning', localize('goalPlanning', "Goal planning")], ['tasks', localize('tasks', "Agent delegations")]],
	[['events', localize('events', "Events and Orchestrator")], ['meetings', localize('meetings', "Meetings")]],
];

/** Keep navigation outside the content that a page redraws. Commands reuse the existing pinned editors. */
export function sectionBar(parent: HTMLElement, editor: string, commands: ICommandService, workspace?: IWorkspaceContextService): DisposableStore {
	const store = new DisposableStore();
	const section = sections.find(group => group.some(([id]) => editor === 'sona.editor.' + id));
	if (!section) { return store; }
	const bar = append(parent, $('nav.sona-section', { 'aria-label': localize('pages', "Related pages") }));
	for (const [id, title] of section) {
		const active = editor === 'sona.editor.' + id;
		const button = append(bar, $<HTMLButtonElement>('button', { type: 'button', 'aria-pressed': String(active) }, title));
		store.add(addDisposableListener(button, 'click', () => {
			if (!active) { void commands.executeCommand('elasticMessage.' + id); }
		}));
		if (workspace && id === 'projectContext') {
			const update = () => button.hidden = !workspace.getWorkspace().folders.length;
			store.add(workspace.onDidChangeWorkspaceFolders(update));
			update();
		}
	}
	return store;
}

export function pageHeight(page: HTMLElement, size: Dimension): string {
	return Math.max(0, size.height - (page.previousElementSibling?.classList.contains('sona-section') ? 36 : 0)) + 'px';
}

export interface IPageContent {
	/** The page is drawn again only if this is not what it was. */
	readonly key: unknown;
	draw(): HTMLElement[];
}

/** A page that follows what the agents do while it can be seen, and keeps its place and focus. */
export abstract class LivePage extends EditorPane {

	private page!: HTMLElement;
	private content!: HTMLElement;
	private shown = '';
	private pressed = false;
	/** What can have the focus, to give it back after drawing. */
	private readonly keyed = new Map<string, HTMLElement>();
	/** Until the page is drawn again. */
	protected readonly inContent = this._register(new DisposableStore());
	private readonly soon = this._register(new RunOnceScheduler(() => this.update(), 100));
	protected get model() { return this.project.model; }

	constructor(
		id: string,
		private readonly name: string,
		group: IEditorGroup,
		telemetryService: ITelemetryService,
		themeService: IThemeService,
		storageService: IStorageService,
		protected readonly project: IProjectState,
		private readonly contextViewService: IContextViewService,
	) {
		super(id, group, telemetryService, themeService, storageService);
		this._register(project.onDidChange(() => this.changed()));
	}

	protected abstract createFilters(container: HTMLElement): void;
	protected abstract getContent(now: number): IPageContent;

	protected createEditor(parent: HTMLElement): void {
		this.page = append(parent, $('.elastic-message-page.sona-live', { tabindex: -1 }));
		append(this.page, $('h2', undefined, this.name));
		this.createFilters(append(this.page, $('.filters')));
		this.content = append(this.page, $('.content'));
		// Keep the original button through click dispatch even if a sample arrives between down and up.
		const window = getWindow(this.content);
		const release = () => {
			if (this.pressed) {
				this.pressed = false;
				this.changed();
			}
		};
		this._register(addDisposableListener(this.content, 'pointerdown', event => {
			if (event.isPrimary && event.button === 0 && event.target instanceof window.Element && event.target.closest('button')) {
				this.pressed = true;
			}
		}));
		this._register(addDisposableListener(window, 'pointerup', release, true));
		this._register(addDisposableListener(window, 'pointercancel', release, true));
		this._register(addDisposableListener(window, 'blur', release));
	}

	protected select(container: HTMLElement, label: string, choices: readonly string[], change: (index: number) => void, selected = 0): SelectBox {
		const box = this._register(new SelectBox(choices.map(text => ({ text })), selected, this.contextViewService, defaultSelectBoxStyles, { ariaLabel: label }));
		box.render(append(container, $('div')));
		this._register(box.onDidSelect(({ index }) => { change(index); this.update(); }));
		return box;
	}

	/** Gives an element a name by which it is found again after drawing. */
	protected key(key: string, element: HTMLElement): void {
		element.dataset.key = key;
		this.keyed.set(key, element);
	}

	protected section(title: string, ...content: HTMLElement[]): HTMLElement {
		return $('section', undefined, $('h3', undefined, title), ...content);
	}

	protected tile(label: string, value: string, detail: string, open?: () => void): HTMLElement {
		const tile = $(open ? 'button.tile.attention' : '.tile', open ? { type: 'button' } : undefined,
			$('span.label', undefined, ...open ? [$(ThemeIcon.asCSSSelector(Codicon.warning))] : [], label), $('span.value', undefined, value), $('span.detail', undefined, detail));
		if (open) {
			this.key('tile ' + label, tile);
			this.inContent.add(addDisposableListener(tile, 'click', open));
		}
		return tile;
	}

	protected changed(): void {
		if (this.isVisible() && !this.soon.isScheduled()) {
			this.soon.schedule();
		}
	}

	override async setInput(input: EditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		this.update();
	}

	protected override setEditorVisible(visible: boolean): void {
		super.setEditorVisible(visible);
		if (visible) {
			this.update();
		}
	}

	override focus(): void {
		super.focus();
		this.page.focus();
	}

	layout(dimension: Dimension): void {
		this.page.style.height = pageHeight(this.page, dimension);
	}

	protected update(): void {
		if (!this.isVisible() || this.pressed) {
			return;
		}
		// What is so now is not known without the broker, so what was seen last stays.
		const offline = !this.project.snapshot.state.connected && !!this.shown;
		this.page.classList.toggle('offline', offline);
		if (offline) {
			return;
		}
		const { key, draw } = this.getContent(Date.now());
		const shown = JSON.stringify([this.project.snapshot.state.connected, key]);
		if (shown === this.shown) {
			return;
		}
		this.shown = shown;
		const active = this.content.ownerDocument.activeElement as HTMLElement | null;
		const focused = this.content.contains(active) ? active?.dataset.key : undefined;
		const { scrollTop } = this.page;
		this.inContent.clear();
		this.keyed.clear();
		reset(this.content, ...draw());
		this.page.scrollTop = scrollTop;
		if (focused) {
			this.keyed.get(focused)?.focus();
		}
	}
}
