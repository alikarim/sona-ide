/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import { Composer } from './composer.js';
import type { IScopeRequest } from '../common/taskScope.js';
import { taskCheckout } from './taskScope.js';
import { candidateDiff } from './candidateDiff.js';
import { candidateDesign } from './candidateDesign.js';
import { URI } from '../../../base/common/uri.js';
import { agentWorktree, inspectWorktree, listenerWorktrees, teamBase } from './agentWorktree.js';
import { measureReview } from './telemetryMetrics.js';
import { InferencePool } from './inference.js';
import type { IModelSettings } from '../common/inference.js';
import { mergeBuild } from './mergeBuild.js';
import { spawn } from 'child_process';
import { constants, promises } from 'fs';
import { BrokerConnection, BrokerRefusal, TIMEOUT } from './brokerConnection.js';
import { ClientPool, ClientWindow } from './clientPool.js';
import { ClientCommand } from '../common/clientAccess.js';
import { homedir } from 'os';
import { RunOnceScheduler, timeout } from '../../../base/common/async.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, DisposableMap } from '../../../base/common/lifecycle.js';
import { FileAccess } from '../../../base/common/network.js';
import { equals } from '../../../base/common/objects.js';
import { join } from '../../../base/common/path.js';
import { localize } from '../../../nls.js';
import { ILogService } from '../../log/common/log.js';
import { IElasticMessageService, IEmAgent, IEmDraft, IProcessReport, IEmMessage, IEmPage, IEmRequest, IEmState, ITeamHost, SESSION_ID } from '../common/elasticMessage.js';
import { TelemetryCollector } from './telemetryCollector.js';
import { listProcesses, parse as parseProcesses } from './agentCommands.js';
import { ListenerDirectories, ProcessInventory, scanProcesses } from './processInventory.js';

const POLL = 1000;
export { BrokerConnection } from './brokerConnection.js';
// Renew before the broker's 30s idle socket timeout on the ordinary RPC connection.
const WATCH_SECONDS = 20;
const COALESCE = 75;

interface Cursor { epoch: string; rev: number; changed: boolean; reach?: boolean }
function cursor(value: Cursor): Cursor {
	if (!value || typeof value.epoch !== 'string' || !value.epoch || value.epoch.length > 64 ||
		!Number.isSafeInteger(value.rev) || value.rev < 0 || typeof value.changed !== 'boolean') {
		throw new Error('Invalid broker change cursor.');
	}
	return value;
}
/** A broker that does not come up is not started again and again. */
const START_AGAIN_AFTER = 30_000;

/** The version of the engine's store that this Sona knows. */
const STORE = 3;

/** The version of a store, or 0 if there is none yet. It is in the first bytes of the file, so nothing opens it for that. */
async function storeVersion(home: string): Promise<number> {
	try {
		const file = await promises.open(join(home, 'em.db'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		try {
			if (!(await file.stat()).isFile()) { return -1; }
			const { buffer, bytesRead } = await file.read(Buffer.alloc(100), 0, 100, 0);
			if (bytesRead !== 100 || !buffer.subarray(0, 16).equals(Buffer.from('SQLite format 3\0'))) { return -1; }
			// A newly initialized WAL database can still have zero in the base file.
			return buffer.readUInt32BE(60);
		} finally {
			await file.close();
		}
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 0 : -1;
	}
}

const NOTHING: IEmState = { connected: false, agents: [], requests: [] };

/** Watches the broker of one folder while somebody listens. */
export class BrokerWatch extends Disposable {
	readonly clients: ClientPool;
	inventory = new ProcessInventory();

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
		private readonly observe?: (agents: readonly IEmAgent[]) => void,
	) {
		super();
		this.clients = new ClientPool(home);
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

	/** Only retry connecting to a cold socket. No pairing or send has been issued. */
	private async readyForBroker(connection: 'shared' | 'probe'): Promise<BrokerConnection | undefined> {
		const generation = this.generation;
		const until = performance.now() + 1500;
		let start = connection === 'probe';
		while (this.watched && this.generation === generation && !this._store.isDisposed) {
			try {
				return await (connection === 'probe' ? this.open() : this.connect());
			} catch (error) {
				const code = (error as NodeJS.ErrnoException).code;
				if (code !== 'ENOENT' && code !== 'ECONNREFUSED') { throw error; }
				if (performance.now() >= until || !await promises.access(this.home).then(() => true, () => false)) { return; }
				// An agent launch can create the session folder between polls.
				if (start && this.generation === generation) {
					await this.start(error);
					start = false;
				}
				await timeout(50);
			}
		}
		throw new Error('The session changed while waiting for the broker.');
	}

	async readyForPairing(): Promise<void> {
		await this.readyForBroker('shared');
	}

	/** A snapshot can precede startup or belong to a previous broker. Probe on a
	 * short-lived socket so an optional timeout cannot interrupt history reads. */
	async canRegisterReach(): Promise<boolean> {
		const generation = this.generation;
		const probe = await this.readyForBroker('probe');
		if (!probe) { return false; }
		try {
			const result = await probe.call<Cursor>('changes.wait', { seconds: 0 }, 1000);
			return generation === this.generation && !this._store.isDisposed && cursor(result).reach === true;
		} catch {
			return false;
		} finally {
			probe.dispose();
		}
	}

	private async open(): Promise<BrokerConnection> {
		const version = await storeVersion(this.home);
		if (version && version !== STORE) {
			throw new Error(version < 0 ? 'Unreadable or invalid session store.' : localize('oldStore', "This session was made with another version of Elastic Message and cannot be opened by this one. Nothing in it was changed."));
		}
		return BrokerConnection.open(join(this.home, 'broker.sock'));
	}

	private connect(): Promise<BrokerConnection> {
		// A broker restart can close both sockets between updates. Re-probe the new
		// connection before reading state, even if the previous broker was legacy.
		if (this.connection?.ended) { this.disconnect(); }
		if (this.connection) {
			return Promise.resolve(this.connection);
		}
		const generation = this.generation;
		this.connecting ??= this.open().then(connection => {
			if (this._store.isDisposed || this.generation !== generation) {
				connection.dispose();
				throw new Error('Closed.');
			}
			return this.connection = connection;
		}).finally(() => this.connecting = undefined);
		return this.connecting;
	}

	private generation = 0;
	private watcher?: BrokerConnection;
	private retryWatch = 0;
	private supportsReach = false;

	private fallback(error: unknown): void {
		this.watcher?.dispose();
		this.watcher = undefined;
		// Unsupported is sticky only for this connection. A busy observer pool can recover.
		this.retryWatch = error instanceof BrokerRefusal && error.unsupported ? Infinity : Date.now() + 30_000;
	}

	private async beforeRead(current: () => boolean): Promise<Cursor | undefined> {
		if (Date.now() < this.retryWatch) { return undefined; }
		try {
			if (this.watcher?.ended) { this.watcher.dispose(); this.watcher = undefined; }
			if (!this.watcher) {
				const watcher = await BrokerConnection.open(join(this.home, 'broker.sock'));
				if (!current()) { watcher.dispose(); return undefined; }
				this.watcher = watcher;
			}
			// Capture before reading any lists. A change during pagination will wake the next wait.
			const before = cursor(await this.watcher.call<Cursor>('changes.wait', {}));
			if (current()) { this.supportsReach = before.reach === true; }
			return before;
		} catch (error) {
			if (current()) { this.fallback(error); }
			return undefined;
		}
	}

	private async update(): Promise<void> {
		const generation = this.generation;
		const current = () => generation === this.generation && this.watched && !this._store.isDisposed;
		try {
			const broker = await this.connect();
			if (!current()) { return; }
			const before = await this.beforeRead(current);
			if (!current()) { return; }
			const [agents, requests] = await Promise.all([broker.call<IEmAgent[]>('participants.list', this.supportsReach ? { include_reach: true } : {}), broker.call<IEmRequest[]>('requests.list', {})]);
			if (!current()) { return; }
			this.observe?.(agents);
			this.setState({ connected: true, agents, requests });
			for (let more = this.seq !== undefined; more && current();) {
				const page = await broker.call<IEmPage>('messages.list', { after: this.seq, limit: 200 });
				if (!current()) { return; }
				more = page.more && !!page.messages.length;
				if (more && !(page.messages.at(-1)!.seq > this.seq!)) { throw new Error('The broker repeated a page.'); }
				if (page.messages.length) {
					this.seq = page.messages.at(-1)!.seq;
					this._onDidReceiveMessages.fire(page.messages);
				}
			}
			if (before && this.watcher && current()) {
				try {
					const next = cursor(await this.watcher.call<Cursor>('changes.wait', {
						epoch: before.epoch, after_rev: before.rev, seconds: WATCH_SECONDS
					}, WATCH_SECONDS * 1000 + TIMEOUT));
					if (!current()) { return; }
					// One refresh per burst, including changes that happened while reading.
					// The periodic renewal also checks that both sockets are still usable.
					this.poll.schedule(next.changed ? COALESCE : POLL);
					return;
				} catch (error) {
					if (!current()) { return; }
					this.fallback(error);
				}
			}
		} catch (error) {
			if (!current()) { return; }
			this.disconnect();
			// The first agent makes the folder. Until then there is nothing to ask, and no broker to start.
			const empty = !await promises.access(this.home).then(() => true, () => false);
			if (!current()) { return; }
			const problem = empty ? undefined : await this.start(error);
			if (!current()) { return; }
			this.setState({ connected: empty, problem, agents: [], requests: [] });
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
		if (this.watched && !this._store.isDisposed && Date.now() - this.started > START_AGAIN_AFTER) {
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
		this.retryWatch = 0;
		this.supportsReach = false;
		this.watcher?.dispose();
		this.watcher = undefined;
		this.connection?.dispose();
		this.connection = undefined;
	}

	/** Nobody watches. An open connection would keep the broker alive, and what was seen last will not be true later. */
	private rest(): void {
		void this.clients.release();
		this.inventory = new ProcessInventory();
		this.generation++;
		this.state = NOTHING;
		this.poll.cancel();
		this.disconnect();
	}

	override dispose(): void {
		void this.clients.release();
		this.disconnect();
		super.dispose();
	}
}

export class ElasticMessageService extends Disposable implements IElasticMessageService {

	declare readonly _serviceBrand: undefined;

	private readonly telemetry: TelemetryCollector;
	private readonly composer = this._register(new Composer());
	private readonly inference: InferencePool;
	private readonly watches = this._register(new DisposableMap<string, BrokerWatch>());

	constructor(
		private readonly home: string = process.env['EM_HOME'] ? join(process.env['EM_HOME'], 'sessions') : join(homedir(), '.sona', 'sessions'),
		private readonly program: string = join(FileAccess.asFileUri('').fsPath, '..', 'bin', 'em'),
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this.telemetry = this._register(new TelemetryCollector(home));
		this.inference = this._register(new InferencePool(join(this.home, '..')));
	}

	getInferenceCatalog() { return this.inference.catalog(); }
	saveInferenceSettings(settings: IModelSettings) { return this.inference.save(settings); }
	setInferenceLoaded(id: string, loaded: boolean) { return this.inference.power(id, loaded); }
	prepareTelemetry(session: string, agent: string, host: string, limit: number) { return this.telemetry.prepare(session, agent, host, limit); }
	getTelemetry(session: string, limit: number) { return this.telemetry.snapshot(session, limit); }
	async stopTelemetry(session: string, launch?: string) { this.telemetry.stop(session, launch); }
	prepareComposer(session: string, name: string) { return this.composer.prepare(session, name); }

	// Only the local channel can supply the live window check. It does not cross the wire.
	async clientAccess(session: string, folder: string, name: string, command: ClientCommand, window?: ClientWindow) {
		const watch = this.watch(session);
		if (!window || !watch.watched) { throw new Error('Subscribe to the active session first.'); }
		if (command.kind === 'connect') { await watch.readyForPairing(); }
		return watch.clients.run(folder, name, command, window);
	}

	async sendDraft(session: string, from: string, pid: number, draft: IEmDraft): Promise<string> {
		const { agents } = await this.getState(session);
		if (!agents.some(a => a.name === from && a.pid === pid && a.state !== 'gone') ||
			!agents.some(a => a.name === draft.to && a.state !== 'gone')) {
			throw new Error('The sender or recipient is no longer active.');
		}
		return this.composer.send(session, from, pid, draft);
	}

	private readonly reviewing = new Set<string>();
	async reviewProject(session: string, id: string, external: boolean, prompt: string, purpose?: 'plan') {
		if (this.reviewing.has(session)) { throw new Error('Review already in progress.'); }
		this.reviewing.add(session);
		try {
			const { text, tokens, cost, truncated } = await this.inference.review(id, external, prompt, purpose);
			return { text, ...truncated ? { truncated } : {}, ...measureReview(tokens, cost) };
		}
		finally { this.reviewing.delete(session); }
	}

	launchInference(id: string, server: boolean) { return this.inference.launch(id, server); }

	onDynamicDidChangeState(session: string): Event<IEmState> {
		return this.watch(session).onDidChangeState;
	}

	onDynamicDidReceiveMessages(session: string): Event<readonly IEmMessage[]> {
		return this.watch(session).onDidReceiveMessages;
	}

	canRegisterReach(session: string): Promise<boolean> {
		return this.watch(session).canRegisterReach();
	}

	async getState(session: string): Promise<IEmState> {
		return this.watch(session).getState();
	}

	async getMessages(session: string, before?: number): Promise<IEmPage> {
		return this.watch(session).getMessages(before);
	}

	// Share the OS scan, but keep ownership history scoped to each broker.
	private readonly directories = new ListenerDirectories();
	private scanning?: ReturnType<typeof scanProcesses>;

	async stopLeftover(session: string, pid: number, stopId: string): Promise<void> {
		const watch = this.watch(session);
		const row = (await this.getCommands(session)).rows.find(p => p.pid === pid);
		if (!row?.leftover || row.source !== 'history' || row.confidence !== 'previously observed' || !stopId || row.stopId !== stopId ||
			pid <= 1 || pid === process.pid || pid === process.ppid) { throw new Error('This process is no longer a verified leftover.'); }
		const current = parseProcesses(await listProcesses()).get(pid);
		if (!watch.inventory.canStop(pid, stopId, current)) { throw new Error('The process changed. Check Monitor again.'); }
		process.kill(pid, 'SIGTERM');
	}

	async getCommands(session: string, folders: string[] = []): Promise<IProcessReport> {
		const watch = this.watch(session);
		const inventory = watch.inventory;
		const state = await watch.getState();
		if (!state.connected) { throw new Error('Broker disconnected'); }
		const roots = state.agents.flatMap(a => a.state !== 'gone' && a.pid && a.host !== 'model' && a.host !== 'server'
			? [{ name: a.name, pid: a.pid }] : []);
		const scan = await (this.scanning ??= scanProcesses(this.directories).finally(() => this.scanning = undefined));
		const trees = await listenerWorktrees(session, folders, state.agents, scan.dirs);
		return inventory.update(scan, roots, [...folders, ...trees]);
	}

	getTaskCheckout(folder: string, session: string, name: string, request: IScopeRequest) {
		return taskCheckout(folder, session, name, request);
	}

	getCandidateDiff(folder: string, source: string, target: string, commit: string) {
		return candidateDiff(folder, source, target, commit);
	}

	getCandidateDesign(folder: string, commit: string) {
		return candidateDesign(folder, commit);
	}

	inspectWorktree(folder: string, session: string, name: string, removeHead?: string) {
		return inspectWorktree(folder, session, name, removeHead, async () => {
			const record = JSON.parse(await promises.readFile(join(this.home, session, 'sona.json'), 'utf8'));
			if (!record.removed?.includes(name) || !record.agents?.some((a: { name: string; isolated?: boolean; folder: string }) =>
				a.name === name && a.isolated === true && a.folder === URI.file(folder).toString())) { return false; }
			const state = await this.getState(session);
			if (state.connected) { return state.agents.some(a => a.name === name && a.state === 'gone'); }
			// A stopped broker has removed its socket. A connection error alone is insufficient.
			return promises.lstat(join(this.home, session, 'broker.sock')).then(() => false, error => error.code === 'ENOENT');
		});
	}

	async checkTeam(folder: string, session: string, hosts: readonly ITeamHost[]) {
		for (const entry of hosts) {
			if (entry.inference) {
				await this.inference.checkLaunch(entry.inference, entry.host === 'server');
				continue;
			}
			if (!['claude', 'codex', 'agy', 'pi'].includes(entry.host)) { throw new Error('Unsupported Team host.'); }
			const executable = await Promise.all((process.env['PATH'] ?? '').split(':').filter(p => p.startsWith('/')).map(async dir => {
				const file = join(dir, entry.host);
				try { await promises.access(file, constants.X_OK); return (await promises.stat(file)).isFile(); }
				catch { return false; }
			}));
			if (!executable.some(Boolean)) { throw new Error('Cannot find ' + entry.host + ' on PATH for @' + entry.name + '. Remap the provider or install it.'); }
		}
		return teamBase(folder, session, hosts.filter(m => m.isolated));
	}

	agentWorktree(folder: string, session: string, name: string, create: boolean, expectedHead?: string) {
		return agentWorktree(folder, session, name, create, expectedHead);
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
		if (typeof session !== 'string' || !SESSION_ID.test(session)) {
			throw new Error('Not a session.');
		}
		let watch = this.watches.get(session);
		if (!watch) {
			this.watches.set(session, watch = new BrokerWatch(join(this.home, session), this.program, this.logService, agents => this.telemetry.observe(session, agents)));
		}
		return watch;
	}
}
