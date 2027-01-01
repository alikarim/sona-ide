/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import * as sinon from 'sinon';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { joinPath } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { IElasticMessageService, IEmRequest, IEmState } from '../../../../../platform/elasticMessage/common/elasticMessage.js';
import { IProviderWarning } from '../../../../../platform/elasticMessage/common/telemetry.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { AgentGoals, briefOf } from '../../browser/agentGoals.js';
import { IAgentSessions, IAgentWork, ISessionRecord } from '../../browser/agentSessions.js';
import { defaults, IProjectState, Observation } from '../../browser/projectState.js';
import { IHealthHistory, Reason } from '../../browser/healthHistory.js';
import { IntervalTimer } from '../../../../../base/common/async.js';
import { SessionFileProvider } from './sessionFileProvider.js';

suite('Agent goals', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let clock: sinon.SinonFakeTimers;
	setup(() => clock = sinon.useFakeTimers());
	teardown(() => clock.restore());

	const home = URI.file('/s/aaaa');
	const work: IAgentWork = { role: 'Tests', objective: 'Cover the parser', doneWhen: 'npm test passes', remind: true };

	function session(...names: string[]) {
		const files = store.add(new FileService(new NullLogService()));
		store.add(files.registerProvider(Schemas.file, store.add(new SessionFileProvider())));
		let record: ISessionRecord = { folders: [], used: 0, running: [], removed: [], agents: names.map(name => ({ name, host: 'claude', tasksFrom: [], folder: '' })) };
		const sessions = new class extends mock<IAgentSessions>() {
			override readonly onDidChange = Event.None;
			override readonly onDidChangePlan = Event.None;
			override readonly home = home;
			override get record() { return record; }
			override async publishReminder(agent: string, work: IAgentWork, current: () => boolean, publish: () => Promise<void>) {
				if (!current()) { return false; }
				await publish();
				await this.setWork(agent, { ...work, reminded: true });
				return true;
			}
			override async setGoal(goal: string) { record = { ...record, goal }; }
			override async setWork(agent: string, work: IAgentWork, goal = record.goal) { record = { ...record, goal, agents: record.agents.map(known => known.name === agent ? { ...known, work } : known) }; }
		};
		const changed = store.add(new Emitter<void>());
		let state: IEmState = { connected: true, agents: [], requests: [] };
		const warnings = new Map<string, IProviderWarning>();
		const terminals = new Map<string, { inputAt: number }>();
		let visibility: Observation = 'clear';
		const history: Reason[] = [];
		const project = new class extends mock<IProjectState>() {
			override readonly onDidChange = changed.event;
			override readonly settings = defaults;
			override get snapshot() {
				return { warnings, terminals, session: 'aaaa', at: Date.now(), sampledAt: Date.now(), state, commands: new Map(), observations: new Map(state.agents.map(a => [a.name, visibility])) };
			}
		};
		store.add(new IntervalTimer()).cancelAndSet(() => changed.fire(), 5000);
		const events = new class extends mock<IHealthHistory>() {
			override record(_agent: string, reason: Reason) { history.push(reason); }
		};
		const goals = store.add(new AgentGoals(sessions, project, events, files, new NullLogService(), new (mock<IElasticMessageService>())(), new (mock<IDialogService>())(), new (mock<IWorkspaceTrustManagementService>())()));
		const is = (states: Record<string, string>, requests: Partial<IEmRequest>[] = []) => {
			state = { connected: true, agents: Object.entries(states).map(([name, state]) => ({ name, state, host: 'claude', project: '/' })), requests: requests as IEmRequest[] };
			changed.fire();
		};
		const read = async (name: string) => await files.exists(joinPath(home, 'briefs', name)) ? (await files.readFile(joinPath(home, 'briefs', name))).value.toString() : undefined;
		return { goals, is, read, files, history, warnings, terminals, observe: (value: Observation) => { visibility = value; changed.fire(); } };
	}

	test('tells an agent its own part, from the top down', () => {
		const brief = briefOf('Ship 2.0', work);
		assert.ok(brief.indexOf('Ship 2.0') < brief.indexOf('Tests') && brief.indexOf('Tests') < brief.indexOf('Cover the parser') && brief.indexOf('Cover the parser') < brief.indexOf('npm test passes'), brief);
		assert.deepStrictEqual([briefOf('', undefined), briefOf('', { ...work, role: '', objective: '' })], ['', '']);
		const reached = briefOf('Ship 2.0', { ...work, reached: true });
		assert.ok(reached.includes('Ship 2.0') && !reached.includes('Cover the parser'), reached);
	});

	test('tells what the role says, right after its name', () => {
		assert.ok(briefOf('', { ...work, instructions: '- Fix nothing.' }).startsWith('Your role: Tests\n- Fix nothing.\nYour objective now: Cover the parser\n'));
		assert.strictEqual(briefOf('', { ...work, role: '', objective: '', instructions: '- Fix nothing.' }), '', 'no role, no instructions');
	});

	test('another role does not open an objective again that was reached', async () => {
		const { goals } = session('a');
		await goals.set('a', '', work);
		await goals.setReached('a', true);
		await goals.set('a', '', { ...work, role: 'Reviewer', instructions: '- Fix nothing.' });
		assert.strictEqual(goals.workOf('a')!.reached, true);
	});

	test('a new goal of the session reaches all its agents, a new objective only one', async () => {
		const { goals, read } = session('a', 'b');
		await goals.set('a', 'Ship 2.0', work);
		assert.ok((await read('a'))!.includes('Cover the parser') && (await read('b'))!.includes('Ship 2.0') && !(await read('b'))!.includes('Cover the parser'));
		await goals.set('b', 'Ship 2.1', { ...work, objective: 'Write the notes' });
		assert.ok((await read('a'))!.includes('Ship 2.1') && !(await read('a'))!.includes('notes'));
	});

	test('repeating a goal-changing assignment refreshes peers without withdrawing their feedback', async () => {
		const { goals, read, files } = session('a', 'b');
		await goals.set('b', 'Old', work);
		const peer = joinPath(home, 'briefs', 'b');
		await files.del(peer);
		await files.createFolder(peer);
		await assert.rejects(goals.set('a', 'New', work));
		await files.del(peer);
		await goals.remind('b', 'Keep this');
		await goals.set('a', 'New', work);
		assert.ok((await read('b'))?.includes('New'));
		assert.strictEqual(await read('b.now'), 'Keep this');
		await clock.tickAsync(11_000);
	});

	test('a gap in observations does not count as time spent idle', async () => {
		const { goals, is, history } = session('a');
		await goals.set('a', '', work);
		is({ a: 'working' });
		is({ a: 'idle' });
		await clock.tickAsync(60000);
		clock.setSystemTime(900000);
		is({ a: 'idle' });
		await clock.tickAsync(45000);
		assert.ok(!goals.hasStopped('a'));
		assert.ok(!history.includes('queued'));
	});

	test('recent terminal interaction restarts the idle window', async () => {
		const { goals, is, terminals } = session('a');
		await goals.set('a', '', work);
		is({ a: 'working' });
		is({ a: 'idle' });
		await clock.tickAsync(80000);
		terminals.set('a', { inputAt: Date.now() });
		await clock.tickAsync(80000);
		assert.ok(!goals.hasStopped('a'));
		await clock.tickAsync(10000);
		assert.ok(goals.hasStopped('a'));
		await clock.tickAsync(11000);
	});

	test('closed Monitor, long commands and missing process evidence do not trigger a reminder', async () => {
		const { goals, is, observe, history } = session('a');
		await goals.set('a', '', work);
		is({ a: 'working' });
		observe('executing');
		is({ a: 'idle' });
		for (const status of ['executing', 'long-running', 'unknown', 'unsupported'] as const) {
			observe(status);
			await clock.tickAsync(120000);
			assert.strictEqual(goals.hasStopped('a'), false);
			assert.ok(!goals.workOf('a')!.reminded);
		}
		observe('clear');
		await clock.tickAsync(89_000);
		assert.ok(!goals.hasStopped('a'));
		await clock.tickAsync(2000);
		assert.ok(goals.hasStopped('a'));
		assert.strictEqual(history.filter(event => event === 'queued').length, 1);
		is({ a: 'working' });
		assert.strictEqual(history.at(-1), 'working');
		await clock.tickAsync(11000);
	});

	test('provider warnings pause reminders through expiry and recovery starts a fresh idle interval', async () => {
		const { goals, is, warnings, history } = session('a');
		await goals.set('a', '', work);
		is({ a: 'working' });
		for (const status of ['rate_limited', 'auth_required', 'access_denied'] as const) {
			warnings.set('a', { status, observedAt: Date.now(), resetsAt: Date.now() + 5000, confidence: 'reported', source: 'otlp' });
			is({ a: 'idle' });
			await clock.tickAsync(120000);
			assert.ok(!goals.hasStopped('a') && !history.includes('queued'));
		}
		warnings.clear();
		is({ a: 'idle' });
		await clock.tickAsync(89000);
		assert.ok(!goals.hasStopped('a'));
		await clock.tickAsync(2000);
		assert.ok(goals.hasStopped('a') && history.includes('queued'));
		await clock.tickAsync(11000);
	});

	test('reminds once, and only an agent that worked and rests without a reason', async () => {
		const { goals, is, read, files } = session('a');
		await goals.set('a', '', work);
		const rests = async () => { await clock.tickAsync(95_000); return [goals.hasStopped('a'), !!await read('a.now') || !!goals.workOf('a')!.reminded]; };
		is({ a: 'idle' });
		assert.deepStrictEqual(await rests(), [true, false], 'it has not begun: shown, not woken');
		is({ a: 'working' });
		assert.deepStrictEqual(await rests(), [false, false]);
		is({ a: 'blocked' });
		assert.deepStrictEqual(await rests(), [false, false], 'the person has stopped it, or is asked');
		is({ a: 'idle' }, [{ from: 'a', to: 'b' }]);
		assert.deepStrictEqual(await rests(), [false, false], 'it waits for an answer');
		is({ a: 'idle' }, [{ from: 'b', to: 'a' }]);
		assert.deepStrictEqual(await rests(), [false, false], 'the engine reminds it of what it owes');
		is({ a: 'idle' });
		await clock.tickAsync(80_000);
		assert.strictEqual(goals.hasStopped('a'), false, 'counted from when nothing explained it any more');
		assert.deepStrictEqual(await rests(), [true, true]);
		await files.del(joinPath(home, 'briefs', 'a.now')).catch(() => undefined); // the engine has given it
		is({ a: 'working' });
		is({ a: 'idle' });
		await clock.tickAsync(95_000);
		assert.deepStrictEqual([goals.hasStopped('a'), await read('a.now')], [true, undefined], 'not a second time');
		await goals.set('a', '', { ...work, objective: 'Something else' });
		assert.strictEqual(goals.workOf('a')!.reminded, false);
	});

	test('says nothing if the person did not ask for reminders or the objective is reached', async () => {
		const { goals, is, read } = session('a', 'b');
		await goals.set('a', '', { ...work, remind: false });
		await goals.set('b', '', work);
		await goals.setReached('b', true);
		is({ a: 'working', b: 'working' });
		is({ a: 'idle', b: 'idle' });
		await clock.tickAsync(200_000);
		assert.deepStrictEqual([goals.hasStopped('a'), goals.hasStopped('b'), await read('a.now'), await read('b.now')], [true, false, undefined, undefined]);
	});

	test('a refused reminder can be delivered after another idle interval', async () => {
		const { goals, is, read, files } = session('a');
		await goals.set('a', '', work);
		is({ a: 'working' });
		is({ a: 'idle' });
		const blocked = sinon.stub(files, 'writeFile').rejects(new Error('refused'));
		await clock.tickAsync(91_000);
		blocked.restore();
		assert.strictEqual(blocked.callCount, 1);
		assert.ok(!goals.workOf('a')!.reminded);
		await clock.tickAsync(90_000);
		assert.ok(await read('a.now'));
		assert.ok(goals.workOf('a')!.reminded);
		await clock.tickAsync(11_000);
	});

	test('editing a role preserves the work and idle time of the same objective', async () => {
		const { goals, is, read } = session('a');
		await goals.set('a', '', work);
		is({ a: 'working' });
		is({ a: 'idle' });
		await clock.tickAsync(60_000);
		await goals.set('a', '', { ...work, role: 'Reviewer' });
		await clock.tickAsync(31_000);
		assert.ok(await read('a.now'));
		await clock.tickAsync(10_000);
	});

	test('completion withdraws even a reminder still being written', async () => {
		const { goals, read } = session('a');
		await goals.set('a', '', work);
		const pending = goals.remind('a');
		await goals.setReached('a', true);
		assert.strictEqual(await read('a.now'), undefined);
		await clock.tickAsync(11_000);
		await pending;
	});

	test('replacing an objective withdraws its reminder and its timeout spares the next one', async () => {
		const { goals, read } = session('a');
		await goals.set('a', '', work);
		const first = goals.remind('a');
		await clock.tickAsync(5000);
		assert.ok(await read('a.now'));
		await goals.set('a', '', { ...work, objective: 'Write docs' });
		assert.strictEqual(await read('a.now'), undefined);
		const second = goals.remind('a');
		await clock.tickAsync(6000);
		await first;
		assert.ok(await read('a.now'));
		await clock.tickAsync(5000);
		await second;
		assert.strictEqual(await read('a.now'), undefined);
	});

	test('completion still updates the brief when the engine has already taken the reminder', async () => {
		const { goals, read, files } = session('a');
		await goals.set('a', '', work);
		const pending = goals.remind('a');
		await clock.tickAsync(1000);
		await files.del(joinPath(home, 'briefs', 'a.now'));
		await goals.setReached('a', true);
		assert.ok((await read('a'))?.includes('Wait for the next one.'));
		await goals.remind('a');
		assert.strictEqual(await read('a.now'), undefined);
		await clock.tickAsync(10_000);
		await pending;
	});

	test('takes a reminder back that nobody took', async () => {
		const { goals, read } = session('a');
		await goals.set('a', '', work);
		const reminded = goals.remind('a');
		await clock.tickAsync(5000);
		assert.ok(await read('a.now'));
		await clock.tickAsync(6000);
		await reminded;
		assert.strictEqual(await read('a.now'), undefined);
	});
});
