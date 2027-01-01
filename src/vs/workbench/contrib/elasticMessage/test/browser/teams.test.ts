// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { HOSTS, supportsWorktree } from '../../browser/agentNames.js';
import { STANDARD_ROLES } from '../../browser/agentRoles.js';
import { isRecord } from '../../browser/agentSessions.js';
import { captureTeam, initialAutomation, pendingMembers } from '../../browser/teamSession.js';
import { roleUpdate } from '../../browser/goalFields.js';
import { unavailable } from '../../browser/eventRules.js';
import { IProjectSnapshot, observed } from '../../browser/projectState.js';
import { Library, parseLibrary, revisedLibrary } from '../../browser/teamLibrary.js';
import { prepareTeam, renameBinding, starterTeams, Team, TeamEnvironment, validateTemplate } from '../../browser/teams.js';

suite('Teams', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const env: TeamEnvironment = { roles: STANDARD_ROLES, models: [], context: '', gitRoot: true };
	const empty: Library = { version: 1, teams: [], components: [] };

	test('resolves the whole team without activating a session, rule, or review', () => {
		const [, team] = starterTeams();
		team.orchestration.meetings[0].when = 'interval';
		const original = structuredClone(team);
		const preview = prepareTeam(team, env);
		assert.deepStrictEqual(preview.waves.map(wave => wave.map(t => t.owner)), [['lead'], ['builder']]);
		assert.deepStrictEqual(preview.members.map(m => m.tasksFrom), [[], ['lead'], []]);
		assert.deepStrictEqual(preview.plan.tasks[1].mr?.reviewers, ['reviewer']);
		assert.ok(preview.members.every(m => m.work.instructions?.includes('narrow layouts')));
		assert.strictEqual(preview.review.enabled, false);
		assert.ok(preview.rules.every(r => !r.enabled && r.logOnly && r.next === undefined));
		assert.strictEqual(preview.rules[0].meeting?.sender, 'lead');
		assert.strictEqual(preview.rules[1].task, 2);
		preview.members[1].tasksFrom.push('another');
		assert.deepStrictEqual(team, original);
	});

	test('checking or refreshing a role keeps the Team context that was approved for the session', () => {
		const [, team] = starterTeams();
		const work = prepareTeam(team, env).members[0].work;
		assert.strictEqual(roleUpdate(work, env.roles, env.context, team.context), undefined);
		const roles = env.roles.map(r => ({ ...r, instructions: 'New role instructions' }));
		const update = roleUpdate(work, roles, env.context, team.context);
		assert.ok(update?.instructions?.includes('New role instructions'));
		assert.ok(update?.instructions?.includes('narrow layouts'));
		assert.throws(() => roleUpdate(work, roles, '## interface\nConflict', team.context), /Both contexts/);
	});

	test('a planning team works without Git or a configured model', () => {
		const planning = starterTeams()[2];
		const preview = prepareTeam(planning, { ...env, gitRoot: false });
		assert.ok(preview.members.every(m => !m.isolated && m.tasksFrom.length === 0));
		assert.deepStrictEqual(preview.rules[0].meeting?.attendees, ['tester']);
		assert.strictEqual(preview.plan.tasks[0].mr, undefined);
	});

	test('validates slot references, ownership, stage order, schedules and budgets as one unit', () => {
		const changes: ((team: Team) => void)[] = [
			t => t.members[2].role = 'architect', t => t.members[0].slot = 'builder', t => t.members[0].slot = 'sona', t => t.members[0].role = 'missing',
			t => t.members[0].tasksFrom.push('@lead'), t => t.members[1].tasksFrom.push('@lead'), t => t.members[1].tasksFrom.push('@unknown'),
			t => t.strategy.stages[0].owner = 'lead', t => t.strategy.stages[1].reviewers = ['@builder'],
			t => t.strategy.stages[0].needs = ['build'], t => t.strategy.stages[1].needs = ['bad'],
			t => t.orchestration.meetings[0].attendees.push('@lead'), t => t.orchestration.alerts[0].target = 'missing',
			t => t.orchestration.tokens = 2, t => t.orchestration.dollars = 0,
			t => { Object.assign(t.orchestration.meetings[0], { minutes: -5, when: 'once' }); },
			t => t.strategy.stages[0].doneWhen = 'a'.repeat(12000)
		];
		for (const change of changes) {
			const [, team] = starterTeams();
			change(team);
			const before = structuredClone(team);
			assert.throws(() => prepareTeam(team, env), String(change));
			assert.deepStrictEqual(team, before);
		}
	});

	test('distinguishes missing roles, project conflicts, checkout capability and unavailable models', () => {
		const [pair, feature] = starterTeams();
		assert.throws(() => prepareTeam(pair, { ...env, roles: [] }), /role/);
		assert.throws(() => prepareTeam(feature, { ...env, context: '## interface\nAlready defined.' }), /Both contexts/);
		assert.throws(() => prepareTeam(pair, { ...env, gitRoot: false }), /Git root/);
		pair.members[1].host = 'server';
		pair.members[1].model = 'b'.repeat(24);
		assert.throws(() => prepareTeam(pair, env), /model/);
		const remote: TeamEnvironment = { ...env, models: [{ id: pair.members[1].model, name: 'Configured server', runtime: 'API' }] };
		assert.throws(() => prepareTeam(pair, remote), /Git access/);
		pair.strategy.stages[0].reviewers = [];
		assert.strictEqual(prepareTeam(pair, remote).members[1].inference, pair.members[1].model);
		pair.members[1].host = 'model';
		assert.throws(() => prepareTeam(pair, remote), /model/);
	});

	test('fresh empty scans across all 36 host pairs separate broker meetings, Git review and reminder eligibility', () => {
		let messaging = 0, review = 0, reminder = 0, reminderReview = 0;
		for (const builder of HOSTS) {
			for (const reviewer of HOSTS) {
				const agents = [builder.id, reviewer.id].map((host, i) => ({ host, name: i ? 'reviewer' : 'builder', pid: i + 12, state: 'idle', project: '/' }));
				const snapshot: IProjectSnapshot = {
					at: 100000, session: 's', commands: new Map(), state: { connected: true, agents, requests: [] },
					observations: new Map(agents.map(a => [a.name, observed(a, { pid: a.pid, commands: [] }, 90)]))
				};
				const git = supportsWorktree(reviewer.id);
				if (!supportsWorktree(builder.id)) { continue; }
				if (agents.every(a => !unavailable(snapshot, a.name))) { reminder++; if (git) { reminderReview++; } }
				if (agents.every(a => !unavailable(snapshot, a.name, 'message'))) { messaging++; if (git) { review++; } }
			}
		}
		assert.deepStrictEqual({ messaging, review, reminder, reminderReview }, { messaging: 24, review: 16, reminder: 8, reminderReview: 4 });
	});

	test('renaming updates only structured references, including senders, meeting seats and staged notifications', () => {
		const [, team] = starterTeams();
		team.orchestration.alerts.push({ when: 'agent.idle', target: '@lead', text: '@lead has a question' });
		renameBinding(team, 'slot', 'lead', 'designer');
		renameBinding(team, 'slot', 'reviewer', 'qa');
		renameBinding(team, 'stage', 'design', 'interaction');
		renameBinding(team, 'stage', 'build', 'implement');
		assert.throws(() => renameBinding(team, 'slot', 'qa', 'builder'));
		assert.strictEqual(team.strategy.stages[1].needs[0], 'interaction');
		assert.strictEqual(team.orchestration.alerts[0].target, 'implement');
		assert.strictEqual(team.orchestration.alerts[1].target, '@designer');
		assert.strictEqual(team.orchestration.alerts[1].text, '@lead has a question');
		const preview = prepareTeam(team, env);
		assert.strictEqual(preview.rules[0].meeting?.sender, 'designer');
		assert.deepStrictEqual(preview.rules[0].meeting?.attendees, ['builder', 'qa']);
		assert.deepStrictEqual(preview.members[1].tasksFrom, ['designer']);
		assert.strictEqual(preview.plan.tasks[0].owner, 'designer');
		assert.deepStrictEqual(preview.plan.tasks[1].mr?.reviewers, ['qa']);
	});

	test('personal library preserves unrelated edits, rejects concurrent changes and separates named components', () => {
		const [pair, feature] = starterTeams();
		const first = revisedLibrary(empty, pair);
		const second = revisedLibrary(first, feature);
		const changed = structuredClone(pair);
		changed.context = '## tools\nUse the test runner.';
		const latest = revisedLibrary(second, changed, first.teams[0]);
		assert.throws(() => revisedLibrary(latest, pair, first.teams[0]), /changed/);
		assert.throws(() => revisedLibrary(latest, feature), /exists/);
		const item = { kind: 'strategy', name: 'Repair', value: pair.strategy } as const;
		const copy = revisedLibrary(latest, item);
		assert.throws(() => revisedLibrary(copy, item), /taken/);
		pair.strategy.stages.length = 0;
		assert.deepStrictEqual(copy.teams, [changed, feature]);
		assert.deepStrictEqual(copy.components[0].value, changed.strategy);
		assert.deepStrictEqual(parseLibrary(JSON.stringify(copy)), copy);
	});

	test('rejects malformed or unsupported library data, including session-only fields', () => {
		const [pair] = starterTeams();
		for (const data of [{ ...empty, version: 2 }, { ...empty, teams: [pair, pair] }, { ...empty, teams: [{ ...pair, session: 'stale' }] },
			{ ...empty, components: [{ kind: 'members', name: 'Saved', value: [{ ...pair.members[0], pid: 20 }] }] },
			{ ...empty, components: [{ kind: 'context', name: 'x', value: {} }] }]) {
			assert.throws(() => parseLibrary(JSON.stringify(data)));
		}
	});

	test('validates reusable parts independently and resolves bindings at composition', () => {
		const [, team] = starterTeams();
		team.members[0].role = 'custom';
		validateTemplate(team);
		assert.throws(() => prepareTeam(team, env), /role/);
		team.members.length = 0;
		validateTemplate(team, 'strategy');
		validateTemplate(team, 'orchestration');
		assert.throws(() => validateTemplate(team, 'members'), /members/);
		team.strategy.stages.length = 0;
		validateTemplate(team, 'orchestration');
		team.orchestration.meetings[0].attendees = ['bad'];
		assert.throws(() => validateTemplate(team, 'orchestration'), /worker slot/);
	});

	test('legacy optional fields and unbound senders survive save, with an explicit sender required to start', () => {
		const [, team] = starterTeams();
		const m = team.orchestration.meetings[0];
		delete team.members[0].remind;
		delete m.sender;
		validateTemplate(team);
		assert.deepStrictEqual(revisedLibrary(empty, team).teams[0], team);
		assert.throws(() => prepareTeam(team, env), /worker sender/);
		m.sender = '@sona';
		validateTemplate(team);
		assert.strictEqual(prepareTeam(team, env).rules[0].meeting?.sender, '@sona');
		m.sender = '@lead';
		m.when = 'once';
		m.minutes = 0;
		assert.throws(() => validateTemplate(team), /Delay must be/);
		m.when = 'interval';
		assert.throws(() => validateTemplate(team), /Interval must be/);
		m.minutes = 5;
		m.facilitator = 'orchestrator';
		team.members[1].remind = true;
		const result = prepareTeam(team, env, { session: 'abcd1234', branch: 'trunk' });
		assert.strictEqual(result.plan.tasks[1].mr?.target, 'trunk');
		assert.strictEqual(result.plan.tasks[1].mr?.source, 'sona/abcd1234/builder');
		assert.deepStrictEqual(result.members.map(a => a.work.remind), [false, true, false]);
		assert.strictEqual(result.rules[0].meeting?.facilitator, 'orchestrator');
		assert.throws(() => prepareTeam(team, env, { session: 'abcd1234', branch: '' }));
	});

	test('deletion and component replacement require the exact previous value', () => {
		const [team] = starterTeams();
		const a = { kind: 'context', name: 'Standards', value: 'First' } as const;
		const b = { ...a, value: 'Second' };
		const first = revisedLibrary(revisedLibrary(empty, team), a);
		const second = revisedLibrary(first, b, a);
		assert.throws(() => revisedLibrary(second, a, a), /changed/);
		assert.throws(() => revisedLibrary(second, undefined, a), /changed/);
		const remaining = revisedLibrary(second, undefined, b);
		assert.deepStrictEqual(remaining.teams, [team]);
		assert.throws(() => revisedLibrary(remaining, undefined, b), /changed/);
		assert.deepStrictEqual(revisedLibrary(remaining, undefined, team), empty);
	});

	test('session snapshots restore paused configuration and capture strips runtime state', () => {
		const [, template] = starterTeams();
		const meeting = template.orchestration.meetings[0];
		meeting.when = 'once';
		meeting.minutes = 12;
		meeting.facilitator = 'orchestrator';
		template.members[1].remind = true;
		const started = 1700000000000;
		const team = { template, started, branch: 'private-base', head: 'c'.repeat(40), pending: ['builder'], prepared: ['builder'] };
		const { schedules, review } = initialAutomation(team);
		assert.ok(!review.enabled && schedules.every(s => !s.enabled && !s.count));
		assert.strictEqual(schedules[0].next, started + 720000);
		const { members, plan } = prepareTeam(template, env, { session: 'abcd1234', branch: team.branch });
		const folder = 'file:///secret';
		const record = { team, folders: [folder], used: started, agents: members.map(a => ({ ...a, folder })), running: ['lead'], removed: [], plan };
		assert.ok(isRecord(JSON.parse(JSON.stringify(record))));
		assert.deepStrictEqual(pendingMembers(record, team), [record.agents[1]]);
		assert.throws(() => pendingMembers({ ...record, agents: record.agents.map(a => ({ ...a, tasksFrom: [] })) }, team), /changed/);
		assert.throws(() => pendingMembers({ ...record, removed: ['builder'] }, team), /changed/);
		assert.ok(!isRecord({ ...record, team: { ...team, pending: ['unknown'] } }));
		assert.ok(!isRecord({ ...record, team: { ...team, head: '../fake' } }));
		const extra = { ...schedules[1], action: 'instruct_agent' as const, name: 'Private', text: 'private instructions' };
		const { team: copy, skipped } = captureTeam(record, [...schedules, extra], review, started + 60001);
		assert.deepStrictEqual(skipped, ['Private']);
		assert.strictEqual(copy.orchestration.meetings[0].minutes, 11);
		assert.strictEqual(copy.orchestration.meetings[0].facilitator, 'orchestrator');
		assert.strictEqual(copy.orchestration.alerts[0].target, 'stage-2');
		assert.strictEqual(copy.members[1].remind, true);
		assert.deepStrictEqual(copy.strategy.stages[1].needs, ['stage-1']);
		assert.ok(![team.head, team.branch, folder, 'abcd1234', 'private instructions', 'next', String(started)].some(t => JSON.stringify(copy).includes(t)));
		validateTemplate(copy);
		assert.strictEqual(captureTeam(record, schedules, review, started + 720000).team.orchestration.meetings[0].when, 'manual');
	});
});
