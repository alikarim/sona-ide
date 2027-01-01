// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { equals } from '../../../../base/common/objects.js';
import { URI } from '../../../../base/common/uri.js';
import { IElasticMessageService } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { ITerminalService } from '../../terminal/browser/terminal.js';
import { IAgentGoals } from './agentGoals.js';
import { canFormTeam, IAgentSessions, IKnownAgent, isPlainFolder } from './agentSessions.js';
import { inferenceFor, openTerminal } from './agentTerminals.js';
import { IElasticMessageModel } from './elasticMessageModel.js';
import { approvedPlan, checkBriefs, WorkReview } from './goalPlanning.js';
import { emptyPlan, IPlan } from './plan.js';
import { IProjectEvents } from './projectEvents.js';
import { IProjectState } from './projectState.js';
import { pendingMembers } from './teamSession.js';
import { TeamSnapshot } from './teamSchema.js';
import { prepareTeam, Team, TeamEnvironment } from './teams.js';

export interface LaunchReview {
	session: string;
	folder: string;
	team: Team;
	agents: readonly IKnownAgent[];
	plan: IPlan;
	branch: string;
	head: string;
	resume?: TeamSnapshot;
	planning?: WorkReview;
}

/** Reuse individual-agent terminal, telemetry, adapter and brief handling. Session
 * writes are serialized by AgentSessions. Only the caller holding the current snapshot
 * can claim the next member, even with two editors showing the same sheet. */
export function teamLauncher(accessor: ServicesAccessor) {
	const sessions = accessor.get(IAgentSessions);
	const trust = accessor.get(IWorkspaceTrustManagementService);
	const workspace = accessor.get(IWorkspaceContextService);
	const events = accessor.get(IProjectEvents);
	const engine = accessor.get(IElasticMessageService);
	const project = accessor.get(IProjectState);
	const model = accessor.get(IElasticMessageModel);
	const goals = accessor.get(IAgentGoals);
	const terminals = accessor.get(ITerminalService);
	const editors = accessor.get(IEditorGroupsService);
	const log = accessor.get(ILogService);
	const current = (session: string, folder: string) => sessions.id === session && events.id === session && trust.isWorkspaceTrusted() &&
		workspace.getWorkspace().folders.some(f => isPlainFolder(f.uri) && f.uri.toString() === folder);

	async function inspect(team: Team, folder: string, readEnv: () => Promise<TeamEnvironment>, resume?: TeamSnapshot, planning?: WorkReview): Promise<LaunchReview> {
		await sessions.ready;
		const session = sessions.id;
		if (!folder || !current(session, folder)) { throw new Error('Choose a local folder in a trusted workspace.'); }
		const record = sessions.record;
		if (resume) {
			if (planning || !equals(team, resume.template) || record?.team !== resume || !resume.pending.length || !record.plan) { throw new Error('The pending Team changed. Reopen the launch sheet.'); }
		} else if (record && (!planning || !canFormTeam(record) || record.goal && record.goal !== planning.draft.goal) || events.rules.length || model.allAgents.length) {
			throw new Error('Start a new session for this Team. The current session will be kept.');
		}
		const env = resume ? undefined : await readEnv();
		const initial = env ? prepareTeam(team, env) : undefined;
		const agents: readonly IKnownAgent[] = initial ? initial.members.map(a => ({ ...a, folder })) : pendingMembers(record!, resume!);
		if (!agents.length || agents.some(a => a.folder !== folder || record?.removed.includes(a.name) || model.allAgents.some(live => live.name === a.name))) {
			throw new Error('A pending slot is in use, removed or outside this project. Inspect the session before continuing.');
		}
		const base = await engine.checkTeam(URI.parse(folder).fsPath, session, agents.map(a => ({
			name: a.name, host: a.host, inference: a.inference, isolated: !!a.isolated, prepared: !!resume?.prepared.includes(a.name)
		})));
		if (!current(session, folder) || sessions.record?.team !== resume || !resume && sessions.record !== record) { throw new Error('The session changed during preflight.'); }
		if (resume && agents.some(a => a.isolated) &&
			(resume.head !== base.head || resume.branch !== base.branch)) { throw new Error('The Git branch or HEAD changed since launch. Inspect the remaining worktrees and the original base before resuming.'); }
		let plan = env ? prepareTeam(team, env, { session, branch: base.branch }).plan : record!.plan!;
		if (planning && env) {
			const { draft } = planning;
			const reviewed = approvedPlan(draft, planning, env.roles, emptyPlan, plan.tasks.map(t => t.owner));
			if (!equals(plan.tasks.map(t => [t.owner, t.title, t.doneWhen, t.needs, !!t.mr]),
				reviewed.tasks.map(t => [t.owner, t.title, t.doneWhen, t.needs, false])) ||
				plan.tasks.some((t, i) => agents.find(a => a.name === t.owner)?.work?.roleId !== draft.tasks[i].role)) {
				throw new Error('The tasks or required roles changed. Review the work again.');
			}
			plan = { ...reviewed, definition: plan.definition };
			checkBriefs(draft.goal, plan, agents, plan.tasks[0].id);
		}
		return { session, folder, team, agents, plan, branch: resume?.branch ?? base.branch, head: resume?.head ?? base.head, resume, planning };
	}

	async function launch(approved: LaunchReview, readEnv: () => Promise<TeamEnvironment>, active: () => boolean, defer = false) {
		const { team, session, folder, agents, plan, head, branch, resume } = approved;
		const checked = await inspect(team, folder, readEnv, resume, approved.planning);
		const valid = () => current(session, folder) && active();
		if (!valid() || !equals(approved, checked)) { throw new Error('The reviewed configuration changed. Review the Team again.'); }
		if (!resume) {
			const snapshot: TeamSnapshot = { template: structuredClone(team), branch, head, started: Date.now(), pending: agents.map(a => a.name), prepared: [] };
			await sessions.installTeam(snapshot, agents, plan, () => valid() && !model.allAgents.length && !events.rules.length, approved.planning?.draft.goal);
			events.seedTeam();
			if (defer) { return 0; }
		}
		const checkouts = new Map<string, string>();
		const forAgent = (a: IKnownAgent) => valid() && sessions.record?.plan === plan && sessions.record.agents.includes(a) &&
			!sessions.record.removed.includes(a.name) && !model.allAgents.some(live => live.name === a.name);
		// Finish preparing every checkout before attempting the first terminal.
		for (const agent of agents) {
			if (!agent.isolated) { continue; }
			if (!forAgent(agent)) { throw new Error('The session changed during checkout.'); }
			const snapshot = sessions.record!.team!;
			const create = !snapshot.prepared.includes(agent.name);
			const dir = create ? await engine.agentWorktree(URI.parse(folder).fsPath, session, agent.name, true, head)
				: await engine.agentWorktree(URI.parse(folder).fsPath, session, agent.name, false);
			if (create) { await sessions.advanceTeam(snapshot, agent.name, 'prepared', () => forAgent(agent)); }
			checkouts.set(agent.name, dir);
		}
		for (const agent of agents) {
			if (!forAgent(agent)) { throw new Error('The session changed during brief preparation.'); }
			await goals.prepare(agent.name);
		}
		for (const [i, agent] of agents.entries()) {
			if (!forAgent(agent)) { throw new Error('The session changed during launch.'); }
			const snapshot = sessions.record!.team!;
			const inference = await inferenceFor(agent, engine);
			if (!forAgent(agent)) { throw new Error('The session changed during provider setup.'); }
			await openTerminal(project, agent, sessions, engine, terminals, editors, log, i > 0 || !!resume, checkouts.get(agent.name), inference, async () => {
				// Claim before crossing the terminal boundary. An ambiguous attempt
				// requires inspection, rather than automatic replay on resume.
				await sessions.advanceTeam(snapshot, agent.name, 'launch', () => forAgent(agent));
				if (!forAgent(agent)) { throw new Error('Inspect @' + agent.name + ' before restarting it.'); }
			});
		}
		return agents.length;
	}
	return { inspect, launch };
}
