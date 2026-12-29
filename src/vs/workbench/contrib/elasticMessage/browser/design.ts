/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

export const files = { models: 'sona.models.json', data: 'sona.data.json', mockups: 'sona.mockups.json' };

export interface IEntity {
	readonly name: string;
	readonly primaryKey: string;
	readonly fields: Record<string, 'string' | 'integer' | 'number' | 'boolean'>;
	readonly references?: Record<string, string>;
}

export type IRows = Record<string, Record<string, string | number | boolean>[]>;
export interface IScreen {
	readonly title: string;
	readonly blocks: readonly (
		| { kind: 'heading' | 'text' | 'input'; text: string }
		| { kind: 'button'; text: string; target?: string }
		| { kind: 'table' | 'cards'; entity: string }
	)[];
}

export const examples = {
	models: { entities: [
		{ name: 'Project', primaryKey: 'id', fields: { id: 'integer', name: 'string' } },
		{ name: 'Task', primaryKey: 'id', fields: { id: 'integer', projectId: 'integer', title: 'string', status: 'string' }, references: { projectId: 'Project' } }
	] },
	data: {
		Project: [{ id: 1, name: 'Orchard' }, { id: 2, name: 'Workshop' }],
		Task: [{ id: 11, projectId: 1, title: 'Map the paths', status: 'Ready' }, { id: 12, projectId: 2, title: 'Order tools', status: 'In progress' }]
	},
	mockups: { screens: [
		{ title: 'Projects', blocks: [{ kind: 'heading', text: 'Your projects' }, { kind: 'text', text: 'Choose what to work on today.' }, { kind: 'cards', entity: 'Project' }, { kind: 'button', text: 'View tasks', target: 'Tasks' }] },
		{ title: 'Tasks', blocks: [{ kind: 'heading', text: 'Tasks' }, { kind: 'table', entity: 'Task' }, { kind: 'button', text: 'Back to projects', target: 'Projects' }] }
	] }
};

function object(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

function name(value: unknown): value is string {
	return typeof value === 'string' && /^[a-zA-Z_][a-zA-Z_0-9]*$/.test(value);
}

function label(value: unknown): value is string {
	return typeof value === 'string' && !!value.trim();
}

export function models(value: unknown): IEntity[] {
	if (!object(value) || !Array.isArray(value.entities) || !value.entities.length) { throw new Error('Provide an entities array with at least one model.'); }
	const entities = value.entities as IEntity[];
	const names = new Set<string>();
	for (const e of entities) {
		if (!e || !name(e.name) || names.has(e.name) || !object(e.fields) || !name(e.primaryKey) || !Object.hasOwn(e.fields, e.primaryKey)) {
			throw new Error('Each entity needs a unique name, fields and a primaryKey naming a field.');
		}
		names.add(e.name);
		for (const [field, type] of Object.entries(e.fields)) {
			if (!name(field) || !['integer', 'number', 'string', 'boolean'].includes(type)) { throw new Error('Invalid field or type in ' + e.name + '.' + field); }
		}
		if (e.references !== undefined && !object(e.references)) { throw new Error('Expected a references object for ' + e.name); }
	}
	for (const e of entities) {
		for (const [field, dest] of Object.entries(e.references ?? {})) {
			const target = entities.find(other => other.name === dest);
			if (!target || !Object.hasOwn(e.fields, field) || e.fields[field] !== target.fields[target.primaryKey]) {
				throw new Error('Check the referenced entity and key type for ' + e.name + '.' + field);
			}
		}
	}
	return entities;
}

export function samples(value: unknown, entities: IEntity[]): IRows {
	if (!object(value) || Object.keys(value).some(key => !entities.some(e => e.name === key))) { throw new Error('Use model names as mock data keys.'); }
	const keys = new Map<string, Set<unknown>>();
	const data = Object.create(null) as IRows;
	for (const e of entities) {
		const ids = new Set<unknown>();
		keys.set(e.name, ids);
		const rows = Object.hasOwn(value, e.name) ? value[e.name] : [];
		if (!Array.isArray(rows)) { throw new Error('Expected a row array for ' + e.name); }
		data[e.name] = rows;
		for (const row of rows) {
			if (!object(row) || Object.keys(row).length !== Object.keys(e.fields).length) { throw new Error('Check row fields in ' + e.name); }
			for (const [field, type] of Object.entries(e.fields)) {
				const v = row[field];
				if (!Object.hasOwn(row, field) || !(type === 'integer' ? Number.isSafeInteger(v) : type === 'number' ? Number.isFinite(v) : typeof v === type)) {
					throw new Error('Expected ' + type + ' for ' + e.name + '.' + field);
				}
			}
			if (ids.has(row[e.primaryKey])) { throw new Error('Duplicate primary key in ' + e.name); }
			ids.add(row[e.primaryKey]);
		}
	}
	for (const e of entities) {
		for (const [field, dest] of Object.entries(e.references ?? {})) {
			if (data[e.name].some(row => !keys.get(dest)?.has(row[field]))) { throw new Error('Missing ' + dest + ' for ' + e.name + '.' + field); }
		}
	}
	return data;
}

export function screens(value: unknown, entities: IEntity[]): IScreen[] {
	if (!object(value) || !Array.isArray(value.screens) || !value.screens.length) { throw new Error('Provide a nonempty screens array.'); }
	const items = value.screens as IScreen[];
	const titles = new Set<string>();
	for (const screen of items) {
		if (!screen || !label(screen.title) || titles.has(screen.title) || !Array.isArray(screen.blocks)) { throw new Error('Each screen needs a unique title and a blocks array.'); }
		titles.add(screen.title);
	}
	for (const screen of items) {
		for (const b of screen.blocks) {
			if ((b?.kind === 'cards' || b?.kind === 'table') && name(b.entity) && !entities.some(e => e.name === b.entity)) {
				throw new Error('Missing model ' + b.entity + ' on ' + screen.title);
			}
			if (!b || !['heading', 'text', 'input', 'button', 'table', 'cards'].includes(b.kind) ||
				(b.kind === 'table' || b.kind === 'cards' ? !name(b.entity) : !('text' in b) || !label(b.text)) ||
				(b.kind === 'button' && b.target !== undefined && !titles.has(b.target))) {
				throw new Error('Invalid block or missing button destination on ' + screen.title);
			}
		}
	}
	return items;
}

// One synthetic row per entity. Equal key types use equal values, including self and circular references.
export function starter(kind: keyof typeof files, entities: IEntity[]): unknown {
	if (!entities.length || kind === 'models' || JSON.stringify(entities) === JSON.stringify(examples.models.entities)) { return examples[kind]; }
	if (kind === 'data') {
		return Object.fromEntries(entities.map(e => {
			const row = Object.entries(e.fields).map(([field, type]) => {
				const key = field === e.primaryKey || Object.hasOwn(e.references ?? {}, field);
				const text = key ? 'sample-1' : 'Example ' + field;
				return [field, type === 'boolean' ? true : type === 'string' ? text : 1];
			});
			return [e.name, [Object.fromEntries(row)]];
		}));
	}
	return { screens: entities.map((e, i) => ({
		title: e.name, blocks: [
			{ kind: 'heading', text: e.name }, { kind: 'table', entity: e.name },
			...(entities.length > 1 ? [{ kind: 'button', text: 'View ' + entities[(i + 1) % entities.length].name, target: entities[(i + 1) % entities.length].name }] : [])
		]
	})) };
}

export function validateCandidate(blobs: Record<string, string>): void {
	const entities = files.models in blobs ? models(JSON.parse(blobs[files.models])) : [];
	if (files.data in blobs) { samples(JSON.parse(blobs[files.data]), entities); }
	if (files.mockups in blobs) { screens(JSON.parse(blobs[files.mockups]), entities); }
}
