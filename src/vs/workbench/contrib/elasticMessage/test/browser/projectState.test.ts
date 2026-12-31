// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { URI } from '../../../../../base/common/uri.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { IAgentGoals } from '../../browser/agentGoals.js';
import type { Orchestrator } from '../../browser/orchestrator.js';
import { ProjectEvents } from '../../browser/projectEvents.js';
import { Rule } from '../../browser/eventRules.js';
import * as assert from 'assert';
import * as sinon from 'sinon';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IElasticMessageService, IEmAgent, IProcessRow, IProcessSample } from '../../../../../platform/elasticMessage/common/elasticMessage.js';
import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { eventStorageKey, IAgentSessions } from '../../browser/agentSessions.js';
import { IElasticMessageModel } from '../../browser/elasticMessageModel.js';
import { readChanges } from '../../browser/healthHistory.js';
import { defaults, observed, ProjectState, validSettings } from '../../browser/projectState.js';

suite('Project monitoring', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let clock: sinon.SinonFakeTimers;
	setup(() => clock = sinon.useFakeTimers());
	teardown(() => clock.restore());

	const agent = { name: 'dev', state: 'working', pid: 34, project: '/', host: 'claude' };
	const command = { pid: 42, program: 'cargo', cpu: 0, memory: 20, seconds: 35 };
	const sample = { pid: agent.pid, commands: [command] };
	const results = { dev: sample };
	function setupProject(scan: (session: string) => Promise<Record<string, IProcessSample>>, live: IEmAgent[] = [agent], rows: IProcessRow[] = []) {
		let id = 'aaaa';
		const change = store.add(new Emitter<void>());
		const switchSession = store.add(new Emitter<void>());
		const sessions = new class extends mock<IAgentSessions>() {
			override get id() { return id; }
			override readonly ready = Promise.resolve();
			override readonly home = URI.file('/session');
			override readonly onDidChangePlan = Event.None;
			override readonly onDidChange = switchSession.event;
			override readonly record = { folders: [], used: 0, running: [], removed: [], agents: [{ name: 'dev', host: 'claude', folder: '/', tasksFrom: [], work: { objective: 'Build', role: '', doneWhen: '', remind: true } }] };
		};
		const model = new class extends mock<IElasticMessageModel>() {
			override readonly onDidChange = change.event;
			override readonly threads = [];
			override get state() { return { connected: true, agents: live, requests: [] }; }
		};
		const telemetry = sinon.stub().resolves({ rows: [], listening: false });
		const stop = sinon.stub().resolves();
		const service = new class extends mock<IElasticMessageService>() {
			override readonly getCommands = async (session: string) => ({ samples: await scan(session), rows: [...rows] });
			override readonly getTelemetry = telemetry;
			override readonly stopTelemetry = stop;
		};
		const project = store.add(new ProjectState(model, sessions, service, store.add(new InMemoryStorageService())));
		return { project, sessions, telemetry, stop, update: (agents: IEmAgent[]) => { live = agents; change.fire(); }, switchTo: (next: string) => { id = next; switchSession.fire(); } };
	}

	const rule: Rule = { id: '1', name: 'Check', when: 'interval', next: 1250, minutes: 1, enabled: true, action: 'notify', text: '{{event}}', logOnly: false, cooldown: 1, max: 2 };
	async function eventFixture(live: IEmAgent[] = [], stored?: Rule) {
		const { project, sessions, switchTo, update } = setupProject(async () => ({}), live);
		const changed = store.add(new Emitter<void>());
		const stopped = sinon.stub().returns(false);
		const remind = sinon.stub().resolves();
		const goals = new class extends mock<IAgentGoals>() {
			override readonly onDidChange = changed.event;
			override workOf() { return { objective: 'Build', role: '', doneWhen: '', remind: false }; }
			override hasStopped() { return stopped(); }
			override readonly remind = remind;
		};
		const info = sinon.spy();
		const sendDraft = sinon.stub().resolves('msg_1');
		const storage = store.add(new InMemoryStorageService());
		if (stored) {
			storage.store(eventStorageKey(sessions.id), JSON.stringify({ rules: [{ ...stored, count: 0 }], log: [] }), StorageScope.PROFILE, StorageTarget.MACHINE);
		}
		const events = store.add(new ProjectEvents(project, sessions, goals, storage,
			{ info, warn: sinon.spy() } as unknown as INotificationService,
			{ stat: sinon.stub().resolves({}), writeFile: sinon.stub().resolves() } as unknown as IFileService,
			{ isWorkspaceTrusted: () => true } as IWorkspaceTrustManagementService, { check: () => Infinity } as unknown as Orchestrator, { sendDraft } as unknown as IElasticMessageService));
		await clock.tickAsync(0);
		return { project, events, update, switchTo, changed, stopped, remind, info, sendDraft };
	}

	const meeting: Rule = { ...rule, action: 'start_meeting', text: 'Dependencies',
		meeting: { sender: 'lead', attendees: ['dev', 'offline', 'blocked', 'limited'], rounds: 1, facilitator: 'human' } };
	const idle = { ...agent, state: 'idle', host: 'model' };
	const team = [idle, { ...idle, name: 'lead', pid: 45 }, { ...idle, name: 'blocked', pid: 46, state: 'blocked' }, { ...idle, name: 'limited', pid: 47 }];

	const checkIn: Rule = { ...meeting, when: 'manual', meeting: { ...meeting.meeting!, attendees: ['dev', 'limited'], rounds: 2 } };

	test('a missed first-round reply does not delay a targeted follow-up', async () => {
		const { project, events, sendDraft, info } = await eventFixture(team);
		sendDraft.onSecondCall().resolves('msg_2');
		sendDraft.onThirdCall().resolves('msg_3');
		const reply = (id: string) => ({ from: 'dev', kind: 'reply', reply_to: id, parts: [{ type: 'text', text: 'Ready' }] });
		const messages = [reply('msg_1')];
		await events.save(checkIn);
		events.run(events.rules[0]);
		await clock.tickAsync(0);
		const m = events.meetings.active!;
		Object.assign(project.model, { threads: [{ messages }] });
		project.refresh();
		assert.strictEqual(m.stage, 'Waiting');
		await clock.tickAsync(120000);
		assert.strictEqual(m.seats[1].received, 0);
		assert.strictEqual(events.meetings.followUp(m, 'dev', 'Which dependency?'), undefined);
		await clock.tickAsync(0);
		assert.strictEqual(m.stage, 'Waiting');
		messages.push(reply('msg_3'));
		project.refresh();
		assert.strictEqual(m.stage, 'Review');
		assert.strictEqual(info.callCount, 2);
	});

	test('ending the second check-in early keeps unsent edits from round one', async () => {
		const { project, events, sendDraft } = await eventFixture(team);
		sendDraft.onSecondCall().resolves('msg_2');
		await events.save({ ...checkIn, meeting: { ...checkIn.meeting!, attendees: ['dev'] } });
		events.run(events.rules[0]);
		await clock.tickAsync(0);
		const m = events.meetings.active!;
		Object.assign(project.model, { threads: [{ messages: [{ from: 'dev', kind: 'reply', reply_to: 'msg_1', parts: [] }] }] });
		project.refresh();
		events.meetings.edit(m, 'actions', 'Confirm with reviewer');
		assert.strictEqual(events.meetings.followUp(m, 'dev', 'Which dependency?'), undefined);
		await clock.tickAsync(0);
		assert.strictEqual(m.stage, 'Waiting');
		await events.meetings.end(m, { decisions: '', blockers: '', actions: '' }, new Map());
		assert.strictEqual(m.unsaved?.actions, 'Confirm with reviewer');
		assert.strictEqual(m.actions, '');
	});

	test('an unconfirmed follow-up retains the first check-in without another completion notice', async () => {
		const { project, events, sendDraft, info } = await eventFixture(team);
		await events.save({ ...checkIn, meeting: { ...checkIn.meeting!, attendees: ['dev'] } });
		events.run(events.rules[0]);
		await clock.tickAsync(0);
		const m = events.meetings.active!;
		Object.assign(project.model, { threads: [{ messages: [{ from: 'dev', kind: 'reply', reply_to: 'msg_1', parts: [] }] }] });
		project.refresh();
		sendDraft.rejects(new Error('Disconnected'));
		events.meetings.followUp(m, 'dev', 'Which dependency?');
		await clock.tickAsync(0);
		assert.strictEqual(m.round, 2);
		assert.strictEqual(m.stage, 'Review');
		assert.strictEqual(m.seats[0].received, 1);
		assert.strictEqual(info.callCount, 1);
	});

	test('a round with no confirmed invitations releases meeting holds without a check-in or retries', async () => {
		const { project, events, sendDraft, info } = await eventFixture(team);
		sendDraft.rejects(new Error('Disconnected'));
		await events.save(checkIn);
		events.run(events.rules[0]);
		await clock.tickAsync(0);
		assert.strictEqual(events.meetings.history[0].stage, 'Ended');
		assert.strictEqual(events.meetings.active, undefined);
		assert.strictEqual(project.meeting, undefined);
		await clock.tickAsync(300000);
		assert.strictEqual(info.callCount, 0);
		assert.strictEqual(sendDraft.callCount, 2);
	});

	test('meetings respect absence, overlap, round limits, deadline and scoped closing', async () => {
		const { project, events, sendDraft } = await eventFixture(team);
		await events.save({ ...meeting, when: 'manual' });
		(project.snapshot.warnings as Map<string, unknown>).set('limited', {});
		events.run(events.rules[0]);
		await clock.tickAsync(0);
		const m = events.meetings.active!;
		assert.deepStrictEqual(m.seats.map(s => s.absent), [undefined, 'Offline or changed', 'blocked', 'Provider warning']);
		assert.strictEqual(sendDraft.callCount, 1);
		assert.strictEqual(sendDraft.firstCall.args[3].kind, 'ask');
		assert.ok(project.meeting?.has('dev'));
		await clock.tickAsync(120000);
		assert.strictEqual(m.stage, 'Review');
		events.run(events.rules[0]);
		assert.ok(events.log[0].result.includes('pending'));
		events.meetings.followUp(m, 'dev', 'Dependency?');
		assert.strictEqual(sendDraft.callCount, 1);
		await clock.tickAsync(180000);
		assert.strictEqual(sendDraft.callCount, 2);
		assert.strictEqual(sendDraft.lastCall.args[3].kind, 'tell');
		assert.strictEqual(sendDraft.lastCall.args[3].to, 'dev');
		assert.strictEqual(project.meeting, undefined);
		assert.strictEqual(events.meetings.active, undefined);
	});

	test('auto-adjourn releases holds but keeps local edits out of decisions and closing messages', async () => {
		const { project, events, sendDraft, switchTo } = await eventFixture(team);
		await events.save({ ...meeting, when: 'manual', meeting: { ...meeting.meeting!, attendees: ['dev'] } });
		events.run(events.rules[0]);
		await clock.tickAsync(120000);
		const m = events.meetings.active!;
		events.meetings.edit(m, 'decisions', 'Private edits');
		events.meetings.edit(m, 'scoped', 'Do not send', 'dev');
		await clock.tickAsync(180000);
		assert.strictEqual(project.meeting, undefined);
		assert.strictEqual(m.stage, 'Ended');
		assert.strictEqual(m.decisions, '');
		assert.strictEqual(sendDraft.lastCall.args[3].text, 'Meeting ended — return to your assigned objective.');
		switchTo('other');
		assert.strictEqual(events.meetings.history.length, 0);
		switchTo('aaaa');
		const row = events.meetings.history[0];
		assert.deepStrictEqual(row.unsaved, { decisions: 'Private edits', scoped: { dev: 'Do not send' } });
		events.meetings.discard(row);
		assert.strictEqual(row.unsaved, undefined);
	});

	test('meeting clock keeps legacy drafts inactive, disables one-shots and stops at session switch', async () => {
		const { events, sendDraft, switchTo } = await eventFixture(team, { ...meeting, next: 1250, logOnly: true });
		await clock.tickAsync(1250);
		assert.strictEqual(sendDraft.callCount, 0);
		assert.strictEqual(events.rules[0].enabled, false);
		events.run(events.rules[0]);
		assert.strictEqual(sendDraft.callCount, 0);
		await events.save({ ...meeting, when: 'once', next: 3000, meeting: { ...meeting.meeting!, attendees: ['dev'] } });
		await clock.tickAsync(1750);
		assert.strictEqual(sendDraft.callCount, 1);
		assert.strictEqual(events.rules[0].enabled, false);
		switchTo('other');
		await clock.tickAsync(360000);
		assert.strictEqual(sendDraft.callCount, 1);
		assert.strictEqual(events.meetings.active, undefined);
	});

	test('missed recurring meetings do not replay and a replacement PID receives no closing message', async () => {
		const { events, sendDraft, switchTo, update } = await eventFixture(team);
		await events.save({ ...meeting, meeting: { ...meeting.meeting!, attendees: ['dev'] } });
		switchTo('elsewhere');
		await clock.tickAsync(180500);
		switchTo('aaaa');
		assert.strictEqual(events.log[0].result, 'Missed while inactive');
		assert.strictEqual(sendDraft.callCount, 0);
		await clock.tickAsync(750);
		assert.strictEqual(sendDraft.callCount, 1);
		const m = events.meetings.active!;
		update([{ ...idle, pid: 99 }, team[1]]);
		await events.meetings.end(m, { decisions: 'Private', blockers: '', actions: '' }, new Map([['dev', 'Review']]));
		assert.strictEqual(sendDraft.callCount, 1);
		assert.match(m.seats[0].notice!, /skipped/);
		assert.strictEqual(m.stage, 'Ended');
	});

	test('rearming a spent one-shot grants a new run, ordinary edits preserve the count', async () => {
		const { events, info } = await eventFixture();
		const once: Rule = { ...rule, when: 'once', max: 1 };
		await events.save(once);
		await clock.tickAsync(1250);
		assert.strictEqual(info.callCount, 1);
		assert.strictEqual(events.rules[0].enabled, false);
		await events.save({ ...once, next: 61250 });
		assert.strictEqual(events.rules[0].count, 0);
		await clock.tickAsync(60000);
		assert.strictEqual(info.callCount, 2);
		await events.save({ ...rule, name: 'Edited', next: 121250 });
		assert.strictEqual(events.rules[0].count, 1);
		await events.save({ ...rule, next: 121250 }, true);
		assert.strictEqual(events.rules[0].count, 0);
		events.run(events.rules[0]);
		assert.strictEqual(events.log[0].result, 'Skipped · Cooldown');
	});

	test('failed and pending publications preserve the run budget and respect cooldown', async () => {
		const { events, remind } = await eventFixture([{ ...agent, host: 'model', state: 'idle' }]);
		await events.save({ ...rule, when: 'agent.idle', agent: 'dev', max: 1, action: 'instruct_agent' });
		const r = events.rules[0];
		remind.onFirstCall().rejects(new Error('replaced'));
		events.run(r);
		await clock.tickAsync(1);
		assert.ok(events.log[0].result.startsWith('Not sent'));
		assert.strictEqual(r.count, 0);
		events.run(r);
		assert.strictEqual(events.log[0].result, 'Skipped · Cooldown');
		await clock.tickAsync(60000);
		events.run(r);
		assert.strictEqual(r.count, 0);
		await clock.tickAsync(1);
		assert.strictEqual(r.count, 1);
		events.run(r);
		assert.strictEqual(events.log[0].result, 'Skipped · Run limit reached');
		assert.strictEqual(remind.callCount, 2);
	});

	test('goal changes between samples trigger one idle event at the current time', async () => {
		const { events, info, stopped, changed, project } = await eventFixture([{ ...agent, host: 'model', state: 'idle' }]);
		await events.save({ ...rule, when: 'agent.idle', agent: 'dev' });
		await clock.tickAsync(723);
		stopped.returns(true);
		changed.fire();
		assert.strictEqual(info.callCount, 1);
		assert.strictEqual(events.log[0].at, 723);
		changed.fire();
		project.refresh();
		assert.strictEqual(events.log.length, 2);
	});

	test('rules run on the shared clock with no agents or page, persist across switching and skip missed slots', async () => {
		const { events, project, update, switchTo, info } = await eventFixture();
		const r = rule;
		await events.save(r);
		await clock.tickAsync(1249);
		assert.strictEqual(info.callCount, 0);
		await clock.tickAsync(1);
		assert.strictEqual(info.callCount, 1);
		switchTo('bbbb');
		assert.strictEqual(events.rules.length, 0);
		await clock.tickAsync(180500);
		switchTo('aaaa');
		assert.strictEqual(events.log[0].result, 'Missed while inactive');
		assert.strictEqual(info.callCount, 1);
		await clock.tickAsync(59500);
		assert.strictEqual(info.callCount, 2);
		await clock.tickAsync(60000);
		assert.strictEqual(events.log[0].result, 'Skipped · Run limit reached');
		await events.save({ ...r, id: '2', when: 'agent.exited', agent: 'dev', text: '{{agent}}' });
		update([agent]);
		update([{ ...agent, state: 'gone' }]);
		project.refresh();
		assert.strictEqual(info.callCount, 3);
		assert.ok(info.lastCall.args[0].includes('dev'));
	});

	test('telemetry shares the existing scheduler, coalesces bursts and stops when disabled', async () => {
		const { project, telemetry, stop } = setupProject(sinon.stub().resolves(results));
		await clock.tickAsync(10);
		assert.strictEqual(telemetry.callCount, 0);
		project.configure({ ...defaults, telemetry: true });
		await clock.tickAsync(10);
		for (let i = 0; i < 100; i++) { project.refresh(); }
		assert.strictEqual(telemetry.callCount, 1);
		const prior = project.snapshot.telemetry;
		telemetry.resolves({ rows: [], listening: false });
		await clock.tickAsync(15000);
		assert.strictEqual(telemetry.callCount, 2);
		assert.strictEqual(project.snapshot.telemetry, prior);
		project.configure(defaults);
		assert.ok(stop.calledOnceWithExactly('aaaa'));
		await clock.tickAsync(30000);
		assert.strictEqual(telemetry.callCount, 2);
		assert.strictEqual(project.snapshot.telemetry, undefined);
	});

	test('samples across monitor visibility, speeds up for idle objectives and stops when dormant', async () => {
		const scan = sinon.stub().resolves(results);
		const { project, update } = setupProject(scan);
		await clock.tickAsync(14999);
		assert.strictEqual(scan.callCount, 1);
		assert.strictEqual(project.snapshot.observations.get('dev'), 'executing');
		await clock.tickAsync(1);
		const viewer = project.watchMonitor();
		await clock.tickAsync(5000);
		assert.strictEqual(scan.callCount, 3);
		viewer.dispose();
		update([{ ...agent, state: 'idle' }]);
		await clock.tickAsync(5000);
		assert.strictEqual(scan.callCount, 4);
		update([{ ...agent, state: 'gone' }]);
		await clock.tickAsync(60000);
		assert.strictEqual(scan.callCount, 4);
		assert.strictEqual(project.snapshot.commands.size, 0);
	});
	test('follows known survivors after the last agent exits and stops when gone', async () => {
		const rows: IProcessRow[] = [{ ...command, parent: 34, observedAt: 0, confidence: 'confirmed', source: 'tree', leftover: false }];
		const scan = sinon.stub().resolves(results);
		const { project, update } = setupProject(scan, [agent], rows);
		await clock.tickAsync(1);
		rows[0] = { ...rows[0], parent: 1, confidence: 'previously observed', source: 'history', leftover: true };
		update([]);
		await clock.tickAsync(1);
		assert.ok(project.snapshot.inventory?.rows[0].leftover);
		rows.length = 0;
		await clock.tickAsync(60000);
		assert.equal(scan.callCount, 3);
		assert.equal(project.snapshot.inventory?.rows.length, 0);
	});

	test('a failed scan or a different PID cannot be treated as a clear process list', async () => {
		const scan = sinon.stub().resolves(results);
		const { project, update } = setupProject(scan);
		await clock.tickAsync(1);
		scan.rejects(new Error('ps failed'));
		await clock.tickAsync(15000);
		assert.strictEqual(project.snapshot.sampledAt, undefined);
		assert.strictEqual(project.snapshot.observations.get('dev'), 'unknown');
		scan.resolves(results);
		update([{ ...agent, pid: 35 }]);
		await clock.tickAsync(1);
		assert.strictEqual(project.snapshot.commands.size, 0);
		assert.strictEqual(project.snapshot.observations.get('dev'), 'unknown');
	});
	test('does not overlap slow reads or apply results to a new session', async () => {
		let release!: (v: typeof results) => void;
		const scan = sinon.stub().returns(new Promise<typeof results>(resolve => release = resolve));
		const { project, switchTo } = setupProject(scan);
		switchTo('bbbb');
		await clock.tickAsync(30000);
		assert.strictEqual(scan.callCount, 1);
		scan.resolves({});
		release(results);
		await clock.tickAsync(1);
		assert.strictEqual(scan.callCount, 2);
		assert.strictEqual(project.snapshot.session, 'bbbb');
		assert.strictEqual(project.snapshot.observations.get('dev'), 'unknown');
		assert.strictEqual(project.snapshot.commands.size, 0);
	});
	test('model-only sessions never request an OS scan', async () => {
		const scan = sinon.stub().resolves(results);
		const { project } = setupProject(scan, [{ ...agent, host: 'model' }, { ...agent, name: 'remote', host: 'server' }]);
		await clock.tickAsync(90000);
		assert.strictEqual(scan.callCount, 0);
		assert.deepStrictEqual([...project.snapshot.observations.values()], ['no-shell', 'no-shell']);
	});
	test('long commands, unsupported terminal heuristics and missing launchers are distinct', () => {
		assert.strictEqual(observed(agent, sample, 30), 'long-running');
		assert.strictEqual(observed(agent, { pid: 34, commands: [] }, 30), 'clear');
		for (const host of ['pi', 'agy']) { assert.strictEqual(observed({ ...agent, host }, { pid: 34, commands: [] }, 30), 'unsupported'); }
		assert.strictEqual(observed(agent, undefined, 30), 'unknown');
	});
	test('rejects unbounded intervals and applies changed settings without reopening the session', async () => {
		const scan = sinon.stub().resolves(results);
		const { project } = setupProject(scan);
		assert.throws(() => project.configure({ ...defaults, active: 0 }));
		assert.ok(!validSettings({ ...defaults, idle: NaN }));
		assert.ok(!validSettings({ ...defaults, background: 4 }));
		project.configure({ ...defaults, background: 6 });
		await clock.tickAsync(6000);
		assert.strictEqual(scan.callCount, 2);
	});
	test('bounded history accepts only known event codes and drops partial records and extra fields', () => {
		const lines = Array.from({ length: 620 }, (_, i) => JSON.stringify({ at: i + 1, agent: 'dev', reason: 'queued', text: 'private' }));
		const entries = readChanges([...lines, '{', '{"at":1,"agent":"dev","reason":"invalid"}'].join('\n'));
		assert.strictEqual(entries.length, 500);
		assert.deepStrictEqual(entries[0], { at: 121, agent: 'dev', reason: 'queued' });
	});
});
