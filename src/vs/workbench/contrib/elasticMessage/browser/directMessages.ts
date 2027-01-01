// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { timeout } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { ClientResult, clientMessageId, messageId, participant } from '../../../../platform/elasticMessage/common/clientAccess.js';
import { IElasticMessageService, IEmAgent, IEmMessage, IEmRequest } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { IAgentSessions, isPlainFolder } from './agentSessions.js';
import { AccessScope, onDidManageAccess } from './clientAccess.js';
import { IElasticMessageModel } from './elasticMessageModel.js';

export interface Room {
	readonly session: string;
	readonly project: string;
	readonly name: string;
	readonly agent: string;
}

export function roomKey(room: Room): string {
	return JSON.stringify([room.session, room.project, room.name, room.agent]);
}

export interface DirectProject extends AccessScope {
	readonly access: ClientResult;
}

export interface Draft {
	readonly id: string;
	readonly text: string;
	readonly kind: 'ask' | 'inform';
	readonly reply?: string;
}

export function newDraft(kind: Draft['kind'] = 'ask'): Draft {
	return { id: clientMessageId(), text: '', kind };
}

/** A worker's name is bound to one project for the life of this session.
 * A history participant can have several projects. Thread IDs alone are not a boundary. */
export function directHistory(room: Room, messages: readonly IEmMessage[]): IEmMessage[] {
	const pair = messages.filter(m => m.to.length === 1 && (
		m.from === room.name && m.to[0] === room.agent ||
		m.from === room.agent && m.to[0] === room.name
	));
	const own = new Set(pair.filter(m => m.from === room.name).map(m => m.id));
	const notices = messages.filter(m => m.from === 'broker' && m.to.length === 1 && m.to[0] === room.name &&
		m.reply_to && own.has(m.reply_to));
	return pair.concat(notices).sort((a, b) => a.seq - b.seq);
}

export function directQuestions(room: Room, requests: readonly IEmRequest[]): IEmRequest[] {
	return requests.filter(r => r.from === room.name && r.to === room.agent && r.kind === 'ask');
}

interface Pending {
	id: string;
	cancel?: string;
}

/** A sidebar and any expanded editor share this object, including the in-flight guard.
 * Only local, machine-scoped drafts and read positions survive a reload. No grants. */
export class RoomState {
	private readonly key: string;
	private readonly seen = new Set<number>();
	private through = 0;
	draft = newDraft();
	pending?: Pending;
	sending = false;
	feedback = '';

	constructor(readonly room: Room, private readonly storage: IStorageService) {
		this.key = 'sona.direct.' + roomKey(room);
		const saved = storage.getObject<{ draft?: Draft; pending?: Pending; seen?: number[]; through?: number }>(this.key, StorageScope.WORKSPACE);
		const draft = saved?.draft;
		if (draft && messageId(draft.id) && (draft.kind === 'ask' || draft.kind === 'inform') &&
			typeof draft.text === 'string' && draft.text.length <= 4000 && (!draft.reply || messageId(draft.reply))) {
			this.draft = draft;
		}
		if (saved?.pending && messageId(saved.pending.id) && (saved.pending.cancel === undefined || messageId(saved.pending.cancel))) {
			this.pending = { id: saved.pending.id, cancel: saved.pending.cancel };
		}
		if (saved?.through && Number.isSafeInteger(saved.through)) { this.through = saved.through; }
		if (Array.isArray(saved?.seen)) {
			for (const seq of saved.seen) { if (Number.isSafeInteger(seq)) { this.seen.add(seq); } }
		}
	}

	save(): void {
		this.storage.store(this.key, JSON.stringify({
			draft: this.draft, pending: this.pending, seen: [...this.seen], through: this.through
		}), StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	/** A repeat can refer to the original question or cancellation. History alone can only prove
	 * an exact ID match. Neither path may clear a different draft. */
	confirm(message: IEmMessage, receipt = false): boolean {
		const { pending, room, draft } = this;
		if (!pending || this.sending || !messageId(message?.id) || message.from !== room.name ||
			!Array.isArray(message.to) || message.to.length !== 1 || message.to[0] !== room.agent ||
			!Array.isArray(message.parts) || message.parts.length !== 1 || message.parts[0]?.type !== 'text') { return false; }
		const repeat = message.id !== pending.id;
		if (repeat && (!receipt || (message.kind !== 'ask' && message.kind !== 'cancel'))) { return false; }
		if (pending.cancel) {
			if (message.kind !== 'cancel' || message.reply_to !== pending.cancel || message.parts[0].text !== 'Question cancelled.') { return false; }
			this.feedback = 'Question cancelled';
		} else {
			if (pending.id !== draft.id || message.kind !== draft.kind || message.reply_to !== draft.reply ||
				message.parts[0].text !== draft.text) { return false; }
			this.draft = newDraft(draft.kind);
			this.feedback = repeat ? 'Already asked · ' + message.id : 'Confirmed in history';
		}
		this.pending = undefined;
		this.save();
		return true;
	}

	unread(seq: number): boolean { return seq > this.through && !this.seen.has(seq); }

	// A jump to the newest message leaves gaps. Compact only a fully loaded, seen prefix.
	read(visible: readonly number[], incoming: readonly IEmMessage[], older: boolean): boolean {
		const hits = new Set(visible);
		const before = this.seen.size;
		for (const m of incoming) { if (hits.has(m.seq) && this.unread(m.seq)) { this.seen.add(m.seq); } }
		if (this.seen.size === before) { return false; }
		if (!older) {
			for (const m of incoming) {
				if (this.unread(m.seq)) { break; }
				this.through = Math.max(this.through, m.seq);
				this.seen.delete(m.seq);
			}
		}
		this.save();
		return true;
	}
}

export const IDirectMessages = createDecorator<DirectMessages>('sonaDirectMessages');

export class DirectMessages extends Disposable {
	declare readonly _serviceBrand: undefined;
	private generation = 0;
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly rooms = new Map<string, RoomState>();
	private readonly checking = new Set<Pending>();
	private messages: IEmMessage[] = [];
	private readonly history = new Map<string, IEmMessage[]>();
	projects: DirectProject[] = [];
	problem = '';
	ready: Promise<void>;

	constructor(
		@IElasticMessageModel readonly model: IElasticMessageModel,
		@IAgentSessions private readonly sessions: IAgentSessions,
		@IElasticMessageService private readonly engine: IElasticMessageService,
		@IWorkspaceContextService private readonly workspace: IWorkspaceContextService,
		@IWorkspaceTrustManagementService private readonly trust: IWorkspaceTrustManagementService,
		@IStorageService private readonly storage: IStorageService,
		@IHostService host: IHostService,
	) {
		super();
		const reset = () => {
			this.projects = [];
			this.history.clear();
			this.changed.fire();
			this.ready = this.refresh();
		};
		this._register(sessions.onDidChange(reset));
		this._register(workspace.onDidChangeWorkspaceFolders(reset));
		this._register(trust.onDidChangeTrust(reset));
		this._register(onDidManageAccess(() => this.refresh()));
		this._register(host.onDidChangeFocus(focused => { if (focused) { this.refresh(); } }));
		let connected = model.state.connected;
		const update = () => {
			this.messages = this.model.threads.flatMap(t => t.messages);
			this.history.clear();
			for (const state of this.rooms.values()) {
				if (state.pending && !state.sending && this.agent(state.room)) { this.confirmLoaded(state); }
			}
			this.changed.fire();
			if (connected !== model.state.connected) {
				connected = model.state.connected;
				this.refresh();
			}
		};
		this._register(model.onDidChange(update));
		update();
		this.ready = this.refresh();
	}

	get trusted(): boolean { return this.trust.isWorkspaceTrusted(); }

	private preference(session: string, project: string): string {
		return 'sona.participant.' + JSON.stringify([session, project]);
	}

	async choose(scope: DirectProject, name: string): Promise<void> {
		if (!participant(name) || scope.session !== this.sessions.id) { return; }
		this.storage.store(this.preference(scope.session, scope.project), name, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		await this.refresh();
	}

	async refresh(): Promise<void> {
		const generation = ++this.generation;
		const live = () => !this._store.isDisposed && generation === this.generation;
		try {
			await this.sessions.ready;
			if (!live()) { return; }
			const session = this.sessions.id;
			const folders = this.workspace.getWorkspace().folders.filter(f => isPlainFolder(f.uri) && !f.uri.authority);
			const results = await Promise.allSettled(folders.map(async f => {
				const folder = f.uri.fsPath;
				const lookup = (name: string) => this.engine.clientAccess(session, folder, name, { kind: 'status' });
				const initial = await lookup('sona');
				const project = initial.project;
				const name = this.storage.get(this.preference(session, project), StorageScope.WORKSPACE, 'sona');
				const access = participant(name) && name !== 'sona' ? await lookup(name) : initial;
				if (access.project !== project) { throw new Error('Project changed. Reopen Chat.'); }
				return { session, project, folder, name: access.name, access };
			}));
			if (!live()) { return; }
			this.projects = [];
			this.problem = folders.length ? '' : 'Open a local project to use Chat.';
			for (const result of results) {
				if (result.status === 'rejected') { this.problem = String(result.reason); continue; }
				const scope = result.value;
				if (!this.projects.some(p => p.project === scope.project)) {
					this.projects.push(scope);
				}
			}
		} catch (error) {
			if (!live()) { return; }
			this.projects = [];
			this.problem = String(error);
		}
		this.history.clear();
		this.changed.fire();
		for (const state of this.rooms.values()) {
			if (state.pending) { void this.checkReceipt(state.room); }
		}
	}

	project(room: Room): DirectProject | undefined {
		return this.projects.find(p => p.session === this.sessions.id && p.session === room.session && p.name === room.name && p.project === room.project);
	}

	agents(scope: DirectProject): readonly IEmAgent[] {
		return this.model.state.agents.filter(a => a.project === scope.project);
	}

	agent(room: Room): IEmAgent | undefined {
		const scope = this.project(room);
		return scope && this.agents(scope).find(a => a.name === room.agent);
	}

	state(room: Room): RoomState {
		const key = roomKey(room);
		let state = this.rooms.get(key);
		if (!state) {
			this.rooms.set(key, state = new RoomState(room, this.storage));
			if (state.pending) { queueMicrotask(() => this.checkReceipt(room)); }
		}
		return state;
	}

	// Group turn envelopes stay in their own conversation, including after reload.
	private grouped = new Set<string>();
	setGroupMessages(ids: Set<string>) {
		if (ids.size === this.grouped.size && Array.from(ids).every(id => this.grouped.has(id))) { return; }
		this.grouped = ids;
		this.history.clear();
		queueMicrotask(() => this.changed.fire());
	}

	thread(room: Room): readonly IEmMessage[] {
		if (!this.agent(room) || this.model.allAgents.some(a => a.name === room.name)) { return []; }
		const key = roomKey(room);
		let list = this.history.get(key);
		if (!list) { this.history.set(key, list = directHistory(room, this.messages).filter(m => !this.grouped.has(m.id) && !(m.reply_to && this.grouped.has(m.reply_to)))); }
		return list;
	}

	questions(room: Room): readonly IEmRequest[] {
		return this.agent(room) ? directQuestions(room, this.model.open).filter(q => !this.grouped.has(q.id)) : [];
	}

	decisions(room: Room): readonly IEmRequest[] {
		return this.agent(room) ? directQuestions(room, this.model.needsYou).filter(q => !this.grouped.has(q.id)) : [];
	}

	edit(room: Room, patch: Partial<Omit<Draft, 'id'>>): void {
		const state = this.state(room);
		if (!this.agent(room) || state.sending || state.pending && !state.pending.cancel) { return; }
		state.draft = { ...state.draft, ...patch };
		state.feedback = '';
		state.save();
		this.changed.fire();
	}

	read(room: Room, ids: readonly number[]): void {
		const incoming = this.thread(room).filter(m => m.from !== room.name);
		if (this.state(room).read(ids, incoming, this.model.hasOlder)) { this.changed.fire(); }
	}

	private confirmLoaded(state: RoomState): boolean {
		const message = this.thread(state.room).find(m => m.id === state.pending?.id);
		return !!message && state.confirm(message);
	}

	/** The model can be stale, project-filtered or paged. A missing row is
	 * inconclusive. Query the supplied ID after the send queue drains. */
	async checkReceipt(room: Room): Promise<void> {
		const state = this.state(room);
		const { pending } = state;
		const scope = this.project(room);
		if (!pending || !scope || this.checking.has(pending)) { return; }
		const current = () => !this._store.isDisposed && state.pending === pending && !state.sending &&
			this.model.state.connected && this.project(room)?.folder === scope.folder && this.agent(room) &&
			!this.model.allAgents.some(a => a.name === room.name);
		if (!current()) { return; }
		if (this.confirmLoaded(state)) { this.changed.fire(); return; }
		this.checking.add(pending);
		try {
			for (const wait of [0, 250, 1000, 3000]) {
				if (wait) { await timeout(wait); }
				if (!current()) { return; }
				const result = await this.engine.clientAccess(room.session, scope.folder, room.name, { kind: 'receipt', ...pending });
				if (!current() || result.project !== room.project || result.name !== room.name) { return; }
				if (result.state === 'unsupported') { state.feedback = result.reason; return; }
				if (result.state !== 'stored' && result.state !== 'absent' && result.state !== 'unsettled') { return; }
				if (result.id !== pending.id) { return; }
				if (result.state === 'unsettled') { continue; }
				if (result.state === 'stored') {
					if (!state.confirm(result.message, true)) { state.feedback = 'Stored message differs from this draft.'; }
				} else if (result.state === 'absent') {
					if (pending.cancel) {
						switch (result.question) {
							case 'open': state.feedback = localize('cancel.open', "Question still open at last check · cancellation not sent"); break;
							case 'closed': state.feedback = localize('cancel.closed', "Question already closed"); break;
							case 'needsYou': state.feedback = localize('cancel.needsYou', "Question needs your decision · see Needs You"); break;
							default: return;
						}
					} else {
						if (state.draft.id !== pending.id) { return; }
						state.feedback = 'Not sent · review and press Send to retry';
					}
					state.pending = undefined;
					state.save();
				}
				return;
			}
		} catch {
			// A missing broker, lost lookup or unsupported reply proves nothing.
		} finally {
			this.checking.delete(pending);
			if (!this._store.isDisposed) { this.changed.fire(); }
		}
	}

	clearUncertain(room: Room, id: string): void {
		const state = this.state(room);
		if (state.sending || state.pending?.id !== id) { return; }
		if (!state.pending.cancel && state.draft.id === id) { state.draft = newDraft(state.draft.kind); }
		state.pending = undefined;
		state.save();
		this.changed.fire();
	}

	async send(room: Room, cancel?: string): Promise<void> {
		const scope = this.project(room);
		const state = this.state(room);
		const { draft } = state;
		if (!scope || !this.trusted || scope.access.state !== 'open' || !this.agent(room) || !this.model.state.connected ||
			state.pending || state.sending || this.model.allAgents.some(a => a.name === room.name)) { return; }
		if (cancel ? !this.questions(room).some(r => r.id === cancel) : !draft.text.trim() || draft.text.length > 4000) { return; }
		if (!cancel && draft.reply && !this.thread(room).some(m => m.id === draft.reply)) {
			state.feedback = 'Load the original message or remove the reply before sending.';
			this.changed.fire();
			return;
		}
		const ticket = scope.access.ticket;
		const id = cancel ? clientMessageId() : draft.id;
		state.pending = { id, cancel };
		state.sending = true;
		state.feedback = '';
		state.save();
		this.changed.fire();
		try {
			// Persist the intent before a reload can lose the response.
			try { await this.storage.flush(); }
			catch {
				state.pending = undefined;
				state.feedback = 'Could not save the draft. Nothing sent.';
				return;
			}
			const live = this.project(room);
			if (this._store.isDisposed || !this.trusted || !this.agent(room) || !this.model.state.connected || live?.access.state !== 'open' || live.access.ticket !== ticket) {
				state.pending = undefined;
				state.feedback = 'Messaging access changed. Review before sending.';
				return;
			}
			if (cancel && !this.questions(room).some(r => r.id === cancel)) {
				state.pending = undefined;
				state.feedback = localize('cancel.changed', "Question status changed. Cancellation not sent.");
				return;
			}
			const result = await this.engine.clientAccess(room.session, scope.folder, room.name, cancel ?
				{ kind: 'send', ticket, id, message: 'cancel', replyTo: cancel } :
				{ kind: 'send', ticket, id, message: draft.kind, to: room.agent, text: draft.text, replyTo: draft.reply });
			if (result.project !== room.project || result.name !== room.name || result.state === 'uncertain') { return; }
			state.pending = undefined;
			if (result.state === 'sent') {
				if (!cancel) { state.draft = newDraft(draft.kind); }
				state.feedback = result.repeat ? 'Already sent · ' + result.id : cancel ? 'Question cancelled' : draft.kind === 'ask' ? 'Question sent' : 'Note sent';
			} else if (result.state === 'refused') {
				state.feedback = result.reason;
			} else {
				state.feedback = result.state === 'readonly' || result.state === 'unsupported' ? result.reason : 'Check messaging access.';
				this.refresh();
			}
		} catch (error) {
			// IPC loss can hide a committed send. Preserve its ID until the outcome is known.
			state.feedback = String(error);
		} finally {
			state.sending = false;
			state.save();
			this.changed.fire();
			if (state.pending) { await this.checkReceipt(room); }
		}
	}
}
