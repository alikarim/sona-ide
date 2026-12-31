// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
// Run after a build. The model is scripted, the terminal, broker, adapter and hooks are real.
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { InferencePool } from '../src/vs/platform/elasticMessage/node/inference.ts';

import { route } from './chat/route.mjs';

test('direct questions resolve live providers without guessing a recipient', () => {
	const agents = [{ name: 'codex-1', host: 'codex', state: 'idle' }];
	assert.deepEqual(route('ask codex to write a function', agents), { name: 'codex-1', question: 'write a function', kind: 'ask', confirm: true });
	assert.match(route('can you ask codex', agents).error, /What should/);
	assert.equal(route('hi', agents), undefined);
	assert.equal(route('/task codex-1 implement it', agents).kind, 'task');
	assert.equal(route('/tell codex-1 finished', agents).kind, 'tell');
	assert.equal(route('@codex-1 status?', agents).kind, 'ask');
	assert.equal(route('ask me to pick a color', agents), undefined);
	assert.equal(route('Explain how to ask codex to write a function', agents), undefined);
	agents.push({ name: 'codex-2', host: 'codex', state: 'working' });
	assert.match(route('ask codex to write a function', agents).error, /codex-1 or codex-2/);
	assert.equal(route('Ask Codex 2 to help', agents).name, 'codex-2');
	assert.deepEqual(route('/ask codex-1 hi', agents), { name: 'codex-1', question: 'hi', kind: 'ask', confirm: false });
	agents[0].state = 'gone';
	assert.match(route('/ask codex-1 hello', agents).error, /offline/);
	assert.match(route('/ask nobody hello', agents).error, /No active/);
});

const em = resolve(process.env.EM ?? join(import.meta.dirname, '../bin/em'));
const pty = 'import pty,sys,os;sys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:])))';

test('state hooks receive no input while tool requests carry JSON', async t => {
	const root = await mkdtemp('/tmp/model-state-');
	t.after(() => rm(root, { recursive: true, force: true }));
	const config = join(root, 'config');
	await writeFile(config, JSON.stringify({ id: 'a'.repeat(24), baseUrl: 'http://127.0.0.1:1/v1' }));
	// Read even the bytes that a real state hook would leave unread before it exits.
	const hook = ['/bin/sh', '-c', 'case "$1" in idle|working) echo "$1:$(cat)" >> states;; esac', 'hook'];
	const tools = ['/bin/sh', '-c', `cat >> requests; echo '{"result":{"tools":[],"content":[]}}'`];
	const launch = { hook, tools, history: join(root, 'history') };
	const input = [{ type: 'ask', to: 'beta', text: 'Ready?' }, { type: 'exit' }].map(m => JSON.stringify(m) + '\n').join('');
	execFileSync(process.execPath, [join(import.meta.dirname, 'model-agent.mjs'), '--config', config], {
		cwd: root, timeout: 10000, input, env: { SONA_CHAT: '1', EM_MODEL_LAUNCH: JSON.stringify(launch) }
	});
	assert.equal(await readFile(join(root, 'states'), 'utf8'), 'idle:\nworking:\nidle:\n');
	assert.match(await readFile(join(root, 'requests'), 'utf8'), /"method":"tools\/call"/);
});

for (const chat of [false, true]) {
	test((chat ? 'Chat' : 'Terminal') + ' agents exchange an EM question and resume without Pi', t => exercise(t, chat));
}

async function exercise(t, chat) {
	const exports = [];
	const receiver = createServer(async (req, res) => {
		let body = '';
		for await (const chunk of req) { body += chunk; }
		exports.push({ url: req.url, auth: req.headers.authorization, body });
		res.end('{}');
	});
	receiver.listen(0, '127.0.0.1');
	await once(receiver, 'listening');
	t.after(() => receiver.close());
	const endpoint = 'http://127.0.0.1:' + receiver.address().port;
	if (chat) {
		await access(join(dirname(em), 'model-stream.mjs')).catch(() => assert.fail('Missing model-stream.mjs beside em. Run node sona/chat/build.mjs for the development binary.'));
	}
	const command = (type, text) => (chat ? JSON.stringify({ type, text }) : text ?? '/exit') + '\n';
	const root = await mkdtemp('/tmp/model-agent-');
	const home = join(root, 'em');
	const pool = new InferencePool(root);
	const agents = [];
	const status = () => JSON.parse(execFileSync(em, ['--home', home, 'status', '--all', '--json'], { encoding: 'utf8' }));
	async function until(agent, text) {
		for (let i = 0; i < 600 && agent.child.exitCode === null; i++) {
			if (agent.output.includes(text)) { return; }
			await wait(100);
		}
		assert.fail('Expected ' + text + ' in ' + agents.map(a => a.output).join('\n'));
	}
	// Output can be a streamed delta or an earlier turn's acknowledgement.
	// After seeing the expected text, wait for both agents to finish saving.
	async function settled() {
		const deadline = Date.now() + 60000;
		do {
			const { agents } = status();
			if (['alpha', 'beta'].every(name => agents.some(a => a.name === name && a.state === 'idle'))) { return; }
			await wait(100);
		} while (Date.now() < deadline);
		assert.fail('Timed out waiting for alpha and beta to become idle');
	}
	const calls = [];
	const server = createServer(async (req, res) => {
		let raw = '';
		for await (const chunk of req) { raw += chunk; }
		const { messages, tools, stream } = JSON.parse(raw);
		const last = messages.at(-1);
		calls.push({ messages, tools });
		if (last.content === 'Simulate limit') {
			res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': '90' });
			res.end(JSON.stringify({ error: { message: 'PRIVATE_PROVIDER_BODY' } }));
			return;
		}
		const message = { role: 'assistant', content: 'Acknowledged.' };
		function invoke(name, args) {
			message.content = null;
			message.tool_calls = [{ id: 'call-1', type: 'function', function: { name, arguments: JSON.stringify(args) } }];
		}
		if (last.role === 'user' && last.content === 'Question') {
			invoke('ask', { to: 'beta', text: 'What is the total?' });
		} else if (last.role === 'user' && last.content.includes('from="alpha"')) {
			invoke('answer', { id: status().requests[0].id, text: 'Total is 21.', outcome: 'reply' });
		} else if (last.content === 'History') {
			message.content = messages.some(m => m.content?.includes('Total is 21.')) ? 'Earlier answer available.' : 'Lost history.';
		}
		if (!stream) { res.end(JSON.stringify({ usage: { total_tokens: 23 }, choices: [{ message }] })); return; }
		if (message.tool_calls) { message.tool_calls[0].index = 0; }
		res.writeHead(200, { 'Content-Type': 'text/event-stream' });
		const send = (delta, finish_reason) => res.write('data: ' + JSON.stringify({
			id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 1, model: 'scripted',
			choices: [{ index: 0, delta, finish_reason }]
		}) + '\n\n');
		send(message, null);
		send({}, message.tool_calls ? 'tool_calls' : 'stop');
		res.end('data: [DONE]\n\n');
	});
	async function stop(agent) {
		if (agent.child.exitCode !== null || agent.child.signalCode) { return; }
		agent.child.stdin.write(command('exit'));
		const timer = setTimeout(() => agent.child.kill(), 5000);
		try { await once(agent.child, 'close'); } finally { clearTimeout(timer); }
	}
	t.after(async () => {
		await Promise.all(agents.map(stop));
		pool.dispose();
		server.close();
		await rm(root, { recursive: true, force: true });
	});
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	await mkdir(join(root, 'bin'));
	await mkdir(join(root, 'project'));
	await writeFile(join(root, 'brief'), 'Old objective');
	await symlink(process.execPath, join(root, 'bin/node'));
	await pool.save({ ...(await pool.catalog()).settings, endpoints: [
		{ model: 'scripted', keyEnv: '', url: 'http://127.0.0.1:' + server.address().port + '/v1' }
	] });
	const model = (await pool.catalog()).models[0];
	await assert.rejects(pool.launch(model.id, false), /provider/);
	async function start(name, resume = false) {
		const config = await pool.launch(model.id, true);
		const child = spawn('/usr/bin/python3', ['-c', pty, em, '--home', home, 'run', 'server', '--name', name,
			'--brief', join(root, 'brief'), '--resume-or-new', '--', ...config], { cwd: join(root, 'project'), env: { SONA_OTLP_ENDPOINT: endpoint, SONA_OTLP_TOKEN: 'a'.repeat(64), SONA_CHAT: chat ? '1' : '0', HOME: root, PATH: join(root, 'bin') + ':/usr/bin:/bin' } });
		const agent = { child, output: '' };
		agents.push(agent);
		for (const stream of [child.stdout, child.stderr]) { stream.on('data', chunk => agent.output += chunk); }
		if (chat) {
			await until(agent, '"type":"snapshot"');
			if (resume) { await until(agent, 'Total is 21.'); }
		} else {
			await until(agent, resume ? 'Conversation resumed' : 'Ready');
			await until(agent, '> ');
		}
		return agent;
	}
	const alpha = await start('alpha');
	const beta = await start('beta');
	await writeFile(join(root, 'brief'), 'Revised objective');
	if (chat) {
		alpha.child.stdin.write(JSON.stringify({ type: 'ask', to: 'beta', text: 'What is the total?' }) + '\n');
		await until(alpha, '"failed":false');
	} else { alpha.child.stdin.write(command('send', 'Question')); }
	await until(beta, 'What is the total?');
	await until(alpha, 'Total is 21.');
	await until(alpha, 'Acknowledged.');
	await settled();
	assert.equal(status().requests[0].state, 'answered');
	if (chat) {
		assert.ok(calls[0].messages.at(-1).content.includes('from="alpha"'));
		alpha.child.stdin.write(command('regenerate'));
		await until(alpha, 'Only direct answers without tool actions');
		assert.equal(status().requests.length, 1);
	}
	assert.ok(calls.every(c => c.tools.some(tool => tool.function.name === 'answer')));
	assert.ok(calls.length && calls.every(c => c.messages[0].content.includes('Revised objective') && !c.messages[0].content.includes('Old objective')));
	await stop(alpha);
	const resumed = await start('alpha', true);
	resumed.child.stdin.write(command('send', 'Simulate limit'));
	await until(resumed, 'Rate limited');
	await settled();
	resumed.child.stdin.write(command('send', 'History'));
	await until(resumed, 'Earlier answer available.');
	await settled();
	assert.equal((await pool.catalog()).models[0].requests, calls.length);
	const completion = () => exports.some(e => e.url === '/v1/traces' && e.body.includes('sona.completion'));
	const metrics = () => exports.some(e => e.url === '/v1/metrics' && e.body.includes(chat ? '"boolValue":true' : '"asInt":"23"'));
	const failure = () => exports.find(e => e.body.includes('sona.request_error'));
	for (let i = 0; i < 50 && !(failure() && completion() && metrics()); i++) { await wait(50); }
	assert.ok(!resumed.output.includes('PRIVATE_PROVIDER_BODY') && exports.every(e => !e.body.includes('PRIVATE_PROVIDER_BODY')));
	const error = failure();
	assert.ok(error);
	const span = JSON.parse(error.body).resourceSpans[0].scopeSpans[0].spans[0];
	assert.deepEqual(span.attributes, [
		{ key: 'status_code', value: { intValue: '429' } },
		{ key: 'sona.reset_ms', value: { intValue: String(Number(BigInt(span.endTimeUnixNano) / 1000000n) + 90000) } }
	]);
	assert.ok(completion(), 'missing completion span');
	assert.ok(metrics(), 'missing token metric');
	assert.ok(exports.every(e => e.auth === 'Bearer ' + 'a'.repeat(64) && !/Question|Total is 21|Earlier answer/.test(e.body)));
}
