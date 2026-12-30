// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import type { ITerminalInstance } from '../../terminal/browser/terminal.js';

export interface TerminalActivity {
	readonly pid?: number;
	readonly inputAt?: number;
	readonly outputAt?: number;
	readonly exitedAt?: number;
	readonly exitCode?: number;
}

/** Input is a hint. sendText emits input and then a synchronous send event. No text is retained. */
export class TerminalMonitor extends Disposable {
	private readonly entries = new Map<string, { instance: ITerminalInstance | undefined; events: DisposableStore; activity: TerminalActivity }>();
	constructor(private readonly notify: () => void) { super(); }

	attach(name: string, instance: ITerminalInstance) {
		const previous = this.entries.get(name);
		if (previous?.instance === instance) { return; }
		previous?.events.dispose();
		const events = new DisposableStore();
		const entry = { instance: instance as ITerminalInstance | undefined, events, activity: { pid: instance.processId } as TerminalActivity };
		this.entries.set(name, entry);
		if (instance.processId) { this.notify(); }
		let pending = 0;
		events.add(instance.onProcessIdReady(() => {
			const pid = instance.processId;
			if (!pid || pid === entry.activity.pid) { return; }
			// Keep early input only for the initial launch. A reused terminal starts a new lifetime.
			entry.activity = entry.activity.pid === undefined ? { ...entry.activity, pid } : { pid };
			this.notify();
		}));
		events.add(instance.onDidInputData(() => {
			if (++pending !== 1) { return; }
			queueMicrotask(() => {
				if (!pending || events.isDisposed) { return; }
				pending = 0;
				const now = Date.now();
				const refresh = !entry.activity.inputAt || now - entry.activity.inputAt >= 1000;
				entry.activity = { ...entry.activity, inputAt: now };
				if (refresh) { this.notify(); }
			});
		}));
		events.add(instance.onDidSendText(() => { if (pending) { pending--; } }));
		events.add(instance.onData(() => {
			const now = Date.now();
			if (!entry.activity.outputAt || now - entry.activity.outputAt >= 1000) {
				entry.activity = { ...entry.activity, outputAt: now };
			}
		}));
		events.add(instance.onExit(code => {
			entry.activity = { ...entry.activity, exitedAt: Date.now(), exitCode: typeof code === 'number' ? code : undefined };
			this.notify();
		}));
		events.add(instance.onDisposed(() => {
			events.dispose();
			entry.instance = undefined;
			if (!entry.activity.exitedAt) { this.entries.delete(name); }
		}));
	}

	snapshot() { return new Map([...this.entries].map(([name, entry]) => [name, entry.activity])); }

	clear() {
		for (const entry of this.entries.values()) { entry.events.dispose(); }
		this.entries.clear();
	}
	override dispose() { this.clear(); super.dispose(); }
}
