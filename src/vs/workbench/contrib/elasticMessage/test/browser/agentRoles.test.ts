/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { AgentRoles, LONGEST_ROLE, roleProblem, STANDARD_ROLES } from '../../browser/agentRoles.js';
import { roleUpdate } from '../../browser/goalFields.js';
import { expandRole, parseContext, projectBlocks, serializeBlocks, suggestBlockKey, validBlockLabel } from '../../browser/roleContext.js';
import { IAgentSessions } from '../../browser/agentSessions.js';

suite('Agent roles', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const file = URI.file('/sona/roles.json');

	test('role refresh uses the assigned ID and only referenced context, preserving the plan and progress', () => {
		const role = { id: 'a', name: 'Author', summary: '', instructions: 'Use {{stack}}.' };
		const given = { roleId: role.id, role: role.name, instructions: 'Use JS.', objective: 'Check', doneWhen: 'Green', remind: true, reminded: true, reached: true, planTask: 3 };
		assert.strictEqual(roleUpdate(given, [role], '## stack\nJS\n## policies\nChanged'), undefined);
		assert.deepStrictEqual(roleUpdate(given, [{ ...role, name: 'Writer' }], '## stack\nTS'), { ...given, role: 'Writer', instructions: 'Use TS.' });
		assert.throws(() => roleUpdate(given, [{ ...role, id: 'b' }], '## stack\nJS'), /removed/);
		assert.throws(() => roleUpdate(given, [{ ...role, instructions: '{{missing}}' }], ''), /missing/);
		assert.strictEqual(given.instructions, 'Use JS.');
	});

	function windows() {
		const files = store.add(new FileService(new NullLogService()));
		store.add(files.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));
		const open = () => store.add(new AgentRoles(new class extends mock<IAgentSessions>() {
			override readonly ready = Promise.resolve();
			override readonly home = URI.file('/sona/sessions/aaaa');
		}, files));
		return { files, open, roles: open() };
	}

	test('expands only the requested project blocks, once, without reinterpreting template text', () => {
		const blocks = projectBlocks('## stack\r\nRust\r\n## policies\nLeave {{stack}} in examples.\n## docs\n# Readme\nMore text');
		assert.strictEqual(expandRole('{{policies}}\n{{docs}}\n{{checks}}', blocks), 'Leave {{stack}} in examples.\n# Readme\nMore text');
		assert.throws(() => expandRole('{{missing}}', blocks), /missing/);
		assert.throws(() => projectBlocks('## stack\nA\n## stack\nB'), /Duplicate/);
		assert.throws(() => projectBlocks('text without heading'), /heading/);
		assert.throws(() => expandRole('{{stack}}{{stack}}', projectBlocks('## stack\n' + 'x'.repeat(6500))), /exceed/);
		for (const role of STANDARD_ROLES) {
			const text = expandRole(role.instructions, blocks);
			assert.ok(text.includes('Rust') && text.includes('## Working method') && !text.includes('undefined'));
		}
	});

	test('project editor preserves existing placeholders and custom sections on save', () => {
		const blocks = projectBlocks('## custom\nShip it.\n## stack\nRust\n### Version\n1.95');
		blocks.set('policies', 'Do not publish.');
		const reloaded = projectBlocks(serializeBlocks(blocks));
		assert.strictEqual(expandRole('{{custom}} / {{stack}} / {{policies}}', reloaded), 'Ship it. / Rust\n### Version\n1.95 / Do not publish.');
		assert.strictEqual(serializeBlocks(projectBlocks('')), '');
		blocks.set('checks', 'Run tests.\n## hidden\nNo');
		assert.throws(() => serializeBlocks(blocks), /subheadings/);
	});

	test('block labels stay out of instructions and survive saves independently of placeholder keys', () => {
		assert.strictEqual(suggestBlockKey('Best Practices'), 'best_practices');
		assert.strictEqual(suggestBlockKey('Déploy / QA'), 'deploy_qa');
		assert.strictEqual(suggestBlockKey('2027 Goals'), 'block_2027_goals');
		assert.strictEqual(suggestBlockKey('A'.repeat(65)).length, 40);
		assert.ok(!validBlockLabel('  ') && !validBlockLabel('name\n## unsafe'));
		const { blocks, labels } = parseContext('## best_practices\nRun tests.');
		assert.strictEqual(labels.size, 0);
		labels.set('best_practices', 'Team | Practices');
		labels.set('stack', 'Technologies');
		const text = serializeBlocks(blocks, labels);
		const saved = parseContext(text);
		assert.deepStrictEqual(saved.labels, labels);
		assert.strictEqual(expandRole('{{best_practices}}', saved.blocks), 'Run tests.');
		assert.throws(() => projectBlocks(text + '\n## best_practices | Other'), /Duplicate/);
		labels.set('stack', 'Oops\n## extra');
		assert.throws(() => serializeBlocks(blocks, labels), /Invalid/);
	});

	test('placeholder descriptions survive saved context and stay out of expanded instructions', () => {
		const { blocks, labels, descriptions } = parseContext('## docs | Guide : A | B\nReview it.');
		descriptions.set('docs', 'Read "this" | before {{stack}} : v2');
		descriptions.set('stack', 'Empty built-in with a description');
		const text = serializeBlocks(blocks, labels, descriptions);
		const saved = parseContext(text);
		assert.deepStrictEqual(saved.labels, labels);
		assert.deepStrictEqual(saved.descriptions, descriptions);
		assert.strictEqual(expandRole('{{docs}}{{stack}}', saved.blocks), 'Review it.');
		assert.strictEqual(serializeBlocks(saved.blocks, saved.labels), '## docs | Guide : A | B\nReview it.');
		for (const invalid of ['x'.repeat(241), 'one\n## two']) {
			descriptions.set('docs', invalid);
			assert.throws(() => serializeBlocks(blocks, labels, descriptions), /description/);
		}
	});

	test('projects share templates but never context, and stale writes fail', async () => {
		const { roles, open } = windows();
		const second = open();
		await roles.saveContext('file:///one', '## stack\nRust', '');
		assert.strictEqual(await second.context('file:///one'), '## stack\nRust');
		assert.strictEqual(await second.context('file:///two'), '');
		await second.saveContext('file:///two', '## stack\nGo', '');
		await assert.rejects(second.saveContext('file:///one', '## stack\nJava', ''), /another window/);
		assert.strictEqual(await roles.context('file:///one'), '## stack\nRust');
		await roles.saveContext('file:///one', '', '## stack\nRust');
		assert.strictEqual(await roles.context('file:///two'), '## stack\nGo');
	});

	test('long role instructions survive save, copy and reopen', async () => {
		const { roles, open } = windows();
		const draft = await roles.create();
		const instructions = 'x'.repeat(LONGEST_ROLE - 4) + ' end';
		await roles.save({ ...draft, instructions });
		const copy = await roles.create((await roles.all()).at(-1));
		assert.strictEqual((await open().all()).find(r => r.id === copy.id)?.instructions, instructions);
	});

	test('the standard roles are complete and have names of their own', () => {
		assert.deepStrictEqual(STANDARD_ROLES.filter(role => roleProblem(role, STANDARD_ROLES) || !role.summary || !role.instructions), []);
	});

	test('a standard role can be changed and restored, and does not leave the list', async () => {
		const { roles, files } = windows();
		const [first] = await roles.all();
		await roles.save({ ...first, instructions: 'Ask me first.' });
		assert.deepStrictEqual((await roles.all()).filter(role => role.changed).map(({ id, instructions, standard }) => [id, instructions, standard]), [[first.id, 'Ask me first.', true]]);
		await roles.remove(first.id);
		assert.deepStrictEqual(await roles.all(), STANDARD_ROLES.map(role => ({ ...role, standard: true, changed: false })));
		await roles.save({ ...first, instructions: 'Ask me first.' });
		await roles.save(first);
		assert.deepStrictEqual(JSON.parse((await files.readFile(file)).value.toString()), { roles: [] }, 'written back by hand it is no longer a changed one');
	});

	test('own roles are created with free names, copied and deleted', async () => {
		const { roles } = windows();
		const names = async () => (await roles.all()).filter(role => !role.standard).map(({ name }) => name);
		const one = await roles.create();
		await roles.create();
		const copy = await roles.create((await roles.all())[2]);
		assert.deepStrictEqual([await names(), copy.instructions], [['New Role', 'New Role 2', 'Reviewer Copy'], STANDARD_ROLES[2].instructions]);
		await roles.remove(one.id);
		assert.deepStrictEqual(await names(), ['New Role 2', 'Reviewer Copy']);
	});

	test('restoring a standard role cannot duplicate a name taken in another window', async () => {
		const { roles, open } = windows();
		const [base] = await roles.all();
		await roles.save({ ...base, name: 'Custom lead' }, base);
		const other = open();
		const copy = await other.create();
		await other.save({ ...copy, name: base.name }, copy);
		await assert.rejects(roles.remove(base.id));
		assert.strictEqual((await roles.all())[0].name, 'Custom lead');
		await other.remove(copy.id);
		await roles.remove(base.id);
		assert.strictEqual((await roles.all())[0].name, base.name);
	});

	test('role names stay unique across concurrent saves', async () => {
		const { roles, open } = windows();
		const [a, b] = await roles.all();
		const results = await Promise.allSettled([roles.save({ ...a, name: 'Shared' }, a), open().save({ ...b, name: ' shared ' }, b)]);
		assert.strictEqual(results.filter(result => result.status === 'fulfilled').length, 1);
		assert.strictEqual((await roles.all()).filter(role => role.name.toLowerCase() === 'shared').length, 1);
	});

	test('stale edits merge independent fields and reject conflicts or deletion', async () => {
		const { roles, open } = windows();
		const other = open();
		const base = await roles.create();
		await roles.save({ ...base, instructions: 'Review' }, base);
		await other.save({ ...base, summary: 'Summary' }, base);
		await assert.rejects(other.save({ ...base, instructions: 'Replace' }, base));
		const saved = (await roles.all()).find(role => role.id === base.id)!;
		assert.deepStrictEqual([saved.instructions, saved.summary], ['Review', 'Summary']);
		await roles.remove(base.id);
		await assert.rejects(other.save(saved, saved));
	});

	test('two windows do not undo each other', async () => {
		const { roles, open } = windows();
		const other = open();
		const one = await roles.create();
		const two = await other.create();
		await Promise.all([roles.save({ ...one, summary: 'a' }), roles.save({ ...STANDARD_ROLES[0], summary: 'b' })]);
		await other.save({ ...two, summary: 'c' });
		assert.deepStrictEqual((await roles.all()).filter(role => role.changed || !role.standard).map(({ summary }) => summary), ['b', 'a', 'c']);
	});

	test('simultaneous changes from separate windows both survive', async () => {
		const { roles, open } = windows();
		const other = open();
		await Promise.all([roles.save({ ...STANDARD_ROLES[0], summary: 'one' }), other.save({ ...STANDARD_ROLES[1], summary: 'two' })]);
		assert.deepStrictEqual((await roles.all()).slice(0, 2).map(role => role.summary), ['one', 'two']);
		await Promise.all([roles.create(), other.create()]);
		assert.deepStrictEqual((await roles.all()).filter(role => !role.standard).map(role => role.name), ['New Role', 'New Role 2']);
	});

	test('a file that cannot be read is not written over', async () => {
		const { roles, files } = windows();
		for (const text of ['{"roles": [', '{"roles": [{"id": "a"}]}', '{}']) {
			await files.writeFile(file, VSBuffer.fromString(text));
			await assert.rejects(roles.all());
			await assert.rejects(roles.save(STANDARD_ROLES[0]));
			assert.strictEqual((await files.readFile(file)).value.toString(), text);
		}
	});

	test('says what is wrong with a role', () => {
		const role = { id: 'x', name: 'Mine', summary: '', instructions: '' };
		assert.deepStrictEqual([role, { ...role, name: ' ' }, { ...role, name: 'reviewer ' }, { ...role, instructions: 'x'.repeat(LONGEST_ROLE + 1) }].map(role => !!roleProblem(role, STANDARD_ROLES)), [false, true, true, true]);
	});
});
