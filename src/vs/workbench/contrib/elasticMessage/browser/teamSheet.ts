// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { URI } from '../../../../base/common/uri.js';
import type { WorkReview } from './goalPlanning.js';
import { HOSTS } from './agentNames.js';
import { taskChecks } from './specs.js';
import { checkLine, contractLines } from './verification.js';
import { TeamForm } from './teamForm.js';
import { LaunchReview, teamLauncher } from './teamLaunch.js';
import { TeamSnapshot } from './teamSchema.js';
import { Team, TeamEnvironment } from './teams.js';

export interface SheetOptions {
	team: Team;
	folder: string;
	resume?: TeamSnapshot;
	planning?: WorkReview;
	env: TeamEnvironment;
	readEnv(): Promise<TeamEnvironment>;
	launcher: ReturnType<typeof teamLauncher>;
	active(): boolean;
	close(): void;
	start(approved: LaunchReview, defer?: boolean): void;
}

export function launchSheet(page: HTMLElement, form: TeamForm, options: SheetOptions) {
	const { folder, team, resume, env } = options;
	clearNode(page);
	page.scrollTop = 0;
	const sheet = append(page, $('.team-body.team-sheet'));
	const header = append(sheet, $('.team-header'));
	const top = append(header, $('.team-row'));
	append(top, $('h2', undefined, (resume ? 'Resume launch · ' : 'Start Team · ') + team.name));
	form.button(top, options.planning ? 'Back to plan' : 'Back to Teams', options.close);
	let ready: LaunchReview | undefined;
	const go = form.button(top, 'Start members', () => {
		if (ready && options.active()) { go.disabled = true; options.start(ready); }
	});
	go.classList.add('primary');
	const later = options.planning && form.button(top, 'Save for later', () => {
		if (ready && options.active()) { options.start(ready, true); }
	});
	if (later) { append(sheet, $('p.detail', undefined, 'Save for later adopts the goal, specification, Team and plan without starting anyone. Use Resume launch in Teams when ready.')); }
	const status = append(header, $('.team-status', { role: 'status' }));
	append(sheet, $('p', undefined, folder ? URI.parse(folder).fsPath : 'Open a project folder before launching.'));
	append(sheet, $('p.detail', undefined, resume
		? 'Only unattempted members are shown. Review previously attempted terminals separately.'
		: 'Provider changes apply to this launch only. Each worker runs with your account permissions. Shared checkouts allow edits. Roles guide behavior.'));
	const members = append(sheet, $('.team-roster'));
	const preview = append(sheet, $('.team-preview'));
	const { meetings, alerts, dollars, tokens, prompt, investigate } = team.orchestration;
	const automation = append(sheet, $('section.team-entry'));
	append(automation, $('h3', undefined, 'Orchestration'));
	append(automation, $('p.detail', undefined, resume ? 'Existing schedules and settings stay in place.' : 'Meetings, notifications and reviews start paused. Enable them in Automation.'));
	for (const m of meetings) {
		const when = m.when === 'manual' ? 'manual' : (m.when === 'once' ? 'after ' : 'every ') + m.minutes + ' min';
		append(automation, $('p', undefined, [m.name, (m.sender || 'Choose sender') + ' → ' + m.attendees.join(', '), when, m.rounds + ' round(s)', m.facilitator ?? 'human', m.agenda].join(' · ')));
	}
	for (const a of alerts) { append(automation, $('p', undefined, [a.when, a.target, a.text].join(' · '))); }
	append(automation, $('p', undefined, 'Orchestrator · ' + (investigate ? 'propose questions' : 'observe') + ' · ' + tokens + ' tokens · $' + dollars));
	append(automation, $('p.detail', undefined, prompt));
	let generation = 0;
	async function check() {
		const attempt = ++generation;
		go.disabled = true;
		if (later) { later.disabled = true; }
		ready = undefined;
		clearNode(preview);
		status.textContent = 'Checking workspace, providers and permissions…';
		try {
			const result = await options.launcher.inspect(structuredClone(team), folder, options.readEnv, resume, options.planning);
			if (!options.active() || attempt !== generation) { return; }
			status.classList.remove('problem');
			status.textContent = 'Ready · ' + result.session + (result.head ? ' · ' + (result.branch || 'detached') + ' · ' + result.head.slice(0, 12) : '');
			const plan = append(preview, $('section.team-entry'));
			append(plan, $('h3', undefined, 'Plan'));
			append(plan, $('p.detail', undefined, 'Assign work separately in Plan. Starting members does not submit tasks or approve changes.'));
			if (result.planning) {
				append(plan, $('p', undefined, result.planning.draft.goal + ' · Work reviewed by ' + result.planning.by));
				for (const [i, r] of result.planning.draft.requirements.entries()) {
					append(plan, $('p.detail', undefined, 'R' + (i + 1) + ' · ' + r.rule + ' · Given ' + r.given + ' · When ' + r.when + ' · Then ' + r.then + (r.test ? ' · ' + r.test : '') + (r.design ? ' · ' + r.design : '')));
				}
			}
			if (result.plan.definition) { append(plan, $('p', undefined, result.plan.definition)); }
			for (const task of result.plan.tasks) {
				append(plan, $('p', undefined, '#' + task.id + ' · ' + task.title + ' · @' + task.owner + (task.needs.length ? ' · after ' + task.needs.join(', ') : '') + ' · ' + task.doneWhen));
				if (task.links?.length) { append(plan, $('p.detail', undefined, task.links.join(' · '))); }
				for (const line of contractLines(task)) { append(plan, $('p.detail', undefined, line)); }
				for (const c of taskChecks(result.plan, task)) { append(plan, $('p.detail', undefined, checkLine(c.key, c.check))); }
				if (task.mr) { append(plan, $('p', undefined, task.mr.source + ' → ' + task.mr.target + ' · approval from ' + task.mr.reviewers.join(', '))); }
			}
			const briefs = append(preview, $('details.team-entry'));
			append(briefs, $('summary', undefined, 'Review the expanded member instructions'));
			for (const a of result.agents) {
				append(briefs, $('h3', undefined, '@' + a.name));
				append(briefs, $('p', undefined, a.work?.instructions || 'No role instructions.'));
			}
			ready = result;
			go.textContent = 'Start ' + result.agents.length + (result.agents.length === 1 ? ' member' : ' members');
			go.disabled = false;
			if (later) { later.disabled = false; }
		} catch (error) {
			if (attempt !== generation || !options.active()) { return; }
			status.classList.add('problem');
			status.textContent = error instanceof Error ? error.message : String(error);
		}
	}
	for (const m of team.members) {
		if (resume && !resume.pending.includes(m.slot)) { continue; }
		const section = append(members, $('section.team-entry'));
		append(section, $('h3', undefined, '@' + m.slot + ' · ' + (env.roles.find(r => r.id === m.role)?.name ?? m.role)));
		const row = append(section, $('.team-grid'));
		const host = form.select(row, 'Provider for @' + m.slot, m.host, HOSTS, v => {
			m.host = v;
			m.model = '';
			modelPicker();
			void check();
		});
		host.disabled = !!resume;
		const managed = append(row, $('div'));
		function modelPicker() {
			clearNode(managed);
			if (m.host !== 'model' && m.host !== 'server') { return; }
			const models = env.models.filter(i => (i.runtime === 'API') === (m.host === 'server'));
			form.select(managed, 'Model for @' + m.slot, m.model, models.map(i => ({ id: i.id, label: i.name })), v => {
				m.model = v;
				void check();
			}).disabled = !!resume;
		}
		modelPicker();
		append(section, $('p', undefined, [m.isolated ? 'Separate worktree' : m.host === 'model' || m.host === 'server' ? 'No local shell' : 'Shared checkout',
			m.tasksFrom.length ? 'Accepts tasks from ' + m.tasksFrom.join(', ') : 'No task senders', m.remind ? 'Remind once' : 'Reminders off'].join(' · ')));
	}
	void check();
}
