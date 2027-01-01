/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import './media/elasticMessage.css';
import { $, addDisposableListener, append, clearNode, Dimension } from '../../../../base/browser/dom.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { dirname, join } from '../../../../base/common/path.js';
import { URI } from '../../../../base/common/uri.js';
import { ITerminalService } from '../../terminal/browser/terminal.js';
import { engineProgram } from './agentNames.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2 } from '../../../../platform/actions/common/actions.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { DraftInput, FormDraft, FormPane } from './formDraft.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { briefOf, IAgentGoals, LONGEST_BRIEF } from './agentGoals.js';
import { equals } from '../../../../base/common/objects.js';
import { acceptPrerequisite, IVerificationAttempt, recordAttempt, reopen, reopenSet, revisions, singleLine, specFailures, stalePrerequisites } from './taskEvidence.js';
import { unavailable } from './eventRules.js';
import { GroupChats, IGroupChats } from './groupChats.js';
import { verificationBatches } from './independentVerification.js';
import { requestView, sameBinding, sameFindings, verifierBinding, VerifierRequest } from './verifierRequest.js';
import { history, runVisibleCheck, scopeSummary, VerificationEdit, verificationView } from './verificationView.js';
import { IAgentSessions, IAgentWork } from './agentSessions.js';
import { IProjectState } from './projectState.js';
import { displayName } from './elasticMessageModel.js';
import { ReviewInput } from './reviewEditor.js';
import { CandidateInput } from './designEditor.js';
import { pageHeight, sectionBar } from './pages.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IElasticMessageService, IEmMessage } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { checkLine, contractKeys, contractLabels, contractLines, scopeWarnings } from './verification.js';
import { contractSection, entries } from './verificationForm.js';
import { linked, requirements, taskChecks, verificationLinks } from './specs.js';
import { consensus } from './reviews.js';
import { criteria, matchesTask, sprintTasks, needsEvidence, checkPlan, emptyPlan, IPlan, IPlanTask, layers, objective, situation } from './plan.js';

interface PlanEdit {
	verification?: VerificationEdit;
	request?: VerifierRequest;
	kind: 'request' | 'verification' | 'task' | 'check' | 'feedback' | 'goal' | 'sprint';
	session: string;
	plan: IPlan;
	task?: IPlanTask;
	goal: string;
}

export class PlanInput extends DraftInput<FormDraft<PlanEdit>> {
	override get typeId(): string { return 'sona.input.plan'; }
	override getName(): string { return 'Plan'; }
	override getIcon(): ThemeIcon { return Codicon.typeHierarchy; }
}

export class PlanAction extends Action2 {
	constructor() {
		super({ id: 'elasticMessage.plan', title: localize2('plan', "Plan"), category: localize2('agents', "Agents"), f1: true });
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(IEditorService).openEditor(new PlanInput(accessor.get(IDialogService)), { pinned: true, revealIfOpened: true });
	}
}

export class PlanEditor extends FormPane<PlanEdit> {
	static readonly ID = 'sona.editor.plan';
	private page!: HTMLElement;
	private notice!: HTMLElement;
	private content!: HTMLElement;
	private readonly controls = this._register(new DisposableStore());
	private view = 'Outline';
	private editing = false;
	private busy = false;
	private ready = false;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetry: ITelemetryService,
		@IThemeService theme: IThemeService,
		@IQuickInputService private readonly quick: IQuickInputService,
		@ICommandService private readonly commands: ICommandService,
		@IStorageService private readonly reviewStorage: IStorageService,
		@IEditorService private readonly editors: IEditorService,
		@IDialogService private readonly dialogs: IDialogService,
		@IAgentSessions private readonly sessions: IAgentSessions,
		@IAgentGoals private readonly goals: IAgentGoals,
		@IElasticMessageService private readonly service: IElasticMessageService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IWorkspaceTrustManagementService private readonly trust: IWorkspaceTrustManagementService,
		@ITerminalService private readonly terminals: ITerminalService,
		@IProjectState private readonly projectState: IProjectState,
		@IGroupChats private readonly groups: GroupChats,
	) {
		super(PlanEditor.ID, group, telemetry, theme, reviewStorage);
		this._register(sessions.onDidChangePlan(() => this.refresh()));
		this._register(projectState.model.onDidChange(() => this.refresh()));
		this._register(goals.onDidChange(() => this.refresh()));
		this._register(sessions.onDidChange(() => {
			if (this.content) { this.showForm(this.editor?.draft); }
		}));
	}

	private pending?: PlanEdit;

	protected showForm(draft?: FormDraft<PlanEdit>): void {
		this.editing = false;
		this.pending = undefined;
		this.notice.textContent = '';
		if (!this.ready || !draft) { this.refresh(); return; }
		const { kind, session, plan, task, goal } = draft.data;
		if (session !== this.sessions.id || plan !== this.plan || goal !== this.goals.goal ||
			((kind === 'check' || kind === 'verification' || kind === 'request') && !this.trust.isWorkspaceTrusted())) {
			this.editing = true;
			this.reset();
			this.unavailable(this.content, draft);
			return;
		}
		switch (kind) {
			case 'task': this.edit(task); break;
			case 'goal': this.editGoal(); break;
			case 'sprint': this.editSprint(); break;
			case 'feedback': this.editFeedback(task!); break;
			case 'request': this.requestForm(task!, draft.data.request!); break;
			case 'verification': this.verifyForm(task!, draft.data.verification!); break;
			case 'check': this.editCheck(task!); break;
		}
	}

	private beginEdit(kind: PlanEdit['kind'], task?: IPlanTask): void {
		this.editing = true;
		this.reset();
		this.pending = { kind, task, session: this.sessions.id, plan: this.plan, goal: this.goals.goal };
	}

	private endEdit(): void {
		this.finishForm();
		this.editing = false;
		this.pending = undefined;
	}

	protected createEditor(parent: HTMLElement): void {
		this._register(sectionBar(parent, this.getId(), this.commands));
		this.page = append(parent, $('.elastic-message-page.sona-plan', { tabindex: -1 }));
		this.notice = append(this.page, $('.notice', { role: 'status' }));
		this.content = append(this.page, $('div'));
		this.sessions.ready.then(() => { this.ready = true; this.showForm(this.editor?.draft); }, error => this.notice.textContent = error.message);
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
			const editor = this.editor!;
			editor.busy = this.busy = true;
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
				editor.busy = this.busy = false;
				this.content.inert = false;
				this.refresh();
				if (this.editing && !this.notice.textContent) {
					this.content.querySelector<HTMLInputElement>('input')?.focus();
				}
			}
		}));
		return button;
	}

	private state(t: IPlanTask) {
		return situation(this.plan, t, this.projectState.snapshot.state, this.goals.workOf(t.owner));
	}

	private reset(): void {
		this.controls.clear();
		clearNode(this.content);
	}

	private refresh(): void {
		if (!this.ready || this.busy || this.editing || this._store.isDisposed) { return; }
		const focus = this.content.ownerDocument.activeElement;
		const focusedTask = focus?.closest('article')?.dataset.task;
		const top = this.page.scrollTop;
		const left = this.content.querySelector('.lanes')?.scrollLeft ?? 0;
		this.reset();
		const { tasks } = this.plan;
		const head = append(this.content, $('.line'));
		append(head, $('h2', undefined, 'Plan'));
		append(head, $('span.detail', undefined, `${tasks.filter(t => t.done).length} of ${tasks.length} verified`));
		this.button(head, 'Plan from goal…', () => this.commands.executeCommand('elasticMessage.goalPlanning'));
		this.button(head, '+ Add task', () => this.edit(), true);
		if (this.sessions.record?.team?.pending.length) {
			const pending = append(this.content, $('.line'));
			append(pending, $('span.detail', undefined, 'Some Team members have not started. Inspect Agents before resuming.'));
			this.button(pending, 'Open Teams', () => this.commands.executeCommand('elasticMessage.teams'));
		}
		const goal = append(this.content, $('.line.goal'));
		append(goal, $('strong', undefined, this.goals.goal || 'No session goal yet'));
		this.button(goal, 'Edit goal', () => this.editGoal());
		this.button(goal, 'Plan sprint', () => this.editSprint());
		if (this.plan.sprintGoal) { append(this.content, $('p', undefined, 'Sprint · ' + this.plan.sprintGoal)); }
		if (this.plan.definition) { append(this.content, $('p', undefined, 'Definition of Done · ' + this.plan.definition)); }
		append(this.content, $('p.detail', undefined, 'You assign each objective and verify the result. Assigning updates the next turn without waking the agent.'));
		if (!tasks.length) {
			append(this.content, $('p.empty', undefined, 'Add the first task. You can choose an owner now or when an agent joins.'));
			return;
		}
		const tabs = append(this.content, $('.line.tabs'));
		for (const name of ['Outline', 'Sprint', 'Dependencies', 'Board', 'Merge Requests']) {
			this.button(tabs, name, () => { this.view = name; }).setAttribute('aria-pressed', String(this.view === name));
		}
		const body = append(this.content, $('div'));
		if (this.view === 'Sprint' || this.view === 'Merge Requests') {
			const sprint = sprintTasks(this.plan);
			const items = tasks.filter(t => this.view === 'Sprint' ? sprint.has(t.id) : !!t.mr);
			append(body, $('p.detail', undefined, this.view === 'Sprint' ? 'Sprint backlog including prerequisites · ' + items.filter(t => t.done).length + ' / ' + items.length + ' complete' : 'Local reviews · all selected reviewers must agree. Git changes stay manual.'));
			items.forEach(t => this.card(body, t));
		} else if (this.view === 'Outline') {
			tasks.forEach(t => this.card(body, t));
		} else {
			body.className = 'lanes';
			const groups = this.view === 'Dependencies'
				? layers(this.plan).map((items, i) => ({ name: i ? '→ Stage ' + (i + 1) : 'Stage 1', items }))
				: ['Ready', 'Assigned', 'Waiting', 'Done'].map(name => ({ name, items: tasks.filter(t => this.state(t).status === name) }));
			for (const { name, items } of groups) {
				const lane = append(body, $('section'));
				append(lane, $('h3', undefined, name + ' · ' + items.length));
				if (this.view === 'Dependencies') {
					for (const warning of scopeWarnings(items)) { append(lane, $('p.detail', undefined, warning)); }
				}
				items.forEach(t => this.card(lane, t));
			}
		}
		this.page.scrollTop = top;
		body.scrollLeft = left;
		if (focusedTask && focus) {
			const card = body.querySelector(`article[data-task="${Number(focusedTask)}"]`);
			Array.from(card?.querySelectorAll('button') ?? []).find(b => b.textContent === focus.textContent)?.focus({ preventScroll: true });
		}
	}

	private card(parent: HTMLElement, t: IPlanTask): void {
		const { status, reason } = this.state(t);
		const card = append(parent, $('article', { 'data-task': t.id, 'data-state': status }));
		const head = append(card, $('.line'));
		append(head, $('span.tag', undefined, 'T' + t.id));
		append(head, $('strong', undefined, t.title));
		append(head, $('span.status', undefined, status));
		if (t.sprint) { append(head, $('span.tag', undefined, 'Sprint')); }
		if (this.view === 'Outline' && this.plan.tasks[0] !== t) {
			this.button(head, 'Move up', async () => {
				const tasks = [...this.plan.tasks];
				const i = tasks.indexOf(t);
				if (i < 1) { return; }
				[tasks[i], tasks[i - 1]] = [tasks[i - 1], tasks[i]];
				await this.sessions.savePlan({ ...this.plan, tasks }, this.plan);
			});
		}
		append(card, $('p', undefined, (t.owner ? displayName(t.owner) : 'Unassigned') + ' · ' + reason));
		append(card, $('.detail', undefined, 'Verify — ' + t.doneWhen));
		for (const detail of contractLines(t)) { append(card, $('.detail', undefined, detail)); }
		if (t.checks?.length) {
			append(card, $('strong', undefined, 'Verification Plan'));
			for (const c of taskChecks(this.plan, t)) { append(card, $('.detail', undefined, checkLine(c.key, c.check))); }
		}
		history(card, t);
		if (!t.done) {
			for (const prior of stalePrerequisites(this.plan, t)) { this.prerequisite(card, t, prior); }
		}
		if (t.evidence) { append(card, $('.detail', undefined, 'Evidence' + (t.checks?.length ? ' for ' + t.checks.join(', ') : '') + ' · ' + t.evidence)); }
		for (const ref of linked(this.plan, t)) {
			append(card, $('.detail', undefined, ref.key + ' · ' + ref.item.rule + (ref.item.test ? ' · Check ' + ref.item.test : '') + (ref.current ? '' : t.done ? ' · Older version, assess follow-up' : ' · Superseded, review and relink')));
		}
		if (t.needs.length) {
			const deps = append(card, $('.line.deps', undefined, 'Requires'));
			for (const id of t.needs) {
				const dep = this.plan.tasks.find(task => task.id === id)!;
				this.button(deps, (dep.done ? '✓ ' : '') + 'T' + id, () => {
					this.content.querySelector<HTMLElement>(`[data-task="${id}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
				}).title = dep.title;
			}
		}
		const actions = append(card, $('.line.actions'));
		if (t.mr) { this.review(card, t, status === 'Assigned'); }
		if (status === 'Assigned') {
			const complete = this.button(actions, 'Verify & complete', async () => {
				if (!this.plan.tasks.includes(t) || this.state(t).status !== 'Assigned') { throw new Error('The objective has changed.'); }
				const plan = this.plan;
				const session = this.sessions.id;
				if (needsEvidence(plan, t) || t.writeScope?.length) { return this.startVerification(t); }
				if (t.mr) {
					const build = await this.checkBuild(t);
					if (!build.merged || !await this.confirmVotes(t, session) || build.candidate !== t.mr.round?.candidate || !this.accepted(t)) {
						throw new Error('Verify unanimous review and fast-forward the target to the exact checked commit first.');
					}
				}
				if (session !== this.sessions.id || this.plan !== plan || !matchesTask(t, this.goals.workOf(t.owner), plan)) {
					throw new Error('The assignment changed. Review it again.');
				}
				await this.goals.setReached(t.owner, true);
				if (session !== this.sessions.id || this.plan !== plan || this.state(t).status !== 'Assigned') { throw new Error('The plan changed. Review it again.'); }
				await this.sessions.savePlan({ ...plan, tasks: plan.tasks.map(item => item === t ? { ...item, done: true } : item) }, plan);
			}, true);
			complete.disabled = !matchesTask(t, this.goals.workOf(t.owner), this.plan) || (!!t.mr && !this.accepted(t));
			if (matchesTask(t, this.goals.workOf(t.owner), this.plan)) {
				if (t.mr && !this.accepted(t) || !needsEvidence(this.plan, t) && !t.writeScope?.length) {
					this.button(actions, 'Review evidence…', () => this.startVerification(t));
				}
				this.button(actions, 'Request verification…', () => this.requestVerification(t));
				this.button(actions, 'Send feedback & resume', () => this.editFeedback(t));
			}
			this.button(actions, 'Refresh brief', async () => {
				const session = this.sessions.id;
				await this.goals.refreshBrief(t.owner);
				if (session === this.sessions.id) { await this.sessions.savePlan(this.plan, this.plan); }
			});
			this.button(actions, 'Withdraw objective', async () => {
				const current = this.goals.workOf(t.owner);
				if (!current || this.state(t).status !== 'Assigned') { return; }
				const session = this.sessions.id;
				await this.goals.set(t.owner, this.goals.goal, { roleId: current.roleId, role: current.role, instructions: current.instructions, objective: '', doneWhen: '', remind: false });
				if (session === this.sessions.id) { await this.sessions.savePlan(this.plan, this.plan); }
			}).title = 'Remove this objective from the next brief. Work already in progress can continue.';

		} else if (!t.done) {
			if (status === 'Ready') {
				this.button(actions, 'Assign to ' + displayName(t.owner), () => this.assign(t), true);
				this.button(actions, 'Assign & start', () => this.assign(t, true));
			}
			this.button(actions, 'Edit', () => this.edit(t));
		}
	}

	private prerequisite(card: HTMLElement, task: IPlanTask, prior: IPlanTask): void {
		const plan = this.plan;
		const { previousRefs, currentRefs } = revisions(plan, prior);
		append(card, $('p.scope-warning', undefined, 'T' + prior.id + ' was verified against an older spec · ' + previousRefs.join(', ') + ' → ' + currentRefs.join(', ')));
		const row = append(card, $('.line'));
		this.button(row, 'Re-verify T' + prior.id, async () => {
			const ids = reopenSet(plan, prior);
			if (plan.tasks.some(t => ids.has(t.id) && (t.verification?.length ?? 0) >= 50)) { throw new Error('Verification history full. Create a follow-up task.'); }
			const answer = await this.dialogs.confirm({
				message: 'Reopen ' + [...ids].map(n => 'T' + n).join(', ') + '?',
				detail: 'Keep all previous evidence. Relink the task to current requirements, then assign and verify it again. Completed dependents also reopen.',
				primaryButton: 'Reopen'
			});
			if (!answer.confirmed) { return; }
			const session = this.sessions.id;
			const released = this.sessions.record?.agents.filter(a => a.work?.planTask && ids.has(a.work.planTask)) ?? [];
			await this.sessions.savePlan(reopen(plan, prior), plan);
			if (session !== this.sessions.id) { return; }
			this.edit(this.plan.tasks.find(t => t.id === prior.id));
			await Promise.all(released.map(a => this.goals.afterObjectiveChange(a.name, false)));
		});
		this.button(row, 'Accept & continue…', async () => {
			const reason = await this.quick.input({
				title: 'Accept the previous verification of T' + prior.id + ' for T' + task.id,
				prompt: 'Why is the previous evidence sufficient? Enter to accept for this revision only.',
				validateInput: async v => singleLine(v, 500) ? undefined : 'Enter one line of up to 500 characters without control characters.'
			});
			if (reason !== undefined) { await this.sessions.savePlan(acceptPrerequisite(plan, task, prior, reason.trim()), plan); }
		});
	}

	private checkout(t: IPlanTask, work: IAgentWork) {
		const mr = t.mr;
		return this.service.getTaskCheckout(this.project(t), this.sessions.id, t.owner, {
			isolated: !!this.sessions.record?.agents.find(a => a.name === t.owner)?.isolated,
			paths: t.writeScope ?? [], base: work.assignmentBase,
			candidate: mr?.round ? { source: mr.source, target: mr.target, sha: mr.round.candidate } : undefined
		});
	}

	private async startVerification(t: IPlanTask): Promise<void> {
		const plan = this.plan;
		const work = this.goals.workOf(t.owner);
		if (!work || !matchesTask(t, work, plan) || !plan.tasks.includes(t)) { throw new Error('Review the current assignment first.'); }
		if ((t.verification?.length ?? 0) >= 50) { throw new Error('Verification history full. Create a follow-up task.'); }
		const checkout = await this.checkout(t, work);
		if (plan !== this.plan || work !== this.goals.workOf(t.owner)) { throw new Error('Review the updated assignment first.'); }
		this.verifyForm(t, { work, checkout, runs: new Map() });
	}

	private async requestVerification(t: IPlanTask): Promise<void> {
		if ((t.verification?.length ?? 0) >= 50) { throw new Error('Verification history full. Create a follow-up task.'); }
		const folder = this.project(t);
		const plan = this.plan;
		const work = this.goals.workOf(t.owner);
		await this.groups.direct.refresh();
		if (!work || plan !== this.plan || work !== this.goals.workOf(t.owner)) { throw new Error('The assignment changed.'); }
		if (!this.groups.direct.projects.some(p => p.folder === folder && p.name === 'sona' && p.access.state === 'open')) {
			throw new Error('Connect as sona in Chat for this folder before requesting verification.');
		}
		const choices = (this.sessions.record?.agents ?? []).flatMap(a => {
			const binding = verifierBinding(this.sessions, this.projectState, this.groups, t, folder, a.name);
			return binding && !unavailable(this.projectState.snapshot, a.name, 'message') ?
				[{ label: '@' + a.name, description: a.work?.role || a.host, binding }] : [];
		});
		if (!choices.length) { throw new Error('Choose another idle worker in this project with no open objective or request. Check worker availability and pairing.'); }
		const choice = await this.quick.pick(choices, { placeHolder: 'Independent verifier for T' + t.id + ' · excludes the task owner' });
		if (!choice) { return; }
		const checkout = await this.checkout(t, work);
		const request = { binding: choice.binding, checkout, batches: verificationBatches(plan, t, checkout) };
		if (!this.liveRequest(t, request)) { throw new Error('Project, verifier or assignment changed.'); }
		this.requestForm(t, request);
	}

	private liveRequest(t: IPlanTask, request: VerifierRequest): boolean {
		const { binding, group } = request;
		return this.trust.isWorkspaceTrusted() && (!group || this.groups.find(group.id) === group) &&
			sameBinding(binding, verifierBinding(this.sessions, this.projectState, this.groups, t, binding.folder, binding.verifier));
	}

	private async recheckRequest(t: IPlanTask, request: VerifierRequest): Promise<void> {
		await this.groups.direct.refresh();
		if (!this.liveRequest(t, request)) { throw new Error('Stale verification. Check the pairing, verifier, assignment and revision again.'); }
		const checkout = await this.checkout(t, request.binding.work);
		if (!this.liveRequest(t, request) || !equals(checkout, request.checkout)) {
			throw new Error('Stale verification. The assignment or checkout changed. Start a fresh verification.');
		}
	}

	private requestForm(t: IPlanTask, request: VerifierRequest): void {
		this.beginEdit('request', t);
		this.page.scrollTop = 0;
		this.pending!.request = request;
		this.editor?.update({ data: this.pending!, values: [] });
		requestView(this.content, this.controls, t, request, this.groups, this.projectState, this.dialogs, this.button.bind(this),
			() => this.liveRequest(t, request), () => this.recheckRequest(t, request), proposal => {
				this.endEdit();
				this.verifyForm(t, { work: request.binding.work, checkout: request.checkout, runs: new Map(), proposal });
			}, () => this.endEdit());
	}

	private verifyForm(t: IPlanTask, edit: VerificationEdit): void {
		this.beginEdit('verification', t);
		this.page.scrollTop = 0;
		this.pending!.verification = edit;
		const plan = this.plan;
		const session = this.sessions.id;
		const current = () => session === this.sessions.id && plan === this.plan && this.trust.isWorkspaceTrusted() &&
			edit.work === this.goals.workOf(t.owner) && matchesTask(t, edit.work, plan) && (!edit.proposal || this.liveRequest(t, edit.proposal.request));
		const recheck = async () => {
			if (edit.proposal) { return this.recheckRequest(t, edit.proposal.request); }
			if (!current()) { throw new Error('Assignment changed. Reopen verification.'); }
			const checkout = await this.checkout(t, edit.work);
			if (!equals(checkout, edit.checkout)) {
				if (checkout.cwd !== edit.checkout.cwd || checkout.head !== edit.checkout.head) { throw new Error('Checkout changed. Reopen verification.'); }
				edit.checkout = checkout;
				view.renderAudit();
				throw new Error('Changed paths updated. Review the scope audit and evidence again.');
			}
		};
		const view = verificationView(this.content, plan, t, edit, this.button.bind(this), async command => {
			await recheck();
			return runVisibleCheck(this.terminals, this.trust, edit.checkout.cwd, command, current);
		});
		const row = append(this.content, $('.line'));
		this.button(row, 'Record results…', async () => {
			const results = view.read();
			await recheck();
			const { audit, head, baseline } = edit.checkout;
			const verifier = edit.proposal && sameFindings(edit.proposal, results) ? '@' + edit.proposal.source.agent : 'You';
			const attempt: IVerificationAttempt = { ...results, id: generateUuid(), at: Date.now(), verifier, confirmedBy: 'You',
				...edit.proposal ? { proposal: edit.proposal.source } : {},
				links: t.links ?? [], scope: audit, ...head ? { commit: head } : {}, ...baseline ? { baseline } : {} };
			const next = recordAttempt(plan, t, attempt);
			checkPlan(next);
			const stage = attempt.failureStage;
			const passed = attempt.checks.every(c => c.status === 'pass');
			const action = passed ? 'Complete task' : stage === 'implementation' ? 'Reopen task' : stage === 'specification' ? 'Revise spec' :
				stage === 'planning' ? 'Review plan' : 'Record attempt';
			const answer = await this.dialogs.confirm({
				message: action + ' for T' + t.id + '?',
				detail: [...edit.proposal ? ['Proposal from @' + edit.proposal.source.agent + (verifier === 'You' ? ' · edited by you' : '')] : [],
					scopeSummary(audit), ...attempt.checks.map(c => c.check + ' · ' + c.status + ' · ' + c.summary),
					stage ? 'Withdraw the objective and keep this attempt for review.' : passed ? 'Mark verified and release eligible dependents.' : 'Keep the assignment open.'].join('\n'),
				primaryButton: action
			});
			if (!answer.confirmed) { return; }
			if (passed && t.mr) {
				const build = await this.checkBuild(t);
				if (!build.merged || !await this.confirmVotes(t, session) || build.candidate !== t.mr.round?.candidate || !this.accepted(t)) {
					throw new Error('Verify unanimous review and fast-forward the target to the exact checked commit first.');
				}
			}
			await recheck();
			await this.sessions.savePlan(next, plan, current, undefined, passed || stage ? { owner: t.owner, work: edit.work, passed } : undefined);
			this.endEdit();
			if (session !== this.sessions.id) { return; }
			if (stage || passed) { await this.goals.afterObjectiveChange(t.owner, passed); }
			if (session !== this.sessions.id) { return; }
			if (stage === 'planning') { this.edit(this.plan.tasks.find(item => item.id === t.id)); }
			if (stage === 'specification') {
				const index = next.specs!.findIndex((_, i) => specFailures(next, i).some(f => f.task === t.id));
				await this.commands.executeCommand('elasticMessage.specs', index);
			}
		}, true);
		this.button(row, 'Cancel', () => this.endEdit());
		this.track(this.content, this.pending!, this.editor?.draft);
		if (edit.proposal) { this.content.dispatchEvent(new Event('input')); }
	}

	private async assign(t: IPlanTask, start = false): Promise<void> {
		if (!this.plan.tasks.includes(t) || this.state(t).status !== 'Ready' || !this.sessions.record?.agents.some(a => a.name === t.owner)) {
			throw new Error('Review the owner and prerequisites before assigning.');
		}
		const current = this.goals.workOf(t.owner);
		const work = { planTask: t.id, roleId: current?.roleId, role: current?.role ?? '', instructions: current?.instructions, objective: objective(t), doneWhen: criteria(this.plan, t), remind: !!this.sessions.record?.team?.template.members.find(m => m.slot === t.owner)?.remind };
		if (briefOf(this.goals.goal, work).length > LONGEST_BRIEF) {
			throw new Error('Shorten the objective or criterion to fit the agent brief.');
		}
		const session = this.sessions.id;
		try {
			await this.goals.set(t.owner, this.goals.goal, work);
			if (start && session === this.sessions.id && this.plan.tasks.includes(t)) { await this.wake(t.owner); }
			if (session === this.sessions.id) { await this.sessions.savePlan(this.plan, this.plan); }
		} catch (error) {
			throw new Error('Could not confirm the assignment. Use Refresh brief to retry. ' + error.message);
		}
	}

	private field(name: string, value: string): HTMLInputElement {
		const label = append(this.content, $('label.field', undefined, name));
		const input = append(label, $<HTMLInputElement>('input', { type: 'text', 'aria-label': name }));
		input.value = value;
		return input;
	}

	private editSprint(): void {
		this.beginEdit('sprint');
		const plan = this.plan;
		const goal = this.field('Sprint goal', plan.sprintGoal ?? '');
		const definition = this.field('Definition of Done', plan.definition ?? '');
		append(this.content, $('p.detail', undefined, 'Select sprint tasks in the backlog. Changes reset open reviews. Withdraw and reassign affected objectives to update their briefs.'));
		const row = append(this.content, $('.line'));
		this.button(row, 'Save sprint', async () => {
			await this.sessions.savePlan({ ...plan, sprintGoal: goal.value.trim(), definition: definition.value.trim() }, plan);
			this.endEdit();
		}, true);
		this.button(row, 'Cancel', () => { this.endEdit(); });
		this.track(this.content, this.pending!, this.editor?.draft);
	}

	private reviewers(owner: string): string[] {
		const agents = this.sessions.record?.agents ?? [];
		const folder = agents.find(a => a.name === owner)?.folder;
		return agents.filter(a => a.name !== owner && (!folder || a.folder === folder) && this.goals.workOf(a.name)?.roleId === 'mergeReviewer' && !this.sessions.record?.removed.includes(a.name)).map(a => a.name);
	}

	private project(t: IPlanTask) {
		const folder = this.workspace.getWorkspace().folders.find(f => f.uri.scheme === 'file' && f.uri.toString() === this.sessions.record?.agents.find(a => a.name === t.owner)?.folder);
		if (!folder || !this.trust.isWorkspaceTrusted()) { throw new Error('A trusted local workspace with the owner’s folder is required.'); }
		return folder.uri.fsPath;
	}

	private async checkBuild(t: IPlanTask) {
		const mr = t.mr!;
		const folder = this.project(t);
		if (!mr.reviewers.every(name => this.reviewers(t.owner).includes(name))) {
			throw new Error('Restore the selected reviewers in the owner’s folder or withdraw and edit the task.');
		}
		return this.service.getMergeBuild(folder, mr.source, mr.target);
	}

	// A later dissent may have arrived since the last poll. Read newest first until every voter is accounted for.
	private async confirmVotes(t: IPlanTask, session: string): Promise<boolean> {
		const messages: IEmMessage[] = [];
		let before: number | undefined;
		while (session === this.sessions.id && this.plan.tasks.includes(t)) {
			const page = await this.service.getMessages(session, before);
			messages.push(...page.messages);
			const result = consensus(t, messages);
			if (result.votes.size === t.mr!.reviewers.length || !page.more) { return result.approved; }
			const next = page.messages[0]?.seq;
			if (!next || (before !== undefined && next >= before)) { return false; }
			before = next;
		}
		return false;
	}

	private async wake(name: string, feedback?: string): Promise<void> {
		const state = this.projectState.snapshot.state;
		if (!state.connected || !state.agents.some(a => a.name === name && a.state === 'idle') || state.requests.some(r => r.to === name || r.from === name)) {
			throw new Error('Agent unavailable or handling another request. Check Monitor.');
		}
		await this.goals.remind(name, feedback);
	}

	private async briefReviewer(t: IPlanTask, name: string, start = false): Promise<void> {
		const round = t.mr!.round!;
		const build = await this.checkBuild(t);
		const work = this.goals.workOf(name);
		const state = this.projectState.snapshot.state;
		if (!this.plan.tasks.includes(t) || build.candidate !== round.candidate || build.merged || !matchesTask(t, this.goals.workOf(t.owner), this.plan)) {
			throw new Error('Check the current assignment and build before sending a review.');
		}
		const previous = work?.reviewRound;
		const reusable = previous && (previous === round.id || !this.plan.tasks.some(item => !item.done && item.mr?.round?.id === previous));
		if (!work || work.roleId !== 'mergeReviewer' || work.objective && !work.reached && !reusable || work.planTask && this.plan.tasks.some(item => item.id === work.planTask && !item.done) ||
			!state.connected || !state.agents.some(a => a.name === name && a.state === 'idle') || state.requests.some(r => r.from === name || r.to === name)) {
			throw new Error('The reviewer needs to be idle with no open objective or request.');
		}
		const objective = `Review T${t.id} independently: ${t.title}. Compare ${round.candidate} to its first parent. ${criteria(this.plan, t, false)}`;
		const doneWhen = `Use EM tell only to ${t.owner}. Choose one verdict and replace the reason: SONA-MR ${round.id} ${round.candidate} APPROVE|CHANGES reason`;
		const assignment = { reviewRound: round.id, role: work.role, roleId: work.roleId, instructions: work.instructions, objective, doneWhen, remind: false };
		if (briefOf(this.goals.goal, assignment).length > LONGEST_BRIEF) { throw new Error('Shorten the criteria to fit the reviewer brief.'); }
		await this.goals.set(name, this.goals.goal, assignment);
		if (start && this.plan.tasks.includes(t)) { await this.wake(name); }
	}

	private ballots(t: IPlanTask) {
		return consensus(t, this.projectState.model.threads.flatMap(thread => thread.messages));
	}

	private accepted(t: IPlanTask): boolean {
		return this.projectState.snapshot.state.connected && t.mr?.round?.goal === this.goals.goal &&
			!!t.mr?.reviewers.every(name => this.reviewers(t.owner).includes(name)) && this.ballots(t).approved;
	}

	private readonly checks = new Map<string, CancellationTokenSource>();

	private mergeCheck(card: HTMLElement, t: IPlanTask): void {
		const { source, target } = t.mr!;
		const session = this.sessions.id;
		const id = JSON.stringify([session, t.id, source, target]);
		const active = this.checks.get(id);
		if (active) {
			this.button(card, active.token.isCancellationRequested ? 'Cancelling check…' : 'Cancel merge check', () => active.cancel()).disabled = active.token.isCancellationRequested;
			return;
		}
		this.button(card, 'Run merge check', () => this.editCheck(t));
	}

	private editFeedback(t: IPlanTask): void {
		this.beginEdit('feedback', t);
		const input = this.field('Failure or new evidence for ' + displayName(t.owner), '');
		input.maxLength = 1500;
		this.button(this.content, 'Send & resume', async () => {
			if (!input.value.trim() || !this.plan.tasks.includes(t) || !matchesTask(t, this.goals.workOf(t.owner), this.plan)) {
				throw new Error('Enter feedback for the current assignment.');
			}
			await this.wake(t.owner, input.value.trim());
			this.endEdit();
		}, true);
		this.button(this.content, 'Cancel', () => { this.endEdit(); });
		this.track(this.content, this.pending!, this.editor?.draft);
	}

	private editCheck(t: IPlanTask): void {
		const { source, target } = t.mr!;
		const session = this.sessions.id;
		const id = JSON.stringify([session, t.id, source, target]);
		const folder = this.project(t);
		const current = () => {
			if (!this.trust.isWorkspaceTrusted() || session !== this.sessions.id || !this.plan.tasks.includes(t) || this.project(t) !== folder ||
				!this.workspace.getWorkspace().folders.some(f => f.uri.scheme === 'file' && f.uri.fsPath === folder)) {
				throw new Error('Reopen the current merge request in a trusted project.');
			}
		};
		current();
		this.beginEdit('check', t);
		append(this.content, $('h3', undefined, 'Check ' + source + ' → ' + target));
		append(this.content, $('p', undefined, 'Runs your command in a temporary checkout with your permissions. Starting retires the previous build. Logs open in a terminal. Use Ctrl+C there or cancel from Plan.'));
		const command = append(this.content, $<HTMLInputElement>('input', { 'aria-label': 'Test command', placeholder: 'Test command, e.g. npm test' }));
		const protectedPaths = append(this.content, $<HTMLTextAreaElement>('textarea', { rows: 3, 'aria-label': 'Protected paths', placeholder: 'Optional protected paths, one per line' }));
		this.button(this.content, 'Start check', async () => {
			const test = command.value.trim();
			const paths = protectedPaths.value.split('\n').map(s => s.trim()).filter(Boolean);
			if (!test || paths.some(s => s.startsWith('/') || s.startsWith('--') || s.split('/').includes('..'))) { throw new Error('Enter a test command and use project-relative protected paths.'); }
			const args = [source, target, ...paths.flatMap(path => ['--protect', path]), '/bin/sh', '-c', test];
			if ([folder, ...args].some(value => value.includes('$' + '{') || /[\x00-\x1f\x7f]/.test(value))) { throw new Error('Control characters and terminal variable substitutions are unsupported.'); }
			current();
			const answer = await this.dialogs.confirm({ type: 'warning', message: 'Run code from this candidate?', detail: [folder, source + ' → ' + target, test, ...paths.map(s => 'Protect ' + s)].join('\n'), primaryButton: 'Run check' });
			if (!answer.confirmed) { return; }
			current();
			const terminal = await this.terminals.createTerminal({ config: {
				name: 'Merge check T' + t.id, executable: join(dirname(engineProgram()), 'merge-check'), args,
				cwd: URI.file(folder), isTransient: true, waitOnExit: true,
			} });
			const cancel = new CancellationTokenSource();
			this.checks.set(id, cancel);
			cancel.token.onCancellationRequested(() => { void terminal.sendText('\x03', false); });
			let done = false;
			const finish = (success: boolean) => {
				if (done) { return; }
				done = true;
				this.checks.delete(id);
				const cancelled = cancel.token.isCancellationRequested;
				cancel.dispose();
				if (session !== this.sessions.id || this._store.isDisposed) { return; }
				this.notice.textContent = cancelled ? 'Check cancelled. Inspect the terminal for cleanup.' : success ? 'Check passed. Open the review or check the new build.' : 'Check failed. See the terminal for details.';
				this.refresh();
			};
			terminal.store.add(terminal.onExit(code => finish(code === 0)));
			terminal.store.add(terminal.onDisposed(() => finish(false)));
			if (terminal.exitCode !== undefined) { finish(terminal.exitCode === 0); }
			this.endEdit();
			await this.terminals.focusInstance(terminal);
		}, true);
		this.button(this.content, 'Cancel', () => { this.endEdit(); });
		this.track(this.content, this.pending!, this.editor?.draft);
	}

	private review(card: HTMLElement, t: IPlanTask, assigned: boolean): void {
		const mr = t.mr!;
		append(card, $('p', undefined, mr.source + ' → ' + mr.target + ' · ' + mr.reviewers.join(', ')));
		const snapshot = mr.round;
		if (snapshot) {
			this.button(card, 'Review changes', async () => {
				const session = this.sessions.id;
				const folder = this.project(t);
				const files = await this.service.getCandidateDiff(folder, mr.source, mr.target, snapshot.candidate);
				if (session !== this.sessions.id || !this.plan.tasks.includes(t) || this.project(t) !== folder) { throw new Error('Review changed. Reopen the current round.'); }
				const review = { session, folder, task: t.id, owner: t.owner, source: mr.source, target: mr.target, round: snapshot.id, commit: snapshot.candidate };
				const confirmDiscard = async () => (await this.dialogs.confirm({
					type: 'warning',
					message: localize('discardReview', "Discard unsent review comments?"),
					detail: localize('discardReviewDetail', "Closing the selected reviews will discard unsent comments and unfinished text."),
					primaryButton: localize('discardReviewButton', "Discard comments")
				})).confirmed;
				await this.editors.openEditor(new ReviewInput(review, files, confirmDiscard, this.reviewStorage), { pinned: true, revealIfOpened: true });
			});
			this.button(card, 'Preview candidate', async () => {
				const session = this.sessions.id;
				const blobs = await this.service.getCandidateDesign(this.project(t), snapshot.candidate);
				if (session !== this.sessions.id || !this.plan.tasks.includes(t)) { throw new Error('Review changed. Reopen the current round.'); }
				const brief = [snapshot.goal, snapshot.brief ?? 'Older review · no saved criteria'].filter(Boolean).join(' · ');
				await this.editors.openEditor(new CandidateInput(snapshot.id, snapshot.candidate, brief, blobs), { pinned: true, revealIfOpened: true });
			});
		}
		if (t.done) {
			append(card, $('code', undefined, mr.round?.candidate ?? ''));
			return;
		}
		if (!assigned || !matchesTask(t, this.goals.workOf(t.owner), this.plan)) { return; }
		this.mergeCheck(card, t);
		this.button(card, mr.round ? 'Check build' : 'Open review', async () => {
			const plan = this.plan;
			const session = this.sessions.id;
			const build = await this.checkBuild(t);
			if (plan !== this.plan || session !== this.sessions.id) { throw new Error('Plan changed. Check again.'); }
			if (mr.round?.candidate === build.candidate && mr.round.goal === this.goals.goal) {
				this.notice.textContent = build.merged ? 'Target is at the reviewed commit.' : 'Build matches both current branches.';
				return;
			}
			if (build.merged) { throw new Error('Review the candidate before merging.'); }
			const round = { id: generateUuid(), candidate: build.candidate, brief: objective(t) + ' · ' + criteria(plan, t, false), goal: this.goals.goal };
			await this.sessions.savePlan({ ...plan, tasks: plan.tasks.map(item => item === t ? { ...item, mr: { ...mr, round } } : item) }, plan);
		});
		if (!mr.round) { return; }
		const { votes } = this.ballots(t);
		append(card, $('p', undefined, this.accepted(t) ? 'Unanimous approval for this commit · check branches before a manual merge' : 'Awaiting consensus'));
		for (const name of mr.reviewers) {
			const vote = votes.get(name);
			if (!vote) { this.button(card, 'Brief ' + displayName(name), () => this.briefReviewer(t, name)); }
			if (!vote?.approve) {
				this.button(card, (vote ? 'Recheck with ' : 'Start review by ') + displayName(name), () => this.briefReviewer(t, name, true));
			}
			append(card, $('.detail', undefined, name + ' · ' + (vote ? (vote.approve ? 'Approved · ' : 'Changes requested · ') + vote.reason : 'Pending')));
		}
		if (this.projectState.model.hasOlder) { this.button(card, 'Load older votes', () => this.projectState.model.loadOlder()); }
		append(card, $('p', undefined, 'Brief updates the next turn. Start review wakes the reviewer once. Include build evidence in the criteria. The review instruction is also available here.'));
		append(card, $('code', undefined, `Review T${t.id} independently. Use EM tell only to ${t.owner}. Choose one verdict and replace the reason: SONA-MR ${mr.round.id} ${mr.round.candidate} APPROVE|CHANGES reason`));
	}

	private editGoal(): void {
		this.beginEdit('goal');
		const goal = this.field('Session goal', this.goals.goal);

		append(this.content, $('p.detail', undefined, 'This updates the brief of every agent in the session.'));
		const row = append(this.content, $('.line'));
		this.button(row, 'Save session goal', async () => {
			const value = goal.value.trim();
			const session = this.sessions.id;
			if (!this.sessions.record) { await this.sessions.savePlan(this.plan, this.plan); }
			if (session !== this.sessions.id) { return; }
			await this.goals.setSessionGoal(value);
			if (session !== this.sessions.id) { return; }
			await this.sessions.savePlan(this.plan, this.plan);
			this.endEdit();
		}, true);
		this.button(row, 'Cancel', () => { this.endEdit(); });
		this.track(this.content, this.pending!, this.editor?.draft);
	}

	private edit(task?: IPlanTask): void {
		this.beginEdit('task', task);
		const plan = this.plan;
		append(this.content, $('h2', undefined, task ? 'Edit T' + task.id : 'Add task'));
		if (task?.planningHold) {
			append(this.content, $('p.scope-warning', undefined, 'Review dependencies and write scope. Save this task to release the planning hold.'));
			for (const c of task.verification!.at(-1)!.checks.filter(c => c.status === 'fail')) {
				append(this.content, $('p', undefined, c.check + ' · ' + c.summary));
			}
		}
		const title = this.field('Objective', task?.title ?? '');

		const done = this.field('Reached when', task?.doneWhen ?? '');
		const owner = append(append(this.content, $('label.field', undefined, 'Owner')), $<HTMLSelectElement>('select', { 'aria-label': 'Owner' }));
		append(owner, $('option', { value: '' }, 'Unassigned'));
		for (const { name } of this.sessions.record?.agents ?? []) {
			append(owner, $('option', { value: name }, displayName(name)));
		}
		owner.value = task?.owner ?? '';
		const sprint = append(append(this.content, $('label', undefined, 'Include in sprint ')), $<HTMLInputElement>('input', { type: 'checkbox' }));
		sprint.checked = !!task?.sprint;
		append(this.content, $('p.detail', undefined, 'Optional Git review · fill both branches and select one or more Merge Request Reviewers from the owner’s folder. All must agree.'));
		const source = this.field('Source branch', task?.mr?.source ?? '');
		const useCheckout = this.button(this.content, 'Use owner branch', () => { source.value = 'sona/' + this.sessions.id + '/' + owner.value; source.dispatchEvent(new Event('input', { bubbles: true })); });
		const showCheckout = () => {
			useCheckout.hidden = !this.sessions.record?.agents.some(agent => agent.name === owner.value && agent.isolated);
			useCheckout.value = 'sona/' + this.sessions.id + '/' + owner.value;
			useCheckout.textContent = 'Use ' + useCheckout.value;
		};
		this.controls.add(addDisposableListener(owner, 'change', showCheckout));
		showCheckout();
		const target = this.field('Target branch', task?.mr?.target ?? '');
		const reviewers = new Set(task?.mr?.reviewers);
		for (const name of new Set([...this.reviewers(''), ...reviewers])) {
			const label = append(this.content, $('label', undefined, 'Reviewer · ' + name));
			const check = append(label, $<HTMLInputElement>('input', { type: 'checkbox' }));
			check.checked = reviewers.has(name);
			this.controls.add(addDisposableListener(check, 'change', () => check.checked ? reviewers.add(name) : reviewers.delete(name)));
		}
		const refs = append(this.content, $('fieldset', undefined, $('legend', undefined, 'Approved requirements')));
		const links = new Set<string>();
		const previous = task ? linked(plan, task) : [];
		const current = requirements(plan).filter(r => r.current);
		for (const ref of current) {
			const label = append(refs, $('label'));
			const check = append(label, $<HTMLInputElement>('input', { type: 'checkbox' }));
			check.checked = previous.some(r => r.index === ref.index && r.number === ref.number);
			if (check.checked) { links.add(ref.key); }
			this.controls.add(addDisposableListener(check, 'change', () => {
				if (check.checked) { links.add(ref.key); } else { links.delete(ref.key); }
				refreshChecks();
			}));
			append(label, $('span', undefined, ref.key + ' · ' + ref.item.rule));
		}
		refs.hidden = !current.length;
		const verification = append(this.content, $('fieldset', undefined, $('legend', undefined, 'Verification Plan')));
		const keys = new Set(current.map(r => r.key));
		const options = verificationLinks(plan).filter(c => c.requirements.some(k => keys.has(k))).map(c => {
			const label = append(verification, $('label'));
			const box = append(label, $<HTMLInputElement>('input', { type: 'checkbox' }));
			append(label, $('span', undefined, checkLine(c.key, c.check)));
			box.checked = task?.checks?.includes(c.key) ?? false;
			box.disabled = !c.requirements.some(k => task?.links?.includes(k));
			return { ...c, box };
		});
		verification.hidden = !options.length;
		const refreshChecks = () => {
			for (const { requirements, box } of options) {
				const enabled = requirements.some(k => links.has(k));
				if (!enabled || box.disabled) { box.checked = enabled; }
				box.disabled = !enabled;
			}
		};
		refreshChecks();
		const section = contractSection(this.content, task ?? {});
		const details = contractKeys.map(key => {
			const label = append(section, $('label.field', undefined, contractLabels[key]));
			const field = append(label, $<HTMLTextAreaElement>('textarea', { rows: 2, 'aria-label': contractLabels[key] }));
			field.value = task?.[key]?.join('\n') ?? '';
			return { key, field };
		});
		const deps = append(this.content, $('fieldset', undefined, $('legend', undefined, 'Depends on')));
		const selected = new Set(task?.needs);
		for (const other of plan.tasks.filter(t => t !== task)) {
			const label = append(deps, $('label'));
			const check = append(label, $<HTMLInputElement>('input', { type: 'checkbox' }));
			check.checked = selected.has(other.id);
			this.controls.add(addDisposableListener(check, 'change', () => check.checked ? selected.add(other.id) : selected.delete(other.id)));
			append(label, $('span', undefined, 'T' + other.id + ' · ' + other.title));
		}
		deps.hidden = !deps.querySelector('input');
		const row = append(this.content, $('.line'));
		this.button(row, 'Save task', async () => {
			if (plan !== this.plan) { throw new Error('Plan changed. Cancel and reopen to review the latest requirements.'); }
			const mr = source.value || target.value || reviewers.size ? { source: source.value.trim(), target: target.value.trim(), reviewers: [...reviewers] } : undefined;
			if (mr && !mr.reviewers.every(name => this.reviewers(owner.value).includes(name))) {
				throw new Error('Select reviewers other than the owner in the same folder.');
			}
			const checks = options.filter(c => c.box.checked && c.requirements.some(k => links.has(k))).map(c => c.key);
			if (task?.checks?.length && !checks.length) { throw new Error('Choose a current requirement and verification check for this task.'); }
			const contract = Object.fromEntries(details.filter(d => d.field.value.trim()).map(d => [d.key, entries(d.field.value)]));
			const item = { verification: task?.verification, prerequisiteDecisions: task?.prerequisiteDecisions, legacyCompletion: task?.legacyCompletion,
				...contract, ...checks.length ? { checks } : {}, links: [...links], sprint: sprint.checked, mr, id: task?.id ?? plan.next, title: title.value.trim(), doneWhen: done.value.trim(), owner: owner.value, needs: [...selected], done: false };
			await this.sessions.savePlan(task ? { ...plan, tasks: plan.tasks.map(t => t === task ? item : t) } : { ...plan, next: plan.next + 1, tasks: [...plan.tasks, item] }, plan);
			this.endEdit();
		}, true);
		this.button(row, 'Cancel', () => { this.endEdit(); });
		if (task && !task.verification && !task.legacyCompletion && !task.prerequisiteDecisions) {
			this.button(row, 'Remove task', async () => {
				if (plan !== this.plan) { throw new Error('Plan changed. Cancel and reopen.'); }
				await this.sessions.savePlan({ ...plan, tasks: plan.tasks.filter(t => t !== task) }, plan);
				this.endEdit();
			});
		}
		this.track(this.content, this.pending!, this.editor?.draft);
	}
}
