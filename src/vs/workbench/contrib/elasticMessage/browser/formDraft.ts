// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { $, addDisposableListener, append, clearNode } from '../../../../base/browser/dom.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { hasKey } from '../../../../base/common/types.js';
import { ConfirmResult, IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext } from '../../../common/editor.js';
import { IEditorCloseHandler } from '../../../common/editor/editorInput.js';
import { PageInput } from './pages.js';

/** Keep the pending edit on the input. Editor panes are reused and can be disposed when a tab moves. */
export abstract class DraftInput<T> extends PageInput {
	private readonly discarded = this._register(new Emitter<void>());
	readonly onDidDiscard = this.discarded.event;
	override readonly closeHandler: IEditorCloseHandler;
	draft?: T;
	busy = false;

	constructor(dialogs: IDialogService) {
		super();
		this.closeHandler = {
			showConfirm: () => this.isDirty() || this.busy,
			confirm: async editors => {
				if (this.busy || editors.some(({ editor }) => editor instanceof DraftInput && editor.busy)) { return ConfirmResult.CANCEL; }
				return (await dialogs.confirm({ message: 'Discard unsaved changes to ' + this.getName() + '?', primaryButton: 'Discard' })).confirmed
					? ConfirmResult.DONT_SAVE : ConfirmResult.CANCEL;
			}
		};
	}

	override isDirty(): boolean { return this.draft !== undefined; }
	update(draft: T | undefined): void {
		const previous = this.isDirty();
		this.draft = draft;
		if (this.isDirty() !== previous) { this._onDidChangeDirty.fire(); }
	}
	override async revert(): Promise<void> {
		if (this.busy) { return; }
		this.update(undefined);
		this.discarded.fire();
	}
}

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
type Value = { label: string; type: string; value: string; checked: boolean };
function fields(root: HTMLElement): Field[] {
	const controls: Field[] = [];
	const collect = (parent: Element) => {
		for (const node of parent.children) {
			if (isField(node)) { controls.push(node); }
			else { collect(node); }
		}
	};
	collect(root);
	return controls;
}

function isField(node: Element): node is Field {
	return node.localName === 'input' || node.localName === 'select' || node.localName === 'textarea';
}

function describe(field: Field): Value {
	return {
		label: field.getAttribute('aria-label') ?? field.closest('label')?.textContent?.trim() ?? field.getAttribute('placeholder') ?? '',
		type: field.type, value: field.value, checked: hasKey(field, { checked: true }) && field.checked
	};
}

export interface FormDraft<T> {
	readonly data: T;
	readonly values: Value[];
}

export abstract class FormPane<T> extends EditorPane {
	private readonly binding = this._register(new DisposableStore());
	private readonly listeners = this._register(new DisposableStore());
	protected get editor(): DraftInput<FormDraft<T>> | undefined { return this.input as DraftInput<FormDraft<T>> | undefined; }

	protected abstract showForm(draft?: FormDraft<T>): void;

	override async setInput(input: DraftInput<FormDraft<T>>, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (token.isCancellationRequested || input !== this.input) { return; }
		this.binding.clear();
		this.binding.add(input.onDidDiscard(() => this.showForm()));
		this.showForm(input.draft);
	}

	override clearInput(): void {
		this.binding.clear();
		this.listeners.clear();
		super.clearInput();
	}

	/** Lock the submitted form until the service has either saved it or reported a failure. */
	protected async submit<R>(node: HTMLElement, write: () => Promise<R>): Promise<R> {
		const input = this.editor;
		if (!input || input.busy) { throw new Error('The form is no longer available.'); }
		input.busy = node.inert = true;
		try { return await write(); }
		finally { input.busy = node.inert = false; }
	}

	protected finishForm(): void {
		this.listeners.clear();
		this.editor?.update(undefined);
	}

	protected unavailable(node: HTMLElement, draft: FormDraft<T>): void {
		this.listeners.clear();
		clearNode(node);
		append(node, $('p', undefined, 'This draft belongs to a different session or an earlier version. Copy the values you need, then revert the tab.'));
		append(node, $('pre', undefined, draft.values.map(v => v.label + ' · ' + (v.type === 'checkbox' ? String(v.checked) : v.value)).join('\n')));
	}

	/** Restore only an identical field layout. Reapply changes to refresh dependent controls, never button actions. */
	protected track(node: HTMLElement, data: T, draft?: FormDraft<T>): void {
		this.listeners.clear();
		const editor = this.editor;
		if (!editor) { return; }
		if (draft) {
			const elements = fields(node);
			if (elements.length !== draft.values.length || elements.some((el, i) => {
				const saved = draft.values[i];
				return el.type !== saved.type || describe(el).label !== saved.label ||
					(hasKey(el, { options: true }) && saved.value && !Array.from(el.options).some(o => o.value === saved.value));
			})) { this.unavailable(node, draft); return; }
			elements.forEach((el, i) => {
				const saved = draft.values[i];
				if (hasKey(el, { checked: true }) && el.type === 'checkbox') { el.checked = saved.checked; }
				else { el.value = saved.value; }
				el.dispatchEvent(new Event('change'));
			});
		}
		const remember = () => editor.update({ data, values: fields(node).map(describe) });
		this.listeners.add(addDisposableListener(node, 'input', remember));
		this.listeners.add(addDisposableListener(node, 'change', remember));
	}
}
