/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import { Queue } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { equals } from '../../../../base/common/objects.js';
import { dirname, joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { FileSystemProviderCapabilities, IFileService } from '../../../../platform/files/common/files.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { ILifecycleService } from '../../../services/lifecycle/common/lifecycle.js';
import { IAgentSessions, refuseLinks } from './agentSessions.js';
import { IProjectState } from './projectState.js';

export const IAgentActivity = createDecorator<IAgentActivity>('sonaActivity');

/**
 * What state each agent of this session was in, and when. The broker knows only the present, so Sona writes it down
 * while its window is open. No agent is asked, and nothing of what it does or says is kept here.
 */
export interface IAgentActivity {
	readonly _serviceBrand: undefined;
	/** The earlier ones have been read. */
	readonly onDidLoad: Event<void>;
	/** Oldest first, up to now. */
	readonly spans: readonly ISpan[];
}

/** For this long nothing changed. An agent that is not named did not run. */
export interface ISpan {
	readonly from: number;
	to: number;
	readonly states: Readonly<Record<string, string>>;
}

/** What the agent did in a part of the time. */
export interface ISegment {
	readonly state: string;
	readonly from: number;
	readonly to: number;
}

const FILE = 'activity.jsonl';
const SHORTER = '.tmp';
const KEPT = 14 * 86_400_000;
/** So often it is written down that nothing changed. */
const BEAT = 60_000;
/** After a longer silence nobody was looking: Sona was closed, or the computer slept. */
const SILENCE = 3 * BEAT;

/** Notes what is so at this time. Answers whether it is something new. */
export function note(spans: ISpan[], at: number, states: Readonly<Record<string, string>>): boolean {
	const last = spans.at(-1);
	if (last && at < last.to) {
		return false; // the clock was set back
	}
	if (last && at - last.to <= SILENCE) {
		last.to = at;
		if (equals(last.states, states)) {
			return false;
		}
	}
	spans.push({ from: at, to: at, states });
	return true;
}

/** A line that cannot be read is left out: the last one may have been cut off. */
export function readSpans(text: string, since: number): ISpan[] {
	const spans: ISpan[] = [];
	for (const line of text.split('\n')) {
		let entry: { at?: unknown; to?: unknown; states?: unknown } | null;
		try {
			entry = JSON.parse(line);
		} catch {
			continue;
		}
		const states = entry?.states ?? spans.at(-1)?.states;
		if (typeof entry?.at === 'number' && states && typeof states === 'object') {
			note(spans, entry.at, states as Record<string, string>);
			const last = spans.at(-1)!;
			if (typeof entry.to === 'number' && last.to === entry.at) {
				last.to = Math.max(entry.at, entry.to);
			}
		}
	}
	return spans.filter(({ to }) => to >= since);
}

/** Each with its end: two times far apart would be read as a silence between them. */
export function writeSpans(spans: readonly ISpan[]): string {
	return spans.map(({ from, to, states }) => `${JSON.stringify({ at: from, to, states })}\n`).join('');
}

/** An agent may be called `constructor`. */
function stateOf({ states }: ISpan, agent: string): string | undefined {
	return Object.hasOwn(states, agent) ? states[agent] : undefined;
}

/** What an agent did between two times, without the times in which it did not run or nobody looked. */
export function segmentsOf(spans: readonly ISpan[], agent: string, from: number, to: number): ISegment[] {
	const segments: { state: string; from: number; to: number }[] = [];
	for (const span of spans) {
		const state = stateOf(span, agent);
		const begin = Math.max(from, span.from);
		const end = Math.min(to, span.to);
		if (!state || begin >= end) {
			continue;
		}
		const last = segments.at(-1);
		if (last?.state === state && last.to === begin) {
			last.to = end;
		} else {
			segments.push({ state, from: begin, to: end });
		}
	}
	return segments;
}

export interface IWindowSegment extends ISegment {
	readonly started: number;
	readonly knownStart: boolean;
	readonly knownEnd: boolean;
}

/** Startup gives no evidence of what the agent was doing before the first observation. */
function observedChange(before: ISpan, after: ISpan, agent: string): boolean {
	const a = stateOf(before, agent);
	const b = stateOf(after, agent);
	return before.to === after.from && a !== b && a !== 'starting' && b !== 'starting';
}

/** Clip the bars and totals. Preserve original times for the inspector. */
export function activityWindow(spans: readonly ISpan[], agent: string, from: number, now: number) {
	const boundaries = new Set<number>();
	for (let i = 1; i < spans.length; i++) {
		if (observedChange(spans[i - 1], spans[i], agent)) {
			boundaries.add(spans[i].from);
		}
	}
	const segments: IWindowSegment[] = [];
	let lastIdle: IWindowSegment | undefined;
	for (const part of segmentsOf(spans, agent, -Infinity, now)) {
		if (part.to <= from || part.state === 'starting') { continue; }
		const segment = { ...part, started: part.from, from: Math.max(from, part.from),
			knownStart: boundaries.has(part.from), knownEnd: boundaries.has(part.to) };
		segments.push(segment);
		if (part.state === 'idle' && segment.knownEnd) { lastIdle = segment; }
	}
	// A gap has no observed end. Only a live idle span reaching now can supersede the last completed one.
	const tail = segments.at(-1);
	const currentIdle = tail?.state === 'idle' && tail.to === now && !tail.knownEnd && stateOf(spans[spans.length - 1], agent) === 'idle' ? tail : undefined;
	return { segments, lastIdle, currentIdle };
}

/** Since when the agent is in its present state. `exact` if the change was seen; else it may be longer. */
export function sinceWhen(spans: readonly ISpan[], agent: string): { readonly at: number; readonly exact: boolean } | undefined {
	const last = spans.at(-1);
	const state = last && stateOf(last, agent);
	if (!state) {
		return undefined;
	}
	let i = spans.length - 1;
	while (i > 0 && stateOf(spans[i - 1], agent) === state && spans[i - 1].to === spans[i].from) {
		i--;
	}
	return { at: spans[i].from, exact: i > 0 && observedChange(spans[i - 1], spans[i], agent) };
}

export function totalOf(segments: readonly ISegment[], state: string): number {
	return segments.reduce((sum, segment) => segment.state === state ? sum + segment.to - segment.from : sum, 0);
}

export class AgentActivity extends Disposable implements IAgentActivity {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidLoad = this._register(new Emitter<void>());
	readonly onDidLoad = this._onDidLoad.event;
	private all: ISpan[] = [];
	private file: URI | undefined;
	private written = 0;
	private readonly writes = this._register(new Queue<void>());

	constructor(
		@IAgentSessions private readonly sessions: IAgentSessions,
		@IProjectState private readonly project: IProjectState,
		@IFileService private readonly fileService: IFileService,
		@ILogService private readonly logService: ILogService,
		@ILifecycleService lifecycleService: ILifecycleService,
	) {
		super();
		this._register(sessions.onDidChange(() => this.load()));
		this._register(project.onDidChange(() => this.look()));
		this._register(lifecycleService.onWillShutdown(event => {
			this.look(true);
			event.join(this.writes.whenIdle(), { id: 'join.agentActivity', label: 'Activity' });
		}));
		sessions.ready.then(() => this.load());
	}

	get spans(): readonly ISpan[] {
		this.look();
		return this.all;
	}

	private async load(): Promise<void> {
		this.file = undefined;
		this.all = [];
		const file = joinPath(this.sessions.home, FILE);
		let spans: ISpan[] = [];
		try {
			if (await this.fileService.exists(file)) {
				const text = (await this.fileService.readFile(file)).value.toString();
				const all = readSpans(text, 0);
				spans = all.filter(({ to }) => to >= Date.now() - KEPT);
				const short = writeSpans(spans);
				if (spans.length < all.length || short.length < text.length / 2) {
					const atomic = this.fileService.hasCapability(file, FileSystemProviderCapabilities.FileAtomicWrite) && { postfix: SHORTER };
					await refuseLinks(this.fileService, dirname(file), FILE);
					await refuseLinks(this.fileService, dirname(file), FILE + SHORTER);
					await this.fileService.writeFile(file, VSBuffer.fromString(short), { atomic });
				}
			}
		} catch (error) {
			this.logService.warn('[elasticMessage]', error);
		}
		if (this._store.isDisposed || file.toString() !== joinPath(this.sessions.home, FILE).toString()) {
			return; // the window shows another session by now
		}
		this.all = spans;
		this.file = file;
		this.written = 0;
		this.look();
		this._onDidLoad.fire();
	}

	private look(last = false): void {
		if (!this.file || !this.project.snapshot.state.connected) {
			return;
		}
		const states: Record<string, string> = {};
		for (const { name, state } of this.project.model.allAgents) {
			if (state !== 'gone') {
				states[name] = state;
			}
		}
		// A session without agents has no folder, and one in which none runs has nothing to note.
		if (!Object.keys(states).length && !Object.keys(this.all.at(-1)?.states ?? {}).length) {
			return;
		}
		const at = Date.now();
		const isNew = note(this.all, at, states);
		if (isNew || last || at - this.written >= BEAT) {
			// What was written last may have been cut off, so the first line begins on a new one.
			const line = `${this.written ? '' : '\n'}${JSON.stringify(isNew ? { at, states } : { at })}\n`;
			this.written = at;
			const { file } = this;
			const { home } = this.sessions;
			this.writes.queue(async () => { await refuseLinks(this.fileService, home, FILE); await this.fileService.writeFile(file, VSBuffer.fromString(line), { append: true }); })
				.catch(error => this.logService.warn('[elasticMessage]', error));
		}
	}
}
