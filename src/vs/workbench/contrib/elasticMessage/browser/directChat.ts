// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import './media/directChat.css';
import { $, addDisposableListener, append, clearNode, Dimension, getWindow } from '../../../../base/browser/dom.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2 } from '../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { participant } from '../../../../platform/elasticMessage/common/clientAccess.js';
import { IEmMessage } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IViewPaneOptions, ViewPane } from '../../../browser/parts/views/viewPane.js';
import { IEditorOpenContext, IUntypedEditorInput } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IViewDescriptorService } from '../../../common/views.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { revealAgent } from './agentTerminals.js';
import { manageAccess } from './clientAccess.js';
import { showDecision } from './conversationViews.js';
import { DirectMessages, DirectProject, IDirectMessages, Room, roomKey } from './directMessages.js';
import { GroupChats, IGroupChats } from './groupChats.js';
import { createGroup, GroupPane } from './groupPane.js';
import { Group } from './groupTurns.js';
import { peerText } from './peerText.js';
import { agentStateLabel, displayName, firstLine, kindLabel } from './elasticMessageModel.js';
import { PageInput } from './pages.js';

export class ChatAction extends Action2 {
	constructor() {
		super({ id: 'elasticMessage.chat', category: localize2('agents', "Agents"), title: localize2('agentsChat', "Chat"), f1: true });
	}
	async run(accessor: ServicesAccessor): Promise<void> { await openChat(accessor); }
}

export async function openChat(accessor: ServicesAccessor, agent?: string): Promise<void> {
	const view = await accessor.get(IViewsService).openView<DirectChatView>(DirectChatView.ID, true);
	if (agent) { await view?.select(agent); }
}

function roomOf(p: DirectProject, agent: string): Room {
	return { session: p.session, project: p.project, name: p.name, agent };
}

function stateLabel(state: string): string {
	return state === 'gone' ? 'Offline' : agentStateLabel(state);
}

function groupRoom(g: Group): Room {
	return { session: g.session, project: g.project, name: 'sona', agent: '#' + g.id };
}

class Controls extends DisposableStore {
	constructor(private readonly notify: INotificationService) { super(); }

	button(label: string, run: () => unknown, icon?: ThemeIcon): HTMLButtonElement {
		const button = $<HTMLButtonElement>('button', { type: 'button', title: label, 'aria-label': label });
		if (icon) {
			button.classList.add('dm-icon', ...ThemeIcon.asClassNameArray(icon));
		} else { button.textContent = label; }
		this.add(addDisposableListener(button, 'click', async () => {
			try { await run(); }
			catch (error) { this.notify.error(String(error)); }
		}));
		return button;
	}
}

async function chooseName(accessor: ServicesAccessor, scope: DirectProject): Promise<void> {
	const chat = accessor.get(IDirectMessages);
	const name = await accessor.get(IQuickInputService).input({
		value: scope.name, prompt: 'Your messaging participant for ' + scope.project,
		validateInput: async value => !participant(value) ? 'Use 1–32 lowercase letters, digits or hyphens, starting with a letter. User and broker are reserved.' :
			chat.model.allAgents.some(a => a.name === value) ? 'This name already belongs to a worker.' : undefined
	});
	if (name) { await chat.choose(scope, name); }
}

export class DirectChatView extends ViewPane {
	static readonly ID = 'workbench.view.sona.directMessages';
	private root!: HTMLElement;
	private readonly pane = this._register(new MutableDisposable<ThreadPane | GroupPane>());
	private readonly list = this._register(new DisposableStore());
	private previous = 0;
	private contacts?: HTMLElement;
	private previousContact?: HTMLButtonElement;
	private last?: string;
	private selected?: Room;

	constructor(options: IViewPaneOptions,
		@IKeybindingService keys: IKeybindingService,
		@IContextMenuService menus: IContextMenuService,
		@IConfigurationService config: IConfigurationService,
		@IContextKeyService context: IContextKeyService,
		@IViewDescriptorService views: IViewDescriptorService,
		@IInstantiationService instantiation: IInstantiationService,
		@IOpenerService opener: IOpenerService,
		@IThemeService theme: IThemeService,
		@IHoverService hover: IHoverService,
		@IGroupChats private readonly groups: GroupChats,
		@IQuickInputService private readonly quick: IQuickInputService,
		@IDirectMessages private readonly chat: DirectMessages,
		@INotificationService private readonly notify: INotificationService,
	) {
		super(options, keys, menus, config, context, views, instantiation, opener, theme, hover);
	}

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);
		this.root = append(container, $('.sona-dm', { tabIndex: -1 }));
		this._register(this.groups.onDidChange(() => {
			if (!this.selected) { this.showList(); }
			else if (this.selected.agent.startsWith('#') && !this.groups.find(this.selected.agent.slice(1))) { this.back(); }
		}));
		this._register(this.chat.onDidChange(() => {
			if (!this.selected) { this.showList(); }
			else if (!this.chat.project(this.selected)) { this.back(); }
		}));
		this._register(this.onDidChangeBodyVisibility(visible => { if (visible) { this.chat.refresh(); } }));
		this.showList();
	}

	protected override layoutBody(height: number, width: number): void {
		super.layoutBody(height, width);
		this.root.style.height = height + 'px';
	}

	override focus(): void {
		super.focus();
		if (this.pane.value) { this.pane.value.focus(); }
		else { this.root.focus(); }
	}

	async select(agent: string): Promise<void> {
		await this.chat.refresh();
		const project = this.chat.projects.find(p => this.chat.agents(p).some(a => a.name === agent));
		if (project) { this.open(roomOf(project, agent)); }
		else { this.back(); }
	}

	private back(): void {
		this.pane.clear();
		this.selected = undefined;
		this.showList();
		this.previousContact?.focus({ preventScroll: true });
	}

	openGroup(g: Group): void {
		if (this.groups.scope(g)) { this.open(groupRoom(g), g); }
	}

	private open(room: Room, group?: Group): void {
		this.selected = room;
		this.last = roomKey(room);
		this.previous = this.contacts?.scrollTop ?? this.previous;
		this.contacts = this.previousContact = undefined;
		this.list.clear();
		this.pane.clear();
		clearNode(this.root);
		this.pane.value = group ? this.instantiationService.createInstance(GroupPane, this.root, group, () => this.back(),
			() => this.instantiationService.invokeFunction(a => a.get(IEditorService).openEditor(new RoomInput(room, group.title), { pinned: true, revealIfOpened: true })))
			: this.instantiationService.createInstance(ThreadPane, this.root, room, () => this.back());
		this.pane.value.focus();
	}

	private showList(): void {
		const old = this.contacts;
		this.previousContact = undefined;
		const offset = old?.scrollTop ?? this.previous;
		const active = this.root.ownerDocument.activeElement;
		const focused = old?.contains(active) ? active?.getAttribute('aria-label') : undefined;
		this.list.clear();
		clearNode(this.root);
		const actions = this.list.add(new Controls(this.notify));
		const list = this.contacts = append(this.root, $('.dm-list'));
		append(list, $('h3', undefined, 'Conversations'));
		const { state } = this.chat.model;
		if (this.chat.problem || state.problem) { append(list, $('p.dm-info', undefined, this.chat.problem || state.problem || '')); }
		for (const project of this.chat.projects) {
			const choose = actions.button('As ' + project.name, () => this.instantiationService.invokeFunction(chooseName, project));
			choose.title = 'Change participant';
			const label = project.project.split('/').at(-1) || project.project;
			append(list, $('.dm-project', undefined, $('strong', { title: project.project }, label), choose));
			const agents = this.chat.agents(project);
			if (!agents.length) { append(list, $('p.dm-info', undefined, state.connected ? 'Start an agent to begin a conversation.' : 'Connecting to the broker…')); }
			if (project.name === 'sona') {
				const create = actions.button('New group…', async () => {
					const group = await createGroup(this.groups, project, this.quick);
					if (group) { this.openGroup(group); }
				});
				create.disabled = !agents.length || !this.chat.trusted;
				append(list, $('.dm-line.group-heading', undefined, $('strong', undefined, 'Groups'), create));
				for (const g of this.groups.list(project)) {
					const button = actions.button('Open group ' + g.title, () => this.openGroup(g));
					button.className = 'dm-contact';
					button.replaceChildren($('.dm-line', undefined, $('strong', undefined, g.title), $('span.dm-muted', undefined, g.members.length + ' members')),
						$('.dm-preview', undefined, g.draft ? 'Draft · ' + g.draft : g.posts.at(-1)?.text || g.members.join(', ')));
					const unread = g.posts.filter(p => !p.seen).length;
					if (unread) { append(button, $('span.dm-unread', { 'aria-label': unread + ' unread' }, String(unread))); }
					if (this.last === roomKey(groupRoom(g))) {
						this.previousContact = button;
						button.setAttribute('aria-current', 'true');
					}
					append(list, button);
					if (button.getAttribute('aria-label') === focused) { button.focus({ preventScroll: true }); }
				}
			} else { append(list, $('p.dm-info', undefined, 'Switch to sona for groups and meetings.')); }
			append(list, $('.group-heading', undefined, 'Direct messages'));
			for (const agent of agents) {
				const room = roomOf(project, agent.name);
				const thread = this.chat.thread(room);
				const unread = thread.filter(m => m.from !== room.name && this.chat.state(room).unread(m.seq)).length;
				const button = actions.button('Message ' + agent.name, () => this.open(room));
				button.className = 'dm-contact';
				if (this.last === roomKey(room)) {
					this.previousContact = button;
					button.setAttribute('aria-current', 'true');
				}
				const draft = this.chat.state(room).draft.text;
				const preview = draft ? 'Draft · ' + draft : thread.length ? firstLine(thread.at(-1)!.parts) : 'Start a conversation';
				button.replaceChildren($('span.dm-line', undefined, $('span.dm-dot', { 'data-state': agent.state }), $('strong', undefined, displayName(agent.name)),
					$('span.dm-muted', undefined, stateLabel(agent.state))), $('span.dm-preview', undefined, preview));
				if (unread) {
					append(button, $('span.dm-unread', { 'aria-label': unread + ' unread' }, String(unread)));
					button.setAttribute('aria-label', 'Message ' + agent.name + ', ' + unread + ' unread');
				}
				append(list, button);
				if (button.getAttribute('aria-label') === focused) { button.focus({ preventScroll: true }); }
			}
		}
		list.scrollTop = offset;
	}
}

export class RoomInput extends PageInput {
	override get typeId(): string { return 'sona.input.directRoom'; }
	override get resource(): URI { return URI.from({ scheme: 'sona-room', path: '/' + this.room.agent, query: roomKey(this.room) }); }
	override getName(): string { return 'Chat · ' + (this.groupTitle ?? displayName(this.room.agent)); }
	override getDescription(): string { return this.room.name + ' · ' + this.room.project; }
	override getIcon() { return Codicon.commentDiscussion; }
	override matches(other: EditorInput | IUntypedEditorInput): boolean { return other instanceof RoomInput && roomKey(this.room) === roomKey(other.room); }
	constructor(readonly room: Room, readonly groupTitle?: string) { super(); }
}

export class RoomEditor extends EditorPane {
	static readonly ID = 'sona.editor.directRoom';
	private root!: HTMLElement;
	private readonly pane = this._register(new MutableDisposable<ThreadPane | GroupPane>());
	constructor(group: IEditorGroup,
		@ITelemetryService telemetry: ITelemetryService,
		@IThemeService theme: IThemeService,
		@IStorageService storage: IStorageService,
		@IInstantiationService private readonly services: IInstantiationService,
	) { super(RoomEditor.ID, group, telemetry, theme, storage); }
	protected createEditor(parent: HTMLElement): void { this.root = append(parent, $('.sona-dm.dm-expanded')); }
	layout(size: Dimension): void { this.root.style.height = size.height + 'px'; }
	override focus(): void { super.focus(); this.pane.value?.focus(); }
	override clearInput(): void {
		this.pane.clear();
		clearNode(this.root);
		super.clearInput();
	}
	override async setInput(input: RoomInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (token.isCancellationRequested || this.input !== input) { return; }
		this.pane.clear();
		clearNode(this.root);
		if (input.groupTitle) {
			const group = this.services.invokeFunction(a => a.get(IGroupChats).find(input.room.agent.slice(1)));
			if (!group || roomKey(groupRoom(group)) !== roomKey(input.room)) { this.root.textContent = 'Group unavailable in this session.'; return; }
			this.pane.value = this.services.createInstance(GroupPane, this.root, group, undefined, undefined);
		} else { this.pane.value = this.services.createInstance(ThreadPane, this.root, input.room, undefined); }
	}
}

/** The same controls back both surfaces. Peer text has no actions. */
class ThreadPane extends Disposable {
	private readonly body = $('.dm-room', { tabIndex: -1 });
	private readonly messages = $('.dm-log', { role: 'log', 'aria-label': 'Direct messages' });
	private readonly subtitle = $('.dm-muted');
	private readonly jump: HTMLButtonElement;
	private readonly access = $('.dm-access');
	private readonly open = $('.dm-questions');
	private readonly feedback = $('.dm-feedback', { role: 'status' });
	private readonly compose = $('.dm-compose');
	private readonly text = $<HTMLTextAreaElement>('textarea', { rows: 3, maxLength: 4000, 'aria-label': 'Message text' });
	private readonly reply = $('.dm-reply');
	private readonly ask: HTMLButtonElement;
	private readonly note: HTMLButtonElement;
	private readonly submit: HTMLButtonElement;
	private readonly actions: Controls;
	private readonly header: Controls;
	private readonly history: Controls;
	private readonly footer: Controls;
	private readonly hint = $('.dm-hint');
	private readonly count = $('.dm-count');
	private readonly visible: IntersectionObserver;
	private readonly rows = new Map<string, HTMLElement>();
	private logKey?: string;
	private raw = false;
	private accessKey?: string;
	private questionsKey?: string;
	private frame = 0;
	private working = false;

	constructor(parent: HTMLElement, private readonly room: Room, back: (() => void) | undefined,
		@IDirectMessages private readonly chat: DirectMessages,
		@IInstantiationService private readonly services: IInstantiationService,
		@IEditorService editors: IEditorService,
		@INotificationService private readonly notify: INotificationService,
		@IDialogService private readonly dialogs: IDialogService,
	) {
		super();
		this.actions = this._register(new Controls(notify));
		this.header = this._register(new Controls(notify));
		this.history = this._register(new Controls(notify));
		this.footer = this._register(new Controls(notify));
		append(parent, this.body);
		const bar = append(this.body, $('.dm-bar'));
		if (back) { append(bar, this.actions.button('Back to conversations', back, Codicon.arrowLeft)); }
		append(bar, $('.dm-title', { title: room.agent + ' · ' + room.project }, $('strong', undefined, displayName(room.agent)), this.subtitle));
		const source = append(bar, this.actions.button('Raw text', () => {
			this.raw = !this.raw;
			source.setAttribute('aria-pressed', String(this.raw));
			this.update();
		}, Codicon.code));
		source.setAttribute('aria-pressed', 'false');
		this.jump = append(bar, this.actions.button('Show live agent', () => {
			const agent = this.chat.agent(this.room);
			return agent && agent.state !== 'gone' ? services.invokeFunction(revealAgent, agent.name) : undefined;
		}, Codicon.terminal));
		if (back) {
			append(bar, this.actions.button('Expand chat in editor', () => editors.openEditor(new RoomInput(room), { pinned: true, revealIfOpened: true }), Codicon.screenFull));
		}
		this.body.append(this.access, this.messages, this.open, this.feedback, this.compose);
		const mode = append(this.compose, $('.dm-mode', { role: 'group', 'aria-label': 'Message type' }));
		this.ask = append(mode, this.actions.button('Question', () => this.changeKind('ask')));
		this.note = append(mode, this.actions.button('Note', () => this.changeKind('inform')));
		append(mode, this.count);
		this.submit = this.actions.button('Send', () => this.send());
		this.submit.className = 'dm-primary';
		this.submit.title = 'Send (⌘/Ctrl+Enter)';
		this.compose.append(this.reply, this.text, $('.dm-controls', undefined, this.hint, this.submit));
		this._register(addDisposableListener(this.text, 'input', () => chat.edit(room, { text: this.text.value })));
		this._register(addDisposableListener(this.text, 'keydown', event => {
			if (event.key === 'Enter' && !event.isComposing && (event.ctrlKey || event.metaKey)) {
				event.preventDefault();
				event.stopPropagation();
				if (!event.repeat && !this.submit.disabled) { this.submit.click(); }
			}
		}));
		const win = getWindow(parent);
		this.visible = new win.IntersectionObserver(() => this.measure(), { root: this.messages });
		this._register({ dispose: () => { this.visible.disconnect(); win.cancelAnimationFrame(this.frame); } });
		this._register(addDisposableListener(this.body, 'focusin', () => this.measure()));
		this._register(addDisposableListener(win, 'focus', () => this.measure()));
		this._register(addDisposableListener(this.messages, 'scroll', () => this.measure()));
		this._register(chat.onDidChange(() => this.update()));
		this.update();
	}

	focus(): void {
		if (this.compose.hidden || this.text.disabled) { this.body.focus(); }
		else { this.text.focus(); }
		this.measure();
	}

	private changeKind(kind: 'ask' | 'inform'): void {
		this.chat.edit(this.room, { kind });
		this.text.focus();
	}

	private async send(): Promise<void> {
		if (this.submit.disabled) { return; }
		await this.chat.send(this.room);
		if (!this._store.isDisposed && !this.chat.state(this.room).pending) { this.text.focus(); }
	}

	private measure(): void {
		if (this.frame || this._store.isDisposed) { return; }
		this.frame = getWindow(this.body).requestAnimationFrame(() => {
			this.frame = 0;
			const doc = this.body.ownerDocument;
			if (!doc.hasFocus() || !this.body.contains(doc.activeElement) || !this.messages.clientHeight) { return; }
			const bounds = this.messages.getBoundingClientRect();
			const hits: number[] = [];
			for (const row of this.rows.values()) {
				if (!row.dataset.incoming) { continue; }
				const rect = row.getBoundingClientRect();
				const top = Math.max(bounds.top, rect.top);
				const bottom = Math.min(bounds.bottom, rect.bottom);
				if (bottom - top < Math.min(24, rect.height) || rect.height === 0) { continue; }
				if (row.contains(doc.elementFromPoint(rect.left + rect.width / 2, (top + bottom) / 2))) {
					hits.push(Number(row.dataset.incoming));
				}
			}
			if (hits.length) { this.chat.read(this.room, hits); }
		});
	}

	private async manage(connect: boolean): Promise<void> {
		const scope = this.chat.project(this.room);
		if (!scope || this.working) { return; }
		this.working = true;
		this.update();
		try {
			await this.services.invokeFunction(manageAccess, scope, connect);
			await this.chat.refresh();
		} finally {
			this.working = false;
			if (!this._store.isDisposed) { this.update(); }
		}
	}

	private update(): void {
		const scope = this.chat.project(this.room);
		const agent = this.chat.agent(this.room);
		const state = this.chat.state(this.room);
		const collision = this.chat.model.allAgents.some(a => a.name === this.room.name);
		const connected = this.chat.model.state.connected;
		const allowed = !!scope && !!agent && this.chat.trusted && !collision && connected && scope.access.state === 'open';
		this.jump.disabled = !agent || agent.state === 'gone';
		this.subtitle.textContent = agent ? stateLabel(agent.state) + ' · ' + this.room.project.split('/').at(-1) : 'Unavailable';
		const key = JSON.stringify([scope?.access.state, !!agent, collision, this.chat.trusted, connected, this.working]);
		if (key !== this.accessKey) {
			this.accessKey = key;
			this.header.clear();
			clearNode(this.access);
			if (!scope || !agent) {
				this.access.textContent = 'This conversation is unavailable in the current project or session.';
			} else if (collision) {
				this.access.append('A worker owns ' + scope.name + '. ', this.header.button('Change name', () => this.services.invokeFunction(chooseName, scope)));
			} else if (!this.chat.trusted) {
				this.access.textContent = 'Read-only · Trust this workspace to connect.';
			} else if (!connected || scope.access.state === 'unsupported') {
				this.access.textContent = scope.access.state === 'unsupported' ? scope.access.reason : 'Read-only · Waiting for the broker';
			} else if (this.working) {
				this.access.textContent = 'Check the operator terminal to continue.';
			} else {
				const pending = scope.access.state === 'pending';
				const label = allowed ? 'Connected as ' + scope.name : pending ? 'Awaiting approval' : 'Read-only';
				this.access.append($('span', undefined, label), this.header.button(allowed || pending ? 'Manage access' : 'Connect as ' + scope.name + '…', () => this.manage(!allowed && !pending)));
			}
		}
		const available = !!agent && !!scope && !collision;
		this.compose.hidden = !available;
		this.feedback.hidden = !available;
		this.open.hidden = !available;
		this.messages.hidden = !available;
		if (!available) {
			clearNode(this.messages);
			this.visible.disconnect();
			this.rows.clear();
			this.history.clear();
			this.logKey = undefined;
			return;
		}
		const messages = this.chat.thread(this.room);
		const questions = this.chat.questions(this.room);
		const decisions = this.chat.decisions(this.room);
		this.renderLog(messages);
		const questionKey = JSON.stringify([allowed, !!state.pending, questions.map(q => q.id), decisions.map(q => q.id)]);
		if (questionKey !== this.questionsKey) {
			this.questionsKey = questionKey;
			this.footer.clear();
			clearNode(this.open);
			for (const q of decisions) {
				const summary = firstLine(q.parts);
				const review = this.footer.button(localize('dm.needsYou', "Needs You"), () => this.services.invokeFunction(showDecision, q.id));
				this.open.append($('.dm-line', undefined, $('span', { title: summary }, summary), review));
			}
			for (const q of questions) {
				const cancel = this.footer.button('Cancel question', () => this.chat.send(this.room, q.id));
				cancel.disabled = !allowed || !!state.pending;
				const summary = firstLine(q.parts);
				this.open.append($('.dm-line', undefined, $('span', { title: summary }, 'Pending · ' + summary), cancel));
			}
		}
		const { draft, pending } = state;
		const frozen = !!pending && !pending.cancel;
		if (this.text.value !== draft.text) { this.text.value = draft.text; }
		this.text.disabled = frozen;
		this.text.placeholder = draft.kind === 'ask' ? 'Ask ' + displayName(agent.name) + ' a question…' : 'Leave a note…';
		this.ask.disabled = this.note.disabled = frozen;
		this.ask.setAttribute('aria-pressed', String(draft.kind === 'ask'));
		this.note.setAttribute('aria-pressed', String(draft.kind === 'inform'));
		this.count.textContent = draft.text.length + ' / 4000';
		this.submit.disabled = !allowed || !!pending || this.working || !draft.text.trim();
		this.hint.textContent = draft.kind === 'ask' ? 'Tracks a reply' : 'No reply required';
		if (agent.state === 'gone') { this.hint.textContent += ' · Offline, no automatic restart'; }
		this.renderStatus(messages);
		this.measure();
	}

	private readonly statusActions = this._register(new DisposableStore());
	private statusKey?: string;

	private renderStatus(messages: readonly IEmMessage[]): void {
		const { draft, sending, pending, feedback } = this.chat.state(this.room);
		const parent = draft.reply && messages.find(m => m.id === draft.reply);
		const summary = parent ? firstLine(parent.parts) : draft.reply;
		const key = JSON.stringify([draft.reply, summary, sending, pending, feedback]);
		if (this.statusKey === key) { return; }
		this.statusKey = key;
		this.statusActions.clear();
		const controls = this.statusActions.add(new Controls(this.notify));
		clearNode(this.reply);
		if (draft.reply) {
			this.reply.append($('span', undefined, 'Replying to ' + summary), controls.button('Remove reply', () => this.chat.edit(this.room, { reply: undefined }), Codicon.close));
		}
		this.feedback.textContent = sending ? 'Sending…' : feedback;
		if (pending && !sending) {
			this.feedback.append($('p', undefined, 'Delivery unknown · waiting for broker history · ' + pending.id),
				controls.button('Check again', () => this.chat.checkReceipt(this.room)),
				controls.button('Clear uncertain send…', async () => {
					const choice = await this.dialogs.confirm({ message: 'Clear this local send record?', detail: 'The broker may already have received it. This clears the local copy without sending or cancelling anything.', primaryButton: 'Clear' });
					if (choice.confirmed) { this.chat.clearUncertain(this.room, pending.id); }
				}));
		}
	}

	private renderLog(messages: readonly IEmMessage[]): void {
		const older = this.chat.model.hasOlder;
		const key = JSON.stringify([this.raw, older, messages.map(m => m.id)]);
		if (key === this.logKey) { return; }
		const log = this.messages;
		const atEnd = this.logKey === undefined || log.scrollHeight - log.clientHeight - log.scrollTop < 24;
		const top = log.getBoundingClientRect().top;
		const anchor = [...this.rows.values()].find(row => row.getBoundingClientRect().bottom > top);
		const offset = anchor ? anchor.getBoundingClientRect().top - top : 0;
		this.logKey = key;
		this.history.clear();
		this.visible.disconnect();
		this.rows.clear();
		clearNode(log);
		if (older) { append(log, this.history.button('Load earlier messages', () => this.chat.model.loadOlder())); }
		if (!messages.length) { append(log, $('p.dm-info', undefined, older ? 'No direct messages on the loaded pages.' : 'Ask a question or leave a note. Neither authorizes work.')); }
		const byId = new Map(messages.map(m => [m.id, m]));
		let restore: HTMLElement | undefined;
		for (const m of messages) {
			const own = m.from === this.room.name;
			const row = append(log, $('article', { 'data-message': m.id }));
			this.rows.set(m.id, row);
			if (m.id === anchor?.dataset.message) { restore = row; }
			if (own) { row.classList.add('dm-out'); }
			else {
				row.dataset.incoming = String(m.seq);
				this.visible.observe(row);
			}
			const time = new Date(m.created_at);
			const label = m.from === 'broker' ? 'Notice' : kindLabel(m.kind);
			const meta = append(row, $('.dm-meta', undefined, $('strong', undefined, own ? this.room.name : displayName(m.from)),
				$('span', undefined, label), $('time', { title: time.toLocaleString() }, time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }))));
			if (m.from !== 'broker') {
				append(meta, this.history.button('Reply to message', () => {
					this.chat.edit(this.room, { reply: m.id });
					this.text.focus();
				}, Codicon.reply));
			}
			const parent = m.reply_to && byId.get(m.reply_to);
			if (parent) { append(row, $('div.dm-quote', undefined, firstLine(parent.parts))); }
			append(row, peerText(m.parts, this.raw || m.from === 'broker')).classList.add('dm-content');
		}
		if (atEnd) { log.scrollTop = log.scrollHeight; }
		else if (restore) { log.scrollTop += restore.getBoundingClientRect().top - top - offset; }
	}
}
