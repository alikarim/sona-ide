/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { localize } from '../../../../nls.js';
import { IElasticMessageService, IEmAgent, IEmMessage, IEmPart, IEmRequest, IEmState } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { HOSTS, inProject, projectOf } from './agentNames.js';
import { IAgentSessions } from './agentSessions.js';

export const IElasticMessageModel = createDecorator<IElasticMessageModel>('elasticMessageModel');

export interface IEmThread {
	readonly id: string;
	/** Oldest first. */
	readonly messages: readonly IEmMessage[];
	/** The first message is not here yet. */
	readonly partial: boolean;
}

/**
 * What the views of this window show: the agents of its session, and what they say to each other. It only collects what
 * the broker says; every rule about requests is the broker's.
 */
export interface IElasticMessageModel {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	/** Without the agents of other projects and those that the person removed from the list. */
	readonly state: IEmState;
	/** Every agent of this session: also those that were removed keep their names. */
	readonly allAgents: readonly IEmAgent[];
	/** Takes an agent off this window's list once it does not run. It comes back when it is started again. */
	remove(agent: string): void;
	/** Only the person can move these on. */
	readonly needsYou: readonly IEmRequest[];
	readonly open: readonly IEmRequest[];
	/** What this agent has to answer. What waits for the person is not owed by the agent. */
	owedBy(agent: string): readonly IEmRequest[];
	/** The one with the latest message first. */
	readonly threads: readonly IEmThread[];
	readonly hasOlder: boolean;
	thread(id: string): IEmThread | undefined;
	loadOlder(): Promise<void>;
}

/** So many pages are read at once to find the first conversation of this project among those of others. */
const PAGES = 20;

export class ElasticMessageModel extends Disposable implements IElasticMessageModel {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private all: IEmState = { connected: false, agents: [], requests: [] };
	private _state = this.all;
	get state(): IEmState { return this._state; }
	get allAgents(): readonly IEmAgent[] { return this.all.agents; }
	/** Of the folders that are open here. */
	private projects: readonly string[] = [];
	private ready: Promise<void>;
	/** The agents of these projects, also those that were removed: a request to one of them still needs the person. */
	private names = new Set<string>();
	private removed = new Set<string>();
	private readonly listeners = this._register(new DisposableStore());
	/** Removed while they were still running. */
	private readonly ending = new Set<string>();
	private messages: IEmMessage[] = [];
	private _threads: IEmThread[] = [];
	get threads(): readonly IEmThread[] { return this._threads; }
	private _hasOlder = false;
	get hasOlder(): boolean { return this._hasOlder; }
	private loading: Promise<void> | undefined;
	private loaded = false;

	constructor(
		@IElasticMessageService private readonly service: IElasticMessageService,
		@ILogService private readonly logService: ILogService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IFileService private readonly fileService: IFileService,
		@IAgentSessions private readonly sessions: IAgentSessions,
	) {
		super();
		this.ready = this.findProjects();
		this._register(workspaceContextService.onDidChangeWorkspaceFolders(() => this.ready = this.findProjects()));
		this._register(sessions.onDidChange(() => this.show()));
		sessions.ready.then(() => this.show(), error => logService.error('[elasticMessage]', error));
	}

	/** Shows the session of this window, from the beginning. */
	private show(): void {
		if (this._store.isDisposed) {
			return;
		}
		const { id } = this.sessions;
		this.listeners.clear();
		this.removed = new Set(this.sessions.record?.removed);
		this.ending.clear();
		this.messages = [];
		this._hasOlder = this.loaded = false;
		this.loading = undefined;
		this.setState({ connected: false, agents: [], requests: [] });
		this.listeners.add(this.service.onDynamicDidReceiveMessages(id)(messages => this.add(messages)));
		this.listeners.add(this.service.onDynamicDidChangeState(id)(state => this.setState(state)));
		this.service.getState(id).then(state => id === this.sessions.id && this.setState(state), error => this.logService.error('[elasticMessage]', error));
	}

	get needsYou(): readonly IEmRequest[] { return this._state.requests.filter(needsPerson); }
	get open(): readonly IEmRequest[] { return this._state.requests.filter(request => !needsPerson(request)); }

	owedBy(agent: string): readonly IEmRequest[] {
		return this.open.filter(request => request.to === agent);
	}

	thread(id: string): IEmThread | undefined {
		return this._threads.find(thread => thread.id === id);
	}

	loadOlder(): Promise<void> {
		return this.load(this.messages.at(0)?.seq);
	}

	remove(agent: string): void {
		this.ending.add(agent);
		this.setState(this.all);
	}

	private async findProjects(): Promise<void> {
		const folders = this.workspaceContextService.getWorkspace().folders.filter(folder => folder.uri.scheme === Schemas.file);
		try {
			this.projects = await Promise.all(folders.map(folder => projectOf(this.fileService, folder.uri)));
		} catch (error) {
			this.logService.warn('[elasticMessage]', error);
			this.projects = folders.map(folder => folder.uri.fsPath);
		}
		if (this._store.isDisposed) {
			return;
		}
		this.setState(this.all);
		if (this.loaded && !this._threads.length && this._hasOlder) {
			this.loadOlder();
		}
	}

	private setState(state: IEmState): void {
		this.all = state;
		const here = state.agents.filter(agent => this.projects.some(project => inProject(agent, project)));
		this.names = new Set(here.map(agent => agent.name));
		this.noteRemoved(here);
		if (state.connected) {
			this.sessions.noteRunning(state.agents.filter(agent => agent.state !== 'gone').map(agent => agent.name));
		}
		this._state = {
			...state,
			agents: here.filter(agent => !this.removed.has(agent.name)),
			requests: state.requests.filter(request => this.names.has(request.to) || this.names.has(request.from)),
		};
		this.sort();
		this._onDidChange.fire();
		if (state.connected && !this.loaded) {
			this.load(undefined);
		}
	}

	private noteRemoved(agents: readonly IEmAgent[]): void {
		let changed = false;
		for (const { name, state } of agents) {
			if (state !== 'gone') {
				changed = this.removed.delete(name) || changed;
			} else if (this.ending.delete(name)) {
				this.removed.add(name);
				changed = true;
			}
		}
		if (changed) {
			this.sessions.setRemoved([...this.removed]);
		}
	}

	private load(before: number | undefined): Promise<void> {
		if (!this.loading) {
			const loading: Promise<void> = this.loading = this.read(before).catch(error => this.logService.warn('[elasticMessage]', error)).finally(() => {
				if (this.loading === loading) {
					this.loading = undefined;
				}
			});
		}
		return this.loading;
	}

	private async read(before: number | undefined): Promise<void> {
		const { id } = this.sessions;
		for (let i = 0; i < PAGES; i++) {
			const page = await this.service.getMessages(id, before);
			await this.ready;
			if (id !== this.sessions.id) {
				return; // the window shows another session by now
			}
			this.loaded = true;
			this._hasOlder = page.more;
			this.add(page.messages);
			if (this._threads.length || !this.names.size || !page.more || !page.messages.length) {
				return;
			}
			before = this.messages[0].seq;
		}
	}

	private add(messages: readonly IEmMessage[]): void {
		const known = new Set(this.messages.map(message => message.seq));
		this.messages = [...this.messages, ...messages.filter(message => !known.has(message.seq))].sort((a, b) => a.seq - b.seq);
		this.sort();
		this._onDidChange.fire();
	}

	private sort(): void {
		const threads = new Map<string, IEmMessage[]>();
		for (const message of this.messages) {
			if (!this.names.has(message.from) && !message.to.some(name => this.names.has(name))) {
				continue; // of another project
			}
			const thread = threads.get(message.thread);
			if (thread) {
				thread.push(message);
			} else {
				threads.set(message.thread, [message]);
			}
		}
		this._threads = [...threads].map(([id, messages]) => ({ id, messages, partial: !!messages[0].reply_to })).sort((a, b) => b.messages.at(-1)!.seq - a.messages.at(-1)!.seq);
	}
}

export function needsPerson(request: IEmRequest): boolean {
	return request.state === 'uncertain' || request.state === 'escalated';
}

/** Unformatted source for previews, copy and raw text views. */
export function plainText(parts: readonly IEmPart[]): string {
	return parts.map(part => {
		switch (part.type) {
			case 'text': return part.text ?? '';
			case 'file': return localize('filePart', "File: {0}", (part.path ?? part.blob ?? '') + (part.lines ? `:${part.lines}` : ''));
			case 'url': return localize('urlPart', "Link: {0}", part.url ?? '');
			default: return JSON.stringify(part.data);
		}
	}).join('\n');
}

export function firstLine(parts: readonly IEmPart[]): string {
	return plainText(parts).trim().split('\n', 1)[0].trim().slice(0, 200);
}

export function deliveryLabel(request: IEmRequest): string {
	if (needsPerson(request)) { return stopLabel(request); }
	for (let i = request.history.length - 1; i >= 0; i--) {
		const event = request.history[i].event;
		if (event === 'retried') { break; }
		if (event === 'progress') { return localize('delivery.progress', "progress reported"); }
		if (request.state === 'accepted') { return kindLabel('accept'); }
		if (event === 'handed') { return localize('delivery.handed', "delivered to adapter"); }
	}
	return localize('delivery.sent', "sent");
}

export function kindLabel(kind: string): string {
	switch (kind) {
		case 'ask': return localize('kind.ask', "question");
		case 'task': return localize('kind.task', "task");
		case 'inform': return localize('kind.inform', "note");
		case 'reply': return localize('kind.reply', "answer");
		case 'accept': return localize('kind.accept', "accepted");
		case 'progress': return localize('kind.progress', "progress");
		case 'done': return localize('kind.done', "done");
		case 'failed': return localize('kind.failed', "failed");
		case 'decline': return localize('kind.decline', "declined");
		case 'cancel': return localize('kind.cancel', "cancelled");
		default: return kind;
	}
}

export function agentStateLabel(state: string): string {
	switch (state) {
		case 'starting': return localize('agent.starting', "Starting");
		case 'working': return localize('agent.working', "Working");
		case 'idle': return localize('agent.idle', "Idle");
		case 'blocked': return localize('agent.blocked', "Waits for You");
		case 'gone': return localize('agent.gone', "Not Running");
		default: return state;
	}
}

/** `code-reviewer` is what agents and commands use; a person reads "Code Reviewer". */
export function displayName(name: string): string {
	name = name.replace(/[\p{Cc}\p{Bidi_Control}\u2028\u2029]/gu, '');
	return name === 'broker' ? localize('notice', "Elastic Message") : name.split('-').filter(word => word).map(word => word[0].toUpperCase() + word.slice(1)).join(' ');
}

export function hostLabel(host: string): string {
	return HOSTS.find(entry => entry.id === host)?.label ?? host;
}

const INTERRUPTED = localize('stop.uncertain', "Interrupted");
const NO_ANSWER = localize('stop.reminded', "No Answer");
const TOO_LATE = localize('stop.late', "Out of Time");

/** In two or three words, what stopped a request. */
export function stopLabel(request: IEmRequest): string {
	return request.state === 'uncertain' ? request.why ? TOO_LATE : INTERRUPTED : request.reminders >= 2 ? NO_ANSWER : localize('stop.failed', "Not Delivered");
}

export function stopTitle(request: IEmRequest): string {
	const task = request.kind === 'task';
	switch (stopLabel(request)) {
		case INTERRUPTED: return task ? localize('stop.uncertainTask', "Interrupted Task") : localize('stop.uncertainAsk', "Interrupted Question");
		case TOO_LATE: return task ? localize('stop.lateTask', "Task Out of Time") : localize('stop.lateAsk', "Question Out of Time");
		case NO_ANSWER: return task ? localize('stop.remindedTask', "Task Without Answer") : localize('stop.remindedAsk', "Question Without Answer");
		default: return task ? localize('stop.failedTask', "Task Not Delivered") : localize('stop.failedAsk', "Question Not Delivered");
	}
}

export function retryDescription(request: IEmRequest): string {
	const name = displayName(request.to);
	if (request.kind === 'ask') {
		return localize('retry.ask', "Ask {0} the same question again.", name);
	}
	return request.state === 'uncertain'
		? localize('retry.uncertain', "Ask {0} to check what changed and continue only if needed.", name)
		: localize('retry.escalated', "{0} gets it again.", name);
}

/** Why a request stopped. */
export function whyStopped(request: IEmRequest): string {
	const may = localize('why.may', "Some changes may already have been made.");
	switch (request.state === 'uncertain' && request.why) {
		case 'undelivered': return localize('why.undelivered', "It did not reach {0} again in time. {1}", displayName(request.to), may);
		case 'not_accepted': return localize('why.notAccepted', "{0} did not say in time that it begins. {1}", displayName(request.to), may);
		case 'unresolved': return localize('why.unresolved', "The time for its result is over. {0} may still be working on it.", displayName(request.to));
		case 'time_unknown': return localize('why.timeUnknown', "The computer restarted, and it is not known whether the time is over. {0}", may);
	}
	if (request.state === 'uncertain') {
		if (request.kind === 'ask') {
			return localize('why.uncertainAsk', "{0} switched conversations before answering.", displayName(request.to));
		}
		return localize('why.uncertain', "{0} stopped before confirming completion. Some changes may already have been made.", displayName(request.to));
	}
	return request.reminders >= 2
		? localize('why.reminded', "{0} was reminded twice and has not answered.", displayName(request.to))
		: localize('why.failed', "It could not be delivered to {0}.", displayName(request.to));
}

/** What the receiver said when it was asked to look whether the work was done. It is what it says, not what is known. */
export function whatWasFound(request: IEmRequest): { summary: string; note?: string }[] {
	const who = displayName(request.to);
	const said = request.findings.map(({ attempt, found, note }) => {
		const by = attempt > 1 ? localize('found.attempt', "{0} (attempt {1})", who, attempt) : who;
		const summary = found === 'not_done' ? localize('found.notDone', "{0} looked and says that it was not done:", by) : localize('found.unclear', "{0} looked and cannot tell:", by);
		return { summary, note };
	});
	return request.checked === 'asked' ? [...said, { summary: localize('found.asked', "{0} was asked to look whether it was done and has not answered yet.", who) }] : said;
}

/** For a shell, so that a path or an id is one word and nothing more. */
export function shellWord(word: string): string {
	const control = (char: string) => /[\p{Cc}\p{Bidi_Control}\u2028\u2029]/u.test(char);
	if ([...word].some(control)) { // a line break would run what stands before it
		return `$'${[...word].map(char => control(char) || char === `'` || char === '\\' ? Array.from(new TextEncoder().encode(char), byte => `\\${byte.toString(8).padStart(3, '0')}`).join('') : char).join('')}'`;
	}
	return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll(`'`, `'\\''`)}'`;
}

/** The engine refuses a decision about another attempt, or one that was made before the last finding. */
export function decisionArguments(request: IEmRequest): string {
	if (!/^[a-zA-Z0-9_-]+$/.test(request.id) || request.id.startsWith('-')) { throw new Error('Invalid request ID.'); }
	return [shellWord(request.id), ...request.attempt > 1 || request.findings_total ? [Number(request.attempt)] : [], ...request.findings_total ? [Number(request.findings_total)] : []].join(' ');
}
