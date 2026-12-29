// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { $, append, Dimension } from '../../../../base/browser/dom.js';
import { renderMarkdown } from '../../../../base/browser/markdownRenderer.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { MarkdownString } from '../../../../base/common/htmlContent.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { FileAccess } from '../../../../base/common/network.js';
import { dirname, join } from '../../../../base/common/path.js';
import { basename } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IDialogService, IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IElasticMessageService } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext, IUntypedEditorInput } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorGroup, IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { ITerminalInstance } from '../../terminal/browser/terminal.js';
import { engineProgram } from './agentNames.js';
import { IAgentSessions, IKnownAgent } from './agentSessions.js';
import { displayName, IElasticMessageModel } from './elasticMessageModel.js';
import { PageInput } from './pages.js';

const chats = new WeakMap<ITerminalInstance, ModelChat>();
const viewUrl = FileAccess.uriToBrowserUri(URI.file(join(dirname(engineProgram()), 'model-view.js'))).toString(true);
interface ChatView {
	draw(root: HTMLElement, state: ModelChat, actions: object): void;
	clear(root: HTMLElement): void;
}

export async function openModelChat(terminal: ITerminalInstance, groups: IEditorGroupsService, agent?: IKnownAgent, sessions?: IAgentSessions): Promise<void> {
	let chat = chats.get(terminal);
	if (!chat && agent && sessions) {
		chat = new ModelChat(terminal, agent, sessions);
		chats.set(terminal, chat);
	}
	if (chat) {
		for (const group of groups.groups) {
			const existing = group.editors.find(input => input instanceof ModelChatInput && input.chat === chat);
			if (existing) {
				groups.activateGroup(group);
				await group.openEditor(existing);
				return;
			}
		}
		await groups.activeGroup.openEditor(new ModelChatInput(chat), { pinned: true });
	}
}

class ModelChat {
	private readonly change = new Emitter<void>();
	readonly onChange = this.change.event;
	private readonly store = new DisposableStore();
	private buffer = '';
	readonly name: string;
	readonly server: boolean;
	tools: boolean;
	id: string;
	draft = '';
	error = '';
	context = 0;
	tokens = 0;
	estimated = true;
	partial = '';
	scroll = true;
	connected = false;
	ended = false;
	busy = false;
	switching = false;
	rows: unknown[] = [];
	files: { name: string; text: string }[] = [];
	models: { id: string; label: string }[] = [];

	constructor(private readonly terminal: ITerminalInstance, readonly agent: IKnownAgent, sessions: IAgentSessions) {
		this.name = displayName(agent.name);
		this.server = agent.host === 'server';
		this.tools = this.server;
		this.id = agent.inference!;
		this.store.add(terminal.onData(chunk => {
			this.buffer += chunk;
			const lines = this.buffer.split('\n');
			this.buffer = lines.pop()!;
			for (const line of lines) {
				const pos = line.indexOf('\x1e');
				if (pos < 0) { continue; }
				try {
					const data = JSON.parse(line.slice(pos + 1));
					if (data.type === 'snapshot') {
						if (data.id !== this.id) {
							if (!this.switching) { continue; }
							this.id = data.id;
							this.estimated = true;
							this.scroll = true;
							this.files = [];
							const known = sessions.record?.agents.find(a => a.name === agent.name);
							if (known) { sessions.remember({ ...known, inference: this.id }).catch(e => this.fail(e)); }
						}
						this.connected = true;
						this.switching = false;
						this.busy = data.busy;
						this.context = data.context;
						this.rows = data.rows;
						this.partial = '';
						if (this.estimated) { this.tokens = Math.ceil(JSON.stringify(this.rows).length / 4); }
					} else if (data.type === 'usage') {
						this.tokens = data.tokens;
						this.estimated = false;
					} else if (data.type === 'delta') {
						this.partial += data.text;
					} else if (data.type === 'error') {
						this.switching = false;
						this.error = data.text;
					}
					this.change.fire();
				} catch { this.fail(new Error('Invalid chat update.')); }
			}
		}));
		const end = () => {
			this.ended = true;
			this.busy = false;
			this.error ||= 'Agent ended. Start it again from Agents to resume.';
			this.change.fire();
			this.store.dispose();
			this.change.dispose();
		};
		this.store.add(Event.once(terminal.onExit)(end));
		this.store.add(Event.once(terminal.onDisposed)(end));
		this.store.add(sessions.onDidChange(() => terminal.dispose()));
		this.store.add(new RunOnceScheduler(() => {
			if (!this.connected) { this.send({ type: 'sync' }); }
		}, 1500)).schedule();
	}

	fail(error: Error): void {
		this.error = error.message;
		this.switching = false;
		this.change.fire();
	}

	send(command: object): void {
		if (this.ended) { return; }
		this.error = '';
		this.scroll = true;
		this.terminal.sendText(JSON.stringify(command), true).catch(e => this.fail(e));
		this.change.fire();
	}
}

export class ModelChatInput extends PageInput {
	override get typeId(): string { return 'sona.input.modelChat'; }
	override get resource(): URI { return URI.from({ scheme: 'sona-chat', path: '/' + this.chat.agent.name }); }
	override getName(): string { return this.chat.name; }
	override getIcon() { return Codicon.commentDiscussion; }
	override matches(other: EditorInput | IUntypedEditorInput): boolean { return other instanceof ModelChatInput && other.chat === this.chat; }
	constructor(readonly chat: ModelChat) { super(); }
}

export class ModelChatEditor extends EditorPane {
	static readonly ID = 'sona.editor.modelChat';
	private page!: HTMLElement;
	private readonly controls = this._register(new DisposableStore());
	private readonly markdown = this._register(new DisposableStore());
	private view?: ChatView;
	constructor(group: IEditorGroup,
		@ITelemetryService telemetry: ITelemetryService,
		@IThemeService theme: IThemeService,
		@IStorageService storage: IStorageService,
		@IElasticMessageService private readonly engine: IElasticMessageService,
		@IElasticMessageModel private readonly model: IElasticMessageModel,
		@IDialogService private readonly confirmation: IDialogService,
		@IFileDialogService private readonly dialogs: IFileDialogService,
		@IFileService private readonly files: IFileService,
		@ICommandService private readonly commands: ICommandService,
	) { super(ModelChatEditor.ID, group, telemetry, theme, storage); }

	protected createEditor(parent: HTMLElement): void { this.page = append(parent, $('.sona-chat')); }
	layout(size: Dimension): void { this.page.style.height = size.height + 'px'; }
	override focus(): void { super.focus(); this.page.querySelector('textarea')?.focus(); }
	override clearInput(): void {
		this.controls.clear();
		this.markdown.clear();
		this.view?.clear(this.page);
		super.clearInput();
	}

	override async setInput(input: ModelChatInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		this.controls.clear();
		const chat = input.chat;
		const [view, catalog] = await Promise.all([import(viewUrl) as Promise<ChatView>, this.engine.getInferenceCatalog()]);
		if (token.isCancellationRequested || this.input !== input) { return; }
		this.view = view;
		chat.scroll = true;
		chat.models = catalog.models.filter(m => (m.runtime === 'API') === chat.server).map(m => ({
			id: m.id, label: m.name + ' · ' + (chat.server ? m.path : m.runtime)
		}));
		const rendered = new Map<number, HTMLElement>();
		let previous: unknown[] | undefined;
		const streaming = this.controls.add(new DisposableStore());
		const draw = () => {
			streaming.clear();
			if (previous !== chat.rows) {
				previous = chat.rows;
				rendered.clear();
				this.markdown.clear();
			}
			view.draw(this.page, chat, actions);
		};
		const update = this.controls.add(new RunOnceScheduler(draw, 32));
		const actions = {
			agents: () => this.model.state.agents.filter(a => a.name !== chat.agent.name),
			ask: async (name: string, text: string, confirm: boolean, kind: string) => {
				if (chat.busy || chat.ended || chat.switching || !chat.connected || chat.files.length) { return; }
				const draft = chat.draft;
				const verb = kind === 'task' ? 'Assign work to' : kind === 'tell' ? 'Tell' : 'Ask';
				if (confirm && !(await this.confirmation.confirm({
					message: verb + ' ' + name + ' through Elastic Message?',
					detail: text,
					primaryButton: verb + ' ' + name
				})).confirmed) { return; }
				if (this.input !== input || draft !== chat.draft || chat.busy || chat.ended || chat.switching || chat.files.length) { return; }
				chat.send({ type: kind, to: name, text });
				chat.draft = '';
				draw();
				this.focus();
			},
			update: () => update.schedule(),
			manage: () => this.commands.executeCommand('elasticMessage.inference'),
			markdown: (s: string, index?: number) => {
				const existing = index === undefined ? undefined : rendered.get(index);
				if (existing) { return existing; }
				const store = index === undefined ? streaming : this.markdown;
				const element = store.add(renderMarkdown(new MarkdownString(s, { isTrusted: false, supportHtml: false }), { sanitizerConfig: { remoteImageIsAllowed: () => false } })).element;
				if (index !== undefined) { rendered.set(index, element); }
				return element;
			},
			switchModel: async (id: string) => {
				if (chat.busy || chat.id === id) { return; }
				chat.switching = true;
				draw();
				try {
					const [, file] = await this.engine.launchInference(id, chat.server);
					chat.send({ type: 'switch', file });
				} catch (error) { chat.fail(error); }
			},
			attach: async () => {
				try {
					const uris = await this.dialogs.showOpenDialog({ canSelectFiles: true, canSelectMany: true, canSelectFolders: false, title: 'Attach text files' });
					for (const uri of uris ?? []) {
						const file = await this.files.readFile(uri, { limits: { size: 65536 } });
						const text = new TextDecoder('utf-8', { fatal: true }).decode(file.value.buffer);
						if (text.includes('\0')) { throw new Error('Select UTF-8 text files.'); }
						if (chat.files.length >= 8) { throw new Error('Attach up to eight files.'); }
						chat.files.push({ name: basename(uri), text });
					}
					update.schedule();
				} catch (error) { chat.fail(error); }
			},
			remove: (index: number) => { chat.files.splice(index, 1); draw(); },
			send: () => {
				if (!chat.connected || chat.ended || chat.switching || chat.busy || (!chat.draft.trim() && !chat.files.length)) { return; }
				const text = chat.draft.trim() + chat.files.map(f => '\n\n<attachment name=' + JSON.stringify(f.name) + '>\n' + f.text + '\n</attachment>').join('');
				if (text.length > chat.context * 2) { chat.fail(new Error('Shorten the message or remove a file to fit this context.')); return; }
				chat.send({ type: 'send', text, tools: chat.tools, files: chat.files.map(f => f.name) });
				chat.files = [];
				chat.draft = '';
				draw();
				this.focus();
			},
			stop: () => chat.send({ type: 'stop' }),
			regenerate: () => chat.send({ type: 'regenerate' }),
		};
		this.controls.add(this.model.onDidChange(() => { if (chat.draft) { update.schedule(); } }));
		this.controls.add(chat.onChange(() => { if (!update.isScheduled()) { update.schedule(); } }));
		draw();
		if (!options?.preserveFocus) { this.focus(); }
	}
}
