// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import * as assert from 'assert';
import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ProcessInventory } from '../../node/processInventory.js';
import { agentWorktree, inspectWorktree, listenerWorktrees, teamBase } from '../../node/agentWorktree.js';
import { taskCheckout } from '../../node/taskScope.js';
import { candidateDiff } from '../../node/candidateDiff.js';
import { gitEnvironment, gitOptions } from '../../node/gitSafety.js';

suite('Local merge review', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	let root: string, repo: string;
	const git = (...args: string[]) => execFileSync('git', [...gitOptions, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { cwd: repo, env: gitEnvironment(), encoding: 'utf8' }).trim();
	const write = (name: string, value: string) => writeFileSync(join(repo, name), value);
	const commit = () => { git('add', '.'); git('commit', '-qm', 'fixture'); };
	setup(() => {
		root = mkdtempSync(join(tmpdir(), 'candidate '));
		repo = mkdtempSync(join(root, 'repo '));
		git('init', '-q', '-b', 'main');
		write('old', 'removed');
		write('name with spaces.ts', 'original\n');
		commit();
	});
	teardown(() => rmSync(root, { recursive: true, force: true }));

	test('scope audit covers committed, staged, unstaged and untracked paths, including both sides of renames', async () => {
		const base = git('rev-parse', 'HEAD');
		git('mv', 'old', 'new');
		commit();
		write('stage', 'index');
		git('add', 'stage');
		write('name with spaces.ts', 'dirty');
		write('other', 'untracked');
		const audit = (paths: string[]) => taskCheckout(repo, 'abcd1234', 'dev', { isolated: false, base, paths });
		const shared = await audit(['old', 'new', 'stage']);
		assert.strictEqual(shared.audit.source, 'shared');
		assert.strictEqual(shared.audit.status, 'outside');
		assert.deepStrictEqual(shared.audit.outside, ['name with spaces.ts', 'other']);
		assert.strictEqual(shared.audit.total, 5);
		assert.strictEqual((await audit([...shared.audit.changed])).audit.status, 'clean');
		assert.strictEqual((await audit([])).audit.status, 'undeclared');
		assert.ok((await audit(['OTHER'])).audit.outside.includes('other'));
		git('config', 'filter.test.clean', 'false');
		assert.strictEqual((await audit(['src'])).audit.status, 'unavailable');
	});

	test('isolated audit uses the registered checkout and bounds large sets without hiding exceptions', async () => {
		const base = git('rev-parse', 'HEAD');
		const dir = await agentWorktree(repo, 'abcd1234', 'dev', true);
		write('elsewhere', 'shared');
		for (let i = 0; i < 220; i++) { writeFileSync(join(dir, String(i)), 'many'); }
		const r = await taskCheckout(repo, 'abcd1234', 'dev', { isolated: true, base, paths: ['unrelated'] });
		assert.strictEqual(r.audit.source, 'worktree');
		assert.strictEqual(r.audit.total, 220);
		assert.strictEqual(r.audit.truncated, true);
		assert.strictEqual(r.audit.changed.length, 200);
		assert.strictEqual(r.audit.outside.length, 200);
		assert.ok(!r.audit.changed.includes('elsewhere'));
		const unknown = await taskCheckout(repo, 'abcd1234', 'dev', { isolated: true, paths: ['src'] });
		assert.strictEqual(unknown.audit.status, 'unavailable');
	});

	test('Team inspection reserves nothing, rejects collisions and pins the reviewed checkout commit', async () => {
		const id = 'abcd1234', worker = { name: 'worker', prepared: false };
		const before = git('worktree', 'list');
		const { branch, head } = await teamBase(repo, id, [worker]);
		assert.strictEqual(branch, 'main');
		assert.strictEqual(head, git('rev-parse', 'HEAD'));
		assert.strictEqual(git('worktree', 'list'), before);
		write('new', 'changed');
		commit();
		await assert.rejects(agentWorktree(repo, id, 'worker', true, head), /HEAD changed/);
		const base = await teamBase(repo, id, [worker]);
		await agentWorktree(repo, id, 'worker', true, base.head);
		await assert.rejects(teamBase(repo, id, [worker]), /reserved branch/);
		assert.deepStrictEqual(await teamBase(repo, id, [{ ...worker, prepared: true }]), base);
		git('branch', 'sona/abcd1234/reserved');
		await assert.rejects(teamBase(repo, id, [{ ...worker, name: 'reserved' }]), /reserved branch/);
	});

	test('remove only a retired, clean and merged worktree, retaining the branch', async () => {
		const session = '1234abcd';
		const path = await agentWorktree(repo, session, 'alice', true);
		const inspect = () => inspectWorktree(repo, session, 'alice');
		const { head } = await inspect();
		const remove = (allowed: boolean, tip = head) => inspectWorktree(repo, session, 'alice', tip, async () => allowed);
		await assert.rejects(remove(false));
		await assert.rejects(remove(true, 'a'.repeat(40)));
		writeFileSync(join(path, 'local'), 'changes');
		await assert.rejects(remove(true));
		git('-C', path, 'add', 'local');
		git('-C', path, 'commit', '-qm', 'ahead');
		const ahead = await inspect();
		assert.match(ahead.reason, /Commits/);
		await assert.rejects(remove(true, ahead.head));
		git('merge', '--ff-only', ahead.head);
		git('-C', path, 'worktree', 'lock', path);
		await assert.rejects(remove(true, ahead.head));
		git('worktree', 'unlock', path);
		await remove(true, ahead.head);
		assert.strictEqual(git('rev-parse', 'sona/' + session + '/alice'), ahead.head);
		await assert.rejects(inspect());
	});

	function build() {
		commit();
		git('switch', '-q', 'main');
		git('merge', '--no-ff', '--no-edit', 'feature');
		const sha = git('rev-parse', 'HEAD');
		git('update-ref', 'refs/sona/builds/+/feature/+', sha);
		git('reset', '--hard', 'HEAD^1');
		return sha;
	}

	test('only committed first-parent text reaches review, with explicit exclusions', async () => {
		git('switch', '-qc', 'feature');
		write('name with spaces.ts', 'changed\n');
		write('added', 'new\n');
		write('binary', 'zero\0byte');
		write('big', 'x'.repeat(256 * 1024 + 1));
		symlinkSync('old', join(repo, 'link'));
		git('rm', 'old');
		const sha = build();
		write('name with spaces.ts', 'workspace');
		const request = { isolated: false, paths: ['added'], candidate: { source: 'feature', target: 'main', sha } };
		const measured = await taskCheckout(repo, 'abcd1234', 'dev', request);
		assert.strictEqual(measured.audit.source, 'candidate');
		assert.strictEqual(measured.audit.total, 6);
		assert.ok(measured.audit.outside.includes('old'));
		assert.strictEqual((await taskCheckout(repo, 'abcd1234', 'dev', { ...request, candidate: { ...request.candidate, sha: 'f'.repeat(40) } })).audit.status, 'unavailable');
		const result = await candidateDiff(repo, 'feature', 'main', sha);
		const file = (path: string) => result.find(f => f.path === path)!;
		assert.strictEqual(result.length, 6);
		assert.strictEqual(file('name with spaces.ts').before, 'original\n');
		assert.strictEqual(file('name with spaces.ts').after, 'changed\n');
		assert.strictEqual(file('old').before, 'removed');
		assert.strictEqual(file('old').after, '');
		assert.strictEqual(file('added').before, '');
		assert.strictEqual(file('added').after, 'new\n');
		for (const path of ['binary', 'big', 'link']) {
			assert.ok(file(path).skipped);
			assert.strictEqual(file(path).after, undefined);
		}
		await assert.rejects(candidateDiff(repo, 'feature', 'main', 'HEAD'));
		git('branch', '-f', 'feature', 'main');
		await assert.rejects(candidateDiff(repo, 'feature', 'main', sha));
	});

	test('rejects partial reviews and control characters in filenames', async () => {
		git('switch', '-qc', 'feature');
		write('fake\ncomment', 'text');
		await assert.rejects(candidateDiff(repo, 'feature', 'main', build()), /safely/);
		git('switch', '-q', 'feature');
		for (let i = 0; i < 65; i++) { write(String(i), 'change'); }
		await assert.rejects(candidateDiff(repo, 'feature', 'main', build()), /64 files/);
	});

	test('resume requires the same linked worktree and assigned branch', async () => {
		const tree = await agentWorktree(repo, 'abcd1234', 'worker', true);
		assert.strictEqual(await agentWorktree(repo, 'abcd1234', 'worker', false), tree);
		await assert.rejects(agentWorktree(repo, 'abcd1234', 'worker', true));
		git('-C', tree, 'switch', '-qc', 'other');
		await assert.rejects(agentWorktree(repo, 'abcd1234', 'worker', false), /original worktree/);
	});

	test('only a registered session checkout supplies an inferred listener directory', async () => {
		const tree = await agentWorktree(repo, 'abcd1234', 'worker', true);
		const project = git('rev-parse', '--show-toplevel');
		const dirs = new Map([[21, tree + '/src']]);
		const find = (session: string, name: string) => listenerWorktrees(session, [repo], [{ name, project }], dirs);
		assert.deepStrictEqual(await find('abcd1234', 'other'), []);
		assert.deepStrictEqual(await find('abcd1235', 'worker'), []);
		assert.deepStrictEqual(await listenerWorktrees('abcd1234', [repo], [{ name: 'worker', project: root }], dirs), []);
		const verified = await find('abcd1234', 'worker');
		assert.deepStrictEqual(verified, [tree]);
		const child = { pid: 21, parent: 1, group: 21, program: 'node', tty: '??', ended: false, started: 'day1', seconds: 10, memory: 10, cpu: 0 };
		const scan = { at: 10, dirs, ports: new Map([[21, [5173]]]), all: new Map([[21, child]]) };
		const inventory = new ProcessInventory();
		assert.deepStrictEqual(inventory.update(scan, [], [project]).rows, []);
		const row = inventory.update(scan, [], [project, ...verified]).rows[0];
		assert.strictEqual(row.source, 'folder');
		assert.strictEqual(row.confidence, 'inferred');
		assert.strictEqual(row.leftover, false);
		assert.strictEqual(row.agent, undefined);
		git('-C', tree, 'switch', '-qc', 'other');
		assert.deepStrictEqual(await find('abcd1234', 'worker'), []);
		git('-C', tree, 'switch', '-q', 'sona/abcd1234/worker');
		writeFileSync(join(tree, '.git'), 'gitdir: ../missing\n');
		assert.deepStrictEqual(await find('abcd1234', 'worker'), []);
	});
});
