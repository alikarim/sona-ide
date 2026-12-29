/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { examples, files, models, samples, screens, starter, validateCandidate } from '../../browser/design.js';

suite('Sona design files', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const entities = models(examples.models);

	test('the three example files agree', () => {
		const rows = samples(examples.data, entities);
		for (const page of screens(examples.mockups, entities)) {
			for (const b of page.blocks) {
				if ('entity' in b) { assert.strictEqual(rows[b.entity].length, 2); }
			}
		}
	});

	test('entity names, primary keys and reference types must resolve', () => {
		const [parent, child] = entities;
		for (const bad of [parent, { ...child, primaryKey: 'missing' }, { ...child, references: { projectId: 'Unknown' } },
			{ ...child, fields: { ...child.fields, projectId: 'string' } }, { ...child, references: { missing: 'Project' } }]) {
			assert.throws(() => models({ entities: [parent, bad] }));
		}
	});

	test('missing sample sets display as empty and invalid fixtures fail', () => {
		assert.deepStrictEqual(samples({}, entities).Project, []);
		const row = examples.data.Task[0];
		for (const bad of [{ Unknown: [] }, { Task: [row] }, { ...examples.data, Task: [row, row] },
			{ ...examples.data, Task: [{ ...row, id: 'wrong' }] }, { ...examples.data, Task: [{ ...row, extra: 1 }] }]) {
			assert.throws(() => samples(bad, entities));
		}
	});

	test('reject broken navigation and unknown block types', () => {
		const [home] = examples.mockups.screens;
		assert.throws(() => screens({ screens: [home] }, entities));
		assert.throws(() => screens({ screens: [home, home] }, entities));
		assert.throws(() => screens({ screens: [{ title: 'Home', blocks: [{ kind: 'html', text: 'unknown' }] }] }, entities));
	});
	test('custom models generate consistent rows and screens even with circular references', () => {
		const custom = models({ entities: [
			{ name: 'Invoice', primaryKey: 'code', fields: { code: 'string', owner: 'integer', paid: 'boolean' }, references: { owner: 'Customer' } },
			{ name: 'Customer', primaryKey: 'id', fields: { id: 'integer', last: 'string' }, references: { last: 'Invoice' } }
		] });
		const rows = samples(starter('data', custom), custom);
		assert.strictEqual(rows.Invoice[0].code, rows.Customer[0].last);
		assert.strictEqual(rows.Invoice[0].owner, rows.Customer[0].id);
		assert.deepStrictEqual(screens(starter('mockups', custom), custom).map(s => s.title), ['Invoice', 'Customer']);
	});

	test('validate every candidate screen even when no page is selected', () => {
		validateCandidate({});
		const blobs = { [files.models]: JSON.stringify(examples.models), [files.mockups]: JSON.stringify(examples.mockups) };
		validateCandidate(blobs);
		assert.throws(() => validateCandidate({ ...blobs, [files.models]: JSON.stringify({ entities: [entities[0]] }) }), /Missing model Task on Tasks/);
		assert.throws(() => validateCandidate({ [files.mockups]: blobs[files.mockups] }), /Missing model Project/);
		assert.throws(() => validateCandidate({ ...blobs, [files.data]: JSON.stringify({ Task: examples.data.Task }) }), /Missing Project/);
	});

});
