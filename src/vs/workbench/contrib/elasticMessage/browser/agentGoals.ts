/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import { SequencerByKey, timeout } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { IElasticMessageService, IEmRequest } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import { FileOperationResult, IFileService, toFileOperationResult } from '../../../../platform/files/common/files.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { LONGEST_BRIEF } from './roleContext.js';
import { IAgentSessions, IAgentWork, ISessionRecord, refuseLinks, writeSessionFile } from './agentSessions.js';
import { scopeWarnings } from './verification.js';
import { IPlan, IPlanTask, matchesTask, situation } from './plan.js';
import { IProjectState, Observation } from './projectState.js';
import { IHealthHistory } from './healthHistory.js';

export const IAgentGoals = createDecorator<IAgentGoals>('sonaGoals');

/**
 * What the agents of this session are there for. Only the person sets it. Each agent is told its own part, in a file that
 * the engine shows it (`em run --brief`): no message between agents can carry it, and nothing is typed into a terminal.
 */
export interface IAgentGoals {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	/** What this session is to achieve. */
	readonly goal: string;
	workOf(agent: string): IAgentWork | undefined;
	/** The agent rests although its objective is open, and nothing that Sona knows of explains it. */
	hasStopped(agent: string): boolean;
	setSessionGoal(goal: string, adoption?: { plan: IPlan; base: IPlan; current: () => boolean }): Promise<void>;
	set(agent: string, goal: string, work: IAgentWork, current?: () => boolean): Promise<void>;
	setReached(agent: string, reached: boolean): Promise<void>;
	/** Refresh the brief and reminders after a plan write also changed the objective. */
	afterObjectiveChange(agent: string, reached: boolean): Promise<void>;
	/** Wakes an agent that rests, with one short text. It costs a turn. */
	remind(agent: string, feedback?: string, automatic?: () => boolean, beforePublish?: () => Promise<void>): Promise<void>;
	/** Rewrite the current assignment without cancelling pending feedback. */
	refreshBrief(agent: string): Promise<void>;
	/** Before the agent starts, so that it knows what for. */
	prepare(agent: string): Promise<void>;
}

/** By then the engine has given it, or it cannot. Later it would come at the wrong time. */
const TAKEN_WITHIN = 10_000;

/** The engine leaves out what is beyond. */
export { LONGEST_BRIEF };

const REMINDER = 'You are resting, and your objective is still open. If something is left to do, go on with it. If the objective is reached, or you need something from me, say so in one or two sentences and stop.';

export function withReview(brief: string, candidate?: string): string {
	const context = candidate ? 'Sona review already open for ' + candidate + '. Do not resubmit or merge. Report blockers to the owner.\n' : '';
	return context.length + brief.length <= LONGEST_BRIEF ? context + brief : brief;
}

/** From the top down: the session, the role, the objective. It is part of every turn, so it is short. */
export function briefOf(goal: string, work: IAgentWork | undefined): string {
	const { role, instructions, objective, doneWhen, reached } = work ?? {};
	const lines = [
		goal && `What we want to achieve together: ${goal}`,
		role && `Your role: ${role}`,
		role && instructions,
		objective && !reached && `Your objective now: ${objective}`,
		objective && !reached && doneWhen && `It is reached when: ${doneWhen}`,
		objective && !reached && 'Before you begin something new, check that it serves this objective. If it is reached, or you cannot go on, say so plainly and stop. Do not look for other work.',
		objective && reached && 'Your last objective is reached. Wait for the next one.',
	].filter(Boolean);
	return lines.length ? lines.join('\n') + '\n' : '';
}

/** Something else explains why the agent rests: it waits for an answer, it owes one and the engine reminds it, or the person has to decide. */
export function isExplained(agent: string, requests: readonly IEmRequest[]): boolean {
	return requests.some(request => request.from === agent || request.to === agent);
}

interface IReminder { readonly feedback: boolean; readonly goal: string; readonly automatic: boolean }

interface IRest {
	pid?: number | null;
	observation?: Observation;
	/** Since then it rests without an explanation. Not there while it does not. */
	since: number | undefined;
	/** It has worked since this window knows it. One that has just started waits for its first words. */
	worked: boolean;
	stopped: boolean;
}

export function dispatchWarnings(record: ISessionRecord, task: IPlanTask): string[] {
	const owner = record.agents.find(a => a.name === task.owner);
	if (!owner || owner.isolated || !task.writeScope?.length) { return []; }
	return record.agents.flatMap(a => {
		if (!a.work?.planTask || a.isolated || a.folder !== owner.folder || a.name === owner.name || record.removed.includes(a.name)) { return []; }
		const other = record.plan?.tasks.find(t => t.id === a.work?.planTask && !t.done && t.owner === a.name);
		return other ? scopeWarnings([task, other]) : [];
	});
}

export class AgentGoals extends Disposable implements IAgentGoals {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;
	private lastLook?: number;
	private readonly rests = new Map<string, IRest>();
	private readonly writes = new SequencerByKey<string>();
	private readonly pending = new Map<string, IReminder>();

	constructor(
		@IAgentSessions private readonly sessions: IAgentSessions,
		@IProjectState private readonly project: IProjectState,
		@IHealthHistory private readonly history: IHealthHistory,
		@IFileService private readonly fileService: IFileService,
		@ILogService private readonly logService: ILogService,
		@IElasticMessageService private readonly engine: IElasticMessageService,
		@IDialogService private readonly dialogs: IDialogService,
		@IWorkspaceTrustManagementService private readonly trust: IWorkspaceTrustManagementService,
	) {
		super();
		this._register(sessions.onDidChange(() => { this.rests.clear(); this._onDidChange.fire(); }));
		this._register(sessions.onDidChangePlan(() => {
			for (const { name, work } of sessions.record?.agents ?? []) {
				if (work?.planTask || work?.reviewRound) {
					this.updateBrief(name, false).catch(error => this.logService.error('[elasticMessage]', error));
				}
			}
		}));
		this._register(project.onDidChange(() => this.look()));
		this.look();
	}

	get goal(): string { return this.sessions.record?.goal ?? ''; }

	workOf(agent: string): IAgentWork | undefined {
		return this.sessions.record?.agents.find(({ name }) => name === agent)?.work;
	}

	hasStopped(agent: string): boolean {
		return !!this.rests.get(agent)?.stopped;
	}

	async setSessionGoal(goal: string, adoption?: { plan: IPlan; base: IPlan; current: () => boolean }): Promise<void> {
		const agents = this.sessions.record?.agents ?? [];
		if (briefOf(goal, undefined).length > LONGEST_BRIEF || agents.some(a => briefOf(goal, a.work && { ...a.work, reached: false }).length > LONGEST_BRIEF)) {
			throw new Error('The session goal makes a brief too long.');
		}
		const changed = goal !== this.goal;
		if (adoption) {
			await this.sessions.savePlan(adoption.plan, adoption.base, adoption.current, goal);
			if (!changed) { return; }
		} else {
			await this.sessions.setGoal(goal);
		}
		// A failed write can leave only some agents up to date. Repeating Save refreshes every brief.
		await Promise.all(agents.map(a => this.updateBrief(a.name, changed)));
		this._onDidChange.fire();
	}

	async set(agent: string, goal: string, work: IAgentWork, current?: () => boolean): Promise<void> {
		if (briefOf(goal, { ...work, reached: false }).length > LONGEST_BRIEF ||
			(goal !== this.goal && this.sessions.record?.agents.some(a => a.name !== agent && briefOf(goal, a.work && { ...a.work, reached: false }).length > LONGEST_BRIEF))) {
			throw new Error('The goal and instructions exceed the 12,000-character brief limit.');
		}
		const others = goal !== this.goal;
		const before = this.workOf(agent);
		const same = before && before.objective === work.objective && before.doneWhen === work.doneWhen && (!work.planTask || work.planTask === before.planTask);
		// Manual assignment, Assign & start and approved Orchestrator assignments share this guard.
		if (work.planTask && !same) {
			const record = this.sessions.record;
			const task = record?.plan?.tasks.find(t => t.id === work.planTask);
			const owner = record?.agents.find(a => a.name === agent);
			if (!record?.plan || !task || task.owner !== agent || !owner || !matchesTask(task, work, record.plan)) { throw new Error('Review the current task before assigning.'); }
			const prior = current;
			current = () => (!prior || prior()) && this.trust.isWorkspaceTrusted() && this.sessions.record === record &&
				situation(record.plan!, task, this.project.snapshot.state, before).status === 'Ready';
			if (!current()) { throw new Error('The assignment is no longer ready in this trusted project.'); }
			const warnings = dispatchWarnings(record, task);
			if (warnings.length && !(await this.dialogs.confirm({ type: 'warning', message: 'Overlapping writes in a shared checkout',
				detail: [URI.parse(owner.folder).fsPath, ...warnings].join('\n'), primaryButton: 'Assign anyway' })).confirmed) {
				throw new Error('Assignment cancelled.');
			}
			if (!current()) { throw new Error('The assignment changed during confirmation.'); }
			const checkout = await this.engine.getTaskCheckout(URI.parse(owner.folder).fsPath, this.sessions.id, owner.name, { isolated: !!owner.isolated, paths: [] });
			work = { ...work, assignmentBase: checkout.head };
		}
		// What was reached, and that it was reminded, belongs to the objective before.
		await this.sessions.setWork(agent, { ...work, planTask: work.planTask ?? (same ? before.planTask : undefined), assignmentBase: work.assignmentBase ?? (same ? before.assignmentBase : undefined), reviewRound: work.reviewRound ?? (same ? before.reviewRound : undefined), reached: same && before.reached, reminded: same && !others && before.reminded }, goal, undefined, current);
		if (!same || others) {
			this.rests.delete(agent);
		}
		// A previous fan-out may have saved the goal but missed other recipients.
		// Refresh their briefs on retry without withdrawing unrelated feedback.
		await Promise.all((this.sessions.record?.agents ?? []).map(({ name }) => this.updateBrief(name, others || (name === agent && !same))));
		this.look();
		this._onDidChange.fire();
	}

	async setReached(agent: string, reached: boolean): Promise<void> {
		const work = this.workOf(agent);
		if (work) {
			await this.sessions.setWork(agent, { ...work, reached, reminded: false }, undefined, work);
			await this.afterObjectiveChange(agent, reached);
		}
	}

	async afterObjectiveChange(agent: string, reached: boolean): Promise<void> {
		if (reached) { this.history.record(agent, 'reached'); }
		this.rests.delete(agent);
		await this.prepare(agent);
		this.look();
		this._onDidChange.fire();
	}

	private outdated(name: string, work: IAgentWork): boolean {
		const plan = this.sessions.record?.plan;
		if (work.reviewRound) {
			return !plan?.tasks.some(t => !t.done && t.mr?.round?.id === work.reviewRound && t.mr?.reviewers.includes(name));
		}
		if (!work.planTask || work.reached) { return false; }
		const task = plan?.tasks.find(t => t.id === work.planTask);
		return !task || task.done || task.owner !== name || !matchesTask(task, work, plan);
	}

	async remind(agent: string, feedback?: string, automatic?: () => boolean, beforePublish?: () => Promise<void>): Promise<void> {
		const work = this.workOf(agent);
		if (!work?.objective || work.reached || this.outdated(agent, work)) {
			if (feedback) { throw new Error('No matching open assignment.'); }
			return;
		}
		const home = this.sessions.home;
		const key = joinPath(home, 'briefs', agent).toString();
		const token = { feedback: !!feedback?.trim(), goal: this.goal, automatic: !!automatic };
		const current = () => (!automatic || automatic()) && token.goal === this.goal && this.workOf(agent) === work && !this.outdated(agent, work);
		const stale = () => {
			if (token.feedback) {
				throw new Error('The assignment changed. Review your feedback before sending again.');
			}
		};
		await this.writes.queue(key, async () => {
			if (!current()) { return stale(); }
			// Only an ordinary wake can be replaced. The engine deletes the file on pickup.
			const previous = this.pending.get(key);
			const destination = joinPath(home, 'briefs', agent + '.now');
			if ((beforePublish || automatic || !previous || previous.feedback) && await this.fileService.exists(destination)) {
				throw new Error('The previous message is still waiting. Your draft is here. Send it again after the agent takes the first message.');
			}
			// Stage outside the session queue. Only the final rename is visible to EM.
			const name = '.' + generateUuid() + '.pending';
			const staged = joinPath(home, 'briefs', name);
			await this.write(home, name, feedback?.trim() || REMINDER);
			let published = false;
			try {
				published = await this.sessions.publishReminder(agent, work, current, async () => {
					await refuseLinks(this.fileService, home, 'briefs', agent + '.now');
					if (automatic && !automatic()) { throw new Error('The agent is no longer idle.'); }
					if (beforePublish) {
						await beforePublish();
						await refuseLinks(this.fileService, home, 'briefs', agent + '.now');
					}
					await this.fileService.move(staged, destination, !beforePublish && !automatic && !!previous && !previous.feedback);
				});
				if (!published) { return stale(); }
			} finally {
				if (!published) {
					await this.fileService.del(staged).catch(error => this.logService.error('[elasticMessage]', error));
				}
			}
			if (automatic && home.toString() === this.sessions.home.toString()) { this.history.record(agent, 'queued'); }
			this.pending.set(key, token);
			this.expire(home, agent, key, token).catch(error => this.logService.error('[elasticMessage]', error));
		});
	}

	private async expire(home: URI, agent: string, key: string, token: IReminder): Promise<void> {
		await timeout(TAKEN_WITHIN);
		await this.writes.queue(key, async () => {
			if (this.pending.get(key) === token && await this.withdraw(home, agent, key)) {
				if (token.automatic && home.toString() === this.sessions.home.toString()) { this.history.record(agent, 'expired'); }
				this.logService.warn('[elasticMessage]', `${agent} did not take its reminder.`);
			}
		});
	}

	refreshBrief(agent: string): Promise<void> {
		return this.updateBrief(agent, false);
	}

	prepare(agent: string): Promise<void> {
		return this.updateBrief(agent, true);
	}

	private updateBrief(agent: string, withdraw: boolean): Promise<void> {
		const home = this.sessions.home;
		const key = joinPath(home, 'briefs', agent).toString();
		const work = this.workOf(agent);
		const stale = work && this.outdated(agent, work);
		const task = work?.planTask ? this.sessions.record?.plan?.tasks.find(t => t.id === work.planTask) : undefined;
		const round = task?.mr?.round;
		const brief = briefOf(this.goal, work);
		const text = stale ? 'Stop this assignment. The plan or review changed. Wait for a new assignment. Do not send a vote.\n' : withReview(brief, !work?.reached ? round?.candidate : undefined);
		return this.writes.queue(key, async () => {
			const pending = this.pending.get(key);
			if (withdraw || stale || (pending && pending.goal !== this.goal)) {
				await this.withdraw(home, agent, key);
			}
			await this.write(home, agent, text);
		});
	}

	private async withdraw(home: URI, agent: string, key: string): Promise<boolean> {
		const name = agent + '.now';
		await refuseLinks(this.fileService, home, 'briefs', name);
		let removed = false;
		try {
			await this.fileService.del(joinPath(home, 'briefs', name));
			removed = true;
		} catch (error) {
			// The engine may already have taken the reminder.
			if (toFileOperationResult(error) !== FileOperationResult.FILE_NOT_FOUND) {
				throw error;
			}
		}
		this.pending.delete(key);
		return removed;
	}

	private async write(home: URI, name: string, text: string): Promise<void> {
		await writeSessionFile(this.fileService, home, ['briefs', name], text);
	}

	private look(): void {
		const { state: broker, observations, sampledAt } = this.project.snapshot;
		const now = Date.now();
		let changed = false;
		// Do not count time asleep or after a wall clock jump as observed inactivity.
		const gap = this.lastLook !== undefined && (now < this.lastLook || now - this.lastLook > 45000);
		this.lastLook = now;
		const names = new Set(broker.connected ? broker.agents.map(a => a.name) : []);
		for (const [name, rest] of this.rests) {
			if (!names.has(name)) { this.rests.delete(name); changed ||= rest.stopped; }
		}
		if (broker.connected) {
			for (const { name, state, pid } of broker.agents) {
				const previous = this.rests.get(name);
				const rest: IRest = previous && previous.pid === pid ? previous : { pid, since: undefined, worked: false, stopped: false };
				if (previous !== rest && previous?.stopped) { changed = true; }
				this.rests.set(name, rest);
				rest.worked = state !== 'gone' && (rest.worked || state === 'working');
				const work = this.workOf(name);
				const observation = observations.get(name);
				const unavailable = this.project.meeting?.has(name) || this.project.snapshot.warnings?.has(name);
				if (unavailable) {
					const home = this.sessions.home;
					const key = joinPath(home, 'briefs', name).toString();
					const pending = this.pending.get(key);
					if (pending?.automatic) {
						this.writes.queue(key, async () => {
							if (this.pending.get(key) === pending) { await this.withdraw(home, name, key); }
						}).catch(error => this.logService.error('[elasticMessage]', error));
					}
				}
				const waiting = unavailable || isExplained(name, broker.requests);
				const open = state === 'idle' && !!work?.objective && !work.reached && !this.outdated(name, work) && !waiting;
				if (open && observation !== rest.observation && (observation !== 'unknown' || rest.observation !== undefined)) {
					if (observation === 'executing' || observation === 'long-running' || observation === 'unknown') {
						this.history.record(name, observation);
					} else if (rest.observation === 'executing' || rest.observation === 'long-running') {
						this.history.record(name, 'clear');
					}
				}
				rest.observation = observation;
				const terminal = this.project.snapshot.terminals?.get(name);
				const recentInput = terminal && terminal.pid === pid && terminal.inputAt !== undefined ? terminal.inputAt : undefined;
				if (recentInput !== undefined && rest.since !== undefined && recentInput > rest.since) { rest.since = recentInput; }
				const eligible = open && !(terminal && terminal.pid === pid && terminal.exitedAt !== undefined) && (observation === 'clear' || observation === 'no-shell');
				rest.since = eligible ? (gap ? now : rest.since ?? now) : undefined;
				// Require a successful scan after the deadline before waking a terminal agent.
				const checkedAt = observation === 'clear' ? sampledAt : now;
				const stopped = rest.since !== undefined && checkedAt !== undefined && checkedAt - rest.since >= this.project.settings.idle * 1000;
				if (stopped === rest.stopped) { continue; }
				rest.stopped = stopped;
				changed = true;
				if (stopped) { this.history.record(name, 'stopped'); }
				else if (state === 'working' || state === 'blocked' || state === 'gone') { this.history.record(name, state); }
				else if (waiting) { this.history.record(name, 'waiting'); }
				if (stopped && work?.remind && !work.reminded && rest.worked) {
					const stillIdle = () => this.rests.get(name) === rest && rest.stopped && !this.project.meeting?.has(name) && this.project.snapshot.state.connected && !this.project.snapshot.warnings?.has(name);
					this.remind(name, undefined, stillIdle).catch(error => {
						if (!stillIdle()) { return; }
						this.history.record(name, 'failed');
						this.logService.error('[elasticMessage]', error);
						if (this.rests.get(name) === rest && this.workOf(name) === work && !this.pending.has(joinPath(this.sessions.home, 'briefs', name).toString())) {
							rest.since = undefined;
							this.look();
						}
					});
				}
			}
		}
		if (changed) {
			this._onDidChange.fire();
		}
	}
}
