/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/


import type { IEmMessage } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import type { IPlanTask } from './plan.js';

export function consensus(task: IPlanTask, messages: readonly IEmMessage[]) {
	const votes = new Map<string, { seq: number; approve: boolean; reason: string }>();
	const mr = task.mr;
	if (mr?.round) {
		for (const m of messages) {
			if (m.kind !== 'inform' || m.from === task.owner || !mr.reviewers.includes(m.from) || m.to.length !== 1 || m.to[0] !== task.owner ||
				m.parts.length !== 1 || m.parts[0].type !== 'text' || (votes.get(m.from)?.seq ?? -1) >= m.seq) {
				continue;
			}
			const match = /^SONA-MR (\S+) (\S+) (APPROVE|CHANGES) (.+)(?:\r?\n)?$/.exec(m.parts[0].text ?? '');
			if (match && match[1] === mr.round.id && match[2] === mr.round.candidate && match[4].trim()) {
				votes.set(m.from, { seq: m.seq, approve: match[3] === 'APPROVE', reason: match[4].trim() });
			}
		}
	}
	return { votes, approved: !!mr?.reviewers.length && mr.reviewers.every(name => votes.get(name)?.approve) };
}
