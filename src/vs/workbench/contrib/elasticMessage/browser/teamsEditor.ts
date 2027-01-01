// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import './media/teams.css';
import { $, append, clearNode, Dimension } from '../../../../base/browser/dom.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { MutableDisposable } from '../../../../base/common/lifecycle.js';
import { dirname, joinPath } from '../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2 } from '../../../../platform/actions/common/actions.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IElasticMessageService } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext } from '../../../common/editor.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IAgentRoles } from './agentRoles.js';
import { IAgentSessions, isPlainFolder } from './agentSessions.js';
import { DraftInput } from './formDraft.js';
import { pageHeight, sectionBar } from './pages.js';
import { headings, TeamForm } from './teamForm.js';
import { componentOf, Library, readLibrary, saveTeamItem } from './teamLibrary.js';
import { Part, parts, prepareTeam, renameBinding, starterTeams, Team, TeamEnvironment } from './teams.js';

export class TeamsInput extends DraftInput<Team> {
	override get typeId(): string { return 'sona.input.teams'; }
	override getName(): string { return localize('teams', "Teams"); }
	override getIcon(): ThemeIcon { return Codicon.organization; }
	original = starterTeams()[0];
	initialized = false;
	personal = false;
	part: Part = 'members';
	folder = '';
}

export class TeamsEditor extends EditorPane {
	static readonly ID = 'sona.editor.teams';
	private page!: HTMLElement;
	private readonly form = this._register(new MutableDisposable<TeamForm>());
	private readonly discard = this._register(new MutableDisposable());
	private generation = 0;
	private currentPart?: HTMLButtonElement;
	private get home() { return dirname(dirname(this.sessions.home)); }
	private get folders() { return this.workspace.getWorkspace().folders.filter(f => isPlainFolder(f.uri)); }

	constructor(group: IEditorGroup,
		@ITelemetryService telemetry: ITelemetryService,
		@IThemeService theme: IThemeService,
		@IStorageService storage: IStorageService,
		@IAgentRoles private readonly roles: IAgentRoles,
		@IAgentSessions private readonly sessions: IAgentSessions,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@ICommandService private readonly commands: ICommandService,
		@IElasticMessageService private readonly engine: IElasticMessageService,
		@IFileService private readonly files: IFileService,
		@IQuickInputService private readonly quick: IQuickInputService,
		@IDialogService private readonly dialogs: IDialogService,
	) {
		super(TeamsEditor.ID, group, telemetry, theme, storage);
		const reload = () => { if (this.input instanceof TeamsInput && !this.input.busy) { void this.load(this.input); } };
		this._register(workspace.onDidChangeWorkspaceFolders(reload));
		this._register(roles.onDidChange(reload));
		this._register(roles.onDidChangeContext(reload));
	}

	protected createEditor(parent: HTMLElement): void {
		this._register(sectionBar(parent, this.getId(), this.commands, this.workspace));
		this.page = append(parent, $('.elastic-message-page.sona-teams', { tabindex: -1 }));
	}

	layout(size: Dimension): void { this.page.style.height = pageHeight(this.page, size); }
	override focus(): void { this.page.focus(); }

	override async setInput(input: TeamsInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (token.isCancellationRequested || input !== this.input) { return; }
		this.discard.value = input.onDidDiscard(() => this.load(input));
		await this.load(input);
	}

	override clearInput(): void {
		this.generation++;
		this.form.clear();
		this.discard.clear();
		this.currentPart = undefined;
		clearNode(this.page);
		super.clearInput();
	}

	private async environment(folder: string): Promise<TeamEnvironment> {
		const project = this.folders.find(f => f.uri.toString() === folder);
		if (!project && folder) { throw new Error('Choose a current project folder.'); }
		const [roles, context, gitRoot, models] = await Promise.all([
			this.roles.all(), project ? this.roles.context(folder) : '', project ? this.files.exists(joinPath(project.uri, '.git')) : false,
			this.engine.getInferenceCatalog().then(c => c.models)
		]);
		return { roles, context, gitRoot, models };
	}

	private async load(tab: TeamsInput, notice = ''): Promise<void> {
		const generation = ++this.generation;
		this.form.clear();
		this.page.textContent = 'Reading Teams…';
		try {
			await this.sessions.ready;
			if (!this.folders.some(f => f.uri.toString() === tab.folder)) { tab.folder = this.folders[0]?.uri.toString() ?? ''; }
			const [library, env] = await Promise.all([readLibrary(this.files, this.home), this.environment(tab.folder)]);
			if (this.input !== tab || generation !== this.generation) { return; }
			if (!tab.initialized) {
				if (!env.gitRoot) { tab.original = starterTeams()[2]; }
				tab.initialized = true;
			}
			if (tab.personal && !tab.draft) {
				tab.original = library.teams.find(t => t.name === tab.original.name) ?? tab.original;
			}
			this.draw(tab, library, env, notice);
		} catch (e) {
			if (this.input !== tab || generation !== this.generation) { return; }
			this.page.textContent = String(e);
			this.form.value = new TeamForm(() => {});
			this.form.value.button(this.page, 'Reload', () => this.load(tab));
		}
	}

	private draw(tab: TeamsInput, library: Library, env: TeamEnvironment, notice = ''): void {
		const team = tab.draft ?? structuredClone(tab.original);
		const redraw = () => this.draw(tab, library, env);
		const form = this.form.value = new TeamForm(redrawNeeded => {
			tab.update(team);
			if (redrawNeeded) { redraw(); } else { update(); }
		});
		const scroll = this.page.scrollTop;
		clearNode(this.page);
		const body = append(this.page, $('.team-body'));
		body.inert = tab.busy;
		const header = append(body, $('.team-header'));
		const top = append(header, $('.team-row'));
		append(top, $('h2', undefined, 'Teams'));
		if (this.folders.length > 1) {
			form.select(top, 'Project folder', tab.folder, this.folders.map(f => ({ id: f.uri.toString(), label: f.name })), id => {
				tab.folder = id;
				void this.load(tab);
			});
		}
		const list = [...starterTeams(), ...library.teams];
		const starterCount = list.length - library.teams.length;
		const index = list.findIndex((t, i) => tab.personal === (i >= starterCount) && t.name === tab.original.name);
		const choose = form.select(top, 'Team', String(index), list.map((t, i) => ({ id: String(i), label: t.name + (i < starterCount ? ' · Starter' : '') })), async id => {
			choose.value = String(index);
			if (tab.draft && !(await this.dialogs.confirm({ message: 'Discard unsaved Team changes?', primaryButton: 'Discard' })).confirmed) { return; }
			if (this.form.value !== form || !list[Number(id)]) { return; }
			tab.update(undefined);
			tab.personal = Number(id) >= starterCount;
			tab.original = list[Number(id)];
			this.page.scrollTop = 0;
			await this.load(tab);
		});
		const save = form.button(top, tab.personal ? 'Save' : 'Save Team as…', () => store(undefined, !tab.personal));
		save.classList.add('primary');
		const copy = tab.personal ? form.button(top, 'Save as…', () => store(undefined, true)) : undefined;
		append(header, $('.detail', undefined, 'Preview and save configurations here. Start agents separately.'));
		const status = append(header, $('.team-status', { role: 'status' }));
		const message = append(header, $('.team-message', { role: 'status' }, notice));
		const tabs = append(body, $('.team-tabs', { role: 'group', 'aria-label': 'Team components' }));
		for (const part of parts) {
			const button = form.button(tabs, headings[part], () => {
				tab.part = part;
				this.page.scrollTop = 0;
				redraw();
				this.currentPart?.focus();
			});
			button.setAttribute('aria-pressed', String(tab.part === part));
			if (tab.part === part) { this.currentPart = button; }
		}
		const part = tab.part;
		const controls = append(body, $('.team-row'));
		append(controls, $('h2', undefined, headings[part]));
		form.button(controls, 'Use from…', async () => {
			const items = library.components.filter(c => c.kind === part).map(c => ({ label: c.name, description: 'Saved component', value: c.value }));
			const pick = await this.quick.pick([...items, ...list.map((t, i) => ({ label: t.name, description: i < starterCount ? 'Starter Team' : 'Personal Team', value: t[part] }))],
				{ placeHolder: 'Replace ' + headings[part] + ' in this draft with a copy from…' });
			if (!pick || this.form.value !== form) { return; }
			Object.assign(team, { [part]: structuredClone(pick.value) });
			tab.update(team);
			redraw();
		});
		const savePart = form.button(controls, 'Save component…', () => store(part, true));
		form.render(body, part, team, env, async (kind, old) => {
			const name = (await this.quick.input({ prompt: 'Rename ' + kind + ' and update its references', value: old }))?.trim();
			if (!name || name === old || this.form.value !== form) { return; }
			try {
				renameBinding(team, kind, old, name);
				tab.update(team);
				redraw();
			} catch (e) {
				message.textContent = e instanceof Error ? e.message : String(e);
			}
		});
		const preview = append(body, $('section.team-entry'));
		append(preview, $('h3', undefined, 'Configuration preview'));
		const summary = append(preview, $('.team-summary'));
		append(preview, $('p.detail', undefined, 'Saving only writes your personal library. No agents start, permissions change or meetings run. Executables, credentials and live availability are outside this check.'));
		const update = () => {
			message.textContent = '';
			clearNode(summary);
			try {
				const result = prepareTeam(team, env);
				const { meetings, alerts } = team.orchestration;
				status.classList.remove('problem');
				const count = (n: number, noun: string) => n + ' ' + noun + (n === 1 ? '' : 's');
				status.textContent = ['Compatible', count(result.members.length, 'member'), count(result.plan.tasks.length, 'stage'), count(meetings.length, 'meeting'), count(alerts.length, 'notification')].join(' · ');
				for (const m of result.members) {
					append(summary, $('p', undefined, '@' + m.name + ' · ' + m.work.role + ' · ' + m.host + (m.isolated ? ' · separate worktree' : '') +
						(m.tasksFrom.length ? ' · accepts tasks from ' + m.tasksFrom.map(s => '@' + s).join(', ') : ' · no task senders')));
				}
				append(summary, $('p', undefined, result.waves.map(w => w.map(t => t.title + ' (@' + t.owner + ')').join(' + ')).join(' → ')));
				save.disabled = tab.personal && !tab.draft;
				if (copy) { copy.disabled = false; }
				savePart.disabled = false;
			} catch (e) {
				status.classList.add('problem');
				status.textContent = e instanceof Error ? e.message : String(e);
				save.disabled = savePart.disabled = true;
				if (copy) { copy.disabled = true; }
			}
		};
		const store = async (kind: Part | undefined, asNew: boolean) => {
			if (tab.busy) { return; }
			const name = asNew ? (await this.quick.input({ prompt: kind ? 'Name this ' + headings[kind] + ' component' : 'Name this Team', value: team.name + ' copy' }))?.trim() : team.name;
			if (!name || this.form.value !== form || tab.busy) { return; }
			body.inert = tab.busy = true;
			try {
				prepareTeam(team, await this.environment(tab.folder));
				const item = kind ? componentOf(team, kind, name) : { ...team, name };
				await saveTeamItem(this.files, this.home, item, asNew ? undefined : tab.original);
				if (!kind) {
					tab.original = { ...team, name };
					tab.personal = true;
					tab.update(undefined);
				}
				tab.busy = false;
				if (this.input === tab) { await this.load(tab, 'Saved “' + name + '” in your library.'); }
			} catch (e) {
				message.textContent = e instanceof Error ? e.message : String(e);
			} finally {
				body.inert = tab.busy = false;
			}
		};
		update();
		message.textContent = notice;
		this.page.scrollTop = scroll;
	}
}

export class TeamsAction extends Action2 {
	constructor() {
		super({ id: 'elasticMessage.teams', title: localize2('teams', "Teams"), category: localize2('agents', "Agents"), f1: true });
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(IEditorService).openEditor(new TeamsInput(accessor.get(IDialogService)), { pinned: true, revealIfOpened: true });
	}
}
