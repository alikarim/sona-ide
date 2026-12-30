// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import * as assert from 'assert';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TerminalMonitor } from '../../browser/terminalMonitor.js';
import { ITerminalInstance } from '../../../terminal/browser/terminal.js';

suite('Passive terminal observations', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	test('distinguishes sendText, ignores output for idle timing and forgets old sessions', async () => {
		const ready = store.add(new Emitter<ITerminalInstance>());
		const input = store.add(new Emitter<string>());
		const sent = store.add(new Emitter<string>());
		const output = store.add(new Emitter<string>());
		const exit = store.add(new Emitter<number>());
		let changes = 0;
		const monitor = store.add(new TerminalMonitor(() => changes++));
		const instance = new class extends mock<ITerminalInstance>() {
			override processId: number | undefined;
			override readonly onProcessIdReady = ready.event;
			override readonly onData = output.event;
			override readonly onDidInputData = input.event;
			override readonly onDidSendText = sent.event;
			override readonly onExit = exit.event;
			override readonly onDisposed = Event.None;
		};
		monitor.attach('dev', instance);
		input.fire('secret');
		sent.fire('secret');
		output.fire('secret');
		await Promise.resolve();
		assert.strictEqual(monitor.snapshot().get('dev')?.inputAt, undefined);
		assert.ok(monitor.snapshot().get('dev')?.outputAt);
		assert.equal(changes, 0);
		input.fire('secret');
		await Promise.resolve();
		assert.ok(monitor.snapshot().get('dev')?.inputAt);
		assert.ok(!JSON.stringify([...monitor.snapshot()]).includes('secret'));
		const early = monitor.snapshot().get('dev');
		instance.processId = 123;
		ready.fire(instance);
		assert.deepStrictEqual(monitor.snapshot().get('dev'), { ...early, pid: 123 });
		assert.equal(changes, 2);
		ready.fire(instance);
		assert.equal(changes, 2);
		instance.processId = 124;
		ready.fire(instance);
		assert.deepStrictEqual(monitor.snapshot().get('dev'), { pid: 124 });
		exit.fire(42);
		assert.equal(monitor.snapshot().get('dev')?.exitCode, 42);
		monitor.clear();
		input.fire('secret');
		await Promise.resolve();
		assert.equal(changes, 4);
		assert.equal(monitor.snapshot().size, 0);
	});
});
