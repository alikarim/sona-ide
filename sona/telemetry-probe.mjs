// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
// Opt-in integration test on macOS after transpile-client. No account or external API required.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { telemetryLaunch } from '../out/vs/platform/elasticMessage/common/telemetry.js';
import { TelemetryCollector } from '../out/vs/platform/elasticMessage/node/telemetryCollector.js';

const prompt = 'SONA_PROBE_MARKER';
const answer = 'SONA_RESPONSE_MARKER';
const usage = { input_tokens: 12, output_tokens: 1, total_tokens: 13 };

function reply(path, res) {
	const claude = path.endsWith('/messages');
	if (!claude && !path.endsWith('/responses')) { res.end('{"data":[]}'); return; }
	const message = { id: 'msg_1', type: 'message', role: 'assistant', content: [] };
	const events = claude ? [
		{ type: 'message_start', message: { ...message, model: 'claude-sonnet-4-6', stop_reason: null, stop_sequence: null, usage } },
		{ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
		{ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: answer } },
		{ type: 'content_block_stop', index: 0 },
		{ type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
		{ type: 'message_stop' }
	] : [
		{ type: 'response.created', response: { id: 'resp_1' } },
		{ type: 'response.output_item.done', output_index: 0, item: { ...message, content: [{ type: 'output_text', text: answer }] } },
		{ type: 'response.completed', response: { id: 'resp_1', usage } }
	];
	res.writeHead(200, { 'Content-Type': 'text/event-stream' });
	res.end(events.map(e => (claude ? 'event: ' + e.type + '\n' : '') + 'data: ' + JSON.stringify(e) + '\n\n').join(''));
}

for (const host of ['claude', 'codex']) {
	test(host + ' exports redacted synthetic usage to the real receiver', { skip: process.platform !== 'darwin' }, async t => {
		const home = await mkdtemp('/tmp/sona-signals-');
		const collector = new TelemetryCollector(home);
		await mkdir(join(home, 'test'));
		const launch = await collector.prepare('test', 'dev', host);
		const rejected = new Set();
		const leaks = new Set();
		const fixture = createServer(async (req, res) => {
			try {
				const path = req.url.split('?')[0];
				const chunks = [];
				for await (const chunk of req) { chunks.push(chunk); }
				if (!['/v1/logs', '/v1/metrics', '/v1/traces'].includes(path)) { reply(path, res); return; }
				const body = Buffer.concat(chunks);
				if (body.includes(prompt) || body.includes(answer)) { leaks.add(path); }
				const upstream = await fetch(launch.endpoint + path, { method: 'POST', body,
					headers: { Authorization: req.headers.authorization ?? '', 'Content-Type': req.headers['content-type'] ?? '' } });
				if (!upstream.ok) { rejected.add(path + ' ' + upstream.status); }
				res.writeHead(upstream.status, { 'Content-Type': 'application/json' });
				res.end(await upstream.text());
			} catch { res.destroy(); }
		});
		t.after(async () => { fixture.close(); fixture.closeAllConnections(); collector.dispose(); await rm(home, { recursive: true, force: true }); });
		fixture.listen(0, '127.0.0.1');
		await once(fixture, 'listening');
		const endpoint = 'http://127.0.0.1:' + fixture.address().port;
		const flags = [];
		const env = { PATH: process.env.PATH, HOME: home, TMPDIR: home, TERM: 'dumb', LANG: 'en_US.UTF-8',
			...telemetryLaunch(host, flags, { ...launch, endpoint }) };
		for (const [name, value] of Object.entries(env)) { if (value === null) { delete env[name]; } }
		const args = [];
		if (host === 'claude') {
			Object.assign(env, { ANTHROPIC_BASE_URL: endpoint, ANTHROPIC_API_KEY: 'fixture', CLAUDE_CONFIG_DIR: home, DISABLE_AUTOUPDATER: '1', DISABLE_ERROR_REPORTING: '1' });
			args.push('-p', prompt, '--model', 'claude-sonnet-4-6', '--tools', '', '--no-session-persistence', '--setting-sources', '');
		} else {
			Object.assign(env, { CODEX_HOME: home, OPENAI_API_KEY: 'fixture' });
			args.push('exec', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only', '-m', 'gpt-5.4-mini',
				'-c', 'model_provider="fixture"', '-c', 'model_providers.fixture.name="fixture"', '-c', 'model_providers.fixture.base_url="' + endpoint + '/v1"',
				'-c', 'model_providers.fixture.wire_api="responses"', ...flags.slice(1), prompt);
		}
		assert.ok(!args.join(' ').includes(launch.token));
		const profile = '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:' + fixture.address().port + '"))';
		const child = spawn('/usr/bin/sandbox-exec', ['-p', profile, '/usr/bin/env', host, ...args], { env, cwd: home, stdio: 'ignore', timeout: 60000 });
		const [code] = await once(child, 'exit');
		assert.equal(code, 0);
		assert.deepEqual([...leaks], []);
		assert.deepEqual([...rejected], []);
		const { rows: [row] } = await collector.snapshot('test', 10);
		assert.deepEqual(row.signals.sort(), ['logs', 'metrics', 'traces']);
		assert.equal(row.tokens, 13);
		if (host === 'claude') { assert.ok(row.cost > 0); } else { assert.equal(row.cost, undefined); }
		const file = await readFile(join(home, 'test', 'telemetry.jsonl'), 'utf8');
		assert.ok(![launch.token, prompt, answer].some(s => file.includes(s)));
	});
}
