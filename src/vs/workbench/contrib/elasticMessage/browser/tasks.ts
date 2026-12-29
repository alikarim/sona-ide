/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { IEmMessage, IEmRequest } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import { firstLine, IEmThread, needsPerson, stopTitle } from './elasticMessageModel.js';

/** `closed`: it is over, and no agent said how. The person closed it, or it ran out of time. */
export type TaskState = 'waiting' | 'working' | 'needsYou' | 'done' | 'failed' | 'declined' | 'cancelled' | 'closed';

/** A task that one agent gave another, put together from what was written and what the broker says is open. */
export interface ITask {
	readonly id: string;
	readonly thread: string;
	readonly title: string;
	readonly from: string;
	/** Who is responsible. */
	readonly to: string;
	readonly state: TaskState;
	readonly decision?: string;
	readonly asked: number;
	readonly accepted?: number;
	readonly ended?: number;
	/** The last thing that the responsible agent wrote about it, in one line. */
	readonly note: string;
}

const ENDS: Readonly<Record<string, TaskState>> = { done: 'done', failed: 'failed', decline: 'declined', cancel: 'cancelled' };

/** A new task is read as a message a moment before the broker is asked again what is open. */
const JUST_NOW = 5000;

export function isOpen({ state }: ITask): boolean {
	return state === 'waiting' || state === 'working' || state === 'needsYou';
}

/** The newest first. Only what the messages say: nothing is estimated. */
export function tasksOf(threads: readonly IEmThread[], requests: readonly IEmRequest[], now: number): ITask[] {
	const open = new Map(requests.filter(({ kind }) => kind === 'task').map(request => [request.id, request]));
	const tasks: ITask[] = [];
	for (const { messages } of threads) {
		const answers = new Map<string, IEmMessage[]>();
		for (const message of messages) {
			if (message.reply_to) {
				answers.set(message.reply_to, [...answers.get(message.reply_to) ?? [], message]);
			}
		}
		for (const { id, thread, kind, from, to, parts, created_at } of messages) {
			if (kind !== 'task') {
				continue;
			}
			const request = open.get(id);
			open.delete(id);
			const asked = Date.parse(created_at);
			const about = (answers.get(id) ?? []).filter(answer => answer.from === to[0] || answer.from === from && answer.kind === 'cancel');
			const accepted = about.find(answer => answer.kind === 'accept');
			const end = request ? undefined : about.findLast(answer => ENDS[answer.kind]);
			const last = about.findLast(answer => answer.from === to[0]);
			tasks.push({
				id, thread, from, to: to[0], asked,
				title: firstLine(parts),
				...(request ? statusOf(request) : { state: end ? ENDS[end.kind] : now - asked < JUST_NOW ? 'waiting' : 'closed' }),
				accepted: accepted && Date.parse(accepted.created_at),
				ended: end && Date.parse(end.created_at),
				note: last ? firstLine(last.parts) : '',
			});
		}
	}
	// Open, but so old that its message is not read yet.
	for (const request of open.values()) {
		tasks.push({ id: request.id, thread: request.thread, from: request.from, to: request.to, title: firstLine(request.parts), ...statusOf(request), asked: (request.history.at(0)?.at ?? now / 1000) * 1000, note: '' });
	}
	return tasks.sort((a, b) => b.asked - a.asked);
}

function statusOf(request: IEmRequest): Pick<ITask, 'state' | 'decision'> {
	return needsPerson(request) ? { state: 'needsYou', decision: stopTitle(request) } : { state: request.state === 'accepted' ? 'working' : 'waiting' };
}

export function taskStateLabel(state: TaskState): string {
	switch (state) {
		case 'waiting': return localize('task.waiting', "Waiting");
		case 'working': return localize('task.working', "In Progress");
		case 'needsYou': return localize('task.needsYou', "Needs You");
		case 'done': return localize('task.done', "Done");
		case 'failed': return localize('task.failed', "Failed");
		case 'declined': return localize('task.declined', "Declined");
		case 'cancelled': return localize('task.cancelled', "Cancelled");
		case 'closed': return localize('task.closed', "Closed");
	}
}

/** One column of the chart: a day, or a week if there are many. */
export interface IPeriod {
	readonly from: number;
	/** Not part of it. */
	readonly to: number;
	readonly done: number;
}

/** The last one ends with today. Days begin at midnight here, also when the clock is changed. */
export function periodsOf(tasks: readonly ITask[], days: number, now: number): IPeriod[] {
	const length = days > 31 ? 7 : 1;
	const count = Math.ceil(days / length);
	const today = new Date(now);
	const midnight = (daysAgo: number) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysAgo).getTime();
	return Array.from({ length: count }, (_, i) => {
		const from = midnight((count - i) * length - 1);
		const to = midnight((count - i - 1) * length - 1);
		return { from, to, done: tasks.filter(({ state, ended }) => state === 'done' && ended !== undefined && ended >= from && ended < to).length };
	});
}

/** In the middle of the times from accepting a task to finishing it: one that took all night does not move it. */
export function typicalTime(tasks: readonly ITask[]): number | undefined {
	const times = tasks.flatMap(({ state, accepted, asked, ended }) => state === 'done' && ended !== undefined ? [ended - (accepted ?? asked)] : []).sort((a, b) => a - b);
	const middle = times.length >> 1;
	return !times.length ? undefined : times.length % 2 ? times[middle] : (times[middle - 1] + times[middle]) / 2;
}

export function durationLabel(ms: number): string {
	const minutes = Math.round(ms / 60_000);
	const hours = Math.floor(minutes / 60);
	return ms < 59_500 ? localize('duration.seconds', "{0} sec", Math.max(1, Math.round(ms / 1000)))
		: hours < 1 ? localize('duration.minutes', "{0} min", minutes)
			: hours < 48 ? localize('duration.hours', "{0} hr {1} min", hours, minutes % 60)
				: localize('duration.days', "{0} days", Math.round(hours / 24));
}
