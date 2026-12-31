// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import * as assert from 'assert';
import { execFileSync } from 'child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { agentWorktree } from '../../node/agentWorktree.js';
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
});
