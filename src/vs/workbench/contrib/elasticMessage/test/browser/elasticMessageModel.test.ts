/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { Emitter } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IElasticMessageService, IEmAgent, IEmMessage, IEmPage, IEmRequest, IEmState } from '../../../../../platform/elasticMessage/common/elasticMessage.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { TestContextService } from '../../../../test/common/workbenchTestServices.js';
import { testWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { IAgentGoals } from '../../browser/agentGoals.js';
import { navigationCounts } from '../../browser/navigation.js';
import { IAgentSessions, ISessionRecord } from '../../browser/agentSessions.js';
import { ElasticMessageModel, decisionArguments, deliveryLabel, displayName, firstLine, hostLabel, plainText, retryDescription, shellWord, whatWasFound, whyStopped } from '../../browser/elasticMessageModel.js';

function message(seq: number, thread: string, reply_to?: string): IEmMessage {
	return { id: `msg_${seq}`, seq, thread, from: 'a', to: ['b'], kind: 'inform', parts: [{ type: 'text', text: `${seq}` }], reply_to, created_at: '' };
}

const agent = (name: string, project = '/p', state = 'idle'): IEmAgent => ({ name, host: 'claude', state, project });

function request(id: string, state: string, reminders = 0, to = 'b'): IEmRequest {
	return { id, thread: id, from: 'a', to, kind: 'task', state, reminders, attempt: 1, why: null, checked: null, findings: [], findings_total: 0, waits_for: null, parts: [], history: [] };
}

class TestSessions extends mock<IAgentSessions>() {
	readonly changed = new Emitter<void>();
	override readonly onDidChange = this.changed.event;
	override readonly ready = Promise.resolve();
	override id = 'aaaa';
	override record: ISessionRecord | undefined;
	running: readonly string[] = [];
	override setRemoved(removed: readonly string[]) { this.record = { folders: [], used: 0, agents: [], running: [], removed }; }
	override noteRunning(names: readonly string[]) { this.running = names; }
}

suite('ElasticMessageModel', () => {
	test('keeps direction controls and line separators out of terminal commands', () => {
		const text = 'a\u0085\u202e\u2028\u2029b';
		assert.strictEqual(displayName(text), 'Ab');
		assert.doesNotMatch(shellWord(text), /[\u0085\u202e\u2028\u2029]/u);
		assert.throws(() => decisionArguments(request('--help', 'open')));
	});

	test('delivery uses only evidence from the current attempt', () => {
		const label = (state: string, ...events: string[]) => deliveryLabel({ ...request('r', state), history: events.map(event => ({ event, cause: '', at: 0 })) });
		assert.strictEqual(label('open', 'asked'), 'sent');
		assert.strictEqual(label('open', 'handed'), 'delivered to adapter');
		assert.strictEqual(label('accepted', 'handed', 'accepted'), 'accepted');
		assert.strictEqual(label('accepted', 'progress'), 'progress reported');
		assert.strictEqual(label('open', 'handed', 'progress', 'retried'), 'sent');
	});


	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function create(getMessages: (before?: number) => Promise<IEmPage>, folder = '/p', sessions = new TestSessions()) {
		const state = store.add(new Emitter<IEmState>());
		const messages = store.add(new Emitter<readonly IEmMessage[]>());
		const service: IElasticMessageService = {
			_serviceBrand: undefined,
			clientAccess: async () => { throw new Error('Disabled'); },
			onDynamicDidChangeState: () => state.event,
			onDynamicDidReceiveMessages: () => messages.event,
			getTaskCheckout: async () => { throw new Error('No repository'); },
			getCandidateDiff: async () => [],
			getCandidateDesign: async () => ({}),
			getInferenceCatalog: async () => { throw new Error('Unavailable'); },
			saveInferenceSettings: async () => {},
			setInferenceLoaded: async () => {},
			prepareTelemetry: async () => { throw new Error('Disabled'); },
			stopTelemetry: async () => {},
			getTelemetry: async () => ({ rows: [], listening: false }),
			canRegisterReach: async () => false,
			prepareComposer: async () => '',
			sendDraft: async () => '',
			reviewProject: async () => ({ text: '' }),
			launchInference: async () => [],
			inspectWorktree: async () => { throw new Error('No repository'); },
			checkTeam: async () => { throw new Error('No Team'); },
			agentWorktree: async () => { throw new Error('No repository'); },
			getMergeBuild: async () => { throw new Error('No build'); },
			stopLeftover: async () => { throw new Error(); },
			getCommands: async () => ({ samples: {}, rows: [] }),
			getHome: async () => '/sessions',
			getOpen: async () => [],
			getState: async () => ({ connected: false, agents: [], requests: [] }),
			getMessages: (_session, before) => getMessages(before),
		};
		const fileService = new class extends mock<IFileService>() {
			override async realpath(resource: URI) { return resource; }
			override async exists() { return false; }
		};
		const model = store.add(new ElasticMessageModel(service, new NullLogService(), new TestContextService(testWorkspace(URI.file(folder))), fileService, sessions));
		const connect = (requests: IEmRequest[] = [], agents = [agent('a'), agent('b')]) => state.fire({ connected: true, agents, requests });
		return { model, messages, connect, sessions };
	}

	test('a path in a command to copy stays one word', () => {
		assert.deepStrictEqual(['/a/b-1.x', 'msg_1', `/it's here`, 'x; rm y', '$(x)', '', `a\n1'\\\tb`].map(shellWord), ['/a/b-1.x', 'msg_1', `'/it'\\''s here'`, `'x; rm y'`, `'$(x)'`, `''`, `$'a\\0121\\047\\134\\011b'`]);
	});

	test('an agent does not owe what waits for the person', async () => {
		const { model, connect } = create(async () => ({ messages: [], more: false }));
		await timeout(0);
		connect([request('r1', 'open'), request('r2', 'accepted'), request('r3', 'uncertain'), request('r4', 'escalated')]);
		assert.deepStrictEqual([model.owedBy('b'), model.open, model.needsYou, model.owedBy('a')].map(list => list.map(({ id }) => id)), [['r1', 'r2'], ['r1', 'r2'], ['r3', 'r4'], []]);
	});

	test('puts messages into threads, once each and in order, the latest thread first', async () => {
		const { model, messages, connect } = create(async before => before === undefined
			? { messages: [message(3, 'x', 'msg_1'), message(4, 'y')], more: true }
			: { messages: [message(1, 'x'), message(2, 'z')], more: false });
		await timeout(0);
		connect();
		messages.fire([message(4, 'y'), message(5, 'x')]); // arrives before the first page does, and overlaps it
		await timeout(0);
		const threads = () => model.threads.map(thread => [thread.id, thread.partial, ...thread.messages.map(message => message.seq)]);
		assert.deepStrictEqual([threads(), model.hasOlder], [[['x', true, 3, 5], ['y', false, 4]], true]);
		await model.loadOlder();
		assert.deepStrictEqual([threads(), model.hasOlder], [[['x', false, 1, 3, 5], ['y', false, 4], ['z', false, 2]], false]);
	});

	test('asks again for the first page when it could not be read', async () => {
		let asked = 0;
		const { model, connect } = create(async () => {
			if (++asked === 1) {
				throw new Error('gone');
			}
			return { messages: [message(1, 'x')], more: false };
		});
		await timeout(0);
		connect();
		await timeout(0);
		assert.strictEqual(model.threads.length, 0);
		connect();
		await timeout(0);
		connect();
		await timeout(0);
		assert.deepStrictEqual([asked, model.threads.length], [2, 1]);
	});

	test('navigation badges count open tasks, decisions and the same conditions as Monitor', async () => {
		const { model, connect } = create(async () => ({ messages: [], more: false }));
		const goals = new class extends mock<IAgentGoals>() {
			override hasStopped(name: string) { return name === 'a'; }
		};
		await timeout(0);
		assert.deepStrictEqual(navigationCounts(model, goals, 0), { tasks: 0, decisions: 0, monitor: 0 });
		const question = { ...request('question', 'open'), kind: 'ask', history: [{ event: 'asked', cause: '', at: 1 }] };
		connect([request('task', 'accepted'), question, request('decision', 'uncertain'), request('missing', 'open', 0, 'c')],
			[agent('a'), agent('b', '/p', 'blocked'), agent('c', '/p', 'gone')]);
		// A stopped, B blocked, C gone, and one decision. The question becomes overdue at ten minutes.
		assert.deepStrictEqual(navigationCounts(model, goals, 600_999), { tasks: 3, decisions: 1, monitor: 4 });
		assert.deepStrictEqual(navigationCounts(model, goals, 601_000), { tasks: 3, decisions: 1, monitor: 5 });
		connect([], [agent('b')]);
		assert.deepStrictEqual(navigationCounts(model, goals, 602_000), { tasks: 0, decisions: 0, monitor: 0 });
	});

	test('takes what needs the person from states alone', async () => {
		const { model, connect } = create(async () => ({ messages: [], more: false }));
		await timeout(0);
		connect([request('1', 'uncertain'), request('2', 'open'), request('3', 'escalated', 2), request('4', 'pending')]);
		assert.deepStrictEqual([model.needsYou.map(r => r.id), model.open.map(r => r.id)], [['1', '3'], ['2', '4']]);
		assert.deepStrictEqual(new Set([request('', 'uncertain'), request('', 'escalated', 2), request('', 'escalated')].map(whyStopped)).size, 3);
		assert.deepStrictEqual(new Set([null, 'undelivered', 'not_accepted', 'unresolved', 'time_unknown'].map(why => whyStopped({ ...request('', 'uncertain'), why }))).size, 5);
	});

	test('an interrupted question explains the conversation change while a task warns about earlier work', () => {
		const task = request('r', 'uncertain', 0, 'architect');
		assert.strictEqual(whyStopped({ ...task, kind: 'ask' }), 'Architect switched conversations before answering.');
		assert.match(whyStopped(task), /Some changes may already have been made/);
	});

	test('retry asks for a check before further task work and only a reply for questions', () => {
		const task = request('r', 'uncertain', 0, 'architect');
		assert.deepStrictEqual([task, { ...task, kind: 'ask' }, { ...task, state: 'escalated' }].map(retryDescription), [
			'Ask Architect to check what changed and continue only if needed.',
			'Ask Architect the same question again.',
			'Architect gets it again.',
		]);
	});

	test('a decision names the attempt and the findings that were shown', () => {
		const first = request('r', 'uncertain'), finding = { attempt: 2, found: 'not_done', note: 'No file.', at: 1 };
		assert.deepStrictEqual([first, { ...first, attempt: 2 }, { ...first, findings_total: 1 }, { ...first, attempt: 2, findings_total: 3 }].map(decisionArguments), ['r', 'r 2', 'r 1 1', 'r 2 3']);
		assert.deepStrictEqual([whatWasFound(first), whatWasFound({ ...first, checked: 'asked' }).length], [[], 1]);
		assert.deepStrictEqual(whatWasFound({ ...first, findings: [finding, { ...finding, attempt: 1, found: 'unclear' }] }), [{ summary: 'B (attempt 2) looked and says that it was not done:', note: 'No file.' }, { summary: 'B looked and cannot tell:', note: 'No file.' }]);
	});

	test('two windows show the agents, requests and conversations of their own projects', async () => {
		const agents = [agent('a'), agent('b'), agent('c', '/q'), agent('d', '/q')];
		const requests = [request('r1', 'open'), { ...request('r2', 'escalated', 0, 'd'), from: 'c' }];
		const pages = [
			{ messages: [message(3, 'x'), message(4, 'y')], more: true },
			{ messages: [message(1, 'x'), { ...message(2, 'z'), from: 'c', to: ['d'] }], more: false },
		];
		const seen = [];
		for (const folder of ['/p', '/q', '/other']) {
			const { model, connect } = create(async before => pages[before === undefined ? 0 : 1], folder);
			await timeout(0);
			connect(requests, agents);
			await timeout(0);
			await timeout(0);
			seen.push([model.state.agents.map(({ name }) => name), model.open.map(({ id }) => id), model.needsYou.map(({ id }) => id), model.threads.map(({ id }) => id), model.allAgents.length]);
		}
		// The conversation of /q is on the second page, and found there.
		assert.deepStrictEqual(seen, [[['a', 'b'], ['r1'], [], ['y', 'x'], 4], [['c', 'd'], [], ['r2'], ['z'], 4], [[], [], [], [], 4]]);
	});

	test('an agent that was removed stays away until it runs again, and what needs the person stays', async () => {
		const none = async () => ({ messages: [], more: false });
		const { model, connect, sessions } = create(none);
		const names = (of = model) => of.state.agents.map(({ name }) => name);
		await timeout(0);
		const requests = [request('r1', 'uncertain')];
		connect(requests);
		model.remove('b');
		const running = names();
		connect(requests, [agent('a'), agent('b', '/p', 'gone')]);
		const gone = [names(), model.needsYou.map(({ id }) => id), model.allAgents.length];
		// The window is opened again.
		const again = create(none, '/p', sessions);
		await timeout(0);
		again.connect(requests, [agent('a'), agent('b', '/p', 'gone')]);
		const later = names(again.model);
		again.connect(requests);
		const started = names(again.model);
		again.connect(requests, [agent('a'), agent('b', '/p', 'gone')]);
		assert.deepStrictEqual([running, gone, later, started, names(again.model)], [['a', 'b'], [['a'], ['r1'], 2], ['a'], ['a', 'b'], ['a', 'b']]);
	});

	test('another session begins empty, and a late answer for the one before is not shown in it', async () => {
		let answer!: (page: IEmPage) => void;
		const { model, connect, sessions } = create(() => new Promise<IEmPage>(resolve => answer = resolve));
		await timeout(0);
		connect([request('r1', 'uncertain')], [agent('a'), agent('b', '/p', 'gone')]);
		const before = [model.state.agents.length, model.needsYou.length, sessions.running];
		const late = answer;
		sessions.id = 'bbbb';
		sessions.changed.fire();
		const after = [model.state.agents.length, model.needsYou.length];
		await timeout(0);
		late({ messages: [message(1, 'x')], more: false });
		connect([], [agent('a')]);
		await timeout(0);
		answer({ messages: [message(1, 'y')], more: false });
		await timeout(0);
		assert.deepStrictEqual([before, after, model.threads.map(({ id }) => id)], [[2, 1, ['a']], [0, 0], ['y']]);
		sessions.changed.dispose();
	});

	test('shows every kind of part as text', () => {
		assert.strictEqual(plainText([{ type: 'text', text: '<b>x</b>' }, { type: 'file', path: 'a.rs', lines: '1-2' }, { type: 'url', url: 'https://example.com' }, { type: 'data', data: { a: 1 } }]),
			'<b>x</b>\nFile: a.rs:1-2\nLink: https://example.com\n{"a":1}');
		assert.strictEqual(firstLine([{ type: 'text', text: '\n first \nsecond' }]), 'first');
	});

	test('names each supported host and falls back to the raw id', () => {
		assert.deepStrictEqual(['claude', 'codex', 'agy', 'pi', 'other'].map(hostLabel), ['Claude Code', 'Codex', 'Antigravity', 'Pi', 'other']);
	});
});
