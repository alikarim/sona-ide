// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { STANDARD_ROLES } from '../../browser/agentRoles.js';
import { approvedPlan, blankDraft, checkBriefs, checkDraft, GoalDraft, proposalPrompt, proposeTeam, readProposal, readReview, removeItem } from '../../browser/goalPlanning.js';
import { checkPlan, criteria, emptyPlan, layers, situation } from '../../browser/plan.js';
import { linked } from '../../browser/specs.js';
import { prepareTeam } from '../../browser/teams.js';

suite('Goal planning', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const roles = STANDARD_ROLES;
	const make = (): GoalDraft => ({
		goal: 'Enroll safely', title: 'Last seat', questions: [],
		requirements: [{ rule: 'Keep capacity', given: 'One seat', when: 'Two applications', then: 'One admission', test: 'race' }],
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
		removeItem(d, 'requirements', 1);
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
		assert.throws(() => checkDraft(d, roles), /verify R1/);
		d.requirements[0].test = 'Compare stored count after synchronized requests';
		d.requirements[0].design = 'Reserve inside the transaction to avoid a lost update';
		const a = approvedPlan(d, accept(d), roles, emptyPlan, owners);
		assert.ok(criteria(a, a.tasks[0]).includes('lost update'));
		const completed = { ...a.tasks[0], done: true };
		for (const evidence of [undefined, '', ' ', 'x'.repeat(2001)]) {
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
