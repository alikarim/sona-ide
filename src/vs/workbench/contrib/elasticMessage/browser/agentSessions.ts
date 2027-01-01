/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import { Queue } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { equals } from '../../../../base/common/objects.js';
import { basename, dirname, isEqual, joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IElasticMessageService, SESSION_ID } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { IWorkspacesService } from '../../../../platform/workspaces/common/workspaces.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { IPlan, checkPlan, emptyPlan, validPlan } from './plan.js';
import { preserveHistory } from './taskEvidence.js';
import { commitId } from '../../../../platform/elasticMessage/common/taskScope.js';
import { snapshotShape, TeamSnapshot } from './teamSchema.js';
import { HOSTS, isAgentName, supportsWorktree } from './agentNames.js';
import { ILifecycleService, StartupKind } from '../../../services/lifecycle/common/lifecycle.js';

export const IAgentSessions = createDecorator<IAgentSessions>('sonaSessions');

/** What an agent is there for. Written by the person only. */
export interface IAgentWork {
	/** The name of the role it was given. */
	readonly role: string;
	readonly roleId?: string;
	/** Its own copy of what the role says, which the person may have changed for it. */
	readonly instructions?: string;
	readonly objective: string;
	/** Only for objectives explicitly assigned from this session’s plan. */
	readonly planTask?: number;
	readonly assignmentBase?: string;
	readonly reviewRound?: string;
	/** How one can tell that it is reached. */
	readonly doneWhen: string;
	/** Sona may wake the agent, once for each objective. */
	readonly remind: boolean;
	/** The person has said so. */
	readonly reached?: boolean;
	readonly reminded?: boolean;
}

/** How an agent was started, to start it again in the same way. */
export interface IKnownAgent {
	readonly isolated?: boolean;
	readonly inference?: string;
	readonly name: string;
	readonly host: string;
	readonly tasksFrom: readonly string[];
	readonly folder: string;
	readonly work?: IAgentWork;
}

/** What Sona keeps about a session beside the store of the engine. A plan can be saved before the first agent starts. */
export interface ISessionRecord {
	readonly team?: TeamSnapshot;
	readonly folders: readonly string[];
	readonly used: number;
	readonly agents: readonly IKnownAgent[];
	/** Of those, the ones that ran when the window was last seen. */
	readonly running: readonly string[];
	/** Taken off the list by the person. */
	readonly removed: readonly string[];
	/** What the agents of this session are to achieve together. */
	readonly goal?: string;
	readonly plan?: IPlan;
}

export function canFormTeam(record: ISessionRecord | undefined) {
	return !record || (!record.plan || equals(record.plan, emptyPlan)) && !record.team && !record.agents.length && !record.running.length && !record.removed.length;
}

export interface IEarlierSession extends ISessionRecord {
	readonly id: string;
	/** Another window shows it. */
	readonly open: boolean;
}

/**
 * A window has one session: its agents and what they say to each other. A project that is opened begins a new one; a
 * window that is reloaded keeps its own. Earlier sessions stay until the person deletes them.
 */
export interface IAgentSessions {
	readonly _serviceBrand: undefined;
	/** The window now shows another session. */
	readonly onDidChange: Event<void>;
	readonly onDidChangePlan: Event<void>;
	/** Until then the session of this window is not known. */
	readonly ready: Promise<void>;
	readonly id: string;
	/** The folder of the engine for this session. */
	readonly home: URI;
	readonly record: ISessionRecord | undefined;
	/** The agents to start again because the person continues this session. Answers once. */
	takeInterrupted(): readonly IKnownAgent[];
	installTeam(team: TeamSnapshot, agents: readonly IKnownAgent[], plan: IPlan, current: () => boolean, goal?: string): Promise<void>;
	advanceTeam(team: TeamSnapshot, name: string, step: 'prepared' | 'launch', current: () => boolean): Promise<void>;
	remember(agent: IKnownAgent, prepare?: () => Promise<void>): Promise<void>;
	noteRunning(names: readonly string[]): void;
	setRemoved(names: readonly string[]): void;
	ensureRecord(): Promise<void>;
	setGoal(goal: string): Promise<void>;
	savePlan(plan: IPlan, base: IPlan, current?: () => boolean, initialGoal?: string, finish?: { owner: string; work: IAgentWork; passed: boolean }): Promise<void>;
	publishReminder(agent: string, work: IAgentWork, current: () => boolean, publish: () => Promise<void>): Promise<boolean>;
	/** Of an agent that was started here. */
	setWork(agent: string, work: IAgentWork, goal?: string, expected?: IAgentWork, current?: () => boolean): Promise<void>;
	/** The latest first. Of the open project, or of all if none is open. */
	earlier(): Promise<readonly IEarlierSession[]>;
	/** A second window on the same project, with a session of its own. */
	openNew(): Promise<void>;
	/** In this window if it has no agents yet, else in a new one. */
	continue(session: IEarlierSession): Promise<void>;
	delete(id: string): Promise<void>;
}

/**
 * Whether a file holds a record as Sona writes it. Anything that runs as the person can write it, and names of agents become
 * names of files and arguments of a program.
 */
export function isRecord(record: unknown): record is ISessionRecord {
	const text = (value: unknown): value is string => typeof value === 'string';
	const all = <T>(value: unknown, is: (one: T) => boolean) => Array.isArray(value) && value.every(is);
	const folder = (value: unknown) => { try { return text(value) && URI.parse(value, true).scheme === Schemas.file; } catch { return false; } };
	const work = (value: Partial<IAgentWork> | undefined) => value === undefined || !!value && [value.role, value.roleId ?? '', value.instructions ?? '', value.reviewRound ?? '', value.objective, value.doneWhen].every(text) && (value.assignmentBase === undefined || commitId(value.assignmentBase)) && (value.planTask === undefined || Number.isSafeInteger(value.planTask) && value.planTask > 0) && [value.remind, value.reached ?? false, value.reminded ?? false].every(is => typeof is === 'boolean');
	const { folders, used, agents, running, removed, goal, plan, team } = (record ?? {}) as Partial<ISessionRecord>;
	return all(folders, folder) && !!folders?.length && typeof used === 'number' && all(running, isAgentName) && all(removed, isAgentName) && text(goal ?? '') && (plan === undefined || validPlan(plan))
		&& Array.isArray(agents) && (team === undefined || snapshotShape(team)
			&& [team.pending, team.prepared].every(list => new Set(list).size === list.length && list.every(name => agents.some(a => a?.name === name))))
		&& new Set(agents.map(agent => agent?.name)).size === agents.length
		// It works in a folder of the session, which the list shows, and nowhere else.
		&& all<IKnownAgent>(agents, agent => !!agent && (agent.isolated === undefined || agent.isolated === false || agent.isolated === true && supportsWorktree(agent.host)) && (agent.inference === undefined || ['model', 'server', 'pi'].includes(agent.host) && typeof agent.inference === 'string' && /^[a-f0-9]{24}$/.test(agent.inference)) && isAgentName(agent.name) && HOSTS.some(({ id }) => id === agent.host) && all(agent.tasksFrom, isAgentName) && folders.includes(agent.folder) && isPlainFolder(URI.parse(agent.folder)) && work(agent.work));
}

export function memberContext(record: ISessionRecord | undefined, name: string): string {
	const template = record?.team?.template;
	return template?.members.some(m => m.slot === name) ? template.context : '';
}

/** A terminal puts something else in place of `${...}` in its folder, so an agent would not work where Sona says. */
export function isPlainFolder(folder: URI): boolean {
	return folder.scheme === Schemas.file && !folder.fsPath.includes('${');
}

/** Before Sona writes a file of a session: neither it nor a folder on the way may lead somewhere else. */
export async function refuseLinks(fileService: IFileService, home: URI, ...path: string[]): Promise<void> {
	for (let i = 0; i <= path.length; i++) {
		const at = joinPath(home, ...path.slice(0, i));
		if ((await fileService.stat(at).catch(() => undefined))?.isSymbolicLink) {
			throw new Error(`${at.fsPath} is a link to another place. Sona does not write there.`);
		}
	}
}

// EM interprets an empty brief as a withdrawal. Publish only complete files, including
// reminders that EM can consume immediately and records read during a window reload.
export async function writeSessionFile(files: IFileService, home: URI, path: readonly string[], text: string): Promise<void> {
	await refuseLinks(files, home, ...path);
	await files.writeFile(joinPath(home, ...path), VSBuffer.fromString(text), { atomic: { postfix: '.' + generateUuid() + '.tmp' } });
}

export const eventStorageKey = (id: string) => 'sona.events.v1.' + id;
const SESSION = 'elasticMessage.session';
const RECORD = 'sona.json';

export class AgentSessions extends Disposable implements IAgentSessions {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;
	private readonly planChanged = this._register(new Emitter<void>());
	readonly onDidChangePlan = this.planChanged.event;

	readonly ready: Promise<void>;
	private _id = '';
	get id(): string { return this._id; }
	private sessions!: URI;
	get home(): URI { return joinPath(this.sessions, this._id); }
	private _record: ISessionRecord | undefined;
	get record(): ISessionRecord | undefined { return this._record; }
	private interrupted: readonly IKnownAgent[] = [];
	/** Being started, and not yet seen by the engine. They count as running, also if the window closes before. */
	private readonly starting = new Set<string>();
	private readonly writes = this._register(new Queue<void>());
	private ending = false;

	constructor(
		@IElasticMessageService private readonly service: IElasticMessageService,
		@IFileService private readonly fileService: IFileService,
		@IStorageService private readonly storageService: IStorageService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@ILifecycleService private readonly lifecycleService: ILifecycleService,
		@IHostService private readonly hostService: IHostService,
		@IWorkspacesService private readonly workspacesService: IWorkspacesService,
		@IWorkspaceTrustManagementService private readonly trustService: IWorkspaceTrustManagementService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		// The agents end with the window. That they ran is what continuing needs to know.
		this._register(lifecycleService.onWillShutdown(event => {
			this.ending = true;
			event.join(this.writes.whenIdle(), { id: 'join.agentSessions', label: 'Agents' });
		}));
		this.ready = this.find();
	}

	private async find(): Promise<void> {
		this.sessions = URI.file(await this.service.getHome());
		const reloaded = this.lifecycleService.startupKind === StartupKind.ReloadedWindow;
		const kept = reloaded ? this.storageService.get(SESSION, StorageScope.WORKSPACE) : undefined;
		// A window that Sona opened for a session is on a file in the folder with the name of that session.
		const file = this.workspaceContextService.getWorkspace().configuration;
		const own = file && isEqual(dirname(dirname(file)), this.windows) ? basename(dirname(file)) : undefined;
		if (file && own) {
			this.workspacesService.removeRecentlyOpened([file]).catch(error => this.logService.warn('[elasticMessage]', error));
		}
		await this.use([own, kept].find(id => id && SESSION_ID.test(id)) ?? generateUuid().slice(0, 8), !reloaded);
	}

	private get windows(): URI {
		return joinPath(dirname(this.sessions), 'windows');
	}

	private async use(id: string, start: boolean): Promise<void> {
		const record = await this.read(id);
		this._id = id;
		this._record = record;
		this.interrupted = start && record ? record.agents.filter(agent => record.running.includes(agent.name) && !record.team?.pending.includes(agent.name)) : [];
		this.starting.clear();
		this.interrupted.forEach(({ name }) => this.starting.add(name));
		this.storageService.store(SESSION, id, StorageScope.WORKSPACE, StorageTarget.MACHINE);
	}

	private async read(id: string): Promise<ISessionRecord | undefined> {
		try {
			const record = JSON.parse((await this.fileService.readFile(joinPath(this.sessions, id, RECORD))).value.toString());
			if (isRecord(record)) {
				return record;
			}
			this.logService.warn('[elasticMessage]', `The record of session ${id} is not as Sona writes it, and is not used.`);
			return undefined;
		} catch {
			return undefined;
		}
	}

	private folders(): string[] {
		return this.workspaceContextService.getWorkspace().folders.filter(folder => folder.uri.scheme === Schemas.file).map(folder => folder.uri.toString());
	}

	// Compute each update inside the queue. A later write must not serialize a
	// failed proposal, even when it changes an unrelated part of the session.
	private change(update: (before: ISessionRecord) => Partial<ISessionRecord> | undefined, force = false, prepare?: () => Promise<void>): Promise<void> {
		if (this.ending) {
			return Promise.reject(new Error('The session is closing.'));
		}
		const home = this.home;
		const saved = this.writes.queue(async () => {
			if (!isEqual(home, this.home)) { throw new Error('The session changed.'); }
			await prepare?.();
			const before = this._record ?? { folders: this.folders(), used: 0, agents: [], running: [], removed: [] };
			const patch = update(before);
			if (!patch) { return; }
			const after = { ...before, ...patch };
			if (!force && this._record && equals(before, after)) { return; }
			const record = { ...after, used: Date.now() };
			await writeSessionFile(this.fileService, home, [RECORD], JSON.stringify(record));
			this._record = record;
			if (record.plan && record.plan !== before.plan) {
				this.planChanged.fire();
			}
		});
		saved.catch(error => this.logService.error('[elasticMessage]', error));
		return saved;
	}

	async ensureRecord(): Promise<void> {
		if (!this.folders().length) { throw new Error('Open a project before saving rules.'); }
		await this.change(() => ({}));
	}

	async savePlan(plan: IPlan, base: IPlan, current?: () => boolean, initialGoal?: string, finish?: { owner: string; work: IAgentWork; passed: boolean }): Promise<void> {
		checkPlan(plan);
		if (!this._record && !this.folders().length) {
			throw new Error('Open a project folder to save a plan.');
		}
		await this.change(before => {
			// Check the editor's original snapshot after earlier writes have settled.
			if (current && !current() || (before.plan ?? emptyPlan) !== base) {
				throw new Error('Plan changed. Reopen the current plan and reapply your edits.');
			}
			if (initialGoal !== undefined && before.goal && before.goal !== initialGoal) { throw new Error('The session goal changed.'); }
			preserveHistory(base, plan);
			// Commit the evidence and release the exact assignment in one queued session write.
			if (finish && before.agents.find(a => a.name === finish.owner)?.work !== finish.work) { throw new Error('The assignment changed during verification.'); }
			// A reopened task needs a new assignment. Leave any later objective of the same owner alone.
			const reopened = new Set(base.tasks.filter(t => t.done && plan.tasks.some(n => n.id === t.id && !n.done)).map(t => t.id));
			const agents = finish || reopened.size ? before.agents.map(a => {
				if (finish?.owner === a.name && finish.passed) { return { ...a, work: { ...finish.work, reached: true, reminded: false } }; }
				if (!a.work || (finish?.owner !== a.name && (!a.work.planTask || !reopened.has(a.work.planTask)))) { return a; }
				const { role, roleId, instructions } = a.work;
				return { ...a, work: { role, roleId, instructions, objective: '', doneWhen: '', remind: false } };
			}) : before.agents;
			return { agents, ...initialGoal !== undefined ? { goal: initialGoal } : {}, plan: before.plan && !equals(scope(before.plan), scope(plan)) ? resetReviews(plan) : plan };
		}, true);
	}

	// Serialize the final handoff with plan, goal and assignment commits. EM can
	// take the file immediately, so nothing fallible may follow publication.
	async publishReminder(agent: string, work: IAgentWork, current: () => boolean, publish: () => Promise<void>): Promise<boolean> {
		const home = this.home;
		let published = false;
		await this.writes.queue(async () => {
			const before = this._record;
			const known = before?.agents.find(a => a.name === agent);
			if (this.ending || !isEqual(home, this.home) || !before || known?.work !== work || !current()) {
				return;
			}
			const record = work.reminded ? before : {
				...before, used: Date.now(),
				agents: before.agents.map(a => a === known ? { ...a, work: { ...work, reminded: true } } : a)
			};
			if (record !== before) {
				await writeSessionFile(this.fileService, home, [RECORD], JSON.stringify(record));
			}
			try {
				await publish();
			} catch (error) {
				if (record !== before) {
					await writeSessionFile(this.fileService, home, [RECORD], JSON.stringify(before));
				}
				throw error;
			}
			this._record = record;
			published = true;
		});
		return published;
	}

	takeInterrupted(): readonly IKnownAgent[] {
		const agents = this.interrupted;
		this.interrupted = [];
		return agents;
	}

	/** No existing plan, roster or automation is replaced. The entire reviewed
	 * configuration is committed with one atomic record write before launching. */
	async installTeam(team: TeamSnapshot, agents: readonly IKnownAgent[], plan: IPlan, current: () => boolean, goal?: string): Promise<void> {
		checkPlan(plan);
		await this.change(before => {
			const occupied = this._record && (goal === undefined || !canFormTeam(before) || before.goal && goal !== before.goal);
			if (occupied || !current() || !this.trustService.isWorkspaceTrusted() ||
				!isRecord({ ...before, team, agents, plan }) || !equals(team.pending, agents.map(a => a.name))) {
				throw new Error('The session changed or is in use. Choose a new session and review the Team again.');
			}
			return { team, agents, plan, goal };
		}, true, async () => {
			if (this._record && goal !== undefined && canFormTeam(this._record) && JSON.stringify(this._record) === JSON.stringify(await this.read(this.id))) { return; }
			if (await this.fileService.exists(joinPath(this.home, RECORD))) { throw new Error('This session already has a record. Choose a new session.'); }
		});
	}

	async advanceTeam(team: TeamSnapshot, name: string, step: 'prepared' | 'launch', current: () => boolean): Promise<void> {
		await this.change(before => {
			const member = before.agents.find(a => a.name === name);
			if (!current() || !this.trustService.isWorkspaceTrusted() || before.team !== team || !team.pending.includes(name) || before.removed.includes(name) ||
				!member || (step === 'prepared' ? !member.isolated || team.prepared.includes(name) : !!member.isolated !== team.prepared.includes(name))) {
				throw new Error('The Team changed. Review the remaining members before continuing.');
			}
			return { team: step === 'prepared' ? { ...team, prepared: [...team.prepared, name] } :
				{ ...team, pending: team.pending.filter(n => n !== name) } };
		});
	}

	remember(agent: IKnownAgent, prepare?: () => Promise<void>): Promise<void> {
		return this.change(({ folders, agents }) => {
			const work = agent.work ?? agents.find(({ name }) => name === agent.name)?.work;
			return {
				folders: [...new Set([...folders, agent.folder])],
				agents: [...agents.filter(({ name }) => name !== agent.name), work ? { ...agent, work } : agent]
			};
		}, false, async () => {
			if (this._record?.team?.pending.includes(agent.name)) { throw new Error('Resume the pending launch from Teams.'); }
			this.starting.add(agent.name);
			await prepare?.();
		}).catch(error => { this.starting.delete(agent.name); throw error; });
	}

	noteRunning(names: readonly string[]): void {
		if (this.ending) { return; }
		names.forEach(name => this.starting.delete(name));
		const running = new Set([...names, ...this.starting]);
		this.change(({ agents }) => agents.length ? { running: agents.map(({ name }) => name).filter(name => running.has(name)) } : undefined);
	}

	setRemoved(names: readonly string[]): void {
		if (this.ending) { return; }
		names.forEach(name => this.starting.delete(name));
		this.change(() => ({ removed: names }));
	}

	setGoal(goal: string): Promise<void> {
		return this.change(before => goal === (before.goal ?? '') ? undefined : {
			goal, plan: before.plan && resetReviews(before.plan)
		});
	}

	setWork(agent: string, work: IAgentWork, goal?: string, expected?: IAgentWork, current?: () => boolean): Promise<void> {
		return this.change(before => {
			const known = before.agents.find(a => a.name === agent);
			// Completion can race a reminder receipt for the same assignment.
			// A changed objective or completion state still invalidates the update.
			if (current && !current() || !known || expected && known.work !== expected && !equals(known.work, { ...expected, reminded: known.work?.reminded })) {
				throw new Error('The assignment changed. Check the current objective.');
			}
			return {
				...goal !== undefined && goal !== (before.goal ?? '') ? { goal, plan: before.plan && resetReviews(before.plan) } : {},
				agents: before.agents.map(a => a === known ? { ...a, work } : a)
			};
		});
	}

	async earlier(): Promise<readonly IEarlierSession[]> {
		await this.ready;
		const [open, ids] = await Promise.all([
			this.service.getOpen(),
			this.fileService.resolve(this.sessions).then(({ children }) => (children ?? []).map(({ name }) => name).filter(name => SESSION_ID.test(name) && name !== this.id), () => []),
		]);
		const here = this.folders();
		const found: IEarlierSession[] = [];
		for (const [i, record] of (await Promise.all(ids.map(id => this.read(id)))).entries()) {
			if (record && (!here.length || record.folders.some(folder => here.includes(folder)))) {
				found.push({ ...record, id: ids[i], open: open.includes(ids[i]) });
			}
		}
		return found.sort((a, b) => b.used - a.used);
	}

	async openNew(): Promise<void> {
		await this.ready;
		await this.openWindow(generateUuid().slice(0, 8), this.folders(), false);
	}

	async continue(session: IEarlierSession): Promise<void> {
		await this.ready;
		await this.writes.whenIdle();
		const here = this.folders();
		const file = this.workspaceContextService.getWorkspace().configuration;
		const managed = file && isEqual(dirname(dirname(file)), this.windows);
		if (!managed && here.length && !this._record && equals([...here].sort(), [...session.folders].sort())) {
			await this.writes.queue(async () => {
				if (this._record || this.ending) { throw new Error('The current session changed. Try again.'); }
				await this.use(session.id, true);
			});
			this._onDidChange.fire();
		} else {
			await this.openWindow(session.id, session.folders, !here.length);
		}
	}

	/** The editor shows a folder in one window only, so another window on it needs a workspace file. */
	private async openWindow(id: string, folders: readonly string[], here: boolean): Promise<void> {
		if (!folders.length) {
			throw new Error('Open a project folder to start a session.');
		}
		const paths = folders.map(folder => URI.parse(folder));
		const name = `${basename(paths[0])}.code-workspace`;
		const file = joinPath(this.windows, id, name);
		await writeSessionFile(this.fileService, this.windows, [id, name], JSON.stringify({ folders: paths.map(({ fsPath }) => ({ path: fsPath })) }, undefined, '\t'));
		// Only this file, which Sona wrote. Whether the project is trusted is asked as always.
		await this.trustService.setUrisTrust([file], true);
		await this.hostService.openWindow([{ workspaceUri: file }], here ? { forceReuseWindow: true } : { forceNewWindow: true });
	}

	async delete(id: string): Promise<void> {
		await this.ready;
		if (!SESSION_ID.test(id) || id === this.id || (await this.service.getOpen()).includes(id)) {
			throw new Error('This session is open.');
		}
		const window = joinPath(this.windows, id);
		if (await this.fileService.exists(window)) {
			const files = (await this.fileService.resolve(window)).children ?? [];
			await this.trustService.setUrisTrust(files.map(({ resource }) => resource), false);
			await this.fileService.del(window, { recursive: true });
		}
		await this.fileService.del(joinPath(this.sessions, id), { recursive: true });
		this.storageService.remove(eventStorageKey(id), StorageScope.PROFILE);
		this.storageService.remove('sona.meetings.v1.' + id, StorageScope.PROFILE);
		this.storageService.remove('sona.orchestrator.v1.' + id, StorageScope.PROFILE);
	}
}

// Finishing a sibling or opening another review leaves the agreed scope unchanged.
function scope(plan: IPlan) {
	return { ...plan, specs: undefined, tasks: plan.tasks.map(t => ({ ...t, done: false, evidence: undefined, verification: undefined, legacyCompletion: undefined, prerequisiteDecisions: undefined, planningHold: undefined, mr: t.mr && { ...t.mr, round: undefined } })) };
}

function resetReviews(plan: IPlan): IPlan {
	return { ...plan, tasks: plan.tasks.map(t => !t.done && t.mr?.round ? { ...t, mr: { ...t.mr, round: undefined } } : t) };
}
