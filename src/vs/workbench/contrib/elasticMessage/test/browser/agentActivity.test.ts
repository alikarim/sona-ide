/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as sinon from 'sinon';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileType } from '../../../../../platform/files/common/files.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ILifecycleService } from '../../../../services/lifecycle/common/lifecycle.js';
import { activityWindow, AgentActivity, ISpan, note, readSpans, segmentsOf, sinceWhen, totalOf, writeSpans } from '../../browser/agentActivity.js';
import { idleLabel } from '../../browser/monitorEditor.js';
import { IAgentSessions } from '../../browser/agentSessions.js';
import { IProjectState } from '../../browser/projectState.js';
import { IntervalTimer } from '../../../../../base/common/async.js';
import { IElasticMessageModel } from '../../browser/elasticMessageModel.js';

suite('Agent activity', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const MIN = 60_000;
	const file = URI.file('/s/aaaa/activity.jsonl');

	test('shows an uninterrupted 15-hour idle streak across an eight-hour window without inventing a completed one', () => {
		const hour = 60 * MIN;
		const spans: ISpan[] = [
			{ from: 0, to: 15 * hour, states: { dev: 'idle' } },
			{ from: 15 * hour, to: 15 * hour, states: { dev: 'idle', other: 'working' } }
		];
		const { segments, lastIdle } = activityWindow(spans, 'dev', 7 * hour, 15 * hour);
		assert.strictEqual(totalOf(segments, 'idle'), 8 * hour);
		assert.strictEqual(segments[0].started, 0);
		assert.strictEqual(segments[0].knownStart, false);
		assert.strictEqual(lastIdle, undefined);
	});

	test('separates completed idle time, current idle time and unobserved gaps', () => {
		const spans = [
			{ from: 0, to: 1, states: { dev: 'working' } },
			{ from: 1, to: 6, states: { dev: 'idle' } },
			{ from: 6, to: 7, states: { dev: 'working' } },
			{ from: 7, to: 8, states: { dev: 'idle' } },
			{ from: 12, to: 20, states: { dev: 'idle' } },
		];
		const { segments, lastIdle } = activityWindow(spans, 'dev', 4, 20);
		assert.strictEqual(totalOf(segments, 'idle'), 11);
		assert.strictEqual(lastIdle?.started, 1);
		assert.strictEqual(lastIdle?.to, 6);
		assert.strictEqual(lastIdle?.knownStart, true);
		assert.strictEqual(segments.at(-1)?.knownStart, false);
		assert.strictEqual(activityWindow(spans, 'dev', 6, 20).lastIdle, undefined);
	});

	test('latest idle is limited to the selected hour, including an active stretch instead of an old blip', () => {
		const spans = [
			{ from: 0, to: MIN, states: { dev: 'working' } },
			{ from: MIN, to: 102 * MIN, states: { dev: 'idle' } },
			{ from: 102 * MIN, to: 103 * MIN, states: { dev: 'working' } },
			{ from: 125 * MIN, to: 134 * MIN, states: { dev: 'working' } },
		];
		const completed = activityWindow(spans, 'dev', 74 * MIN, 134 * MIN);
		assert.deepStrictEqual(completed.lastIdle, { state: 'idle', from: 74 * MIN, to: 102 * MIN, started: MIN, knownStart: true, knownEnd: true });
		spans.push({ from: 134 * MIN, to: 134 * MIN + 2000, states: { dev: 'idle' } },
			{ from: 134 * MIN + 2000, to: 135 * MIN, states: { dev: 'working' } },
			{ from: 135 * MIN, to: 140 * MIN, states: { dev: 'idle' } });
		const { currentIdle, lastIdle } = activityWindow(spans, 'dev', 80 * MIN, 140 * MIN);
		assert.deepStrictEqual([idleLabel(completed.lastIdle), idleLabel(currentIdle), idleLabel(lastIdle)], ['28 min', '5 min · Now', '2 sec']);
	});

	test('a restart neither fills a recording gap nor establishes an exact transition', () => {
		const spans = [
			{ from: 0, to: MIN, states: { dev: 'idle' } },
			{ from: 5 * MIN, to: 5 * MIN + 2000, states: { dev: 'starting' } },
			{ from: 5 * MIN + 2000, to: 6 * MIN + 2000, states: { dev: 'idle' } },
		];
		const { segments, currentIdle, lastIdle } = activityWindow(spans, 'dev', 0, 6 * MIN + 2000);
		assert.deepStrictEqual([totalOf(segments, 'starting'), totalOf(segments, 'idle'), currentIdle?.knownStart, lastIdle, sinceWhen(spans, 'dev')],
			[0, 2 * MIN, false, undefined, { at: 5 * MIN + 2000, exact: false }]);
	});

	test('what was seen is put together, and what nobody saw stays empty', () => {
		const spans: ISpan[] = [];
		note(spans, 0, { a: 'idle' });
		note(spans, MIN, { a: 'working' });
		note(spans, 2 * MIN, { a: 'working', b: 'idle' });
		note(spans, 3 * MIN, { a: 'working', b: 'idle' });
		note(spans, 60 * MIN, { a: 'working', b: 'idle' }); // the computer slept
		note(spans, 61 * MIN, { b: 'idle' });
		assert.deepStrictEqual(segmentsOf(spans, 'a', 0, 100 * MIN), [{ state: 'idle', from: 0, to: MIN }, { state: 'working', from: MIN, to: 3 * MIN }, { state: 'working', from: 60 * MIN, to: 61 * MIN }]);
		assert.deepStrictEqual(segmentsOf(spans, 'a', 2 * MIN, 60.5 * MIN).map(({ from, to }) => [from, to]), [[2 * MIN, 3 * MIN], [60 * MIN, 60.5 * MIN]], 'only the time that is asked for');
		assert.strictEqual(totalOf(segmentsOf(spans, 'a', 0, 100 * MIN), 'working'), 3 * MIN);
	});

	test('says since when, and whether the change was seen', () => {
		const spans: ISpan[] = [];
		note(spans, 0, { a: 'idle', b: 'idle' });
		note(spans, MIN, { a: 'working', b: 'idle' });
		note(spans, 2 * MIN, { a: 'working', b: 'working' });
		assert.deepStrictEqual([sinceWhen(spans, 'a'), sinceWhen(spans, 'b'), sinceWhen(spans, 'c')], [{ at: MIN, exact: true }, { at: 2 * MIN, exact: true }, undefined]);
		note(spans, 90 * MIN, { a: 'working', b: 'working' });
		assert.deepStrictEqual(sinceWhen(spans, 'a'), { at: 90 * MIN, exact: false });
	});

	test('a line that was cut off costs only itself, and a clock that was set back nothing', () => {
		const spans = readSpans('{"at":0,"states":{"a":"idle"}}\n{"at":60000}\n{"at":90000,"sta\n\n{"at":100000,"states":{"a":"working"}}\nnull\n7\n{"at":5}\n{"at":120000}\n', 0);
		assert.deepStrictEqual(spans, [{ from: 0, to: 100_000, states: { a: 'idle' } }, { from: 100_000, to: 120_000, states: { a: 'working' } }]);
	});

	test('what is written shorter says the same', () => {
		const spans: ISpan[] = [{ from: 0, to: 10 * MIN, states: { a: 'working' } }, { from: 10 * MIN, to: 400 * MIN, states: { a: 'idle' } }, { from: 900 * MIN, to: 901 * MIN, states: { a: 'idle' } }];
		assert.deepStrictEqual(readSpans(writeSpans(spans), 0), spans);
		assert.deepStrictEqual([segmentsOf(spans, 'constructor', 0, 1e9), sinceWhen(spans, 'constructor')], [[], undefined]);
	});

	test('is not written shorter through a link', async () => {
		const files = store.add(new FileService(new NullLogService()));
		const provider = store.add(new class extends InMemoryFileSystemProvider {
			override async stat(at: URI) { return at.path.endsWith('.tmp') ? { type: FileType.SymbolicLink | FileType.File, ctime: 0, mtime: 0, size: 0 } : super.stat(at); }
		});
		store.add(files.registerProvider(Schemas.file, provider));
		const old = '{"at":0,"states":{"a":"idle"}}\n';
		await files.writeFile(file, VSBuffer.fromString(old));
		const activity = store.add(new AgentActivity(new class extends mock<IAgentSessions>() {
			override readonly onDidChange = Event.None;
			override readonly ready = Promise.resolve();
			override readonly home = URI.file('/s/aaaa');
		}, new class extends mock<IProjectState>() {
			override readonly onDidChange = Event.None;
			override get snapshot() { return { session: 'aaaa', at: Date.now(), state: { connected: false, agents: [], requests: [] }, commands: new Map(), observations: new Map() }; }
		}, files, new NullLogService(), new class extends mock<ILifecycleService>() { override readonly onWillShutdown = Event.None; }));
		await Event.toPromise(activity.onDidLoad);
		assert.strictEqual((await files.readFile(file)).value.toString(), old);
	});

	test('writes changes and a beat, reads them again, and forgets after two weeks', async () => {
		const clock = sinon.useFakeTimers({ now: 1e12, toFake: ['Date', 'setInterval', 'clearInterval'] });
		try {
			const files = store.add(new FileService(new NullLogService()));
			store.add(files.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));
			let states: Record<string, string> = {};
			const settle = async () => { for (let i = 0; i < 30; i++) { await new Promise(resolve => setImmediate(resolve)); } };
			const lines = async () => (await files.readFile(file)).value.toString().split('\n').filter(line => line);
			const open = async () => {
				const changed = store.add(new Emitter<void>());
				const timer = store.add(new IntervalTimer());
				timer.cancelAndSet(() => changed.fire(), MIN);
				const activity = store.add(new AgentActivity(new class extends mock<IAgentSessions>() {
					override readonly onDidChange = Event.None;
					override readonly ready = Promise.resolve();
					override readonly home = URI.file('/s/aaaa');
				}, new class extends mock<IProjectState>() {
					override readonly onDidChange = changed.event;
					override get snapshot() { return { session: 'aaaa', at: Date.now(), state: { connected: true, agents: [], requests: [] }, commands: new Map(), observations: new Map() }; }
					override readonly model = new class extends mock<IElasticMessageModel>() {
						override get allAgents() { return Object.entries(states).map(([name, state]) => ({ name, state, host: 'claude', project: '/' })); }
					};
				}, files, new NullLogService(), new class extends mock<ILifecycleService>() { override readonly onWillShutdown = Event.None; }));
				await settle();
				return { activity, is: async (now: Record<string, string>) => { states = now; changed.fire(); await settle(); } };
			};
			const first = await open();
			clock.tick(5 * MIN);
			await settle();
			assert.strictEqual(await files.exists(file), false, 'without agents nothing is written');
			await first.is({ a: 'working', b: 'gone' });
			await first.is({ a: 'working', b: 'gone' });
			clock.tick(10 * MIN);
			await first.is({ a: 'idle' });
			assert.deepStrictEqual((await lines()).filter(line => line.includes('states')).map(line => JSON.parse(line).states), [{ a: 'working' }, { a: 'idle' }]);
			assert.ok((await lines()).length <= 13, 'a beat a minute');
			await first.is({});
			first.activity.dispose();

			clock.tick(60 * MIN);
			states = { a: 'idle' };
			const second = await open();
			assert.deepStrictEqual(segmentsOf(second.activity.spans, 'a', 0, Infinity).map(({ state, from, to }) => [state, to - from]).slice(0, 1), [['working', 10 * MIN]]);
			second.activity.dispose();
			clock.tick(15 * 24 * 60 * MIN);
			const third = await open();
			assert.strictEqual(third.activity.spans.length, 1);
			assert.ok((await lines()).length <= 2, 'the file is made short again');
			third.activity.dispose();
			await files.writeFile(file, VSBuffer.fromString(''));
		} finally {
			clock.restore();
		}
	});
});
