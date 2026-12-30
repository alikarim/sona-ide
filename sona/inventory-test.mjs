// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
// After pnpm run transpile-client, run node --test sona/inventory-test.mjs on macOS.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { ProcessInventory, scanProcesses } from '../out/vs/platform/elasticMessage/node/processInventory.js';

test('build, quiet server, detached server, surviving child and unrelated listener', { timeout: 25000 }, async t => {
	const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'sona-inventory-')));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const unrelated = createServer().listen(0, '127.0.0.1');
	await once(unrelated, 'listening');
	t.after(() => unrelated.close());
	const server = `const s = require('net').createServer().listen(0,'127.0.0.1',()=> console.log(process.pid, s.address().port)); setTimeout(()=>s.close(),12000);`;
	const code = `
		const { spawn } = require('child_process');
		const run = (code, detached) => spawn(process.execPath, ['-e', code], { detached, stdio: ['ignore', 'inherit', 'inherit'] });
		const listener = ${JSON.stringify(server)};
		const job = run("const ts=require(" + JSON.stringify(${JSON.stringify(import.meta.resolve('typescript').slice(7))}) + ");const end=Date.now()+3500;while(Date.now()<end)ts.transpileModule('const x:number=42',{compilerOptions:{}})",true);
		console.log(job.pid, 'build');
		const child = run(listener, false);
		console.log(child.pid, 'child');
		run("require('child_process').spawn(process.execPath,['-e'," + JSON.stringify(listener) + "], {detached:true,stdio:['ignore','inherit','inherit']}).unref()",false);
		process.stdin.once('data',()=>process.exit(0));
		setTimeout(()=>process.exit(1),15000);
	`;
	const root = spawn(process.execPath, ['-e', code], { cwd, detached: true, stdio: ['pipe', 'pipe', 'inherit'] });
	t.after(() => { if (root.exitCode === null) { root.stdin.end('done'); } });
	let lines = '';
	root.stdout.on('data', data => lines += data);
	for (let i = 0; i < 100 && lines.trim().split('\n').length < 4; i++) { await wait(50); }
	const pairs = lines.trim().split('\n').map(line => line.split(' '));
	const pid = tag => Number(pairs.find(([, label]) => label === tag)?.[0]);
	const child = pid('child');
	const build = pid('build');
	const detached = Number(pairs.find(([id, label]) => Number(id) !== child && Number(label))?.[0]);
	assert.ok(child && build && detached);
	const inventory = new ProcessInventory();
	const first = await scanProcesses();
	const roots = [{ pid: root.pid, name: 'developer' }];
	const result = inventory.update(first, roots, [cwd]);
	const row = id => result.rows.find(r => r.pid === id);
	assert.equal(row(build)?.confidence, 'confirmed');
	assert.equal(row(child)?.source, 'tree');
	assert.ok(row(child).ports.length);
	assert.equal(row(detached)?.source, 'folder');
	assert.equal(row(detached).agent, undefined);
	assert.equal(row(process.pid), undefined);
	// Put a second independent listener in the same folder without attributing it to the agent.
	const other = spawn(process.execPath, ['-e', server], { cwd, detached: true, stdio: ['ignore', 'pipe', 'inherit'] });
	await once(other.stdout, 'data');
	const second = inventory.update(await scanProcesses(), roots, [cwd]);
	const independent = second.rows.find(r => r.pid === other.pid);
	assert.equal(independent?.source, 'folder');
	assert.equal(independent.agent, undefined);
	const exit = once(root, 'exit');
	root.stdin.end('done');
	await exit;
	const last = inventory.update(await scanProcesses(), [], [cwd]);
	assert.ok(last.rows.some(r => r.pid === child && r.leftover && r.agent === 'developer'));
	assert.ok(!last.rows.some(r => r.leftover && [other.pid, detached].includes(r.pid)));
});
