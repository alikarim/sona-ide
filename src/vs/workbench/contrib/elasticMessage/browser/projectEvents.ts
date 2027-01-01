// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { SequencerByKey } from '../../../../base/common/async.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IElasticMessageService } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import { initialAutomation } from './teamSession.js';
import { Meetings } from './meetings.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { IAgentGoals } from './agentGoals.js';
import { eventStorageKey, IAgentSessions, writeSessionFile } from './agentSessions.js';
import { due, guard, ProjectEvent, Rule, Schedule, signals, timed, transitions, validate } from './eventRules.js';
import { IOrchestrator, Orchestrator } from './orchestrator.js';
import { IProjectSnapshot, IProjectState } from './projectState.js';

interface Entry {
	at: number;
	event: string;
	target?: string;
	rule?: string;
	result: string;
}
interface Book {
	rules: Schedule[];
	log: Entry[];
}
export const IProjectEvents = createDecorator<ProjectEvents>('sonaEvents');
export class ProjectEvents extends Disposable {
	declare readonly _serviceBrand: undefined;
	readonly meetings: Meetings;
	private readonly changed = this._register(new Emitter<void>());
	readonly onDidChange = this.changed.event;
	private readonly writes = new SequencerByKey<string>();
	private previous?: IProjectSnapshot;
	private active = new Set<string>();
	private session = '';
	private book: Book = { rules: [], log: [] };
	private readonly idleSince = new Map<string, { at: number; pid: number }>();
	private pending = new Set<string>();
	private get key() { return eventStorageKey(this.session); }
	get rules(): readonly Schedule[] { return this.book.rules; }
	get log(): readonly Entry[] { return this.book.log; }
	get id() { return this.session; }
	get targets() { return this.sessions.record?.agents ?? []; }

	constructor(
		@IProjectState private readonly project: IProjectState,
		@IAgentSessions private readonly sessions: IAgentSessions,
		@IAgentGoals private readonly goals: IAgentGoals,
		@IStorageService private readonly storage: IStorageService,
		@INotificationService private readonly notifications: INotificationService,
		@IFileService private readonly files: IFileService,
		@IWorkspaceTrustManagementService private readonly trust: IWorkspaceTrustManagementService,
		@IOrchestrator readonly orchestrator: Orchestrator,
		@IElasticMessageService em: IElasticMessageService
	) {
		super();
		this.meetings = this._register(new Meetings(project, sessions, storage, files, notifications, trust, em, orchestrator));
		this._register(project.onDidChange(() => this.tick()));
		this._register(goals.onDidChange(() => {
			// Goal edits can arrive between samples. During a shared refresh the new
			// snapshot is already on its way to tick(), after AgentGoals.look().
			if (this.previous === project.snapshot) { project.refresh(); }
		}));
		sessions.ready.then(() => { if (!this._store.isDisposed) { project.refresh(); } });
	}

	seedTeam(): void {
		const snapshot = this.sessions.record?.team;
		if (!snapshot || this.session !== this.sessions.id || this.book.rules.length) { throw new Error('The session or automation changed.'); }
		const { review, schedules } = initialAutomation(snapshot);
		this.orchestrator.seedTeam(review);
		this.book.rules = schedules;
		this.commit();
		this.project.refresh();
	}

	async save(rule: Rule, resetRuns = false) {
		const id = this.session;
		if (!id || id !== this.sessions.id) { throw new Error('Wait for this session to open.'); }
		const error = validate(rule);
		if (error) { throw new Error(error); }
		if (!this.sessions.record) { await this.sessions.ensureRecord(); }
		if (id !== this.session || id !== this.sessions.id) { throw new Error('The session changed.'); }
		const old = this.rules.find(r => r.id === rule.id);
		if (!old && this.rules.length >= 50) { throw new Error('This session already has 50 rules.'); }
		const rearmed = old?.when === 'once' && !old.enabled && rule.when === 'once' && rule.enabled
			&& old.next !== rule.next && rule.next! > Date.now();
		const next = { ...rule, count: resetRuns || rearmed ? 0 : old?.count ?? 0, last: old?.last };
		if (next.action === 'start_meeting' && next.logOnly) { throw new Error('Review the draft in Meetings before scheduling.'); }
		if (old?.count && !next.count) {
			this.record({ at: Date.now(), event: rule.when, rule: rule.name, result: rearmed ? 'One-time rule rescheduled' : 'Run count reset' });
		}
		if (old) { this.book.rules[this.book.rules.indexOf(old)] = next; }
		else { this.book.rules.push(next); }
		this.commit();
		this.project.refresh();
		return next;
	}

	remove(rule: Schedule) {
		this.book.rules = this.rules.filter(r => r !== rule);
		this.commit();
		this.project.refresh();
	}

	run(rule: Schedule) {
		if (!this.rules.includes(rule) || !rule.enabled) { return; }
		this.dispatch(rule, { kind: 'manual' }, Date.now());
		this.commit();
	}

	private commit() {
		const { session, book } = this;
		if (!session) { return; }
		this.storage.store(this.key, JSON.stringify(book), StorageScope.PROFILE, StorageTarget.MACHINE);
		const home = this.sessions.home;
		const last = book.log[0];
		if (last) {
			this.writes.queue(session, async () => {
				if (last !== book.log[0]) { return; }
				await writeSessionFile(this.files, home, ['events.jsonl'], book.log.slice().reverse().map(e => JSON.stringify(e)).join('\n') + '\n');
			}).catch(() => this.notifications.warn('Could not save the Events log to the session folder.'));
		}
		this.changed.fire();
	}

	private record(entry: Entry) {
		this.book.log.unshift(entry);
		this.book.log.length = Math.min(300, this.book.log.length);
	}

	private tick() {
		const s = this.project.snapshot;
		if (!s.session || s.session !== this.sessions.id) { return; }
		const opening = this.session !== s.session;
		if (opening) {
			this.session = s.session;
			this.previous = undefined;
			this.active.clear();
			this.idleSince.clear();
			this.pending = new Set();
			const saved = this.storage.getObject<Book>(this.key, StorageScope.PROFILE);
			this.book = { rules: saved?.rules?.filter(r => !validate(r) && Number.isSafeInteger(r.count) && r.count >= 0).slice(0, 50) ?? [], log: saved?.log?.slice(0, 300) ?? [] };
			if (!saved && this.sessions.record?.team) {
				try { this.book.rules = initialAutomation(this.sessions.record.team).schedules; }
				catch { this.notifications.warn('Could not restore Team rules. Review the saved Team.'); }
			}
			// Earlier versions saved simulations. Keep them as drafts until reviewed.
			for (const rule of this.book.rules) {
				if (rule.action === 'start_meeting' && rule.logOnly) { rule.enabled = false; }
			}
		}
		const verification = Math.min(this.orchestrator.check(s), this.meetings.check());
		const last = this.log[0];
		if (!s.state.connected) { this.idleSince.clear(); }
		if (s.state.connected) {
			for (const a of s.state.agents) {
				if (a.state !== 'idle' || !a.pid) { this.idleSince.delete(a.name); }
				else if (this.idleSince.get(a.name)?.pid !== a.pid) { this.idleSince.set(a.name, { at: s.at, pid: a.pid }); }
			}
			const now = signals(s, name => this.goals.hasStopped(name));
			const events = this.previous ? [...transitions(this.previous, s), ...now.filter(e => !this.active.has(JSON.stringify(e)))] : [];
			this.active = new Set(now.map(e => JSON.stringify(e)));
			this.previous = s;
			for (const event of events) {
				this.record({ at: s.at, event: event.kind, target: event.agent, result: event.task ? 'T' + event.task : 'Observed' });
				for (const r of this.rules) {
					if (!r.enabled || r.when !== event.kind || event.task && r.task && event.task !== r.task) { continue; }
					const target = this.target(r);
					if ((event.agent || event.kind === 'process.leftover') && (r.agent || r.task) && target !== event.agent) { continue; }
					this.dispatch(r, event, s.at);
				}
			}
		}
		let deadline = verification;
		for (const r of this.rules) {
			const outcome = due(r, s.at, opening);
			if (outcome === 'run') { this.dispatch(r, { kind: r.when }, s.at); }
			if (outcome === 'missed') { this.record({ at: s.at, event: r.when, rule: r.name, result: 'Missed while inactive' }); }
			if (r.enabled && timed(r.when) && r.next) { deadline = Math.min(deadline, r.next); }
		}
		this.project.setEventDeadline(deadline);
		if (last !== this.log[0]) { this.commit(); }
		else if (opening) { this.changed.fire(); }
	}

	private target(rule: Rule) {
		return rule.task ? this.project.snapshot.plan?.tasks.find(t => t.id === rule.task)?.owner : rule.agent;
	}

	private dispatch(r: Schedule, e: ProjectEvent, at: number) {
		const s = this.project.snapshot;
		const name = this.target(r) ?? e.agent ?? '';
		const work = this.goals.workOf(name);
		const task = s.plan?.tasks.find(t => t.id === (r.task ?? e.task ?? work?.planTask));
		const idle = this.idleSince.get(name)?.at;
		const fields = new Map([['idle_duration', idle === undefined ? '' : Math.floor((at - idle) / 1000) + 's'], ['agent', name], ['event', e.kind], ['task', task ? 'T' + task.id + ' ' + task.title : ''], ['objective', work?.objective ?? '']]);
		let missing = false;
		const meeting = r.action === 'start_meeting';
		const message = meeting ? r.text : r.text.replace(/\{\{(\w+)\}\}/g, (_, key) => {
			const value = fields.get(key);
			if (!value) { missing = true; }
			return value ?? '';
		}).trim();
		const log = (result: string) => this.record({ at, event: e.kind, rule: r.name, target: name, result });
		const instruct = r.action === 'instruct_agent';
		const review = r.action === 'orchestrator_cycle';
		const reason = r.count >= r.max ? 'Run limit reached'
			: r.last !== undefined && at - r.last < r.cooldown * 60000 ? 'Cooldown'
			: r.task && !this.target(r) ? 'Task has no owner'
			: missing ? 'Missing template value'
			: !message || message.length > 3000 ? 'Empty or oversized instruction'
			: instruct && this.project.meeting?.has(name) ? 'In meeting'
			: !instruct ? undefined
			: !this.trust.isWorkspaceTrusted() ? 'Workspace untrusted'
			: this.pending.has(name) || this.rules.some(other => other.action === 'instruct_agent' && !other.logOnly && this.target(other) === name && other.last !== undefined && at - other.last < 60000) ? 'Recent instruction'
			: r.when === 'agent.idle' && work?.remind ? 'Goal reminder enabled'
			: guard(s, name, work, r.task);
		if (reason) { return log('Skipped · ' + reason); }
		if (r.logOnly) { return log('Log Only · ' + (review ? 'Would review' : instruct ? 'Would instruct' : 'Would notify')); }
		if (meeting) {
			if (!this.trust.isWorkspaceTrusted() || this.pending.size) { return log('Skipped · untrusted workspace or instruction pending'); }
			const reason = this.meetings.start(r, at, () => {
				r.last = at;
				r.count++;
				if (r.when === 'once') { r.enabled = false; }
				this.commit();
			});
			return log(reason ? 'Skipped · ' + reason : 'Meeting started');
		}
		if (review) {
			const reason = this.orchestrator.blocked();
			if (reason) { return log('Skipped · ' + reason); }
			const book = this.book;
			const current = () => this.book === book && this.rules.includes(r) && !this._store.isDisposed;
			log('Review requested');
			const charge = () => {
				r.last = at;
				r.count++;
				this.commit();
			};
			this.orchestrator.review(r.name, { ...e, agent: name || e.agent, task: r.task ?? e.task }, message, agent => this.idleSince.get(agent)?.at, current, charge, r).then(result => {
				if (this.book !== book || this._store.isDisposed) { return; }
				this.record({ at: Date.now(), event: e.kind, rule: r.name, target: name, result });
				this.commit();
			});
			return;
		}
		r.last = at;
		if (!instruct) {
			r.count++;
			// Notifications interpret Markdown links. Keep rule and task text inert.
			this.notifications.info((r.name + ' — ' + message).replaceAll('[', '［'));
			return log('Notified');
		}
		const pid = s.state.agents.find(a => a.name === name)?.pid;
		const book = this.book;
		const pending = this.pending;
		pending.add(name);
		log('Dispatching');
		const current = () => {
			const snapshot = this.project.snapshot;
			return !this._store.isDisposed && this.book === book && this.rules.includes(r) && s.session === this.sessions.id
				&& !this.project.meeting?.has(name) && this.trust.isWorkspaceTrusted() && snapshot.state.agents.some(a => a.name === name && a.pid === pid)
				&& !guard(snapshot, name, this.goals.workOf(name), r.task);
		};
		const finish = (queued: boolean) => {
			pending.delete(name);
			if (this.book !== book || this._store.isDisposed) { return; }
			// The attempt starts cooldown immediately. Only a published brief uses a run.
			const saved = this.rules.find(rule => rule.id === r.id);
			if (queued && saved) { saved.count++; }
			const result = queued ? 'Queued for pickup' : 'Not sent · check assignment or pending reminder';
			this.record({ at: Date.now(), event: e.kind, rule: r.name, target: name, result });
			this.commit();
		};
		this.goals.remind(name, message, current).then(() => finish(true), () => finish(false));
	}
}
