// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import * as assert from 'assert';
import * as sinon from 'sinon';
import { Emitter } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IElasticMessageService, IEmMessage, IEmRequest } from '../../../../../platform/elasticMessage/common/elasticMessage.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { IAgentGoals } from '../../browser/agentGoals.js';
import { IAgentRoles } from '../../browser/agentRoles.js';
import { IAgentSessions, ISessionRecord } from '../../browser/agentSessions.js';
import { GroupChats } from '../../browser/groupChats.js';
import { initialReview, recommendation, reviewPrompt } from '../../browser/orchestration.js';
import { Orchestrator } from '../../browser/orchestrator.js';
import { IProjectSnapshot, IProjectState } from '../../browser/projectState.js';

suite('Supervised Orchestrator', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const ask = { action: 'ask', agent: 'dev', topic: 'environment', summary: 'Check a dependency.' };
	const config = { ...initialReview, model: 'a'.repeat(24), enabled: true, investigate: true };
	const agents = ['dev', 'tester'].map((name, i) => ({ name, host: 'model', state: 'idle', project: '/shop', pid: i + 10 }));
	const snap: IProjectSnapshot = { at: Date.now(), session: 'abcd', state: { connected: true, agents, requests: [] }, commands: new Map(), observations: new Map(agents.map(a => [a.name, 'no-shell'])) };
	const record: ISessionRecord = { used: 0, folders: ['file:///shop'], removed: [], running: [], goal: 'Reliable parser',
		agents: agents.map(a => ({ ...a, folder: 'file:///shop', tasksFrom: [], work: { role: 'Developer', objective: 'Check parser', doneWhen: 'Pass', remind: false } })) };

	async function fixture(groups = {} as GroupChats) {
		const changed = store.add(new Emitter<string>());
		const messages: IEmMessage[] = [];
		const project = { snapshot: snap, refresh: sinon.spy(), model: { threads: [{ messages }] } };
		const sendDraft = sinon.stub().resolves('msg_1');
		const reviewProject = sinon.stub().resolves({ text: JSON.stringify(ask), tokens: 200, cost: 0 });
		const confirm = sinon.stub().resolves({ confirmed: true });
		const sessions = { id: snap.session, home: URI.file('/session'), record, ensureRecord: sinon.stub().resolves(), savePlan: sinon.stub().resolves() };
		const warn = sinon.spy();
		const controller = store.add(new Orchestrator(sessions as unknown as IAgentSessions, {} as IAgentGoals, project as unknown as IProjectState,
			{ context: async () => '## policies\nKeep data local', onDidChangeContext: changed.event } as unknown as IAgentRoles,
			{ sendDraft, reviewProject } as unknown as IElasticMessageService, store.add(new InMemoryStorageService()),
			{ info: sinon.spy(), warn } as unknown as INotificationService,
			{ stat: sinon.stub().resolves({}), writeFile: sinon.stub().resolves() } as unknown as IFileService,
			{ isWorkspaceTrusted: () => true } as IWorkspaceTrustManagementService, { confirm } as unknown as IDialogService, groups));
		controller.check(snap);
		await controller.configure(config);
		const run = () => controller.review('idle', { kind: 'agent.idle', agent: 'dev' }, 'check', () => undefined, () => true);
		return { controller, project, sendDraft, reviewProject, run, changed, messages, confirm, sessions, warn };
	}

	test('broker idle waits for a clear process sample and explains a skipped review', async () => {
		const { controller, project, run, sendDraft } = await fixture();
		project.snapshot = { ...snap, observations: new Map([['dev', 'unknown']]) };
		assert.strictEqual(await run(), 'Skipped · Command running or process state unknown');
		assert.strictEqual(controller.pending, undefined);
		project.snapshot = { ...snap, observations: new Map([['dev', 'clear']]) };
		assert.strictEqual(await run(), 'Proposed');
		assert.strictEqual(sendDraft.callCount, 0);
	});

	test('meeting drafts share reservations, stay isolated and cannot create proposals', async () => {
		const { controller, project, reviewProject, sendDraft, run } = await fixture();
		Object.assign(project, { meeting: new Set(['dev']) });
		assert.strictEqual(await run(), 'Meeting in progress');
		const accept = sinon.spy();
		const draft = (text: string) => controller.draftMinutes('Minutes', text, () => true, accept);
		assert.strictEqual(await draft('Agenda'), 'Meeting minutes drafted');
		assert.strictEqual(reviewProject.firstCall.args[3], 'Agenda');
		assert.strictEqual(controller.ledger.tokens, 200);
		assert.strictEqual(controller.pending, undefined);
		assert.strictEqual(sendDraft.callCount, 0);
		await controller.configure({ ...config, tokens: 1024 });
		assert.match(await draft('x'.repeat(100)), /Paused/);
		assert.strictEqual(reviewProject.callCount, 1);
		assert.strictEqual(accept.callCount, 1);
	});

	test('reject extra instructions, invalid targets and arbitrary action kinds', () => {
		for (const value of [{ ...ask, topic: 'other' }, { ...ask, agent: '../' }, { ...ask, text: 'extra' }, { action: 'retry', summary: 'x' }]) {
			assert.throws(() => recommendation(JSON.stringify(value)));
		}
	});

	test('delta uses approved requirements and excludes request bodies and drafts', () => {
		const input = { record: { ...record, plan: { next: 1, tasks: [], specs: [{ history: [{ title: 'Approved', objective: 'Goal', requirements: [] }], draft: { title: 'PRIVATE', objective: 'draft', requirements: [] } }] } },
			snapshot: snap, event: { kind: 'manual' as const }, instruction: 'review', idle: () => undefined, open: [], blocks: ['## policies\nKeep data local'] };
		const before = reviewPrompt(config, input);
		const next = reviewPrompt(config, { ...input, snapshot: { ...snap, state: { ...snap.state, agents: agents.slice(1),
			requests: [{ id: 'msg_1', thread: 't', from: 'dev', to: 'tester', kind: 'ask', state: 'open',
				reminders: 0, attempt: 1, why: null, checked: null, findings: [], findings_total: 0, waits_for: null, history: [],
				parts: [{ type: 'text', text: 'PRIVATE' }] }] } } }, before.facts);
		assert.ok(next.prompt.includes('Approved') && next.prompt.includes('Keep data local'));
		assert.ok(!next.prompt.includes('PRIVATE') && next.prompt.includes('"removed":true'));
	});

	test('observe cannot send or propose, and a stale target cannot pass the approval dialog', async () => {
		const { controller, project, sendDraft, run, confirm } = await fixture();
		await controller.configure({ ...config, investigate: false });
		assert.strictEqual(await run(), 'Observed');
		assert.strictEqual(controller.pending, undefined);
		await controller.configure(config);
		assert.strictEqual(await run(), 'Proposed');
		confirm.callsFake(async () => {
			project.snapshot = { ...snap, state: { ...snap.state, agents: agents.map(a => ({ ...a, pid: a.pid + 5 })) } };
			return { confirmed: true };
		});
		await controller.approve(controller.pending!, 'tester');
		assert.strictEqual(sendDraft.callCount, 0);
	});

	test('a paired approval is bound to the confirmed ticket and exact group reply with no worker fallback', async () => {
		for (const changed of [true, false]) {
			const scope = { project: '/shop', folder: '/shop' };
			let ticket = 'approved';
			const turn = { agent: 'dev', sent: 'msg_a', answer: '' };
			const group = { id: 'review', turns: [turn] };
			const post = sinon.spy();
			const { controller, run, sendDraft, confirm, messages } = await fixture({
				access: () => ({ scope, ticket }), create: () => group, post, find: () => group
			} as unknown as GroupChats);
			await run();
			if (changed) { confirm.callsFake(async () => { ticket = 'new'; return { confirmed: true }; }); }
			await controller.approve(controller.pending!, '@sona');
			assert.strictEqual(sendDraft.callCount, 0);
			assert.strictEqual(post.callCount, changed ? 0 : 1);
			assert.strictEqual(controller.ledger.asks.length, changed ? 0 : 1);
			if (changed) { continue; }
			messages.push({ from: 'dev', reply_to: turn.sent, kind: 'reply' } as IEmMessage);
			controller.check(snap);
			assert.strictEqual(controller.ledger.history[0].status, 'Awaiting reply');
			turn.answer = 'msg_b';
			controller.check(snap);
			assert.strictEqual(controller.ledger.history[0].status, 'Verified · reply received');
		}
	});

	test('approval permits an idle Pi target and Antigravity sender but rechecks commands', async () => {
		for (const busy of [true, false]) {
			const { controller, project, run, sendDraft } = await fixture();
			const idle: IProjectSnapshot = {
				...snap, state: { ...snap.state, agents: agents.map((a, i) => ({ ...a, host: i ? 'agy' : 'pi' })) },
				observations: new Map(agents.map(a => [a.name, 'unsupported']))
			};
			project.snapshot = idle;
			await run();
			assert.ok(controller.pending);
			assert.deepStrictEqual(controller.senders.map(a => a.name), ['tester']);
			if (busy) { project.snapshot = { ...idle, observations: new Map([['dev', 'executing'], ['tester', 'unsupported']]) }; }
			await controller.approve(controller.pending, 'tester');
			assert.strictEqual(sendDraft.callCount, busy ? 0 : 1);
		}
	});

	test('recurring reviews skip unchanged evidence per rule and consume only admitted calls', async () => {
		const { controller, reviewProject, project } = await fixture();
		await controller.configure({ ...config, investigate: false });
		const charge = sinon.spy();
		const cycle = (rule: object) => controller.review('repeat', { kind: 'interval' }, 'check', () => undefined, () => true, charge, rule);
		const first = {};
		assert.strictEqual(await cycle(first), 'Observed');
		assert.match(await cycle(first), /no material change/);
		assert.strictEqual(await cycle({}), 'Observed');
		project.snapshot = { ...snap, state: { ...snap.state, agents: agents.slice(1) } };
		assert.strictEqual(await cycle(first), 'Observed');
		assert.strictEqual(reviewProject.callCount, 3);
		assert.strictEqual(charge.callCount, 3);
	});

	test('unknown usage pauses, preserves a reservation and suppresses later cycles', async () => {
		const { controller, run, reviewProject } = await fixture();
		reviewProject.resolves({ text: JSON.stringify(ask) });
		assert.match(await run(), /Paused/);
		assert.ok(controller.ledger.tokens > 0);
		await run();
		assert.strictEqual(reviewProject.callCount, 1);
		assert.strictEqual(controller.pending, undefined);
	});

	test('preflight checks both caps, reported rates take priority and pausing retains spend', async () => {
		const { controller, reviewProject, run } = await fixture();
		await controller.configure({ ...config, tokens: 1024 });
		assert.match(await run(), /budget/);
		await controller.configure({ ...config, external: true, rate: 100, dollars: 0.001 });
		assert.match(await run(), /budget/);
		assert.strictEqual(reviewProject.callCount, 0);
		await controller.configure({ ...config, external: true, rate: 10, investigate: false });
		reviewProject.resolves({ text: JSON.stringify(ask), tokens: 100, cost: 0.004 });
		await run();
		reviewProject.resolves({ text: JSON.stringify(ask), tokens: 100 });
		await run();
		await controller.configure({ ...config, enabled: false });
		assert.strictEqual(controller.ledger.tokens, 200);
		assert.strictEqual(controller.ledger.dollars, 0.005);
	});

	test('open EM or provider warning blocks questions, explicit approval required for owner edits', async () => {
		const { controller, sessions, project, run, reviewProject } = await fixture();
		project.snapshot = { ...snap, state: { ...snap.state, requests: [{ to: 'dev', state: 'uncertain' } as IEmRequest] } };
		assert.match(await run(), /Skipped/);
		project.snapshot = { ...snap, warnings: new Map([['dev', { status: 'rate_limited', source: 'otlp', confidence: 'reported', observedAt: snap.at }]]) };
		assert.match(await run(), /Skipped/);
		const plan = { next: 2, tasks: [{ id: 1, owner: '', title: 'Test', done: false, needs: [], doneWhen: 'Pass' }] };
		sessions.record = { ...record, agents: record.agents.map(a => ({ ...a, work: undefined })), plan };
		project.snapshot = { ...snap, plan };
		reviewProject.resolves({ text: JSON.stringify({ action: 'owner', agent: 'dev', task: 1, summary: 'Choose owner' }), tokens: 10 });
		assert.strictEqual(await run(), 'Proposed');
		assert.strictEqual(sessions.savePlan.callCount, 0);
		await controller.approve(controller.pending!);
		assert.strictEqual(sessions.savePlan.firstCall.args[0].tasks[0].owner, 'dev');
	});

	test('a matching reply already visible on a delayed deadline tick wins over timeout', async () => {
		const { controller, messages, run, warn } = await fixture();
		await run();
		await controller.approve(controller.pending!, 'tester');
		const deadline = controller.check(snap);
		assert.ok(Number.isFinite(deadline));
		messages.push({ kind: 'reply', from: 'dev', reply_to: 'msg_1' } as IEmMessage);
		assert.strictEqual(controller.check({ ...snap, at: deadline + 75 }), Infinity);
		assert.strictEqual(controller.ledger.history[0].status, 'Verified · reply received');
		controller.check({ ...snap, at: deadline + 1000 });
		assert.strictEqual(warn.callCount, 0);
	});

	test('wrong replies do not verify, timeouts escalate once and suppress repeated questions', async () => {
		const { controller, messages, sendDraft, run, warn } = await fixture();
		await run();
		await controller.approve(controller.pending!, 'tester');
		const deadline = controller.check(snap);
		assert.ok(Number.isFinite(deadline));
		messages.push({ kind: 'reply', from: 'tester', reply_to: 'msg_1' } as IEmMessage, { kind: 'reply', from: 'dev', reply_to: 'msg_2' } as IEmMessage);
		assert.strictEqual(controller.check({ ...snap, at: deadline - 1 }), deadline);
		assert.strictEqual(controller.check({ ...snap, at: deadline }), Infinity);
		controller.check({ ...snap, at: deadline + 1 });
		assert.strictEqual(warn.callCount, 1);
		assert.match(await run(), /Skipped/);
		assert.strictEqual(sendDraft.callCount, 1);
	});
});
