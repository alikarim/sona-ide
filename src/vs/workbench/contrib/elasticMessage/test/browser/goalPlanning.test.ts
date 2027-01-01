// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { IVerificationAttempt } from '../../browser/taskEvidence.js';
import { briefOf, LONGEST_BRIEF } from '../../browser/agentGoals.js';
import { scopeWarnings } from '../../browser/verification.js';
import { STANDARD_ROLES } from '../../browser/agentRoles.js';
import { approvedPlan, blankDraft, checkBriefs, checkDraft, GoalDraft, proposalPrompt, proposeTeam, readProposal, readReview, removeItem } from '../../browser/goalPlanning.js';
import { checkPlan, criteria, emptyPlan, layers, objective, situation, validEvidence } from '../../browser/plan.js';
import { approveDraft, checkSpecs, linked, markdown, taskChecks } from '../../browser/specs.js';
import { prepareTeam } from '../../browser/teams.js';

suite('Goal planning', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const roles = STANDARD_ROLES;
	const make = (): GoalDraft => ({
		goal: 'Enroll safely', title: 'Last seat', questions: [],
		requirements: [{ rule: 'Keep capacity', given: 'One seat', when: 'Two applications', then: 'One admission', test: 'race' }],
		verification: [{ id: 'V-001', title: 'Seat race', method: 'Send synchronized requests', expectedEvidence: 'One row', requirements: ['REQ-001'], invariants: [] }],
		tasks: [
			{ title: 'Enroll', doneWhen: 'Capacity holds', role: 'developer', requirements: [1], needs: [] },
			{ title: 'Check capacity', doneWhen: 'Two requests race', role: 'tester', requirements: [1], needs: [1] }
		]
	});
	const accept = (d: GoalDraft) => readReview('{"approved":true,"summary":"Ready"}', d, 'checker');
	const owners = ['builder', 'qa'];

	test('accepts one bounded proposal, preserves seed rules and excludes instructions from the prompt', () => {
		const { goal, ...proposal } = make();
		const draft = blankDraft(goal);
		draft.requirements[0].rule = 'Keep capacity';
		const prompt = proposalPrompt(draft, roles);
		assert.ok(prompt.includes('developer') && !prompt.includes(roles[0].instructions));
		assert.deepStrictEqual(readProposal(JSON.stringify(proposal), draft, roles), make());
		draft.requirements[0].rule = 'Do not drop this';
		assert.throws(() => readProposal(JSON.stringify(proposal), draft, roles), /dropped/);
	});

	test('rejects fabricated authority, bad references, payloads and unrecognized reviews', () => {
		const { goal, ...p } = make();
		for (const value of [{ ...p, goal }, { ...p, host: 'codex' }, { ...p, approved: true }, { ...p, tasks: Array(101).fill(p.tasks[0]) },
			{ ...p, tasks: [{ ...p.tasks[0], done: true }] }, { ...p, tasks: [{ ...p.tasks[0], owner: 'alice' }] },
			{ ...p, tasks: [{ ...p.tasks[0], needs: [0] }] }, { ...p, title: 'Bad\nTitle' }, { ...p, tasks: {} }, null]) {
			assert.throws(() => readProposal(JSON.stringify(value), blankDraft(goal), roles));
		}
		for (const raw of ['null', '{"approved":"true","summary":"yes"}', '{"approved":true,"summary":" "}', '{"approved":true,"summary":"yes","run":true}']) {
			assert.throws(() => readReview(raw, make(), 'model'));
		}
	});

	test('blocks missing coverage, missing decisions, unknown roles, missing links and cycles', () => {
		const d = make();
		d.questions.push('Who has priority?');
		assert.throws(() => checkDraft(d, roles), /questions/);
		d.questions = [];
		d.requirements.push({ ...d.requirements[0], rule: 'Notify' });
		assert.throws(() => checkDraft(d, roles), /Link R2/);
		d.verification[0].requirements.push('REQ-002');
		d.tasks[0].requirements = [2];
		d.tasks[0].role = 'undeclared';
		assert.throws(() => checkDraft(d, roles), /role/);
		d.tasks[0].role = 'tester';
		d.tasks[0].needs = [3];
		assert.throws(() => checkDraft(d, roles), /Unknown/);
		d.tasks[0].needs = [2];
		assert.throws(() => checkDraft(d, roles), /depend/);
		d.tasks[0].needs = [];
		d.tasks[1].requirements = [1, 1];
		assert.throws(() => checkDraft(d, roles), /distinct/);
	});

	test('removing a middle item drops only its references and shifts higher IDs', () => {
		const d = make();
		d.tasks.push({ ...d.tasks[1], title: 'Report', needs: [1, 2], requirements: [1, 2, 3] });
		d.requirements.push({ ...d.requirements[0] }, { ...d.requirements[0], rule: 'Notify' });
		d.verification[0].requirements.push('REQ-002', 'REQ-003');
		removeItem(d, 'requirements', 1);
		assert.deepStrictEqual(d.verification[0].requirements, ['REQ-001', 'REQ-002']);
		removeItem(d, 'tasks', 1);
		assert.deepStrictEqual(d.tasks[1].requirements, [1, 2]);
		assert.deepStrictEqual(d.tasks[1].needs, [1]);
		checkDraft(d, roles);
	});

	test('a rejection or a change to the reviewed version cannot be adopted', () => {
		const d = make();
		const review = accept(d);
		const reject = readReview('{"approved":false,"summary":"Missing evidence"}', d, 'model');
		for (const verdict of [reject, undefined]) {
			assert.throws(() => approvedPlan(d, verdict, roles, emptyPlan, owners), /Review/);
		}
		d.tasks[0].role = 'tester';
		assert.throws(() => approvedPlan(d, review, roles, emptyPlan, owners), /Review/);
		d.tasks[0].role = 'developer';
		d.requirements[0].then = 'Two admissions';
		assert.throws(() => approvedPlan(d, review, roles, emptyPlan, owners), /Review/);
	});

	test('same reviewed work compiles to paused team stages and a versioned plan with bounded briefs', () => {
		const d = make();
		const team = proposeTeam(d);
		const { members, plan, rules, review } = prepareTeam(team, { roles, models: [], context: '', gitRoot: false });
		assert.ok(!rules.length && !review.enabled && members.every(m => !m.work.objective && !m.tasksFrom.length));
		const agents = members.map(m => ({ ...m, folder: 'file:///shop' }));
		const linkedPlan = approvedPlan(d, accept(d), roles, emptyPlan, agents.map(a => a.name));
		assert.deepStrictEqual(layers(plan).map(w => w.map(t => t.id)), [[1], [2]]);
		assert.ok(criteria(linkedPlan, linkedPlan.tasks[0]).includes('Then One admission'));
		checkBriefs(d.goal, linkedPlan, agents, 1);
		assert.throws(() => checkBriefs(d.goal, linkedPlan, [], 1), /owner/);
		assert.throws(() => checkBriefs('x'.repeat(12000), linkedPlan, agents, 1), /Shorten/);
	});

	test('requires a verification method before adoption and a recorded result before completion', () => {
		const d = make();
		d.requirements[0].test = '';
		d.verification[0].method = '';
		assert.throws(() => checkDraft(d, roles), /method/);
		d.verification[0].method = 'Compare stored count after synchronized requests';
		d.requirements[0].design = 'Reserve inside the transaction to avoid a lost update';
		const a = approvedPlan(d, accept(d), roles, emptyPlan, owners);
		assert.ok(criteria(a, a.tasks[0]).includes('lost update'));
		const completed = { ...a.tasks[0], done: true };
		for (const evidence of [undefined, '', ' ', 'x'.repeat(2001), 'ok\nfail', 'a\u200bb', 'a\u2028b']) {
			assert.ok(!validEvidence(evidence));
			assert.throws(() => checkPlan({ ...a, tasks: [{ ...completed, evidence }, a.tasks[1]] }));
		}
		checkPlan({ ...a, tasks: [{ ...completed, evidence: 'One row persisted' }, a.tasks[1]] });
	});

	test('independent tasks can share a stage and join at a verification gate', () => {
		const d = make();
		d.tasks.push({ ...d.tasks[0], title: 'Record response times', needs: [] });
		d.tasks[1].needs.push(3);
		const a = approvedPlan(d, accept(d), roles, emptyPlan, [...owners, 'peer']);
		assert.deepStrictEqual(layers(a).map(group => group.map(task => task.id)), [[1, 3], [2]]);
		assert.deepStrictEqual(proposeTeam(d).members.map(m => m.slot), ['developer', 'tester']);
	});

	test('normalizes only optional fields and accepts one fenced JSON response', () => {
		const { goal, ...p } = make();
		const fence = '\x60\x60\x60';
		const raw = JSON.stringify({ ...p, requirements: [{ ...p.requirements[0], design: null }],
			verification: [{ ...p.verification[0], kind: '', invariants: null }],
			tasks: p.tasks.map(t => ({ ...t, writeScope: null, deliverables: '', invariants: [], checks: null })) });
		assert.deepStrictEqual(readProposal(fence + 'json\n' + raw + '\n' + fence, blankDraft(goal), roles), make());
		const decision = '{"approved":true,"summary":"Ready"}';
		assert.deepStrictEqual(readReview(fence + '\n' + decision + '\n' + fence, make(), 'checker'), accept(make()));
		for (const bad of ['Preface ' + raw, raw + raw, fence + raw, raw.replace('null', 'false')]) {
			assert.throws(() => readProposal(bad, blankDraft(goal), roles));
		}
	});

	test('requires related verification coverage on both sides of adoption', () => {
		const d = make();
		d.requirements.push({ ...d.requirements[0], rule: 'Notify applicant' });
		d.tasks[1].requirements = [2];
		assert.throws(() => checkDraft(d, roles), /REQ-002/);
		d.verification.push({ ...d.verification[0], id: 'V-002', requirements: ['REQ-002'] });
		for (const checks of [[], ['V-002'], ['V-009'], ['V-001', 'V-001']]) {
			d.tasks[0] = { ...d.tasks[0], checks };
			assert.throws(() => checkDraft(d, roles));
		}
		d.tasks[0] = { ...d.tasks[0], checks: ['V-001'] };
		const approved = accept(d);
		const plan = approvedPlan(d, approved, roles, emptyPlan, owners);
		for (const checks of [undefined, [], ['SPEC-001 v1 V-002'], ['SPEC-001 v2 V-001']]) {
			assert.throws(() => checkSpecs({ ...plan, tasks: [{ ...plan.tasks[0], checks }, plan.tasks[1]] }));
		}
		d.verification[0].method = 'Inspect both responses';
		assert.throws(() => approvedPlan(d, approved, roles, emptyPlan, owners), /Review/);
		const original = plan.specs![0];
		const draft = { ...original.history[0], verification: d.verification };
		const next = approveDraft({ ...plan, specs: [{ ...original, draft }] }, 0);
		checkPlan(next);
		assert.ok(markdown(draft, 0, 2, false).includes('Inspect both responses'));
		assert.strictEqual(taskChecks(next, next.tasks[0])[0].check.method, 'Send synchronized requests');
		assert.throws(() => checkSpecs({ ...plan, specs: [{ ...original, draft: { ...draft, verification: undefined } }] }));
	});

	test('bounds the persisted contract, check shape, design and advisory paths', () => {
		const d = make();
		const plan = approvedPlan(d, accept(d), roles, emptyPlan, owners);
		const spec = plan.specs![0].history[0];
		for (const design of ['x'.repeat(4001), 'bad\tidea', 'bad\u2029idea']) {
			assert.throws(() => checkSpecs({ ...plan, specs: [{ history: [{ ...spec, requirements: [{ ...spec.requirements[0], design }] }] }] }));
		}
		for (const path of ['../secret', 'dir/../file', '/root', 'C:/root', 'a\\b', 'src//file', '.', 'a\u0000b', 'src/*', 'x'.repeat(301)]) {
			assert.throws(() => checkPlan({ ...plan, tasks: [{ ...plan.tasks[0], writeScope: [path] }, plan.tasks[1]] }));
		}
		for (const key of ['invariants', 'writeScope', 'deliverables', 'preconditions', 'checks']) {
			for (const values of [['x'.repeat(301)], ['bad\nentry'], Array.from({ length: 11 }, (_, i) => 'x' + i)]) {
				assert.throws(() => checkPlan({ ...plan, tasks: [{ ...plan.tasks[0], [key]: values }, plan.tasks[1]] }));
			}
		}
		for (const patch of [{ method: 'x'.repeat(301) }, { requirements: ['REQ-999'] }, { id: 'V-000' }, { run: true }]) {
			assert.throws(() => checkDraft({ ...d, verification: [{ ...d.verification[0], ...patch }] }, roles));
		}
		assert.throws(() => checkDraft({ ...d, verification: [...d.verification, d.verification[0]] }, roles));
		assert.deepStrictEqual(scopeWarnings([{ id: 1, writeScope: ['src/api/'] }, { id: 2, writeScope: ['src/api2'] }]), []);
		assert.strictEqual(scopeWarnings([{ id: 1, writeScope: ['src/api/'] }, { id: 2, writeScope: ['src/API/file.ts'] }]).length, 1);
	});

	test('six linked enrollment requirements and six tasks leave brief headroom even at the final join', () => {
		const d = make();
		const outcomes = ['Reserve the last seat', 'Prevent duplicate requests', 'Reject closed courses', 'Undo a cancellation', 'Notify the student', 'Verify consistent enrollment'];
		d.requirements = outcomes.map(rule => ({ rule, given: 'A class with one seat and two applicants', when: 'Requests arrive concurrently',
			then: 'The roster agrees with all accepted requests', test: '', design: 'Use a transaction to keep capacity and roster consistent' }));
		d.verification = outcomes.map((title, i) => ({ id: 'V-00' + (i + 1), title, method: 'Synchronize two requests and compare responses with stored state',
			expectedEvidence: 'Recorded response codes match the final roster and seat count', requirements: ['REQ-00' + (i + 1)], invariants: ['Capacity stays nonnegative'] }));
		const all = [1, 2, 3, 4, 5, 6];
		d.tasks = outcomes.map((title, i) => ({ title, role: i === 5 ? 'tester' : 'developer', doneWhen: 'The recorded roster matches responses',
			requirements: i === 5 ? all : [i + 1], needs: i === 5 ? [2, 3, 4, 5] : i ? [1] : [],
			preconditions: ['Course fixture loaded'], writeScope: ['src/enrollment/', 'tests/roster.ts'], invariants: ['No student is admitted twice'],
			deliverables: ['Synchronized regression test', 'Roster comparison'], checks: i === 5 ? d.verification.map(c => c.id) : [d.verification[i].id] }));
		const { members } = prepareTeam(proposeTeam(d), { roles, models: [], context: '', gitRoot: false });
		const agents = members.map(m => ({ ...m, folder: 'file:///shop' }));
		const plan = approvedPlan(d, accept(d), roles, emptyPlan, d.tasks.map(t => t.role));
		checkBriefs(d.goal, plan, agents, 1);
		const task = plan.tasks[5];
		const brief = briefOf(d.goal, { ...agents[1].work, objective: objective(task), doneWhen: criteria(plan, task) });
		assert.ok(brief.includes('SPEC-001 v1 V-006') && brief.includes('src/enrollment/'));
		assert.ok(brief.length < LONGEST_BRIEF / 2, String(brief.length));
		const verification: IVerificationAttempt[] = Array.from({ length: 49 }, (_, i) => ({
			id: generateUuid(), at: i + 1, verifier: 'You', confirmedBy: 'You', links: task.links!, failureStage: 'implementation',
			checks: task.checks!.map(check => ({ check, status: 'fail', summary: 'attempt-' + i + ' ' + 'x'.repeat(975) }))
		}));
		const repair = { ...task, verification };
		const next = { ...plan, tasks: [...plan.tasks.slice(0, 5), repair] };
		checkPlan(next);
		checkBriefs(d.goal, next, agents, 1);
		const retry = briefOf(d.goal, { ...agents[1].work, objective: objective(repair), doneWhen: criteria(next, repair) });
		assert.ok(retry.includes('attempt-48') && !retry.includes('attempt-47') && retry.length < 7000, String(retry.length));
	});

	test('append preserves prior verification and allocates distinct task and spec IDs', () => {
		const d = make();
		const a = approvedPlan(d, accept(d), roles, emptyPlan, owners);
		const base = { ...a, next: 9, tasks: a.tasks.map(t => ({ ...t, done: true, evidence: 'Race result observed' })) };
		const b = approvedPlan(d, accept(d), roles, base, owners);
		assert.strictEqual(b.tasks[1], base.tasks[1]);
		assert.deepStrictEqual(b.tasks[3].needs, [9]);
		assert.strictEqual(linked(b, b.tasks[3])[0].key, 'SPEC-002 v1 REQ-001');
		assert.strictEqual(b.next, 11);
		const state = { connected: true, agents: owners.map(name => ({ name, state: 'idle', project: '/', host: 'codex' })), requests: [] };
		assert.strictEqual(situation(b, b.tasks[2], state, undefined).status, 'Ready');
		assert.strictEqual(situation(b, b.tasks[3], state, undefined).status, 'Waiting');
	});
});
