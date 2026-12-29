/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import './media/elasticMessage.css';
import { $, append, Dimension, reset } from '../../../../base/browser/dom.js';
import { SelectBox } from '../../../../base/browser/ui/selectBox/selectBox.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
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
import { IElasticMessageModel } from './elasticMessageModel.js';

/** One of Sona's own pages, which opens like a file. There is one of each kind. */
export abstract class PageInput extends EditorInput {
	override get capabilities(): EditorInputCapabilities { return super.capabilities | EditorInputCapabilities.Singleton; }
	override get resource(): URI { return URI.from({ scheme: 'sona', path: this.typeId }); }
	override matches(other: EditorInput | IUntypedEditorInput): boolean { return super.matches(other) || other instanceof EditorInput && other.typeId === this.typeId; }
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
	/** What can have the focus, to give it back after drawing. */
	private readonly keyed = new Map<string, HTMLElement>();
	/** Until the page is drawn again. */
	protected readonly inContent = this._register(new DisposableStore());
	private readonly soon = this._register(new RunOnceScheduler(() => this.update(), 100));
	/** "5 minutes ago" becomes wrong by itself. */
	private readonly later: RunOnceScheduler;

	constructor(
		id: string,
		private readonly name: string,
		every: number,
		group: IEditorGroup,
		telemetryService: ITelemetryService,
		themeService: IThemeService,
		storageService: IStorageService,
		protected readonly model: IElasticMessageModel,
		private readonly contextViewService: IContextViewService,
	) {
		super(id, group, telemetryService, themeService, storageService);
		this.later = this._register(new RunOnceScheduler(() => this.update(), every));
		this._register(model.onDidChange(() => this.changed()));
	}

	protected abstract createFilters(container: HTMLElement): void;
	protected abstract getContent(now: number): IPageContent;

	protected createEditor(parent: HTMLElement): void {
		this.page = append(parent, $('.elastic-message-page.sona-live', { tabindex: -1 }));
		append(this.page, $('h2', undefined, this.name));
		this.createFilters(append(this.page, $('.filters')));
		this.content = append(this.page, $('.content'));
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

	protected tile(label: string, value: string, detail: string, attention = false): HTMLElement {
		return $(attention ? '.tile.attention' : '.tile', undefined,
			$('.label', undefined, ...attention ? [$(ThemeIcon.asCSSSelector(Codicon.warning))] : [], label), $('.value', undefined, value), $('.detail', undefined, detail));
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
		} else {
			this.later.cancel();
		}
	}

	override focus(): void {
		super.focus();
		this.page.focus();
	}

	layout(dimension: Dimension): void {
		this.page.style.height = `${dimension.height}px`;
	}

	protected update(): void {
		if (!this.isVisible()) {
			return;
		}
		this.later.schedule();
		// What is so now is not known without the broker, so what was seen last stays.
		const offline = !this.model.state.connected && !!this.shown;
		this.page.classList.toggle('offline', offline);
		if (offline) {
			return;
		}
		const { key, draw } = this.getContent(Date.now());
		const shown = JSON.stringify([this.model.state.connected, key]);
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
