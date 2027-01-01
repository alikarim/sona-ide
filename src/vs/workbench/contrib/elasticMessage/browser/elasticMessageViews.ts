/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import './media/elasticMessage.css';
import { $, addDisposableListener, append, disposableWindowInterval, getWindow } from '../../../../base/browser/dom.js';
import { ActionBar } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { IListRenderer, IListVirtualDelegate } from '../../../../base/browser/ui/list/list.js';
import { Action } from '../../../../base/common/actions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { fromNow } from '../../../../base/common/date.js';
import { Emitter } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { WorkbenchList } from '../../../../platform/list/browser/listService.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IViewPaneOptions, ViewPane } from '../../../browser/parts/views/viewPane.js';
import { IViewDescriptorService } from '../../../common/views.js';
import { IAgentGoals } from './agentGoals.js';
import { openChat } from './directChat.js';
import { removeAgent, revealAgent, startAgent } from './agentTerminals.js';
import { IAgentRoles } from './agentRoles.js';
import { IAgentSessions, memberContext } from './agentSessions.js';
import { editGoal, refreshInstructions, roleUpdate } from './goalFields.js';
import { showConversation, showDecision } from './conversationViews.js';
import { IProjectState } from './projectState.js';
import { agentStateLabel, deliveryLabel, displayName, firstLine, hostLabel, kindLabel, stopLabel } from './elasticMessageModel.js';

interface IRow {
	readonly id: string;
	readonly icon: ThemeIcon;
	/** A class that colours the icon. The words beside it say the same. */
	readonly tone?: 'attention' | 'active' | 'busy' | 'quiet';
	readonly label: string;
	/** In a few words, at the right of the label. */
	readonly state?: string;
	readonly description: string;
	/** The person has to decide something about it. */
	readonly undecided?: boolean;
	readonly thread?: string;
	readonly request?: string;
	readonly agent?: string;
}

interface IRowTemplate {
	readonly row: HTMLElement;
	readonly icon: HTMLElement;
	readonly label: HTMLElement;
	readonly state: HTMLElement;
	readonly description: HTMLElement;
	readonly undecided: HTMLElement;
	readonly actions: ActionBar;
	/** What belongs to the row that is shown now. */
	readonly store: DisposableStore;
}

const UNDECIDED = localize('undecided', "Needs Your Decision");

class RowRenderer implements IListRenderer<IRow, IRowTemplate> {

	static readonly ID = 'row';
	readonly templateId = RowRenderer.ID;

	constructor(private readonly actionsOf: (row: IRow) => Action[]) { }

	renderTemplate(container: HTMLElement): IRowTemplate {
		const row = append(container, $('.em-row'));
		const icon = append(row, $('span'));
		const lines = append(row, $('.em-lines'));
		const first = append(lines, $('.em-first'));
		const label = append(first, $('.em-label'));
		const state = append(first, $('.em-state'));
		const second = append(lines, $('.em-first'));
		const description = append(second, $('.em-description'));
		const undecided = append(second, $(`span.em-undecided${ThemeIcon.asCSSSelector(Codicon.warning)}`, { title: UNDECIDED }));
		return { row, icon, label, state, description, undecided, actions: new ActionBar(append(row, $('.em-actions'))), store: new DisposableStore() };
	}

	renderElement(row: IRow, _index: number, template: IRowTemplate): void {
		template.icon.className = `${ThemeIcon.asClassName(row.icon)} ${row.tone ?? ''}`;
		template.label.textContent = row.label;
		template.label.title = row.label;
		template.state.textContent = row.state ?? '';
		template.description.textContent = row.description;
		template.description.title = row.description;
		template.undecided.style.display = row.undecided ? '' : 'none';
		template.store.clear();
		template.actions.clear();
		for (const action of this.actionsOf(row)) {
			template.store.add(action);
			if (action.class) {
				template.actions.push(action, { icon: true, label: false });
			}
		}
	}

	disposeElement(_row: IRow, _index: number, template: IRowTemplate): void {
		template.actions.clear();
		template.store.clear();
	}

	disposeTemplate(template: IRowTemplate): void {
		template.actions.dispose();
		template.store.dispose();
	}
}

class RowDelegate implements IListVirtualDelegate<IRow> {
	getHeight(): number { return 44; }
	hasDynamicHeight(): boolean { return true; }
	getTemplateId(): string { return RowRenderer.ID; }
}

export abstract class ElasticMessageView extends ViewPane {

	private list: WorkbenchList<IRow> | undefined;
	private empty: HTMLElement | undefined;
	private rows: readonly IRow[] = [];

	private readonly _onDidChangeContentHeight = this._register(new Emitter<void>());
	readonly onDidChangeContentHeight = this._onDidChangeContentHeight.event;

	constructor(
		options: IViewPaneOptions,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IOpenerService openerService: IOpenerService,
		@IThemeService themeService: IThemeService,
		@IHoverService hoverService: IHoverService,
		@IProjectState protected readonly project: IProjectState,
		@IAgentGoals protected readonly goals: IAgentGoals,
	) {
		super(options, keybindingService, contextMenuService, configurationService, contextKeyService, viewDescriptorService, instantiationService, openerService, themeService, hoverService);
	}

	protected get model() { return this.project.model; }
	protected abstract getRows(): IRow[];
	/** Takes the room that the others leave. */
	get takesRest(): boolean { return false; }
	/** Without rows only its title stays. */
	protected get collapsesWhenEmpty(): boolean { return true; }
	protected renderEmpty(_container: HTMLElement): void { }
	/** What a person can do with a row, by right-clicking it. Those with an icon also stand in the row. */
	protected getRowActions(_row: IRow): Action[] { return []; }

	/** The height that shows everything. */
	get contentHeight(): number {
		return this.rows.length ? this.list?.contentHeight ?? this.rows.length * 44 : this.empty?.offsetHeight ?? 0;
	}

	override render(): void {
		super.render();
		// Also while it is collapsed: the count in the title goes on, and the first row opens it.
		this._register(this.model.onDidChange(() => this.update()));
		this._register(this.goals.onDidChange(() => this.update()));
		this._register(disposableWindowInterval(getWindow(this.element), () => this.update(), 30_000)); // "5 mins ago" goes on
		if (this.collapsesWhenEmpty) {
			this.setExpanded(false);
		}
		this.update();
	}

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);
		container.classList.add('elastic-message-view');
		this.empty = append(container, $('.em-empty'));
		this.renderEmpty(this.empty);
		const list = this.list = this._register(this.instantiationService.createInstance(WorkbenchList<IRow>, this.id, append(container, $('.em-list')), new RowDelegate(), [new RowRenderer(row => this.getRowActions(row))], {
			multipleSelectionSupport: false,
			supportDynamicHeights: true,
			identityProvider: { getId: (row: IRow) => row.id },
			keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: (row: IRow) => row.label },
			accessibilityProvider: {
				getAriaLabel: (row: IRow) => [row.label, row.state, row.description, row.undecided && UNDECIDED].filter(Boolean).join(', '),
				getWidgetAriaLabel: () => this.title,
			},
		}));
		this._register(list.onDidOpen(event => {
			const { thread, request, agent } = event.element ?? {};
			const preserveFocus = !!event.editorOptions.preserveFocus;
			if (agent) {
				this.instantiationService.invokeFunction(revealAgent, agent);
			} else if (request) {
				this.instantiationService.invokeFunction(showDecision, request, preserveFocus);
			} else if (thread) {
				this.instantiationService.invokeFunction(showConversation, thread, preserveFocus);
			}
		}));
		this._register(list.onContextMenu(({ element, anchor }) => {
			const actions = element ? this.getRowActions(element) : [];
			if (actions.length) {
				this.contextMenuService.showContextMenu({ getAnchor: () => anchor, getActions: () => actions, onHide: () => actions.forEach(action => action.dispose()) });
			}
		}));
		this._register(list.onDidChangeContentHeight(() => this._onDidChangeContentHeight.fire()));
		this.showRows();
	}

	protected update(): void {
		const rows = this.project.snapshot.state.connected ? this.getRows() : [];
		// Replacing equal rows would lose the focus once a second.
		if (JSON.stringify(rows) === JSON.stringify(this.rows)) {
			return;
		}
		const had = this.rows.length;
		this.rows = rows;
		this.updateTitleDescription(rows.length ? String(rows.length) : undefined);
		this.showRows();
		// A person's own choice stays until it becomes empty or stops being so.
		if (this.collapsesWhenEmpty && !had !== !rows.length) {
			this.setExpanded(!!rows.length);
		}
		this._onDidChangeContentHeight.fire();
	}

	private showRows(): void {
		if (!this.list || !this.empty) {
			return;
		}
		const focused = this.list.getFocusedElements()[0]?.id;
		const selected = this.list.getSelectedElements()[0]?.id;
		this.empty.style.display = this.rows.length ? 'none' : '';
		this.list.splice(0, this.list.length, this.rows);
		const at = (id: string | undefined) => this.rows.flatMap((row, index) => row.id === id ? [index] : []);
		this.list.setFocus(at(focused));
		this.list.setSelection(at(selected));
	}

	protected override layoutBody(height: number, width: number): void {
		super.layoutBody(height, width);
		this.list?.layout(height, width);
	}

	override focus(): void {
		super.focus();
		this.list?.domFocus();
	}
}

const between = (from: string, to: string) => localize('between', "{0} → {1}", displayName(from), displayName(to));

export class NeedsYouView extends ElasticMessageView {

	static readonly ID = 'workbench.view.elasticMessage.needsYou';

	protected getRows(): IRow[] {
		return this.model.needsYou.map(request => ({ id: request.id, icon: Codicon.warning, tone: 'attention', label: firstLine(request.parts), description: `${stopLabel(request)} · ${displayName(request.to)}`, request: request.id }));
	}
}

export class AgentsView extends ElasticMessageView {

	static readonly ID = 'workbench.view.elasticMessage.agents';
	protected override get collapsesWhenEmpty(): boolean { return false; }

	private changes = new Map<string, string>();

	override render(): void {
		super.render();
		const { roles, sessions } = this.instantiationService.invokeFunction(a => ({ roles: a.get(IAgentRoles), sessions: a.get(IAgentSessions) }));
		let generation = 0;
		let agents = sessions.record?.agents;
		const check = async () => {
			const ticket = ++generation;
			agents = sessions.record?.agents;
			const assigned = agents?.filter(a => a.work?.roleId && !sessions.record?.removed.includes(a.name)) ?? [];
			const updates = new Map<string, string>();
			if (assigned.length) {
				const templates = await roles.all().catch(() => undefined);
				const contexts = new Map<string, Promise<string>>();
				await Promise.all(assigned.map(async a => {
					try {
						if (!templates) { throw new Error(); }
						if (!contexts.has(a.folder)) { contexts.set(a.folder, roles.context(a.folder)); }
						if (roleUpdate(a.work!, templates, await contexts.get(a.folder)!, memberContext(sessions.record, a.name))) {
							updates.set(a.name, localize('role.different', "Instructions differ"));
						}
					} catch {
						updates.set(a.name, localize('role.problem', "Check role and context"));
					}
				}));
			}
			if (generation === ticket && !this._store.isDisposed) {
				this.changes = updates;
				this.update();
			}
		};
		this._register(roles.onDidChange(check));
		this._register(roles.onDidChangeContext(check));
		this._register(sessions.onDidChange(() => { this.changes.clear(); check(); }));
		const assignments = () => { if (agents !== sessions.record?.agents) { check(); } };
		this._register(this.goals.onDidChange(assignments));
		this._register(this.model.onDidChange(assignments));
		this._register(addDisposableListener(getWindow(this.element), 'focus', check));
		check();
	}

	protected override renderEmpty(container: HTMLElement): void {
		const text = append(container, $('p'));
		const update = () => text.textContent = this.project.snapshot.state.connected ? localize('agents.empty', "No agent works in this session yet.") : this.project.snapshot.state.problem ?? localize('connecting', "Connecting to the Elastic Message broker…");
		this._register(this.model.onDidChange(update));
		update();
		const button = this._register(new Button(container, { ...defaultButtonStyles, title: true }));
		button.label = localize('startAgent', "Start Agent");
		this._register(button.onDidClick(() => this.instantiationService.invokeFunction(startAgent, {})));
	}

	protected getRows(): IRow[] {
		const rank = (state: string) => ['blocked', 'working', 'starting', 'idle', 'gone'].indexOf(state);
		// All are of this window's projects; which one matters only if there are several.
		const several = new Set(this.project.snapshot.state.agents.map(agent => agent.project)).size > 1;
		return [...this.project.snapshot.state.agents].sort((a, b) => rank(a.state) - rank(b.state) || a.name.localeCompare(b.name)).map(agent => {
			const owes = this.model.owedBy(agent.name).length;
			const work = this.goals.workOf(agent.name);
			const stopped = this.goals.hasStopped(agent.name);
			return {
				id: agent.name,
				...agentIcon(agent.state),
				...stopped ? { tone: 'attention' as const } : {},
				label: displayName(agent.name),
				state: stopped ? localize('agent.stopped', "Stopped, Goal Open") : agentStateLabel(agent.state),
				description: [
					this.changes.get(agent.name),
					hostLabel(agent.host),
					owes === 1 ? localize('agent.owesOne', "1 Open Request") : owes ? localize('agent.owes', "{0} Open Requests", owes) : '',
					work?.objective ? work.reached ? localize('agent.reached', "Reached: {0}", work.objective) : work.objective : work?.role ?? '',
					several ? agent.project.split('/').at(-1)! : '',
				].filter(Boolean).join(' · '),
				undecided: this.model.needsYou.some(request => request.to === agent.name),
				agent: agent.name,
			};
		});
	}

	protected override getRowActions({ agent }: IRow): Action[] {
		if (!agent) {
			return [];
		}
		const state = this.project.snapshot.state.agents.find(other => other.name === agent)?.state ?? 'gone';
		const running = state !== 'gone';
		const work = this.goals.workOf(agent);
		return [
			new Action('elasticMessage.showAgent', running ? localize('showAgent', "Show") : localize('startAgain', "Start Again..."), undefined, true, () => this.instantiationService.invokeFunction(revealAgent, agent)),
			new Action('elasticMessage.messageAgent', localize('messageAgent', "Message..."), undefined, true, () => this.instantiationService.invokeFunction(openChat, agent)),
			...this.changes.has(agent) ? [new Action('elasticMessage.refreshInstructions', localize('agent.refresh', "Refresh Brief..."), undefined, true, () => this.instantiationService.invokeFunction(refreshInstructions, agent))] : [],
			new Action('elasticMessage.goal', localize('goal', "Goal..."), undefined, true, () => this.instantiationService.invokeFunction(editGoal, agent)),
			...work?.objective ? [new Action('elasticMessage.goalReached', work.reached ? localize('goalOpen', "Goal Not Reached") : localize('goalReached', "Goal Reached"), undefined, true, () => this.goals.setReached(agent, !work.reached))] : [],
			...work?.objective && !work.reached && state === 'idle' ? [new Action('elasticMessage.remind', localize('remindNow', "Remind Now"), undefined, true, () => this.goals.remind(agent))] : [],
			new Action('elasticMessage.removeAgent', running ? localize('stopAndRemove', "Stop and Remove...") : localize('removeAgent', "Remove"), ThemeIcon.asClassName(Codicon.close), true, () => this.instantiationService.invokeFunction(removeAgent, agent)),
		];
	}
}

/** Each state differs in its shape and its words too, not only in its colour. */
export function agentIcon(state: string): Pick<IRow, 'icon' | 'tone'> {
	switch (state) {
		case 'starting': return { icon: ThemeIcon.modify(Codicon.loading, 'spin'), tone: 'busy' };
		case 'working': return { icon: Codicon.circleFilled, tone: 'active' };
		case 'blocked': return { icon: Codicon.debugPause, tone: 'attention' };
		case 'gone': return { icon: Codicon.debugDisconnect, tone: 'quiet' };
		default: return { icon: Codicon.circleOutline };
	}
}

export class OpenView extends ElasticMessageView {

	static readonly ID = 'workbench.view.elasticMessage.open';

	protected getRows(): IRow[] {
		return this.model.open.map(request => {
			const waits = this.project.snapshot.state.requests.find(other => other.id === request.waits_for);
			return {
				id: request.id,
				icon: request.kind === 'task' ? Codicon.tasklist : Codicon.question,
				label: firstLine(request.parts),
				description: [
					between(request.from, request.to),
					waits ? localize('open.waits', "waits for {0}", displayName(waits.to)) : deliveryLabel(request),
					fromNow(request.history[0].at * 1000, true),
				].filter(Boolean).join(' · '),
				thread: request.thread,
			};
		});
	}
}

export class ConversationsView extends ElasticMessageView {

	static readonly ID = 'workbench.view.elasticMessage.conversations';
	override get takesRest(): boolean { return true; }

	protected getRows(): IRow[] {
		const requests = new Map(this.project.snapshot.state.requests.map(request => [request.id, request]));
		return this.model.threads.map(thread => {
			const last = thread.messages.at(-1)!;
			const request = requests.get(last.id);
			return { id: thread.id, icon: Codicon.commentDiscussion, label: firstLine(thread.messages[0].parts), description: localize('conversation.last', "{0}: {1} · {2}", displayName(last.from), request ? deliveryLabel(request) : kindLabel(last.kind), fromNow(new Date(last.created_at), true)), thread: thread.id };
		});
	}
}
