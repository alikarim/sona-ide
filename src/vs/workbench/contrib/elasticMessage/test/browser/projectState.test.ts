// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { URI } from '../../../../../base/common/uri.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { IAgentGoals } from '../../browser/agentGoals.js';
import { ProjectEvents } from '../../browser/projectEvents.js';
import { Rule } from '../../browser/eventRules.js';
import * as assert from 'assert';
import * as sinon from 'sinon';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IElasticMessageService, IEmAgent, IProcessRow, IProcessSample } from '../../../../../platform/elasticMessage/common/elasticMessage.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { IAgentSessions } from '../../browser/agentSessions.js';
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

	test('rules run on the shared clock with no agents or page, persist across switching and skip missed slots', async () => {
		const { project, sessions, switchTo, update } = setupProject(async () => ({}), []);
		const goals = new class extends mock<IAgentGoals>() {
			override workOf() { return undefined; }
			override hasStopped() { return false; }
		};
		const info = sinon.spy();
		const events = store.add(new ProjectEvents(project, sessions, goals, store.add(new InMemoryStorageService()),
			{ info, warn: sinon.spy() } as unknown as INotificationService,
			{ stat: sinon.stub().resolves({}), writeFile: sinon.stub().resolves() } as unknown as IFileService,
			{ isWorkspaceTrusted: () => true } as IWorkspaceTrustManagementService));
		await clock.tickAsync(0);
		const r: Rule = { id: '1', name: 'Check', when: 'interval', next: 1250, minutes: 1, enabled: true, action: 'notify', text: '{{event}}', logOnly: false, cooldown: 1, max: 2 };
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
