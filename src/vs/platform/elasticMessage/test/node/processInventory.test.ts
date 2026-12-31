// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IProcess, parse } from '../../node/agentCommands.js';
import { ListenerDirectories, ProcessInventory } from '../../node/processInventory.js';

suite('Session process inventory', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const owner = { name: 'dev', pid: 10 };
	const root: IProcess = { pid: 10, parent: 1, group: 10, started: 'day1', program: 'em', tty: 't1', ended: false, seconds: 12, memory: 100, cpu: 0 };
	const job = { ...root, pid: 11, program: 'node', parent: 10, tty: '??' };
	const scan = (...items: IProcess[]) => ({ at: 1000, all: new Map(items.map(p => [p.pid, p])) });

	test('parser reads start identity, group and basename without arguments', () => {
		const p = parse('10 1 10 Tue Dec  8 01:02:03 2026 ?? Ss 0.0 30 00:05 /path/to/em').get(10);
		assert.equal(p?.started, 'Tue Dec  8 01:02:03 2026');
		assert.equal(p?.group, 10);
		assert.equal(p?.program, 'em');
	});

	test('only a directly observed child keeps stop permission across detachment', () => {
		const inventory = new ProcessInventory();
		const detached = { ...job, parent: 1 };
		assert.strictEqual(inventory.update(scan(root, job), [owner], []).rows[0].stopId, undefined);
		const rows = inventory.update(scan(detached, { ...job, parent: job.pid, pid: 12 }), [], []).rows;
		const id = rows.find(r => r.pid === job.pid)!.stopId!;
		assert.ok(id && inventory.canStop(job.pid, id, detached));
		assert.ok(!inventory.canStop(job.pid, id, { ...detached, started: 'other' }));
		assert.ok(!inventory.canStop(job.pid, id, { ...detached, program: 'other' }));
		assert.ok(!inventory.canStop(job.pid, 'wrong', detached));
		assert.strictEqual(rows.find(r => r.pid === 12)?.stopId, undefined);
		inventory.update(scan(root, job), [owner], []);
		assert.ok(!inventory.canStop(job.pid, id, job));
	});

	test('detachment, owner exit, PID reuse and stale history', () => {
		const inventory = new ProcessInventory();
		const detached = { ...job, parent: 1 };
		assert.equal(inventory.update(scan(root, job), [owner], []).rows[0].source, 'tree');
		assert.equal(inventory.update(scan(root, detached), [owner], []).rows[0].leftover, false);
		assert.equal(inventory.update(scan(detached), [], []).rows[0].leftover, true);
		assert.deepStrictEqual(inventory.update(scan({ ...detached, started: 'day2' }), [], []).rows, []);
		assert.deepStrictEqual(inventory.update(scan(detached), [], []).rows, []);
	});

	test('group matches remain inferences, ambiguous groups and sibling folders are excluded', () => {
		const inventory = new ProcessInventory();
		const candidate = { ...job, parent: 1 };
		assert.equal(inventory.update(scan(root, candidate), [owner], []).rows[0].confidence, 'inferred');
		const other = { ...root, pid: 30 };
		const mixed = { ...scan(root, candidate, other), dirs: new Map([[11, '/work/repo-other']]) };
		assert.deepStrictEqual(inventory.update(mixed, [owner, { name: 'two', pid: 30 }], ['/work/repo']).rows, []);
		assert.deepStrictEqual(inventory.update(scan(candidate), [], []).rows, []);
	});

	test('low CPU history resets after activity, listening ports carry no address', () => {
		const inventory = new ProcessInventory();
		inventory.update(scan(root, job), [owner], []);
		const quiet = inventory.update({ ...scan(root, job), at: 305000, ports: new Map([[11, [5173]]]) }, [owner], []).rows[0];
		assert.equal(quiet.quietSince, 1000);
		assert.deepStrictEqual(quiet.ports, [5173]);
		assert.equal(inventory.update(scan(root, { ...job, cpu: 10 }), [owner], []).rows[0].quietSince, undefined);
	});

	test('inferred rows retain low CPU history without inheriting an owner', () => {
		const inventory = new ProcessInventory();
		const shared = { ...job, parent: 1 };
		const listener = { ...shared, pid: 12, group: 12 };
		const sample = { ...scan(root, shared, listener), dirs: new Map([[12, '/project/ui']]) };
		inventory.update(sample, [owner], ['/project']);
		const rows = inventory.update({ ...sample, at: 301000 }, [owner], ['/project']).rows;
		assert.deepStrictEqual(rows.map(row => [row.source, row.quietSince]), [['group', 1000], ['folder', 1000]]);
		assert.deepStrictEqual(inventory.update(scan(shared, listener), [], []).rows, []);
	});

	test('listener cache expires, invalidates PID reuse and retries failed reads', async () => {
		const cache = new ListenerDirectories();
		const { all } = scan(job);
		let calls = 0;
		const read = (at: number) => cache.read([11], all, at, async () => {
			calls++;
			return calls === 3 ? undefined : 'p11\0n/' + calls + '\0';
		});
		assert.equal((await read(100)).dirs.get(11), '/1');
		assert.equal((await read(29999)).dirs.get(11), '/1');
		assert.equal(calls, 1);
		assert.equal((await read(30100)).dirs.get(11), '/2');
		all.set(11, { ...job, started: 'day2' });
		assert.ok((await read(30101)).limited);
		assert.equal((await read(30102)).dirs.get(11), '/4');
		all.set(11, { ...job, started: 'day2', program: 'python' });
		assert.equal((await read(30103)).dirs.get(11), '/5');
		await cache.read([], all, 30104);
		assert.equal((await read(30105)).dirs.get(11), '/6');
	});
});
