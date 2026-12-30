// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { Queue } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { joinPath } from '../../../../base/common/resources.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { ILifecycleService } from '../../../services/lifecycle/common/lifecycle.js';
import { isAgentName } from './agentNames.js';
import { IAgentSessions, refuseLinks, writeSessionFile } from './agentSessions.js';

export const IHealthHistory = createDecorator<IHealthHistory>('sonaHealthHistory');
const FILE = 'monitoring.jsonl';
export const reasons = {
	stopped: 'Idle with an open objective',
	queued: 'One-time reminder queued',
	expired: 'Reminder expired before pickup',
	failed: 'Reminder could not be queued',
	working: 'Work resumed',
	waiting: 'Waiting on a request',
	blocked: 'Blocked',
	gone: 'Agent exited',
	reached: 'Objective marked complete',
	executing: 'Command observed',
	'long-running': 'Long-running command needs review',
	unknown: 'Command status unavailable',
	clear: 'Command no longer observed',
};
export type Reason = keyof typeof reasons;
interface IChange { readonly at: number; readonly agent: string; readonly reason: Reason }
export interface IHealthHistory {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	readonly entries: readonly IChange[];
	record(agent: string, reason: Reason): void;
}

export function readChanges(text: string): IChange[] {
	const result: IChange[] = [];
	for (const line of text.split('\n')) {
		if (!line || line.length > 512) { continue; }
		try {
			const { at, agent, reason } = JSON.parse(line);
			if (Number.isSafeInteger(at) && at > 0 && isAgentName(agent) && typeof reason === 'string' && Object.hasOwn(reasons, reason)) {
				result.push({ at, agent, reason: reason as Reason });
			}
		} catch { /* A partial write does not invalidate later entries. */ }
	}
	return result.slice(-500);
}

/** Store only transition codes, agent names and times. No command lines, conversation text or goals. */
export class HealthHistory extends Disposable implements IHealthHistory {
	declare readonly _serviceBrand: undefined;
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly queue = this._register(new Queue<void>());
	private items: IChange[] = [];
	get entries(): readonly IChange[] { return this.items; }
	private session?: string;
	private rows = 0;
	private dirty = false;
	constructor(
		@IAgentSessions private readonly sessions: IAgentSessions,
		@IFileService private readonly files: IFileService,
		@ILogService private readonly log: ILogService,
		@ILifecycleService lifecycle: ILifecycleService,
	) {
		super();
		this._register(sessions.onDidChange(() => this.load()));
		this._register(lifecycle.onWillShutdown(e => e.join(this.queue.whenIdle(), { id: 'sona.monitoring', label: 'Monitoring' })));
		sessions.ready.then(() => this.load());
	}

	private load() {
		const id = this.sessions.id;
		if (this._store.isDisposed || !id || id === this.session) { return; }
		const home = this.sessions.home;
		this.session = id;
		this.items = [];
		this.rows = 0;
		this.dirty = false;
		this.changed.fire();
		this.queue.queue(async () => {
			const file = joinPath(home, FILE);
			await refuseLinks(this.files, home, FILE);
			if (!await this.files.exists(file)) { return; }
			const text = (await this.files.readFile(file, { limits: { size: 512 * 1024 } })).value.toString();
			if (this.session !== id) { return; }
			this.items = readChanges(text);
			this.rows = text.split('\n').length;
			this.dirty = !text.endsWith('\n');
			this.changed.fire();
		}).catch(error => this.log.warn('[monitoring]', error));
	}

	record(agent: string, reason: Reason) {
		if (!this.sessions.id || !this.sessions.record || !isAgentName(agent)) { return; }
		this.load();
		const id = this.sessions.id;
		const home = this.sessions.home;
		const entry = { at: Date.now(), agent, reason };
		this.queue.queue(async () => {
			if (this.session === id) {
				this.items = [...this.items.slice(-499), entry];
				this.changed.fire();
			}
			await refuseLinks(this.files, home, FILE);
			if (this.session === id && (this.dirty || ++this.rows > 600)) {
				const text = this.items.map(item => JSON.stringify(item)).join('\n') + '\n';
				await writeSessionFile(this.files, home, [FILE], text);
				if (this.session === id) { this.rows = this.items.length; this.dirty = false; }
			} else {
				await this.files.writeFile(joinPath(home, FILE), VSBuffer.fromString(JSON.stringify(entry) + '\n'), { append: true });
			}
		}).catch(error => this.log.warn('[monitoring]', error));
	}
}
