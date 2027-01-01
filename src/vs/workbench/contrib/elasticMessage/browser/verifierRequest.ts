// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { $, append } from '../../../../base/browser/dom.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { equals } from '../../../../base/common/objects.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import type { ITaskCheckout } from '../../../../platform/elasticMessage/common/taskScope.js';
import type { IAgentSessions, IAgentWork } from './agentSessions.js';
import { unavailable } from './eventRules.js';
import type { GroupChats } from './groupChats.js';
import type { Group } from './groupTurns.js';
import { Findings, readFindings, readOnlyNotice, VerificationBatch } from './independentVerification.js';
import { IPlan, IPlanTask, matchesTask } from './plan.js';
import type { IProjectState } from './projectState.js';
import type { IVerifierSource } from './taskEvidence.js';
import { Button, scopeSummary } from './verificationView.js';

export interface VerifierBinding {
	readonly session: string;
	readonly project: string;
	readonly folder: string;
	readonly ticket: string;
	readonly verifier: string;
	readonly pid: number;
	readonly ownerPid: number;
	readonly work: IAgentWork;
	readonly plan: IPlan;
}

export interface VerifierRequest {
	readonly binding: VerifierBinding;
	readonly checkout: ITaskCheckout;
	readonly batches: readonly VerificationBatch[];
	group?: Group;
}

export interface Proposal extends Findings {
	readonly source: IVerifierSource;
	readonly request: VerifierRequest;
}

/** Bind to the live assignment and pairing. Tickets and proposed verdicts stay in memory. */
export function verifierBinding(sessions: IAgentSessions, project: IProjectState, groups: GroupChats, task: IPlanTask, folder: string, verifier: string): VerifierBinding | undefined {
	const record = sessions.record;
	const access = groups.access([verifier]);
	if (!record?.plan || !access || access.scope.name !== 'sona' || access.scope.session !== sessions.id ||
		access.scope.folder !== folder || task.done || !record.plan.tasks.includes(task) ||
		verifier === task.owner || verifier === 'sona' || record.removed.includes(verifier) || record.removed.includes(task.owner)) { return; }
	const worker = record.agents.find(a => a.name === verifier);
	const owner = record.agents.find(a => a.name === task.owner);
	const work = owner?.work;
	if (!worker?.folder || worker.folder !== owner?.folder || !work || !matchesTask(task, work, record.plan) ||
		worker.work?.objective && !worker.work.reached || project.meeting?.has(verifier)) { return; }
	const s = project.snapshot;
	const pid = s.state.agents.find(a => a.name === verifier && a.project === access.scope.project && a.state !== 'gone')?.pid;
	const ownerPid = s.state.agents.find(a => a.name === task.owner && a.project === access.scope.project && a.state !== 'gone')?.pid;
	if (s.session !== sessions.id || !s.state.connected || !pid || !ownerPid || pid === ownerPid) { return; }
	return { session: sessions.id, project: access.scope.project, folder, ticket: access.ticket, verifier, pid, ownerPid, work, plan: record.plan };
}

export function sameBinding(a: VerifierBinding, b: VerifierBinding | undefined): boolean {
	return !!b && a.session === b.session && a.project === b.project && a.folder === b.folder && a.ticket === b.ticket &&
		a.verifier === b.verifier && a.pid === b.pid && a.ownerPid === b.ownerPid && a.work === b.work && a.plan === b.plan;
}

function answer(request: VerifierRequest, index: number): Findings | undefined {
	const batch = request.batches[index], turn = request.group?.turns[index];
	if (!turn) { return; }
	if (!turn.verification || turn.id !== batch.id || turn.agent !== request.binding.verifier || turn.pid !== request.binding.pid ||
		turn.text !== batch.text || turn.cancel || turn.cancelled) { throw new Error('The verification question changed.'); }
	if (turn.status === 'checking' || turn.status === 'waiting') { return; }
	const reply = request.group!.posts.find(p => p.kind === 'answer' && p.author === turn.agent && p.id === turn.answer);
	if (turn.status !== 'answered' || !turn.sent || !reply) { throw new Error(turn.note || 'No confirmed reply.'); }
	return readFindings(batch, reply.text);
}

export function proposalFor(request: VerifierRequest): Proposal {
	const group = request.group;
	if (!group || group.turns.length !== request.batches.length) { throw new Error('Wait for every batch.'); }
	const results = request.batches.map((_, i) => {
		const result = answer(request, i);
		if (!result) { throw new Error('Wait for every batch.'); }
		return result;
	});
	const stages = new Set(results.map(r => r.failureStage).filter(Boolean));
	return { request, source: { agent: request.binding.verifier, messages: group.turns.map(t => ({ request: t.sent!, reply: t.answer! })) },
		checks: results.flatMap(r => r.checks), failureStage: stages.size === 1 ? [...stages][0] : undefined };
}

export function requestView(parent: HTMLElement, controls: DisposableStore, task: IPlanTask, request: VerifierRequest,
	groups: GroupChats, project: IProjectState, dialogs: IDialogService, button: Button, current: () => boolean, recheck: () => Promise<void>,
	review: (p: Proposal) => void, close: () => void) {
	const { binding, batches } = request;
	const { verifier, pid } = binding;
	append(parent, $('h2', undefined, 'Verify T' + task.id + ' with @' + verifier));
	append(parent, $('p.scope-warning', undefined, readOnlyNotice));
	append(parent, $('p', undefined, '@sona → @' + verifier + ' · ' + binding.folder + ' · ' + batches.length + (batches.length === 1 ? ' question' : ' questions')));
	append(parent, $('p.detail', undefined, 'Review each exact message before sending. Each approved question can consume a turn. No automatic sends. Results are proposals until you confirm them.'));
	append(parent, $('p.detail', undefined, scopeSummary(request.checkout.audit)));
	const notice = append(parent, $('p.scope-warning', { role: 'status' }));
	const rows = batches.map((batch, index) => {
		const card = append(parent, $('article'));
		const name = 'Batch ' + (index + 1) + ' of ' + batches.length;
		append(card, $('strong', undefined, name + ' · ' + batch.text.length + ' / 4000 · ' + batch.keys.join(', ')));
		append(card, $('pre.verifier-message', undefined, batch.text));
		const feedback = append(card, $('p', { role: 'status' }));
		const send = button(append(card, $('.line')), 'Send batch ' + (index + 1) + '…', async () => {
			const allowed = () => current() && (request.group?.turns.length ?? 0) === index &&
				batches.slice(0, index).every((_, i) => answer(request, i)) && !unavailable(project.snapshot, verifier, 'message');
			if (!allowed()) { throw new Error('Check the assignment, earlier replies and verifier availability.'); }
			if (!(await dialogs.confirm({ message: 'Ask @' + verifier + ' as @sona?', detail: name + ' · ' + batch.keys.join(', ') + '\n' +
				binding.folder + '\n' + readOnlyNotice + '\nSend the displayed question only.', primaryButton: 'Send batch' })).confirmed) { return; }
			await recheck();
			if (!allowed()) { throw new Error('The request changed. Start a fresh verification.'); }
			request.group ??= groups.create(groups.access([verifier])!.scope, 'Verify T' + task.id + ' · ' + verifier, [verifier]);
			groups.askVerification(request.group, verifier, pid, batch.id, batch.text, current);
		}, true);
		return { send, feedback };
	});
	const actions = append(parent, $('.line'));
	const accept = button(actions, 'Review findings…', async () => {
		await recheck();
		review(proposalFor(request));
	}, true);
	button(actions, 'Back to Plan', close);
	append(parent, $('p.detail', undefined, 'Leaving discards this preview. Sent questions remain in Chat, where you can check delivery or cancel a pending question.'));
	const update = () => {
		const live = current();
		let complete = live;
		const reason = unavailable(project.snapshot, verifier, 'message');
		notice.textContent = !live ? 'Stale request. Check the assignment, revision, project, worker and pairing before starting again.' : '';
		rows.forEach(({ send, feedback }, i) => {
			const turn = request.group?.turns[i];
			send.disabled = !complete || !!turn || !!reason;
			send.hidden = !!turn;
			try {
				const result = answer(request, i);
				feedback.textContent = result ? [...result.checks.map(c => c.check + ' · ' + c.status + ' · ' + c.summary), result.failureStage].filter(Boolean).join(' / ') :
					turn ? turn.note || 'Waiting for @' + verifier + '…' : complete ? reason || 'Ready for your approval' : 'Waiting for previous batch';
				complete &&= !!result;
			} catch (error) {
				feedback.textContent = 'Cannot use this reply. ' + error.message + ' Review it in Chat or verify manually.';
				complete = false;
			}
		});
		accept.disabled = !complete;
	};
	controls.add(groups.onDidChange(update));
	controls.add(groups.direct.onDidChange(update));
	controls.add(project.onDidChange(update));
	update();
}

export function sameFindings(proposal: Findings, results: Findings) {
	return proposal.failureStage === results.failureStage && equals(proposal.checks, results.checks.map(({ check, status, summary }) => ({ check, status, summary })));
}
