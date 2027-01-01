/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as sinon from 'sinon';
import { Emitter } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IElasticMessageService } from '../../../../../platform/elasticMessage/common/elasticMessage.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { testWorkspace, Workspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { IWorkspacesService } from '../../../../../platform/workspaces/common/workspaces.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { ILifecycleService, StartupKind, WillShutdownEvent } from '../../../../services/lifecycle/common/lifecycle.js';
import { TestContextService } from '../../../../test/common/workbenchTestServices.js';
import { consensus } from '../../browser/reviews.js';
import { approveDraft, markdown } from '../../browser/specs.js';
import { emptyPlan, criteria, matchesTask, sprintTasks, checkPlan, IPlan, IPlanTask, layers, objective, situation, validPlan } from '../../browser/plan.js';
import { AgentSessions, IKnownAgent, isRecord, refuseLinks, writeSessionFile } from '../../browser/agentSessions.js';
import { prepareTeam, starterTeams } from '../../browser/teams.js';
import { STANDARD_ROLES } from '../../browser/agentRoles.js';
import { SessionFileProvider } from './sessionFileProvider.js';

suite('Agent sessions', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const shop = URI.file('/work/shop');
	const agent = (name: string): IKnownAgent => ({ name, host: 'claude', tasksFrom: [], folder: shop.toString() });

	function computer() {
		const files = store.add(new FileService(new NullLogService()));
		store.add(files.registerProvider(Schemas.file, store.add(new SessionFileProvider())));
		const opened: URI[] = [];
		const open: string[] = [];
		const service = new class extends mock<IElasticMessageService>() {
			override async getHome() { return '/home/.sona/sessions'; }
			override async getOpen() { return open; }
		};
		const window = async (workspace: Workspace, { reloaded = false, storage = store.add(new InMemoryStorageService()) } = {}) => {
			const shutdown = store.add(new Emitter<WillShutdownEvent>());
			const lifecycle = new class extends mock<ILifecycleService>() {
				override readonly onWillShutdown = shutdown.event;
				override readonly startupKind = reloaded ? StartupKind.ReloadedWindow : StartupKind.NewWindow;
			};
			const host = new class extends mock<IHostService>() {
				override async openWindow(what: unknown) { opened.push((what as { workspaceUri: URI }[])[0].workspaceUri); }
			};
			const recent = new class extends mock<IWorkspacesService>() { override async removeRecentlyOpened() { } };
			const trust = new class extends mock<IWorkspaceTrustManagementService>() { override async setUrisTrust() { } override isWorkspaceTrusted() { return true; } };
			const sessions = store.add(new AgentSessions(service, files, storage, new TestContextService(workspace), lifecycle, host, recent, trust, new NullLogService()));
			await sessions.ready;
			const close = async () => {
				const joined: Promise<void>[] = [];
				shutdown.fire({ join: (promise: Promise<void>) => joined.push(promise) } as unknown as WillShutdownEvent);
				await Promise.all(joined);
				sessions.noteRunning([]); // the agents end with the window
			};
			return { sessions, storage, close };
		};
		return { files, window, opened, open };
	}

	test('goal-only sessions can form a team once, without replacing other plans or a changed goal', async () => {
		const { window } = computer();
		const { sessions, close } = await window(testWorkspace(shop));
		await sessions.savePlan(emptyPlan, emptyPlan);
		await sessions.setGoal('Build the parser');
		const template = starterTeams()[2];
		const { members, plan } = prepareTeam(template, { roles: STANDARD_ROLES, models: [], context: '', gitRoot: false });
		const agents = members.map(a => ({ ...a, folder: shop.toString() }));
		const snapshot = { template, started: Date.now(), head: '', branch: '', pending: agents.map(a => a.name), prepared: [] };
		const install = (goal?: string) => sessions.installTeam(snapshot, agents, plan, () => true, goal);
		await assert.rejects(install());
		await assert.rejects(install('Something new'));
		await install('Build the parser');
		assert.strictEqual(sessions.record?.goal, 'Build the parser');
		assert.strictEqual(sessions.record?.plan, plan);
		await assert.rejects(install('Build the parser'));
		await close();
	});

	test('goal and plan adoption checks the base and session inside the write queue', async () => {
		const { window } = computer();
		const { sessions, close } = await window(testWorkspace(shop));
		const adoption = (current: boolean) => sessions.savePlan(plan, emptyPlan, () => current, 'One goal');
		await assert.rejects(adoption(false));
		assert.strictEqual(sessions.record?.goal, undefined);
		await Promise.all([adoption(true), assert.rejects(adoption(true))]);
		assert.strictEqual(sessions.record?.goal, 'One goal');
		await assert.rejects(sessions.savePlan(emptyPlan, plan, () => true, 'Another goal'));
		assert.strictEqual(sessions.record?.plan, plan);
		await close();
	});

	test('only one launch can claim a member and individual setup cannot take a pending worktree', async () => {
		const { window } = computer();
		const { sessions, close } = await window(testWorkspace(shop));
		const template = starterTeams()[0];
		const { members, plan } = prepareTeam(template, { roles: STANDARD_ROLES, models: [], context: '', gitRoot: true });
		const agents = members.map(a => ({ ...a, folder: shop.toString() }));
		const snapshot = { template, started: Date.now(), head: 'a'.repeat(40), branch: 'main', pending: agents.map(a => a.name), prepared: [] };
		const install = () => sessions.installTeam(snapshot, agents, plan, () => true);
		await Promise.all([install(), assert.rejects(install())]);
		let prepared = false;
		await assert.rejects(sessions.remember(agents[0], async () => { prepared = true; }), /pending/);
		assert.strictEqual(prepared, false);
		await assert.rejects(sessions.advanceTeam(snapshot, 'builder', 'launch', () => true));
		await sessions.advanceTeam(snapshot, 'builder', 'prepared', () => true);
		const base = sessions.record!.team!;
		const claim = () => sessions.advanceTeam(base, 'builder', 'launch', () => true);
		await Promise.all([claim(), assert.rejects(claim())]);
		assert.deepStrictEqual(sessions.record!.team!.pending, ['reviewer']);
		await close();
	});

	const step = (id: number, needs: number[] = []): IPlanTask => ({ id, title: 'Step ' + id, owner: 'a', doneWhen: 'Tests pass', done: false, needs });
	const plan: IPlan = { next: 5, tasks: [step(1), step(2, [1]), step(3, [1]), step(4, [2, 3])] };

	const round = { id: '12345678-1234-1234-1234-123456789012', candidate: 'a'.repeat(40), goal: '' };
	const mr = { source: 'topic/a', target: 'main', reviewers: ['b', 'c'], round };
	const task = { ...step(1), mr };

	const requirement = { rule: 'When submitted, the system shall check the input.', given: 'a form', when: 'submitted', then: 'check input', test: 'form.test' };
	const document = { title: 'Form: "test"', objective: 'Prevent errors', requirements: [requirement] };
	const linkedTask = { ...task, links: ['SPEC-001 v1 REQ-001'] };
	const specified = { next: 3, specs: [{ history: [document] }], tasks: [linkedTask, { ...step(2), mr }] };

	test('only approved, distinct requirement references can be saved', () => {
		checkPlan(specified);
		assert.throws(() => checkPlan({ ...specified, specs: [{ history: [], draft: document }] }));
		assert.throws(() => checkPlan({ ...specified, tasks: [{ ...task, links: ['SPEC-001 v1 REQ-009'] }] }));
		assert.throws(() => checkPlan({ ...specified, tasks: [{ ...task, links: [...linkedTask.links, ...linkedTask.links] }] }));
		assert.throws(() => checkPlan({ ...specified, specs: [{ history: [{ ...document, requirements: [{ ...requirement, then: '' }] }] }] }));
		assert.ok(markdown(document, 0, 1, false).includes('title: ' + JSON.stringify(document.title)));
	});

	test('moving and retiring requirements keeps old links and rejects reused IDs', () => {
		const second = { ...requirement, number: 1, rule: 'Second' };
		const first = { ...requirement, number: 0 };
		const reordered = { ...document, requirements: [second, first] };
		const removed = { ...document, requirements: [second] };
		const history = [document, reordered, removed];
		checkPlan({ ...specified, specs: [{ history }] });
		assert.throws(() => checkPlan({ ...specified, specs: [{ history, draft: reordered }] }), /retired/);
		assert.throws(() => checkPlan({ ...specified, specs: [{ history, draft: { ...document, requirements: [second, second] } }] }), /duplicated/);
		checkPlan({ ...specified, specs: [{ history, draft: { ...document, requirements: [second, { ...first, number: 2 }] } }] });
	});

	test('a draft preserves votes and adopting it invalidates linked work only', async () => {
		const { window } = computer();
		const { sessions, close } = await window(testWorkspace(shop));
		await sessions.savePlan(specified, sessions.record?.plan ?? emptyPlan);
		const drafted = { ...specified, specs: [{ history: [document], draft: { ...document, title: 'Revised' } }] };
		await sessions.savePlan(drafted, sessions.record?.plan ?? emptyPlan);
		assert.deepStrictEqual(sessions.record?.plan?.tasks[0].mr?.round, round);
		const work = { role: '', objective: objective(task), doneWhen: criteria(specified, linkedTask), planTask: 1, remind: false };
		assert.ok(matchesTask(linkedTask, work, drafted));
		const revised = approveDraft(drafted, 0);
		await sessions.savePlan(revised, sessions.record?.plan ?? emptyPlan);
		assert.strictEqual(sessions.record?.plan?.tasks[0].mr?.round, undefined);
		assert.deepStrictEqual(sessions.record?.plan?.tasks[1].mr?.round, round);
		assert.ok(!matchesTask(linkedTask, work, revised));
		const state = { connected: true, agents: [{ name: 'a', state: 'idle', project: '/', host: 'codex' }], requests: [] };
		assert.strictEqual(situation(revised, linkedTask, state, undefined).status, 'Waiting');
		assert.strictEqual(situation(revised, { ...linkedTask, links: ['SPEC-001 v2 REQ-001'] }, state, undefined).status, 'Ready');
		await close();
	});

	test('a sprint includes indirect prerequisites without unrelated backlog', () => {
		assert.deepStrictEqual([...sprintTasks({ ...plan, tasks: [...plan.tasks.slice(0, 3), { ...step(4, [2]), sprint: true }] })].sort(), [1, 2, 4]);
	});

	test('review requires distinct non-author agents and different branches', () => {
		for (const reviewers of [[], ['a'], ['b', 'b'], ['user']]) {
			assert.throws(() => checkPlan({ next: 2, tasks: [{ ...task, mr: { ...mr, reviewers } }] }));
		}
		assert.throws(() => checkPlan({ next: 2, tasks: [{ ...task, mr: { ...mr, source: mr.target } }] }));
	});

	test('only the latest direct vote per reviewer on the exact round and commit counts', () => {
		const vote = (from: string, seq: number, verdict = 'APPROVE', sha = round.candidate, id = round.id) => ({
			from, seq, kind: 'inform', to: ['a'], id: String(seq), thread: 't', created_at: '',
			parts: [{ type: 'text', text: `SONA-MR ${id} ${sha} ${verdict} checked` }]
		});
		const b = vote('b', 1);
		const c = vote('c', 2);
		for (const ending of ['\n', '\r\n', '\nextra', '\n\n']) {
			const message = { ...c, parts: [{ type: 'text', text: c.parts[0].text + ending }] };
			assert.strictEqual(consensus(task, [b, message]).approved, ending === '\n' || ending === '\r\n');
		}
		for (const bad of [vote('b', 2), vote('a', 2), vote('d', 2), vote('c', 2, 'APPROVE', 'old'), vote('c', 2, 'APPROVE', round.candidate, 'old'),
			{ ...vote('c', 2), to: ['a', 'd'] }, { ...vote('c', 2), kind: 'ask' }]) {
			assert.strictEqual(consensus(task, [b, bad]).approved, false);
		}
		const dissent = vote('c', 3, 'CHANGES');
		assert.strictEqual(consensus(task, [dissent, b, vote('c', 2)]).approved, false);
		assert.strictEqual(consensus(task, [dissent, b, vote('c', 4)]).approved, true);
	});

	test('scope and goal changes invalidate open reviews', async () => {
		const { window } = computer();
		const { sessions, close } = await window(testWorkspace(shop));
		const original = { next: 2, tasks: [task] };
		await sessions.savePlan(original, sessions.record?.plan ?? emptyPlan);
		await sessions.savePlan({ ...original, definition: 'New requirements' }, sessions.record?.plan ?? emptyPlan);
		assert.strictEqual(sessions.record?.plan?.tasks[0].mr?.round, undefined);
		await sessions.savePlan({ ...original, definition: 'New requirements' }, sessions.record?.plan ?? emptyPlan);
		assert.deepStrictEqual(sessions.record?.plan?.tasks[0].mr?.round, round);
		const changed = sinon.spy();
		store.add(sessions.onDidChangePlan(changed));
		await sessions.setGoal('Changed');
		await sessions.setGoal('Changed');
		assert.strictEqual(changed.callCount, 1);
		await sessions.remember(agent('a'));
		await sessions.setWork('a', { role: 'QA', objective: 'Read', doneWhen: 'Reviewed', remind: false }, 'Changed again');
		assert.strictEqual(changed.callCount, 2);
		assert.strictEqual(sessions.record?.plan?.tasks[0].mr?.round, undefined);
		await close();
	});

	test('a queued or stale spec draft cannot undo a completion or restore a retired round', async () => {
		const { window } = computer();
		const { sessions, close } = await window(testWorkspace(shop));
		await sessions.savePlan(specified, emptyPlan);
		const draft = { ...specified, specs: [{ history: [document], draft: document }] };
		const complete = sessions.savePlan({ ...specified, tasks: [{ ...linkedTask, done: true }, specified.tasks[1]] }, specified);
		const stale = sessions.savePlan(draft, specified);
		await complete;
		await assert.rejects(stale, /Plan changed/);
		const completed = sessions.record!.plan!;
		await sessions.setGoal('Changed');
		await assert.rejects(sessions.savePlan({ ...completed, specs: draft.specs }, completed), /Plan changed/);
		const latest = sessions.record!.plan!;
		await sessions.savePlan({ ...latest, specs: draft.specs }, latest);
		assert.ok(sessions.record!.plan!.tasks[0].done);
		assert.strictEqual(sessions.record!.plan!.tasks[1].mr!.round, undefined);
		await close();
	});

	test('a refused receipt prevents pickup, failed publication restores the marker and obsolete work cannot send', async () => {
		const { files, window } = computer();
		const { sessions, close } = await window(testWorkspace(shop));
		const work = { role: 'QA', objective: 'Read', doneWhen: 'Reviewed', remind: true };
		await sessions.remember({ ...agent('a'), work });
		const publish = sinon.stub().resolves();
		const blocked = sinon.stub(files, 'writeFile').rejects(new Error('blocked'));
		await assert.rejects(sessions.publishReminder('a', work, () => true, publish), /blocked/);
		blocked.restore();
		assert.strictEqual(publish.callCount, 0);
		await assert.rejects(sessions.publishReminder('a', work, () => true, async () => { throw new Error('move failed'); }), /move failed/);
		assert.strictEqual(sessions.record!.agents[0].work, work);
		await sessions.setWork('a', { ...work, reached: true });
		assert.strictEqual(await sessions.publishReminder('a', work, () => true, publish), false);
		assert.strictEqual(publish.callCount, 0);
		await close();
	});

	test('completion survives a concurrent reminder and a stale receipt cannot reopen work', async () => {
		const { window } = computer();
		const { sessions, close } = await window(testWorkspace(shop));
		const work = { role: 'Reviewer', objective: 'Read', doneWhen: 'Read', remind: true };
		await sessions.remember({ ...agent('a'), work });
		const receipt = sessions.setWork('a', { ...work, reminded: true }, undefined, work);
		const completed = sessions.setWork('a', { ...work, reached: true, reminded: false }, undefined, work);
		await Promise.all([receipt, completed]);
		await assert.rejects(sessions.setWork('a', { ...work, reminded: true }, undefined, work));
		assert.strictEqual(sessions.record?.agents[0].work?.reached, true);
		await close();
	});

	test('an unrelated queued update cannot save a rejected plan or hide a failed goal', async () => {
		const { files, window } = computer();
		const { sessions, close } = await window(testWorkspace(shop));
		await sessions.savePlan(plan, sessions.record?.plan ?? emptyPlan);
		const blocked = sinon.stub(files, 'writeFile').callThrough();
		blocked.onFirstCall().rejects(new Error('blocked'));
		const proposal = sessions.savePlan({ ...plan, tasks: [step(1)] }, sessions.record?.plan ?? emptyPlan);
		const queued = sessions.remember(agent('a'));
		await assert.rejects(proposal, /blocked/);
		await queued;
		assert.deepStrictEqual(sessions.record?.plan, plan);
		blocked.onCall(2).rejects(new Error('blocked'));
		await assert.rejects(sessions.setGoal('retry'), /blocked/);
		assert.strictEqual(sessions.record?.goal, undefined);
		blocked.restore();
		await sessions.setGoal('retry');
		await close();
		const next = await window(testWorkspace(shop));
		await next.sessions.continue((await next.sessions.earlier())[0]);
		assert.deepStrictEqual(next.sessions.record?.plan, plan);
		assert.strictEqual(next.sessions.record?.goal, 'retry');
		await next.close();
	});

	test('a plan can precede agents and survives continuing a project', async () => {
		const { window } = computer();
		const first = await window(testWorkspace(shop));
		await first.sessions.savePlan(plan, first.sessions.record?.plan ?? emptyPlan);
		await first.sessions.remember(agent('a'));
		await first.close();
		const next = await window(testWorkspace(shop));
		const [earlier] = await next.sessions.earlier();
		await next.sessions.continue(earlier);
		assert.deepStrictEqual(next.sessions.record?.plan, plan);
		await assert.rejects(next.sessions.savePlan({ ...plan, tasks: [step(1, [2]), step(2, [1])] }, next.sessions.record?.plan ?? emptyPlan));
		assert.deepStrictEqual(next.sessions.record?.plan, plan);
		await next.close();
	});

	test('the plan rejects missing dependencies, duplicate IDs, cycles and invalid completion', () => {
		checkPlan(plan);
		assert.deepStrictEqual(layers(plan).map(layer => layer.map(t => t.id)), [[1], [2, 3], [4]]);
		for (const tasks of [[step(1, [2])], [step(1), step(1)], [step(1, [1])], [step(1, [2]), step(2, [1])],
			[step(1), { ...step(2, [1]), done: true }], [{ ...step(1), doneWhen: ' ' }], [{ ...step(1), owner: 'not allowed' }]]) {
			assert.strictEqual(validPlan({ ...plan, tasks }), false);
		}
	});

	test('only idle owners with no other commitment are ready and text alone does not assign a task', () => {
		const first = plan.tasks[0];
		const state = { connected: true, agents: [{ ...agent('a'), state: 'idle', project: '/work/shop' }], requests: [] };
		const work = { role: '', objective: objective(first), doneWhen: first.doneWhen, remind: false };
		const status = (s: string) => situation(plan, first, { ...state, agents: [{ ...state.agents[0], state: s }] }, undefined).status;
		assert.deepStrictEqual(['idle', 'working', 'blocked', 'gone'].map(status), ['Ready', 'Waiting', 'Waiting', 'Waiting']);
		assert.strictEqual(situation(plan, first, { ...state, connected: false }, undefined).status, 'Waiting');
		assert.strictEqual(situation(plan, first, state, work).status, 'Waiting');
		assert.strictEqual(situation(plan, first, state, { ...work, planTask: 1 }).status, 'Assigned');
		assert.strictEqual(situation(plan, plan.tasks[3], state, undefined).status, 'Waiting');
	});

	test('shutdown waits for checkout preparation and persists the original session', async () => {
		const { window } = computer();
		const first = await window(testWorkspace(shop));
		let finish!: () => void;
		const checkout = new Promise<void>(resolve => finish = resolve);
		const save = first.sessions.remember({ ...agent('a'), host: 'codex', isolated: true }, () => checkout);
		let ended = false;
		const closing = first.close().then(() => ended = true);
		await Promise.resolve();
		assert.strictEqual(ended, false);
		finish();
		await Promise.all([save, closing]);
		const restored = await window(testWorkspace(shop), { reloaded: true, storage: first.storage });
		assert.strictEqual(restored.sessions.record?.agents[0]?.isolated, true);
	});

	test('a project that is opened begins anew, a reload does not, and an earlier session continues with what ran', async () => {
		const { window } = computer();
		const first = await window(testWorkspace(shop));
		assert.deepStrictEqual([first.sessions.record, await first.sessions.earlier()], [undefined, []]);
		await first.sessions.remember(agent('a'));
		await first.sessions.remember(agent('b'));
		first.sessions.noteRunning(['a', 'b']);
		first.sessions.noteRunning(['a', 'by-hand']); // b has ended
		await first.close();

		const reloaded = await window(testWorkspace(shop), { reloaded: true, storage: first.storage });
		assert.deepStrictEqual([reloaded.sessions.id, reloaded.sessions.takeInterrupted()], [first.sessions.id, []]);

		const second = await window(testWorkspace(shop), { storage: first.storage });
		const [earlier] = await second.sessions.earlier();
		assert.deepStrictEqual([second.sessions.id === first.sessions.id, second.sessions.takeInterrupted(), earlier.id], [false, [], first.sessions.id]);
		let changed = 0;
		store.add(second.sessions.onDidChange(() => changed++));
		await second.sessions.continue(earlier);
		assert.deepStrictEqual([second.sessions.id, changed, second.sessions.takeInterrupted().map(({ name }) => name), second.sessions.takeInterrupted()], [first.sessions.id, 1, ['a'], []]);
	});

	test('uses only a record as Sona writes it, because names become files and arguments', () => {
		const record = { folders: [shop.toString()], used: 1, agents: [agent('a')], running: ['a'], removed: [] };
		for (const host of ['claude', 'codex', 'agy', 'pi', 'model', 'server', 'unknown']) {
			assert.strictEqual(isRecord({ ...record, agents: [{ ...agent('a'), host, isolated: true }] }), ['claude', 'codex', 'agy', 'pi'].includes(host));
		}
		const work = { role: '', objective: 'x', doneWhen: '', remind: false };
		assert.deepStrictEqual([record, { ...record, goal: 'g', agents: [{ ...agent('a'), tasksFrom: ['b'], work }] }].map(isRecord), [true, true]);
		assert.deepStrictEqual([
			null, [], { ...record, folders: [] }, { ...record, agents: undefined }, { ...record, agents: [agent('a'), agent('a')] }, { ...record, folders: ['https://example.com/x'] }, { ...record, running: ['../../a'] }, { ...record, goal: {} },
			...[{ name: '../../../.zshrc' }, { name: 'a/b' }, { name: '--home' }, { name: 'user' }, { host: 'sh' }, { tasksFrom: ['a,b'] }, { folder: 'x' }, { folder: 'file:///work/other' }, { work: { ...work, reached: 'no' } }, { work: { ...work, objective: 1 } }, { work: null }]
				.map(change => ({ ...record, agents: [{ ...agent('a'), ...change }] })),
		].filter(isRecord), []);
	});

	test('a folder that the project got later belongs to the session, and links lead nowhere', async () => {
		const { window, files } = computer();
		const { sessions, close } = await window(testWorkspace(shop));
		await sessions.remember(agent('a'));
		await sessions.remember({ ...agent('b'), folder: 'file:///work/farm' });
		await close();
		assert.deepStrictEqual([isRecord(sessions.record), sessions.record?.folders], [true, [shop.toString(), 'file:///work/farm']]);
		const linked = (link: string) => new class extends mock<IFileService>() {
			override async stat(at: URI) { return { ...await files.stat(sessions.home), isSymbolicLink: at.path.endsWith(link) }; }
		};
		await refuseLinks(linked('nothing'), sessions.home, 'briefs', 'a');
		for (const link of [sessions.id, 'briefs', '/a']) {
			await assert.rejects(refuseLinks(linked(link), sessions.home, 'briefs', 'a'));
		}
	});

	test('briefs, wake messages and the session record publish complete replacements', async () => {
		const { files } = computer();
		const suffixes = new Set<string>();
		const observed = new class extends mock<IFileService>() {
			override stat = files.stat.bind(files);
			override writeFile: IFileService['writeFile'] = (uri, data, options) => {
				assert.ok(options?.atomic);
				suffixes.add(options.atomic.postfix);
				return files.writeFile(uri, data, options);
			};
		};
		for (const path of [['briefs', 'alice'], ['briefs', 'alice.now'], ['sona.json']]) {
			for (const text of ['Initial', 'Revised']) {
				await writeSessionFile(observed, shop, path, text);
				assert.strictEqual((await files.readFile(URI.joinPath(shop, ...path))).value.toString(), text);
			}
		}
		assert.strictEqual(suffixes.size, 6);
	});

	test('no agent works in a folder that a terminal would take for another', () => {
		const folder = URI.file('/work/${env:NOTHING}shop').toString();
		const record = (folder: string) => ({ folders: [folder], used: 1, agents: [{ ...agent('a'), folder }], running: ['a'], removed: [] });
		assert.deepStrictEqual([record(folder), record(shop.toString())].map(isRecord), [false, true]);
	});

	test('an agent that is still being started counts as running', async () => {
		const { window } = computer();
		const first = await window(testWorkspace(shop));
		await first.sessions.remember(agent('a'));
		first.sessions.noteRunning([]);
		await first.close();
		for (let i = 0; i < 2; i++) {
			const { sessions, close } = await window(testWorkspace(shop));
			await sessions.continue((await sessions.earlier())[0]);
			assert.deepStrictEqual(sessions.takeInterrupted().map(({ name }) => name), ['a']);
			sessions.noteRunning([]); // the engine has not seen it yet
			await close();
		}
	});

	test('a new session requires a folder and refuses linked workspace storage', async () => {
		const { files, window, opened } = computer();
		const empty = await window(testWorkspace());
		await assert.rejects(empty.sessions.openNew(), /project folder/);
		const project = await window(testWorkspace(shop));
		await project.sessions.remember(agent('a'));
		const linked = { ...await files.stat(project.sessions.home), isSymbolicLink: true };
		const stat = sinon.stub(files, 'stat').resolves(linked);
		try {
			await assert.rejects(project.sessions.openNew(), /link to another place/);
			assert.strictEqual(opened.length, 0);
		} finally {
			stat.restore();
		}
		await project.close();
		await empty.close();
	});

	test('a second window on the same project has its own session, also when it is opened again', async () => {
		const { window, opened, files } = computer();
		const first = await window(testWorkspace(shop));
		await first.sessions.remember(agent('a'));
		await first.sessions.openNew();
		assert.deepStrictEqual(JSON.parse((await files.readFile(opened[0])).value.toString()), { folders: [{ path: shop.fsPath }] });
		const workspace = testWorkspace(shop);
		workspace.configuration = opened[0];
		const second = await window(workspace);
		assert.deepStrictEqual([second.sessions.id === first.sessions.id, second.sessions.home.path, second.sessions.record], [false, opened[0].path.replace('/windows/', '/sessions/').replace('/shop.code-workspace', ''), undefined]);
		await second.sessions.remember(agent('z'));
		second.sessions.noteRunning(['z']);
		await second.close();
		assert.deepStrictEqual((await window(workspace)).sessions.takeInterrupted().map(({ name }) => name), ['z']);
		// A window with agents keeps them: the other session gets a window.
		await first.sessions.continue((await first.sessions.earlier())[0]);
		assert.deepStrictEqual([opened.length, opened[1].path, first.sessions.record?.agents.length], [2, opened[0].path, 1]);
	});

	test('lists the sessions of the open project only, all without one, and deletes none that is open', async () => {
		const { window, open, files } = computer();
		for (const folder of [shop, URI.file('/work/farm')]) {
			const { sessions, close } = await window(testWorkspace(folder));
			await sessions.remember({ ...agent('a'), folder: folder.toString() });
			await close();
		}
		const { sessions } = await window(testWorkspace(shop));
		const [mine] = await sessions.earlier();
		const none = new Workspace('empty', []);
		assert.deepStrictEqual([(await sessions.earlier()).length, (await (await window(none)).sessions.earlier()).length], [1, 2]);
		open.push(mine.id);
		await assert.rejects(sessions.delete(mine.id));
		await assert.rejects(sessions.delete('../windows'));
		open.pop();
		await sessions.delete(mine.id);
		assert.deepStrictEqual([await sessions.earlier(), await files.exists(URI.file(`/home/.sona/sessions/${mine.id}`)), await files.exists(shop)], [[], false, false]);
	});
});
