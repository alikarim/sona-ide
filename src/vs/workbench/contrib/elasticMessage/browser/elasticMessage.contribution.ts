/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import { IProjectState, ProjectState } from './projectState.js';
import { HealthHistory, IHealthHistory } from './healthHistory.js';
import { autorun, observableValue } from '../../../../base/common/observable.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { activityWarningBadgeBackground, activityWarningBadgeForeground } from '../../../../platform/theme/common/colors/miscColors.js';
import { IColorTheme } from '../../../../platform/theme/common/themeService.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { WorkspaceFolderCountContext } from '../../../common/contextkeys.js';
import { CompositeBar } from '../../../browser/parts/compositeBar.js';
import { CompositeBarAction } from '../../../browser/parts/compositeBarActions.js';
import { navigationCounts } from './navigation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { ILocalizedString, localize, localize2 } from '../../../../nls.js';
import { Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ChatViewContainerId, ChatViewId } from '../../chat/browser/chat.js';
import { ChatAIDisabledSettingId } from '../../../../platform/chat/common/chatSettings.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { EditorGroupWatermark } from '../../../browser/parts/editor/editorGroupWatermark.js';
import { ViewPane } from '../../../browser/parts/views/viewPane.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { EditorExtensions } from '../../../common/editor.js';
import { Extensions, IViewContainersRegistry, IViewsRegistry, ViewContainerLocation } from '../../../common/views.js';
import { IActivityService, NumberBadge } from '../../../services/activity/common/activity.js';
import { IStatusbarEntryAccessor, IStatusbarService, StatusbarAlignment } from '../../../services/statusbar/browser/statusbar.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { AgentActivity, IAgentActivity } from './agentActivity.js';
import { AgentGoals, IAgentGoals } from './agentGoals.js';
import { AgentRoles, IAgentRoles } from './agentRoles.js';
import { AgentSessions, IAgentSessions } from './agentSessions.js';
import { AskBeforeAgentsStop, ContinueAgents, OneTerminalWhenNarrow, StartAgentAction, WorktreesAction } from './agentTerminals.js';
import { GroupChats, IGroupChats } from './groupChats.js';
import { DirectMessages, IDirectMessages } from './directMessages.js';
import { ChatAction, DirectChatView, RoomEditor, RoomInput } from './directChat.js';
import { ClientAccessAction } from './clientAccess.js';
import { SendMessageAction } from './sendMessage.js';
import { AgentsContainer } from './agentsContainer.js';
import { ConversationView, DecisionsView } from './conversationViews.js';
import { ElasticMessageModel, IElasticMessageModel } from './elasticMessageModel.js';
import { AgentsView, ConversationsView, NeedsYouView, OpenView } from './elasticMessageViews.js';
import { MeetingsAction, MeetingsEditor, MeetingsInput } from './meetingsEditor.js';
import { EventsAction, EventsEditor, EventsInput } from './eventsEditor.js';
import { IOrchestrator, Orchestrator } from './orchestrator.js';
import { IProjectEvents, ProjectEvents } from './projectEvents.js';
import { MonitorAction, MonitorEditor, MonitorInput } from './monitorEditor.js';
import { ReviewEditor, ReviewInput } from './reviewEditor.js';
import { CandidateEditor, CandidateInput, ModelsAction, ModelsEditor, ModelsInput, PreviewAction, PreviewEditor, PreviewInput } from './designEditor.js';
import { ModelChatEditor, ModelChatInput } from './modelChat.js';
import { InferenceAction, InferenceEditor, InferenceInput } from './inferenceEditor.js';
import { SpecsAction, SpecsEditor, SpecsInput } from './specsEditor.js';
import { GoalPlanningAction, GoalPlanningEditor, GoalPlanningInput } from './goalPlanningEditor.js';
import { PlanAction, PlanEditor, PlanInput } from './planEditor.js';
import { ProjectContextAction, ProjectContextEditor, ProjectContextInput } from './projectContextEditor.js';
import { RolesAction, RolesEditor, RolesInput } from './rolesEditor.js';
import { CaptureTeamAction, StartTeamAction, TeamsAction, TeamsEditor, TeamsInput } from './teamsEditor.js';
import { TasksAction, TasksEditor, TasksInput } from './tasksEditor.js';
import { ContinueSessionAction, NewSessionAction } from './sessionActions.js';
import { Welcome } from './welcome.js';

const CONTAINER = AgentsContainer.ID;
const DECISIONS = 'workbench.panel.elasticMessage.decisions';
const SHOWN = 'elasticMessage.shown';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerDefaultConfigurations([{
	overrides: {
		// Sona's agents are programs in terminals. The built-in assistant needs a service that Sona does not use.
		[ChatAIDisabledSettingId]: true,
		// Keep the full terminal area until the person opens Sona Chat.
		'workbench.secondarySideBar.defaultVisibility': 'hidden',
		// Upstream's welcome page introduces VS Code
		'workbench.startupEditor': 'none',
		// These ask servers on the internet about the files that a person opens, without being told to
		'json.schemaDownload.enable': false,
		'npm.fetchOnlinePackageInfo': false,
		'js/ts.tsserver.automaticTypeAcquisition.enabled': false,
		// A project that is opened begins with a new session. Continuing an earlier one starts its agents again.
		'terminal.integrated.persistentSessionReviveProcess': 'never',
		'window.restoreWindows': 'none',
		// Upstream restarts a terminal in which nobody has typed when an extension changes its environment: that ended agents that had just started
		'terminal.integrated.environmentChangesRelaunch': false,
	}
}]);

registerAction2(StartAgentAction);
registerAction2(WorktreesAction);
registerAction2(SendMessageAction);
registerAction2(ClientAccessAction);
registerAction2(ChatAction);
registerSingleton(IGroupChats, GroupChats, InstantiationType.Delayed);
registerSingleton(IDirectMessages, DirectMessages, InstantiationType.Delayed);
registerAction2(NewSessionAction);
registerAction2(ContinueSessionAction);
registerAction2(RolesAction);
registerAction2(GoalPlanningAction);
registerAction2(TeamsAction);
registerAction2(StartTeamAction);
registerAction2(CaptureTeamAction);
registerAction2(ProjectContextAction);
registerAction2(SpecsAction);
registerAction2(InferenceAction);
registerAction2(ModelsAction);
registerAction2(PreviewAction);
registerAction2(PlanAction);
registerAction2(TasksAction);
registerAction2(MonitorAction);
registerAction2(MeetingsAction);
registerAction2(EventsAction);
registerSingleton(IAgentSessions, AgentSessions, InstantiationType.Delayed);
registerSingleton(IAgentRoles, AgentRoles, InstantiationType.Delayed);
registerSingleton(IElasticMessageModel, ElasticMessageModel, InstantiationType.Delayed);
registerSingleton(IOrchestrator, Orchestrator, InstantiationType.Delayed);
registerSingleton(IProjectEvents, ProjectEvents, InstantiationType.Eager);
registerSingleton(IProjectState, ProjectState, InstantiationType.Delayed);
registerSingleton(IHealthHistory, HealthHistory, InstantiationType.Delayed);
registerSingleton(IAgentGoals, AgentGoals, InstantiationType.Eager);
registerSingleton(IAgentActivity, AgentActivity, InstantiationType.Eager);

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(EditorPaneDescriptor.create(ProjectContextEditor, ProjectContextEditor.ID, localize('projectContext', "Project Context")), [new SyncDescriptor(ProjectContextInput)]);
Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(EditorPaneDescriptor.create(SpecsEditor, SpecsEditor.ID, localize('specs', "Specs")), [new SyncDescriptor(SpecsInput)]);
Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(EditorPaneDescriptor.create(InferenceEditor, InferenceEditor.ID, localize('inference', "Models")), [new SyncDescriptor(InferenceInput)]);
Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(EditorPaneDescriptor.create(ModelChatEditor, ModelChatEditor.ID, localize('modelChat', "Model Chat")), [new SyncDescriptor(ModelChatInput)]);
Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(EditorPaneDescriptor.create(ModelsEditor, ModelsEditor.ID, localize('models', "Data Models")), [new SyncDescriptor(ModelsInput)]);
Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(EditorPaneDescriptor.create(PreviewEditor, PreviewEditor.ID, localize('preview', "Preview")), [new SyncDescriptor(PreviewInput)]);
Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(EditorPaneDescriptor.create(ReviewEditor, ReviewEditor.ID, localize('reviewChanges', "Review changes")), [new SyncDescriptor(ReviewInput)]);
Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(EditorPaneDescriptor.create(CandidateEditor, CandidateEditor.ID, localize('candidate', "Candidate")), [new SyncDescriptor(CandidateInput)]);
Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(EditorPaneDescriptor.create(GoalPlanningEditor, GoalPlanningEditor.ID, localize('goalPlanning', "Goal Planning")), [new SyncDescriptor(GoalPlanningInput)]);
Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(EditorPaneDescriptor.create(PlanEditor, PlanEditor.ID, localize('plan', "Plan")), [new SyncDescriptor(PlanInput)]);
Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(EditorPaneDescriptor.create(RolesEditor, RolesEditor.ID, localize('roles', "Roles")), [new SyncDescriptor(RolesInput)]);
Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(EditorPaneDescriptor.create(TeamsEditor, TeamsEditor.ID, localize('teams', "Teams")), [new SyncDescriptor(TeamsInput)]);
Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(EditorPaneDescriptor.create(TasksEditor, TasksEditor.ID, localize('tasks', "Tasks")), [new SyncDescriptor(TasksInput)]);
Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(EditorPaneDescriptor.create(MonitorEditor, MonitorEditor.ID, localize('monitor', "Monitor")), [new SyncDescriptor(MonitorInput)]);
Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(EditorPaneDescriptor.create(EventsEditor, EventsEditor.ID, localize('events', "Events")), [new SyncDescriptor(EventsInput)]);
Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(EditorPaneDescriptor.create(MeetingsEditor, MeetingsEditor.ID, localize('meetings', "Meetings")), [new SyncDescriptor(MeetingsInput)]);

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(EditorPaneDescriptor.create(RoomEditor, RoomEditor.ID, localize('room', "Direct messages")), [new SyncDescriptor(RoomInput)]);

const containers = Registry.as<IViewContainersRegistry>(Extensions.ViewContainersRegistry);
const views = Registry.as<IViewsRegistry>(Extensions.ViewsRegistry);

const hasProject = WorkspaceFolderCountContext.notEqualsTo(0);

// Reuse the default secondary sidebar. A second default loses to the first
// registered Chat, even in a build with the built-in assistant disabled.
const chatId = ChatViewContainerId;
const chatTitle = localize2('sonaChat', "Chat");
const chat = containers.get(chatId) ?? containers.registerViewContainer({
	id: chatId, title: chatTitle, icon: Codicon.commentDiscussion, order: -1, storageId: chatId,
	ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [chatId, { mergeViewWithContainerWhenSingleView: true }]),
}, ViewContainerLocation.AuxiliaryBar, { isDefault: true, doNotRegisterOpenCommand: true });
const assistant = views.getViews(chat).find(view => view.id === ChatViewId);
if (assistant) {
	views.deregisterViews([assistant], chat);
	views.registerViews([{ ...assistant, when: ContextKeyExpr.and(assistant.when, ContextKeyExpr.not('config.' + ChatAIDisabledSettingId)) }], chat);
}
views.registerViews([{
	id: DirectChatView.ID, name: localize2('directMessages', "Direct Messages"), singleViewPaneContainerTitle: chatTitle.value, order: -1, ctorDescriptor: new SyncDescriptor(DirectChatView),
	canToggleVisibility: false, canMoveView: true, containerIcon: Codicon.commentDiscussion
}], chat);

// Left: who is working?
const agents = containers.registerViewContainer({
	id: CONTAINER,
	hideIfEmpty: true,
	title: localize2('agentsContainer', "Agents"),
	icon: Codicon.agent,
	order: -1,
	ctorDescriptor: new SyncDescriptor(AgentsContainer),
	storageId: CONTAINER,
	openCommandActionDescriptor: { id: CONTAINER, mnemonicTitle: localize({ key: 'miAgents', comment: ['&& denotes a mnemonic'] }, "&&Agents"), order: 0 },
}, ViewContainerLocation.Sidebar);

views.registerViews([
	{ id: NeedsYouView.ID, name: localize2('needsYouView', "Needs You"), ctorDescriptor: new SyncDescriptor(NeedsYouView), order: 1, canToggleVisibility: false, canMoveView: true, containerIcon: Codicon.bell },
	{ id: AgentsView.ID, name: localize2('agentsView', "Agents"), ctorDescriptor: new SyncDescriptor(AgentsView), order: 2, canToggleVisibility: true, canMoveView: true, containerIcon: Codicon.agent },
	{ id: OpenView.ID, name: localize2('openView', "Open Requests"), ctorDescriptor: new SyncDescriptor(OpenView), order: 3, canToggleVisibility: true, canMoveView: true, containerIcon: Codicon.inbox },
	{ id: ConversationsView.ID, name: localize2('conversationsView', "Conversations"), ctorDescriptor: new SyncDescriptor(ConversationsView), order: 4, canToggleVisibility: true, canMoveView: true, containerIcon: Codicon.commentDiscussion },
].map(view => ({ ...view, when: hasProject })), agents);

// Below: what do they say to each other? In the panel, which a person can enlarge, move and hide.
function registerPanel(id: string, title: ILocalizedString, icon: ThemeIcon, order: number, view: typeof ConversationView | typeof DecisionsView): void {
	const container = containers.registerViewContainer({
		id,
		title,
		icon,
		order,
		ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [id, { mergeViewWithContainerWhenSingleView: true }]),
		storageId: id,
		hideIfEmpty: true,
	}, ViewContainerLocation.Panel);
	views.registerViews([{ id: view.ID, when: hasProject, name: title, ctorDescriptor: new SyncDescriptor<ViewPane>(view), canToggleVisibility: false, canMoveView: true, containerIcon: icon, openCommandActionDescriptor: { id: view.ID, order } }], container);
}
registerPanel('workbench.panel.elasticMessage.conversation', localize2('conversationPanel', "Conversation"), Codicon.commentDiscussion, -2, ConversationView);
registerPanel(DECISIONS, localize2('decisionsPanel', "Needs You"), Codicon.bell, -1, DecisionsView);

EditorGroupWatermark.content = (container, instantiationService) => instantiationService.createInstance(Welcome, container);

const counts = observableValue('sona.navigation', { tasks: 0, monitor: 0, decisions: 0 });

class AttentionBadge extends NumberBadge {
	override getColors(theme: IColorTheme) {
		return { badgeBackground: theme.getColor(activityWarningBadgeBackground), badgeForeground: theme.getColor(activityWarningBadgeForeground), badgeBorder: undefined };
	}
}

class NavigationAction extends CompositeBarAction {
	constructor(id: string, name: string, icon: ThemeIcon, key: keyof ReturnType<typeof navigationCounts> | undefined, describe: (n: number) => string, private readonly open: () => Promise<unknown>) {
		super({ id, name, classNames: ThemeIcon.asClassNameArray(icon), keybindingId: id });
		const Badge = key === 'tasks' ? NumberBadge : AttentionBadge;
		this._register(autorun(reader => {
			const count = key ? counts.read(reader)[key] : 0;
			this.activities = count ? [{ badge: new Badge(count, describe) }] : [];
		}));
	}

	override async run(): Promise<void> {
		await this.open();
	}
}

CompositeBar.shortcuts = services => {
	const workspace = services.invokeFunction(a => a.get(IWorkspaceContextService));
	const commands = services.invokeFunction(a => a.get(ICommandService));
	const open = (id: string) => commands.executeCommand('elasticMessage.' + id);
	const group = (id: string, title: string, icon: ThemeIcon) =>
		new NavigationAction('elasticMessage.' + id, title, icon, id === 'plan' ? 'tasks' : undefined,
			n => localize('nav.tasks.count', "Unfinished delegations: {0}", n), () => open(id));
	const roles = localize('nav.roles', "Roles");
	const models = localize('nav.inference', "Models");
	return {
		onDidChange: workspace.onDidChangeWorkspaceFolders,
		visible: id => (id === 'elasticMessage.roles' || id === 'elasticMessage.inference') === (workspace.getWorkspace().folders.length === 0),
		first: new NavigationAction('elasticMessage.roles', roles, Codicon.organization, undefined, () => '', () => open('roles')),
		after: CONTAINER,
		actions: [
			new NavigationAction('elasticMessage.inference', models, Codicon.chip, undefined, () => '', () => open('inference')),
			group('projectContext', localize('nav.project', "Project"), Codicon.library),
			group('specs', localize('nav.design', "Design"), Codicon.book),
			group('plan', localize('nav.plan', "Plan"), Codicon.typeHierarchy),
			group('events', localize('nav.automation', "Automation"), Codicon.calendar),
			new NavigationAction('elasticMessage.monitor', localize('nav.monitor', "Monitor"), Codicon.pulse, 'monitor',
				n => localize('nav.monitor.count', "Worth a look: {0}", n), () => open('monitor')),
		],
	};
};

/** What a person sees without opening anything. */
class ElasticMessageStatus extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.elasticMessage.status';

	private readonly badge = this._register(new MutableDisposable());
	private readonly panelBadge = this._register(new MutableDisposable());
	private readonly entry = this._register(new MutableDisposable<IStatusbarEntryAccessor>());

	constructor(
		@IElasticMessageModel private readonly model: IElasticMessageModel,
		@IActivityService private readonly activityService: IActivityService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IStatusbarService private readonly statusbarService: IStatusbarService,
		@IStorageService storageService: IStorageService,
		@IViewsService viewsService: IViewsService,
		// Made here, so that they watch from the beginning, and not from when a page first asks for them.
		@IProjectState project: IProjectState,
		@IAgentGoals _goals: IAgentGoals,
		@IProjectEvents _events: ProjectEvents,
		@IAgentActivity _activity: IAgentActivity,
	) {
		super();
		// A window that opens for the first time begins with the agents. After that it is as the person left it.
		// Upstream restores only its default view when a packaged program starts, so this one is remembered here.
		if (workspace.getWorkspace().folders.length && (storageService.isNew(StorageScope.WORKSPACE) || storageService.getBoolean(SHOWN, StorageScope.WORKSPACE, false))) {
			viewsService.openViewContainer(CONTAINER);
		}
		this._register(storageService.onWillSaveState(() => storageService.store(SHOWN, viewsService.isViewContainerVisible(CONTAINER), StorageScope.WORKSPACE, StorageTarget.MACHINE)));
		const updateCounts = () => counts.set(navigationCounts(model, _goals, project.snapshot.at, project.snapshot), undefined);
		this._register(_goals.onDidChange(updateCounts));
		this._register(project.onDidChange(updateCounts));
		this._register(workspace.onDidChangeWorkspaceFolders(() => { this.update(); updateCounts(); }));
		this._register(model.onDidChange(() => this.update()));
		updateCounts();
		this.update();
	}

	private update(): void {
		if (!this.workspace.getWorkspace().folders.length) {
			this.entry.clear();
			this.badge.clear();
			this.panelBadge.clear();
			return;
		}
		const waiting = this.model.needsYou.length;
		const running = this.model.state.agents.filter(agent => agent.state !== 'gone').length;
		const text = !this.model.state.connected ? localize('status.offline', "No Broker")
			: waiting ? localize('status.waiting', "{0} Running, Needs You: {1}", running, waiting)
				: localize('status.running', "{0} Running", running);
		const entry = {
			name: localize('status.name', "Agents"),
			text: `$(agent) ${text}`,
			ariaLabel: localize('status.aria', "Agents: {0}", text),
			tooltip: this.model.state.problem,
			command: waiting ? DecisionsView.ID + '.focus' : CONTAINER,
			kind: waiting ? 'warning' as const : undefined,
		};
		if (this.entry.value) {
			this.entry.value.update(entry);
		} else {
			this.entry.value = this.statusbarService.addEntry(entry, 'status.elasticMessage', StatusbarAlignment.LEFT, 100);
		}
		const badge = new NumberBadge(waiting, count => localize('badge', "{0} requests need you", count));
		this.badge.value = running ? this.activityService.showViewContainerActivity(CONTAINER, {
			badge: new NumberBadge(running, count => localize('nav.agents.count', "Running agents: {0}", count)),
		}) : undefined;
		this.panelBadge.value = waiting ? this.activityService.showViewContainerActivity(DECISIONS, { badge }) : undefined;
	}
}

registerWorkbenchContribution2(ElasticMessageStatus.ID, ElasticMessageStatus, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(OneTerminalWhenNarrow.ID, OneTerminalWhenNarrow, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(ContinueAgents.ID, ContinueAgents, WorkbenchPhase.AfterRestored);
registerWorkbenchContribution2(AskBeforeAgentsStop.ID, AskBeforeAgentsStop, WorkbenchPhase.AfterRestored);
