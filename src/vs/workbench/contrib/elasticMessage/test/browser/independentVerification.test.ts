// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import * as assert from 'assert';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { clientMessageId } from '../../../../../platform/elasticMessage/common/clientAccess.js';
import { ITaskCheckout, unavailable } from '../../../../../platform/elasticMessage/common/taskScope.js';
import { readFindings, verificationBatches } from '../../browser/independentVerification.js';
import { checkPlan, IPlan, IPlanTask } from '../../browser/plan.js';
import { checkHistory, IVerificationAttempt } from '../../browser/taskEvidence.js';
import { sameFindings } from '../../browser/verifierRequest.js';

suite('Independent verification', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const task: IPlanTask = { id: 1, title: 'Export', doneWhen: 'CSV matches', owner: 'maker', needs: [], done: false };
	const plan: IPlan = { next: 2, tasks: [task] };
	const checkout: ITaskCheckout = { cwd: '/private/project', audit: unavailable('shared') };

	test('the exact UTF-16 limit is accepted and an oversized question or incomplete audit stops the whole request', () => {
		const encode = (title: string) => verificationBatches(plan, { ...task, title }, checkout)[0];
		const title = '📋' + '"'.repeat(50);
		const full = title.padEnd(title.length + 4000 - encode(title).text.length, 'x');
		const batch = encode(full);
		assert.strictEqual(batch.text.length, 4000);
		assert.deepStrictEqual(batch.keys, ['T1']);
		assert.ok(batch.text.includes('unavailable') && !batch.text.includes(checkout.cwd));
		assert.throws(() => encode(full + 'x'), /4,000/);
		assert.throws(() => verificationBatches(plan, task, { ...checkout, audit: { ...checkout.audit, truncated: true } }), /scope audit/);
	});

	test('complete checks include their own versioned scenarios, even with several rules per check', () => {
		const ids = Array.from({ length: 10 }, (_, i) => String(i + 1).padStart(3, '0'));
		const requirements = ids.map(n => ({ rule: 'R' + n, given: 'a seat', when: 'selected', then: 'held', design: 'One lock', test: 'Seats' }));
		const verification = ids.map(n => ({ id: 'V-' + n, title: 'Seat ' + n, method: 'Inspect', expectedEvidence: 'One seat',
			invariants: ['Unique'], requirements: n === '001' ? ['REQ-001', 'REQ-010'] : ['REQ-' + n] }));
		const make = () => {
			const t = { ...task, links: ids.map(n => 'SPEC-001 v1 REQ-' + n), checks: ids.map(n => 'SPEC-001 v1 V-' + n),
				deliverables: ['Receipt'], invariants: ['No duplicate bookings'], writeScope: ['src/'] };
			const p = { ...plan, tasks: [t], specs: [{ history: [{ title: 'Reserve', objective: 'Booking', requirements, verification }] }] };
			checkPlan(p);
			return verificationBatches(p, t, checkout);
		};
		const batches = make();
		assert.deepStrictEqual(batches.map(b => b.keys.length), [3, 3, 3, 1]);
		assert.strictEqual(new Set(batches.map(b => b.id)).size, 4);
		for (const { text, keys } of batches) {
			assert.ok(text.length <= 4000);
			const body = JSON.parse(text.split('\n').at(-1)!);
			assert.deepStrictEqual(body.keys, keys);
			assert.deepStrictEqual(body.deliverables, ['Receipt']);
			for (const c of body.checks) {
				assert.deepStrictEqual(c.invariants, ['Unique']);
				for (const key of c.requirements) {
					assert.strictEqual(body.requirements.find((r: { id: string }) => r.id === key).design, 'One lock');
				}
			}
		}
		for (const r of requirements) { r.rule = 'x'.repeat(1700); }
		verification[0].requirements.pop();
		assert.ok(make().every((b, i) => b.text.startsWith('Independent verification ' + (i + 1) + '/10.')));
		requirements[9].rule = 'x'.repeat(4000);
		assert.throws(make, /V-010/);
	});

	test('accept complete proposals in check order and distinguish operator edits', () => {
		const batch = { id: clientMessageId(), keys: ['SPEC-001 v1 V-001', 'SPEC-001 v1 V-002'], text: 'Question' };
		const a = { check: batch.keys[0], status: 'pass', summary: 'OK' };
		const b = { check: batch.keys[1], status: 'fail', summary: 'Missing row' };
		const reply = { turn: batch.id, checks: [b, a], failureStage: 'implementation' };
		const proposal = readFindings(batch, '\x60\x60\x60json\n' + JSON.stringify(reply) + '\n\x60\x60\x60');
		assert.deepStrictEqual(proposal.checks, [a, b]);
		assert.ok(sameFindings(proposal, readFindings(batch, JSON.stringify(reply))));
		assert.ok(!sameFindings(proposal, { ...proposal, failureStage: 'planning' }));
		assert.ok(!sameFindings(proposal, { ...proposal, checks: proposal.checks.map(c => ({ ...c, summary: 'Edited' })) }));
		const pending = { ...b, status: 'inconclusive' };
		assert.ok(!readFindings(batch, JSON.stringify({ turn: batch.id, checks: [a, pending] })).failureStage);
		for (const patch of [{ turn: clientMessageId() }, { checks: [a] }, { checks: [b, b] }, { checks: [a, pending] }, { confirmedBy: 'You' },
			{ failureStage: undefined }, { failureStage: 'retry' }, ...[{ command: 'test' }, { summary: 'a\nb' }, { summary: 'x'.repeat(1001) },
				{ status: 'ok' }, { check: 'SPEC-001 v2 V-001' }].map(p => ({ checks: [{ ...a, ...p }, b] }))]) {
			assert.throws(() => readFindings(batch, JSON.stringify({ ...reply, ...patch })));
		}
		assert.throws(() => readFindings(batch, JSON.stringify(reply).padEnd(4001)), /4,000/);
		assert.throws(() => readFindings(batch, JSON.stringify(reply) + ' extra'), /complete JSON/);
	});

	test('attempt provenance stores bounded distinct exchanges and agrees with attribution', () => {
		const exchange = { request: clientMessageId(), reply: clientMessageId() };
		const proposal = { agent: 'tester', messages: [exchange] };
		const attempt: IVerificationAttempt = { id: generateUuid(), at: Date.now(), links: [], proposal, verifier: '@tester', confirmedBy: 'You',
			checks: [{ check: 'T1', status: 'inconclusive', summary: 'Missing fixture' }] };
		const check = (patch: Partial<IVerificationAttempt>) => checkHistory({ ...plan, tasks: [{ ...task, verification: [{ ...attempt, ...patch }] }] });
		check({});
		check({ verifier: 'You' });
		assert.throws(() => check({ verifier: '@other' }));
		for (const p of [{ ...proposal, ticket: 'private' }, { ...proposal, messages: [] }, { ...proposal, agent: 'sona' },
			{ ...proposal, messages: [{ ...exchange, reply: exchange.request }] }, { ...proposal, messages: [exchange, exchange] }]) {
			assert.throws(() => check({ proposal: p }));
		}
	});
});
