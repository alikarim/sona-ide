// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { mainWindow } from '../../../../base/browser/window.js';
import { equals } from '../../../../base/common/objects.js';
import { joinPath } from '../../../../base/common/resources.js';
import { hasKey } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { refuseLinks, writeSessionFile } from './agentSessions.js';
import { validBlockLabel } from './roleContext.js';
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

type Check = (item: unknown) => boolean;
const text: Check = v => typeof v === 'string' && v.length <= 32000;
const bool: Check = v => typeof v === 'boolean';
const list = (check: Check, max: number): Check => v => Array.isArray(v) && v.length <= max && v.every(check);
const refs = list(text, 100);
const fields = (spec: Record<string, Check>): Check => v => !!v && typeof v === 'object' && !Array.isArray(v)
	&& Object.keys(v).length === Object.keys(spec).length && Object.entries(spec).every(([k, check]) => Object.hasOwn(v, k) && check(Reflect.get(v, k)));
const label = (v: unknown) => typeof v === 'string' && validBlockLabel(v) && v === v.trim();
const shapes: Record<Part, Check> = {
	context: text,
	members: list(fields({ slot: text, role: text, host: text, model: text, isolated: bool, tasksFrom: refs }), 16),
	strategy: fields({ definition: text, stages: list(fields({ key: text, title: text, owner: text, doneWhen: text, needs: refs, reviewers: refs }), 100) }),
	orchestration: fields({
		prompt: text, tokens: Number.isSafeInteger, dollars: Number.isFinite, investigate: bool,
		meetings: list(fields({ name: text, sender: text, attendees: refs, agenda: text, rounds: n => n === 1 || n === 2,
			when: w => w === 'manual' || w === 'once' || w === 'interval', minutes: Number.isSafeInteger }), 100),
		alerts: list(fields({ when: w => w === 'agent.idle' || w === 'agent.rate_limited' || w === 'task.unblocked' || w === 'task.completed', target: text, text }), 100)
	})
};
const component = (v: unknown) => parts.some(kind => fields({ name: label, kind: k => k === kind, value: shapes[kind] })(v));
const library = fields({ version: v => v === 1, teams: list(fields({ name: label, ...shapes }), 100), components: list(component, 400) });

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
export function revisedLibrary(current: Library, item: Team | Component, baseline?: Team): Library {
	const next = structuredClone(current);
	if (hasKey(item, { kind: true })) {
		if (next.components.some(c => c.kind === item.kind && c.name === item.name)) { throw new Error('That component name is taken. Choose a new name.'); }
		next.components.push(item);
	} else {
		const i = next.teams.findIndex(t => t.name === item.name);
		if (!equals(next.teams[i], baseline)) { throw new Error('This Team already exists or changed elsewhere. Save a copy with a new name.'); }
		if (i < 0) { next.teams.push(item); } else { next.teams[i] = item; }
	}
	return parseLibrary(JSON.stringify(next));
}

export function saveTeamItem(files: IFileService, home: URI, item: Team | Component, baseline?: Team): Promise<Library> {
	return mainWindow.navigator.locks.request('sona.teams', async () => {
		const next = revisedLibrary(await readLibrary(files, home), item, baseline);
		const source = JSON.stringify(next, undefined, '\t') + '\n';
		if (new TextEncoder().encode(source).length > limit) { throw new Error('Keep teams.json under 2 MB.'); }
		await writeSessionFile(files, home, [file], source);
		return next;
	});
}
