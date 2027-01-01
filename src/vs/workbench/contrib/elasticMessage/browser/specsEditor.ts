/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import './media/elasticMessage.css';
import { specFailures } from './taskEvidence.js';
import { $, addDisposableListener, append, clearNode, Dimension } from '../../../../base/browser/dom.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IEditorOpenContext } from '../../../common/editor.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize2 } from '../../../../nls.js';
import { Action2 } from '../../../../platform/actions/common/actions.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { DraftInput } from './formDraft.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IAgentSessions } from './agentSessions.js';
import { pageHeight, sectionBar } from './pages.js';
import { emptyPlan, IPlan } from './plan.js';
import { TeamForm } from './teamForm.js';
import { blankCheck, EditableCheck } from './verification.js';
import { verificationForm } from './verificationForm.js';
import { approveDraft, IRequirement, ISpec, linked, markdown, reqId, specId } from './specs.js';

interface Draft { session: string; index: number; original: string; spec: ISpec }
export class SpecsInput extends DraftInput<Draft> {
	override get typeId(): string { return 'sona.input.specs'; }
	override getName(): string { return 'Specs'; }
	override getIcon(): ThemeIcon { return Codicon.book; }
}

export class SpecsAction extends Action2 {
	constructor() {
		super({ id: 'elasticMessage.specs', title: localize2('specs', "Specs"), category: localize2('agents', "Agents"), f1: true });
	}

	async run(accessor: ServicesAccessor, index?: number): Promise<void> {
		const pane = await accessor.get(IEditorService).openEditor(new SpecsInput(accessor.get(IDialogService)), { pinned: true, revealIfOpened: true });
		if (pane instanceof SpecsEditor && index !== undefined) { pane.reviewFailure(index); }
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
		@ICommandService private readonly commands: ICommandService,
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

	private readonly discard = this._register(new MutableDisposable());

	override clearInput(): void {
		this.discard.clear();
		super.clearInput();
	}

	override async setInput(input: SpecsInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		await this.sessions.ready;
		if (token.isCancellationRequested || this.input !== input) { return; }
		const render = () => {
			this.editing = false;
			this.notice.textContent = '';
			this.refresh();
		};
		this.discard.value = input.onDidDiscard(render);
		render();
	}

	protected createEditor(parent: HTMLElement): void {
		this._register(sectionBar(parent, this.getId(), this.commands));
		this.page = append(parent, $('.elastic-message-page.sona-plan.sona-specs', { tabindex: -1 }));
		this.notice = append(this.page, $('.notice', { role: 'status' }));
		this.content = append(this.page, $('div'));
		this.sessions.ready.then(() => { this.ready = true; this.refresh(); }, error => this.notice.textContent = error.message);
	}

	layout(size: Dimension): void { this.page.style.height = pageHeight(this.page, size); }
	override focus(): void { super.focus(); this.page.focus(); }

	private get plan(): IPlan { return this.sessions.record?.plan ?? emptyPlan; }

	private button(parent: HTMLElement, label: string, click: () => void | Promise<void>, primary = false): HTMLButtonElement {
		const button = append(parent, $<HTMLButtonElement>('button', { type: 'button' }, label));
		button.classList.toggle('primary', primary);
		this.controls.add(addDisposableListener(button, 'click', async () => {
			if (this.busy) { return; }
			const session = this.sessions.id;
			const input = this.input as SpecsInput;
			input.busy = this.busy = true;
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
				input.busy = this.busy = false;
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
		const pending = (this.input as SpecsInput | undefined)?.draft;
		if (pending) {
			if (pending.session === this.sessions.id) { this.edit(pending.index, pending); }
			else {
				this.reset();
				this.notice.textContent = 'An unsaved specification belongs to another session. Return to that session or close this tab to discard it.';
			}
			return;
		}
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
			this.failureNotes(card, i);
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
				const review = versions[v].planningReview;
				if (review) { append(details, $('p.detail', undefined, 'Original work reviewed by ' + review.by + ' · ' + review.summary)); }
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

	reviewFailure(index: number): void {
		if (this.ready && !this.editing && !this.busy && specFailures(this.plan, index).length) { this.edit(index); }
	}

	private failureNotes(parent: HTMLElement, index: number): void {
		for (const failure of specFailures(this.plan, index)) {
			append(parent, $('strong', undefined, 'Review failed verification · T' + failure.task + ' · ' + failure.affected.join(', ')));
			for (const c of failure.attempt.checks.filter(c => c.status === 'fail')) {
				append(parent, $('p', undefined, c.check + ' · ' + c.summary));
			}
		}
	}

	private edit(index: number, pending?: Draft): void {
		const input = this.input as SpecsInput;
		const session = this.sessions.id;
		this.editing = true;
		this.reset();
		const doc = this.plan.specs?.[index];
		const original = pending?.original ?? JSON.stringify(doc ?? null);
		const current = pending?.spec ?? doc?.draft ?? doc?.history.at(-1);
		append(this.content, $('h2', undefined, specId(index) + ' · Draft v' + ((doc?.history.length ?? 0) + 1)));
		this.failureNotes(this.content, index);
		const field = (parent: HTMLElement, name: string, value = '', placeholder = '') => {
			const label = append(parent, $('label.field', undefined, name));
			const input = name === 'Title' || name.startsWith('Test reference') || name.startsWith('Design decision') || name === 'Objective'
				? append(label, $<HTMLInputElement>('input', { type: 'text', 'aria-label': name, placeholder }))
				: append(label, $<HTMLTextAreaElement>('textarea', { rows: 3, 'aria-label': name, placeholder }));
			input.value = value;
			return () => input.value.trim();
		};
		const title = field(this.content, 'Title', current?.title);
		const objective = field(this.content, 'Objective', current?.objective);
		const list = append(this.content, $('div'));
		const rows: { group: HTMLElement; read: () => IRequirement; up: HTMLButtonElement; down: HTMLButtonElement; remove: HTMLButtonElement }[] = [];
		let checks: EditableCheck[] | undefined = current?.verification?.map(c => ({ ...c, requirements: [...c.requirements], invariants: [...c.invariants] }));
		const collect = (): ISpec => ({ title: title(), objective: objective(), requirements: rows.map(r => r.read()),
			...checks ? { verification: structuredClone(checks) } : {} });
		const changed = () => input.update({ session, index, original, spec: collect() });
		this.controls.add(addDisposableListener(this.content, 'input', changed));
		const panel = append(this.content, $('.sona-teams'));
		const local = this.controls.add(new MutableDisposable<TeamForm>());
		const refresh = () => {
			clearNode(panel);
			const form = local.value = new TeamForm(changed);
			const ids = rows.map(row => reqId(row.read().number!));
			const redraw = () => { refresh(); changed(); };
			if (checks) {
				for (const c of checks) { c.requirements = c.requirements.filter(id => ids.includes(id)); }
				verificationForm(panel, form, checks, ids, redraw);
			} else {
				form.button(panel, 'Add Verification Plan', () => { checks = [blankCheck(1, ids.length === 1 ? ids : [])]; redraw(); });
			}
		};
		const update = () => rows.forEach((item, i) => {
			item.up.disabled = i === 0;
			item.down.disabled = i === rows.length - 1;
			item.remove.disabled = rows.length === 1;
			list.appendChild(item.group);
		});
		let next = 0;
		for (const spec of [...doc?.history ?? [], ...current ? [current] : []]) {
			spec.requirements.forEach((r, i) => next = Math.max(next, (r.number ?? i) + 1));
		}
		const add = (number: number, r?: IRequirement) => {
			const group = append(list, $('fieldset', undefined, $('legend', undefined, reqId(number))));
			const rule = field(group, 'EARS requirement', r?.rule, 'When …, the system shall …');
			const given = field(group, 'Given', r?.given, 'Starting condition');
			const when = field(group, 'When', r?.when, 'Event');
			const then = field(group, 'Then', r?.then, 'Observable result');
			const test = field(group, doc?.history[0]?.planningReview && !checks ? 'Test reference or verification method' : 'Test reference (optional)', r?.test);
			const design = field(group, 'Design decision and rationale (optional)', r?.design);
			const move = (delta: number) => {
				const at = rows.findIndex(item => item.group === group);
				const [row] = rows.splice(at, 1);
				if (delta) { rows.splice(at + delta, 0, row); } else { group.remove(); }
				update(); refresh(); changed();
			};
			rows.push({ group, read: () => ({ number, rule: rule(), given: given(), when: when(), then: then(), test: test(), ...design() ? { design: design() } : {} }),
				up: this.button(group, 'Move up', () => move(-1)), down: this.button(group, 'Move down', () => move(1)),
				remove: this.button(group, 'Delete requirement', () => move(0)) });
		};
		if (current) { current.requirements.forEach((r, i) => add(r.number ?? i, r)); } else { add(next++); }
		update(); refresh();
		const row = append(this.content, $('.line'));
		this.button(row, '+ Requirement', () => { add(next++); update(); refresh(); changed(); });
		this.button(row, 'Save draft', async () => {
			const plan = this.plan;
			const specs = [...plan.specs ?? []];
			if (session !== this.sessions.id || original !== JSON.stringify(specs[index] ?? null)) { throw new Error('Specification changed. Reopen the draft.'); }
			specs[index] = { history: doc?.history ?? [], draft: collect() };
			await this.sessions.savePlan({ ...plan, specs }, plan);
			input.update(undefined);
			this.editing = false;
		}, true);
		this.button(row, 'Cancel', () => { input.update(undefined); this.editing = false; });
	}
}
