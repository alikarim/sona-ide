/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import { telemetryLaunch } from '../../../../platform/elasticMessage/common/telemetry.js';
import { IProjectState } from './projectState.js';
import { raceTimeout, RunOnceScheduler } from '../../../../base/common/async.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { join } from '../../../../base/common/path.js';
import { URI } from '../../../../base/common/uri.js';
import { Schemas } from '../../../../base/common/network.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { EditorActivation } from '../../../../platform/editor/common/editor.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { IElasticMessageService, IEmAgent, IProcessSample } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { EditorsOrder } from '../../../common/editor.js';
import { GroupsArrangement, IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { ACTIVE_GROUP, IEditorService, SIDE_GROUP } from '../../../services/editor/common/editorService.js';
import { ILifecycleService, ShutdownReason, StartupKind } from '../../../services/lifecycle/common/lifecycle.js';
import { TerminalExitReason } from '../../../../platform/terminal/common/terminal.js';
import { ITerminalInstance, ITerminalService } from '../../terminal/browser/terminal.js';
import { TerminalEditorInput } from '../../terminal/browser/terminalEditorInput.js';
import { engineProgram, projectOf, supportsWorktree } from './agentNames.js';
import { displayName, IElasticMessageModel } from './elasticMessageModel.js';
import { IAgentGoals } from './agentGoals.js';
import { IAgentSessions, IKnownAgent, isPlainFolder } from './agentSessions.js';
import { rolesToChoose } from './goalFields.js';
import { openModelChat } from './modelChat.js';
import { askHowToStart } from './startAgentDialog.js';

export const START_AGENT = 'elasticMessage.startAgent';
const AGENTS_CONTAINER = 'workbench.view.elasticMessage';

/** The same command starts the agent again when Sona brings its terminal back, so it continues its conversation if it has one. */
export function startArguments(home: string, host: string, name: string, tasksFrom: readonly string[], checkout?: string, inference?: string[], reach?: IEmAgent['reach']): string[] {
	const valid = (value: string) => /^[a-z][a-z0-9-]{0,31}$/.test(value);
	if (!valid(host) || !valid(name) || !tasksFrom.every(valid) || !home.startsWith('/') || (checkout && !checkout.startsWith('/'))) {
		throw new Error('Invalid agent launch arguments.');
	}
	const args = ['--home', home, 'run', host, '--name', name, '--brief', join(home, 'briefs', name)];
	if (tasksFrom.length) { args.push('--tasks-from', tasksFrom.join(',')); }
	if (reach) { args.push('--reach', JSON.stringify(reach)); }
	args.push('--resume-or-new');
	if (checkout) {
		if (!supportsWorktree(host) || inference) { throw new Error('Unsupported worktree host.'); }
		args.push('--worktree', checkout);
	} else if ((host === 'model' || host === 'server') && inference) { args.push('--', ...inference); }
	return args;
}

/** The engine names the process of each agent; a terminal of ours runs exactly that one. */
function terminalOf(agent: IEmAgent, terminalService: ITerminalService): ITerminalInstance | undefined {
	return agent.pid ? terminalService.instances.find(instance => {
		const { executable, args, attachPersistentProcess } = instance.shellLaunchConfig;
		if (attachPersistentProcess) {
			const owner = attachPersistentProcess.reconnectionProperties;
			return attachPersistentProcess.pid === agent.pid && owner?.ownerId === 'elasticMessage.agent'
				&& owner.data === agent.host + '/' + agent.name;
		}
		return instance.processId === agent.pid && executable === engineProgram() && Array.isArray(args)
			&& args[0] === '--home' && args[2] === 'run' && args[3] === agent.host && args[4] === '--name' && args[5] === agent.name;
	}) : undefined;
}

/** Shows an agent where it runs. One that has ended can be started again. */
export async function revealAgent(accessor: ServicesAccessor, name: string): Promise<void> {
	const terminalService = accessor.get(ITerminalService);
	const notificationService = accessor.get(INotificationService);
	const editorGroupsService = accessor.get(IEditorGroupsService);
	const agent = accessor.get(IElasticMessageModel).state.agents.find(agent => agent.name === name);
	if (!agent) {
		return;
	}
	if (agent.state === 'gone') {
		return startAgent(accessor, { name });
	}
	const terminal = terminalOf(agent, terminalService);
	if (terminal) {
		if (agent.host === 'model' || agent.host === 'server') { return openModelChat(terminal, editorGroupsService); }
		// Its group may be hidden behind a maximized one: focusing the terminal alone would not show it.
		for (const group of editorGroupsService.groups) {
			const editor = group.getEditors(EditorsOrder.SEQUENTIAL).find(editor => editor instanceof TerminalEditorInput && editor.terminalInstance === terminal);
			if (editor) {
				editorGroupsService.activateGroup(group);
				await group.openEditor(editor);
			}
		}
		return terminalService.focusInstance(terminal);
	}
	notificationService.info(localize('elsewhere', "{0} runs in another window or terminal.", displayName(name)));
}

/** Takes an agent off the list. One that still runs is stopped first, if the person says so. */
export async function removeAgent(accessor: ServicesAccessor, name: string): Promise<void> {
	const model = accessor.get(IElasticMessageModel);
	const terminalService = accessor.get(ITerminalService);
	const dialogService = accessor.get(IDialogService);
	const notificationService = accessor.get(INotificationService);
	const find = () => model.state.agents.find(agent => agent.name === name);
	const running = () => { const agent = find(); return agent && agent.state !== 'gone' ? agent : undefined; };
	const agent = running();
	const original = agent && terminalOf(agent, terminalService);
	if (agent) {
		if (!original) {
			notificationService.info(localize('elsewhere.stop', "{0} runs in another window or terminal. Stop it there first.", displayName(name)));
			return;
		}
		const { confirmed } = await dialogService.confirm({
			type: 'warning',
			message: localize('remove.running', "Stop and remove {0}?", displayName(name)),
			detail: agent.state === 'working' || agent.state === 'blocked'
				? localize('remove.busy', "Its current step is interrupted. A task it had begun then waits for you under Needs You. Its conversation is kept: start an agent with the same name to continue it.")
				: localize('remove.idle', "Its conversation is kept: start an agent with the same name to continue it."),
			primaryButton: localize('remove.stop', "Stop & Remove"),
		});
		if (!confirmed) {
			return;
		}
	}
	const now = running();
	if (now && (!original || now.pid !== agent?.pid || terminalOf(now, terminalService) !== original)) {
		notificationService.warn('The agent changed while confirmation was open. Check Agents and try again.');
		return;
	}
	model.remove(name);
	if (now) { original?.dispose(TerminalExitReason.User); }
}

/** A terminal narrower than this is hard to read; then the next agent gets a tab instead of a place at the side. */
const LEAST_WIDTH = 480;

/** Below this, terminals already side by side are shown one at a time. */
const UNREADABLE_WIDTH = 300;

export async function startAgent(accessor: ServicesAccessor, known: { readonly host?: string; readonly name?: string; readonly roleId?: string; readonly roleFolder?: string }): Promise<void> {
	const model = accessor.get(IElasticMessageModel);
	const fileService = accessor.get(IFileService);
	const instantiationService = accessor.get(IInstantiationService);
	const terminalService = accessor.get(ITerminalService);
	const editorGroupsService = accessor.get(IEditorGroupsService);
	const notificationService = accessor.get(INotificationService);
	const sessions = accessor.get(IAgentSessions);
	const goals = accessor.get(IAgentGoals);
	const project = accessor.get(IProjectState);
	const engine = accessor.get(IElasticMessageService);
	const trust = accessor.get(IWorkspaceTrustManagementService);
	const log = accessor.get(ILogService);
	const all = accessor.get(IWorkspaceContextService).getWorkspace().folders.filter(folder => folder.uri.scheme === Schemas.file);
	const folders = all.filter(folder => isPlainFolder(folder.uri));
	if (all.length && !folders.length) {
		notificationService.info(localize('notPlain', "Agents cannot work in a folder with {0} in its path.", '${'));
		return;
	}
	if (!folders.length) {
		notificationService.info(localize('noFolder', "Open the folder of a project first. Agents work in it, and only agents of one project can talk to each other."));
		return;
	}
	const before = sessions.record?.agents.find(({ name }) => name === known.name);
	const roles = await instantiationService.invokeFunction(rolesToChoose);
	const answer = await instantiationService.invokeFunction(askHowToStart, {
		host: before?.host,
		folder: before?.folder,
		isolated: before?.isolated,
		inference: before?.inference,
		models: await engine.getInferenceCatalog().then(c => c.models.map(m => ({ id: m.id, server: m.runtime === 'API', label: m.runtime + ' · ' + m.name + (m.runtime === 'API' ? ' · ' + m.path : '') })), () => []),
		tasksFrom: before?.tasksFrom,
		...known,
		others: (sessions.record?.agents ?? []).filter(({ name, work }) => work && name !== known.name).map(({ work }) => work!),
		goal: goals.goal,
		work: known.name ? goals.workOf(known.name) : undefined,
		roles,
		agents: model.state.agents,
		allAgents: model.allAgents,
		folders: await Promise.all(folders.map(async folder => ({ folder, project: await projectOf(fileService, folder.uri) }))),
	});
	if (!answer) {
		return;
	}
	const agent = { inference: answer.inference, isolated: answer.isolated, name: answer.name, host: answer.host, tasksFrom: answer.tasksFrom, folder: answer.folder.uri.toString() };
	await sessions.ready;
	const session = sessions.id;
	const create = createCheckout(agent, sessions.record?.agents ?? []);
	let checkout: string | undefined;
	const inference = await inferenceFor(agent, engine);
	if (session !== sessions.id) { throw new Error('Session changed. Start the agent again.'); }
	// Before it runs, so that the session is there when the engine names it as running.
	await sessions.remember(agent, async () => {
		checkout = await checkoutFor(agent, session, create, engine, trust);
	});
	if (session !== sessions.id) { throw new Error('Session changed. Resume the agent from the original session.'); }
	await goals.set(agent.name, answer.goal, answer.work);
	await openTerminal(project, agent, sessions, engine, terminalService, editorGroupsService, log, model.allAgents.some(agent => terminalOf(agent, terminalService)), checkout, inference);
}

/** The + dialog supplies the name only when submitted. Removed agents keep their checkout. */
export function createCheckout(agent: IKnownAgent, known: readonly IKnownAgent[]): boolean {
	const previous = known.find(a => a.name === agent.name);
	if (!previous || (!previous.isolated && !agent.isolated)) {
		return true;
	}
	if (!previous.isolated || !agent.isolated || agent.folder !== previous.folder || agent.host !== previous.host) {
		throw new Error(localize('checkout.resume', "Resume with the original provider, project and checkout setting. To change worktrees, choose a new name."));
	}
	return false;
}

async function checkoutFor(agent: IKnownAgent, session: string, create: boolean, engine: IElasticMessageService, trust: IWorkspaceTrustManagementService): Promise<string | undefined> {
	if (!agent.isolated) { return undefined; }
	if (!supportsWorktree(agent.host)) { throw new Error('Unsupported worktree host.'); }
	if (!trust.isWorkspaceTrusted()) { throw new Error('An isolated checkout requires a trusted workspace.'); }
	return engine.agentWorktree(URI.parse(agent.folder).fsPath, session, agent.name, create);
}

export async function inferenceFor(agent: IKnownAgent, engine: IElasticMessageService): Promise<string[] | undefined> {
	if (agent.host === 'pi' && agent.inference) {
		throw new Error('This preview session used a Pi model override. Start a Local Model or OpenAI-Compatible Server agent to continue with a managed model.');
	}
	if (agent.host !== 'model' && agent.host !== 'server') { return undefined; }
	if (!agent.inference) { throw new Error('Choose a model before starting.'); }
	return engine.launchInference(agent.inference, agent.host === 'server');
}

export async function openTerminal(project: IProjectState, agent: IKnownAgent, sessions: IAgentSessions, engine: IElasticMessageService, terminalService: ITerminalService, editorGroupsService: IEditorGroupsService, log: ILogService, others: boolean, checkout?: string, inference?: string[], beforeCreate?: () => Promise<void>): Promise<void> {
	const { mainPart } = editorGroupsService;
	const beside = others && mainPart.contentDimension.width / (mainPart.count + 1) >= LEAST_WIDTH;
	const session = sessions.id;
	const [supportsReach, composer] = await Promise.all([
		engine.canRegisterReach(session).catch(() => false),
		engine.prepareComposer(session, agent.name).catch(error => {
			log.warn('[elasticMessage] Starting without Send Message', error);
			return null;
		}),
	]);
	if (session !== sessions.id) { throw new Error('Session changed while starting the agent.'); }
	const launch = project.settings.telemetry && ['claude', 'codex', 'model', 'server'].includes(agent.host)
		? await engine.prepareTelemetry(session, agent.name, agent.host, project.settings.retention).catch(() => undefined) : undefined;
	const release = () => { if (launch) { engine.stopTelemetry(session, launch.launch).catch(() => {}); } };
	if (session !== sessions.id || (launch && !project.settings.telemetry)) { release(); throw new Error('Monitoring or session changed during launch.'); }
	const reach = supportsReach ? { via: 'sona', target: session + '/' + agent.name } : undefined;
	const args = startArguments(sessions.home.fsPath, agent.host, agent.name, agent.tasksFrom, checkout, inference, reach);
	const telemetry = telemetryLaunch(agent.host, args, launch);
	if (beforeCreate) {
		try { await beforeCreate(); }
		catch (error) { release(); throw error; }
	}
	const terminal = await terminalService.createTerminal({
		config: {
			name: displayName(agent.name),
			icon: Codicon.hubot,
			executable: engineProgram(),
			reconnectionProperties: { ownerId: 'elasticMessage.agent', data: agent.host + '/' + agent.name },
			args,
			cwd: URI.parse(agent.folder),
			hideFromUser: !!inference,
			isFeatureTerminal: !!inference,
			env: { ...telemetry, EM_EXTENDED_BRIEF: '1', EM_COMPOSER: composer, SONA_CHAT: inference ? '1' : null },
			waitOnExit: inference ? false : localize('ended', "This agent has ended. Press any key to close its terminal."),
		},
		location: { viewColumn: beside ? SIDE_GROUP : ACTIVE_GROUP },
	}).catch(error => { release(); throw error; });
	if (launch) { terminal.store.add(terminal.onExit(release)); }
	if (!inference && session === sessions.id) { project.terminals.attach(agent.name, terminal); }
	if (inference) { return openModelChat(terminal, editorGroupsService, agent, sessions); }
	await terminalService.focusInstance(terminal);
}

/** Starts the agents again that ran when the person last left the session that is continued. */
export class ContinueAgents extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.elasticMessage.continueAgents';

	constructor(
		@IAgentSessions private readonly sessions: IAgentSessions,
		@IAgentGoals private readonly goals: IAgentGoals,
		@IElasticMessageService private readonly engine: IElasticMessageService,
		@IWorkspaceTrustManagementService private readonly trust: IWorkspaceTrustManagementService,
		@INotificationService private readonly notifications: INotificationService,
		@ITerminalService private readonly terminalService: ITerminalService,
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@ILogService private readonly logService: ILogService,
		@ILifecycleService lifecycleService: ILifecycleService,
		@IProjectState private readonly project: IProjectState,
	) {
		super();
		const bind = () => {
			for (const agent of project.snapshot.state.agents) {
				if (agent.state === 'gone' || agent.host === 'model' || agent.host === 'server') { continue; }
				const instance = terminalOf(agent, terminalService);
				if (instance) { project.terminals.attach(agent.name, instance); }
			}
		};
		this._register(project.model.onDidChange(bind));
		this._register(terminalService.onDidChangeInstances(bind));
		this._register(terminalService.onAnyInstanceProcessIdReady(bind));
		bind();
		this._register(sessions.onDidChange(() => this.start()));
		if (lifecycleService.startupKind !== StartupKind.ReloadedWindow) {
			this.closeEmptyPlaces();
		}
		this.start();
	}

	/** The places of the terminals that this window had when it was closed. A terminal's place is also locked. */
	private closeEmptyPlaces(): void {
		const { mainPart } = this.editorGroupsService;
		for (const group of [...mainPart.groups]) {
			if (group.isEmpty) {
				group.lock(false);
				if (mainPart.count > 1) {
					mainPart.removeGroup(group);
				}
			}
		}
	}

	private async start(): Promise<void> {
		try {
			await this.sessions.ready;
			await this.terminalService.whenConnected;
			for (const [i, agent] of this.sessions.takeInterrupted().entries()) {
				try {
					const session = this.sessions.id;
					if (this.sessions.record?.team && !this.trust.isWorkspaceTrusted()) { throw new Error('Trust the project before resuming Team members.'); }
					const checkout = await checkoutFor(agent, session, false, this.engine, this.trust);
					const inference = await inferenceFor(agent, this.engine);
					if (this.sessions.id !== session) { return; }
					await this.goals.prepare(agent.name);
					await openTerminal(this.project, agent, this.sessions, this.engine, this.terminalService, this.editorGroupsService, this.logService, i > 0, checkout, inference);
				} catch (error) {
					this.notifications.error(error);
				}
			}
		} catch (error) {
			this.logService.error('[elasticMessage]', error);
		}
	}
}

export class WorktreesAction extends Action2 {
	constructor() {
		super({
			id: 'elasticMessage.worktrees', title: localize2('worktrees', "Manage Worktrees…"),
			category: localize2('agents', "Agents"), icon: Codicon.repoForked, f1: true,
			menu: { id: MenuId.ViewContainerTitle, group: 'navigation', when: ContextKeyExpr.equals('viewContainer', AGENTS_CONTAINER) },
		});
	}
	async run(accessor: ServicesAccessor): Promise<void> {
		const sessions = accessor.get(IAgentSessions);
		const trust = accessor.get(IWorkspaceTrustManagementService);
		const engine = accessor.get(IElasticMessageService);
		const picker = accessor.get(IQuickInputService);
		const dialogs = accessor.get(IDialogService);
		const session = sessions.id;
		const agents = sessions.record?.agents.filter(a => a.isolated) ?? [];
		if (!trust.isWorkspaceTrusted()) { throw new Error('Worktree management requires a trusted workspace.'); }
		if (!agents.length) { await dialogs.info('No isolated agents in this session.'); return; }
		const items = await Promise.all(agents.map(async agent => {
			const label = displayName(agent.name);
			const folder = URI.parse(agent.folder).fsPath;
			try {
				const tree = await engine.inspectWorktree(folder, session, agent.name);
				const reason = !sessions.record?.removed.includes(agent.name) ? 'Remove the agent first.' : tree.reason;
				return { label, description: reason || 'Clean and merged · remove checkout…', detail: tree.path, action: reason ? undefined : { tree, folder, name: agent.name } };
			} catch (error) {
				return { label, description: 'Unavailable', detail: error.message, action: undefined };
			}
		}));
		const choice = await picker.pick(items, { title: 'Session worktrees', placeHolder: 'Select a clean, merged checkout to remove it' });
		if (!choice?.action) { return; }
		const { tree, folder, name } = choice.action;
		const branch = 'sona/' + session + '/' + name;
		if (!(await dialogs.confirm({ type: 'warning', message: 'Remove the worktree for ' + name + '?',
			detail: tree.path + '\nThe branch ' + branch + ' stays. Restore it at this path before resuming this agent.', primaryButton: 'Remove worktree' })).confirmed) { return; }
		if (!trust.isWorkspaceTrusted() || sessions.id !== session || !sessions.record?.removed.includes(name)) { throw new Error('Session or agent changed.'); }
		await engine.inspectWorktree(folder, session, name, tree.head);
		await dialogs.info('Removed checkout. Kept branch ' + branch + '.');
	}
}

export class StartAgentAction extends Action2 {
	constructor() {
		super({
			id: START_AGENT,
			title: localize2('startAgent', "Start Agent..."),
			category: localize2('agents', "Agents"),
			icon: Codicon.add,
			f1: true,
			menu: { id: MenuId.ViewContainerTitle, group: 'navigation', when: ContextKeyExpr.equals('viewContainer', AGENTS_CONTAINER) },
		});
	}

	run(accessor: ServicesAccessor, host?: unknown, roleId?: unknown, folder?: unknown): Promise<void> {
		if (typeof roleId === 'string' && typeof folder === 'string') {
			return startAgent(accessor, { roleId, roleFolder: folder });
		}
		return startAgent(accessor, typeof host === 'string' ? { host } : {});
	}
}

/**
 * In a window too narrow for terminals side by side, the editor area shows the active one alone, by Code - OSS's own
 * maximizing of a group. Choosing an agent in the sidebar shows that one. With room again, all are back in their places.
 */
export class OneTerminalWhenNarrow extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.elasticMessage.oneTerminalWhenNarrow';

	private readonly soon = this._register(new RunOnceScheduler(() => this.arrange(), 100));
	private narrow = false;
	private showingPage = false;
	private maximizedForPage = false;
	private width = 0;
	private columns = 1;

	constructor(
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@IStorageService private readonly storageService: IStorageService,
		@IEditorService editors: IEditorService,
	) {
		super();
		const { mainPart } = editorGroupsService;
		this.narrow = this.storageService.getBoolean(OneTerminalWhenNarrow.ID, StorageScope.WORKSPACE, false);
		this._register(editors.onDidActiveEditorChange(() => this.soon.schedule(0)));
		this._register(mainPart.onDidLayout(() => this.soon.schedule()));
		this._register(mainPart.onDidChangeActiveGroup(() => this.narrow && !mainPart.hasMaximizedGroup() && mainPart.toggleMaximizeGroup()));
		this.columns = mainPart.count;
		this.soon.schedule();
	}

	private arrange(): void {
		const { mainPart } = this.editorGroupsService;
		// A page temporarily owns the whole editor area. Leave user maximization alone.
		const page = mainPart.activeGroup.activeEditor?.resource?.scheme === 'sona';
		if (page && mainPart.count > 1) {
			// A narrow layout may already be maximized when we enter the page.
			this.showingPage = true;
			if (!mainPart.hasMaximizedGroup()) {
				this.maximizedForPage = true;
				mainPart.toggleMaximizeGroup();
			}
			return;
		}
		if (this.showingPage) {
			this.showingPage = false;
			if (this.maximizedForPage && !this.narrow && mainPart.hasMaximizedGroup()) { mainPart.toggleMaximizeGroup(); }
			this.maximizedForPage = false;
			for (const group of mainPart.groups) {
				if (group !== mainPart.activeGroup && group.activeEditor?.resource?.scheme === 'sona') {
					const previous = group.getEditors(EditorsOrder.MOST_RECENTLY_ACTIVE).find(editor => editor.resource?.scheme !== 'sona');
					if (previous) {
						void group.openEditor(previous, { preserveFocus: true, activation: EditorActivation.PRESERVE });
					}
				}
			}
		}
		const width = mainPart.contentDimension.width;
		// Only a change of the room rearranges anything: what the person arranges in between stays.
		if (width === this.width || !width) {
			return;
		}
		this.width = width;
		const widths = () => mainPart.groups.map(group => mainPart.getSize(group).width);
		if (!mainPart.hasMaximizedGroup()) {
			// Groups above each other share the same width: together they are as wide as the area once for each row.
			const rows = Math.max(1, Math.round(widths().reduce((sum, width) => sum + width, 0) / width));
			this.columns = Math.ceil(mainPart.count / rows);
		}
		const terminals = mainPart.groups.every(group => group.getEditors(EditorsOrder.SEQUENTIAL).some(editor => editor instanceof TerminalEditorInput));
		const narrow = mainPart.count > 1 && this.columns > 1 && terminals && width / this.columns < UNREADABLE_WIDTH;
		if (narrow !== this.narrow) {
			this.narrow = narrow;
			this.storageService.store(OneTerminalWhenNarrow.ID, narrow, StorageScope.WORKSPACE, StorageTarget.MACHINE);
			if (narrow !== mainPart.hasMaximizedGroup()) {
				mainPart.toggleMaximizeGroup();
			}
		}
		// The workbench takes what is missing from the last group alone. There is enough for all of them.
		if (terminals && this.columns > 1 && !narrow && !mainPart.hasMaximizedGroup() && widths().some(width => width < UNREADABLE_WIDTH)) {
			mainPart.arrangeGroups(GroupsArrangement.EVEN);
		}
	}
}

export function needsStopWarning(agent: IEmAgent, sample?: IProcessSample): boolean {
	return agent.state === 'working' || agent.state === 'blocked'
		|| (agent.state === 'idle' && !!agent.pid && sample?.pid === agent.pid && sample.commands.length > 0);
}

/** Check the attached launchers, including idle agents running child commands.
 * Folder and process-group inferences do not establish ownership. */
export class AskBeforeAgentsStop extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.elasticMessage.askBeforeAgentsStop';

	constructor(
		@ILifecycleService lifecycleService: ILifecycleService,
		@IElasticMessageModel model: IElasticMessageModel,
		@ITerminalService terminalService: ITerminalService,
		@IDialogService dialogService: IDialogService,
		@IProjectState project: IProjectState,
		@IElasticMessageService engine: IElasticMessageService,
	) {
		super();
		this._register(lifecycleService.onBeforeShutdown(event => {
			const attached = () => model.allAgents.filter(agent => terminalOf(agent, terminalService));
			if (event.reason === ShutdownReason.RELOAD || !attached().length) { return; }
			const confirm = async () => {
				const session = project.snapshot.session;
				// Request a fresh scan to catch a command started between monitor samples.
				// If the broker is unavailable, fall back to the last fresh, PID-matched report.
				const report = session && attached().some(a => a.state === 'idle')
					? await raceTimeout(engine.getCommands(session).catch(() => undefined), 2500) : undefined;
				const samples = (session === project.snapshot.session && report ? report : project.snapshot.inventory)?.samples;
				const busy = attached().filter(a => needsStopWarning(a, samples?.[a.name])).map(a => displayName(a.name));
				if (!busy.length) { return false; }
				const { confirmed } = await dialogService.confirm({
					type: 'warning',
					message: busy.length === 1 ? localize('busy.one', "{0} is still working.", busy[0]) : localize('busy.many', "{0} agents are still working: {1}.", busy.length, busy.join(', ')),
					detail: localize('busy.detail', "Closing interrupts agents and can stop their running commands. Continue Session restores their conversations. Check Needs You for interrupted tasks."),
					primaryButton: event.reason === ShutdownReason.QUIT ? localize('busy.quit', "Interrupt & Quit") : localize('busy.close', "Interrupt & Close"),
				});
				return !confirmed;
			};
			event.veto(confirm(), 'veto.elasticMessage');
		}));
	}
}
