/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import { parseDraft } from '../../browser/sendMessage.js';
import * as assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IEmAgent } from '../../../../../platform/elasticMessage/common/elasticMessage.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { freeName, nameFrom, nameProblem, projectOf } from '../../browser/agentNames.js';
import { createCheckout, needsStopWarning, startArguments } from '../../browser/agentTerminals.js';

suite('Agent terminals', () => {
	test('shutdown checks live child commands against the original launcher PID', () => {
		const idle = { name: 'dev', project: '/shop', state: 'idle', host: 'claude', pid: 42 };
		const sample = { pid: 42, commands: [{ pid: 47, program: 'node', seconds: 1, cpu: 0, memory: 10 }] };
		assert.ok(needsStopWarning(idle, sample));
		assert.ok(!needsStopWarning(idle, { ...sample, pid: 43 }));
		assert.ok(!needsStopWarning(idle, { ...sample, commands: [] }));
		assert.ok(!needsStopWarning({ ...idle, state: 'gone' }, sample));
		assert.ok(needsStopWarning({ ...idle, state: 'working' }));
		assert.ok(needsStopWarning({ ...idle, state: 'blocked' }));
	});

	test('rejects option-shaped names before launching an agent', () => {
		assert.throws(() => startArguments('/tmp/session', 'claude', '--resume', []));
		assert.throws(() => startArguments('/tmp/session', 'pi', 'tester', ['--']));
	});

	test('resolves explicit messages without guessing a provider or a stopped agent', () => {
		const agents = ['codex-1', 'codex-2'].map(name => ({ name, host: 'codex', state: 'idle', project: '/test' }));
		for (const kind of ['ask', 'tell', 'task']) {
			assert.deepStrictEqual(parseDraft('/' + kind + ' codex-1 hello', agents), { kind, to: 'codex-1', text: 'hello' });
		}
		assert.strictEqual(typeof parseDraft('@codex hello', agents), 'string');
		agents[0].state = 'gone';
		assert.deepStrictEqual(parseDraft('@codex hello', agents), { kind: 'ask', to: 'codex-2', text: 'hello' });
		assert.strictEqual(typeof parseDraft('/task codex-1 work', agents), 'string');
		assert.strictEqual(typeof parseDraft('/task codex-2', agents), 'string');
	});


	ensureNoDisposablesAreLeakedInTestSuite();

	test('a submitted name resumes only its own isolated checkout', () => {
		const a = { name: 'builder', folder: 'file:///repo', host: 'codex', tasksFrom: [], isolated: true };
		assert.strictEqual(createCheckout(a, [a]), false);
		assert.strictEqual(createCheckout(a, [{ ...a, name: 'other' }]), true);
		for (const host of ['claude', 'codex', 'agy', 'pi']) {
			const shared = { ...a, host, isolated: false };
			const isolated = { ...a, host };
			assert.throws(() => createCheckout(isolated, [shared]));
			assert.throws(() => createCheckout(isolated, [{ ...shared, isolated: undefined }]));
			assert.throws(() => createCheckout(shared, [isolated]));
			assert.strictEqual(createCheckout(shared, [shared]), true);
			assert.strictEqual(createCheckout(isolated, [isolated]), false);
		}
		assert.throws(() => createCheckout({ ...a, folder: 'file:///other' }, [a]));
		assert.throws(() => createCheckout({ ...a, isolated: false }, [a]));
		assert.throws(() => createCheckout({ ...a, host: 'pi' }, [a]));
	});

	const agent = (name: string, state = 'idle', project = '/work/shop'): IEmAgent => ({ name, host: 'claude', state, project });

	test('Reach is a launcher option before checkout and model arguments', () => {
		const reach = { via: 'sona', target: 'aaaa/dev' };
		const model = ['--config', '/path with spaces/model.json'];
		const codex = startArguments('/s', 'codex', 'dev', ['reviewer'], '/work/tree', undefined, reach);
		assert.deepStrictEqual(codex.slice(-7), ['--tasks-from', 'reviewer', '--reach', JSON.stringify(reach), '--resume-or-new', '--worktree', '/work/tree']);
		for (const host of ['claude', 'agy', 'pi']) {
			assert.deepStrictEqual(startArguments('/s', host, 'dev', [], '/work/other tree').slice(-3), ['--resume-or-new', '--worktree', '/work/other tree']);
		}
		for (const host of ['model', 'server', 'other']) {
			assert.throws(() => startArguments('/s', host, 'dev', [], '/work/tree'));
		}
		const server = startArguments('/s', 'server', 'dev', [], undefined, model, reach);
		assert.deepStrictEqual(server.slice(-6), ['--reach', JSON.stringify(reach), '--resume-or-new', '--', ...model]);
	});

	test('starts an agent with a command that can be repeated', () => {
		assert.deepStrictEqual(startArguments('/s/aaaa', 'claude', 'reviewer', []), ['--home', '/s/aaaa', 'run', 'claude', '--name', 'reviewer', '--brief', '/s/aaaa/briefs/reviewer', '--resume-or-new']);
		assert.deepStrictEqual(startArguments('/s/aaaa', 'codex', 'tester', ['a', 'b']), ['--home', '/s/aaaa', 'run', 'codex', '--name', 'tester', '--brief', '/s/aaaa/briefs/tester', '--tasks-from', 'a,b', '--resume-or-new']);
		assert.deepStrictEqual(startArguments('/s/aaaa', 'agy', 'agy-1', []), ['--home', '/s/aaaa', 'run', 'agy', '--name', 'agy-1', '--brief', '/s/aaaa/briefs/agy-1', '--resume-or-new']);
		assert.deepStrictEqual(startArguments('/s/aaaa', 'pi', 'pi-1', ['agy-1']), ['--home', '/s/aaaa', 'run', 'pi', '--name', 'pi-1', '--brief', '/s/aaaa/briefs/pi-1', '--tasks-from', 'agy-1', '--resume-or-new']);
		const model = ['--config', '/path with spaces/model.json'];
		for (const host of ['model', 'server']) {
			assert.deepStrictEqual(startArguments('/s', host, 'agent', [], undefined, model).slice(-3), ['--', ...model]);
		}
		assert.deepStrictEqual(startArguments('/s', 'pi', 'agent', [], undefined, model), startArguments('/s', 'pi', 'agent', []));
	});

	test('proposes names that nobody has, also not an agent that has ended', () => {
		assert.deepStrictEqual([
			freeName('claude', [agent('claude-1', 'gone'), agent('claude-2')]),
			freeName('agy', [agent('agy-1')]),
			freeName('pi', []),
		], ['claude-3', 'agy-2', 'pi-1']);
	});

	test('takes only names that the engine takes and that are not running', () => {
		const agents = [agent('reviewer'), agent('tester', 'gone')];
		assert.deepStrictEqual(['a-1', 'tester'].map(name => nameProblem(name, agents)), [undefined, undefined]);
		for (const name of ['', 'Reviewer', '1a', 'a b', '--help', 'user', 'broker', 'reviewer', 'a'.repeat(33)]) {
			assert.ok(nameProblem(name, agents), name);
		}
	});

	test('makes a name for the engine from what a person types', () => {
		assert.deepStrictEqual(['Architect', 'Code Reviewer', '2 fast!', 'a'.repeat(40), '--help', '!'].map(nameFrom), ['architect', 'code-reviewer', 'fast', 'a'.repeat(32), 'help', '']);
	});

	test('knows the project of a folder as the engine does', async () => {
		const git = new Set(['/work/shop/.git']);
		const fileService = new class extends mock<IFileService>() {
			override async realpath(folder: URI) { return folder.path === '/link' ? URI.file('/work/shop/app') : folder; }
			override async exists(file: URI) { return git.has(file.path); }
		};
		assert.deepStrictEqual(await Promise.all(['/work/shop', '/work/shop/app', '/link', '/work/shop2', '/work'].map(folder => projectOf(fileService, URI.file(folder)))),
			['/work/shop', '/work/shop', '/work/shop', '/work/shop2', '/work'].map(path => URI.file(path).fsPath));
	});
});
