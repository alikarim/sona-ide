// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { promises } from 'fs';
import { Sequencer } from '../../../base/common/async.js';
import { dirname, join } from '../../../base/common/path.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { ClientCommand, ClientResult, isClientCommand, messageId, participant, Receipt, ReceiptQuery } from '../common/clientAccess.js';
import { IEmRequest } from '../common/elasticMessage.js';
import { BrokerConnection, BrokerRefusal } from './brokerConnection.js';

/** Supplied inside the shared process by the session-bound IPC channel. */
export type ClientWindow = (folder: string) => Promise<boolean>;

/** Same resolution as em_client::project_at. Linked worktrees have a .git file. */
export async function clientProject(folder: string): Promise<string> {
	const path = await promises.realpath(folder);
	if (!(await promises.stat(path)).isDirectory()) { throw new Error('Choose a project folder.'); }
	for (let at = path; ; at = dirname(at)) {
		if (await promises.stat(join(at, '.git')).then(() => true, () => false)) { return at; }
		if (at === dirname(at)) { return path; }
	}
}

type Scope = { name: string; project: string };
interface Link {
	scope: Scope;
	folder: string;
	socket: BrokerConnection;
	window: ClientWindow;
	ticket: string;
	epoch: string;
	pending?: { request: string; deadline: number; expires: number; timer?: ReturnType<typeof setTimeout> };
}

const again = 'Messaging access ended. Connect again to request approval.';
const changed = 'The window, project or session changed. Start a new request in the current project.';
const upgrade = 'This broker does not support paired messaging. History is still available. Upgrade the session broker to enable sending.';

async function epoch(socket: BrokerConnection): Promise<string> {
	// An instantaneous cursor read on this socket. The long poll belongs to BrokerWatch.
	const result = await socket.call<{ epoch: string }>('changes.wait', { seconds: 0 });
	if (typeof result?.epoch !== 'string' || !result.epoch || result.epoch.length > 64) { throw new Error('Invalid broker epoch.'); }
	return result.epoch;
}

async function open(socket: BrokerConnection, scope: Scope) {
	const reply = await socket.call<{ state: string; request: string; expires_in_s: number; name: string; project: string }>('client.open', scope);
	if (reply?.state === 'open' && reply.name === scope.name && reply.project === scope.project) { return undefined; }
	if (reply?.state === 'pending' && typeof reply.request === 'string' && /^pair_[0-9A-Z]{10,26}$/.test(reply.request) &&
		Number.isInteger(reply.expires_in_s) && reply.expires_in_s >= 0 && reply.expires_in_s <= 60) {
		return { request: reply.request, seconds: reply.expires_in_s };
	}
	throw new Error('The broker returned a different participant, project or pairing.');
}

/** A pool belongs to one managed session. No caller can supply a home, socket or process ID. */
export class ClientPool {
	private readonly links = new Map<string, Link>();
	private readonly queue = new Sequencer();
	private generation = 0;
	private readonly path: string;

	constructor(home: string) { this.path = join(home, 'broker.sock'); }

	/** Stop admitting work immediately. Drain close before another window can use the same process grant. */
	release(): Promise<void> {
		this.generation++;
		return this.queue.queue(async () => {
			for (const [key, link] of this.links) { await this.close(key, link).catch(() => undefined); }
		});
	}

	private forget(key: string, link: Link): void {
		if (link.pending?.timer) { clearTimeout(link.pending.timer); }
		link.socket.dispose();
		if (this.links.get(key) === link) { this.links.delete(key); }
	}

	private async close(key: string, link: Link): Promise<void> {
		try {
			if (link.socket.ended) {
				if (link.pending) { return; }
				link.socket.dispose();
				link.socket = await BrokerConnection.open(this.path);
				if (await epoch(link.socket) !== link.epoch) { return; }
			}
			// An approval can have landed just before disconnect. Bind it before closing.
			if (!await open(link.socket, link.scope)) { await link.socket.call('client.close', {}); }
		} finally {
			this.forget(key, link);
		}
	}

	private keepAlive(key: string, link: Link): void {
		const pending = link.pending!;
		if (pending.timer) { clearTimeout(pending.timer); }
		pending.timer = setTimeout(() => {
			if (this.links.get(key) !== link || link.pending !== pending) { return; }
			void this.run(link.folder, link.scope.name, { kind: 'check', ticket: link.ticket }, link.window).catch(() => this.queue.queue(async () => {
				if (this.links.get(key) === link) { await this.close(key, link).catch(() => undefined); }
			}));
		}, Math.max(1, Math.min(15_000, pending.deadline - performance.now())));
	}

	/** Run behind any in-flight send, including when a renderer reloads. A lookup
	 * can use an unapproved socket and must not create a pairing or replay a send. */
	private async receipt(scope: Scope, query: ReceiptQuery, link?: Link): Promise<Receipt> {
		const socket = link && !link.socket.ended ? link.socket : await BrokerConnection.open(this.path);
		try {
			const { id, cancel } = query;
			const reply = await socket.call<Receipt>('client.receipt', { scope, id });
			if (reply?.id !== id) { throw new Error('Mismatched receipt ID.'); }
			if (reply.state === 'stored' && messageId(reply.message?.id) && reply.message.from === scope.name) { return reply; }
			if (reply.state === 'unsettled') { return { state: 'unsettled', id }; }
			if (reply.state !== 'absent') { throw new Error('Invalid broker receipt.'); }
			if (!cancel) { return { state: 'absent', id }; }
			// Only a fresh list after the ordered lookup can settle a missing cancel.
			const requests = await socket.call<IEmRequest[]>('requests.list', {});
			if (!Array.isArray(requests) || requests.some(r => !messageId(r?.id))) { throw new Error('Invalid request list.'); }
			const question = requests.find(r => r.id === cancel);
			if (!question) { return { state: 'absent', id, question: 'closed' }; }
			if (question.kind !== 'ask' || question.from !== scope.name) { throw new Error('Mismatched question.'); }
			switch (question.state) {
				case 'open': return { state: 'absent', id, question: 'open' };
				case 'uncertain':
				case 'escalated': return { state: 'absent', id, question: 'needsYou' };
				default: throw new Error('Unexpected question state.');
			}
		} finally {
			if (socket !== link?.socket) { socket.dispose(); }
		}
	}

	run(folder: string, name: string, command: ClientCommand, window: ClientWindow): Promise<ClientResult> {
		const generation = this.generation;
		return this.queue.queue(async () => {
			if (generation !== this.generation || !participant(name) || !isClientCommand(command) || !(await window(folder))) {
				throw new Error(changed);
			}
			const project = await clientProject(folder).catch(() => undefined);
			// The same folder can acquire a nearer .git, be replaced by a symlink or disappear while the prompt is open.
			for (const [key, prior] of this.links) {
				if (prior.scope.name === name && prior.folder === folder && prior.scope.project !== project) {
					await this.close(key, prior);
				}
			}
			if (!project) { throw new Error('The original project folder is unavailable.'); }
			const scope = { name, project };
			const info = { ...scope, pid: process.pid };
			const key = JSON.stringify([name, project]);
			const readonly = (reason: string): ClientResult => ({ ...info, state: 'readonly', reason });
			let link = this.links.get(key);
			const current = async () => generation === this.generation && await window(folder) &&
				await clientProject(folder) === project && generation === this.generation;
			if (!await current()) { throw new Error(changed); }
			if (command.kind === 'receipt') {
				try {
					const result = await this.receipt(scope, command, link);
					if (!await current()) { throw new Error(changed); }
					return { ...result, ...info };
				} catch (error) {
					if (error instanceof BrokerRefusal && error.unsupported) {
						return { ...info, state: 'unsupported', reason: 'This broker lacks receipt lookup. Check history before clearing.' };
					}
					throw error;
				}
			}
			if (command.kind !== 'status' && command.kind !== 'connect' && command.ticket !== link?.ticket) { return readonly(again); }
			if (!link && command.kind !== 'connect') { return readonly('Connect to send as ' + name + '. History is available without approval.'); }
			if (link && command.kind === 'disconnect') {
				await this.close(key, link);
				return readonly('Disconnected. A registered route can still receive notes in history.');
			}
			const started = performance.now();
			try {
				const fresh = !link;
				if (!link) {
					const socket = await BrokerConnection.open(this.path);
					link = { scope, folder, window, socket, epoch: '', ticket: generateUuid() };
					this.links.set(key, link);
				}
				const pending = link.pending;
				if (pending && (link.socket.ended || started >= pending.deadline || !await link.window(link.folder) ||
					await clientProject(link.folder) !== project)) {
					await this.close(key, link);
					return readonly('Pairing expired or its original connection changed. Connect again.');
				}
				if (link.socket.ended) {
					link.socket.dispose();
					link.socket = await BrokerConnection.open(this.path);
				}
				const broker = await epoch(link.socket);
				if (link.epoch && link.epoch !== broker) {
					this.forget(key, link);
					return readonly('The broker restarted. Connect again to approve the new broker.');
				}
				link.epoch = broker;
				const request = await open(link.socket, scope);
				if (!await current() || (pending && performance.now() >= pending.deadline)) {
					await this.close(key, link);
					return readonly(changed);
				}
				if (request) {
					if (!fresh && pending?.request !== request.request) {
						this.forget(key, link);
						return readonly(again);
					}
					const duration = request.seconds * 1000;
					link.pending ??= { request: request.request, deadline: started + duration, expires: Date.now() + duration - (performance.now() - started) };
					if (!request.seconds || performance.now() >= link.pending.deadline) {
						this.forget(key, link);
						return readonly('Pairing expired. Connect again.');
					}
					this.keepAlive(key, link);
					return { ...info, state: 'pending', ticket: link.ticket, request: request.request, expires: link.pending.expires };
				}
				if (pending?.timer) { clearTimeout(pending.timer); }
				link.pending = undefined;
				if (pending && command.kind === 'send') { return readonly('Approval just completed. Review the message before sending.'); }
				if (command.kind !== 'send') {
					return { ...info, state: 'open', ticket: link.ticket };
				}

				// One write attempt. Losing the acknowledgement cannot tell us whether the broker committed it.
				const { id, message, replyTo } = command;
				const draft = {
					id, kind: message, reply_to: replyTo,
					to: message === 'cancel' ? [] : [command.to],
					parts: [{ type: 'text', text: message === 'cancel' ? 'Question cancelled.' : command.text }]
				};
				try {
					const result = await link.socket.call<{ id: string; repeat: boolean; note: string }>('message.send', draft);
					if (!messageId(result?.id) || typeof result.repeat !== 'boolean' || typeof result.note !== 'string' ||
						(!result.repeat && result.id !== id)) { throw new Error('Unexpected send receipt.'); }
					return { ...info, state: 'sent', id: result.id, note: result.note, repeat: result.repeat };
				} catch (error) {
					if (error instanceof BrokerRefusal) { throw error; }
					link.socket.dispose();
					return { ...info, state: 'uncertain', id };
				}
			} catch (error) {
				if (error instanceof BrokerRefusal && !error.unsupported && command.kind === 'send' && error.reason !== 'denied') {
					return { ...info, state: 'refused', reason: error.message };
				}
				if (link) { this.forget(key, link); }
				if (error instanceof BrokerRefusal && error.unsupported) { return { ...info, state: 'unsupported', reason: upgrade }; }
				if (error instanceof BrokerRefusal && error.message.includes('already belongs to an agent')) {
					return readonly('A worker already owns ' + name + ' in this session. Choose another participant name.');
				}
				if (error instanceof Error && /^(ENOENT|ECONNREFUSED)$/.test((error as NodeJS.ErrnoException).code ?? '')) {
					return readonly('No broker is available. Start a worker in this session before connecting.');
				}
				return readonly(error instanceof Error ? error.message : again);
			}
		});
	}
}
