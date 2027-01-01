// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { mainWindow } from '../../../../base/browser/window.js';
import { equals } from '../../../../base/common/objects.js';
import { joinPath } from '../../../../base/common/resources.js';
import { hasKey } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { refuseLinks, writeSessionFile } from './agentSessions.js';
import { fields, label, shapes, teamShape } from './teamSchema.js';
import { Part, parts, Team } from './teams.js';

export type Component = { [K in Part]: { kind: K; name: string; value: Team[K] } }[Part];
export function componentOf(team: Team, kind: Part, name: string): Component {
	switch (kind) {
		case 'members': return { kind, name, value: team.members };
		case 'context': return { kind, name, value: team.context };
		case 'orchestration': return { kind, name, value: team.orchestration };
		case 'strategy': return { kind, name, value: team.strategy };
	}
}

export interface Library {
	version: 1;
	teams: Team[];
	components: Component[];
}

const file = 'teams.json';
const limit = 2 * 1024 * 1024;

const list = (check: (v: unknown) => boolean, max: number) => (v: unknown) => Array.isArray(v) && v.length <= max && v.every(check);
const component = (v: unknown) => parts.some(kind => fields({ name: label, kind: k => k === kind, value: shapes[kind] })(v));
const library = fields({ version: v => v === 1, teams: list(teamShape, 100), components: list(component, 400) });

/** Shape is independent of the current folder, available providers and custom roles.
 * Refuse unknown data instead of quietly dropping it on the next save. */
export function parseLibrary(source: string): Library {
	if (source.length > limit) { throw new Error('The Team library is too large.'); }
	const data = JSON.parse(source);
	if (!library(data)) { throw new Error('Cannot read teams.json. Check the version, fields and size limits.'); }
	const result: Library = data;
	const names = [...result.teams.map(t => 'team/' + t.name), ...result.components.map(c => c.kind + '/' + c.name)];
	if (new Set(names).size !== names.length) { throw new Error('Duplicate name in teams.json.'); }
	return result;
}

export async function readLibrary(files: IFileService, home: URI): Promise<Library> {
	await refuseLinks(files, home, file);
	const uri = joinPath(home, file);
	if (!await files.exists(uri)) { return { version: 1, teams: [], components: [] }; }
	return parseLibrary((await files.readFile(uri, { limits: { size: limit } })).value.toString());
}

/** Merge unrelated edits made in another window. A named component is a copy, not a live link. */
type Item = Team | Component;
export function revisedLibrary(current: Library, item: Item | undefined, baseline?: Item): Library {
	const next = structuredClone(current);
	const key = item ?? baseline;
	if (!key) { throw new Error('Choose an item to remove.'); }
	const same = (a: Item, b: Item) => a.name === b.name && (hasKey(a, { kind: true }) ? a.kind : '') === (hasKey(b, { kind: true }) ? b.kind : '');
	const list: Item[] = hasKey(key, { kind: true }) ? next.components : next.teams;
	const index = list.findIndex(i => same(i, key));
	if (!equals(list[index], baseline)) {
		throw new Error('That name is taken. The item already exists or changed elsewhere. Reload or choose a new name.');
	}
	if (!item) { list.splice(index, 1); }
	else if (index < 0) { list.push(item); }
	else { list[index] = item; }
	return parseLibrary(JSON.stringify(next));
}

export function saveTeamItem(files: IFileService, home: URI, item: Item | undefined, baseline?: Item): Promise<Library> {
	return mainWindow.navigator.locks.request('sona.teams', async () => {
		const next = revisedLibrary(await readLibrary(files, home), item, baseline);
		const source = JSON.stringify(next, undefined, '\t') + '\n';
		if (new TextEncoder().encode(source).length > limit) { throw new Error('Keep teams.json under 2 MB.'); }
		await writeSessionFile(files, home, [file], source);
		return next;
	});
}
