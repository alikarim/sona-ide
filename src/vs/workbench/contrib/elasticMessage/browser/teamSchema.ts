// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { validBlockLabel } from './roleContext.js';
import type { Part, Team } from './teams.js';

type Check = (item: unknown) => boolean;
const text: Check = v => typeof v === 'string' && v.length <= 32000;
const bool: Check = v => typeof v === 'boolean';
const list = (check: Check, max: number): Check => v => Array.isArray(v) && v.length <= max && v.every(check);
const refs = list(text, 100);
export const fields = (spec: Record<string, Check>, optional: Record<string, Check> = {}): Check => v => !!v && typeof v === 'object' && !Array.isArray(v)
	&& Object.keys(v).every(k => Object.hasOwn(spec, k) || (Object.hasOwn(optional, k) && optional[k](Reflect.get(v, k))))
	&& Object.entries(spec).every(([k, check]) => Object.hasOwn(v, k) && check(Reflect.get(v, k)));
export const label = (v: unknown) => typeof v === 'string' && validBlockLabel(v) && v === v.trim();
export const shapes: Record<Part, Check> = {
	context: text,
	members: list(fields({ slot: text, role: text, host: text, model: text, isolated: bool, tasksFrom: refs }, { remind: bool }), 16),
	strategy: fields({ definition: text, stages: list(fields({ key: text, title: text, owner: text, doneWhen: text, needs: refs, reviewers: refs }), 100) }),
	orchestration: fields({
		prompt: text, tokens: Number.isSafeInteger, dollars: Number.isFinite, investigate: bool,
		meetings: list(fields({ name: text, attendees: refs, agenda: text, rounds: n => n === 1 || n === 2,
			when: w => w === 'manual' || w === 'once' || w === 'interval', minutes: Number.isSafeInteger },
		{ sender: text, facilitator: f => f === 'human' || f === 'orchestrator' }), 100),
		alerts: list(fields({ when: w => w === 'agent.idle' || w === 'agent.rate_limited' || w === 'task.unblocked' || w === 'task.completed', target: text, text }), 100)
	})
};

export const teamShape = fields({ name: label, ...shapes });

/** Initial template and checkout base stay fixed. The session's live plan and roster evolve separately. */
export interface TeamSnapshot {
	template: Team;
	started: number;
	branch: string;
	head: string;
	pending: string[];
	prepared: string[];
}

export const snapshotShape = fields({
	template: teamShape, started: n => Number.isSafeInteger(n) && Number(n) > 0,
	branch: text, head: v => typeof v === 'string' && /^(?:|[a-f0-9]{40}|[a-f0-9]{64})$/.test(v),
	pending: list(text, 16), prepared: list(text, 16)
});
