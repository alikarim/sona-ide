/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import './media/elasticMessage.css';
import { $, addDisposableListener, append, clearNode } from '../../../../base/browser/dom.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IEmMessage, IEmRequest } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IViewPaneOptions, ViewPane } from '../../../browser/parts/views/viewPane.js';
import { IViewDescriptorService } from '../../../common/views.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { ITerminalService } from '../../terminal/browser/terminal.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { peerText } from './peerText.js';
import { engineProgram } from './agentNames.js';
import { IAgentSessions } from './agentSessions.js';
import { decisionArguments, displayName, firstLine, IElasticMessageModel, kindLabel, retryDescription, shellWord, stopTitle, whatWasFound, whyStopped } from './elasticMessageModel.js';

/** Conversations open below the editors, so that the terminals of the agents stay in sight. */
export async function showConversation(accessor: ServicesAccessor, thread: string, preserveFocus = false): Promise<void> {
	(await accessor.get(IViewsService).openView<ConversationView>(ConversationView.ID, !preserveFocus))?.show(thread);
}

export async function showDecision(accessor: ServicesAccessor, request: string, preserveFocus = false): Promise<void> {
	(await accessor.get(IViewsService).openView<DecisionsView>(DecisionsView.ID, !preserveFocus))?.show(request);
}

function sourceButton(parent: HTMLElement, store: DisposableStore, raw: boolean, change: (raw: boolean) => void): void {
	const button = append(parent, $('button.peer-source', { type: 'button', 'aria-pressed': String(raw) }, localize('rawText', "Raw text")));
	store.add(addDisposableListener(button, 'click', () => {
		raw = !raw;
		button.setAttribute('aria-pressed', String(raw));
		change(raw);
	}));
}

const time = (at: Date) => at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

abstract class PanelView extends ViewPane {

	protected root!: HTMLElement;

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
		@IElasticMessageModel protected readonly model: IElasticMessageModel,
		@IClipboardService protected readonly clipboardService: IClipboardService,
		@IStorageService protected readonly storageService: IStorageService,
		@IAgentSessions protected readonly sessions: IAgentSessions,
	) {
		super(options, keybindingService, contextMenuService, configurationService, contextKeyService, viewDescriptorService, instantiationService, openerService, themeService, hoverService);
	}

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);
		this.root = append(container, $('.elastic-message-page', { tabindex: '0' }));
	}

	protected override layoutBody(height: number, width: number): void {
		super.layoutBody(height, width);
		this.root.style.height = `${height}px`;
	}

	override focus(): void {
		super.focus();
		this.root.focus();
	}
}

/** One conversation between agents: the one that was chosen, or the latest. */
export class ConversationView extends PanelView {

	static readonly ID = 'workbench.view.elasticMessage.conversation';
	private static readonly CHOSEN = 'elasticMessage.conversation';

	private head!: HTMLElement;
	private log!: HTMLElement;
	private thread: string | undefined;
	/** What stands in `log`: it only grows at its ends, so text a person is reading or selecting stays in place. */
	private shown: IEmMessage[] = [];
	private shownHead = '';
	private raw = false;
	private readonly headStore = this._register(new DisposableStore());

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);
		this.head = append(this.root, $('.top'));
		this.log = append(this.root, $('.log', { role: 'log', 'aria-label': localize('messages', "Messages") }));
		this.thread = this.storageService.get(ConversationView.CHOSEN, StorageScope.WORKSPACE);
		this._register(this.model.onDidChange(() => this.update()));
		this.update();
	}

	show(thread: string): void {
		if (thread !== this.thread) {
			this.thread = thread;
			this.storageService.store(ConversationView.CHOSEN, thread, StorageScope.WORKSPACE, StorageTarget.MACHINE);
			this.shown = [];
			clearNode(this.log);
			this.update();
		}
		this.root.scrollTop = this.root.scrollHeight;
	}

	private update(): void {
		let thread = this.thread ? this.model.thread(this.thread) : undefined;
		if ((this.thread ? !thread || thread.partial : false) && this.model.hasOlder) {
			this.model.loadOlder(); // comes back here with the next change
		} else if (!thread && this.model.threads.length) {
			thread = this.model.threads[0];
			this.thread = thread.id;
			this.shown = [];
			clearNode(this.log);
		}
		this.showHead(thread?.id, thread && firstLine(thread.messages[0].parts), thread ? [...new Set(thread.messages.flatMap(message => [message.from, ...message.to]))].filter(name => name !== 'broker') : []);
		if (!thread) {
			return;
		}
		const atEnd = this.root.scrollTop + this.root.clientHeight >= this.root.scrollHeight - 20;
		const first = this.shown.at(0)?.seq ?? Infinity;
		const last = this.shown.at(-1)?.seq ?? -Infinity;
		const height = this.root.scrollHeight;
		const older = thread.messages.filter(message => message.seq < first);
		this.log.prepend(...older.map(message => this.renderMessage(message)));
		if (older.length && this.shown.length) {
			this.root.scrollTop += this.root.scrollHeight - height;
		}
		if (this.shown.length) {
			this.log.append(...thread.messages.filter(message => message.seq > last).map(message => this.renderMessage(message)));
		}
		this.shown = [...thread.messages];
		if (atEnd) {
			this.root.scrollTop = this.root.scrollHeight;
		}
	}

	private showHead(id: string | undefined, title: string | undefined, names: readonly string[]): void {
		const undecided = this.model.needsYou.find(request => request.thread === id);
		const now = JSON.stringify([id, title, names, undecided?.id]);
		if (now === this.shownHead) {
			return;
		}
		this.shownHead = now;
		this.headStore.clear();
		clearNode(this.head);
		if (!id) {
			append(this.head, $('p.detail', undefined, localize('conversations.empty', "What agents write to each other appears here.")));
			return;
		}
		append(this.head, $('h2', undefined, title ?? ''));
		append(this.head, $('span.detail', undefined, names.map(displayName).join(', ')));
		sourceButton(this.head, this.headStore, this.raw, raw => {
			this.raw = raw;
			const atEnd = this.root.scrollTop + this.root.clientHeight >= this.root.scrollHeight - 20;
			this.log.replaceChildren(...this.shown.map(message => this.renderMessage(message)));
			if (atEnd) { this.root.scrollTop = this.root.scrollHeight; }
		});
		if (undecided) {
			const button = this.headStore.add(new Button(this.head, { ...defaultButtonStyles, secondary: true, supportIcons: true }));
			button.label = `$(warning) ${localize('decide', "Needs Your Decision")}`;
			this.headStore.add(button.onDidClick(() => this.instantiationService.invokeFunction(showDecision, undecided.id)));
		}
	}

	private renderMessage(message: IEmMessage): HTMLElement {
		const notice = message.from === 'broker';
		const element = $(notice ? '.message.notice' : '.message');
		const head = append(element, $('.head'));
		append(head, $('span.from', undefined, displayName(message.from)));
		append(head, $('span', undefined, localize('to', "to {0}", message.to.map(displayName).join(', '))));
		if (!notice) {
			const kind = /^(ask|task|inform|accept|progress|reply|done|failed|decline|cancel)$/.test(message.kind) ? message.kind : 'unknown';
			const badge = append(head, $('span.kind', undefined, kindLabel(kind)));
			badge.classList.add(kind);
		}
		append(head, $('time', { datetime: message.created_at, title: new Date(message.created_at).toLocaleString() }, time(new Date(message.created_at))));
		append(element, $('.text', undefined, peerText(message.parts, this.raw || notice)));
		return element;
	}
}

/** What only the person can move on, each with its choices. */
export class DecisionsView extends PanelView {

	static readonly ID = 'workbench.view.elasticMessage.decisions';

	private readonly store = this._register(new DisposableStore());
	private shownRequests = '';
	private readonly cards = new Map<string, HTMLElement>();
	private readonly rawRequests = new Set<string>();

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);
		this._register(this.model.onDidChange(() => this.update()));
		this.update();
	}

	show(request: string): void {
		this.cards.get(request)?.scrollIntoView({ block: 'start' });
	}

	private update(): void {
		const requests = this.model.needsYou;
		const session = this.sessions.id;
		const now = JSON.stringify([session, requests]);
		if (now === this.shownRequests) {
			return;
		}
		this.shownRequests = now;
		this.store.clear();
		this.cards.clear();
		clearNode(this.root);
		if (!requests.length) {
			append(this.root, $('p.detail', undefined, localize('needsYou.empty', "Nothing needs you.")));
		}
		const active = new Set<string>();
		for (const request of requests) {
			const key = session + '/' + request.id;
			active.add(key);
			this.cards.set(request.id, this.card(request, key));
		}
		for (const key of this.rawRequests) {
			if (!active.has(key)) { this.rawRequests.delete(key); }
		}
	}

	private card(request: IEmRequest, key: string): HTMLElement {
		const kind = kindLabel(request.kind);
		const title = stopTitle(request);
		const card = append(this.root, $('section.decision', { 'aria-label': `${title}: ${firstLine(request.parts)}` }));
		const head = append(card, $('.head'));
		append(head, $('span.codicon.codicon-warning', { 'aria-hidden': 'true' }));
		append(head, $('h2', undefined, title));
		append(head, $('time', undefined, time(new Date(request.history.at(-1)!.at * 1000))));
		const requestText = append(card, $('.text'));
		append(card, $('p.detail', undefined, `${displayName(request.from)} → ${displayName(request.to)}`));
		if (request.attempt > 1) {
			append(card, $('p.detail', undefined, localize('attempt', "Attempt {0}", request.attempt)));
		}
		append(card, $('p', undefined, whyStopped(request)));
		const findings = whatWasFound(request).map(({ summary, note }) => {
			const line = append(card, $('.found', undefined, note ? summary + ' ' : summary));
			return { note, body: note ? append(line, $('div')) : undefined };
		});
		const render = (raw: boolean) => {
			requestText.replaceChildren(peerText(request.parts, raw));
			for (const { note, body } of findings) {
				if (note) { body?.replaceChildren(peerText([{ type: 'text', text: note }], raw)); }
			}
		};
		const raw = this.rawRequests.has(key);
		render(raw);
		sourceButton(head, this.store, raw, showRaw => {
			if (showRaw) { this.rawRequests.add(key); }
			else { this.rawRequests.delete(key); }
			render(showRaw);
		});

		// The engine that comes with Sona, which need not be in the person's PATH, and the store of this session
		const engine = `${shellWord(engineProgram())} --home ${shellWord(this.sessions.home.fsPath)}`;
		const args = [request.id, ...request.attempt > 1 || request.findings_total ? [String(request.attempt)] : [], ...request.findings_total ? [String(request.findings_total)] : []];
		const choices = append(card, $('.choices'));
		const close = request.kind === 'ask'
			? localize('close.ask', "No reply will be required.")
			: localize('close.task', "The task closes. Work already started may continue.");
		this.choice(choices, localize('retry', "Retry {0}", kind), retryDescription(request), localize('retry.copy', "Copy Retry Command"), `${engine} retry -- ${decisionArguments(request)}`, ['retry', '--', ...args]);
		this.choice(choices, localize('close', "Close {0}", kind), close, localize('close.copy', "Copy Close Command"), `${engine} close -- ${decisionArguments(request)}`, ['close', '--', ...args]);
		append(card, $('p.detail', undefined, localize('where', "Review the command in the operator terminal. Press Enter there to run it.")));

		const details = append(card, $('details'));
		append(details, $('summary', undefined, localize('details', "Technical Details")));
		const list = append(details, $('dl'));
		const row = (name: string, value: string) => { append(list, $('dt', undefined, name)); append(list, $('dd', undefined, value)); };
		row(localize('detail.id', "Request"), request.id);
		row(localize('detail.thread', "Conversation"), request.thread);
		row(localize('detail.attempt', "Attempt"), String(request.attempt));
		for (const { event, at, cause, why } of request.history) {
			row(new Date(at * 1000).toLocaleString(), `${event} (${why ? `${cause}, ${why}` : cause})`);
		}

		const link = this.store.add(new Button(card, { ...defaultButtonStyles, secondary: true }));
		link.label = localize('showConversation', "Show Conversation");
		this.store.add(link.onDidClick(() => this.instantiationService.invokeFunction(showConversation, request.thread)));
		return card;
	}

	/** A click opens the terminal. The decision stays with the operator. */
	private choice(container: HTMLElement, title: string, meaning: string, label: string, command: string, args: string[]): void {
		const choice = append(container, $('.choice'));
		append(choice, $('strong', undefined, title));
		append(choice, $('p', undefined, meaning));
		const session = this.sessions.id;
		const open = this.store.add(new Button(choice, { ...defaultButtonStyles }));
		open.label = localize('operator', "Open in Operator Terminal");
		this.store.add(open.onDidClick(() => this.instantiationService.invokeFunction(async accessor => {
			const terminals = accessor.get(ITerminalService);
			const trust = accessor.get(IWorkspaceTrustManagementService);
			const home = this.sessions.home.fsPath;
			if (session !== this.sessions.id || !trust.isWorkspaceTrusted() || home.includes('$' + '{') || /[\x00-\x1f\x7f]/.test(home)) {
				throw new Error('Open the current decision in a trusted project with a plain session path.');
			}
			// No message content in the shell script or simulated keystrokes.
			const terminal = await terminals.createTerminal({ config: {
				name: 'Operator · ' + title, executable: '/bin/sh', cwd: '/',
				args: ['-c', 'printf "%s\\n%s\\n" "$1" "$2"; printf "Press Enter to proceed, or type anything to cancel: "; IFS= read -r reply && [ -z "$reply" ] || exit 1; shift 2; exec "$@"',
					'operator', title + ' · ' + meaning, command, engineProgram(), '--home', home, ...args],
				isTransient: true, waitOnExit: true,
			} });
			await terminals.focusInstance(terminal);
		})));
		const copy = this.store.add(new Button(choice, { ...defaultButtonStyles, secondary: true, title: command, ariaLabel: label }));
		copy.label = label;
		this.store.add(copy.onDidClick(async () => {
			await this.clipboardService.writeText(command);
			status(localize('copied', "Copied: {0}", command));
			copy.label = localize('copiedShort', "Copied");
		}));
	}
}
