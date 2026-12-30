/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import type { IProviderWarning } from '../../../../platform/elasticMessage/common/telemetry.js';
import type { IProjectSnapshot } from './projectState.js';
import { IAgentGoals } from './agentGoals.js';
import { IElasticMessageModel } from './elasticMessageModel.js';

/** Shared by Monitor and its badge. A new request normally takes only seconds. */
export function worthALook(model: IElasticMessageModel, goals: IAgentGoals, now: number, snapshot?: IProjectSnapshot) {
	const { agents } = snapshot?.state ?? model.state;
	const providers = snapshot?.warnings ?? new Map<string, IProviderWarning>();
	const inspect = agents.filter(agent => {
		const observation = snapshot?.observations.get(agent.name);
		if (providers.has(agent.name) || agent.state !== 'idle' || (observation !== 'long-running' && observation !== 'unknown' && observation !== 'unsupported')) { return false; }
		const work = goals.workOf(agent.name);
		return !!work?.objective && !work.reached && !model.state.requests.some(r => r.to === agent.name || r.from === agent.name);
	});
	const blocked = agents.filter(agent => agent.state === 'blocked');
	const stopped = agents.filter(agent => goals.hasStopped(agent.name));
	const delayed = model.open.flatMap(request => {
		const gone = agents.some(agent => agent.name === request.to && agent.state === 'gone');
		const asked = (request.history.at(0)?.at ?? now / 1000) * 1000;
		return gone || request.state === 'open' && now - asked >= 10 * 60_000 ? [{ request, gone, asked }] : [];
	});
	const decisions = model.needsYou;
	return { blocked, stopped, delayed, decisions, inspect, providers, total: providers.size + inspect.length + blocked.length + stopped.length + delayed.length + decisions.length };
}

export function navigationCounts(model: IElasticMessageModel, goals: IAgentGoals, now: number, snapshot?: IProjectSnapshot) {
	if (!model.state.connected) {
		return { tasks: 0, monitor: 0, decisions: 0 };
	}
	const attention = worthALook(model, goals, now, snapshot);
	return {
		tasks: model.state.requests.filter(request => request.kind === 'task').length,
		monitor: attention.total,
		decisions: attention.decisions.length,
	};
}
