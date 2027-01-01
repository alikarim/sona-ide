/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import './media/elasticMessage.css';
import { $, addDisposableListener, append } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { SelectBox } from '../../../../base/browser/ui/selectBox/selectBox.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { fromNow } from '../../../../base/common/date.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, MenuId } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextViewService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { ActivityBarPosition, LayoutSettings } from '../../../services/layout/browser/layoutService.js';
import { IAgentGoals } from './agentGoals.js';
import { showConversation, showDecision } from './conversationViews.js';
import { IProjectState } from './projectState.js';
import { agentStateLabel, displayName } from './elasticMessageModel.js';
import { agentIcon } from './elasticMessageViews.js';
import { editGoal } from './goalFields.js';
import { IPageContent, LivePage, PageInput, sectionBar } from './pages.js';
import { durationLabel, isOpen, ITask, periodsOf, tasksOf, taskStateLabel, typicalTime } from './tasks.js';

export class TasksInput extends PageInput {
	override get typeId(): string { return 'sona.input.tasks'; }
	override getName(): string { return localize('tasks', "Tasks"); }
	override getIcon(): ThemeIcon { return Codicon.checklist; }
}

const RANGES = [7, 30, 91];
/** So many finished ones are shown at first. */
const FINISHED = 5;
/** Older messages are read in the background until all tasks are there, but not without end. */
const MOST_PAGES = 100;

/** Who is responsible for what, how far it is, and how it went. It shows; what needs the person is decided where it always is. */
export class TasksEditor extends LivePage {

	static readonly ID = 'sona.editor.tasks';

	private agentSelect!: SelectBox;
	private names: readonly string[] = [];
	private agent: string | undefined;
	private days = RANGES[0];
	private finished = FINISHED;
	private pages = 0;
	private reading = false;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@ICommandService private readonly commands: ICommandService,
		@IStorageService storageService: IStorageService,
		@IProjectState project: IProjectState,
		@IContextViewService contextViewService: IContextViewService,
		@IAgentGoals private readonly goals: IAgentGoals,
		@IHoverService private readonly hoverService: IHoverService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super(TasksEditor.ID, localize('tasks', "Tasks"), group, telemetryService, themeService, storageService, project, contextViewService);
		this._register(goals.onDidChange(() => this.changed()));
	}

	protected override createEditor(parent: HTMLElement): void {
		this._register(sectionBar(parent, this.getId(), this.commands));
		super.createEditor(parent);
	}

	protected createFilters(container: HTMLElement): void {
		this.select(container, localize('range', "Time"), [localize('range.week', "Last 7 Days"), localize('range.month', "Last 30 Days"), localize('range.quarter', "Last 13 Weeks")], index => { this.days = RANGES[index]; this.finished = FINISHED; });
		this.agentSelect = this.select(container, localize('agentFilter', "Agent"), [localize('allAgents', "All Agents")], index => { this.agent = this.names[index - 1]; this.finished = FINISHED; });
	}

	private async readOlder(): Promise<void> {
		if (this.reading || !this.model.hasOlder || this.pages >= MOST_PAGES) {
			return;
		}
		this.reading = true;
		try {
			this.pages++;
			await this.model.loadOlder();
		} finally {
			this.reading = false;
			this.changed();
		}
	}

	protected getContent(now: number): IPageContent {
		const { state } = this.project.snapshot;
		this.readOlder();
		const all = tasksOf(this.model.threads, state.requests, now);
		this.showNames([...new Set([...state.agents.map(({ name }) => name), ...all.map(({ to }) => to)])].sort());
		const tasks = this.agent ? all.filter(({ to }) => to === this.agent) : all;
		const agents = this.names.filter(name => !this.agent || name === this.agent);
		return {
			// Minutes are part of it, so that times follow.
			key: [tasks, agents.map(name => [name, this.goals.workOf(name), this.goals.hasStopped(name), state.agents.find(agent => agent.name === name)?.state]), this.goals.goal, this.days, this.finished, this.model.hasOlder, Math.floor(now / 60_000)],
			draw: () => this.render(tasks, agents, now),
		};
	}

	private showNames(names: readonly string[]): void {
		if (names.join() !== this.names.join()) {
			this.names = names;
			this.agent = this.agent && names.includes(this.agent) ? this.agent : undefined;
			this.agentSelect.setOptions([{ text: localize('allAgents', "All Agents") }, ...names.map(name => ({ text: displayName(name) }))], this.agent ? names.indexOf(this.agent) + 1 : 0);
		}
	}

	private render(tasks: readonly ITask[], agents: readonly string[], now: number): HTMLElement[] {
		if (!agents.length) {
			return [$('p.detail', undefined, this.project.snapshot.state.connected ? localize('tasks.empty', "No agent works in this session yet. Tasks appear here when agents give them to each other.") : this.project.snapshot.state.problem ?? localize('tasks.connecting', "Connecting to the Elastic Message broker…"))];
		}
		const periods = periodsOf(tasks, this.days, now);
		const inRange = tasks.filter(task => !isOpen(task) && (task.ended ?? task.asked) >= periods[0].from);
		return [
			...this.goals.goal ? [$('p.goal', undefined, localize('tasks.goal', "Goal of this session: {0}", this.goals.goal))] : [],
			this.numbers(tasks, inRange, agents),
			this.section(localize('tasks.who', "Who Does What"), this.people(tasks, inRange, agents)),
			this.section(localize('tasks.board', "Tasks Between Agents"), this.board(tasks, inRange)),
			this.section(this.days > 31 ? localize('tasks.perWeek', "Tasks Done per Week") : localize('tasks.perDay', "Tasks Done per Day"), this.chart(periods)),
			$('p.detail', undefined, this.model.hasOlder && this.pages >= MOST_PAGES ? localize('tasks.notAll', "This session is very long. The oldest tasks are not counted.") : localize('tasks.what', "Only tasks that agents gave each other over Elastic Message are counted, not what you ask an agent in its terminal.")),
		];
	}

	private numbers(tasks: readonly ITask[], inRange: readonly ITask[], agents: readonly string[]): HTMLElement {
		const count = (...states: string[]) => tasks.filter(({ state }) => states.includes(state)).length;
		const time = typicalTime(inRange);
		const objectives = agents.map(name => this.goals.workOf(name)).filter(work => work?.objective);
		const waiting = tasks.filter(task => task.state === 'needsYou');
		const done = inRange.filter(({ state }) => state === 'done').length;
		return $('.tiles', undefined,
			this.tile(localize('tile.open', "Open"), String(count('waiting', 'working')), localize('tile.open.detail', "{0} in progress", count('working'))),
			this.tile(localize('tile.needsYou', "Needs You"), String(waiting.length), waiting.length ? localize('tile.needsYou.detail', "stopped until you decide") : localize('tile.needsYou.none', "nothing to decide"), waiting.length ? () => this.instantiationService.invokeFunction(showDecision, waiting[0].id) : undefined),
			this.tile(localize('tile.done', "Done"), String(done), localize('tile.done.detail', "{0} ended otherwise", inRange.length - done)),
			this.tile(localize('tile.time', "Typical Time"), time === undefined ? '–' : durationLabel(time), localize('tile.time.detail', "from accepted to done")),
			this.tile(localize('tile.objectives', "Objectives Reached"), objectives.length ? localize('tile.objectives.of', "{0} of {1}", objectives.filter(work => work!.reached).length, objectives.length) : '–', localize('tile.objectives.detail', "set by you")),
		);
	}

	private people(tasks: readonly ITask[], inRange: readonly ITask[], agents: readonly string[]): HTMLElement {
		const head = [localize('col.agent', "Agent"), localize('col.objective', "Objective"), localize('col.now', "Working On"), localize('col.open', "Open"), localize('col.done', "Done"), localize('col.time', "Typical Time"), ''];
		const body = $('tbody');
		for (const name of agents) {
			const known = this.project.snapshot.state.agents.find(agent => agent.name === name);
			const work = this.goals.workOf(name);
			const stopped = this.goals.hasStopped(name);
			const { icon, tone } = agentIcon(known?.state ?? 'gone');
			const mine = tasks.filter(({ to }) => to === name);
			const open = mine.filter(isOpen);
			const current = open.find(({ state }) => state === 'working') ?? open.at(-1);
			const ended = inRange.filter(({ to }) => to === name);
			const time = typicalTime(ended);
			const cell = (...content: (HTMLElement | string)[]) => $('td', undefined, ...content);
			const number = (text: string) => $('td.number', undefined, text);
			const row = append(body, $('tr', undefined,
				$('th', { scope: 'row' }, $('.name', undefined, displayName(name)), $('.detail', undefined, $(`span${ThemeIcon.asCSSSelector(icon)}${stopped ? '.attention' : tone ? `.${tone}` : ''}`), stopped ? localize('agent.stopped', "Stopped, Goal Open") : agentStateLabel(known?.state ?? 'gone')), ...work?.role ? [$('.detail', undefined, work.role)] : []),
				work?.objective ? cell($('div', undefined, work.objective), $('.detail', undefined, work.reached ? localize('objective.reached', "Reached") : work.doneWhen ? localize('objective.when', "Reached when: {0}", work.doneWhen) : localize('objective.open', "Open"))) : cell($('.detail', undefined, '–')),
				current ? cell($('div', undefined, current.title), $('.detail', undefined, [taskStateLabel(current.state), current.note].filter(Boolean).join(' · '))) : cell($('.detail', undefined, '–')),
				number(String(open.length)), number(String(ended.filter(({ state }) => state === 'done').length)), number(time === undefined ? '–' : durationLabel(time)),
			));
			const last = append(row, $('td'));
			if (known) {
				const button = this.inContent.add(new Button(last, { ...defaultButtonStyles, secondary: true, ariaLabel: localize('goalOf', "Goal of {0}", displayName(name)) }));
				button.label = localize('goal', "Goal...");
				this.key(`goal ${name}`, button.element);
				this.inContent.add(button.onDidClick(() => this.instantiationService.invokeFunction(editGoal, name)));
			}
		}
		return $('.wide', undefined, $('table', undefined, $('thead', undefined, $('tr', undefined, ...head.map((text, i) => $(i > 2 && i < 6 ? 'th.number' : 'th', { scope: 'col' }, text)))), body));
	}

	private board(tasks: readonly ITask[], inRange: readonly ITask[]): HTMLElement {
		const ended = [...inRange].sort((a, b) => (b.ended ?? b.asked) - (a.ended ?? a.asked));
		const column = (title: string, all: readonly ITask[], most = Infinity) => {
			const list = $('.cards');
			all.slice(0, most).forEach(task => list.append(this.card(task)));
			if (!all.length) {
				append(list, $('p.detail', undefined, localize('column.empty', "None")));
			} else if (all.length > most) {
				const more = this.inContent.add(new Button(list, { ...defaultButtonStyles, secondary: true }));
				more.label = localize('column.more', "Show More");
				this.key('more', more.element);
				this.inContent.add(more.onDidClick(() => { this.finished += 50; this.update(); }));
			}
			return $('.column', { role: 'group', 'aria-label': title }, $('h4', undefined, title, $('span.detail', undefined, String(all.length))), list);
		};
		return $('.board', undefined,
			column(taskStateLabel('waiting'), tasks.filter(({ state }) => state === 'waiting')),
			column(taskStateLabel('working'), tasks.filter(({ state }) => state === 'working')),
			column(taskStateLabel('needsYou'), tasks.filter(({ state }) => state === 'needsYou')),
			column(localize('column.ended', "Finished"), ended, this.finished),
		);
	}

	private card(task: ITask): HTMLElement {
		const { state, title, from, to, asked, accepted, ended, note } = task;
		const when = ended !== undefined ? localize('card.took', "{0} · took {1}", fromNow(ended, true), durationLabel(ended - (accepted ?? asked)))
			: state === 'working' && accepted !== undefined ? localize('card.since', "began {0}", fromNow(accepted, true)) : localize('card.asked', "given {0}", fromNow(asked, true));
		const card = $(`button.card.${state}`, { type: 'button' },
			$('.title', undefined, title),
			$('.detail', undefined, localize('card.who', "{0}, from {1}", displayName(to), displayName(from))),
			...task.decision ? [$('.detail', undefined, localize('card.decision', "{0} · Review retry or close options", task.decision))] : [],
			...note ? [$('.note', undefined, note)] : [],
			$('.detail', undefined, [...['failed', 'declined', 'cancelled', 'closed'].includes(state) ? [taskStateLabel(state)] : [], when].join(' · ')));
		this.key(task.id, card);
		this.inContent.add(addDisposableListener(card, 'click', () => state === 'needsYou' ? this.instantiationService.invokeFunction(showDecision, task.id) : this.instantiationService.invokeFunction(showConversation, task.thread)));
		return card;
	}

	/** One series, so one colour and no legend. The tallest names its number, the others on hover and to a screen reader. */
	private chart(periods: ReturnType<typeof periodsOf>): HTMLElement {
		const most = Math.max(...periods.map(({ done }) => done));
		if (!most) {
			return $('p.detail', undefined, localize('chart.empty', "No task was done in this time."));
		}
		const date = (at: number) => new Date(at).toLocaleDateString([], { month: 'short', day: 'numeric' });
		const highest = periods.findIndex(({ done }) => done === most);
		const names = (i: number) => periods.length <= 7 || i === 0 || i === periods.length - 1 || periods.length > 14 && i % 7 === 0 && periods.length - i > 4;
		return $('.chart', { role: 'list' }, ...periods.map(({ from, to, done }, i) => {
			const name = this.days > 31 ? localize('chart.week', "{0} to {1}", date(from), date(to - 1)) : date(from);
			const text = done === 1 ? localize('chart.one', "{0}: 1 task done", name) : localize('chart.many', "{0}: {1} tasks done", name, done);
			const bar = $('.bar');
			bar.style.height = `${done / most * 100}%`;
			const column = $('.period', { role: 'listitem', 'aria-label': text },
				$('.plot', undefined, $('.cap', undefined, done && (i === highest || periods.length <= 7) ? String(done) : ''), bar),
				$('.tick', undefined, names(i) ? date(from) : ''));
			this.inContent.add(this.hoverService.setupDelayedHover(column, { content: text }));
			return column;
		}));
	}
}

export class TasksAction extends Action2 {
	constructor() {
		super({
			id: 'elasticMessage.tasks',
			title: localize2('tasks', "Tasks"),
			category: localize2('agents', "Agents"),
			icon: Codicon.checklist,
			f1: true,
			menu: { id: MenuId.ViewContainerTitle, group: 'navigation', order: 2, when: ContextKeyExpr.and(
				ContextKeyExpr.equals('viewContainer', 'workbench.view.elasticMessage'),
				ContextKeyExpr.notEquals(`config.${LayoutSettings.ACTIVITY_BAR_LOCATION}`, ActivityBarPosition.DEFAULT)
			) },
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		await accessor.get(IEditorService).openEditor(new TasksInput(), { pinned: true, revealIfOpened: true });
	}
}
