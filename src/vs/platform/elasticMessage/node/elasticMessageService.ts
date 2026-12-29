/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import { candidateDesign } from './candidateDesign.js';
import { agentWorktree } from './agentWorktree.js';
import { mergeBuild } from './mergeBuild.js';
import { spawn } from 'child_process';
import { promises } from 'fs';
import { createConnection, Socket } from 'net';
import { homedir } from 'os';
import { DeferredPromise, RunOnceScheduler } from '../../../base/common/async.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, DisposableMap } from '../../../base/common/lifecycle.js';
import { FileAccess } from '../../../base/common/network.js';
import { equals } from '../../../base/common/objects.js';
import { join } from '../../../base/common/path.js';
import { localize } from '../../../nls.js';
import { ILogService } from '../../log/common/log.js';
import { IElasticMessageService, IEmAgent, IEmCommand, IEmMessage, IEmPage, IEmRequest, IEmState, SESSION_ID } from '../common/elasticMessage.js';
import { commandsOf, listProcesses } from './agentCommands.js';

const POLL = 1000;
const TIMEOUT = 5000;
/** A broker that does not come up is not started again and again. */
const START_AGAIN_AFTER = 30_000;

/** One connection to the broker's socket: a JSON object per line in each direction. */
export class BrokerConnection extends Disposable {

	private readonly calls = new Map<number, DeferredPromise<unknown>>();
	private lastId = 0;
	private rest = '';
	private closed: Error | undefined;

	private constructor(private readonly socket: Socket) {
		super();
		socket.setEncoding('utf8');
		socket.on('data', data => this.read(String(data)));
		socket.on('error', error => this.fail(error));
		socket.on('close', () => this.fail(new Error('The broker closed the connection.')));
	}

	static open(path: string): Promise<BrokerConnection> {
		return new Promise((resolve, reject) => {
			const socket = createConnection(path);
			socket.once('error', reject);
			socket.once('connect', () => {
				socket.off('error', reject);
				resolve(new BrokerConnection(socket));
			});
		});
	}

	call<T>(method: string, params: object): Promise<T> {
		if (this.closed) {
			return Promise.reject(this.closed);
		}
		const id = ++this.lastId;
		const result = new DeferredPromise<unknown>();
		this.calls.set(id, result);
		// Not only this call is lost: later answers could not be trusted to be in time either.
		const timer = setTimeout(() => this.fail(new Error(`The broker did not answer ${method}.`)), TIMEOUT);
		this.socket.write(JSON.stringify({ v: 'em/0.3', id, method, params }) + '\n');
		return result.p.finally(() => clearTimeout(timer)) as Promise<T>;
	}

	private read(data: string): void {
		const lines = (this.rest + data).split('\n');
		this.rest = lines.pop()!;
		for (const line of lines) {
			let answer: { id: number; result?: unknown; error?: { message: string } } | null;
			try {
				answer = JSON.parse(line);
			} catch {
				return this.fail(new Error('The broker sent something that is not JSON.'));
			}
			if (typeof answer?.id !== 'number') {
				return this.fail(new Error('The broker sent something that is no answer.'));
			}
			const call = this.calls.get(answer.id);
			this.calls.delete(answer.id);
			if (answer.error) {
				call?.error(new Error(answer.error.message));
			} else {
				call?.complete(answer.result);
			}
		}
	}

	private fail(error: Error): void {
		if (this.closed) {
			return;
		}
		this.closed = error;
		this.socket.destroy();
		for (const call of this.calls.values()) {
			call.error(error);
		}
		this.calls.clear();
	}

	override dispose(): void {
		this.fail(new Error('Closed.'));
		super.dispose();
	}
}

/** The version of the engine's store that this Sona knows. */
const STORE = 3;

/** The version of a store, or 0 if there is none yet. It is in the first bytes of the file, so nothing opens it for that. */
async function storeVersion(home: string): Promise<number> {
	try {
		const file = await promises.open(join(home, 'em.db'), 'r');
		try {
			const { buffer, bytesRead } = await file.read(Buffer.alloc(4), 0, 4, 60);
			return bytesRead === 4 ? buffer.readUInt32BE(0) : 0;
		} finally {
			await file.close();
		}
	} catch {
		return 0;
	}
}

const NOTHING: IEmState = { connected: false, agents: [], requests: [] };

/** Watches the broker of one folder while somebody listens. */
export class BrokerWatch extends Disposable {

	private readonly watching = { onDidAddFirstListener: () => this.poll.schedule(0), onDidRemoveLastListener: () => this.rest() };
	private readonly _onDidChangeState = this._register(new Emitter<IEmState>(this.watching));
	readonly onDidChangeState = this._onDidChangeState.event;
	private readonly _onDidReceiveMessages = this._register(new Emitter<readonly IEmMessage[]>());
	readonly onDidReceiveMessages = this._onDidReceiveMessages.event;

	private readonly poll = this._register(new RunOnceScheduler(() => this.update(), POLL));
	private connection: BrokerConnection | undefined;
	private connecting: Promise<BrokerConnection> | undefined;
	private state = NOTHING;
	/** The newest message that somebody has read. */
	private seq: number | undefined;
	private started = -Infinity;

	constructor(
		private readonly home: string,
		private readonly program: string,
		private readonly logService: ILogService,
	) {
		super();
	}

	get watched(): boolean {
		return this._onDidChangeState.hasListeners();
	}

	async getState(): Promise<IEmState> {
		return this.state;
	}

	async getMessages(before?: number): Promise<IEmPage> {
		const page = await (await this.connect()).call<IEmPage>('messages.list', { limit: 200, before });
		if (before === undefined && this.seq === undefined) {
			this.seq = page.messages.at(-1)?.seq ?? 0;
		}
		return page;
	}

	private connect(): Promise<BrokerConnection> {
		if (this.connection) {
			return Promise.resolve(this.connection);
		}
		this.connecting ??= BrokerConnection.open(join(this.home, 'broker.sock')).then(connection => {
			if (this._store.isDisposed) {
				connection.dispose();
				throw new Error('Closed.');
			}
			return this.connection = connection;
		}).finally(() => this.connecting = undefined);
		return this.connecting;
	}

	private async update(): Promise<void> {
		try {
			const broker = await this.connect();
			const [agents, requests] = await Promise.all([broker.call<IEmAgent[]>('participants.list', {}), broker.call<IEmRequest[]>('requests.list', {})]);
			if (!this.watched) {
				return this.rest(); // the last one left meanwhile
			}
			this.setState({ connected: true, agents, requests });
			for (let more = this.seq !== undefined; more;) {
				const page = await broker.call<IEmPage>('messages.list', { after: this.seq, limit: 200 });
				more = page.more && !!page.messages.length;
				if (page.messages.length) {
					this.seq = page.messages.at(-1)!.seq;
					this._onDidReceiveMessages.fire(page.messages);
				}
			}
		} catch (error) {
			this.disconnect();
			// The first agent makes the folder. Until then there is nothing to ask, and no broker to start.
			const empty = !await promises.access(this.home).then(() => true, () => false);
			this.setState(empty ? { connected: true, agents: [], requests: [] } : { connected: false, problem: await this.start(error), agents: [], requests: [] });
		}
		if (this._onDidChangeState.hasListeners() && !this._store.isDisposed) {
			this.poll.schedule();
		}
	}

	/** Starts the broker that comes with Sona if none is there. Returns what to tell the person. */
	private async start(error: NodeJS.ErrnoException): Promise<string> {
		if (error.code !== 'ENOENT' && error.code !== 'ECONNREFUSED') {
			this.logService.warn('[elasticMessage]', error.message);
			return error.message;
		}
		if (!await promises.access(this.program).then(() => true, () => false)) {
			return localize('noBroker', "The Elastic Message broker is not running. It starts with the first agent: em run claude --name NAME");
		}
		const version = await storeVersion(this.home);
		if (version && version !== STORE) {
			return localize('oldStore', "This session was made with another version of Elastic Message and cannot be opened by this one. Nothing in it was changed.");
		}
		if (Date.now() - this.started > START_AGAIN_AFTER) {
			this.started = Date.now();
			// It belongs to the agents and not to this window, so it outlives Sona. A second one leaves by itself.
			const broker = spawn(this.program, ['--home', this.home, 'broker'], { detached: true, stdio: 'ignore' });
			broker.on('error', error => this.logService.error('[elasticMessage] the broker did not start', error));
			broker.unref();
		}
		return localize('startingBroker', "Starting the Elastic Message broker…");
	}

	private setState(state: IEmState): void {
		if (!equals(this.state, state)) {
			this.state = state;
			this._onDidChangeState.fire(state);
		}
	}

	private disconnect(): void {
		this.connection?.dispose();
		this.connection = undefined;
	}

	/** Nobody watches. An open connection would keep the broker alive, and what was seen last will not be true later. */
	private rest(): void {
		this.state = NOTHING;
		this.poll.cancel();
		this.disconnect();
	}

	override dispose(): void {
		this.disconnect();
		super.dispose();
	}
}

export class ElasticMessageService extends Disposable implements IElasticMessageService {

	declare readonly _serviceBrand: undefined;

	private readonly watches = this._register(new DisposableMap<string, BrokerWatch>());

	constructor(
		private readonly home: string = process.env['EM_HOME'] ? join(process.env['EM_HOME'], 'sessions') : join(homedir(), '.sona', 'sessions'),
		private readonly program: string = join(FileAccess.asFileUri('').fsPath, '..', 'bin', 'em'),
		@ILogService private readonly logService: ILogService,
	) {
		super();
	}

	onDynamicDidChangeState(session: string): Event<IEmState> {
		return this.watch(session).onDidChangeState;
	}

	onDynamicDidReceiveMessages(session: string): Event<readonly IEmMessage[]> {
		return this.watch(session).onDidReceiveMessages;
	}

	async getState(session: string): Promise<IEmState> {
		return this.watch(session).getState();
	}

	async getMessages(session: string, before?: number): Promise<IEmPage> {
		return this.watch(session).getMessages(before);
	}

	async getCommands(session: string): Promise<{ [agent: string]: readonly IEmCommand[] }> {
		const agents = (await this.watch(session).getState()).agents.filter(({ state, pid }) => state !== 'gone' && pid);
		const table = agents.length ? await listProcesses() : '';
		return Object.fromEntries(agents.map(({ name, pid }) => [name, commandsOf(table, pid!)]));
	}

	getCandidateDesign(folder: string, commit: string) {
		return candidateDesign(folder, commit);
	}

	agentWorktree(folder: string, session: string, name: string, create: boolean) {
		return agentWorktree(folder, session, name, create);
	}

	getMergeBuild(folder: string, source: string, target: string) {
		return mergeBuild(folder, source, target);
	}

	async getHome(): Promise<string> {
		return this.home;
	}

	async getOpen(): Promise<string[]> {
		return [...this.watches].filter(([, watch]) => watch.watched).map(([session]) => session);
	}

	private watch(session: string): BrokerWatch {
		if (!SESSION_ID.test(session)) {
			throw new Error('Not a session.');
		}
		let watch = this.watches.get(session);
		if (!watch) {
			this.watches.set(session, watch = new BrokerWatch(join(this.home, session), this.program, this.logService));
		}
		return watch;
	}
}
