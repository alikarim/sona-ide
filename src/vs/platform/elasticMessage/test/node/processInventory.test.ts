// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IProcess, parse } from '../../node/agentCommands.js';
import { ProcessInventory } from '../../node/processInventory.js';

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
});
