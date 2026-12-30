// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { equals } from '../../../../base/common/objects.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { IElasticMessageService, IEmAgent, IEmCommand, IEmState, IProcessReport, IProcessSample } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import type { IProviderWarning, ISubagentRow, ITelemetrySnapshot } from '../../../../platform/elasticMessage/common/telemetry.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IAgentSessions } from './agentSessions.js';
import { IElasticMessageModel } from './elasticMessageModel.js';
import type { IPlan } from './plan.js';
import { TerminalActivity, TerminalMonitor } from './terminalMonitor.js';

export const IProjectState = createDecorator<IProjectState>('sonaProjectState');
export interface IMonitoringSettings {
	readonly telemetry: boolean;
	readonly retention: number;
	readonly active: number;
	readonly background: number;
	readonly idle: number;
	readonly long: number;
}
export const defaults: IMonitoringSettings = { telemetry: false, retention: 100, active: 5, background: 15, idle: 90, long: 900 };
export function validSettings(s: IMonitoringSettings): boolean {
	return !!s && typeof s.telemetry === 'boolean' && Number.isInteger(s.retention) && s.retention >= 10 && s.retention <= 500
		&& [s.active, s.background, s.idle, s.long].every(Number.isInteger)
		&& s.active >= 3 && s.active <= 30 && s.background >= s.active && s.background <= 120
		&& s.idle >= 30 && s.idle <= 3600 && s.long >= 60 && s.long <= 86400;
}

export type Observation = 'unknown' | 'unsupported' | 'no-shell' | 'clear' | 'executing' | 'long-running';
export interface IProjectSnapshot {
	readonly session: string;
	readonly at: number;
	readonly state: IEmState;
	readonly plan?: IPlan;
	readonly sampledAt?: number;
	readonly terminals?: ReadonlyMap<string, TerminalActivity>;
	readonly inventory?: IProcessReport;
	readonly telemetry?: ITelemetrySnapshot;
	readonly warnings?: ReadonlyMap<string, IProviderWarning>;
	readonly subagents?: readonly ISubagentRow[];
	readonly commands: ReadonlyMap<string, readonly IEmCommand[]>;
	readonly observations: ReadonlyMap<string, Observation>;
}

export interface IProjectState {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	readonly snapshot: IProjectSnapshot;
	readonly settings: IMonitoringSettings;
	readonly model: IElasticMessageModel;
	meeting?: ReadonlySet<string>;
	readonly terminals: TerminalMonitor;
	configure(settings: IMonitoringSettings): void;
	setEventDeadline(at: number): void;
	watchMonitor(): IDisposable;
	refresh(): void;
}

const KEY = 'sona.monitoring.v1';
const terminal = (a: IEmAgent) => a.host !== 'server' && a.host !== 'model';
export function observed(a: IEmAgent, sample: IProcessSample | undefined, long: number): Observation {
	if (!terminal(a)) { return 'no-shell'; }
	if (!sample || !a.pid || a.pid !== sample.pid) { return 'unknown'; }
	if (sample.commands.some(c => c.seconds >= long)) { return 'long-running'; }
	if (sample.commands.length) { return 'executing'; }
	return a.host === 'claude' || a.host === 'codex' ? 'clear' : 'unsupported';
}

/** One clock per open session. Broker notifications remain immediate. A scan never queues behind itself. */
export class ProjectState extends Disposable implements IProjectState {
	declare readonly _serviceBrand: undefined;
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly timer = this._register(new RunOnceScheduler(() => this.refresh(), 15000));
	readonly terminals = this._register(new TerminalMonitor(() => this.refresh()));
	private report?: IProcessReport;
	private follow = false;
	private telemetry?: ITelemetrySnapshot;
	private reading = false;
	private lastRead = -Infinity;
	private generation = 0;
	private roots = '';
	private viewers = 0;
	private busy = false;
	private lastAttempt = -Infinity;
	private sampledAt: number | undefined;
	private samples: Readonly<Record<string, IProcessSample>> = {};
	private current!: IProjectSnapshot;
	get snapshot() { return this.current; }
	private config: IMonitoringSettings;
	get settings() { return this.config; }

	constructor(
		@IElasticMessageModel readonly model: IElasticMessageModel,
		@IAgentSessions private readonly sessions: IAgentSessions,
		@IElasticMessageService private readonly service: IElasticMessageService,
		@IStorageService private readonly storage: IStorageService,
	) {
		super();
		const saved = { ...defaults, ...storage.getObject<IMonitoringSettings>(KEY, StorageScope.WORKSPACE, defaults) };
		this.config = validSettings(saved) ? saved : defaults;
		this._register(model.onDidChange(() => this.refresh()));
		this._register(sessions.onDidChange(() => { this.invalidate(); this.refresh(); }));
		this._register(sessions.onDidChangePlan(() => this.refresh()));
		this.refresh();
	}

	configure(settings: IMonitoringSettings) {
		if (!validSettings(settings)) { throw new Error('Invalid monitoring intervals.'); }
		if (this.config.telemetry && !settings.telemetry) { this.service.stopTelemetry(this.sessions.id).catch(() => {}); }
		this.lastRead = -Infinity;
		if (!settings.telemetry) { this.telemetry = undefined; }
		this.config = { ...settings };
		this.storage.store(KEY, this.config, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		this.refresh();
	}

	watchMonitor(): IDisposable {
		this.viewers++;
		this.refresh();
		return toDisposable(() => { this.viewers--; this.refresh(); });
	}

	meeting?: ReadonlySet<string>;
	private eventDeadline = Infinity;
	setEventDeadline(at: number): void {
		this.eventDeadline = at;
		this.schedule(Date.now());
	}

	private nextSample = Infinity;
	private schedule(now: number) {
		this.timer.cancel();
		const next = Math.min(this.nextSample, this.eventDeadline);
		if (Number.isFinite(next)) { this.timer.schedule(Math.max(1, Math.min(2147483647, next - now))); }
	}

	private invalidate() {
		this.generation++;
		this.report = undefined;
		this.samples = {};
		this.sampledAt = undefined;
		this.lastAttempt = -Infinity;
	}

	refresh(): void {
		if (this._store.isDisposed) { return; }
		const state = this.model.state;
		const session = this.sessions.id;
		if (this.current && this.current.session !== session) {
			this.meeting = undefined;
			this.terminals.clear();
			this.telemetry = undefined;
			this.lastRead = -Infinity;
			this.follow = false;
		}
		const at = Date.now();
		const live = state.connected ? state.agents.filter(a => a.state !== 'gone') : [];
		const roots = live.filter(a => terminal(a) && a.pid);
		const identity = JSON.stringify([session, ...roots.map(a => [a.name, a.host, a.pid])]);
		if (identity !== this.roots || at < this.lastAttempt) {
			this.roots = identity;
			this.invalidate();
		}
		const record = this.sessions.record;
		const idle = live.some(a => a.state === 'idle' && record?.agents.some(k => k.name === a.name && k.work?.objective && !k.work.reached));
		const interval = (idle || this.viewers ? this.config.active : this.config.background) * 1000;
		const tracking = state.connected && (roots.length > 0 || this.follow);
		const due = this.lastAttempt + interval;
		if (tracking && !this.busy && at >= due) {
			this.busy = true;
			this.lastAttempt = at;
			this.scan(session, this.generation, at);
		}
		const commands = new Map<string, readonly IEmCommand[]>();
		const observations = new Map<string, Observation>();
		const fresh = this.sampledAt !== undefined && at >= this.sampledAt && at - this.sampledAt <= interval + 5000;
		for (const agent of live) {
			const sample = fresh ? this.samples[agent.name] : undefined;
			observations.set(agent.name, observed(agent, sample, this.config.long));
			if (sample && agent.pid === sample.pid) { commands.set(agent.name, sample.commands); }
		}
		if (this.config.telemetry && state.connected && !this.reading && (at < this.lastRead || at - this.lastRead >= 1000)) {
			this.readTelemetry(session, this.config);
		}
		const warnings = new Map<string, IProviderWarning>();
		for (const row of this.telemetry?.rows ?? []) {
			if (row.warning && live.some(a => a.name === row.agent && a.host === row.host)) { warnings.set(row.agent, row.warning); }
		}
		this.current = { warnings, telemetry: this.telemetry, subagents: [], terminals: this.terminals.snapshot(), inventory: fresh ? this.report : undefined, session, state, plan: record?.plan, at, commands, observations, sampledAt: fresh ? this.sampledAt : undefined };
		this.nextSample = Infinity;
		if (tracking || (state.connected && (live.length || state.requests.length || this.telemetry?.listening))) {
			// A disconnected broker should recover through its own subscription.
			const limit = Math.min(15000, idle ? this.config.active * 1000 : 15000);
			const deadline = tracking && !this.busy ? this.lastAttempt + interval : Infinity;
			const boundary = limit - at % limit;
			let next = Math.min(boundary, deadline - at);
			for (const { resetsAt } of warnings.values()) {
				if (resetsAt && resetsAt > at) { next = Math.min(next, resetsAt - at); }
			}
			this.nextSample = at + next;
		}
		this.schedule(at);
		this.changed.fire();
	}

	private async readTelemetry(session: string, config: IMonitoringSettings) {
		this.reading = true;
		let result: ITelemetrySnapshot | undefined;
		try { result = await this.service.getTelemetry(session, config.retention); }
		catch {
			// A transient IPC failure is not evidence of provider recovery.
			result = this.telemetry;
		}
		this.reading = false;
		if (this._store.isDisposed) { return; }
		if (config === this.config && session === this.sessions.id) {
			this.lastRead = Date.now();
			if (equals(this.telemetry, result)) { return; }
			this.telemetry = result;
		}
		this.refresh();
	}

	private async scan(session: string, generation: number, at: number) {
		let report: IProcessReport | undefined;
		try { report = await this.service.getCommands(session); }
		catch { /* An unavailable process list is not evidence of inactivity. */ }
		if (this._store.isDisposed) { return; }
		this.busy = false;
		if (report && session === this.sessions.id && report.rows.some(row => row.confidence !== 'inferred')) {
			// The last agent can exit while the first OS scan is in flight.
			this.follow = true;
		}
		if (generation === this.generation && session === this.sessions.id) {
			this.report = report;
			if (report && !report.rows.some(row => row.confidence !== 'inferred')) { this.follow = false; }
			this.samples = report?.samples ?? {};
			this.sampledAt = report ? at : undefined;
			this.lastAttempt = Date.now();
		}
		this.refresh();
	}
}
