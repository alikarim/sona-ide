// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import * as assert from 'assert';
import { mock } from '../../../../../base/test/common/mock.js';
import { IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { ITerminalService } from '../../../terminal/browser/terminal.js';
import { runVisibleCheck, scopeSummary, validCommand } from '../../browser/verificationView.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { dispatchWarnings } from '../../browser/agentGoals.js';
import { ISessionRecord } from '../../browser/agentSessions.js';
import { guard, transitions } from '../../browser/eventRules.js';
import { checkPlan, criteria, IPlan, objective, situation } from '../../browser/plan.js';
import { IProjectSnapshot } from '../../browser/projectState.js';
import { approveDraft, ISpec } from '../../browser/specs.js';
import { acceptPrerequisite, blocked, IVerificationAttempt, preserveHistory, recordAttempt, reopen, specFailures } from '../../browser/taskEvidence.js';

suite('Human verification', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const refs = (v: number, structured = true) => ({ links: ['SPEC-001 v' + v + ' REQ-001'], ...structured ? { checks: ['SPEC-001 v' + v + ' V-001'] } : {} });
	function fixture(structured = true): IPlan {
		const spec: ISpec = { title: 'Seats', objective: 'Keep capacity', requirements: [{ rule: 'No extra seats', given: 'One seat', when: 'Two applicants', then: 'One succeeds', test: '' }],
			...structured ? { verification: [{ id: 'V-001', title: 'Race', method: 'Submit both', expectedEvidence: 'One success', requirements: ['REQ-001'], invariants: ['Nonnegative capacity'] }] } : {} };
		return { next: 3, specs: [{ history: [spec] }], tasks: [
			{ id: 1, owner: 'dev', title: 'Reserve', needs: [], done: true, doneWhen: 'Stored', evidence: 'One row', ...refs(1, structured) },
			{ id: 2, owner: 'qa', title: 'Test', needs: [1], done: false, doneWhen: 'Verified', ...refs(1, structured) }
		] };
	}
	const snapshot = (plan: IPlan): IProjectSnapshot => ({ session: 'abcd', at: 123, plan, commands: new Map(), observations: new Map([['qa', 'clear']]),
		state: { connected: true, agents: [{ name: 'qa', host: 'claude', pid: 12, project: '/', state: 'idle' }], requests: [] } });
	function revise(plan: IPlan, structured = true) {
		const history = plan.specs![0].history;
		const updated = approveDraft({ ...plan, specs: [{ history, draft: { ...history.at(-1)!, objective: 'Tighten capacity' } }] }, 0);
		return { ...updated, tasks: [plan.tasks[0], { ...plan.tasks[1], ...refs(history.length + 1, structured) }] };
	}
	const attempt = (): IVerificationAttempt => ({ id: generateUuid(), at: 123, verifier: 'You', confirmedBy: 'You', links: refs(1).links,
		checks: [{ check: 'SPEC-001 v1 V-001', status: 'pass', summary: 'One stored record' }] });
	for (const structured of [false, true]) {
		test('relinking the dependent alone cannot release it · structured ' + structured, () => {
			const p = revise(fixture(structured), structured);
			checkPlan(p);
			const [prior, task] = p.tasks;
			const work = { role: 'QA', planTask: 2, objective: objective(task), doneWhen: criteria(p, task), remind: true };
			assert.strictEqual(situation(p, task, snapshot(p).state, undefined).status, 'Waiting');
			assert.ok(guard(snapshot(p), 'qa', work));
			for (const reason of ['', 'x'.repeat(501), 'a\nb', 'a\u200bb']) { assert.throws(() => acceptPrerequisite(p, task, prior, reason)); }
			const accepted = acceptPrerequisite(p, task, prior, 'Reviewed existing evidence');
			checkPlan(accepted);
			assert.strictEqual(situation(accepted, accepted.tasks[1], snapshot(p).state, undefined).status, 'Ready');
			assert.strictEqual(guard(snapshot(accepted), 'qa', work), undefined);
			assert.ok(transitions(snapshot(p), snapshot(accepted)).some(e => e.kind === 'task.unblocked'));
			const next = revise(accepted, structured);
			assert.ok(blocked(next, next.tasks[1]));
			const opened = reopen(p, prior);
			checkPlan(opened);
			assert.strictEqual(opened.tasks[0].legacyCompletion?.evidence, 'One row');
			assert.strictEqual(opened.tasks[0].evidence, undefined);
			assert.ok(blocked(opened, task));
		});
	}
	test('command checks reject unsafe text, stale assignments and untrusted workspaces before opening a terminal', async () => {
		const terminals = new (mock<ITerminalService>())();
		let trusted = false;
		const trust = new class extends mock<IWorkspaceTrustManagementService>() {
			override isWorkspaceTrusted() { return trusted; }
		}();
		for (const text of ['', 'a\nb', 'a\0b', 'a\u200bb', 'a\u2028b', 'a\tb', 'a'.repeat(1001), '$' + '{workspaceFolder}']) {
			assert.ok(!validCommand(text));
		}
		await assert.rejects(runVisibleCheck(terminals, trust, '/repo', 'test', () => true), /trusted project/);
		trusted = true;
		await assert.rejects(runVisibleCheck(terminals, trust, '/repo', 'test', () => false), /trusted project/);
		await assert.rejects(runVisibleCheck(terminals, trust, '/repo\nbad', 'test', () => true), /control characters/);
		for (const source of ['shared', 'worktree', 'candidate'] as const) {
			const note = scopeSummary({ status: 'unavailable', total: 0, changed: [], outside: [], source, truncated: false });
			assert.ok(note.includes('unavailable') && !note.includes('Within'));
		}
	});
	test('a superseded task stays blocked after accepting its prerequisite until its own links are current', () => {
		const original = fixture(), p = revise(original);
		const stale = { ...p, tasks: original.tasks };
		const accepted = acceptPrerequisite(stale, stale.tasks[1], stale.tasks[0], 'No impact');
		assert.ok(blocked(accepted, accepted.tasks[1]));
		assert.throws(() => recordAttempt(accepted, accepted.tasks[1], attempt()));
		assert.ok(!transitions(snapshot(stale), snapshot(accepted)).some(e => e.kind === 'task.unblocked'));
		assert.throws(() => preserveHistory(original, { ...original, specs: [] }));
	});
	test('per-check results cannot be forged from partial, duplicate or inconclusive checks', () => {
		const p = fixture(), t = p.tasks[1], a = attempt();
		for (const checks of [[], [...a.checks, ...a.checks], [{ ...a.checks[0], check: 'SPEC-002 v1 V-001' }]]) {
			assert.throws(() => recordAttempt(p, t, { ...a, checks }));
		}
		const pending = recordAttempt(p, t, { ...a, checks: [{ ...a.checks[0], status: 'inconclusive' }] });
		checkPlan(pending);
		assert.strictEqual(pending.tasks[1].done, false);
		assert.throws(() => checkPlan({ ...pending, tasks: [p.tasks[0], { ...pending.tasks[1], done: true, evidence: 'ok' }] }));
		const passed = recordAttempt(pending, pending.tasks[1], attempt());
		checkPlan(passed);
		preserveHistory(pending, passed);
		assert.throws(() => preserveHistory(passed, p));
		const again = reopen(passed, p.tasks[0]);
		checkPlan(again);
		assert.ok(again.tasks.every(t => !t.done && !t.evidence));
		assert.strictEqual(again.tasks[1].verification?.length, 2);
	});
	test('bounds attempt fields and retained scope and terminal data', () => {
		const p = fixture(), a = attempt();
		const check = (attempt: IVerificationAttempt) => checkPlan({ ...p, tasks: [p.tasks[0], { ...p.tasks[1], verification: [attempt] }] });
		for (const patch of [{ summary: 'a\nb' }, { summary: 'x'.repeat(1001) }, { summary: 'a\u200bb' }, { output: '\x1b[31m' }, { output: '\0' }, { output: 'x'.repeat(4001) }]) {
			assert.throws(() => check({ ...a, checks: [{ ...a.checks[0], command: 'test', exitCode: 0, output: '', ...patch }] }));
		}
		const paths = Array.from({ length: 201 }, (_, i) => String(i));
		assert.throws(() => check({ ...a, scope: { status: 'clean', source: 'worktree', total: 201, truncated: true, changed: paths, outside: [] } }));
		check({ ...a, scope: { status: 'outside', source: 'shared', total: 201, truncated: true, changed: paths.slice(0, 200), outside: ['2'] } });
	});
	test('only the most recent failure enters the next brief, without raw logs', () => {
		let p = fixture();
		for (let n = 1; n <= 50; n++) {
			const a = attempt();
			p = recordAttempt(p, p.tasks[1], { ...a, failureStage: 'implementation', checks: [{ ...a.checks[0], status: 'fail',
				summary: 'failure-' + n + ' ' + 'x'.repeat(960), exitCode: 1, command: 'test', output: 'private log' }] });
			checkPlan(p);
			const brief = criteria(p, p.tasks[1]);
			assert.ok(brief.includes('failure-' + n + ' ') && brief.includes('Nonnegative capacity') && !brief.includes('private log') && brief.length < 1200);
			assert.ok(!brief.includes('failure-' + (n - 1) + ' '));
		}
		const [prior, full] = p.tasks;
		assert.match(blocked(p, full)!, /history full/);
		assert.throws(() => recordAttempt(p, full, attempt()));
		assert.throws(() => checkPlan({ ...p, tasks: [prior, { ...full, verification: [...full.verification!, attempt()] }] }), /50/);
	});
	test('inconclusive rechecks retain the last repair criteria until a decisive result', () => {
		const p = fixture(), a = attempt();
		const repair = recordAttempt(p, p.tasks[1], { ...a, failureStage: 'implementation', checks: [{ ...a.checks[0], status: 'fail', summary: 'Overbooked' }] });
		const brief = criteria(repair, repair.tasks[1]);
		const pending = recordAttempt(repair, repair.tasks[1], { ...attempt(), checks: [{ ...a.checks[0], status: 'inconclusive' }] });
		checkPlan(pending);
		assert.ok(brief.includes('Overbooked'));
		assert.strictEqual(criteria(pending, pending.tasks[1]), brief);
		const passed = recordAttempt(pending, pending.tasks[1], attempt());
		assert.ok(!criteria(passed, passed.tasks[1]).includes('Overbooked'));
	});
	test('specification failures create a linked draft and planning failures hold for an edit', () => {
		const p = fixture(), a = attempt();
		const failed = { ...a, checks: [{ ...a.checks[0], status: 'fail' as const }] };
		const spec = recordAttempt(p, p.tasks[1], { ...failed, failureStage: 'specification' });
		checkPlan(spec);
		assert.ok(spec.specs![0].draft && blocked(spec, spec.tasks[1]));
		assert.deepStrictEqual(specFailures(spec, 0)[0].affected, [a.checks[0].check, a.links[0]]);
		const next = approveDraft(spec, 0);
		assert.ok(!next.specs![0].draft && blocked(next, next.tasks[1]));
		const plan = recordAttempt(p, p.tasks[1], { ...failed, failureStage: 'planning' });
		checkPlan(plan);
		assert.ok(blocked(plan, plan.tasks[1]));
	});
	test('overlap applies only to concurrent assignments sharing a checkout', () => {
		const p = fixture();
		const plan = { ...p, tasks: [{ ...p.tasks[0], done: false, evidence: undefined, writeScope: ['src/'] }, { ...p.tasks[1], needs: [], writeScope: ['src/api.ts'] }] };
		const record: ISessionRecord = { plan, used: 1, folders: ['a'], running: [], removed: [], agents: [
			{ name: 'dev', folder: 'a', tasksFrom: [], host: 'codex', work: { role: '', objective: 'Reserve', doneWhen: 'Stored', remind: false, planTask: 1 } },
			{ name: 'qa', folder: 'a', tasksFrom: [], host: 'codex' }
		] };
		assert.strictEqual(dispatchWarnings(record, plan.tasks[1]).length, 1);
		for (const change of [{ isolated: true }, { folder: 'b' }, { work: undefined }]) {
			assert.deepStrictEqual(dispatchWarnings({ ...record, agents: [{ ...record.agents[0], ...change }, record.agents[1]] }, plan.tasks[1]), []);
		}
	});
});
