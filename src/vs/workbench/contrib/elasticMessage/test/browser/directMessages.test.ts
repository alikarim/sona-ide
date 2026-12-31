// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import * as assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ClientCommand, ClientResult, ReceiptQuery } from '../../../../../platform/elasticMessage/common/clientAccess.js';
import { IElasticMessageService, IEmMessage, IEmRequest, IEmState } from '../../../../../platform/elasticMessage/common/elasticMessage.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { testWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { IWorkspaceTrustManagementService } from '../../../../../platform/workspace/common/workspaceTrust.js';
import { IHostService } from '../../../../services/host/browser/host.js';
import { TestContextService } from '../../../../test/common/workbenchTestServices.js';
import { IAgentSessions } from '../../browser/agentSessions.js';
import { DirectMessages, directHistory, directQuestions, Room, RoomState } from '../../browser/directMessages.js';
import { IElasticMessageModel, needsPerson } from '../../browser/elasticMessageModel.js';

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

	async function setupChat(storage = store.add(new InMemoryStorageService()), connected = true) {
		const checks: ReceiptQuery[] = [];
		const receipt = new DeferredPromise<ClientResult>();
		const started = new DeferredPromise<void>();
		const calls: ClientCommand[] = [];
		const sent = new DeferredPromise<ClientResult>();
		const engine = new class extends mock<IElasticMessageService>() {
			override async clientAccess(session: string, folder: string, name: string, command: ClientCommand): Promise<ClientResult> {
				assert.strictEqual(session, room.session);
				if (command.kind === 'status') { return { ...scope, name, state: 'open', ticket: 'ticket' }; }
				if (command.kind === 'receipt') { checks.push(command); return receipt.p; }
				calls.push(command);
				started.complete();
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
			override state: IEmState = { connected, agents: [
				{ name: 'alpha', project: '/p', state: 'idle', host: 'claude' },
				{ name: 'beta', project: '/q', state: 'gone', host: '' }
			], requests: [request('sona', 'alpha')] };
			override get open() { return this.state.requests.filter(q => !needsPerson(q)); }
			override get needsYou() { return this.state.requests.filter(needsPerson); }
			override get allAgents() { return this.state.agents; }
			override hasOlder = false;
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
		return { chat, calls, sent, storage, sessions, model, changed, trust, checks, receipt, started };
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
		const { chat, calls, sent, started } = await setupChat();
		const id = chat.state(room).draft.id;
		const first = chat.send(room);
		await chat.send(room);
		chat.edit(room, { text: 'change in flight' });
		assert.strictEqual(chat.state(room).draft.text, 'A question');
		await started.p;
		assert.deepStrictEqual(calls, [{ kind: 'send', ticket: 'ticket', message: 'ask', to: 'alpha', id, text: 'A question', replyTo: undefined }]);
		await sent.complete({ ...scope, state: 'sent', id: message(1).id, repeat: true, note: '' });
		await first;
		assert.ok(chat.state(room).feedback.includes(message(1).id));
		assert.strictEqual(chat.state(room).draft.text, '');
		assert.notStrictEqual(chat.state(room).draft.id, id);
	});

	test('an ambiguous receipt survives reload and blocks replay', async () => {
		const { chat, sent, calls, storage, receipt } = await setupChat();
		const id = chat.state(room).draft.id;
		const first = chat.send(room);
		assert.strictEqual(new RoomState(room, storage).pending?.id, id);
		await receipt.complete({ ...scope, state: 'unsupported', reason: 'Legacy' });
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

	function recorded(id: string, kind = 'ask', text = 'A question'): IEmMessage {
		return { ...message(3, 'sona', ['alpha']), id, kind, parts: [{ type: 'text', text }] };
	}

	test('a lost acknowledgement confirms an exact send or the broker alias, even outside the loaded page', async () => {
		for (const kind of ['ask', 'inform'] as const) {
			const { chat, sent, calls, receipt, checks, model, changed } = await setupChat();
			chat.edit(room, { kind, reply: message(1).id });
			const state = chat.state(room);
			const id = state.draft.id;
			const original = kind === 'ask' ? message(4).id : id;
			const underway = chat.send(room);
			model.threads[0].messages = Array.from({ length: 200 }, (_, i) => message(i + 226));
			model.hasOlder = true;
			changed.fire();
			await receipt.complete({ ...scope, state: 'stored', id, message: { ...recorded(original, kind), reply_to: message(1).id } });
			await sent.complete({ ...scope, state: 'uncertain', id });
			await underway;
			assert.strictEqual(state.pending, undefined);
			assert.strictEqual(state.draft.text, '');
			assert.notStrictEqual(state.draft.id, id);
			assert.strictEqual(state.feedback, kind === 'ask' ? 'Already asked · ' + original : 'Confirmed in history');
			assert.deepStrictEqual(checks.map(q => q.id), [id]);
			assert.strictEqual(calls.length, 1);
		}
	});

	test('an unsettled socket stays locked and only the lookup is retried', async () => {
		const { chat, calls, sent, receipt, checks } = await setupChat();
		const state = chat.state(room);
		const id = state.draft.id;
		const first = chat.send(room);
		await sent.complete({ ...scope, state: 'uncertain', id });
		await receipt.complete({ ...scope, state: 'unsettled', id });
		await first;
		assert.strictEqual(checks.length, 4);
		assert.strictEqual(state.pending?.id, id);
		await chat.send(room);
		assert.strictEqual(calls.length, 1);
	}).timeout(10000);

	test('a definite absence preserves the exact editable draft and only a manual retry sends', async () => {
		const { chat, sent, calls, receipt } = await setupChat();
		const state = chat.state(room);
		const draft = state.draft;
		await receipt.complete({ ...scope, state: 'absent', id: draft.id });
		const send = chat.send(room);
		await sent.error(new Error('IPC response lost'));
		await send;
		assert.strictEqual(state.pending, undefined);
		assert.strictEqual(state.draft, draft);
		assert.strictEqual(calls.length, 1);
		await chat.send(room);
		assert.strictEqual(calls.length, 2);
		assert.deepStrictEqual(calls[0], calls[1]);
	});

	test('reload automatically settles saved intents on reconnect, without relying on an older page', async () => {
		for (const stored of [true, false]) {
			const { chat, storage } = await setupChat();
			const state = chat.state(room);
			const id = state.draft.id;
			state.pending = { id };
			state.save();
			chat.dispose();
			const next = await setupChat(storage, false);
			const recovered = next.chat.state(room);
			assert.strictEqual(recovered.pending?.id, id);
			await next.receipt.complete(stored ? { ...scope, state: 'stored', id, message: recorded(id) } : { ...scope, state: 'absent', id });
			assert.strictEqual(next.checks.length, 0);
			const done = Event.toPromise(Event.filter(next.chat.onDidChange, () => !recovered.pending));
			next.model.state = { ...next.model.state, connected: true };
			next.changed.fire();
			await done;
			assert.strictEqual(next.checks.length, 1);
			assert.strictEqual(next.calls.length, 0);
			assert.strictEqual(recovered.draft.text, stored ? '' : 'A question');
			assert.strictEqual(recovered.draft.id === id, !stored);
			assert.strictEqual(new RoomState(room, storage).pending, undefined);
		}
	});

	test('same text, wrong parent, recipient or room, and a mismatched receipt cannot clear a draft', async () => {
		for (const issue of ['parent', 'agent', 'project', 'id', 'content']) {
			const { chat, model, changed, sent, receipt } = await setupChat();
			const state = chat.state(room);
			const { id } = state.draft;
			const other = recorded(message(4).id);
			model.threads[0].messages.push(other);
			changed.fire();
			const actual = { ...recorded(id), ...issue === 'parent' ? { reply_to: other.id } :
				issue === 'agent' ? { to: ['beta'] } : issue === 'content' ? { parts: other.parts.concat(other.parts) } : {} };
			await receipt.complete({ ...scope, project: issue === 'project' ? '/q' : '/p', state: 'stored', id: issue === 'id' ? other.id : id, message: actual });
			await sent.complete({ ...scope, state: 'uncertain', id });
			await chat.send(room);
			assert.strictEqual(state.pending?.id, id);
			assert.strictEqual(state.draft.text, 'A question');
			model.threads[0].messages.push(recorded(id));
			changed.fire();
			assert.strictEqual(state.pending, undefined);
			assert.strictEqual(state.feedback, 'Confirmed in history');
		}
	});

	test('a late lookup cannot clear a replacement draft or a different session', async () => {
		for (const switchSession of [false, true]) {
			const { chat, sent, sessions, receipt, started } = await setupChat();
			const state = chat.state(room);
			const { id } = state.draft;
			const sending = chat.send(room);
			await started.p;
			const lost = Event.toPromise(Event.filter(chat.onDidChange, () => !state.sending));
			await sent.complete({ ...scope, state: 'uncertain', id });
			await lost;
			if (switchSession) { sessions.id = 'elsewhere'; }
			else { chat.clearUncertain(room, id); chat.edit(room, { text: 'replacement' }); }
			await receipt.complete({ ...scope, state: 'stored', id, message: recorded(id) });
			await sending;
			assert.strictEqual(state.draft.text, switchSession ? 'A question' : 'replacement');
			assert.strictEqual(!!state.pending, switchSession);
		}
	});

	test('uncertain cancellation distinguishes committed, otherwise closed, and still open, preserving the unsent draft', async () => {
		for (const status of ['cancelled', 'closed', 'open', 'needsYou'] as const) {
			const { chat, sent, calls, started, receipt, checks } = await setupChat();
			const state = chat.state(room);
			const draft = state.draft;
			const cancel = message(1).id;
			const action = chat.send(room, cancel);
			await started.p;
			const id = state.pending!.id;
			await receipt.complete(status === 'cancelled' ? {
				...scope, state: 'stored', id, message: { ...recorded(id, 'cancel', 'Question cancelled.'), reply_to: cancel }
			} : { ...scope, state: 'absent', id, question: status });
			await sent.complete({ ...scope, state: 'uncertain', id });
			await action;
			assert.strictEqual(state.pending, undefined);
			assert.strictEqual(state.draft, draft);
			assert.strictEqual(state.feedback, {
				cancelled: 'Question cancelled', closed: 'Question already closed',
				open: 'Question still open at last check · cancellation not sent', needsYou: 'Question needs your decision · see Needs You'
			}[status]);
			assert.deepStrictEqual(checks, [{ kind: 'receipt', id, cancel }]);
			assert.strictEqual(calls.length, 1);
		}
	});

	test('a conversation change during a lost cancellation leaves the question with the operator and releases the draft only on absence', async () => {
		const { chat, sent, calls, started, receipt, model, changed, storage } = await setupChat();
		const state = chat.state(room);
		const draft = state.draft;
		const question = { ...model.state.requests[0], state: 'uncertain' };
		const action = chat.send(room, question.id);
		await started.p;
		const id = state.pending!.id;
		const lost = Event.toPromise(Event.filter(chat.onDidChange, () => !state.sending));
		await sent.complete({ ...scope, state: 'uncertain', id });
		await lost;
		model.state = { ...model.state, requests: [question] };
		changed.fire();
		assert.deepStrictEqual(chat.questions(room), []);
		assert.deepStrictEqual(chat.decisions(room), [question]);
		assert.strictEqual(state.pending?.id, id);
		await receipt.complete({ ...scope, state: 'absent', id, question: 'needsYou' });
		await action;
		assert.strictEqual(state.pending, undefined);
		assert.strictEqual(state.feedback, 'Question needs your decision · see Needs You');
		assert.deepStrictEqual(chat.decisions(room), [question]);
		const restored = new RoomState(room, storage);
		assert.strictEqual(restored.pending, undefined);
		assert.deepStrictEqual(restored.draft, draft);
		assert.strictEqual(calls.length, 1);
	});

	test('only a scoped broker receipt for the same cancellation can confirm a different ID', async () => {
		const { chat, sent, calls, started, receipt, checks, storage } = await setupChat();
		const state = chat.state(room);
		const draft = state.draft;
		const cancel = message(1).id;
		const original = { ...recorded(message(4).id, 'cancel', 'Question cancelled.'), reply_to: cancel };
		const action = chat.send(room, cancel);
		await started.p;
		const id = state.pending!.id;
		const saved = new RoomState(room, storage);
		assert.ok(!saved.confirm(original));
		for (const change of [{ from: 'other' }, { to: ['beta'] }, { kind: 'ask' }, { reply_to: message(2).id }, { parts: recorded(id).parts }]) {
			assert.ok(!saved.confirm({ ...original, ...change }, true));
		}
		await receipt.complete({ ...scope, state: 'stored', id, message: original });
		await sent.complete({ ...scope, state: 'uncertain', id });
		await action;
		assert.strictEqual(state.pending, undefined);
		assert.strictEqual(state.feedback, 'Question cancelled');
		assert.strictEqual(state.draft, draft);
		assert.strictEqual(new RoomState(room, storage).pending, undefined);
		assert.deepStrictEqual(checks, [{ kind: 'receipt', id, cancel }]);
		assert.strictEqual(calls.length, 1);
	});

	test('the same question moves between pending and Needs You without offering both actions', async () => {
		const { chat, model, changed, calls, sent } = await setupChat();
		const ask = model.state.requests[0];
		assert.deepStrictEqual(chat.questions(room), [ask]);
		const escalated = { ...ask, state: 'escalated' };
		model.state = { ...model.state, requests: [escalated, { ...escalated, to: 'beta' }, { ...escalated, from: 'other' }] };
		changed.fire();
		assert.deepStrictEqual(chat.questions(room), []);
		assert.deepStrictEqual(chat.decisions(room), [escalated]);
		await sent.complete({ ...scope, state: 'refused', reason: 'unexpected cancellation' });
		await chat.send(room, ask.id);
		assert.strictEqual(calls.length, 0);
		model.state = { ...model.state, requests: [{ ...ask, attempt: 2 }] };
		changed.fire();
		assert.deepStrictEqual(chat.decisions(room), []);
		assert.deepStrictEqual(chat.questions(room).map(q => q.id), [ask.id]);
		model.state = { ...model.state, requests: [] };
		changed.fire();
		assert.deepStrictEqual(chat.questions(room), []);
		assert.deepStrictEqual(chat.decisions(room), []);
	});

	test('a question escalating while the draft is being saved cannot be cancelled by a stale click', async () => {
		const { chat, model, changed, calls, sent } = await setupChat();
		const ask = model.state.requests[0];
		await sent.complete({ ...scope, state: 'refused', reason: 'unexpected cancellation' });
		const action = chat.send(room, ask.id);
		assert.ok(chat.state(room).sending);
		model.state = { ...model.state, requests: [{ ...ask, state: 'escalated' }] };
		changed.fire();
		await action;
		assert.strictEqual(calls.length, 0);
		assert.strictEqual(chat.state(room).pending, undefined);
		assert.strictEqual(chat.state(room).draft.text, 'A question');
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
		const { chat, calls, sent, started } = await setupChat();
		const draft = chat.state(room).draft;
		await chat.send(room, message(2).id);
		assert.strictEqual(calls.length, 0);
		const cancel = chat.send(room, message(1).id);
		await started.p;
		const command = calls.at(0);
		assert.ok(command?.kind === 'send' && command.message === 'cancel' && command.replyTo === message(1).id);
		await sent.complete({ ...scope, state: 'sent', id: command.id, repeat: false, note: '' });
		await cancel;
		assert.strictEqual(chat.state(room).draft, draft);
	});
});
