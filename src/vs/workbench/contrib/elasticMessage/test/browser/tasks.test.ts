/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IEmMessage, IEmRequest } from '../../../../../platform/elasticMessage/common/elasticMessage.js';
import { durationLabel, ITask, periodsOf, tasksOf, typicalTime } from '../../browser/tasks.js';

suite('Tasks', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	const start = new Date(2026, 5, 10, 12).getTime();
	let seq = 0;
	const message = (kind: string, from: string, to: string, minute: number, text: string, reply_to?: string, id = `m${++seq}`): IEmMessage => ({ id, seq: ++seq, thread: 't', from, to: [to], kind, parts: [{ type: 'text', text }], reply_to, created_at: new Date(start + minute * 60_000).toISOString() });
	const request = (id: string, state: string, kind = 'task'): IEmRequest => ({ id, thread: 't', from: 'a', to: 'b', kind, state, reminders: 0, attempt: 1, why: null, checked: null, findings: [], findings_total: 0, waits_for: null, parts: [{ type: 'text', text: 'old' }], history: [{ event: 'opened', cause: 'a', at: start / 1000 }] });
	const tasks = (messages: IEmMessage[], requests: IEmRequest[] = [], minute = 60) => tasksOf([{ id: 't', messages, partial: false }], requests, start + minute * 60_000);
	const done = (ended: number, accepted?: number): ITask => ({ id: '', thread: '', title: '', from: 'a', to: 'b', state: 'done', asked: ended - 600_000, accepted, ended, note: '' });

	test('says who is responsible, how far it is, and what was said last', () => {
		const messages = [
			message('task', 'a', 'b', 0, 'Review\nall of it', undefined, 'x'), message('accept', 'b', 'a', 2, 'Yes', 'x'), message('progress', 'b', 'a', 5, 'Half', 'x'),
			message('inform', 'c', 'a', 6, 'Not about it', 'x'), message('ask', 'a', 'b', 7, 'A question'),
		];
		assert.deepStrictEqual(tasks(messages, [request('x', 'accepted')]), [{ id: 'x', thread: 't', title: 'Review', from: 'a', to: 'b', state: 'working', asked: start, accepted: start + 120_000, ended: undefined, note: 'Half' }]);
		const [ended] = tasks([...messages, message('done', 'b', 'a', 12, 'All good', 'x')]);
		assert.deepStrictEqual([ended.state, ended.ended, ended.note, typicalTime([ended])], ['done', start + 720_000, 'All good', 600_000]);
	});

	test('the broker says what is open, the messages how it ended', () => {
		const task = message('task', 'a', 'b', 0, 'Do it', undefined, 'x');
		const state = (messages: IEmMessage[], open?: string, minute?: number) => tasks([task, ...messages], open ? [request('x', open)] : [], minute)[0].state;
		assert.deepStrictEqual([
			state([], 'open'), state([], 'uncertain'), state([], 'escalated'), state([message('failed', 'b', 'a', 1, '', 'x')]), state([message('decline', 'b', 'a', 1, '', 'x')]),
			state([message('cancel', 'a', 'b', 1, '', 'x')]), state([message('done', 'c', 'a', 1, '', 'x')]), state([]), state([], undefined, 0.05),
		], ['waiting', 'needsYou', 'needsYou', 'failed', 'declined', 'cancelled', 'closed', 'closed', 'waiting']);
	});

	test('interrupted work and failed delivery have distinct recovery labels even before history loads', () => {
		const sent = message('task', 'a', 'b', 0, 'Inspect');
		for (const messages of [[], [sent]]) {
			assert.strictEqual(tasks(messages, [request(sent.id, 'uncertain')])[0].decision, 'Interrupted Task');
			assert.strictEqual(tasks(messages, [request(sent.id, 'escalated')])[0].decision, 'Task Not Delivered');
			assert.strictEqual(tasks(messages, [request(sent.id, 'accepted')])[0].decision, undefined);
		}
	});

	test('an open task counts also before its message is read, a question never', () => {
		assert.deepStrictEqual(tasks([], [request('x', 'open'), request('y', 'open', 'ask')]).map(({ id, title, asked }) => [id, title, asked]), [['x', 'old', start]]);
	});

	test('counts by days that begin at midnight, and by weeks if there are many', () => {
		const at = (day: number, hour: number, minute = 0) => new Date(2026, 5, day, hour, minute).getTime();
		const all = [done(at(10, 0)), done(at(9, 23, 59)), done(at(4, 0)), done(at(3, 23, 59)), { ...done(at(10, 1)), state: 'failed' as const }];
		assert.deepStrictEqual(periodsOf(all, 7, start).map(period => period.done), [1, 0, 0, 0, 0, 1, 1]);
		const weeks = periodsOf(all, 91, start);
		assert.deepStrictEqual([weeks.length, weeks.at(-1)!.done, weeks.at(-2)!.done, weeks.every((week, i) => !i || week.from === weeks[i - 1].to)], [13, 3, 1, true]);
	});

	test('the typical time is the one in the middle', () => {
		assert.deepStrictEqual([typicalTime([]), typicalTime([done(start, start - 1000), done(start, start - 3000), done(start, start - 9e9)]), typicalTime([done(start, start - 1000), done(start, start - 3000)])], [undefined, 3000, 2000]);
		assert.deepStrictEqual([200, 45_000, 720_000, 3_599_000, 11_100_000, 3 * 86_400_000].map(durationLabel), ['1 sec', '45 sec', '12 min', '1 hr 0 min', '3 hr 5 min', '3 days']);
	});
});
