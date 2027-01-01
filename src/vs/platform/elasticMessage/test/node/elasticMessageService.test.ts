/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { createServer, Server, Socket } from 'net';
import { tmpdir } from 'os';
import { Event } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { IEmMessage, IEmState } from '../../common/elasticMessage.js';
import { URI } from '../../../../base/common/uri.js';
import type { INativeHostService } from '../../../native/common/native.js';
import { ElasticMessageChannel, windowFolders } from '../../node/elasticMessageChannel.js';
import { BrokerConnection, BrokerWatch, ElasticMessageService } from '../../node/elasticMessageService.js';

/** Speaks the broker's side of the socket, with messages that the test adds. */
class FakeBroker {
	readonly seqs: number[] = [];
	readonly asked: string[] = [];
	readonly sockets = new Set<Socket>();
	private server: Server | undefined;
	epoch = 'first';
	revision = 0;
	watching = false;
	reach = true;
	onProbe?: (reply: () => void) => void;
	includeReach = false;
	onRead?: () => void;
	closeWatch?: () => void;
	waiter?: () => void;

	change(): void {
		this.revision++;
		const wake = this.waiter;
		this.waiter = undefined;
		wake?.();
	}

	constructor(private readonly path: string) { }

	start(): Promise<void> {
		this.server = createServer(socket => {
			this.sockets.add(socket);
			socket.on('close', () => this.sockets.delete(socket));
			let rest = '';
			let sending = Promise.resolve();
			socket.on('data', data => {
				const lines = (rest + data).split('\n');
				rest = lines.pop()!;
				for (const line of lines) {
					const { id, method, params } = JSON.parse(line);
					this.asked.push(method);
					if (method === 'changes.wait') {
						if (params.seconds !== 0) { this.closeWatch = () => socket.end(); }
						if (!this.watching) {
							socket.write(JSON.stringify({ id, error: { code: -32601, message: 'unrecognized RPC' } }) + '\n');
							continue;
						}
						const reply = () => socket.write(JSON.stringify({ id, result: { epoch: this.epoch, rev: this.revision, changed: true, reach: this.reach } }) + '\n');
						if (params.seconds === 0 && this.onProbe) { this.onProbe(reply); continue; }
						if (params.epoch === this.epoch && params.after_rev === this.revision) { this.waiter = reply; }
						else { reply(); }
						continue;
					}
					if (method === 'participants.list') {
						this.includeReach = params.include_reach === true;
						this.onRead?.();
					}
					const answer = JSON.stringify({ id, result: this.answer(method, params) }) + '\n';
					// One after another, but in pieces
					sending = sending.then(() => new Promise(resolve => socket.write(answer.slice(0, 7), () => setImmediate(() => socket.write(answer.slice(7), () => resolve())))));
				}
			});
		});
		return new Promise(resolve => this.server!.listen(this.path, resolve));
	}

	private answer(method: string, params: { after?: number; before?: number; limit: number }): unknown {
		if (method === 'participants.list') {
			return [{ name: 'architect', host: 'claude', state: 'idle', project: '/p' }];
		}
		if (method === 'requests.list') {
			return [];
		}
		const after = this.seqs.filter(seq => params.after !== undefined ? seq > params.after : seq < (params.before ?? Infinity));
		const page = params.after !== undefined ? after.slice(0, params.limit) : after.slice(-params.limit);
		return { messages: page.map(seq => ({ seq, id: `msg_${seq}`, thread: 't', from: 'a', to: ['b'], kind: 'inform', parts: [], created_at: '' })), more: page.length < after.length };
	}

	stop(): Promise<void> {
		for (const socket of this.sockets) {
			socket.destroy();
		}
		return new Promise(resolve => this.server!.close(() => resolve()));
	}
}

suite('ElasticMessageService', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let home: string;
	let broker: FakeBroker;
	let service: BrokerWatch;
	let received: number[];

	setup(async () => {
		home = mkdtempSync(join(tmpdir(), 'em'));
		broker = new FakeBroker(join(home, 'broker.sock'));
		service = store.add(new BrokerWatch(home, join(home, 'no-such-program'), new NullLogService()));
		received = [];
		store.add(service.onDidReceiveMessages((messages: readonly IEmMessage[]) => received.push(...messages.map(message => message.seq))));
	});

	teardown(async () => {
		await broker.stop().catch(() => { });
		rmSync(home, { recursive: true, force: true });
	});

	test('limits a partial broker reply and preserves errors without a message', async () => {
		const path = join(home, 'replies.sock');
		let first = true;
		const server = createServer(socket => {
			socket.on('error', () => { /* The maximum frame disconnects the peer. */ });
			socket.once('data', () => {
				if (first) {
					first = false;
					socket.end(JSON.stringify({ id: 1, error: { code: 51, data: { name: 'too_busy' } } }) + '\n');
				} else {
					socket.end(Buffer.alloc(16 * 1024 * 1024 + 1, 97));
				}
			});
		});
		await new Promise<void>(resolve => server.listen(path, resolve));
		try {
			const a = store.add(await BrokerConnection.open(path));
			await assert.rejects(a.call('get', {}), /too_busy/);
			const b = store.add(await BrokerConnection.open(path));
			await assert.rejects(b.call('get', {}), /16 MiB/);
			await assert.rejects(b.call('again', {}), /16 MiB/);
		} finally { server.close(); }
	});

	test('unknown_method uses the original poll once per interval without probing again', async () => {
		await broker.start();
		store.add(service.onDidChangeState(() => {}));
		await Event.toPromise(service.onDidChangeState);
		await service.getMessages();
		broker.seqs.push(1);
		await Event.toPromise(service.onDidReceiveMessages);
		assert.deepStrictEqual(received, [1]);
		assert.strictEqual(broker.asked.filter(m => m === 'changes.wait').length, 1);
		assert.strictEqual(broker.includeReach, false);
	});

	test('a replacement broker can upgrade a polling connection without stale reads', async () => {
		await broker.start();
		store.add(service.onDidChangeState(() => {}));
		await Event.toPromise(service.onDidChangeState);
		await broker.stop();
		broker.watching = true;
		await broker.start();
		for (let i = 0; i < 300 && !broker.waiter; i++) { await new Promise(resolve => setTimeout(resolve, 10)); }
		assert.ok(broker.waiter);
		assert.strictEqual(broker.asked.filter(m => m === 'participants.list').length, 2);
		assert.ok((await service.getState()).connected);
	});

	test('an ended observer between refreshes is replaced without dropping the RPC socket', async () => {
		broker.watching = true;
		await broker.start();
		store.add(service.onDidChangeState(() => {}));
		const waiting = async () => {
			for (let i = 0; i < 150 && !broker.waiter; i++) { await new Promise(resolve => setTimeout(resolve, 10)); }
			assert.ok(broker.waiter);
		};
		await waiting();
		broker.change();
		broker.closeWatch!();
		await waiting();
		assert.strictEqual(broker.asked.filter(m => m === 'requests.list').length, 2);
		assert.strictEqual(broker.sockets.size, 2);
	});

	test('watch captures changes during reads, coalesces bursts and keeps ordinary RPCs usable', async () => {
		broker.watching = true;
		broker.onRead = () => { broker.onRead = undefined; broker.change(); };
		await broker.start();
		const listener = service.onDidChangeState(() => {});
		const settled = async () => {
			for (let i = 0; i < 200 && !broker.waiter; i++) { await new Promise(resolve => setTimeout(resolve, 10)); }
			assert.ok(broker.waiter);
		};
		try {
			await settled();
			assert.strictEqual(broker.includeReach, true);
			assert.strictEqual(broker.sockets.size, 2);
			assert.strictEqual(broker.asked.filter(m => m === 'requests.list').length, 2);
			await service.getMessages();
			for (let i = 1; i <= 10; i++) { broker.seqs.push(i); broker.change(); }
			await settled();
			assert.deepStrictEqual(received, broker.seqs);
			await new Promise(resolve => setTimeout(resolve, 1150));
			assert.strictEqual(broker.asked.filter(m => m === 'requests.list').length, 3);
			broker.epoch = 'replacement';
			broker.change();
			await settled();
			assert.strictEqual(broker.asked.filter(m => m === 'requests.list').length, 4);
		} finally { listener.dispose(); }
		await Promise.all([...broker.sockets].map(socket => new Promise(resolve => socket.once('close', resolve))));
		assert.strictEqual(broker.sockets.size, 0);
	});

	test('the final unsubscribe stops catch-up before requesting another page', async () => {
		await broker.start();
		const active = service.onDidChangeState(() => {});
		await Event.toPromise(service.onDidChangeState);
		await service.getMessages();
		broker.seqs.push(...Array.from({ length: 450 }, (_, i) => i + 1));
		store.add(service.onDidReceiveMessages(() => active.dispose()));
		await Event.toPromise(service.onDidReceiveMessages);
		await new Promise(resolve => setTimeout(resolve, 80));
		assert.strictEqual(received.length, 200);
		assert.strictEqual(broker.asked.filter(method => method === 'messages.list').length, 2);
	});

	test('a managed workspace only authorizes its own session even with identical roots', async () => {
		const dir = join(home, 'windows', 'abcd');
		mkdirSync(dir, { recursive: true });
		const file = join(dir, 'shop.code-workspace');
		writeFileSync(file, JSON.stringify({ folders: [{ path: '/shop' }] }));
		const host = { getWindows: async () => [{ id: 1, workspace: { id: 'shop', configPath: URI.file(file) } }] } as unknown as INativeHostService;
		const root = join(home, 'sessions');
		assert.deepStrictEqual(await windowFolders(host, 1, { root, session: 'abcd' }), ['/shop']);
		await assert.rejects(windowFolders(host, 1, { root, session: 'ef01' }), /outside/);
		await assert.rejects(windowFolders(host, 2, { root, session: 'abcd' }), /Unknown/);
	});

	test('rejects a session saved for another window root before forwarding events', async () => {
		mkdirSync(join(home, 'abcd'));
		writeFileSync(join(home, 'abcd', 'sona.json'), JSON.stringify({ folders: ['file:///public', 'file:///private'] }));
		let count = 0;
		const channel = new ElasticMessageChannel({
			listen: () => { count++; return Event.None; },
			async call<T>() { return true as T; }
		}, async () => ['/public'], async () => home);
		const active = channel.listen('window:1', 'onDynamicDidChangeState', 'abcd')(() => {});
		try {
			await assert.rejects(channel.call('window:1', 'getState', ['abcd']), /outside/);
			assert.strictEqual(count, 0);
			for (let i = 0; i < 100; i++) { await channel.call('window:2', 'getHome', []); }
			await assert.rejects(channel.call('window:2', 'getHome', []), /Too many/);
		} finally { active.dispose(); }
	});

	test('IPC requires the subscribed window, valid arguments and an open project root', async () => {
		const channel = new ElasticMessageChannel({
			listen: () => Event.None,
			async call<T>() { return true as T; }
		}, async id => id === 1 ? ['/shop'] : [], async () => home);
		const active = channel.listen('window:1', 'onDynamicDidChangeState', 'abcd')(() => {});
		assert.strictEqual(await channel.call('window:1', 'getState', ['abcd']), true);
		assert.strictEqual(await channel.call('window:1', 'canRegisterReach', ['abcd']), true);
		await assert.rejects(channel.call('window:1', 'canRegisterReach', ['abcd', '/another/broker.sock']));
		await assert.rejects(channel.call('window:2', 'canRegisterReach', ['abcd']));
		assert.strictEqual(await channel.call('window:1', 'getMergeBuild', ['/shop', 'release/1.2', 'main']), true);
		const other = channel.listen('window:2', 'onDynamicDidChangeState', 'abcd')(() => {});
		await assert.rejects(channel.call('window:2', 'getState', ['abcd']));
		const draft = { kind: 'ask', to: 'codex', text: 'Review this' };
		await assert.rejects(channel.call('window:2', 'prepareComposer', ['abcd', 'model']));
		const review = ['abcd', 'a'.repeat(24), false, 'Review'];
		assert.strictEqual(await channel.call('window:1', 'reviewProject', review), true);
		assert.strictEqual(await channel.call('window:1', 'reviewProject', [...review, 'plan']), true);
		await assert.rejects(channel.call('window:1', 'reviewProject', [...review, 'run']));
		await assert.rejects(channel.call('window:2', 'reviewProject', [...review, 'plan']));
		await assert.rejects(channel.call('window:2', 'reviewProject', review));
		await assert.rejects(channel.call('window:1', 'reviewProject', ['abcd', '../config', false, 'Review']));
		await assert.rejects(channel.call('window:1', 'reviewProject', [...review.slice(0, 3), 'a'.repeat(20001)]));
		await assert.rejects(channel.call('window:2', 'sendDraft', ['abcd', 'model', 123, draft]));
		await assert.rejects(channel.call('window:1', 'sendDraft', ['abcd', 'model', 123, { ...draft, kind: 'answer' }]));
		await assert.rejects(channel.call('window:1', 'sendDraft', ['abcd', 'model', 123, { ...draft, to: 'model' }]));
		await assert.rejects(channel.call('window:1', 'getCommands', ['efgh']));
		await assert.rejects(channel.call('window:2', 'prepareTelemetry', ['abcd', 'dev', 'claude', 100]));
		await assert.rejects(channel.call('window:1', 'prepareTelemetry', ['abcd', 'dev', 'unknown', 100]));
		await assert.rejects(channel.call('window:1', 'getTelemetry', ['abcd', 501]));
		await assert.rejects(channel.call('window:1', 'stopTelemetry', ['efgh']));
		await assert.rejects(channel.call('window:1', 'getMessages', ['abcd', -1]));
		const member = { name: 'builder', host: 'pi', isolated: true, prepared: false };
		assert.strictEqual(await channel.call('window:1', 'checkTeam', ['/shop', 'abcd', [member]]), true);
		await assert.rejects(channel.call('window:2', 'checkTeam', ['/shop', 'abcd', [member]]));
		await assert.rejects(channel.call('window:1', 'checkTeam', ['/other', 'abcd', [member]]));
		for (const members of [[], [member, member], [{ ...member, host: '../bin' }], [{ ...member, host: 'model', inference: 'a'.repeat(24) }], [{ ...member, name: '../x' }]]) {
			await assert.rejects(channel.call('window:1', 'checkTeam', ['/shop', 'abcd', members]));
		}
		await assert.rejects(channel.call('window:1', 'agentWorktree', ['/shop', 'abcd', 'test', true, '--bad']));
		await assert.rejects(channel.call('window:1', 'agentWorktree', ['/other', 'abcd', 'test', true]));
		const audit = { isolated: false, paths: ['src/'] };
		assert.strictEqual(await channel.call('window:1', 'getTaskCheckout', ['/shop', 'abcd', 'test', audit]), true);
		for (const args of [['/other', 'abcd', 'test', audit], ['/shop', 'efgh', 'test', audit], ['/shop', 'abcd', 'test', { ...audit, paths: ['../'] }], ['/shop', 'abcd', 'test', { ...audit, base: 'HEAD' }]]) {
			await assert.rejects(channel.call('window:1', 'getTaskCheckout', args));
		}
		await assert.rejects(channel.call('window:1', 'getCandidateDiff', ['/other', 'a', 'b', 'a'.repeat(40)]));
		await assert.rejects(channel.call('window:1', 'getCandidateDiff', ['/shop', 'a', 'b', 'HEAD']));
		await assert.rejects(channel.call('window:1', 'getCandidateDesign', ['/other', 'a'.repeat(40)]));
		await assert.rejects(channel.call('window:1', 'dispose', []));
		await assert.rejects(channel.call('main', 'getHome', []));
		other.dispose();
		active.dispose();
		await assert.rejects(channel.call('window:1', 'getMessages', ['abcd']));
	});

	test('reads the state and hands on only messages that are new, in order and complete', async () => {
		broker.seqs.push(1, 2, 3);
		await broker.start();
		const state = Event.toPromise(service.onDidChangeState);
		assert.deepStrictEqual((await state).agents.map(agent => agent.name), ['architect']);
		store.add(service.onDidChangeState(() => { }));
		assert.deepStrictEqual((await service.getMessages()).messages.map(message => message.seq), [1, 2, 3]);
		// More than one page, with a gap
		for (let seq = 5; seq < 456; seq++) {
			broker.seqs.push(seq);
		}
		while (received.length < 451) {
			await Event.toPromise(service.onDidReceiveMessages);
		}
		assert.deepStrictEqual(received, broker.seqs.slice(3));
		assert.deepStrictEqual((await service.getMessages(3)).messages.map(message => message.seq), [1, 2]);
	});

	test('says why there is no connection, and connects when the broker is there', async () => {
		const states: boolean[] = [];
		const first = Event.toPromise(service.onDidChangeState);
		store.add(service.onDidChangeState(state => states.push(state.connected)));
		const state = await first;
		assert.strictEqual(state.connected, false);
		assert.ok(state.problem?.includes('em run'));
		await broker.start();
		assert.strictEqual((await Event.toPromise(service.onDidChangeState)).connected, true);
		await broker.stop();
		assert.strictEqual((await Event.toPromise(service.onDidChangeState)).connected, false);
		assert.deepStrictEqual(states, [false, true, false]);
	});

	for (const existing of [false, true]) {
		test('launch probes the binding broker before the next poll, with ' + (existing ? 'a saved folder' : 'a new folder'), async () => {
			if (!existing) { rmSync(home, { recursive: true }); }
			store.add(service.onDidChangeState(() => { }));
			const initial = await Event.toPromise(service.onDidChangeState);
			assert.strictEqual(initial.connected, !existing);
			if (!existing) { mkdirSync(home); }
			broker.watching = true;
			const reach = service.canRegisterReach();
			await broker.start();
			assert.strictEqual(await reach, true);
			assert.ok(broker.asked.includes('changes.wait'));
		});
	}

	test('a legacy broker or a replacement without Reach still permits an ordinary launch', async () => {
		await broker.start();
		store.add(service.onDidChangeState(() => { }));
		await Event.toPromise(service.onDidChangeState);
		assert.strictEqual(await service.canRegisterReach(), false);
		broker.watching = true;
		assert.strictEqual(await service.canRegisterReach(), true);
		await broker.stop();
		broker.epoch = 'replacement';
		broker.reach = false;
		await broker.start();
		assert.strictEqual(await service.canRegisterReach(), false);
		assert.deepStrictEqual((await service.getMessages()).messages, []);
	});

	test('a stalled Reach probe is optional and leaves other reads usable', async () => {
		broker.watching = true;
		await broker.start();
		store.add(service.onDidChangeState(() => { }));
		await Event.toPromise(service.onDidChangeState);
		broker.onProbe = () => { };
		assert.strictEqual(await service.canRegisterReach(), false);
		assert.deepStrictEqual((await service.getMessages()).messages, []);
	});

	test('a late Reach reply cannot outlive the session listener', async () => {
		broker.watching = true;
		await broker.start();
		const listener = service.onDidChangeState(() => { });
		await Event.toPromise(service.onDidChangeState);
		broker.onProbe = reply => { listener.dispose(); reply(); };
		assert.strictEqual(await service.canRegisterReach(), false);
		assert.strictEqual(service.watched, false);
	});

	test('pairing waits for a binding socket, without issuing broker calls or creating another session', async () => {
		store.add(service.onDidChangeState(() => { }));
		await Event.toPromise(service.onDidChangeState);
		const ready = service.readyForPairing();
		await new Promise(resolve => setTimeout(resolve, 110));
		await broker.start();
		await ready;
		assert.strictEqual(broker.asked.includes('client.open'), false);
		assert.deepStrictEqual((await service.getMessages()).messages, []);
	});

	test('rejects a symlink or forged store even while the socket is listening', async () => {
		await broker.start();
		const db = join(home, 'em.db');
		const data = Buffer.alloc(100);
		data.writeUInt32BE(3, 60);
		writeFileSync(db, data);
		await assert.rejects(service.getMessages(), /invalid session store/);
		rmSync(db);
		data.write('SQLite format 3\0');
		writeFileSync(join(home, 'real'), data);
		symlinkSync('real', db);
		await assert.rejects(service.getMessages(), /invalid session store/);
		rmSync(db);
		data.writeUInt32BE(2, 60);
		writeFileSync(db, data);
		await assert.rejects(service.getMessages(), /another version/);
	});

	test('says that a session is of another version, and leaves it as it is', async () => {
		const store2 = Buffer.alloc(100);
		store2.write('SQLite format 3\0');
		store2.writeUInt32BE(2, 60);
		writeFileSync(join(home, 'em.db'), store2);
		const program = join(home, 'em');
		writeFileSync(program, `#!/bin/sh\ntouch '${home}/started'\n`, { mode: 0o755 });
		const old = store.add(new BrokerWatch(home, program, new NullLogService()));
		const state = await Event.toPromise(old.onDidChangeState);
		assert.ok(state.problem?.includes('another version'));
		assert.deepStrictEqual([existsSync(join(home, 'started')), readFileSync(join(home, 'em.db')).equals(store2)], [false, true]);
	});

	test('keeps no connection while nobody watches, so that the broker can leave', async () => {
		await broker.start();
		await Event.toPromise(service.onDidChangeState); // the listener is gone after the first event
		await Promise.all([...broker.sockets].map(socket => new Promise(resolve => socket.once('close', resolve))));
		assert.strictEqual((await service.getState()).agents.length, 0, 'what was seen last may be wrong by now');
		const asked = broker.asked.length;
		await new Promise(resolve => setTimeout(resolve, 1200));
		assert.strictEqual(broker.asked.length, asked);
	});

	test('asks only for what can be read', async () => {
		await broker.start();
		await Event.toPromise(service.onDidChangeState);
		await service.getMessages();
		assert.deepStrictEqual([...new Set(broker.asked)].sort(), ['changes.wait', 'messages.list', 'participants.list', 'requests.list']);
	});

	test('each session has a broker of its own, and one without agents needs none', async () => {
		const sessions = store.add(new ElasticMessageService(home, join(home, 'no-such-program'), new NullLogService()));
		mkdirSync(join(home, 'aaaa'));
		const own = new FakeBroker(join(home, 'aaaa', 'broker.sock'));
		await own.start();
		const seen = new Map<string, IEmState>();
		const listeners = store.add(new DisposableStore());
		for (const id of ['aaaa', 'bbbb']) {
			listeners.add(sessions.onDynamicDidChangeState(id)(state => seen.set(id, state)));
		}
		while (seen.size < 2) {
			await new Promise(resolve => setTimeout(resolve, 20));
		}
		assert.deepStrictEqual([...seen].sort().map(([id, state]) => [id, state.connected, state.agents.length]), [['aaaa', true, 1], ['bbbb', true, 0]]);
		assert.deepStrictEqual([existsSync(join(home, 'bbbb')), (await sessions.getOpen()).sort()], [false, ['aaaa', 'bbbb']]);
		listeners.dispose();
		assert.deepStrictEqual(await sessions.getOpen(), []);
		await assert.rejects(sessions.getState('../aaaa'));
		await own.stop();
	});
});
