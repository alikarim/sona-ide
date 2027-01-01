/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import './media/elasticMessage.css';
import { $, addDisposableListener, append } from '../../../../base/browser/dom.js';
import { MutableDisposable } from '../../../../base/common/lifecycle.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { fromNow } from '../../../../base/common/date.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IElasticMessageService } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { ActivityBarPosition, LayoutSettings } from '../../../services/layout/browser/layoutService.js';
import { activityWindow, IAgentActivity, IWindowSegment, sinceWhen, totalOf } from './agentActivity.js';
import { IAgentGoals } from './agentGoals.js';

import { revealAgent } from './agentTerminals.js';
import { showConversation, showDecision } from './conversationViews.js';
import { IProjectState } from './projectState.js';
import { agentStateLabel, displayName, firstLine, hostLabel, stopTitle } from './elasticMessageModel.js';
import { agentIcon } from './elasticMessageViews.js';
import { worthALook } from './navigation.js';
import { IPageContent, LivePage, PageInput } from './pages.js';
import { durationLabel } from './tasks.js';

export class MonitorInput extends PageInput {
	override get typeId(): string { return 'sona.input.monitor'; }
	override getName(): string { return localize('monitor', "Monitor"); }
	override getIcon(): ThemeIcon { return Codicon.pulse; }
}

const HOUR = 3_600_000;
const RANGES = [HOUR, 8 * HOUR, 24 * HOUR, 7 * 24 * HOUR];

/** Most commands end at once; these would only flicker. */
const SHOWN_AFTER = 5;

/** Something that the person may want to look at now. */
interface IAttention {
	readonly tone?: 'error' | 'pending' | 'warning';
	readonly key: string;
	readonly title: string;
	readonly detail: string;
	open(): void;
}

/** Who works, who rests and why, who waits for the person, and how it was before. */
export class MonitorEditor extends LivePage {

	static readonly ID = 'sona.editor.monitor';

	private range = RANGES[1];
	private readonly watching = this._register(new MutableDisposable());

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IProjectState project: IProjectState,
		@IContextViewService contextViewService: IContextViewService,
		@IElasticMessageService private readonly engine: IElasticMessageService,
		@IDialogService private readonly dialogs: IDialogService,
		@IAgentGoals private readonly goals: IAgentGoals,
		@IAgentActivity private readonly activity: IAgentActivity,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super(MonitorEditor.ID, localize('monitor', "Monitor"), group, telemetryService, themeService, storageService, project, contextViewService);
		this._register(goals.onDidChange(() => this.changed()));
		this._register(activity.onDidLoad(() => this.changed()));
	}

	protected override setEditorVisible(visible: boolean): void {
		super.setEditorVisible(visible);
		this.watching.value = visible ? this.project.watchMonitor() : undefined;
	}

	private tab = 'Overview';
	protected createFilters(container: HTMLElement): void {
		container.classList.add('monitor-filters');
		const tabs = append(container, $('.monitor-tabs', { role: 'group', 'aria-label': 'Monitor sections' }));
		const buttons = ['Overview', 'Processes', 'Usage & Cost', 'Timeline', 'All'].map(name => {
			const button = append(tabs, $<HTMLButtonElement>('button', { type: 'button', 'aria-pressed': String(name === this.tab) }, name));
			this._register(addDisposableListener(button, 'click', () => {
				this.tab = name;
				for (const other of buttons) { other.setAttribute('aria-pressed', String(other === button)); }
				this.update();
			}));
			return button;
		});
		this.select(container, localize('range', "Time"), [localize('range.hour', "Last Hour"), localize('range.hours', "Last 8 Hours"), localize('range.day', "Last 24 Hours"), localize('range.week', "Last 7 Days")], index => this.range = RANGES[index], 1);
	}

	protected getContent(now: number): IPageContent {
		const { agents, requests } = this.project.snapshot.state;
		const expired = [...(this.project.snapshot.warnings?.values() ?? [])].map(w => w.resetsAt !== undefined && w.resetsAt <= now);
		return {
			key: [this.tab, expired, this.project.settings.telemetry, this.project.snapshot.telemetry, [...this.project.snapshot.terminals ?? []], agents, requests, agents.map(({ name }) => [this.goals.workOf(name), this.goals.hasStopped(name)]), this.range, this.project.snapshot.sampledAt, [...this.project.snapshot.observations], this.activity.spans.length, Math.floor(now / 15_000)],
			draw: () => this.render(now),
		};
	}

	private render(now: number): HTMLElement[] {
		const { state } = this.project.snapshot;
		const agents = [...state.agents].sort((a, b) => Number(a.state === 'gone') - Number(b.state === 'gone') || a.name.localeCompare(b.name));
		if (!agents.length && !this.project.snapshot.inventory?.rows.length) {
			return [$('p.detail', undefined, state.connected ? localize('monitor.empty', "No agent works in this session yet. From the first one on, this page shows who works, rests or waits.") : state.problem ?? localize('connecting', "Connecting to the Elastic Message broker…"))];
		}
		if (this.tab === 'Processes' || this.tab === 'Usage & Cost') {
			const content = this.tab === 'Processes' ? this.processOverview(now) : this.usage();
			return content.length ? content : [$('p.detail', undefined, this.tab === 'Processes' ? 'No processes observed.' : 'No usage samples. Enable local reporting in Project Context → Monitoring.')];
		}
		const from = now - this.range;
		const spans = this.activity.spans;
		const rows = agents.map(agent => ({ agent, ...activityWindow(spans, agent.name, from, now) }));
		const total = (state: string) => rows.reduce((sum, { segments }) => sum + totalOf(segments, state), 0);
		const working = total('working');
		const waited = total('blocked');
		const ran = working + waited + total('idle');
		const running = agents.filter(({ state }) => state !== 'gone');
		const count = (state: string) => running.filter(agent => agent.state === state).length;
		const blocked = running.filter(agent => agent.state === 'blocked');
		const decisions = this.model.needsYou;
		const resting = running.filter(({ state }) => state === 'idle').map(({ name }) => sinceWhen(spans, name)).sort((a, b) => (a?.at ?? now) - (b?.at ?? now))[0];
		const attention = this.attention(now);
		const leftovers = this.project.snapshot.inventory?.rows.filter(row => row.leftover).length ?? 0;
		const content = [
			$('.tiles', undefined,
				this.tile(localize('tile.working', "Working Now"), String(count('working')), localize('tile.working.detail', "of {0} running", running.length)),
				this.tile(localize('tile.idle', "Idle"), String(count('idle')), resting ? 'longest now ' + (resting.exact ? '' : '≥ ') + elapsed(now - resting.at) : localize('tile.idle.none', "nobody rests")),
				this.tile(localize('tile.waits', "Waits for You"), String(blocked.length), blocked.length ? 'open terminal' : 'no blocked agents',
					blocked.length ? () => this.instantiationService.invokeFunction(revealAgent, blocked[0].name) : undefined),
				this.tile(localize('tile.decisions', "Needs You"), String(decisions.length), decisions.length ? 'review decisions' : 'no decisions',
					decisions.length ? () => this.instantiationService.invokeFunction(showDecision, decisions[0].id) : undefined),
				this.tile(localize('tile.busy', "Time Working"), ran ? localize('percent', "{0} %", Math.round(working / ran * 100)) : '–', localize('tile.busy.detail', "of recorded activity")),
				this.tile(localize('tile.lost', "Waited for You"), ran ? sumLabel(waited) : '–', localize('tile.lost.detail', "terminal waits in range")),
			),
			...(leftovers ? [$('p.detail', undefined, 'Leftover processes · ' + leftovers + ' still running after their agent exited. Open Processes to review.')] : []),
			this.section(localize('monitor.attention', "Worth a Look"), attention.length ? this.list(attention) : leftovers ? $('p.detail', undefined, 'Review surviving processes before starting another agent.') : $('p.well', undefined, $(ThemeIcon.asCSSSelector(Codicon.pass)), localize('monitor.well', "Nothing stands out. No agent waits for you, and no request is stuck."))),
			this.section(localize('monitor.commands', "Commands Running Now"), this.running(agents.map(({ name }) => name))),
			...(this.tab === 'All' ? [...this.usage(), ...this.processOverview(now)] : []),
			this.section(localize('monitor.time', "Agents Over Time"), this.legend(),
				$('p.detail', undefined, 'Totals and latest idle cover the selected range. “Now” marks an ongoing idle period. Hover or use the arrow keys for the full recorded interval.'),
				$('.strips', undefined, this.axis(from, now), ...rows.map(({ agent, segments, currentIdle, lastIdle }) => this.row(agent.name, agent.host, agent.state, segments, idleLabel(currentIdle ?? lastIdle), from, now)))),
			$('p.detail', undefined, localize('monitor.what', "Gaps include startup and unrecorded time. ≥ marks a lower bound. Decisions are separate from terminal waits.")),
		];
		return this.tab === 'Timeline' ? content.slice(-2) : content;
	}

	private attention(now: number): IAttention[] {
		const { blocked, decisions, delayed, stopped, inspect, providers } = worthALook(this.model, this.goals, now, this.project.snapshot);
		const all: IAttention[] = [];
		const show = (name: string) => () => { this.instantiationService.invokeFunction(revealAgent, name); };
		for (const [name, warning] of providers) {
			const { status, resetsAt } = warning;
			const passed = resetsAt !== undefined && resetsAt <= now;
			const time = (at: number) => new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
			const reason = status === 'auth_required' ? 'Authentication required' : status === 'access_denied' ? 'Access denied'
				: passed ? 'Reset window passed · awaiting confirmation'
				: resetsAt ? 'Rate limited · reset expected ' + time(resetsAt) : 'Rate limited · reset time unknown';
			all.push({ key: 'provider ' + name, title: displayName(name) + ' · ' + reason,
				tone: passed ? 'pending' : status === 'rate_limited' ? 'warning' : 'error',
				detail: 'Reported via OpenTelemetry ' + time(warning.observedAt) + '. Automatic reminders paused until a successful request.',
				open: show(name) });
		}
		for (const { name } of inspect) {
			const long = this.project.snapshot.observations.get(name) === 'long-running';
			all.push({ key: 'inspect ' + name, title: displayName(name) + (long ? ' has a long-running command' : ' has limited process visibility'), detail: 'Check progress before intervening. Automatic reminders are paused.', open: show(name) });
		}
		for (const { name } of blocked) {
			all.push({ key: `blocked ${name}`, title: localize('look.blocked', "{0} waits for you", displayName(name)), detail: localize('look.blocked.detail', "In its terminal, {0}. It asked for a permission or an answer, or was interrupted.", this.since(name, now)), open: show(name) });
		}
		for (const request of decisions) {
			all.push({ key: `decide ${request.id}`, title: firstLine(request.parts), detail: localize('look.decide', "{0}, {1}. Only you can move it on.", stopTitle(request), displayName(request.to)), open: () => { this.instantiationService.invokeFunction(showDecision, request.id); } });
		}
		for (const { request, asked, gone } of delayed) {
			all.push({
				key: `open ${request.id}`, title: firstLine(request.parts),
				detail: gone ? localize('look.gone', "{0} is not running and owes {1} an answer, asked {2}.", displayName(request.to), displayName(request.from), fromNow(asked, true))
					: localize('look.open', "{0} has not begun, asked by {1} {2}.", displayName(request.to), displayName(request.from), fromNow(asked, true)),
				open: () => { this.instantiationService.invokeFunction(showConversation, request.thread); },
			});
		}
		for (const { name } of stopped) {
			all.push({ key: `stopped ${name}`, title: localize('look.stopped', "{0} rests, and its objective is open", displayName(name)), detail: localize('look.stopped.detail', "{0} · {1}", this.since(name, now), this.goals.workOf(name)?.objective ?? ''), open: show(name) });
		}
		return all;
	}

	private list(items: readonly IAttention[]): HTMLElement {
		return $('.looks', undefined, ...items.map(({ key, title, detail, open, tone }) => {
			const item = $('button.look', { type: 'button' }, $(ThemeIcon.asCSSSelector(tone === 'pending' ? Codicon.info : Codicon.warning)), $('span', undefined, $('span.title', undefined, title), $('span.detail', undefined, detail)));
			if (tone) { item.classList.add('provider-' + tone); }
			this.key(key, item);
			this.inContent.add(addDisposableListener(item, 'click', open));
			return item;
		}));
	}

	private running(agents: readonly string[]): HTMLElement {
		const { commands, observations } = this.project.snapshot;
		const all = agents.flatMap(agent => (commands.get(agent) ?? []).filter(c => c.seconds >= SHOWN_AFTER).map(command => ({ agent, ...command })));
		const missing = agents.filter(agent => ['unknown', 'unsupported'].includes(observations.get(agent) ?? ''));
		const note = missing.length ? ' Limited process visibility for ' + missing.map(displayName).join(', ') + '.' : '';
		if (!all.length) {
			return $('p.detail', undefined, 'No commands observed for five seconds or longer.' + note);
		}
		const head = [localize('commands.agent', "Agent"), localize('commands.program', "Program"), localize('commands.time', "Running For"), localize('commands.cpu', "CPU"), localize('commands.memory', "Memory")];
		const cell = (i: number) => i > 1 ? '.number' : '';
		return $('.wide', undefined, ...(note ? [$('p.detail', undefined, note)] : []), $('table.commands', undefined,
			$('thead', undefined, $('tr', undefined, ...head.map((text, i) => $(`th${cell(i)}`, { scope: 'col' }, text)))),
			$('tbody', undefined, ...all.map(({ agent, program, seconds, cpu, memory }) => $('tr', undefined,
				$('th', { scope: 'row' }, displayName(agent)),
				...[program, durationLabel(seconds * 1000), localize('percent', "{0} %", Math.round(cpu)), memoryLabel(memory)].map((text, i) => $(`td${cell(i + 1)}`, undefined, text)))))));
	}

	private usage(): HTMLElement[] {
		if (!this.project.settings.telemetry) { return []; }
		const { state, telemetry } = this.project.snapshot;
		const head = ['Agent', 'Signals', 'Tokens', 'Cost', 'Last request', 'Received'];
		const rows = state.agents.map(({ name, host }) => {
			const row = telemetry?.rows.find(r => r.agent === name && r.host === host);
			const missing = 'Unavailable';
			const signals = row?.observedAt ? (row.partial || row.tokens === undefined || row.signals.length < (host === 'model' || host === 'server' ? 2 : 3) ? 'Partial · ' : '') + row.signals.join(', ') :
				host === 'agy' || host === 'pi' ? 'Unverified' : row?.partial ? 'Partial' : row ? 'Waiting for data' : !telemetry ? 'Unavailable' : 'Not configured';
			const tokens = row?.tokens === undefined ? missing : (row.estimated ? '≈' : '') + row.tokens.toLocaleString();
			const cost = row?.cost !== undefined ? '$' + row.cost.toFixed(6) : host === 'model' && row?.observedAt ? 'Local · $0 API' : missing;
			const latency = row?.latency === undefined ? missing : row.latency.toLocaleString() + ' ms';
			return $('tr', undefined, $('th', { scope: 'row' }, displayName(name)),
				...[signals, tokens, cost, latency, row?.observedAt ? new Date(row.observedAt).toLocaleTimeString() : '–'].map(text => $('td', undefined, text)));
		});
		const info = 'Totals for each current launch. ≈ indicates estimated tokens. Cost is provider-reported in USD. Only completed request spans are timed.';
		return [this.section('Usage & Cost', $('p.detail', undefined, info + (telemetry?.storageError ? ' History could not be saved.' : '')),
			$('.wide', undefined, $('table.telemetry', undefined, $('thead', undefined, $('tr', undefined, ...head.map(label => $('th', { scope: 'col' }, label)))),
				$('tbody', undefined, ...rows))))];
	}

	private processOverview(now: number): HTMLElement[] {
		const { inventory, terminals, sampledAt } = this.project.snapshot;
		const rows = inventory?.rows ?? [];
		if (!rows.length && !terminals?.size && !inventory?.limited) { return []; }
		const content: HTMLElement[] = [];
		const time = (at: number) => new Date(at).toLocaleTimeString();
		for (const [name, t] of terminals ?? []) {
			const parts = [displayName(name), t.pid ? 'PID ' + t.pid : 'Starting', t.inputAt && 'Input ' + time(t.inputAt),
				t.outputAt && 'Output ' + time(t.outputAt), t.exitedAt && 'Exited ' + time(t.exitedAt) + (t.exitCode === undefined ? '' : ' (' + t.exitCode + ')')];
			content.push($('p.detail.terminal-activity', undefined, parts.filter(Boolean).join(' · ')));
		}
		if (sampledAt !== undefined) {
			content.push($('p.detail', undefined, 'Sampled ' + time(sampledAt) + ' · Per-process usage · Folder and group matches are estimates.' + (inventory?.limited ? ' Partial process or port data.' : '')));
		} else { content.push($('p.detail', undefined, 'No current process sample.')); }
		const names = new Set(rows.map(row => row.agent));
		const body = $('tbody');
		for (const name of names) {
			const group = rows.filter(row => row.agent === name);
			const children = new Map<number, typeof group>();
			for (const row of group) {
				const list = children.get(row.parent) ?? [];
				list.push(row);
				children.set(row.parent, list);
			}
			const seen = new Set<number>();
			const render = (row: typeof group[number], depth: number) => {
				if (seen.has(row.pid)) { return; }
				seen.add(row.pid);
				const ports = row.ports?.map(port => ':' + port).join(' ') ?? 'Unknown';
				const quiet = row.quietSince !== undefined && now - row.quietSince >= 300000;
				const status = [row.leftover ? 'Leftover' : row.source === 'history' ? 'Detached' : '', row.ports?.length ? 'Listening' : '', quiet ? 'Low CPU ≥5m' : ''].filter(Boolean);
				const program = $('td', undefined, row.program + ' · ' + row.pid);
				const stopId = row.stopId;
				if (stopId && row.leftover && row.source === 'history' && row.confidence === 'previously observed') {
					const session = this.project.snapshot.session;
					const stop = append(program, $<HTMLButtonElement>('button', { type: 'button', class: 'stop-leftover' }, 'Stop process'));
					this.inContent.add(addDisposableListener(stop, 'click', async () => {
						if (!session || !(await this.dialogs.confirm({ type: 'warning', message: 'Stop ' + row.program + ' (PID ' + row.pid + ')?',
							detail: 'Previously observed under ' + row.agent + '. Unsaved work may be lost. Sends SIGTERM to this process only.', primaryButton: 'Stop process' })).confirmed) { return; }
						if (session !== this.project.snapshot.session) { return; }
						try { await this.engine.stopLeftover(session, row.pid, stopId); }
						catch (error) { await this.dialogs.error('Could not stop this process.', error.message); }
					}));
				}
				program.style.paddingLeft = Math.min(6, depth) * 14 + 'px';
				body.append($('tr', undefined, $('th', { scope: 'row' }, name ? displayName(name) : 'Unassigned'), program,
					...[status.join(' · ') || 'Running', ports || '–', durationLabel(row.seconds * 1000), Math.round(row.cpu) + '%', memoryLabel(row.memory), row.confidence + ' · ' + row.source].map(text => $('td', undefined, text))));
				for (const child of children.get(row.pid) ?? []) { render(child, depth + 1); }
			};
			const ids = new Set(group.map(row => row.pid));
			for (const row of group) { if (!ids.has(row.parent)) { render(row, 0); } }
			for (const row of group) { render(row, 0); }
		}
		if (rows.length) {
			const head = ['Agent', 'Program · PID', 'State', 'TCP', 'Uptime', 'CPU', 'Memory', 'Ownership'];
			content.push($('.wide', undefined, $('table.inventory', undefined, $('thead', undefined, $('tr', undefined, ...head.map(label => $('th', { scope: 'col' }, label)))), body)));
		}
		return [this.section('Processes', ...content)];
	}

	private since(agent: string, now: number): string {
		const since = sinceWhen(this.activity.spans, agent);
		const time = elapsed(since ? now - since.at : 0);
		return since?.exact ? localize('for', "for {0}", time) : localize('forAtLeast', "for at least {0}", time);
	}

	/** What Sona knows of why an agent does what it does. */
	private why(agent: string, state: string): string {
		const requests = this.model.open;
		const warning = this.project.snapshot.warnings?.get(agent);
		if (warning && state === 'idle') {
			return warning.status === 'auth_required' ? 'Authentication required' : warning.status === 'access_denied' ? 'Access denied'
				: warning.resetsAt !== undefined && warning.resetsAt <= this.project.snapshot.at ? 'Awaiting confirmation' : 'Rate limited';
		}
		if (state === 'blocked') {
			return localize('why.blocked', "look at its terminal");
		}
		const task = requests.find(({ to, kind, state }) => to === agent && kind === 'task' && state === 'accepted');
		if (state === 'working') {
			return task ? firstLine(task.parts) : this.goals.workOf(agent)?.objective ?? '';
		}
		const running = this.project.snapshot.commands.get(agent)?.find(c => c.seconds >= SHOWN_AFTER);
		if (running) {
			return localize('why.runs', "{0} still runs", running.program);
		}
		const asked = requests.find(({ from }) => from === agent);
		const owes = requests.find(({ to }) => to === agent);
		return asked ? localize('why.asked', "waits for {0}", displayName(asked.to))
			: owes ? localize('why.owes', "owes {0} an answer", displayName(owes.from))
				: this.goals.hasStopped(agent) ? localize('why.stopped', "its objective is open") : '';
	}

	private legend(): HTMLElement {
		const entry = (state: string, label: string) => $('span.entry', undefined, $(`span.key.${state}`), label);
		return $('.legend', undefined, entry('working', localize('agent.working', "Working")), entry('blocked', localize('agent.blocked', "Waits for You")), entry('idle', localize('agent.idle', "Idle")), entry('none', localize('monitor.none', "Not Running or Not Recorded")));
	}

	/** At round times of the day here, four to eight of them. */
	private axis(from: number, now: number): HTMLElement {
		const axis = $('.ticks');
		const days = this.range > 24 * HOUR;
		const step = days ? 24 : this.range > 8 * HOUR ? 4 : this.range > HOUR ? 2 : 0.25;
		const at = new Date(from);
		at.setHours(0, 0, 0, 0);
		while (at.getTime() < now) {
			const share = (at.getTime() - from) / this.range;
			if (share >= 0 && share < 0.85) {
				const tick = append(axis, $('span', undefined, days ? at.toLocaleDateString([], { weekday: 'short', day: 'numeric' }) : at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })));
				tick.style.left = `${share * 100}%`;
			}
			at.setMinutes(at.getMinutes() + step * 60);
		}
		return $('.strip-row.axis-row', { 'aria-hidden': 'true' }, $('.who'), axis,
			$('.sums.detail', undefined, ...sumNames.map(label => $('span', undefined, label))));
	}

	private row(name: string, host: string, state: string, segments: readonly IWindowSegment[], latestIdle: string, from: number, now: number): HTMLElement {
		const { icon, tone } = agentIcon(state);
		const why = state === 'gone' ? '' : this.why(name, state);
		const who = $('button.who', { type: 'button' },
			$('span.name', undefined, displayName(name)),
			$('span.detail.live-state', undefined, $(`span${ThemeIcon.asCSSSelector(icon)}${tone ? `.${tone}` : ''}`), [agentStateLabel(state), state === 'gone' ? hostLabel(host) : this.since(name, now)].filter(Boolean).join(' ')),
			...why ? [$('span.detail.why', undefined, why)] : []);
		this.key(`agent ${name}`, who);
		this.inContent.add(addDisposableListener(who, 'click', () => { this.instantiationService.invokeFunction(revealAgent, name); }));

		const sums = [totalOf(segments, 'working'), totalOf(segments, 'blocked'), totalOf(segments, 'idle')].map(sumLabel);
		sums.push(latestIdle);
		const label = [displayName(name), ...sumNames.map((title, i) => title + ' ' + sums[i])].join(', ');
		const strip = $('.strip', { role: 'group', 'aria-label': label, tabIndex: segments.length ? 0 : -1 });
		this.key('timeline ' + name, strip);
		const painted = new Map<EventTarget, IWindowSegment>();
		for (const segment of segments) {
			const { state, from: begin, to } = segment;
			if (state === 'blocked' || to - begin >= this.range / 1500) { // of the others, less than a pixel is not drawn; the sums have it
				const part = append(strip, $(`.part.${state}`));
				painted.set(part, segment);
				// Keep the minimum-width marker for a brief wait inside the right edge.
				part.style.left = `min(${(begin - from) / this.range * 100}%, calc(100% - ${state === 'blocked' ? 3 : 1}px))`;
				part.style.width = `${(to - begin) / this.range * 100}%`;
			}
		}
		const tip = append(strip, $('.tip', { 'aria-live': 'polite' }));
		const time = (at: number) => new Date(at).toLocaleString([], {
			...(this.range >= 24 * HOUR || new Date(at).toDateString() !== new Date(now).toDateString() ? { month: 'short', day: 'numeric' } as const : {}),
			hour: 'numeric', minute: '2-digit', second: '2-digit'
		});
		const inspect = (near: IWindowSegment | undefined, at: number) => {
			if (near) {
				const current = near.to === now && !near.knownEnd && near.state === state;
				const minimum = !near.knownStart || (!near.knownEnd && !current);
				const duration = (minimum ? '≥ ' : '') + elapsed(near.to - near.started);
				const inRange = near.started < from ? ' · ' + elapsed(near.to - near.from) + ' in range' : '';
				tip.textContent = agentStateLabel(near.state) + ' · ' + duration + ' · ' + time(near.started) + ' to ' + (current ? 'now' : time(near.to)) + inRange;
			} else {
				tip.textContent = localize('strip.none', "{0}: not running or not recorded", time(at));
			}
			tip.style.setProperty('--position', ((at - from) / this.range * 100) + '%');
		};
		let index = segments.length - 1;
		const select = () => {
			const near = segments[index];
			if (near) { inspect(near, (near.from + near.to) / 2); }
		};
		this.inContent.add(addDisposableListener(strip, 'focus', select));
		this.inContent.add(addDisposableListener(strip, 'keydown', event => {
			if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') { return; }
			event.preventDefault();
			event.stopPropagation();
			index = Math.max(0, Math.min(segments.length - 1, index + (event.key === 'ArrowLeft' ? -1 : 1)));
			select();
		}));
		this.inContent.add(addDisposableListener(strip, 'pointermove', event => {
			const box = strip.getBoundingClientRect();
			const at = from + (event.clientX - box.left) / box.width * this.range;
			// A minimum-width wait can overlap the next interval or an unrecorded gap.
			const near = (event.target && painted.get(event.target)) ?? segments.find(s => s.from <= at && at < s.to);
			if (near) { index = segments.indexOf(near); }
			inspect(near, at);
		}));
		return $('.strip-row', undefined, who, strip, $('.sums', undefined, ...sums.map((sum, i) =>
			$('span', undefined, $('span.sum-label', undefined, sumNames[i]), $('span.sum-value', undefined, sum)))));
	}
}

const sumNames = ['Working', 'Waited', 'Idle total', 'Latest idle'];

export function idleLabel(idle: IWindowSegment | undefined): string {
	if (!idle) { return '–'; }
	const minimum = !idle.knownStart && idle.started === idle.from;
	const time = (minimum ? '≥ ' : '') + elapsed(idle.to - idle.from);
	return idle.knownEnd ? time : localize('idle.now', "{0} · Now", time);
}

function elapsed(ms: number): string {
	if (ms < 48 * HOUR) { return durationLabel(Math.max(0, ms)); }
	const minutes = Math.round(ms / 60000);
	return Math.floor(minutes / 60) + ' hr ' + minutes % 60 + ' min';
}

function memoryLabel(bytes: number): string {
	const mb = bytes / 1024 / 1024;
	return mb < 1000 ? localize('mb', "{0} MB", Math.ceil(mb)) : localize('gb', "{0} GB", (mb / 1024).toFixed(1));
}

/** Nothing is nothing, not one second. */
function sumLabel(ms: number): string {
	return ms < 500 ? '–' : elapsed(ms);
}

export class MonitorAction extends Action2 {
	constructor() {
		super({
			id: 'elasticMessage.monitor',
			title: localize2('monitor', "Monitor"),
			category: localize2('agents', "Agents"),
			icon: Codicon.pulse,
			f1: true,
			menu: { id: MenuId.ViewContainerTitle, group: 'navigation', order: 3, when: ContextKeyExpr.and(
				ContextKeyExpr.equals('viewContainer', 'workbench.view.elasticMessage'),
				ContextKeyExpr.notEquals(`config.${LayoutSettings.ACTIVITY_BAR_LOCATION}`, ActivityBarPosition.DEFAULT)
			) },
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(IEditorService).openEditor(new MonitorInput(), { pinned: true, revealIfOpened: true });
	}
}
