// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import './media/review.css';
import { $, addDisposableListener, append, clearNode, Dimension } from '../../../../base/browser/dom.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { MouseTargetType } from '../../../../editor/browser/editorBrowser.js';
import { DiffEditorWidget } from '../../../../editor/browser/widget/diffEditor/diffEditorWidget.js';
import { IModelService } from '../../../../editor/common/services/model.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import { ConfirmResult, IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { ICandidateFile, IElasticMessageService } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext, IUntypedEditorInput } from '../../../common/editor.js';
import { EditorInput, IEditorCloseHandler } from '../../../common/editor/editorInput.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { briefOf, IAgentGoals, LONGEST_BRIEF, withReview } from './agentGoals.js';
import { IAgentSessions } from './agentSessions.js';
import { PageInput } from './pages.js';
import { IProjectState } from './projectState.js';
import { currentReview, formatReview, ILineNote, IReviewTarget, lineRange, reviewFeedback } from './reviewNotes.js';

type Anchor = Omit<ILineNote, 'text'>;
function label(note: Anchor): string {
	return (note.side === 'base' ? 'Base' : 'Candidate') + ' L' + note.start + (note.end > note.start ? '–' + note.end : '');
}

export class ReviewInput extends PageInput {
	override readonly closeHandler: IEditorCloseHandler;
	private readonly discarded = this._register(new Emitter<void>());
	readonly onDidDiscard = this.discarded.event;
	private readonly draftKey: string;
	editing?: number;
	private dirty = false;
	override isDirty(): boolean { return this.dirty; }
	updateDirty(): void {
		const dirty = this.notes.length > 0 || this.text.length > 0;
		if (dirty) {
			const { notes, text, draft, file, editing } = this;
			this.storage.store(this.draftKey, JSON.stringify({ notes, text, draft, file, editing }), StorageScope.PROFILE, StorageTarget.MACHINE);
		} else if (this.dirty) {
			this.storage.remove(this.draftKey, StorageScope.PROFILE);
		}
		if (dirty !== this.dirty) {
			this.dirty = dirty;
			this._onDidChangeDirty.fire();
		}
	}

	readonly notes: ILineNote[] = [];
	file = 0;
	draft?: Anchor;
	text = '';
	sending = false;
	message = '';
	constructor(readonly review: IReviewTarget, readonly files: readonly ICandidateFile[], confirmDiscard: () => Promise<boolean>, private readonly storage: IStorageService) {
		super();
		this.draftKey = 'sona.review.' + JSON.stringify([review.session, review.folder, review.task, review.owner, review.round, review.commit, review.source, review.target]);
		const saved = storage.getObject<Pick<ReviewInput, 'notes' | 'text' | 'file' | 'draft' | 'editing'>>(this.draftKey, StorageScope.PROFILE);
		if (saved) {
			try {
				if (!files[saved.file] || !Array.isArray(saved.notes) || typeof saved.text !== 'string' ||
					(saved.editing !== undefined && (!saved.draft || !saved.notes[saved.editing]))) { throw new Error(); }
				if (saved.notes.length) { formatReview(review, files, saved.notes); }
				if (saved.draft) { formatReview(review, files, [{ ...saved.draft, text: 'x' }]); }
				this.notes.push(...saved.notes);
				this.file = saved.file;
				this.text = saved.text;
				this.draft = saved.draft;
				this.editing = saved.editing;
				this.dirty = true;
				this.message = 'Recovered unsent comments. Review them before sending.';
			} catch {
				this.message = 'Saved comments could not be matched to this diff.';
			}
		}
		this.closeHandler = {
			showConfirm: () => this.isDirty(),
			confirm: async editors => {
				if (this.sending || editors.some(({ editor }) => editor instanceof ReviewInput && editor.sending)) {
					return ConfirmResult.CANCEL;
				}
				return await confirmDiscard() ? ConfirmResult.DONT_SAVE : ConfirmResult.CANCEL;
			}
		};
	}
	// Close and Close All revert each discarded input, then veto if it is still dirty.
	override async revert(): Promise<void> {
		if (this.sending || !this.isDirty()) { return; }
		this.notes.length = 0;
		this.draft = undefined;
		this.editing = undefined;
		this.text = this.message = '';
		this.updateDirty();
		this.discarded.fire();
	}
	override get typeId(): string { return 'sona.input.reviewChanges'; }
	override get resource(): URI { return URI.from({ scheme: 'sona-review', path: '/' + this.review.session + '/' + this.review.round + '/' + this.review.commit }); }
	override matches(other: EditorInput | IUntypedEditorInput): boolean { return other instanceof ReviewInput && other.resource.toString() === this.resource.toString(); }
	override getName(): string { return 'Changes · ' + this.review.commit.slice(0, 9); }
}

export class ReviewEditor extends EditorPane {
	static readonly ID = 'sona.editor.reviewChanges';
	private page!: HTMLElement;
	private readonly controls = this._register(new DisposableStore());
	private readonly blobs = this._register(new DisposableStore());
	private readonly zones = this._register(new DisposableStore());
	private diff!: DiffEditorWidget;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetry: ITelemetryService,
		@IThemeService theme: IThemeService,
		@IStorageService storage: IStorageService,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IModelService private readonly models: IModelService,
		@ILanguageService private readonly languages: ILanguageService,
		@IDialogService private readonly dialogs: IDialogService,
		@IAgentSessions private readonly sessions: IAgentSessions,
		@IAgentGoals private readonly goals: IAgentGoals,
		@IElasticMessageService private readonly service: IElasticMessageService,
		@IProjectState private readonly project: IProjectState,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IWorkspaceTrustManagementService private readonly trust: IWorkspaceTrustManagementService,
	) {
		super(ReviewEditor.ID, group, telemetry, theme, storage);
	}

	protected createEditor(parent: HTMLElement): void {
		this.page = append(parent, $('.sona-review', { tabindex: -1 }));
		this.diff = this._register(this.instantiation.createInstance(DiffEditorWidget, append(this.page, $('.comparison')), {
			readOnly: true, domReadOnly: true, originalEditable: false, renderSideBySide: true, automaticLayout: true,
			diffWordWrap: 'on', lineNumbersMinChars: 3, folding: false,
			renderSideBySideInlineBreakpoint: 0, ignoreTrimWhitespace: false, renderMarginRevertIcon: false,
			renderOverviewRuler: false, scrollBeyondLastLine: false, minimap: { enabled: false }, glyphMargin: true,
			originalAriaLabel: 'Base lines', modifiedAriaLabel: 'Candidate lines',
		}, {}));
	}

	layout(size: Dimension): void { this.page.style.height = size.height + 'px'; }
	override focus(): void { super.focus(); this.page.focus(); }

	override async setInput(input: ReviewInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (token.isCancellationRequested || this.input !== input) { return; }
		this.render(input);
	}

	override clearInput(): void {
		this.reset();
		super.clearInput();
	}

	private reset(): void {
		this.controls.clear();
		this.zones.clear();
		this.diff.setModel(null);
		this.blobs.clear();
	}

	private budget(input: ReviewInput): number {
		const work = this.goals.workOf(input.review.owner);
		return LONGEST_BRIEF - withReview(briefOf(this.goals.goal, work), input.review.commit).length;
	}

	private render(input: ReviewInput): void {
		this.reset();
		const { files, review } = input;
		const header = append(this.page, $('.heading'));
		const footer = append(this.page, $('.feedback'));
		this.controls.add({ dispose: () => { header.remove(); footer.remove(); } });
		const title = append(header, $('div', undefined, 'T' + review.task + ' · ' + review.source + ' → ' + review.target + ' · ' + review.owner));
		append(title, $('code', undefined, review.commit));
		if (!files.length) { append(header, $('p', undefined, 'This candidate has no file changes.')); return; }
		const toolbar = append(header, $('.tools'));
		const picker = append(toolbar, $('select', { 'aria-label': 'Changed file' })) as HTMLSelectElement;
		for (const file of files) {
			append(picker, $('option', undefined, file.status + '   ' + file.path + (file.skipped ? ' · ' + file.skipped : '')));
		}
		picker.selectedIndex = input.file;
		const summary = append(header, $('.summary'));
		const notice = append(footer, $('.notice', { role: 'status' }, input.message));
		const rows = append(footer, $('.notes'));
		const editor = append(footer, $('.compose'));
		const actions = append(footer, $('.tools'));
		const dynamic = this.controls.add(new DisposableStore());
		const button = (parent: HTMLElement, text: string, run: () => void, store = dynamic) => {
			const element = append(parent, $('button', { type: 'button' }, text)) as HTMLButtonElement;
			element.disabled = input.sending;
			store.add(addDisposableListener(element, 'click', run));
			return element;
		};
		const show = (index: number) => {
			input.file = picker.selectedIndex = index;
			this.zones.clear();
			this.diff.setModel(null);
			this.blobs.clear();
			const file = files[index];
			summary.textContent = file.skipped ? file.skipped + '. Inspect this change with Git.' :
				(file.beforeMode !== file.afterMode ? file.beforeMode + ' → ' + file.afterMode + ' · ' : '') +
				'Base on the left, candidate on the right. Select lines or click a line number.';
			if (file.skipped) { draw(); return; }
			const language = () => this.languages.createByFilepathOrFirstLine(URI.file('/' + file.path));
			const original = this.blobs.add(this.models.createModel(file.before ?? '', language()));
			const modified = this.blobs.add(this.models.createModel(file.after ?? '', language()));
			this.diff.setModel({ original, modified });
			draw();
		};
		let comment: HTMLTextAreaElement | undefined;
		const buttons = new Map<ILineNote['side'], HTMLButtonElement>();
		const compose = (anchor: Anchor) => {
			if (input.sending || input.draft) { return; }
			input.draft = anchor;
			draw();
			comment?.focus();
		};
		for (const side of ['base', 'candidate'] as const) {
			const pane = side === 'base' ? this.diff.getOriginalEditor() : this.diff.getModifiedEditor();
			const select = (line?: number) => {
				const selection = pane.getSelection();
				if (!selection || !pane.getModel()?.getValueLength()) { return; }
				const range = line ? { start: line, end: line } : lineRange(selection.startLineNumber, selection.endLineNumber, selection.endColumn);
				compose({ file: input.file, side, ...range });
			};
			buttons.set(side, button(toolbar, side === 'base' ? 'Comment on base' : 'Comment on candidate', () => select(), this.controls));
			this.controls.add(pane.onMouseDown(e => {
				if (e.event.leftButton && e.target.position && (e.target.type === MouseTargetType.GUTTER_LINE_NUMBERS || e.target.type === MouseTargetType.GUTTER_GLYPH_MARGIN)) {
					select(e.target.position.lineNumber);
				}
			}));
		}
		const draw = () => {
			input.updateDirty();
			this.zones.clear();
			dynamic.clear();
			clearNode(rows); clearNode(editor); clearNode(actions);
			picker.disabled = !!input.draft || input.sending;
			for (const [i, item] of input.notes.entries()) {
				if (item.file === input.file) {
					const pane = item.side === 'base' ? this.diff.getOriginalEditor() : this.diff.getModifiedEditor();
					const domNode = $('.sona-line-note', { title: item.text }, label(item) + ' · ' + item.text);
					pane.changeViewZones(accessor => {
						const id = accessor.addZone({ afterLineNumber: item.end, heightInPx: 46, domNode });
						this.zones.add({ dispose: () => pane.changeViewZones(a => a.removeZone(id)) });
					});
				}
				const row = append(rows, $('.note'));
				button(row, files[item.file].path + ' · ' + label(item), () => {
					show(item.file);
					(item.side === 'base' ? this.diff.getOriginalEditor() : this.diff.getModifiedEditor()).revealLineInCenter(item.start);
				}).disabled = !!input.draft || input.sending;
				append(row, $('span', undefined, item.text));
				button(row, 'Edit', () => {
					input.editing = i;
					input.draft = { file: item.file, side: item.side, start: item.start, end: item.end };
					input.text = item.text;
					show(item.file);
					comment?.focus();
				}).disabled = !!input.draft || input.sending;
				button(row, 'Remove', () => { input.notes.splice(i, 1); draw(); }).disabled = !!input.draft || input.sending;
			}
			for (const [side, element] of buttons) {
				element.disabled = !!input.draft || input.sending || !(side === 'candidate' ? files[input.file].after : files[input.file].before);
			}
			comment = undefined;
			const anchor = input.draft;
			if (anchor) {
				const text = append(editor, $('textarea', { 'aria-label': 'Review comment', placeholder: label(anchor) + ' · What needs to change?' })) as HTMLTextAreaElement;
				comment = text;
				text.value = input.text;
				const pending = () => {
					const notes = input.notes.slice();
					notes[input.editing ?? notes.length] = { ...anchor, text: input.text.trim() };
					return notes;
				};
				const finish = () => {
					input.draft = undefined; input.editing = undefined; input.text = ''; notice.textContent = ''; draw();
				};
				const save = button(actions, input.editing === undefined ? 'Add comment' : 'Save comment', () => {
					const notes = pending();
					try { reviewFeedback(review, files, notes, this.budget(input)); }
					catch (error) { notice.textContent = error.message; return; }
					input.notes.splice(0, input.notes.length, ...notes);
					finish();
				});
				button(actions, 'Cancel', finish);
				const counter = append(actions, $('span', { 'aria-live': 'polite' }));
				const count = () => {
					const notes = pending();
					const empty = !input.text.trim();
					if (empty) { notes[input.editing ?? notes.length - 1] = { ...anchor, text: 'x' }; }
					const remaining = this.budget(input) - formatReview(review, files, notes).length + Number(empty);
					counter.textContent = remaining + ' characters left';
					save.disabled = empty || remaining < 0;
				};
				dynamic.add(addDisposableListener(text, 'input', () => { input.text = text.value; input.updateDirty(); count(); }));
				count();
			} else {
				const remaining = this.budget(input) - (input.notes.length ? formatReview(review, files, input.notes).length : 0);
				append(actions, $('span', undefined, input.notes.length + (input.notes.length === 1 ? ' comment' : ' comments') + ' · ' + remaining + ' characters left'));
				const send = button(actions, 'Send feedback & resume', () => {
					if (input.sending) { return; }
					input.message = '';
					input.sending = true;
					draw();
					this.submit(input).catch(error => input.message = error.message).finally(() => {
						input.sending = false;
						if (this.input === input && !input.isDisposed()) { this.render(input); }
					});
				});
				send.disabled = !input.notes.length || input.sending || remaining < 0;
			}
		};
		this.controls.add(input.onDidDiscard(() => { notice.textContent = ''; draw(); }));
		this.controls.add(addDisposableListener(picker, 'change', () => show(picker.selectedIndex)));
		show(input.file);
	}

	private async submit(input: ReviewInput): Promise<void> {
		const r = input.review;
		const text = reviewFeedback(r, input.files, input.notes, this.budget(input));
		const pid = this.project.snapshot.state.agents.find(a => a.name === r.owner)?.pid;
		const check = () => {
			const record = this.sessions.record;
			const folder = record?.agents.find(a => a.name === r.owner)?.folder;
			if (this.input !== input || input.isDisposed() || !this.trust.isWorkspaceTrusted() || this.sessions.id !== r.session ||
				!this.workspace.getWorkspace().folders.some(f => f.uri.scheme === 'file' && f.uri.toString() === folder && f.uri.fsPath === r.folder) ||
				!currentReview(r, record?.plan, this.goals.goal, this.goals.workOf(r.owner))) {
				throw new Error('The assignment or review changed. Reopen the current round in Plan.');
			}
			if (text.length > this.budget(input)) { throw new Error('The available brief size changed. Review the comments again.'); }
			const snapshot = this.project.snapshot;
			if (snapshot.session !== r.session || !snapshot.state.connected || this.project.meeting?.has(r.owner) || snapshot.warnings?.has(r.owner) ||
				!pid || !snapshot.state.agents.some(a => a.name === r.owner && a.pid === pid && a.state === 'idle') || snapshot.state.requests.some(q => q.from === r.owner || q.to === r.owner)) {
				throw new Error('Owner busy or unavailable. Check Monitor and try again.');
			}
		};
		check();
		const { confirmed } = await this.dialogs.confirm({ message: 'Send feedback and resume ' + r.owner + '?', detail: text, primaryButton: 'Send & resume' });
		if (!confirmed) { return; }
		check();
		await this.goals.remind(r.owner, text, undefined, async () => {
			check();
			const build = await this.service.getMergeBuild(r.folder, r.source, r.target);
			if (build.merged || build.candidate !== r.commit) { throw new Error('Build changed or already merged. Check the build again.'); }
			check();
		});
		input.notes.length = 0;
		input.updateDirty();
		input.message = 'Feedback queued for ' + r.owner + '. Run the merge check again after revisions.';
	}
}
