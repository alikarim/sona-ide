// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import * as assert from 'assert';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { createServer, Server, Socket } from 'net';
import { tmpdir } from 'os';
import { Event } from '../../../../base/common/event.js';
import { join } from '../../../../base/common/path.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ClientCommand, clientMessageId, isClientCommand } from '../../common/clientAccess.js';
import { ClientPool, clientProject } from '../../node/clientPool.js';
import { ElasticMessageChannel } from '../../node/elasticMessageChannel.js';

suite('Direct messaging access', () => {
	let home: string;
	let root: string;
	let server: Server;
	let pool: ClientPool;
	let sockets: Socket[];
	let epoch: string;
	let pairing: string;
	let approved: boolean;
	let legacy: boolean;
	let wrongScope: boolean;
	let loseReceipt: boolean;
	let calls: { method: string; params: Record<string, unknown>; socket: Socket }[];
	const window = async () => true;
	const run = (cmd: ClientCommand, folder = root, name = 'sona') => pool.run(folder, name, cmd, window);
	const connect = () => run({ kind: 'connect' });
	const sent = () => calls.filter(q => q.method === 'message.send');

	setup(async () => {
		home = realpathSync(mkdtempSync(join(tmpdir(), 'em')));
		root = join(home, 'workspace');
		mkdirSync(join(root, 'src'), { recursive: true });
		mkdirSync(join(root, '.git'));
		epoch = 'one';
		pairing = 'pair_0123456789AB';
		approved = legacy = wrongScope = loseReceipt = false;
		calls = [];
		sockets = [];
		server = createServer(socket => {
			sockets.push(socket);
			let buffer = '';
			socket.setEncoding('utf8');
			socket.on('error', () => {});
			socket.on('data', data => {
				const frames = (buffer + data).split('\n');
				buffer = frames.pop()!;
				for (const frame of frames) {
					const { id, method, params } = JSON.parse(frame);
					calls.push({ method, params, socket });
					const reply = (result: unknown) => socket.write(JSON.stringify({ id, result }) + '\n');
					switch (method) {
						case 'changes.wait': reply({ epoch }); break;
						case 'client.open':
							if (legacy) { socket.write(JSON.stringify({ id, error: { code: -32601, message: 'unsupported' } }) + '\n'); }
							else if (!approved) { reply({ state: 'pending', request: pairing, expires_in_s: 60 }); }
							else { reply({ state: 'open', ...params, project: wrongScope ? '/other' : params.project }); }
							break;
						case 'message.send':
							if (loseReceipt) { socket.destroy(); }
							else { reply({ id: params.id, note: 'Sent', repeat: false }); }
							break;
						case 'client.close': approved = false; reply(null); break;
						default: assert.fail(method);
					}
				}
			});
		});
		await new Promise<void>(resolve => server.listen(join(home, 'broker.sock'), resolve));
		pool = new ClientPool(home);
	});

	teardown(async () => {
		await pool.release();
		for (const s of sockets) { s.destroy(); }
		await new Promise<void>(resolve => server.close(() => resolve()));
		rmSync(home, { recursive: true, force: true });
	});

	// Check disposables after the asynchronous release has drained the socket queue.
	ensureNoDisposablesAreLeakedInTestSuite();

	test('canonical path follows symlinks, nearest .git file or directory, and plain folders', async () => {
		const sub = join(root, 'src');
		symlinkSync(sub, join(home, 'alias'));
		assert.strictEqual(await clientProject(join(home, 'alias')), root);
		writeFileSync(join(sub, '.git'), 'gitdir: elsewhere');
		assert.strictEqual(await clientProject(sub), sub);
		assert.strictEqual(await clientProject(home), home);
		await assert.rejects(clientProject(join(sub, '.git')), /folder/);
	});

	test('same project reuses the pending socket, other names and projects use separate sockets', async () => {
		const a = await connect();
		assert.ok(a.state === 'pending');
		const b = await run({ kind: 'connect' }, join(root, 'src'));
		assert.deepStrictEqual(b, a);
		assert.strictEqual(sockets.length, 1);
		await run({ kind: 'connect' }, root, 'other');
		await run({ kind: 'connect' }, home);
		assert.strictEqual(sockets.length, 3);
	});

	test('a new repository above the selected folder cancels the old ticket immediately', async () => {
		const sub = join(root, 'src');
		const a = await run({ kind: 'connect' }, sub);
		assert.ok(a.state === 'pending');
		mkdirSync(join(sub, '.git'));
		approved = true;
		const check = await run({ kind: 'check', ticket: a.ticket }, sub);
		assert.strictEqual(check.state, 'readonly');
		assert.strictEqual(approved, false);
		assert.strictEqual(sent().length, 0);
	});

	test('a changed reference cannot inherit a check, a ticket or a window', async () => {
		const a = await connect();
		assert.ok(a.state === 'pending');
		pairing = 'pair_1123456789AB';
		assert.strictEqual((await run({ kind: 'check', ticket: a.ticket })).state, 'readonly');
		const b = await connect();
		assert.ok(b.state === 'pending' && b.ticket !== a.ticket);
		assert.strictEqual((await run({ kind: 'disconnect', ticket: a.ticket })).state, 'readonly');
		approved = true;
		const result = await run({ kind: 'check', ticket: b.ticket });
		assert.ok(result.state === 'open' && result.ticket === b.ticket);
		await pool.release();
		assert.strictEqual(approved, false);
		assert.strictEqual((await run({ kind: 'check', ticket: b.ticket })).state, 'readonly');
	});

	test('a changed epoch or project invalidates a pending approval', async () => {
		const a = await connect();
		assert.ok(a.state === 'pending');
		epoch = 'two';
		approved = true;
		assert.strictEqual((await run({ kind: 'check', ticket: a.ticket })).state, 'readonly');
		wrongScope = true;
		assert.strictEqual((await connect()).state, 'readonly');
		assert.strictEqual(sent().length, 0);
	});

	test('a pending socket that ended cannot rebind, a previously approved idle one can', async () => {
		const a = await connect();
		assert.ok(a.state === 'pending');
		sockets[0].end();
		await new Promise<void>(resolve => sockets[0].once('close', () => resolve()));
		assert.strictEqual((await run({ kind: 'check', ticket: a.ticket })).state, 'readonly');
		approved = true;
		const b = await connect();
		assert.ok(b.state === 'open');
		const idle = sockets.at(-1)!;
		idle.end();
		await new Promise<void>(resolve => idle.once('close', () => resolve()));
		const id = clientMessageId();
		const result = await run({ kind: 'send', id, ticket: b.ticket, message: 'ask', to: 'reader', text: 'Check?' });
		assert.ok(result.state === 'sent' && result.id === id);
		assert.deepStrictEqual(calls.filter(c => c.socket === sent()[0].socket).map(c => c.method), ['changes.wait', 'client.open', 'message.send']);
		assert.deepStrictEqual(sent()[0].params, { id, kind: 'ask', to: ['reader'], parts: [{ type: 'text', text: 'Check?' }] });
	});

	test('no replay after a lost receipt, no send after restart or revocation', async () => {
		approved = true;
		const a = await connect();
		assert.ok(a.state === 'open');
		const id = clientMessageId();
		loseReceipt = true;
		const draft = { kind: 'send', ticket: a.ticket, id, message: 'inform', text: 'One note', to: 'reader' } as const;
		const outcome = await run(draft);
		assert.ok(outcome.state === 'uncertain' && outcome.id === id);
		loseReceipt = false;
		epoch = 'restart';
		assert.strictEqual((await run({ ...draft, id: clientMessageId() })).state, 'readonly');
		const b = await connect();
		assert.ok(b.state === 'open');
		approved = false;
		assert.strictEqual((await run({ ...draft, ticket: b.ticket, id: clientMessageId() })).state, 'readonly');
		assert.strictEqual(sent().length, 1);
	});

	test('legacy servers remain read-only and never select a worker as sender', async () => {
		legacy = true;
		assert.strictEqual((await connect()).state, 'unsupported');
		assert.deepStrictEqual(calls.map(c => c.method), ['changes.wait', 'client.open']);
	});

	test('IPC rejects extra authority, arbitrary paths, missing or stale window subscriptions', async () => {
		const cmd = { kind: 'send', ticket: generateUuid(), id: clientMessageId(), message: 'ask', to: 'reader', text: 'What changed?' };
		assert.ok(isClientCommand(cmd));
		for (const changes of [{ from: 'user' }, { message: 'task' }, { to: 'broker' }, { id: 'bad' }, { kind: 'allow' },
			{ message: 'cancel', replyTo: cmd.id }, { kind: 'client.revoke' }, { text: '' }]) {
			assert.ok(!isClientCommand({ ...cmd, ...changes }));
		}
		let current: ((path: string) => Promise<boolean>) | undefined;
		const channel = new ElasticMessageChannel({
			listen: () => Event.None,
			async call<T>(ctx: string, command: string, args?: unknown) {
				if (Array.isArray(args)) { current = args[4]; }
				return true as T;
			}
		}, async () => [root], async () => home);
		const call = (args: unknown[]) => channel.call('window:1', 'clientAccess', args);
		const valid = ['abcd', root, 'sona', cmd];
		await assert.rejects(call(valid));
		const binding = channel.listen('window:1', 'onDynamicDidChangeState', 'abcd')(() => {});
		try {
			await assert.rejects(call(['abcd', home, 'sona', cmd]));
			await assert.rejects(call([...valid, true]));
			await assert.rejects(call(['abcd', root, 'sona', { kind: 'client.allow' }]));
			await assert.rejects(channel.call('window:2', 'clientAccess', valid));
			await call(valid);
			assert.ok(await current!(root));
		} finally { binding.dispose(); }
		assert.strictEqual(await current!(root), false);
	});
});
