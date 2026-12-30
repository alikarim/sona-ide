// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
// Run with Node 24. No model runtime, credentials or internet required.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { InferencePool, runtimeCommand, validateSettings } from '../src/vs/platform/elasticMessage/node/inference.ts';

async function setup(t) {
	const home = await mkdtemp(join(tmpdir(), 'sona-models-'));
	const pool = new InferencePool(home);
	t.after(async () => { pool.dispose(); await rm(home, { recursive: true, force: true }); });
	return { home, pool, ...(await pool.catalog()) };
}

test('pull pins the revision, verifies bytes, skips installed files and rejects partial or ambiguous installs', async t => {
	const { home, pool, directory } = await setup(t);
	const sha = 'a'.repeat(40);
	const file = rfilename => ({ rfilename, size: 4, lfs: { sha256: createHash('sha256').update('GGUF').digest('hex') } });
	const mock = join(home, 'fixture.mjs');
	await writeFile(mock, `globalThis.fetch = async url => {
		if (url.startsWith('https://huggingface.co/api/models/owner/repo/revision/main?')) {
			return Response.json({sha:'${sha}', siblings:JSON.parse(process.env.FILES)});
		}
		if (!url.includes('/resolve/${sha}/') || process.env.DATA === 'forbid') throw Error('unexpected download');
		return new Response(process.env.DATA);
	};`);
	function run(files, data, ...args) {
		return spawnSync(process.execPath, ['--import', mock, fileURLToPath(new URL('cli.mjs', import.meta.url)), 'pull', ...args],
			{ env: { EM_HOME: home, FILES: JSON.stringify(files.map(file)), DATA: data }, encoding: 'utf8' });
	}
	const gguf = ['tiny-Q4_K_M.gguf', 'tiny-Q8_0.gguf'];
	const spec = 'owner/repo:Q4_K_M';
	assert.match(run(gguf, 'forbid', 'owner/repo').stderr, /Choose one/);
	assert.equal(run(gguf, 'forbid', spec, '--dry-run').status, 0);
	assert.match(run(['../tiny.gguf'], 'forbid', 'owner/repo').stderr, /metadata/);
	for (const data of ['bad!', 'G', 'GGUF!']) {
		assert.equal(run(gguf, data, spec).status, 1);
		assert.deepEqual(await readdir(directory), []);
	}
	assert.equal(run(gguf, 'GGUF', spec).status, 0);
	assert.match(run(gguf, 'forbid', spec).stdout, /Already installed/);
	const mlx = ['model.safetensors', 'config.json', 'tokenizer.json', 'untrusted.py'];
	assert.equal(run(mlx, 'GGUF', 'owner/repo').status, 0);
	const { models } = await pool.catalog();
	assert.equal(models.length, 2);
	assert.equal(models.find(m => m.runtime === 'llama.cpp').name, gguf[0]);
	assert.deepEqual((await readdir(models.find(m => m.runtime === 'MLX').path)).sort(), ['.sona-source.json', ...mlx.slice(0, 3).sort()]);
});

test('scanner skips staging, links, projectors and split files, validates runtime limits', async t => {
	const { directory, pool, settings } = await setup(t);
	await mkdir(join(directory, '.pull-temporary'), { recursive: true });
	await symlink(directory, join(directory, 'loop'));
	for (const f of ['.pull-temporary/a.gguf', 'b-00001-of-00002.gguf', 'mmproj.gguf', 'chat.gguf']) {
		await writeFile(join(directory, f), 'GGUF');
	}
	const { models } = await pool.catalog();
	assert.deepEqual(models.map(m => m.name), ['chat.gguf']);
	const [, args] = runtimeCommand(models[0], settings, 9000);
	assert.equal(args[args.indexOf('--ctx-size') + 1], '16384');
	assert.ok(args.includes('--cache-prompt'));
	for (const change of [{ context: 4096 }, { slots: 0 }, { folder: '../a' }, { temperature: NaN },
		{ endpoints: [{ url: 'http://example.org', model: 'test', keyEnv: '' }] },
		{ endpoints: [{ url: 'https://example.org', model: 'test', keyEnv: 'HOME' }] }]) {
		assert.throws(() => validateSettings({ ...settings, ...change }));
	}
	await pool.save({ ...settings, budgetGiB: 1, cacheMiB: 1024 });
	await assert.rejects(pool.launch(models[0].id, false), /budget/);
});

test('two native agents share capacity with separate histories and revocable access', async t => {
	const { pool, settings } = await setup(t);
	const calls = [];
	const release = Promise.withResolvers();
	const server = createServer(async (req, res) => {
		let body = '';
		for await (const chunk of req) { body += chunk; }
		calls.push(JSON.parse(body));
		await release.promise;
		res.end('ok');
	});
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	t.after(() => { release.resolve(); server.closeAllConnections(); server.close(); });
	const url = 'http://127.0.0.1:' + server.address().port + '/v1';
	await pool.save({ ...settings, prompt: 'Be brief.', slots: 1, endpoints: [{ url, model: 'test', keyEnv: '' }] });
	const state = async () => (await pool.catalog()).models[0];
	const { id } = await state();
	async function provider() {
		const args = await pool.launch(id, true);
		assert.equal(args[0], '--config');
		return JSON.parse(await readFile(args[1], 'utf8'));
	}
	const [a, b] = await Promise.all([provider(), provider()]);
	assert.notEqual(a.apiKey, b.apiKey);
	function send(c, text) {
		return fetch(c.baseUrl + '/chat/completions', { method: 'POST', headers: { authorization: 'Bearer ' + c.apiKey },
			body: JSON.stringify({ model: id, messages: [{ role: 'system', content: 'EM' }, { role: 'user', content: text }] }) });
	}
	assert.equal((await send({ ...a, apiKey: 'wrong' }, 'no')).status, 403);
	const first = send(a, 'first');
	for (let i = 0; !calls.length && i < 100; i++) { await wait(10); }
	const second = send(b, 'second');
	for (let i = 0; !(await state()).queued && i < 100; i++) { await wait(10); }
	assert.equal((await state()).active, 1);
	assert.equal((await state()).queued, 1);
	await assert.rejects(pool.power(id, false), /pending/);
	await assert.rejects(pool.save(settings), /active/);
	release.resolve();
	for (const response of await Promise.all([first, second])) { assert.equal(await response.text(), 'ok'); }
	assert.deepEqual(calls.map(c => c.messages.map(m => m.content)), [['Be brief.\n\nEM', 'first'], ['Be brief.\n\nEM', 'second']]);
	assert.equal((await state()).requests, 2);
	await pool.save(settings);
	assert.equal((await send(a, 'revoked')).status, 403);
	await assert.rejects(pool.launch(id, true), /unavailable/);
});

test('review gateway isolates tools, credentials and ordinary model prompts and bounds responses', async t => {
	const { pool, settings } = await setup(t);
	const calls = [];
	const server = createServer(async (req, res) => {
		let body = '';
		for await (const chunk of req) { body += chunk; }
		calls.push({ body: JSON.parse(body), authorization: req.headers.authorization });
		if (calls.length === 3) { res.end('a'.repeat(65537)); return; }
		if (calls.length === 4) { res.writeHead(429).end('PRIVATE_PROVIDER_ERROR'); return; }
		res.end(JSON.stringify({ usage: { total_tokens: 50, cost_usd: 0.02 }, choices: [{ message: {
			content: 'summary', ...(calls.length === 2 ? { tool_calls: [{}] } : {})
		} }] }));
	});
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	t.after(() => { server.closeAllConnections(); server.close(); });
	await pool.save({ ...settings, prompt: 'private model instructions', endpoints: [{ url: 'http://127.0.0.1:' + server.address().port + '/v1', model: 'test', keyEnv: '' }] });
	const id = (await pool.catalog()).models[0].id;
	await assert.rejects(pool.review(id, false, 'review'));
	assert.deepEqual(await pool.review(id, true, 'review'), { text: 'summary', tokens: 50, cost: 0.02 });
	assert.equal(calls[0].authorization, undefined);
	assert.equal(calls[0].body.tools, undefined);
	assert.equal(calls[0].body.max_tokens, 512);
	assert.ok(!JSON.stringify(calls[0]).includes('private model instructions'));
	assert.equal((await pool.review(id, true, 'review')).text, '');
	await assert.rejects(pool.review(id, true, 'review'), /Review failed/);
	await assert.rejects(pool.review(id, true, 'review'), error => !String(error).includes('PRIVATE_PROVIDER_ERROR'));
	assert.equal(calls.length, 4);
});
