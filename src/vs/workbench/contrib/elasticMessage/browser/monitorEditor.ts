/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import './media/elasticMessage.css';
import { $, addDisposableListener, append } from '../../../../base/browser/dom.js';
import { RunOnceScheduler } from '../../../../base/common/async.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { fromNow } from '../../../../base/common/date.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IElasticMessageService, IEmCommand } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { ActivityBarPosition, LayoutSettings } from '../../../services/layout/browser/layoutService.js';
import { IAgentActivity, ISegment, segmentsOf, sinceWhen, totalOf } from './agentActivity.js';
import { IAgentGoals } from './agentGoals.js';
import { IAgentSessions } from './agentSessions.js';
import { revealAgent } from './agentTerminals.js';
import { showConversation, showDecision } from './conversationViews.js';
import { agentStateLabel, displayName, firstLine, hostLabel, IElasticMessageModel, stopTitle } from './elasticMessageModel.js';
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
	readonly key: string;
	readonly title: string;
	readonly detail: string;
	open(): void;
}

/** Who works, who rests and why, who waits for the person, and how it was before. */
export class MonitorEditor extends LivePage {

	static readonly ID = 'sona.editor.monitor';

	private range = RANGES[1];
	/** Undefined if they could not be looked up. */
	private commands: ReadonlyMap<string, readonly IEmCommand[]> | undefined = new Map();
	private readonly look = this._register(new RunOnceScheduler(() => this.readCommands(), 5000));

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IElasticMessageModel model: IElasticMessageModel,
		@IContextViewService contextViewService: IContextViewService,
		@IAgentGoals private readonly goals: IAgentGoals,
		@IAgentActivity private readonly activity: IAgentActivity,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IElasticMessageService private readonly service: IElasticMessageService,
		@IAgentSessions private readonly sessions: IAgentSessions,
	) {
		super(MonitorEditor.ID, localize('monitor', "Monitor"), 15_000, group, telemetryService, themeService, storageService, model, contextViewService);
		this._register(goals.onDidChange(() => this.changed()));
		this._register(activity.onDidLoad(() => this.changed()));
	}

	protected override setEditorVisible(visible: boolean): void {
		super.setEditorVisible(visible);
		if (visible) {
			this.look.schedule(0);
		} else {
			this.look.cancel();
		}
	}

	/** Only while the page can be seen. */
	private async readCommands(): Promise<void> {
		const { id } = this.sessions;
		const commands = await this.service.getCommands(id).then(all => new Map(Object.entries(all).map(([agent, all]) => [agent, all.filter(({ seconds }) => seconds >= SHOWN_AFTER)])), () => undefined);
		if (this._store.isDisposed || !this.isVisible()) {
			return;
		}
		if (id === this.sessions.id) {
			this.commands = commands;
			this.changed();
		}
		this.look.schedule();
	}

	protected createFilters(container: HTMLElement): void {
		this.select(container, localize('range', "Time"), [localize('range.hour', "Last Hour"), localize('range.hours', "Last 8 Hours"), localize('range.day', "Last 24 Hours"), localize('range.week', "Last 7 Days")], index => this.range = RANGES[index], 1);
	}

	protected getContent(now: number): IPageContent {
		const { agents, requests } = this.model.state;
		return {
			key: [agents, requests, agents.map(({ name }) => [this.goals.workOf(name), this.goals.hasStopped(name)]), this.range, this.commands && [...this.commands.values()].flat().map(({ pid }) => pid), this.activity.spans.length, Math.floor(now / 15_000)],
			draw: () => this.render(now),
		};
	}

	private render(now: number): HTMLElement[] {
		const { state } = this.model;
		const agents = [...state.agents].sort((a, b) => Number(a.state === 'gone') - Number(b.state === 'gone') || a.name.localeCompare(b.name));
		if (!agents.length) {
			return [$('p.detail', undefined, state.connected ? localize('monitor.empty', "No agent works in this session yet. From the first one on, this page shows who works, rests or waits.") : state.problem ?? localize('connecting', "Connecting to the Elastic Message broker…"))];
		}
		const from = now - this.range;
		const rows = agents.map(agent => ({ agent, segments: segmentsOf(this.activity.spans, agent.name, from, now) }));
		const total = (state: string) => rows.reduce((sum, { segments }) => sum + totalOf(segments, state), 0);
		const ran = rows.reduce((sum, { segments }) => sum + segments.reduce((sum, { from, to }) => sum + to - from, 0), 0);
		const running = agents.filter(({ state }) => state !== 'gone');
		const count = (state: string) => running.filter(agent => agent.state === state).length;
		const waiting = count('blocked') + this.model.needsYou.length;
		const resting = running.filter(({ state }) => state === 'idle').map(({ name }) => sinceWhen(this.activity.spans, name)?.at ?? now);
		const attention = this.attention(now);
		return [
			$('.tiles', undefined,
				this.tile(localize('tile.working', "Working Now"), String(count('working')), localize('tile.working.detail', "of {0} running", running.length)),
				this.tile(localize('tile.idle', "Idle"), String(count('idle')), resting.length ? localize('tile.idle.detail', "longest {0}", durationLabel(now - Math.min(...resting))) : localize('tile.idle.none', "nobody rests")),
				this.tile(localize('tile.waits', "Waits for You"), String(waiting), waiting ? localize('tile.waits.detail', "see below") : localize('tile.waits.none', "nothing to decide"), !!waiting),
				this.tile(localize('tile.busy', "Time Working"), ran ? localize('percent', "{0} %", Math.round(total('working') / ran * 100)) : '–', localize('tile.busy.detail', "of the time agents ran")),
				this.tile(localize('tile.lost', "Waited for You"), ran ? sumLabel(total('blocked')) : '–', localize('tile.lost.detail', "all agents together")),
			),
			this.section(localize('monitor.attention', "Worth a Look"), attention.length ? this.list(attention) : $('p.well', undefined, $(ThemeIcon.asCSSSelector(Codicon.pass)), localize('monitor.well', "Nothing stands out. No agent waits for you, and no request is stuck."))),
			this.section(localize('monitor.commands', "Commands Running Now"), this.running(agents.map(({ name }) => name))),
			this.section(localize('monitor.time', "Agents Over Time"), this.legend(), $('.strips', undefined, this.axis(from, now), ...rows.map(({ agent, segments }) => this.row(agent.name, agent.host, agent.state, segments, from, now)))),
			$('p.detail', undefined, localize('monitor.what', "Recorded while this window is open; the rest stays empty. Sona sees whether an agent works, not whether its work is good.")),
		];
	}

	private attention(now: number): IAttention[] {
		const { blocked, decisions, delayed, stopped } = worthALook(this.model, this.goals, now);
		const all: IAttention[] = [];
		const show = (name: string) => () => { this.instantiationService.invokeFunction(revealAgent, name); };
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
		return $('.looks', undefined, ...items.map(({ key, title, detail, open }) => {
			const item = $('button.look', { type: 'button' }, $(ThemeIcon.asCSSSelector(Codicon.warning)), $('span', undefined, $('span.title', undefined, title), $('span.detail', undefined, detail)));
			this.key(key, item);
			this.inContent.add(addDisposableListener(item, 'click', open));
			return item;
		}));
	}

	private running(agents: readonly string[]): HTMLElement {
		const all = agents.flatMap(agent => (this.commands?.get(agent) ?? []).map(command => ({ agent, ...command })));
		if (!this.commands) {
			return $('p.detail', undefined, localize('commands.unknown', "The running commands could not be looked up."));
		}
		if (!all.length) {
			return $('p.detail', undefined, localize('commands.none', "No agent runs a command that takes longer than a moment."));
		}
		const head = [localize('commands.agent', "Agent"), localize('commands.program', "Program"), localize('commands.time', "Running For"), localize('commands.cpu', "CPU"), localize('commands.memory', "Memory")];
		const cell = (i: number) => i > 1 ? '.number' : '';
		return $('.wide', undefined, $('table.commands', undefined,
			$('thead', undefined, $('tr', undefined, ...head.map((text, i) => $(`th${cell(i)}`, { scope: 'col' }, text)))),
			$('tbody', undefined, ...all.map(({ agent, program, seconds, cpu, memory }) => $('tr', undefined,
				$('th', { scope: 'row' }, displayName(agent)),
				...[program, durationLabel(seconds * 1000), localize('percent', "{0} %", Math.round(cpu)), memoryLabel(memory)].map((text, i) => $(`td${cell(i + 1)}`, undefined, text)))))));
	}

	private since(agent: string, now: number): string {
		const since = sinceWhen(this.activity.spans, agent);
		const time = durationLabel(since ? now - since.at : 0);
		return since?.exact ? localize('for', "for {0}", time) : localize('forAtLeast', "for at least {0}", time);
	}

	/** What Sona knows of why an agent does what it does. */
	private why(agent: string, state: string): string {
		const { requests } = this.model.state;
		if (state === 'blocked') {
			return localize('why.blocked', "look at its terminal");
		}
		const task = requests.find(({ to, kind, state }) => to === agent && kind === 'task' && state === 'accepted');
		if (state === 'working') {
			return task ? firstLine(task.parts) : this.goals.workOf(agent)?.objective ?? '';
		}
		const running = this.commands?.get(agent)?.at(0);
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
		return $('.strip-row', { 'aria-hidden': 'true' }, $('.who'), axis, $('.sums.detail', undefined, $('span', undefined, localize('agent.working', "Working")), $('span', undefined, localize('sum.waited', "Waited")), $('span', undefined, localize('agent.idle', "Idle"))));
	}

	private row(name: string, host: string, state: string, segments: readonly ISegment[], from: number, now: number): HTMLElement {
		const { icon, tone } = agentIcon(state);
		const why = state === 'gone' ? '' : this.why(name, state);
		const who = $('button.who', { type: 'button' },
			$('span.name', undefined, displayName(name)),
			$('span.detail', undefined, $(`span${ThemeIcon.asCSSSelector(icon)}${tone ? `.${tone}` : ''}`), [agentStateLabel(state), state === 'gone' ? hostLabel(host) : this.since(name, now)].filter(Boolean).join(' ')),
			...why ? [$('span.detail.why', undefined, why)] : []);
		this.key(`agent ${name}`, who);
		this.inContent.add(addDisposableListener(who, 'click', () => { this.instantiationService.invokeFunction(revealAgent, name); }));

		const sums = [totalOf(segments, 'working'), totalOf(segments, 'blocked'), totalOf(segments, 'idle')].map(sumLabel);
		const strip = $('.strip', { role: 'img', 'aria-label': localize('strip.label', "{0}: worked {1}, waited for you {2}, idle {3}", displayName(name), ...sums) });
		for (const { state, from: begin, to } of segments) {
			if (state === 'blocked' || to - begin >= this.range / 1500) { // of the others, less than a pixel is not drawn; the sums have it
				const part = append(strip, $(`.part.${state}`));
				part.style.left = `${(begin - from) / this.range * 100}%`;
				part.style.width = `${(to - begin) / this.range * 100}%`;
			}
		}
		const tip = append(strip, $('.tip'));
		this.inContent.add(addDisposableListener(strip, 'pointermove', event => {
			const box = strip.getBoundingClientRect();
			const x = (event.clientX - box.left) / box.width;
			const at = from + x * this.range;
			// The nearest within some pixels: a short one is hard to hit.
			const distance = (segment: ISegment) => Math.max(segment.from - at, at - segment.to, 0);
			const near = segments.filter(segment => distance(segment) <= this.range / box.width * 4).sort((a, b) => distance(a) - distance(b) || (a.to - a.from) - (b.to - b.from)).at(0);
			const time = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
			tip.textContent = near ? localize('strip.tip', "{0} {1}, {2} to {3}", agentStateLabel(near.state), durationLabel(near.to - near.from), time(near.from), time(near.to)) : localize('strip.none', "{0}: not running or not recorded", time(at));
			tip.style.left = `${Math.min(Math.max(event.clientX - box.left - tip.offsetWidth / 2, 0), box.width - tip.offsetWidth)}px`;
		}));
		return $('.strip-row', undefined, who, strip, $('.sums', undefined, ...sums.map(sum => $('span', undefined, sum))));
	}
}

function memoryLabel(bytes: number): string {
	const mb = bytes / 1024 / 1024;
	return mb < 1000 ? localize('mb', "{0} MB", Math.ceil(mb)) : localize('gb', "{0} GB", (mb / 1024).toFixed(1));
}

/** Nothing is nothing, not one second. */
function sumLabel(ms: number): string {
	return ms < 500 ? '–' : durationLabel(ms);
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
