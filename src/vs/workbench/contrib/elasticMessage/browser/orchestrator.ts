// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { SequencerByKey } from '../../../../base/common/async.js';
import { hash } from '../../../../base/common/hash.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IElasticMessageService } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { IAgentGoals } from './agentGoals.js';
import { IAgentRoles } from './agentRoles.js';
import { initialAutomation } from './teamSession.js';
import { IAgentSessions, ISessionRecord, writeSessionFile } from './agentSessions.js';
import { ProjectEvent, unavailable } from './eventRules.js';
import { eligible, fits, initialReview, questions, recommendation, Recommendation, ReviewSettings, reviewPrompt, Spend, validReview } from './orchestration.js';
import { GroupChats, IGroupChats } from './groupChats.js';
import { criteria, objective } from './plan.js';
import { IProjectSnapshot, IProjectState } from './projectState.js';

interface Intervention {
	at: number;
	rule: string;
	status: string;
	summary?: string;
	target?: string;
	message?: string;
	groupId?: string;
	deadline?: number;
	issued?: number;
	tokens?: number;
	cost?: number;
	estimated?: boolean;
}
interface Ledger extends Spend {
	config: ReviewSettings;
	history: Intervention[];
	asks: { target: string; issued: number }[];
}
interface Proposal {
	decision: Exclude<Recommendation, { action: 'observe' }>;
	entry: Intervention;
	record: ISessionRecord;
	pid: number;
}
export const questionLimit = 2;
export const questionInterval = 10 * 60 * 1000;
const fresh = (): Ledger => ({ config: { ...initialReview }, tokens: 0, dollars: 0, history: [], asks: [] });
export const IOrchestrator = createDecorator<Orchestrator>('sonaOrchestrator');

export class Orchestrator extends Disposable {
	declare readonly _serviceBrand: undefined;
	private readonly changes = this._register(new Emitter<void>());
	readonly onDidChange = this.changes.event;
	private readonly writes = new SequencerByKey<string>();
	private contextVersion = 0;
	private session = '';
	private data = fresh();
	private intervals = new WeakMap<object, number>();
	private previous?: Map<string, string>;
	private proposal?: Proposal;
	private running = false;
	get busy() { return this.running; }
	get ledger(): Readonly<Ledger> { return this.data; }
	get pending() { return this.proposal; }
	get paired() {
		const target = this.pending?.decision.agent;
		return target && this.groups.access([target]);
	}
	get senders() {
		return this.project.snapshot.state.agents.filter(a => a.name !== this.pending?.decision.agent && a.pid && this.available(a.name));
	}
	constructor(
		@IAgentSessions private readonly sessions: IAgentSessions,
		@IAgentGoals private readonly goals: IAgentGoals,
		@IProjectState private readonly project: IProjectState,
		@IAgentRoles private readonly roles: IAgentRoles,
		@IElasticMessageService private readonly service: IElasticMessageService,
		@IStorageService private readonly storage: IStorageService,
		@INotificationService private readonly notifications: INotificationService,
		@IFileService private readonly files: IFileService,
		@IWorkspaceTrustManagementService private readonly trust: IWorkspaceTrustManagementService,
		@IDialogService private readonly dialogs: IDialogService,
		@IGroupChats readonly groups: GroupChats
	) {
		super();
		this._register(roles.onDidChangeContext(() => { this.contextVersion++; this.previous = undefined; this.dismiss(); }));
	}

	private get key() { return 'sona.orchestrator.v1.' + this.session; }
	private save() {
		if (!this.session || this.session !== this.sessions.id || this._store.isDisposed) { return; }
		const { history } = this.data;
		while (history.length > 100) {
			const i = history.findLastIndex(h => !h.deadline && h !== this.proposal?.entry);
			if (i < 0) { break; }
			history.splice(i, 1);
		}
		this.storage.store(this.key, JSON.stringify(this.data), StorageScope.PROFILE, StorageTarget.MACHINE);
		const home = this.sessions.home;
		const text = history.slice().reverse().map(({ summary, ...row }) => JSON.stringify(row)).join('\n');
		this.writes.queue(this.session, () => writeSessionFile(this.files, home, ['interventions.jsonl'], text + '\n'))
			.catch(() => this.notifications.warn('Could not save the intervention history.'));
		this.changes.fire();
	}

	seedTeam(config: ReviewSettings): void {
		if (!this.session || this.session !== this.sessions.id || !validReview(config) || config.enabled) { throw new Error('Session or review settings changed.'); }
		this.data.config = { ...config };
		this.save();
	}

	async configure(config: ReviewSettings) {
		if (!validReview(config)) { throw new Error('Check the model, limits and review prompt. API models require a positive maximum price.'); }
		const session = this.session;
		if (!session || !this.trust.isWorkspaceTrusted()) { throw new Error('Open a trusted project first.'); }
		await this.sessions.ensureRecord();
		if (session !== this.sessions.id || this.session !== session) { throw new Error('Session changed.'); }
		this.dismiss();
		this.intervals = new WeakMap();
		this.data.config = { ...config };
		this.previous = undefined;
		this.save();
	}

	check(snapshot: IProjectSnapshot): number {
		if (snapshot.session !== this.session) {
			this.session = snapshot.session;
			this.previous = undefined;
			this.proposal = undefined;
			const saved = this.storage.getObject<Ledger>(this.key, StorageScope.PROFILE);
			this.data = saved && validReview(saved.config) && Array.isArray(saved.history) && Array.isArray(saved.asks) && Number.isSafeInteger(saved.tokens) && saved.tokens >= 0 && Number.isFinite(saved.dollars) && saved.dollars >= 0 ? saved : fresh();
			if (!saved && this.sessions.record?.team) {
				try { this.data.config = initialAutomation(this.sessions.record.team).review; }
				catch { /* Keep reviews paused with defaults for an invalid snapshot. */ }
			}
			for (const row of this.data.history) {
				if (row.status === 'Reviewing' || row.status === 'Applying') { this.data.config.enabled = false; row.status = 'Interrupted · inspect before resuming'; }
				if (row.status === 'Proposed') { row.status = 'Expired on reload'; }
			}
			this.changes.fire();
		}
		let next = Infinity;
		let changed = false;
		for (const row of this.data.history) {
			if (!row.deadline) { continue; }
			// A coalesced update can arrive after the timer was due. Check visible replies first.
			const turn = row.groupId && this.groups.find(row.groupId)?.turns[0];
			if (turn && (turn.status === 'skipped' || turn.status === 'absent' || turn.status === 'cancelled')) {
				row.status = 'Question ' + turn.status + ' · check Chat';
				row.deadline = undefined;
				changed = true;
				continue;
			}
			if (turn && turn.agent === row.target && turn.sent && !row.message) {
				row.message = turn.sent;
				changed = true;
			}
			const reply = row.groupId ? turn && turn.agent === row.target && turn.sent === row.message && turn.answer : row.message && this.project.model.threads.some(t => t.messages.some(m => m.reply_to === row.message && m.kind === 'reply' && m.from === row.target));
			if (reply || snapshot.at >= row.deadline) {
				row.status = reply ? 'Verified · reply received' : 'Deadline passed · check Conversations';
				row.deadline = undefined;
				if (!reply) { this.notifications.warn('Orchestrator could not verify the reply. Check Conversations.'); }
				changed = true;
			} else { next = Math.min(next, row.deadline); }
		}
		if (changed) { this.save(); }
		return next;
	}

	blocked(minutes = false) {
		if (this.project.meeting && !minutes) { return 'Meeting in progress'; }
		const { config } = this.data;
		if (!config.enabled || !validReview(config)) { return 'Orchestrator paused'; }
		if (!this.trust.isWorkspaceTrusted() || this.session !== this.sessions.id || !this.project.snapshot.state.connected) { return 'Project unavailable'; }
		if (this.running || this.pending) { return 'Review or approval pending'; }
		if (!fits(config, this.data, 1)) { return 'Review budget reached'; }
		return undefined;
	}

	draftMinutes(name: string, prompt: string, current: () => boolean, accept: (text: string) => void) {
		return this.review('Meeting · ' + name, { kind: 'manual' }, prompt, () => undefined, current, undefined, undefined, accept);
	}

	async review(rule: string, event: ProjectEvent, instruction: string, idle: (agent: string) => number | undefined, current: () => boolean, charge?: () => void, schedule?: object, minutes?: (text: string) => void): Promise<string> {
		const record = this.sessions.record;
		const reason = this.blocked(!!minutes);
		if (reason || !record) { return reason ?? 'No session'; }
		const data = this.data;
		const config = data.config;
		const version = this.contextVersion;
		const snapshot = this.project.snapshot;
		const valid = () => !this._store.isDisposed && this.data === data && this.session === this.sessions.id && config === data.config
			&& version === this.contextVersion && this.trust.isWorkspaceTrusted() && current();
		this.running = true;
		const entry: Intervention = { at: Date.now(), rule, status: 'Reviewing' };
		data.history.unshift(entry);
		this.save();
		try {
			const blocks = minutes ? [] : await Promise.all(record.folders.slice(0, 4).map(folder => this.roles.context(folder)));
			const { prompt, facts } = minutes ? { prompt: instruction, facts: new Map<string, string>() } : reviewPrompt(config, { snapshot, record, blocks, event, instruction, idle,
				open: data.history.filter(h => h.deadline || h.status.startsWith('Deadline')).map(h => [h.target, h.status, h.deadline].join(' ')) }, this.previous);
			if (!valid() || record.plan !== this.sessions.record?.plan) { return entry.status = 'Superseded'; }
			const fingerprint = hash([...facts]);
			if (event.kind === 'interval' && schedule && this.intervals.get(schedule) === fingerprint) { return entry.status = 'Skipped · no material change'; }
			// Reserve conservatively before I/O. Unknown usage retains the reservation and pauses further calls.
			const reserve = new TextEncoder().encode(prompt).length + 768;
			if (prompt.length > 20000 || !fits(config, data, reserve)) {
				config.enabled = false;
				return entry.status = 'Paused · review exceeds context or remaining budget';
			}
			const prior = { tokens: data.tokens, dollars: data.dollars };
			data.tokens += reserve;
			if (config.external) { data.dollars += reserve * config.rate / 1e6; }
			charge?.();
			this.save();
			await this.storage.flush();
			if (!valid() || !this.project.snapshot.state.connected || record.plan !== this.sessions.record?.plan) { Object.assign(data, prior); return entry.status = 'Superseded'; }
			const result = await this.service.reviewProject(this.session, config.model, config.external, prompt);
			if (!result.tokens) { throw new Error('Meter unavailable'); }
			entry.tokens = result.tokens;
			entry.estimated = result.cost === undefined;
			entry.cost = result.cost ?? result.tokens * config.rate / 1e6;
			data.tokens = prior.tokens + entry.tokens;
			data.dollars = prior.dollars + entry.cost;
			if (!valid()) { return entry.status = 'Superseded'; }
			if (!fits(config, data, 1)) { config.enabled = false; return entry.status = 'Paused · budget reached'; }
			if (minutes) {
				minutes(result.text);
				return entry.status = 'Meeting minutes drafted';
			}
			const decision = recommendation(result.text);
			this.previous = facts;
			if (event.kind === 'interval' && schedule) { this.intervals.set(schedule, fingerprint); }
			entry.summary = decision.summary;
			if (decision.action === 'observe' || !config.investigate) { return entry.status = 'Observed'; }
			entry.target = decision.agent;
			const pid = snapshot.state.agents.find(a => a.name === decision.agent)?.pid;
			if (!pid || !this.freshTarget(decision, record, pid)) {
				const reason = unavailable(this.project.snapshot, decision.agent, decision.action === 'ask' ? 'message' : 'instruction') ?? 'stale or unavailable target';
				return entry.status = 'Skipped · ' + reason;
			}
			this.proposal = { decision, entry, record, pid };
			this.notifications.info('Orchestrator has a proposal. Review it in Events.');
			return entry.status = 'Proposed';
		} catch {
			data.config.enabled = false;
			return entry.status = 'Paused · check the model, response and usage';
		} finally {
			this.running = false;
			if (data === this.data) {
				this.save();
				if (entry.status.startsWith('Paused')) { this.notifications.warn('Orchestrator ' + entry.status.toLowerCase()); }
			}
		}
	}

	private available(name: string) { return !unavailable(this.project.snapshot, name, 'message'); }

	private freshTarget(p: Proposal['decision'], record: ISessionRecord, pid: number) {
		const now = this.sessions.record;
		const asks = this.data.asks.filter(h => h.target === p.agent);
		if (p.action === 'ask' && (asks.length >= questionLimit || asks.some(h => Date.now() - h.issued < questionInterval))) { return false; }
		return !!now && now.plan === record.plan && now.goal === record.goal && this.trust.isWorkspaceTrusted()
			&& !this._store.isDisposed && this.session === this.sessions.id && this.data.config.enabled && this.data.config.investigate
			&& now.agents.find(a => a.name === p.agent)?.work === record.agents.find(a => a.name === p.agent)?.work
			&& this.project.snapshot.state.agents.some(a => a.name === p.agent && a.pid === pid)
			&& !this.data.history.some(h => h.target === p.agent && (h.deadline || h.status.startsWith('Deadline') || h.status.startsWith('Unconfirmed')))
			&& eligible(p, this.project.snapshot, now);
	}

	dismiss() {
		if (!this.proposal) { return; }
		this.proposal.entry.status = 'Dismissed';
		this.proposal = undefined;
		this.save();
	}

	detail(p: Proposal) {
		const d = p.decision;
		if (d.action === 'ask') { return questions[d.topic]; }
		const t = p.record.plan!.tasks.find(t => t.id === d.task)!;
		return (d.action === 'owner' ? 'Set Plan owner to ' : 'Assign objective to ') + d.agent + '\n' + objective(t) + '\n' + criteria(p.record.plan!, t);
	}

	async approve(p: Proposal, from?: string) {
		if (this.project.meeting || this.running || p !== this.proposal) { return; }
		const { decision: d, entry, record, pid } = p;
		const sender = this.senders.find(a => a.name === from);
		const paired = d.action === 'ask' && from === '@sona';
		const access = paired && this.paired;
		if (d.action === 'ask' && !sender && !access) { return; }
		const confirmation = await this.dialogs.confirm({
			message: d.action === 'ask' ? 'Ask ' + d.agent + ' as ' + from + '?' : 'Apply this change?',
			detail: this.detail(p) + (paired ? '\nSend one read-only invitation in a new group as the paired sona client.' : ''), primaryButton: d.action === 'ask' ? 'Send question' : 'Apply'
		});
		if (this.project.meeting || !confirmation.confirmed || this.running || p !== this.proposal) { return; }
		this.running = true;
		const version = this.contextVersion;
		this.proposal = undefined;
		const data = this.data;
		const config = data.config;
		const valid = () => this.data === data && config === data.config && this.contextVersion === version && this.freshTarget(d, record, pid);
		entry.status = 'Applying';
		this.save();
		try {
			await this.storage.flush();
			if (!valid()) { entry.status = 'Superseded'; return; }
			if (d.action === 'ask') {
				const reserve = () => {
					entry.issued = Date.now();
					data.asks.push({ target: d.agent, issued: entry.issued });
					entry.deadline = entry.issued + config.verify * 60000;
					entry.status = 'Awaiting reply';
				};
				if (paired) {
					const current = this.groups.access([d.agent]);
					if (!current || !access || access.ticket !== current.ticket || access.scope.project !== current.scope.project || access.scope.folder !== current.scope.folder) {
						entry.status = 'Pairing changed · review again';
						return;
					}
					const group = this.groups.create(current.scope, 'Review · ' + d.agent, [d.agent]);
					entry.groupId = group.id;
					// Persist the approved budget reservation with the group before dispatch.
					reserve();
					this.save();
					this.groups.post(group, questions[d.topic], [d.agent], false, () =>
						this.data === data && config === data.config && this.contextVersion === version && this.sessions.record === record && !this.project.meeting);
				} else {
					if (!this.senders.some(a => a.name === from && a.pid === sender?.pid) || from === d.agent) { entry.status = 'Sender unavailable'; return; }
					entry.message = await this.service.sendDraft(this.session, from!, sender!.pid!, { to: d.agent, kind: 'ask', text: questions[d.topic] });
					reserve();
				}
			} else {
				const plan = record.plan!;
				const t = plan.tasks.find(t => t.id === d.task)!;
				if (d.action === 'owner') {
					await this.sessions.savePlan({ ...plan, tasks: plan.tasks.map(item => item === t ? { ...item, owner: d.agent } : item) }, plan, valid);
					entry.status = 'Owner updated';
				} else {
					const w = this.goals.workOf(d.agent);
					await this.goals.set(d.agent, this.goals.goal, { role: w?.role ?? '', roleId: w?.roleId, instructions: w?.instructions,
						planTask: t.id, objective: objective(t), doneWhen: criteria(plan, t), remind: !!record.team?.template.members.find(m => m.slot === d.agent)?.remind }, valid);
					entry.status = 'Objective assigned';
				}
			}
		} catch { entry.status = 'Unconfirmed · inspect before retrying'; }
		finally {
			this.running = false;
			if (data === this.data) { this.save(); this.project.refresh(); }
		}
	}
}
