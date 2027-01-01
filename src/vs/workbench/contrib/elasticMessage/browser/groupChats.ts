// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { timeout } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { clientMessageId, messageId } from '../../../../platform/elasticMessage/common/clientAccess.js';
import { IElasticMessageService, IEmMessage } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IAgentSessions } from './agentSessions.js';
import { DirectMessages, DirectProject, IDirectMessages } from './directMessages.js';
import { unavailable } from './eventRules.js';
import { addPost, Group, invitation, Invitation, matchesIntent, Post, settle } from './groupTurns.js';
import { IProjectState } from './projectState.js';

export const IGroupChats = createDecorator<GroupChats>('sonaGroupChats');

/** The paired client owns no worker terminal. No ticket is written to disk.
 * Queues are armed only by the current interaction, never by loading storage. */
export class GroupChats extends Disposable {
	declare readonly _serviceBrand: undefined;
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly busy = new Set<Invitation>();
	private readonly checking = new Set<Invitation>();
	private readonly armed = new Map<Group, string>();
	private session = '';
	private rooms: Group[] = [];
	private readonly key = 'sona.groups.v1.';
	private readonly removedKey = 'sona.groups.removedTurns.v1.';
	private removed = new Set<string>();
	constructor(
		@IDirectMessages readonly direct: DirectMessages,
		@IProjectState private readonly project: IProjectState,
		@IAgentSessions private readonly sessions: IAgentSessions,
		@IStorageService private readonly storage: IStorageService,
		@IElasticMessageService private readonly engine: IElasticMessageService,
	) {
		super();
		this._register(direct.onDidChange(() => this.sync()));
		this._register(project.onDidChange(() => this.sync()));
		this._register(sessions.onDidChange(() => this.sync()));
		void sessions.ready.then(() => this.sync());
	}

	private valid(g: Group) {
		return !this._store.isDisposed && g.session === this.sessions.id && this.rooms.includes(g);
	}

	scope(g: Group) {
		return this.valid(g) ? this.direct.projects.find(p => p.project === g.project && p.name === 'sona' && p.session === g.session) : undefined;
	}

	private ticket(scope: DirectProject | undefined) {
		return scope && scope.access.state === 'open' && this.direct.trusted && this.direct.model.state.connected &&
			!this.direct.model.allAgents.some(a => a.name === 'sona') ? scope.access.ticket : undefined;
	}

	access(members: string[]) {
		const scope = this.forMembers(members);
		const ticket = this.ticket(scope);
		return scope && ticket ? { scope, ticket } : undefined;
	}

	/** A transient confirmation boundary. Never include this in a saved schedule. */
	meetingBinding(attendees: string[]) {
		const agents = this.direct.model.state.agents.filter(a => attendees.includes(a.name));
		const access = this.access(agents.map(a => a.name));
		return access && JSON.stringify([access.scope.session, access.scope.project, access.scope.folder, access.ticket,
			attendees.map(name => agents.find(a => a.name === name)?.pid)]);
	}

	closeMeeting(id: string) {
		const g = this.rooms.find(r => r.id === id);
		if (!g) { return; }
		this.stop(g);
		g.meeting = false;
		this.save(g);
	}

	connected(g: Group) { return !!this.ticket(this.scope(g)); }
	list(scope: DirectProject) { return this.rooms.filter(g => this.scope(g) === scope); }
	find(id: string) { return this.rooms.find(g => g.id === id && this.scope(g)); }

	forMembers(names: readonly string[]) {
		return this.direct.projects.find(p => p.session === this.sessions.id && p.name === 'sona' && names.length &&
			names.every(n => this.direct.agents(p).some(a => a.name === n)));
	}

	create(scope: DirectProject, title: string, names: string[]): Group {
		if (!title.trim() || title.length > 80 || !names.length || names.length > 16 || new Set(names).size !== names.length ||
			names.includes('sona') || this.forMembers(names) !== scope || !this.direct.trusted || this.session !== scope.session) {
			throw new Error('Choose a name and 1–16 workers in the same trusted project as sona.');
		}
		const g: Group = { id: generateUuid(), session: scope.session, project: scope.project, title: title.trim(), members: [...names],
			posts: [], turns: [], queue: [], order: [], draft: '', feedback: '' };
		this.rooms.push(g);
		this.save(g);
		return g;
	}

	canDelete(g: Group) {
		if (!this.scope(g) || !this.direct.trusted || g.meeting || g.queue.length || this.active(g)) { return false; }
		// An expired turn can still be open at the broker.
		const pending = [...this.direct.model.open, ...this.direct.model.needsYou];
		return !g.turns.some(t => this.busy.has(t) || this.checking.has(t) || pending.some(q => q.id === t.sent));
	}

	deleteGroup(g: Group) {
		if (!this.canDelete(g)) { return false; }
		this.stop(g);
		// Retain only broker IDs so deleted turns cannot resurface as direct messages.
		for (const t of g.turns) {
			if (t.sent) { this.removed.add(t.sent); }
			if (t.cancelled) { this.removed.add(t.cancelled); }
		}
		this.storage.store(this.removedKey + this.session, JSON.stringify([...this.removed]), StorageScope.PROFILE, StorageTarget.MACHINE);
		this.rooms.splice(this.rooms.indexOf(g), 1);
		this.persist();
		return true;
	}

	private route() {
		const ids = new Set(this.removed);
		for (const g of this.rooms) {
			for (const t of g.turns) {
				for (const id of [t.id, t.sent, t.cancel, t.cancelled, t.answer]) {
					if (id) { ids.add(id); }
				}
			}
		}
		this.direct.setGroupMessages(ids);
	}

	save(g: Group) {
		if (this.valid(g)) { this.persist(); }
	}

	private persist() {
		this.route();
		this.storage.store(this.key + this.session, JSON.stringify(this.rooms), StorageScope.PROFILE, StorageTarget.MACHINE);
		this.changed.fire();
	}

	mark(g: Group, ids: Set<string>) {
		if (!this.scope(g)) { return; }
		let changed = false;
		for (const post of g.posts) {
			if (!post.seen && ids.has(post.id)) { post.seen = true; changed = true; }
		}
		if (changed) { this.save(g); }
	}

	/** Posting alone has no broker side effect. A new post retires unsent turns. */
	post(g: Group, text: string, order: string[], meeting = false, valid?: () => boolean): Post {
		const scope = this.scope(g);
		const ticket = this.ticket(scope);
		if (!scope || !this.direct.trusted || !text.trim() || text.length > 1500 || order.length > 16 || order.some(n => !g.members.includes(n)) ||
			new Set(order).size !== order.length || order.length && (!ticket || this.active(g) || g.meeting && !meeting)) {
			throw new Error('Review the speaker order, pending turn and messaging access.');
		}
		this.stop(g);
		const post = addPost(g, 'sona', text.trim());
		if (!meeting) { g.draft = ''; g.order = []; }
		g.feedback = order.length ? '' : 'Posted locally. No invitations sent.';
		if (ticket && order.length) {
			this.armed.set(g, ticket);
			g.queue = order.map(agent => ({ agent, pid: this.direct.agents(scope).find(a => a.name === agent)?.pid ?? 0 }));
		}
		this.save(g);
		this.advance(g, post, valid);
		return post;
	}

	/** A single supervised ask uses the exact preview, without the discussion excerpt formatter or an automatic queue. */
	askVerification(g: Group, agent: string, pid: number, id: string, text: string, valid: () => boolean): Invitation {
		const access = this.access([agent]);
		if (!access || access.scope !== this.scope(g) || g.members.length !== 1 || g.members[0] !== agent ||
			!messageId(id) || !text.trim() || text.length > 4000 || this.active(g) || g.meeting || g.queue.length ||
			g.turns.some(t => !t.verification || t.id === id) || this.reason(g, agent, pid) || !valid()) {
			throw new Error('Review the request, assignment, verifier and messaging access again.');
		}
		const prompt = addPost(g, 'sona', text);
		const turn: Invitation = { id, agent, pid, text, prompt: prompt.id, excerpts: [prompt.id], supervised: true,
			verification: true, deadline: Date.now() + 120000, status: 'checking' };
		this.armed.set(g, access.ticket);
		g.turns.push(turn);
		void this.send(g, turn, valid);
		return turn;
	}

	stop(g: Group) {
		g.queue = [];
		this.armed.delete(g);
	}

	active(g: Group) {
		return g.turns.find(t => t.status === 'checking' || t.status === 'waiting' || t.status === 'absent');
	}

	private reason(g: Group, agent: string, pid: number) {
		const s = this.project.snapshot;
		if (!pid || s.session !== g.session || !s.state.agents.some(a => a.name === agent && a.pid === pid && a.project === g.project)) { return 'Offline or changed'; }
		if (!g.meeting && this.project.meeting?.has(agent)) { return 'In a meeting'; }
		return unavailable(s, agent, 'message');
	}

	private advance(g: Group, prompt: Post, valid?: () => boolean) {
		if (this.active(g) || !g.queue.length) { return; }
		if (!this.connected(g) || this.armed.get(g) !== this.ticket(this.scope(g))) {
			this.stop(g);
			g.feedback = 'Access changed. Remaining invitations stopped.';
			this.save(g);
			return;
		}
		while (g.queue.length) {
			const { agent, pid } = g.queue.shift()!;
			const turn = invitation(g, prompt, agent, pid);
			turn.supervised = !!valid || !!g.meeting;
			g.turns.push(turn);
			const reason = this.reason(g, agent, pid);
			if (!reason && this.bound(g, turn)) { void this.send(g, turn, valid); return; }
			turn.status = 'skipped';
			turn.note = reason;
			addPost(g, 'Sona', '@' + agent + ' skipped · ' + reason, 'notice');
		}
		this.save(g);
	}

	private bound(g: Group, t: Invitation) {
		const scope = this.scope(g);
		return scope && this.direct.agents(scope).some(a => a.name === t.agent) && !this.direct.model.allAgents.some(a => a.name === 'sona') ? scope : undefined;
	}

	canCancel(g: Group, t: Invitation) {
		return (t.status === 'waiting' || t.status === 'expired') && !t.answer && (!this.active(g) || this.active(g) === t) && !!t.sent && this.connected(g) && this.direct.model.open.some(r =>
			r.id === t.sent && r.from === 'sona' && r.to === t.agent && r.kind === 'ask');
	}

	cancel(g: Group, t: Invitation) {
		if (!this.canCancel(g, t)) { return; }
		this.stop(g);
		t.cancel = clientMessageId();
		return this.send(g, t);
	}

	retry(g: Group, t: Invitation) {
		if (t.supervised || this.active(g) !== t || t.status !== 'absent' || !this.connected(g) || g.meeting) { return; }
		this.stop(g);
		this.armed.set(g, this.ticket(this.scope(g))!);
		t.deadline = Date.now() + 120000;
		return this.send(g, t);
	}

	private accepted(t: Invitation, id: string) {
		if (t.cancel) { t.cancelled = id; t.status = 'cancelled'; }
		else { t.sent = id; t.status = 'waiting'; }
		t.note = undefined;
	}

	private async send(g: Group, t: Invitation, valid?: () => boolean) {
		const scope = this.bound(g, t);
		const ticket = this.ticket(scope);
		if (this.busy.has(t) || !scope || !ticket) { return; }
		this.lookedUp.delete(t);
		this.busy.add(t);
		t.status = 'checking';
		t.note = 'Saving invitation…';
		this.save(g);
		let attempted = false;
		try {
			await this.storage.flush();
			if (this.bound(g, t)?.folder !== scope.folder || this.ticket(this.scope(g)) !== ticket || this.active(g) !== t ||
				(t.cancel ? !this.direct.model.open.some(r => r.id === t.sent && r.from === 'sona' && r.to === t.agent && r.kind === 'ask') :
					this.armed.get(g) !== ticket || valid && !valid() || this.reason(g, t.agent, t.pid) || g.posts.findLast(p => p.kind === 'post')?.id !== t.prompt)) {
				throw new Error('Review the latest post, worker and access before inviting again.');
			}
			attempted = true;
			const result = await this.engine.clientAccess(g.session, scope.folder, 'sona', t.cancel ?
				{ kind: 'send', id: t.cancel, message: 'cancel', ticket, replyTo: t.sent! } :
				{ kind: 'send', id: t.id, message: 'ask', ticket, to: t.agent, text: t.text });
			if (!this.valid(g) || t.answer) { return; }
			if (result.name !== 'sona' || result.project !== g.project || result.state === 'uncertain') { return; }
			if (result.state === 'sent' && messageId(result.id)) { this.accepted(t, result.id); }
			else {
				attempted = false;
				if (result.state !== 'refused') { void this.direct.refresh(); }
				throw new Error(result.state === 'refused' || result.state === 'readonly' || result.state === 'unsupported' ? result.reason : 'Connect as sona and review access.');
			}
		} catch (error) {
			if (!attempted) {
				this.stop(g);
				t.status = t.cancel ? 'waiting' : 'skipped';
				t.cancel = undefined;
				t.note = String(error);
				g.feedback = '@' + t.agent + ' · ' + t.note;
			}
		} finally {
			this.busy.delete(t);
			if (this.valid(g)) {
				if (t.status === 'checking') { t.note = 'Delivery unknown. Check receipt before retrying.'; }
				this.save(g);
				this.sync();
				this.project.refresh();
			}
		}
	}

	private readonly lookedUp = new WeakSet<Invitation>();

	async check(g: Group, t: Invitation) {
		const scope = this.bound(g, t);
		if (!scope || this.busy.has(t) || this.checking.has(t) || t.status !== 'checking' || !this.direct.model.state.connected) { return; }
		this.checking.add(t);
		this.lookedUp.add(t);
		const id = t.cancel ?? t.id;
		const current = () => this.direct.model.state.connected && this.bound(g, t)?.folder === scope.folder &&
			t.status === 'checking' && (t.cancel ?? t.id) === id && !this.busy.has(t);
		try {
			for (const wait of [0, 250, 1000, 3000]) {
				if (wait) { await timeout(wait); }
				if (!current()) { return; }
				const receipt = await this.engine.clientAccess(g.session, scope.folder, 'sona', { kind: 'receipt', id, cancel: t.cancel ? t.sent : undefined });
				if (!current() || receipt.project !== g.project || receipt.name !== 'sona') { return; }
				if (receipt.state !== 'stored' && receipt.state !== 'absent' && receipt.state !== 'unsettled') { return; }
				if (receipt.id !== id) { return; }
				if (receipt.state === 'unsettled') { continue; }
				if (receipt.state === 'stored') {
					if (matchesIntent(t, receipt.message, true)) { this.accepted(t, receipt.message.id); }
					return;
				}
				this.stop(g);
				if (t.cancel) {
					t.cancel = undefined;
					t.status = receipt.question === 'closed' ? 'expired' : 'waiting';
					t.note = 'Cancellation absent · question ' + receipt.question;
				} else if (t.supervised) {
					t.status = 'skipped';
					t.note = 'Invitation not sent.';
					addPost(g, 'Sona', '@' + t.agent + ' skipped · ' + t.note, 'notice');
				} else {
					t.status = 'absent';
					t.note = 'Not sent. Review before retrying.';
				}
				return;
			}
			t.note = 'Receipt still unsettled. Check again later.';
		} catch {
			if (current()) { t.note = 'Receipt unavailable. Check again after reconnecting.'; }
		} finally {
			this.checking.delete(t);
			if (this.valid(g)) {
				this.save(g);
				this.sync();
				this.project.refresh();
			}
		}
	}

	private sync() {
		if (this._store.isDisposed) { return; }
		if (this.session !== this.sessions.id) {
			this.session = this.sessions.id;
			this.armed.clear();
			const saved = this.storage.getObject<Group[]>(this.key + this.session, StorageScope.PROFILE);
			const removed = this.storage.getObject<string[]>(this.removedKey + this.session, StorageScope.PROFILE);
			this.removed = new Set(Array.isArray(removed) ? removed.filter(messageId) : []);
			this.rooms = Array.isArray(saved) ? saved.filter(g => g?.session === this.session && Array.isArray(g.members) &&
				Array.isArray(g.posts) && Array.isArray(g.turns) && Array.isArray(g.queue) && Array.isArray(g.order)) : [];
			for (const g of this.rooms) {
				if (g.queue.length || g.meeting) { g.feedback = 'Interrupted. Review outstanding questions before inviting again.'; }
				g.queue = [];
				g.meeting = false;
				for (const t of g.turns) {
					if (t.supervised && t.status === 'absent') { t.status = 'skipped'; t.note = 'Invitation not sent.'; }
				}
			}
			this.route();
			this.changed.fire();
		}
		if (!this.rooms.length) { return; }
		const history = this.direct.model.threads.flatMap(t => t.messages);
		const byId = new Map(history.map(m => [m.id, m]));
		const answers = new Map<string, IEmMessage[]>();
		for (const m of history) {
			if (m.kind !== 'reply' || !m.reply_to) { continue; }
			const rows = answers.get(m.reply_to) ?? [];
			rows.push(m);
			answers.set(m.reply_to, rows);
		}
		for (const g of this.rooms) {
			const scope = this.scope(g);
			if (this.armed.has(g) && this.ticket(scope) !== this.armed.get(g)) {
				if (g.queue.length) { g.feedback = 'Connection changed. Remaining invitations stopped.'; }
				this.stop(g);
				this.save(g);
			}
			for (const t of g.turns) {
				if (t.answer || t.status === 'skipped' || this.busy.has(t)) { continue; }
				if (!this.direct.model.state.connected || !scope) { this.lookedUp.delete(t); continue; }
				if (!this.bound(g, t)) { this.lookedUp.delete(t); continue; }
				if (t.status === 'checking') {
					const m = byId.get(t.cancel ?? t.id);
					if (m && matchesIntent(t, m, false)) { this.accepted(t, m.id); this.save(g); }
					else if (!this.lookedUp.has(t)) { void this.check(g, t); }
				}
				const waiting = t.status === 'waiting';
				if (t.sent && answers.get(t.sent)?.some(m => settle(g, t, m))) {
					const prompt = g.posts.find(p => p.id === t.prompt);
					this.save(g);
					if (waiting && prompt && g.turns.at(-1) === t) {
						if (t.deadline <= Date.now()) { this.stop(g); this.save(g); }
						else if (g.queue.length) {
							// A fast restart can change the broker epoch between two connected snapshots.
							void this.direct.refresh().then(() => {
								if (this.valid(g) && g.turns.at(-1) === t && this.armed.has(g)) { this.advance(g, prompt); }
							});
						}
					}
					// Let the scheduler see the matched answer even if its listener ran first.
					queueMicrotask(() => { if (this.valid(g)) { this.project.refresh(); } });
				} else if (waiting && t.deadline <= Date.now()) {
					t.status = 'expired';
					t.note = 'Time expired. Check outstanding requests before inviting again.';
					this.stop(g);
					this.save(g);
				}
			}
		}
	}

	/** Send only explicitly entered, individual takeaways. A note has no automatic retry. */
	async takeaway(g: Group, agent: string, pid: number, text: string) {
		const scope = this.scope(g);
		const ticket = this.ticket(scope);
		if (!scope || !ticket || !text.trim() || !g.meeting || !g.members.includes(agent)) { throw new Error('Check messaging access.'); }
		const note = addPost(g, 'Sona', 'Private takeaway for @' + agent + ' · delivery unconfirmed', 'notice');
		this.save(g);
		await this.storage.flush();
		if (!g.meeting || this.ticket(this.scope(g)) !== ticket || this.reason(g, agent, pid)) { throw new Error('Attendance or access changed.'); }
		const result = await this.engine.clientAccess(g.session, scope.folder, 'sona', {
			kind: 'send', message: 'inform', ticket, id: note.id, to: agent, text: 'Decision for your scope: ' + text.slice(0, 500)
		});
		if (result.state !== 'sent' || result.name !== 'sona' || result.project !== g.project) { throw new Error('Check Conversations.'); }
		note.text = 'Private takeaway sent to @' + agent;
		this.save(g);
	}
}
