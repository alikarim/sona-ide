// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import * as assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ClientCommand, ClientResult } from '../../../../../platform/elasticMessage/common/clientAccess.js';
import { IElasticMessageService, IEmMessage, IEmRequest, IEmState } from '../../../../../platform/elasticMessage/common/elasticMessage.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { testWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { TestContextService } from '../../../../test/common/workbenchTestServices.js';
import { IAgentSessions } from '../../browser/agentSessions.js';
import { DirectMessages, directHistory, directQuestions, Room, RoomState } from '../../browser/directMessages.js';
import { IElasticMessageModel } from '../../browser/elasticMessageModel.js';

const room: Room = { session: 'aaaa', project: '/p', name: 'sona', agent: 'alpha' };
const scope = { project: '/p', name: 'sona', pid: 24 };
const message = (seq: number, from = 'alpha', to = ['sona'], parent?: string): IEmMessage => ({
	id: 'msg_000000000' + seq, seq, from, to, kind: 'inform', reply_to: parent, thread: 'same', created_at: '', parts: []
});
const request = (from: string, to: string, kind = 'ask'): IEmRequest => ({
	id: 'msg_0000000001', from, to, kind, state: 'open', parts: [], thread: 'same', attempt: 1,
	history: [], reminders: 0, why: null, checked: null, findings: [], findings_total: 0, waits_for: null
});

suite('Direct messages', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('only exact direct pairs and notices on their own messages survive a shared thread', () => {
		const own = message(2, 'sona', ['alpha']);
		const other = message(4, 'sona', ['beta']);
		const history = directHistory(room, [message(7, 'broker', ['sona'], other.id), own,
			message(3, 'alpha', ['sona', 'other']), other, message(1), message(5, 'beta'), message(6, 'broker', ['sona'], own.id)]);
		assert.deepStrictEqual(history.map(m => m.seq), [1, 2, 6]);
		const ask = request('sona', 'alpha');
		assert.deepStrictEqual(directQuestions(room, [ask, request('other', 'alpha'), request('sona', 'beta'), request('sona', 'alpha', 'task')]), [ask]);
	});

	test('one local draft and stable ID per session, canonical project, participant and worker', () => {
		const storage = store.add(new InMemoryStorageService());
		const original = new RoomState(room, storage);
		original.draft = { ...original.draft, text: 'Line one\nLine two', kind: 'inform', reply: message(1).id };
		original.save();
		assert.deepStrictEqual(new RoomState(room, storage).draft, original.draft);
		for (const change of [{ session: 'bbbb' }, { project: '/q' }, { name: 'operator' }, { agent: 'beta' }]) {
			const other = new RoomState({ ...room, ...change }, storage);
			assert.strictEqual(other.draft.text, '');
			assert.notStrictEqual(other.draft.id, original.draft.id);
		}
	});

	test('a later visible message cannot mark earlier rows or unloaded pages as read', () => {
		const storage = store.add(new InMemoryStorageService());
		const state = new RoomState(room, storage);
		const older = message(1), recent = message(9);
		assert.ok(state.read([9, 1], [recent], true));
		assert.ok(state.unread(1));
		const next = new RoomState(room, storage);
		assert.ok(!next.unread(9) && next.unread(1));
		assert.ok(next.read([1], [older, recent], false));
		assert.ok(!next.unread(1) && !next.unread(9) && next.unread(10));
	});

	async function setupChat() {
		const storage = store.add(new InMemoryStorageService());
		const calls: ClientCommand[] = [];
		const sent = new DeferredPromise<ClientResult>();
		const engine = new class extends mock<IElasticMessageService>() {
			override async clientAccess(session: string, folder: string, name: string, command: ClientCommand): Promise<ClientResult> {
				assert.strictEqual(session, room.session);
				if (command.kind === 'status') { return { ...scope, name, state: 'open', ticket: 'ticket' }; }
				calls.push(command);
				return sent.p;
			}
		};
		const sessions = new class extends mock<IAgentSessions>() {
			override id = room.session;
			override ready = Promise.resolve();
			override onDidChange = Event.None;
		};
		const changed = store.add(new Emitter<void>());
		const model = new class extends mock<IElasticMessageModel>() {
			override onDidChange = changed.event;
			override state: IEmState = { connected: true, agents: [
				{ name: 'alpha', project: '/p', state: 'idle', host: 'claude' },
				{ name: 'beta', project: '/q', state: 'gone', host: '' }
			], requests: [request('sona', 'alpha')] };
			override get allAgents() { return this.state.agents; }
			override threads = [{ id: 'same', partial: false, messages: [message(1), message(2, 'beta')] }];
		};
		const trust = new class extends mock<IWorkspaceTrustManagementService>() {
			trusted = true;
			override isWorkspaceTrusted() { return this.trusted; }
			override onDidChangeTrust = Event.None;
		};
		const host = new class extends mock<IHostService>() { override onDidChangeFocus = Event.None; };
		const chat = store.add(new DirectMessages(model, sessions, engine, new TestContextService(testWorkspace(URI.file('/p/sub'))), trust, storage, host));
		await chat.ready;
		chat.edit(room, { text: 'A question' });
		return { chat, calls, sent, storage, sessions, model, changed, trust };
	}

	test('canonical worker binding, session, collision and trust are checked at use', async () => {
		const { chat, calls, model, sessions, changed, trust } = await setupChat();
		assert.deepStrictEqual(chat.agents(chat.projects[0]).map(a => a.name), ['alpha']);
		assert.deepStrictEqual(chat.thread(room).map(m => m.seq), [1]);
		assert.deepStrictEqual(chat.thread({ ...room, agent: 'beta' }), []);
		await chat.send({ ...room, agent: 'beta' });
		trust.trusted = false;
		await chat.send(room);
		trust.trusted = true;
		const before = model.state;
		model.state = { ...before, agents: [...before.agents, { name: 'sona', project: '/q', state: 'gone', host: '' }] };
		changed.fire();
		assert.deepStrictEqual(chat.thread(room), []);
		await chat.send(room);
		model.state = before;
		sessions.id = 'bbbb';
		await chat.send(room);
		assert.deepStrictEqual(chat.thread(room), []);
		assert.strictEqual(calls.length, 0);
	});

	test('a second surface cannot submit twice and a repeat reports the original question ID', async () => {
		const { chat, calls, sent } = await setupChat();
		const id = chat.state(room).draft.id;
		const first = chat.send(room);
		await chat.send(room);
		chat.edit(room, { text: 'change in flight' });
		assert.strictEqual(chat.state(room).draft.text, 'A question');
		assert.deepStrictEqual(calls, [{ kind: 'send', ticket: 'ticket', message: 'ask', to: 'alpha', id, text: 'A question', replyTo: undefined }]);
		await sent.complete({ ...scope, state: 'sent', id: message(1).id, repeat: true, note: '' });
		await first;
		assert.ok(chat.state(room).feedback.includes(message(1).id));
		assert.strictEqual(chat.state(room).draft.text, '');
		assert.notStrictEqual(chat.state(room).draft.id, id);
	});

	test('an ambiguous receipt survives reload and blocks replay', async () => {
		const { chat, sent, calls, storage } = await setupChat();
		const id = chat.state(room).draft.id;
		const first = chat.send(room);
		assert.strictEqual(new RoomState(room, storage).pending?.id, id);
		await sent.complete({ ...scope, state: 'uncertain', id });
		await first;
		await chat.send(room);
		assert.strictEqual(calls.length, 1);
		const recovered = new RoomState(room, storage);
		assert.strictEqual(recovered.draft.text, 'A question');
		assert.strictEqual(recovered.pending?.id, id);
		chat.clearUncertain(room, 'wrong');
		assert.ok(chat.state(room).pending);
		chat.clearUncertain(room, id);
		assert.ok(!chat.state(room).pending);
	});

	test('a definite refusal preserves the editable draft', async () => {
		const { chat, sent } = await setupChat();
		await sent.complete({ ...scope, state: 'refused', reason: 'question limit' });
		await chat.send(room);
		assert.strictEqual(chat.state(room).feedback, 'question limit');
		assert.strictEqual(chat.state(room).draft.text, 'A question');
		assert.strictEqual(chat.state(room).pending, undefined);
	});

	test('cancel can target only this open question and preserves another draft', async () => {
		const { chat, calls, sent } = await setupChat();
		const draft = chat.state(room).draft;
		await chat.send(room, message(2).id);
		assert.strictEqual(calls.length, 0);
		const cancel = chat.send(room, message(1).id);
		const command = calls.at(0);
		assert.ok(command?.kind === 'send' && command.message === 'cancel' && command.replyTo === message(1).id);
		await sent.complete({ ...scope, state: 'sent', id: command.id, repeat: false, note: '' });
		await cancel;
		assert.strictEqual(chat.state(room).draft, draft);
	});
});
