// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import * as assert from 'assert';
import * as sinon from 'sinon';
import { URI } from '../../../../../base/common/uri.js';
import { timeout } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ClientCommand, clientMessageId, ClientResult } from '../../../../../platform/elasticMessage/common/clientAccess.js';
import { IElasticMessageService, IEmMessage, IEmRequest } from '../../../../../platform/elasticMessage/common/elasticMessage.js';
import { ITaskCheckout, unavailable } from '../../../../../platform/elasticMessage/common/taskScope.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IAgentSessions } from '../../browser/agentSessions.js';
import { DirectMessages } from '../../browser/directMessages.js';
import { GroupChats } from '../../browser/groupChats.js';
import { addPost, invitation, Invitation } from '../../browser/groupTurns.js';
import { Schedule } from '../../browser/eventRules.js';
import { Meetings } from '../../browser/meetings.js';
import { Orchestrator } from '../../browser/orchestrator.js';
import { criteria, objective } from '../../browser/plan.js';
import { proposalFor, sameBinding, verifierBinding } from '../../browser/verifierRequest.js';
import { IProjectState } from '../../browser/projectState.js';

suite('Group Chat', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const identity = { name: 'sona', project: '/shop', pid: 9 };
	const message = (turn: Invitation, patch: Partial<IEmMessage> = {}): IEmMessage => ({
		seq: 7, thread: 'same', kind: 'reply', from: turn.agent, to: ['sona'], id: clientMessageId(), reply_to: turn.sent,
		created_at: '', parts: [{ type: 'text', text: 'One example' }], ...patch
	});

	async function setup() {
		const change = store.add(new Emitter<void>());
		const storage = store.add(new InMemoryStorageService());
		const sessions = { home: URI.file('/session'), ready: Promise.resolve(), id: 'abcd', onDidChange: change.event };
		const scope = { ...identity, session: sessions.id, folder: '/shop', access: { ...identity, state: 'open' as const, ticket: 'initial' } };
		const agents = ['first', 'second'].map((name, i) => ({ name, host: 'model', state: 'idle', project: '/shop', pid: i + 10 }));
		const requests: IEmRequest[] = [];
		const messages: IEmMessage[] = [];
		const state = { connected: true, agents, requests };
		const direct = { onDidChange: change.event, projects: [scope], agents: () => agents.filter(a => a.project === scope.project),
			trusted: true, model: { state, allAgents: agents, threads: [{ messages }], open: requests, needsYou: [] }, setGroupMessages: sinon.spy(), async refresh() { } };
		const project = { meeting: undefined as Set<string> | undefined, snapshot: { at: Date.now(), session: sessions.id, state, observations: new Map(agents.map(a => [a.name, 'no-shell'])) },
			refresh() { }, onDidChange: Event.None };
		const sends: Extract<ClientCommand, { kind: 'send' }>[] = [];
		const behavior = { lose: false, unsettled: 0, lookups: [] as string[], receipt: undefined as IEmMessage | undefined };
		const engine = {
			async clientAccess(_session: string, _folder: string, name: string, c: ClientCommand): Promise<ClientResult> {
				assert.strictEqual(name, 'sona');
				if (c.kind === 'receipt') {
					behavior.lookups.push(c.id);
					if (behavior.lookups.length <= behavior.unsettled) { return { ...identity, state: 'unsettled', id: c.id }; }
					return behavior.receipt ? { ...identity, state: 'stored', message: behavior.receipt, id: c.id } : { ...identity, state: 'absent', id: c.id };
				}
				if (c.kind !== 'send') { throw new Error(c.kind); }
				sends.push(c);
				return behavior.lose ? { ...identity, state: 'uncertain', id: c.id } : { ...identity, state: 'sent', id: c.id, note: '', repeat: false };
			}
		};
		const open = async () => {
			const service = store.add(new GroupChats(direct as unknown as DirectMessages, project as unknown as IProjectState,
				sessions as unknown as IAgentSessions, storage, engine as unknown as IElasticMessageService));
			await sessions.ready;
			return service;
		};
		const groups = await open();
		const create = () => groups.create(scope, 'Grammar', ['first', 'second']);
		const g = create();
		return { groups, g, create, direct, scope, agents, change, messages, sends, open, behavior, requests, state, sessions, project, storage, engine };
	}

	test('verification binds the exact assignment and exchanges and leaves conflicting stages to the operator', async () => {
		const { groups, sessions, scope, agents, project, change, messages } = await setup();
		const task = { id: 1, owner: 'first', title: 'Export', doneWhen: 'CSV', needs: [], done: false };
		const plan = { next: 2, tasks: [task] };
		const work = { planTask: 1, role: '', objective: objective(task), doneWhen: criteria(plan, task), remind: false };
		const owner = { name: 'first', work, folder: 'file:///shop' };
		const record = { plan, removed: [], agents: [owner, { name: 'second', folder: owner.folder }] };
		const s = Object.assign(sessions, { record }) as unknown as IAgentSessions;
		const live = (who = 'second') => verifierBinding(s, project as unknown as IProjectState, groups, task, '/shop', who);
		assert.strictEqual(live('first'), undefined);
		const original = live()!;
		assert.ok(sameBinding(original, live()));
		record.plan = { ...plan };
		assert.ok(!sameBinding(original, live()));
		record.plan = plan;
		owner.work = { ...work };
		assert.ok(!sameBinding(original, live()));
		owner.work = work;
		for (const a of agents) {
			a.pid += 10;
			assert.ok(!sameBinding(original, live()));
			a.pid -= 10;
			a.project = '/wrong';
			assert.strictEqual(live(), undefined);
			a.project = '/shop';
		}
		assert.ok(sameBinding(original, live()));
		const checkout: ITaskCheckout = { cwd: '/shop', audit: unavailable('shared') };
		const group = groups.create(scope, 'Review', ['second']);
		const batches = ['first check', 'second check'].map(text => ({ id: clientMessageId(), keys: [text], text }));
		const request = { binding: original, checkout, group, batches };
		for (const batch of batches) {
			assert.throws(() => proposalFor(request));
			const turn = groups.askVerification(group, 'second', original.pid, batch.id, batch.text, () => true);
			await timeout(0);
			assert.throws(() => proposalFor(request));
			const reply = { turn: batch.id, checks: [{ check: batch.text, status: 'fail', summary: 'Mismatch' }],
				failureStage: batch === batches[0] ? 'planning' : 'implementation' };
			messages.push(message(turn, { parts: [{ type: 'text', text: JSON.stringify(reply) }] }));
			change.fire();
		}
		const proposal = proposalFor(request);
		assert.strictEqual(proposal.failureStage, undefined); // The operator must resolve disagreement.
		assert.strictEqual(proposal.checks.length, 2);
		assert.strictEqual(proposal.source.messages.length, 2);
		assert.throws(() => proposalFor({ ...request, batches: [...batches].reverse() }));
		scope.access.ticket = 'changed';
		assert.ok(!sameBinding(original, live()));
	});

	test('a stale preflight during storage flush cancels the exact verification ask', async () => {
		const { groups, scope, sends } = await setup();
		const g = groups.create(scope, 'Review', ['first']);
		let live = true;
		const turn = groups.askVerification(g, 'first', 10, clientMessageId(), 'Inspect', () => live);
		live = false;
		await timeout(0);
		assert.strictEqual(sends.length, 0);
		assert.strictEqual(turn.status, 'skipped');
	});

	test('verification sends the exact limit and rejects late, multipart and oversized replies whole', async () => {
		const { groups, scope, sends, messages, change } = await setup();
		const text = 'x'.repeat(4000);
		for (const mode of ['exact', 'late', 'multipart', 'oversize']) {
			const g = groups.create(scope, 'Review', ['first']);
			assert.throws(() => groups.askVerification(g, 'first', 10, clientMessageId(), text + 'x', () => true));
			const turn = groups.askVerification(g, 'first', 10, clientMessageId(), text, () => true);
			await timeout(0);
			const sent = sends.at(-1);
			assert.ok(sent?.message === 'ask');
			assert.strictEqual(sent.text, text);
			if (mode === 'late') { turn.deadline = Date.now() - 1; }
			const part = { type: 'text', text: mode === 'oversize' ? text + 'x' : text };
			messages.push(message(turn, { parts: mode === 'multipart' ? [part, part] : [part] }));
			change.fire();
			change.fire();
			assert.strictEqual(turn.status, mode === 'exact' ? 'answered' : 'skipped');
			assert.strictEqual(g.posts.length, 2);
			assert.strictEqual(g.posts.at(-1)?.text === text, mode === 'exact');
		}
		assert.strictEqual(sends.length, 4);
	});

	test('local posts, ordered questions and exact answers share context without conflating read state', async () => {
		const { groups, g, messages, change, sends } = await setup();
		g.draft = 'Local detail';
		groups.post(g, g.draft, []);
		assert.strictEqual(sends.length, 0);
		groups.post(g, 'Examples?', g.members);
		await timeout(0);
		const turn = g.turns[0];
		assert.ok(turn.text.includes('Local detail'));
		assert.throws(() => groups.post(g, 'Duplicate', g.members));
		messages.push(message(turn, { from: 'second' }), message(turn, { to: ['else'] }), message(turn, { reply_to: clientMessageId() }));
		change.fire();
		assert.strictEqual(sends.length, 1);
		const answer = message(turn);
		messages.push(answer);
		change.fire();
		await timeout(0);
		assert.strictEqual(sends.length, 2);
		assert.ok(g.turns[1].text.includes('One example'));
		assert.strictEqual(g.posts.at(-1)?.seen, false);
		groups.mark(g, new Set([answer.id]));
		assert.ok(g.posts.at(-1)?.seen);
		assert.strictEqual(g.posts.at(-1)?.seq, 7);
	});

	test('identical prompts in two groups stay distinct even on one broker thread', async () => {
		const { groups, g, create, messages, change } = await setup();
		const other = create();
		for (const room of [g, other]) { groups.post(room, 'Examples?', ['first']); }
		await timeout(0);
		assert.notStrictEqual(g.turns[0].text, other.turns[0].text);
		messages.push(message(other.turns[0]));
		change.fire();
		assert.strictEqual(g.posts.length, 1);
		assert.strictEqual(other.posts.length, 2);
	});

	test('a superseding post or a reconnect disarms the next speaker, including late replies', async () => {
		for (const local of [true, false]) {
			const { groups, g, messages, change, sends, state } = await setup();
			groups.post(g, 'Examples?', g.members);
			await timeout(0);
			if (local) { groups.post(g, 'Stop', []); }
			else { state.connected = false; change.fire(); state.connected = true; }
			messages.push(message(g.turns[0]));
			change.fire();
			await timeout(0);
			assert.strictEqual(g.turns[0].status, 'answered');
			assert.strictEqual(sends.length, 1);
		}
	});

	test('restart after claim recovers a stored reply without replaying the rest of the queue', async () => {
		const { groups, g, open, messages, sends, behavior } = await setup();
		groups.post(g, 'Examples?', g.members);
		const t = g.turns[0];
		groups.dispose();
		await timeout(0);
		assert.strictEqual(sends.length, 0);
		const original = clientMessageId();
		behavior.receipt = message(t, { id: original, kind: 'ask', from: 'sona', to: ['first'], parts: [{ type: 'text', text: t.text }] });
		messages.push(message(t, { reply_to: original }));
		const next = await open();
		await timeout(0);
		const restored = next.find(g.id)!;
		assert.strictEqual(restored.turns[0].sent, original);
		assert.strictEqual(restored.turns[0].status, 'answered');
		assert.strictEqual(restored.queue.length, 0);
		assert.strictEqual(sends.length, 0);
	});

	test('absent receipt permits only an explicit same-ID retry', async () => {
		const { groups, g, sends, behavior } = await setup();
		behavior.lose = true;
		groups.post(g, 'Examples?', g.members);
		await timeout(0);
		const t = g.turns[0];
		assert.strictEqual(t.status, 'absent');
		behavior.lose = false;
		await groups.retry(g, t);
		assert.deepStrictEqual(sends.map(s => s.id), [t.id, t.id]);
		assert.strictEqual(t.sent, t.id);
		assert.strictEqual(g.queue.length, 0);
	});

	test('only the exact outstanding request can be cancelled and a late answer cannot wake the queue', async () => {
		const { groups, g, sends, requests, messages, change } = await setup();
		groups.post(g, 'Examples?', g.members);
		await timeout(0);
		const t = g.turns[0];
		requests.push({ id: t.sent, kind: 'ask', from: 'sona', to: 'second' } as IEmRequest);
		await groups.cancel(g, t);
		assert.strictEqual(sends.length, 1);
		requests[0] = { ...requests[0], to: 'first' };
		await groups.cancel(g, t);
		assert.strictEqual(sends[1].replyTo, t.sent);
		messages.push(message(t));
		change.fire();
		await timeout(0);
		assert.strictEqual(sends.length, 2);
	});

	test('worker, pairing, project, session and adjournment guards survive the pre-send flush', async () => {
		for (const reason of ['pid', 'ticket', 'project', 'session', 'adjourn']) {
			const { groups, g, scope, agents, sends, sessions } = await setup();
			const binding = groups.meetingBinding(g.members);
			assert.ok(binding);
			g.meeting = true;
			groups.post(g, 'Examples?', g.members, true);
			switch (reason) {
				case 'pid': agents[0].pid++; break;
				case 'ticket': scope.access.ticket = 'changed'; break;
				case 'project': agents[0].project = '/other'; break;
				case 'session': sessions.id = 'efgh'; break;
				case 'adjourn': groups.closeMeeting(g.id); break;
			}
			await timeout(0);
			assert.strictEqual(sends.length, 0, reason);
			if (reason !== 'adjourn') { assert.notStrictEqual(groups.meetingBinding(g.members), binding); }
		}
	});

	test('malformed storage does not break reopening the session', async () => {
		const { groups, open, scope, storage } = await setup();
		groups.dispose();
		storage.store('sona.groups.v1.' + scope.session, '{"invalid":true}', StorageScope.PROFILE, StorageTarget.MACHINE);
		const next = await open();
		assert.deepStrictEqual(next.list(scope), []);
		assert.ok(next.create(scope, 'New', ['first']));
	});

	test('delete rechecks the session, meeting, queue and pending turn and keeps broker envelopes out of DMs', async () => {
		const { groups, g, create, change, sessions, messages, direct, open, storage } = await setup();
		const other = create();
		g.meeting = true;
		assert.strictEqual(groups.deleteGroup(g), false);
		g.meeting = false;
		groups.post(g, 'Private prompt', g.members);
		assert.strictEqual(groups.deleteGroup(g), false);
		await timeout(0);
		const t = g.turns[0];
		messages.push(message(t));
		change.fire();
		assert.strictEqual(groups.deleteGroup(g), false);
		await timeout(0);
		assert.strictEqual(groups.deleteGroup(g), false);
		messages.push(message(g.turns[1]));
		change.fire();
		assert.ok(groups.canDelete(g));
		sessions.id = 'different';
		assert.strictEqual(groups.deleteGroup(g), false);
		sessions.id = 'abcd';
		direct.trusted = false;
		assert.strictEqual(groups.deleteGroup(g), false);
		direct.trusted = true;
		assert.ok(groups.deleteGroup(g));
		assert.strictEqual(groups.find(g.id), undefined);
		assert.strictEqual(groups.deleteGroup(g), false);
		assert.throws(() => groups.post(g, 'Stale', []));
		groups.dispose();
		const next = await open();
		assert.strictEqual(next.find(g.id), undefined);
		assert.ok(next.find(other.id));
		assert.ok(direct.setGroupMessages.lastCall.args[0].has(t.sent));
		assert.ok(!storage.get('sona.groups.v1.abcd', StorageScope.PROFILE)!.includes('Private prompt'));
	});

	async function scheduled() {
		const fixture = await setup();
		const { groups, project, storage, sessions, engine } = fixture;
		const info = sinon.spy();
		const meetings = store.add(new Meetings(project as unknown as IProjectState, sessions as unknown as IAgentSessions,
			storage, { stat: sinon.stub().resolves({}), writeFile: sinon.stub().resolves() } as unknown as IFileService,
			{ info, warn: sinon.spy() } as unknown as INotificationService, { isWorkspaceTrusted: () => true } as IWorkspaceTrustManagementService,
			engine as unknown as IElasticMessageService, { groups } as Orchestrator));
		meetings.check();
		const rule: Schedule = { id: '1', name: 'Check-in', text: 'Dependencies', when: 'once', action: 'start_meeting', enabled: true,
			meeting: { sender: '@sona', attendees: ['first', 'missing', 'second'], rounds: 2, facilitator: 'human' },
			next: Date.now(), minutes: 1, cooldown: 1, count: 0, logOnly: false, max: 1 };
		return { ...fixture, info, meetings, rule };
	}

	test('absent supervised invitations finish round one immediately and release all holds', async () => {
		const { groups, meetings, rule, behavior, project, sends, info } = await scheduled();
		behavior.lose = true;
		assert.strictEqual(meetings.start(rule, Date.now(), () => rule.count++), undefined);
		const live = meetings.active!;
		const group = groups.find(live.groupId!)!;
		await timeout(0);
		assert.strictEqual(group.turns[0].status, 'skipped');
		assert.strictEqual(groups.active(group), undefined);
		assert.strictEqual(meetings.check(), Infinity);
		assert.strictEqual(meetings.active, undefined);
		assert.strictEqual(project.meeting, undefined);
		assert.strictEqual(group.meeting, false);
		assert.match(live.note!, /No invitations confirmed/);
		assert.ok(!info.args.some(args => args[0].includes('Review minutes')));
		await groups.retry(group, group.turns[0]);
		assert.strictEqual(sends.length, 1);
	});

	test('a paired round with every seat skipped before dispatch ends without a review', async () => {
		const { meetings, agents, rule, sends } = await scheduled();
		assert.strictEqual(meetings.start(rule, Date.now(), () => {
			for (const a of agents) { a.state = 'working'; }
		}), undefined);
		meetings.check();
		assert.strictEqual(meetings.active, undefined);
		assert.match(meetings.history[0].note!, /No invitations confirmed/);
		assert.strictEqual(sends.length, 0);
	});

	test('unsettled lookups back off three times with the same ID and no new send', async () => {
		const { groups, g, behavior, sends } = await setup();
		const clock = sinon.useFakeTimers();
		try {
			behavior.lose = true;
			behavior.unsettled = 3;
			groups.post(g, 'Examples?', ['first']);
			const t = g.turns[0];
			await clock.tickAsync(249);
			assert.strictEqual(behavior.lookups.length, 1);
			await clock.tickAsync(1000);
			assert.strictEqual(behavior.lookups.length, 2);
			await clock.tickAsync(3000);
			assert.strictEqual(behavior.lookups.length, 3);
			await clock.tickAsync(1);
			assert.deepStrictEqual(behavior.lookups, Array(4).fill(t.id));
			assert.strictEqual(t.status, 'absent');
			assert.strictEqual(sends.length, 1);
		} finally { clock.restore(); }
	});

	test('stop receipt polling on a session change or after four unsettled lookups', async () => {
		for (const switched of [true, false]) {
			const { groups, g, behavior, sessions, sends } = await setup();
			const clock = sinon.useFakeTimers();
			try {
				behavior.lose = true;
				behavior.unsettled = 10;
				groups.post(g, 'Examples?', ['first']);
				await clock.tickAsync(1);
				if (switched) { sessions.id = 'new'; }
				await clock.tickAsync(10000);
				assert.strictEqual(behavior.lookups.length, switched ? 1 : 4);
				assert.strictEqual(g.turns[0].status, 'checking');
				assert.strictEqual(sends.length, 1);
			} finally { clock.restore(); }
		}
	});

	test('scheduled paired meeting announces, skips an absent seat, follows up once and sends only individual decisions', async () => {
		const { groups, agents, messages, sends, change, project, info, meetings, rule } = await scheduled();
		agents[1].state = 'working';
		assert.strictEqual(meetings.start(rule, Date.now(), () => rule.count++), undefined);
		await timeout(0);
		const live = meetings.active!;
		const group = groups.find(live.groupId!)!;
		assert.strictEqual(rule.count, 1);
		assert.ok(info.firstCall.args[0].includes('Meeting started'));
		assert.deepStrictEqual([...project.meeting!], ['first']);
		assert.strictEqual(live.seats.filter(s => s.absent).length, 2);
		assert.strictEqual(sends.length, 1);
		messages.push(message(group.turns[0]));
		change.fire();
		meetings.check();
		assert.strictEqual(live.stage, 'Review');
		assert.strictEqual(meetings.followUp(live, 'first', 'Which examples?'), undefined);
		await timeout(0);
		messages.push(message(group.turns[1]));
		change.fire();
		meetings.check();
		assert.ok(meetings.followUp(live, 'first', 'Third round?'));
		await meetings.end(live, { decisions: 'Review grammar', blockers: '', actions: 'Propose only' },
			new Map([['first', 'Individual detail'], ['second', 'Other detail']]));
		assert.strictEqual(sends.length, 3);
		const note = sends[2];
		assert.ok(note.message === 'inform' && note.to === 'first' && note.text.endsWith('Individual detail'));
		assert.strictEqual(project.meeting, undefined);
		assert.ok(!group.meeting && group.posts.some(p => p.kind === 'minutes' && p.text.includes('Propose only')));
		assert.ok(!JSON.stringify(group).includes('Individual detail'));
		groups.post(group, 'Back to work', []);
		assert.strictEqual(sends.length, 3);
	});

	test('skips busy workers and bounds context, preserving missed pieces until an actual response', async () => {
		const { groups, g, agents, sends } = await setup();
		agents[0].state = 'working';
		for (let i = 0; i < 8; i++) { addPost(g, 'first', String(i).repeat(1200), 'answer'); }
		const prompt = groups.post(g, '"'.repeat(1500), g.members);
		await timeout(0);
		assert.strictEqual(sends.length, 1);
		assert.strictEqual(g.turns[0].status, 'skipped');
		const turn = g.turns[1];
		assert.ok(turn.text.length <= 4000);
		assert.deepStrictEqual(invitation(g, prompt, 'second', 11).excerpts, turn.excerpts);
		turn.answer = clientMessageId();
		const later = invitation(g, prompt, 'second', 11);
		assert.ok(later.excerpts.length > 1 && later.excerpts.slice(1).every(id => !turn.excerpts.includes(id)));
	});
});
