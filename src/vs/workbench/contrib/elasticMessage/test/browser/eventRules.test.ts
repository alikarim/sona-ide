// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import type { IEmRequest } from '../../../../../platform/elasticMessage/common/elasticMessage.js';
import { due, guard, Schedule, signals, transitions, unavailable, validate } from '../../browser/eventRules.js';
import { IProjectSnapshot, observed, Observation } from '../../browser/projectState.js';

suite('Events and schedules', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const rule: Schedule = { id: 'a', name: 'Review', when: 'interval', minutes: 10, next: 1000, count: 0, max: 2, cooldown: 1, action: 'notify', enabled: true, logOnly: true, text: 'Check' };
	const a = { name: 'dev', host: 'claude', pid: 3, state: 'idle', project: '/' };
	const s: IProjectSnapshot = { session: 'abc', at: 100000, state: { connected: true, requests: [], agents: [a] }, commands: new Map(), observations: new Map([['dev', 'clear']]) };
	const work = { objective: 'Build', role: '', doneWhen: '', remind: false };

	test('one-time fires once and is consumed even when missed', () => {
		for (const opening of [true, false]) {
			const r: Schedule = { ...rule, when: 'once' };
			assert.strictEqual(due(r, 999, opening), undefined);
			assert.strictEqual(due(r, 1000, opening), opening ? 'missed' : 'run');
			assert.strictEqual(due(r, 1000, false), undefined);
			assert.strictEqual(r.enabled, false);
		}
	});

	test('reopen and sleep advance to the next aligned slot without replay', () => {
		const r = { ...rule };
		assert.strictEqual(due(r, 1201001, true), 'missed');
		assert.strictEqual(r.next, 1801000);
		assert.strictEqual(due(r, 2501000, false), 'missed');
		assert.strictEqual(due(r, 3001000, false), 'run');
		assert.strictEqual(r.next, 3601000);
	});

	test('reject zero limits, invalid intervals and instructions for uncertain events', () => {
		assert.strictEqual(validate(rule), undefined);
		for (const patch of [{ max: 0 }, { minutes: 0 }, { cooldown: -1 }, { next: NaN }]) { assert.ok(validate({ ...rule, ...patch })); }
		assert.ok(validate({ ...rule, agent: 'dev', when: 'em.uncertain', action: 'instruct_agent' }));
	});

	test('guard checks live assignment and observations, even for manual actions', () => {
		const check = (patch: Partial<IProjectSnapshot>) => guard({ ...s, ...patch }, a.name, work);
		assert.strictEqual(check({}), undefined);
		for (const state of ['gone', 'working', 'blocked', 'starting']) { assert.ok(check({ state: { ...s.state, agents: [{ ...a, state }] } })); }
		for (const state of ['uncertain', 'escalated', 'open']) { assert.ok(check({ state: { ...s.state, requests: [{ state, to: 'dev' } as IEmRequest] } })); }
		assert.ok(check({ observations: new Map() }));
		assert.ok(check({ observations: new Map([['dev', 'executing']]) }));
		assert.ok(check({ terminals: new Map([['dev', { pid: 3, inputAt: s.at }]]) }));
		assert.ok(guard(s, a.name, { ...work, reached: true }));
		assert.ok(guard(s, a.name, work, 42));
	});

	test('only broker messages tolerate limited command visibility on Antigravity and Pi', () => {
		for (const host of ['agy', 'pi']) {
			const agent = { ...a, host };
			const sample = { pid: agent.pid, commands: [] };
			const snapshot: IProjectSnapshot = { ...s, state: { ...s.state, agents: [agent] }, observations: new Map([[a.name, observed(agent, sample, 90)]]) };
			assert.strictEqual(snapshot.observations.get(a.name), 'unsupported');
			assert.strictEqual(unavailable(snapshot, a.name, 'message'), undefined);
			assert.ok(guard(snapshot, a.name, work));
			for (const obs of ['executing', 'long-running', 'unknown'] as const) {
				assert.ok(unavailable({ ...snapshot, observations: new Map<string, Observation>([[a.name, obs]]) }, a.name, 'message'));
			}
			assert.ok(unavailable({ ...snapshot, state: { ...snapshot.state, agents: [{ ...agent, state: 'working' }] } }, a.name, 'message'));
			assert.ok(unavailable({ ...snapshot, state: { ...snapshot.state, requests: [{ state: 'uncertain', to: a.name } as IEmRequest] } }, a.name, 'message'));
			assert.ok(unavailable({ ...snapshot, state: { ...snapshot.state, agents: [a] } }, a.name, 'message'));
		}
	});

	test('reset is advisory and provider warnings suppress idle instructions', () => {
		const warning = { status: 'rate_limited', source: 'otlp', confidence: 'reported', observedAt: 15, resetsAt: s.at } as const;
		const limited = { ...s, warnings: new Map([['dev', warning]]) };
		assert.deepStrictEqual(signals(limited, () => true).map(e => e.kind), ['agent.rate_limited', 'agent.reset_due']);
		assert.ok(guard(limited, a.name, work));
		assert.deepStrictEqual(transitions(limited, s), []);
	});

	test('offline traffic and process exit are independent signals', () => {
		const gone = { ...a, state: 'gone', delivery_waiting: true };
		assert.deepStrictEqual(signals({ ...s, state: { ...s.state, agents: [gone] } }, () => true).map(e => e.kind), ['agent.exited', 'delivery.waiting']);
	});

	test('only the last finished prerequisite raises task.unblocked', () => {
		const plan = (done: boolean) => ({ next: 3, tasks: [1, 2].map(id => ({ id, done: id === 1 && done, owner: a.name, needs: id === 2 ? [1] : [], title: 'test', doneWhen: '' })) });
		const now = { ...s, plan: plan(true) };
		assert.deepStrictEqual(transitions({ ...s, plan: plan(false) }, now).map(e => e.kind), ['plan.changed', 'task.completed', 'task.unblocked']);
		assert.deepStrictEqual(transitions(now, now), []);
	});
});
