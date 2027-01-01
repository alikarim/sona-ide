// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import './media/teams.css';
import { $, append, clearNode, Dimension } from '../../../../base/browser/dom.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { MutableDisposable } from '../../../../base/common/lifecycle.js';
import { joinPath } from '../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IElasticMessageService } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext } from '../../../common/editor.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IAgentRoles } from './agentRoles.js';
import { canFormTeam, IAgentSessions, isPlainFolder, ISessionRecord } from './agentSessions.js';
import { DraftInput } from './formDraft.js';
import { pageHeight, sectionBar } from './pages.js';
import { TeamForm } from './teamForm.js';
import { teamLauncher } from './teamLaunch.js';
import { launchSheet } from './teamSheet.js';
import { IAgentGoals } from './agentGoals.js';
import { approvedPlan, blankDraft, blankRule, checkBriefs, checkDraft, GoalDraft, isDraft, proposalPrompt, proposeTeam, readProposal, readReview, reviewPrompt, WorkReview } from './goalPlanning.js';
import { objectives, scenarios, workSummary } from './goalPlanningForm.js';
import { emptyPlan, IPlan, layers } from './plan.js';
import { scopeWarnings, contractLines } from './verification.js';
import { renameBinding, slotName, Team, TeamEnvironment, validateTemplate } from './teams.js';

const steps = ['Goal', 'Specs', 'Tasks', 'Review', 'Team', 'Plan'] as const;
type Step = typeof steps[number];

interface Planning {
	session: string;
	folder: string;
	base?: ISessionRecord;
	draft: GoalDraft;
	step: Step;
	model: string;
	markers?: string[];
	review?: WorkReview;
	team?: Team;
	owners: string[];
}

export class GoalPlanningInput extends DraftInput<GoalDraft> {
	override get typeId(): string { return 'sona.input.goalPlanning'; }
	override getName(): string { return localize('goalPlanning', "Goal Planning"); }
	override getIcon(): ThemeIcon { return Codicon.target; }
	state?: Planning;
}

export class GoalPlanningAction extends Action2 {
	constructor() {
		super({ id: 'elasticMessage.goalPlanning', title: localize2('planFromGoal', "Plan from Goal"), category: localize2('agents', "Agents"), f1: true });
	}
	async run(accessor: ServicesAccessor) {
		await accessor.get(IEditorService).openEditor(new GoalPlanningInput(accessor.get(IDialogService)), { pinned: true, revealIfOpened: true });
	}
}

function message(error: unknown): string { return error instanceof Error ? error.message : String(error); }

export class GoalPlanningEditor extends EditorPane {
	static readonly ID = 'sona.editor.goalPlanning';
	private page!: HTMLElement;
	private readonly form = this._register(new MutableDisposable<TeamForm>());
	private readonly discard = this._register(new MutableDisposable());
	private version = 0;
	private get folders() { return this.workspace.getWorkspace().folders.filter(f => isPlainFolder(f.uri)); }

	constructor(group: IEditorGroup,
		@ITelemetryService telemetry: ITelemetryService,
		@IThemeService theme: IThemeService,
		@IStorageService private readonly storage: IStorageService,
		@IAgentRoles private readonly roles: IAgentRoles,
		@IInstantiationService private readonly instantiation: IInstantiationService,
		@IAgentSessions private readonly sessions: IAgentSessions,
		@IAgentGoals private readonly goals: IAgentGoals,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@ICommandService private readonly commands: ICommandService,
		@IElasticMessageService private readonly engine: IElasticMessageService,
		@IFileService private readonly files: IFileService,
		@IQuickInputService private readonly quick: IQuickInputService,
		@IDialogService private readonly dialogs: IDialogService,
		@IWorkspaceTrustManagementService private readonly trust: IWorkspaceTrustManagementService
	) {
		super(GoalPlanningEditor.ID, group, telemetry, theme, storage);
		const reload = () => { if (this.input instanceof GoalPlanningInput && !this.input.busy) { void this.load(this.input); } };
		this._register(sessions.onDidChange(reload));
		this._register(workspace.onDidChangeWorkspaceFolders(reload));
		this._register(roles.onDidChange(reload));
	}

	protected createEditor(parent: HTMLElement): void {
		this._register(sectionBar(parent, this.getId(), this.commands));
		this.page = append(parent, $('.elastic-message-page.sona-teams.sona-goal-planning', { tabindex: -1 }));
	}
	layout(size: Dimension): void { this.page.style.height = pageHeight(this.page, size); }
	override focus(): void { this.page.focus(); }

	override async setInput(tab: GoalPlanningInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(tab, options, context, token);
		if (token.isCancellationRequested || this.input !== tab) { return; }
		this.discard.value = tab.onDidDiscard(() => { tab.state = undefined; void this.load(tab); });
		await this.load(tab);
	}

	override clearInput(): void {
		this.version++;
		this.form.clear();
		this.discard.clear();
		clearNode(this.page);
		super.clearInput();
	}

	private async environment(folder: string): Promise<TeamEnvironment> {
		const project = this.folders.find(f => f.uri.toString() === folder);
		if (!project) { throw new Error('Open the project folder to plan work.'); }
		const [roles, context, gitRoot, models] = await Promise.all([
			this.roles.all(), this.roles.context(folder), this.files.exists(joinPath(project.uri, '.git')),
			this.engine.getInferenceCatalog().then(c => c.models, () => [])
		]);
		return { roles, context, gitRoot, models };
	}

	private key(s: Planning) { return 'sona.goalDraft.v1.' + s.session + '.' + s.folder; }

	private current(s: Planning): boolean {
		const record = this.sessions.record;
		return this.sessions.id === s.session && s.base?.plan === record?.plan && s.base?.goal === record?.goal &&
			s.base?.agents === record?.agents && s.base?.removed === record?.removed && s.base?.team === record?.team &&
			this.trust.isWorkspaceTrusted() && this.folders.some(f => f.uri.toString() === s.folder);
	}

	private async load(tab: GoalPlanningInput): Promise<void> {
		const version = ++this.version;
		this.form.clear();
		this.page.textContent = 'Reading project…';
		this.page.inert = tab.busy;
		try {
			await this.sessions.ready;
			if (version !== this.version) { return; }
			const base = this.sessions.record;
			if (tab.state && !tab.draft && !tab.state.review && !this.current(tab.state)) { tab.state = undefined; }
			const s = tab.state ??= {
				session: this.sessions.id, base, folder: this.folders[0]?.uri.toString() ?? '',
				draft: blankDraft(base?.goal ?? ''), step: 'Goal', model: '', owners: []
			};
			const env = await this.environment(s.folder);
			if (version !== this.version) { return; }
			this.draw(tab, s, env);
		} catch (error) {
			if (version !== this.version) { return; }
			this.page.textContent = message(error);
			const form = this.form.value = new TeamForm(() => {});
			form.button(this.page, 'Reload', () => { if (!tab.draft) { tab.state = undefined; } void this.load(tab); });
		}
	}

	private draw(tab: GoalPlanningInput, s: Planning, env: TeamEnvironment, notice = '') {
		const { draft, base, step } = s;
		const fresh = canFormTeam(base);
		const agents = base?.agents.filter(a => !base.removed.includes(a.name) && a.folder === s.folder) ?? [];
		const redraw = (note = '') => this.draw(tab, s, env, note);
		const gated: HTMLButtonElement[] = [];
		const edit = (draw: boolean) => {
			if (step === 'Goal' || step === 'Specs' || step === 'Tasks') {
				s.review = s.team = undefined;
				s.owners = [];
				for (const button of gated) { button.disabled = true; }
			}
			tab.update(draft);
			if (draw) { redraw(); }
		};
		const form = this.form.value = new TeamForm(edit);
		const active = () => this.input === tab && this.form.value === form;
		clearNode(this.page);
		const body = append(this.page, $('.team-body'));
		this.page.inert = tab.busy;
		const header = append(body, $('.team-header'));
		const top = append(header, $('.team-row'));
		append(top, $('h2', undefined, 'Goal planning'));
		const status = append(header, $('.team-status', { role: 'status' }, notice));
		const problem = (reason: unknown) => {
			status.textContent = message(reason);
			status.classList.add('problem');
		};
		const run = async (label: string, action: () => Promise<void>) => {
			if (tab.busy || !active()) { return; }
			tab.busy = this.page.inert = true;
			status.textContent = label;
			try {
				if (!this.current(s)) { throw new Error('The session, plan, roster or trust changed. Reopen this draft for review.'); }
				await action();
			} catch (error) {
				if (active()) { problem(error); }
			} finally {
				tab.busy = this.page.inert = false;
			}
		};
		const saveKey = this.key(s);
		form.button(top, 'Save draft', () => {
			if (!isDraft(draft)) { problem('Shorten the fields before saving the draft.'); return; }
			this.storage.store(saveKey, draft, StorageScope.WORKSPACE, StorageTarget.MACHINE);
			tab.update(undefined);
			redraw('Saved in this workspace for this session. Team choices and approvals stay in this tab.');
		});
		form.button(top, 'Start over…', async () => {
			if ((await this.dialogs.confirm({ message: 'Clear this draft and any saved copy for this session?', primaryButton: 'Clear draft' })).confirmed && active()) {
				this.storage.remove(saveKey, StorageScope.WORKSPACE);
				await tab.revert();
			}
		});
		if (!this.current(s)) {
			problem('The session, plan, roster or workspace changed. Save this draft before reopening. A trusted local folder is required.');
			form.button(body, 'Reopen', () => { if (tab.draft) { problem('Save or discard your edits first.'); return; } tab.state = undefined; void this.load(tab); });
			return;
		}
		const go = (next: Step, note = '') => {
			try {
				if (next === 'Review' || next === 'Team' || next === 'Plan') { checkDraft(draft, env.roles); }
				if (next === 'Team' || next === 'Plan') {
					if (!s.review?.approved) { throw new Error('Complete the work review first.'); }
					if (fresh) { s.team ??= proposeTeam(draft); }
					else if (!s.owners.length) { s.owners = draft.tasks.map(t => agents.find(a => a.work?.roleId === t.role)?.name ?? ''); }
				}
				if (next === 'Plan') { this.preview(s, env); }
				s.step = next;
				this.page.scrollTop = 0;
				redraw(note);
			} catch (error) { problem(error); }
		};
		const nav = append(header, $('.team-row'));
		for (const [i, name] of steps.entries()) {
			const button = form.button(nav, (i + 1) + '  ' + name, () => go(name));
			button.setAttribute('aria-pressed', String(name === step));
			if (name === 'Team' || name === 'Plan') { gated.push(button); button.disabled = !s.review?.approved; }
		}
		const next = (target: Step) => form.button(body, 'Continue to ' + target, () => go(target)).classList.add('primary');
		const selectModel = (parent: HTMLElement, label: string) => {
			form.select(parent, label, s.model, env.models.map(m => ({ id: m.id, label: m.name + ' · ' + m.runtime })), value => s.model = value);
			if (!env.models.length) { append(parent, $('p.detail', undefined, 'Configure a local or server model in Project → Models, then reopen this tab.')); }
		};
		const request = (planning: boolean) => run('Waiting for model…', async () => {
			const model = env.models.find(m => m.id === s.model);
			if (!model) { throw new Error('Choose a model first.'); }
			if (!draft.goal.trim()) { throw new Error('Enter a goal first.'); }
			if (!isDraft(draft)) { throw new Error('Check the goal and draft field lengths before sending.'); }
			const prompt = planning ? proposalPrompt(draft, env.roles, s.markers) : reviewPrompt(draft);
			if (prompt.length > 20000) { throw new Error('Shorten the proposal or review by hand. The model input exceeds 20,000 characters.'); }
			const external = model.runtime === 'API';
			const detail = (planning ? 'A valid response replaces the proposed scenarios, verification plan and tasks. ' : 'This reviews only the proposed work. ') +
				'One tool-free request, up to ' + (planning ? 4096 : 512) + ' output tokens. ' +
				(external ? 'The configured server receives this text and may charge for it.' : 'Runs locally.') + '\n\n' + prompt;
			if (!(await this.dialogs.confirm({ message: 'Send to ' + model.name + '?', detail, primaryButton: 'Send' })).confirmed) {
				status.textContent = ''; return;
			}
			if (!active() || !this.current(s)) { throw new Error('The session changed.'); }
			const response = planning ? await this.engine.reviewProject(s.session, model.id, external, prompt, 'plan')
				: await this.engine.reviewProject(s.session, model.id, external, prompt);
			if (!active() || !this.current(s)) { throw new Error('The session changed. Response discarded.'); }
			if (response.truncated) { throw new Error('The model response was truncated at the output limit. Shorten the request or split the work. Your draft was kept.'); }
			if (!response.text) { throw new Error('The model returned an empty or unsupported response. Your draft was kept.'); }
			const usage = (response.tokens ? response.tokens + ' tokens' : 'Usage unavailable') + (response.cost ? ' · $' + response.cost : '');
			if (planning) {
				s.draft = readProposal(response.text, draft, env.roles);
				s.review = s.team = undefined;
				s.owners = [];
				tab.update(s.draft);
				go('Specs', 'Proposed by ' + model.name + ' · ' + usage);
			} else {
				s.review = readReview(response.text, draft, 'Model · ' + model.name);
				redraw(usage);
			}
		});

		switch (step) {
			case 'Goal': {
				append(body, $('p.detail', undefined, fresh ? 'Draft the work, review it, then form a Team. No agents start while planning.' :
					'Add one spec and new tasks to this session. The existing tasks and roster stay in place.'));
				if (this.folders.length > 1) {
					form.select(body, 'Project folder', s.folder, this.folders.map(f => ({ id: f.uri.toString(), label: f.uri.fsPath })), folder => {
						s.folder = folder;
						s.markers = undefined;
						edit(false);
						void this.load(tab);
					});
				}
				if (base?.goal) {
					append(body, $('h3', undefined, 'Session goal'));
					append(body, $('p', undefined, base.goal));
					append(body, $('p.detail', undefined, 'Use Edit goal in Plan to change the shared goal before drafting.'));
				} else {
					form.text(body, 'Session goal', draft.goal, v => draft.goal = v);
				}
				const saved = this.storage.getObject<object>(saveKey, StorageScope.WORKSPACE);
				// Earlier local drafts retain their text and need checks before review.
				const stored = saved && !Object.hasOwn(saved, 'verification') ? { ...saved, verification: [] } : saved;
				if (isDraft(stored)) {
					form.button(body, 'Restore saved draft', async () => {
						if (tab.draft && !(await this.dialogs.confirm({ message: 'Replace these edits with the saved draft?', primaryButton: 'Restore' })).confirmed) { return; }
						if (!active()) { return; }
						s.draft = { ...stored, goal: base?.goal || stored.goal };
						s.owners = [];
						s.team = s.review = undefined;
						tab.update(undefined);
						redraw('Draft restored. Review it before forming the Team.');
					});
				}
				const discovery = append(body, $('section.team-entry'));
				append(discovery, $('h3', undefined, 'Project tools'));
				append(discovery, $('p.detail', undefined, 'Optionally include recognized build and test filenames from the root. File contents and paths stay local.'));
				if (s.markers) {
					append(discovery, $('p', undefined, s.markers.join(' · ') || 'No recognized files found.'));
					form.button(discovery, 'Remove filenames', () => { s.markers = undefined; redraw(); });
				} else {
					form.button(discovery, 'Detect project tools', () => run('Checking project files…', async () => {
						const folder = this.folders.find(f => f.uri.toString() === s.folder)!;
						const names = ['package.json', 'pnpm-lock.yaml', 'yarn.lock', 'package-lock.json', 'tsconfig.json', 'vitest.config.ts', 'playwright.config.ts', 'Cargo.toml', 'go.mod', 'pyproject.toml', 'pytest.ini', 'pom.xml', 'build.gradle', 'Package.swift', 'CMakeLists.txt', 'Makefile'];
						const found = await Promise.all(names.map(name => this.files.exists(joinPath(folder.uri, name))));
						if (active() && this.current(s)) { s.markers = names.filter((_, i) => found[i]); redraw(); }
					}));
				}
				const rules = append(body, $('section.team-entry'));
				append(rules, $('h3', undefined, 'Known requirements'));
				append(rules, $('p.detail', undefined, 'Optional for a model proposal. Add one rule per field. You can edit all scenarios in Specs.'));
				draft.requirements.forEach(r => form.text(rules, 'Requirement', r.rule, v => r.rule = v));
				form.button(rules, 'Add requirement', () => { draft.requirements.push(blankRule()); edit(true); }).disabled = draft.requirements.length >= 100;
				const box = append(body, $('section.team-entry'));
				append(box, $('h3', undefined, 'Propose a specification and tasks'));
				append(box, $('p.detail', undefined, 'Sends the goal, known rules, role IDs and any detected filenames shown above. The proposal replaces draft scenarios and tasks.'));
				const row = append(box, $('.team-row'));
				selectModel(row, 'Planning model');
				form.button(row, 'Propose work…', () => request(true)).disabled = !env.models.length;
				next('Specs');
				break;
			}
			case 'Specs':
				append(body, $('p.detail', undefined, draft.goal || 'Enter your goal in step 1.'));
				scenarios(body, form, draft, () => edit(true));
				next('Tasks');
				break;
			case 'Tasks':
				append(body, $('p.detail', undefined, 'Link each task to a requirement. Select prerequisites by task number. Owners come after review.'));
				objectives(body, form, draft, env.roles, () => edit(true));
				next('Review');
				break;
			case 'Review': {
				append(body, $('p.detail', undefined, 'Review scope, examples, dependencies and requested roles. Approval applies to this draft only. Editing the work clears approval.'));
				workSummary(body, draft, env.roles);
				const decision = append(body, $('section.team-entry'));
				if (s.review) {
					append(decision, $('h3', undefined, (s.review.approved ? 'Approved by ' : 'Changes requested by ') + s.review.by));
					append(decision, $('p', undefined, s.review.summary));
				}
				const row = append(decision, $('.team-row'));
				form.button(row, 'Approve as human', () => {
					s.review = { draft: structuredClone(draft), approved: true, by: 'You', summary: 'Reviewed the proposed requirements, scenarios, checks and tasks.' };
					redraw();
				});
				selectModel(row, 'Review model');
				form.button(row, 'Request agent review…', () => request(false)).disabled = !env.models.length;
				if (s.review?.approved) { next('Team'); }
				break;
			}
			case 'Team': {
				const team = s.team;
				if (team) {
					append(body, $('p.detail', undefined, 'One initial member per requested role. Choose providers, checkouts and permissions. Add seats to split work within a role.'));
					form.render(body, 'members', team, env, async (kind, old) => {
						const slot = await this.quick.input({ prompt: 'New slot name', value: old });
						if (!slot || !active()) { return; }
						try { renameBinding(team, kind, old, slot); edit(true); } catch (e) { problem(e); }
					});
				} else {
					append(body, $('p.detail', undefined, 'Select owners from this folder in the current session. Suggested matches use the role ID. Leave an owner open to choose later in Plan.'));
				}
				const box = append(body, $('section.team-entry'));
				append(box, $('h3', undefined, 'Task owners'));
				draft.tasks.forEach((task, i) => {
					const role = env.roles.find(r => r.id === task.role)?.name ?? task.role;
					const choices = team ? team.members.filter(m => m.role === task.role).map(m => ({ id: '@' + m.slot, label: '@' + m.slot }))
						: [{ id: '', label: 'Choose later' }, ...agents.map(a => ({ id: a.name, label: '@' + a.name + ' · ' + (a.work?.role || 'No role') }))];
					form.select(box, (i + 1) + ' · ' + task.title + ' · ' + role, team ? team.strategy.stages[i].owner : s.owners[i], choices, v => {
						if (team) { team.strategy.stages[i].owner = v; } else { s.owners[i] = v; }
						edit(false);
					});
				});
				next('Plan');
				break;
			}
			case 'Plan': {
				try {
					const plan = this.preview(s, env);
					append(body, $('h3', undefined, draft.goal));
					append(body, $('p.detail', undefined, draft.title + ' · ' + draft.requirements.length + (draft.requirements.length === 1 ? ' requirement' : ' requirements') + ' · Reviewed by ' + s.review!.by));
					const first = base?.plan?.next ?? 1;
					const groups = layers({ ...plan, tasks: plan.tasks.filter(t => t.id >= first) });
					groups.forEach((wave, i) => {
						const card = append(body, $('section.team-entry'));
						append(card, $('h3', undefined, 'Stage ' + (i + 1)));
						for (const warning of scopeWarnings(wave)) { append(card, $('p.team-message', undefined, warning)); }
						for (const task of wave) {
							append(card, $('p', undefined, 'T' + task.id + ' · ' + task.title + ' · ' + (task.owner ? '@' + task.owner : 'Unassigned')));
							append(card, $('p.detail', undefined, [task.needs.length ? 'After ' + task.needs.map(n => 'T' + n).join(', ') : 'No prerequisites', task.links?.join(', '), task.doneWhen].join(' · ')));
							append(card, $('p.detail', undefined, 'Checks · ' + task.checks?.join(', ')));
							for (const line of contractLines(task)) { append(card, $('p.detail', undefined, line)); }
						}
					});
					append(body, $('p.detail', undefined, 'Choose Assign in Plan to give a ready task to its owner. Each prerequisite needs verification first.'));
					if (fresh) {
						form.button(body, 'Review launch…', () => this.sheet(tab, s, env)).classList.add('primary');
					} else {
						if (base?.plan?.tasks.some(t => !t.done && t.mr?.round)) {
							append(body, $('p.team-message', undefined, 'Changing the plan resets open merge reviews.'));
						}
						form.button(body, 'Adopt plan…', () => run('Saving plan…', async () => {
							if (!(await this.dialogs.confirm({ message: 'Adopt this specification and add ' + draft.tasks.length + ' tasks?',
								detail: 'Plan changes reset open merge reviews. No tasks will be dispatched. A new session goal reaches all members.', primaryButton: 'Adopt' })).confirmed) {
								status.textContent = ''; return;
							}
							const valid = () => active() && this.current(s);
							try {
								await this.goals.setSessionGoal(draft.goal, { plan, base: base?.plan ?? emptyPlan, current: valid });
							} catch (error) {
								if (this.sessions.record?.plan?.specs !== plan.specs) { throw error; }
								await this.dialogs.error('The plan was saved, but a brief could not be refreshed.', message(error) + ' Save the same session goal in Plan to refresh all briefs.');
							}
							await this.finish(tab, s);
						})).classList.add('primary');
					}
				} catch (e) { problem(e); }
			}
		}
	}

	private preview(s: Planning, env: TeamEnvironment): IPlan {
		const { team, draft, base } = s;
		if (team) {
			validateTemplate(team);
			if (team.strategy.stages.some((stage, i) => team.members.find(m => '@' + m.slot === stage.owner)?.role !== draft.tasks[i].role)) {
				throw new Error('Choose an owner with the requested role for each task.');
			}
		}
		const owners = team ? team.strategy.stages.map(stage => slotName(stage.owner)) : s.owners;
		const plan = approvedPlan(draft, s.review, env.roles, base?.plan ?? emptyPlan, owners);
		if (!team) {
			const agents = base?.agents.filter(a => !base.removed.includes(a.name)) ?? [];
			checkBriefs(draft.goal, plan, agents, base?.plan?.next ?? 1);
			if (owners.some(name => name && !agents.some(a => a.name === name && a.folder === s.folder))) { throw new Error('Choose an owner in this folder.'); }
		}
		return plan;
	}

	private async finish(tab: GoalPlanningInput, s: Planning) {
		this.storage.remove(this.key(s), StorageScope.WORKSPACE);
		tab.update(undefined);
		tab.state = undefined;
		if (this.input === tab && this.sessions.id === s.session) { await this.load(tab); }
		if (this.sessions.id === s.session) { await this.commands.executeCommand('elasticMessage.plan'); }
	}

	private sheet(tab: GoalPlanningInput, s: Planning, env: TeamEnvironment) {
		const form = this.form.value = new TeamForm(() => {});
		const launcher = this.instantiation.invokeFunction(teamLauncher);
		const readEnv = () => this.environment(s.folder);
		const active = () => this.form.value === form && this.input === tab;
		launchSheet(this.page, form, {
			team: structuredClone(s.team!), folder: s.folder, planning: structuredClone(s.review), env, launcher, readEnv, active,
			close: () => this.draw(tab, s, env),
			start: async (approved, defer) => {
				if (tab.busy || !active()) { return; }
				tab.busy = this.page.inert = true;
				try {
					if (!this.current(s)) { throw new Error('The session changed before launch.'); }
					await launcher.launch(approved, readEnv, () => tab.busy, defer);
					await this.finish(tab, s);
				} catch (error) {
					const saved = this.sessions.record?.plan === approved.plan;
					await this.dialogs.error('Could not complete Team launch.', message(error) + (saved ? ' The plan was saved. Inspect Agents and use Resume launch in Teams.' : ''));
					if (saved) { await this.finish(tab, s); }
					else if (active()) { this.draw(tab, s, env); }
				} finally {
					tab.busy = this.page.inert = false;
				}
			}
		});
	}
}
