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
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IAgentSessions } from './agentSessions.js';
import { PageInput } from './pages.js';
import { emptyPlan, IPlan } from './plan.js';
import { approveDraft, IRequirement, linked, markdown, reqId, specId } from './specs.js';

export class SpecsInput extends PageInput {
	override get typeId(): string { return 'sona.input.specs'; }
	override getName(): string { return 'Specs'; }
	override getIcon(): ThemeIcon { return Codicon.book; }
}

export class SpecsAction extends Action2 {
	constructor() {
		super({ id: 'elasticMessage.specs', title: localize2('specs', "Specs"), category: localize2('agents', "Agents"), f1: true });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(IEditorService).openEditor(new SpecsInput(), { pinned: true, revealIfOpened: true });
	}
}

export class SpecsEditor extends EditorPane {
	static readonly ID = 'sona.editor.specs';
	private page!: HTMLElement;
	private notice!: HTMLElement;
	private content!: HTMLElement;
	private readonly controls = this._register(new DisposableStore());
	private editing = false;
	private busy = false;
	private ready = false;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetry: ITelemetryService,
		@IThemeService theme: IThemeService,
		@IStorageService storage: IStorageService,
		@IAgentSessions private readonly sessions: IAgentSessions,
	) {
		super(SpecsEditor.ID, group, telemetry, theme, storage);
		this._register(sessions.onDidChangePlan(() => this.refresh()));
		this._register(sessions.onDidChange(() => {
			this.editing = false;
			if (this.notice) { this.notice.textContent = ''; }
			this.refresh();
		}));
	}

	protected createEditor(parent: HTMLElement): void {
		this.page = append(parent, $('.elastic-message-page.sona-plan.sona-specs', { tabindex: -1 }));
		this.notice = append(this.page, $('.notice', { role: 'status' }));
		this.content = append(this.page, $('div'));
		this.sessions.ready.then(() => { this.ready = true; this.refresh(); }, error => this.notice.textContent = error.message);
	}

	layout(size: Dimension): void { this.page.style.height = size.height + 'px'; }
	override focus(): void { super.focus(); this.page.focus(); }

	private get plan(): IPlan { return this.sessions.record?.plan ?? emptyPlan; }

	private button(parent: HTMLElement, label: string, click: () => void | Promise<void>, primary = false): HTMLButtonElement {
		const button = append(parent, $<HTMLButtonElement>('button', { type: 'button' }, label));
		button.classList.toggle('primary', primary);
		this.controls.add(addDisposableListener(button, 'click', async () => {
			if (this.busy) { return; }
			const session = this.sessions.id;
			this.busy = true;
			this.notice.textContent = '';
			this.content.inert = true;
			try {
				await click();
			} catch (error) {
				if (session === this.sessions.id) {
					this.notice.textContent = error.message;
					this.page.scrollTop = 0;
				}
			} finally {
				this.busy = false;
				this.content.inert = false;
				this.refresh();
				if (this.editing && !this.notice.textContent && label !== '+ Requirement') {
					this.content.querySelector<HTMLInputElement>('input')?.focus();
				}
			}
		}));
		return button;
	}

	private reset(): void {
		this.controls.clear();
		clearNode(this.content);
	}

	private refresh(): void {
		if (!this.ready || this.busy || this.editing || this._store.isDisposed) { return; }
		this.reset();
		const plan = this.plan;
		const docs = plan.specs ?? [];
		const head = append(this.content, $('.line'));
		append(head, $('h2', undefined, 'Specs'));
		append(head, $('span.detail', undefined, 'Session specifications'));
		this.button(head, '+ New spec', () => this.edit(docs.length), true);
		append(this.content, $('p.detail', undefined, 'Draft a rule and acceptance scenario for each requirement. Approving a revision clears linked open reviews. Completed tasks retain their original version.'));
		docs.forEach((doc, i) => {
			const card = append(this.content, $('article'));
			const row = append(card, $('.line'));
			append(row, $('span.tag', undefined, specId(i)));
			append(row, $('strong', undefined, (doc.draft ?? doc.history.at(-1)!).title));
			this.button(row, doc.draft ? 'Edit draft' : 'Revise', () => this.edit(i));
			const affected = plan.tasks.filter(t => linked(plan, t).some(r => r.index === i));
			for (const task of affected) {
				const refs = linked(plan, task).filter(r => r.index === i);
				append(card, $('p.detail', undefined, [
					'T' + task.id + ' ' + task.title, refs.map(r => r.key).join(', '),
					task.mr && task.mr.source + ' → ' + task.mr.target, task.mr?.round?.candidate,
					refs.some(r => !r.current) && (task.done ? 'Older version · assess follow-up' : 'Relink in Plan')
				].filter(Boolean).join(' · ')));
			}
			const versions = doc.draft ? [...doc.history, doc.draft] : doc.history;
			for (let v = versions.length - 1; v >= 0; v--) {
				const draft = v === doc.history.length;
				const details = append(card, $<HTMLDetailsElement>('details'));
				details.open = v === versions.length - 1;
				append(details, $('summary', undefined, (draft ? 'Draft' : 'Approved') + ' v' + (v + 1)));
				append(details, $('pre', undefined, markdown(versions[v], i, v + 1, draft)));
			}
			if (doc.draft) {
				this.button(card, 'Adopt v' + versions.length, async () => {
					if (plan !== this.plan) { throw new Error('Review the current version first.'); }
					await this.sessions.savePlan(approveDraft(plan, i), plan);
				}, true);
			}
		});
	}

	private edit(index: number): void {
		this.editing = true;
		this.reset();
		const doc = this.plan.specs?.[index];
		const current = doc?.draft ?? doc?.history.at(-1);
		append(this.content, $('h2', undefined, specId(index) + ' · Draft v' + ((doc?.history.length ?? 0) + 1)));
		const field = (parent: HTMLElement, name: string, value = '', placeholder = '') => {
			const label = append(parent, $('label.field', undefined, name));
			const input = append(label, $<HTMLInputElement>('input', { type: 'text', 'aria-label': name, placeholder }));
			input.value = value;
			return () => input.value.trim();
		};
		const title = field(this.content, 'Title', current?.title);
		const objective = field(this.content, 'Objective', current?.objective);
		const list = append(this.content, $('div'));
		const read: (() => IRequirement)[] = [];
		const add = (r?: IRequirement) => {
			const group = append(list, $('fieldset', undefined, $('legend', undefined, reqId(read.length))));
			const rule = field(group, 'EARS requirement', r?.rule, 'When …, the system shall …');
			const given = field(group, 'Given', r?.given, 'Starting condition');
			const when = field(group, 'When', r?.when, 'Event');
			const then = field(group, 'Then', r?.then, 'Observable result');
			const test = field(group, 'Test reference (optional)', r?.test);
			read.push(() => ({ rule: rule(), given: given(), when: when(), then: then(), test: test() }));
		};
		if (current) { current.requirements.forEach(add); } else { add(); }
		const row = append(this.content, $('.line'));
		this.button(row, '+ Requirement', () => add());
		this.button(row, 'Save draft', async () => {
			const plan = this.plan;
			const specs = [...plan.specs ?? []];
			if (specs[index] !== doc) { throw new Error('Specification changed. Reopen the draft.'); }
			specs[index] = { history: doc?.history ?? [], draft: { title: title(), objective: objective(), requirements: read.map(get => get()) } };
			await this.sessions.savePlan({ ...plan, specs }, plan);
			this.editing = false;
		}, true);
		this.button(row, 'Cancel', () => { this.editing = false; });
	}
}
