// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { criteria, objective } from '../../browser/plan.js';
import { currentReview, lineRange, reviewFeedback } from '../../browser/reviewNotes.js';

suite('Candidate feedback', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const target = { session: 'abcd', folder: '/shop', owner: 'worker', task: 1, round: 'round', commit: 'a'.repeat(40), source: 'feature', target: 'main' };
	const files = [{ path: 'test "a".ts', status: 'M', beforeMode: '100644', afterMode: '100644', before: 'old', after: 'secret\nnext' }];
	const note = { file: 0, side: 'candidate' as const, start: 1, end: 2, text: 'Cover empty inputs.' };
	test('line selections exclude a trailing newline and preserve a single cursor', () => {
		assert.deepStrictEqual(lineRange(1, 3, 1), { start: 1, end: 2 });
		assert.deepStrictEqual(lineRange(3, 3, 1), { start: 3, end: 3 });
	});
	test('one bounded batch carries both sides and the exact round, without source text', () => {
		const text = reviewFeedback(target, files, [note, { ...note, side: 'base', end: 1, text: 'Explain removal.' }]);
		for (const part of [target.commit, target.round, JSON.stringify(files[0].path), 'candidate L1–2', 'base L1', note.text, 'Explain removal.']) { assert.ok(text.includes(part)); }
		assert.ok(!text.includes('secret'));
		assert.throws(() => reviewFeedback(target, files, []));
		for (const bad of [{ file: 1 }, { start: 0 }, { end: 3 }, { text: ' ' }, { text: 'x'.repeat(1500) }]) {
			assert.throws(() => reviewFeedback(target, files, [{ ...note, ...bad }]));
		}
	});
	test('changed assignment, candidate, owner, goal and retired rounds cannot receive notes', () => {
		const task = { id: 1, owner: target.owner, title: 'Parser', needs: [], done: false, doneWhen: 'Tests pass', mr: { source: 'feature', target: 'main', reviewers: ['alice'], round: { id: target.round, candidate: target.commit, goal: 'Goal' } } };
		const plan = { next: 2, tasks: [task] };
		const work = { role: '', remind: false, planTask: 1, objective: objective(task), doneWhen: criteria(plan, task) };
		assert.ok(currentReview(target, plan, 'Goal', work));
		for (const change of [{ owner: 'other' }, { round: 'old' }, { commit: 'b'.repeat(40) }, { source: 'new' }, { task: 2 }]) {
			assert.ok(!currentReview({ ...target, ...change }, plan, 'Goal', work));
		}
		assert.ok(!currentReview(target, plan, 'Changed', work));
		assert.ok(!currentReview(target, plan, 'Goal', { ...work, reached: true }));
		assert.ok(!currentReview(target, plan, 'Goal', undefined));
	});
});
