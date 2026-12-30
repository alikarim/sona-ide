// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import './media/events.css';
import { $, append, clearNode, Dimension } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize2 } from '../../../../nls.js';
import { Action2 } from '../../../../platform/actions/common/actions.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { PageInput } from './pages.js';
import { IProjectEvents, ProjectEvents } from './projectEvents.js';
import { IProjectState } from './projectState.js';
import { advisory, Rule, Schedule, timed, Trigger, triggers, validate } from './eventRules.js';

export class EventsInput extends PageInput {
	override get typeId() { return 'sona.input.events'; }
	override getName() { return 'Events'; }
	override getIcon() { return Codicon.calendar; }
}

export class EventsAction extends Action2 {
	constructor() {
		super({ id: 'elasticMessage.events', title: localize2('events', "Events"), category: localize2('agents', "Agents"), icon: Codicon.calendar, f1: true });
	}
	async run(accessor: ServicesAccessor) {
		await accessor.get(IEditorService).openEditor(new EventsInput(), { pinned: true, revealIfOpened: true });
	}
}

function button(parent: HTMLElement, text: string, run: () => void, primary = false) {
	const b = append(parent, $('button', { type: 'button' }, text)) as HTMLButtonElement;
	b.classList.toggle('primary', primary);
	b.onclick = run;
	return b;
}
function localTime(at: number) {
	return new Date(at - new Date(at).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export class EventsEditor extends EditorPane {
	static readonly ID = 'sona.editor.events';
	private page!: HTMLElement;
	private form!: HTMLElement;
	private list!: HTMLElement;
	private log!: HTMLElement;
	private session = '';
	constructor(group: IEditorGroup,
		@ITelemetryService telemetry: ITelemetryService,
		@IThemeService theme: IThemeService,
		@IStorageService storage: IStorageService,
		@IProjectEvents private readonly events: ProjectEvents,
		@IProjectState private readonly project: IProjectState,
		@IDialogService private readonly dialogs: IDialogService
	) {
		super(EventsEditor.ID, group, telemetry, theme, storage);
	}

	protected createEditor(parent: HTMLElement) {
		this.page = append(parent, $('.sona-events'));
		const header = append(this.page, $('.event-row'));
		append(header, $('h2', undefined, 'Events'));
		const add = button(header, 'New Rule', () => this.edit(), true);
		append(this.page, $('p', undefined, 'Rules run while this session is open. Missed times are logged and skipped. Times use your local time zone.'));
		this.form = append(this.page, $('.event-form'));
		append(this.page, $('h3', undefined, 'Rules & Schedules'));
		this.list = append(this.page, $('div'));
		append(this.page, $('h3', undefined, 'Event Log'));
		this.log = append(this.page, $('div'));
		const refresh = () => {
			if (this.session !== this.events.id) { this.session = this.events.id; clearNode(this.form); }
			add.disabled = !this.session;
			this.render();
		};
		this._register(this.events.onDidChange(refresh));
		refresh();
	}

	layout(size: Dimension) { this.page.style.height = size.height + 'px'; }

	private render() {
		clearNode(this.list);
		clearNode(this.log);
		if (!this.events.rules.length) { append(this.list, $('p', undefined, 'No rules yet. Start with Log Only to preview a rule.')); }
		for (const r of this.events.rules) {
			const row = append(this.list, $('.event-row.entry'));
			const info = append(row, $('div.details'));
			append(info, $('strong', undefined, r.name));
			const when = r.when === 'interval' ? 'Every ' + r.minutes + ' min' : triggers[r.when];
			const next = timed(r.when) && r.enabled && r.next ? new Date(r.next).toLocaleString() : '';
			append(info, $('p', undefined, [when, next, r.task ? 'T' + r.task : r.agent, r.logOnly ? 'Log Only' : r.action === 'notify' ? 'Notify' : 'Instruct', r.count + '/' + r.max, !r.enabled && 'Paused'].filter(Boolean).join(' · ')));
			button(row, 'Run Now', () => this.events.run(r)).disabled = !r.enabled;
			button(row, r.enabled ? 'Pause' : 'Resume', async () => {
				if (!r.enabled && timed(r.when) && r.next! <= Date.now()) { this.edit(r, true); }
				else { await this.events.save({ ...r, enabled: !r.enabled }); }
			});
			button(row, 'Edit', () => this.edit(r));
			button(row, 'Delete', async () => {
				if ((await this.dialogs.confirm({ message: 'Delete “' + r.name + '”?', primaryButton: 'Delete' })).confirmed) {
					clearNode(this.form);
					this.events.remove(r);
				}
			});
		}
		if (!this.events.log.length) { append(this.log, $('p', undefined, 'No events recorded in this session.')); }
		for (const entry of this.events.log) {
			const row = append(this.log, $('.event-row.entry'));
			append(row, $('time', undefined, new Date(entry.at).toLocaleString()));
			append(row, $('span.details', undefined, [entry.rule, entry.event, entry.target].filter(Boolean).join(' · ')));
			append(row, $('span', undefined, entry.result));
		}
	}

	private edit(old?: Schedule, resume = false) {
		clearNode(this.form);
		const session = this.session;
		append(this.form, $('h3', undefined, old ? 'Edit Rule' : 'New Rule'));
		const fields = append(this.form, $('.fields'));
		const label = (name: string) => append(fields, $('label', undefined, name));
		const input = (name: string, value: string, type = 'text') => {
			const field = append(label(name), $('input', { type })) as HTMLInputElement;
			field.value = value;
			return field;
		};
		const select = (name: string, list: [string, string][], value: string) => {
			const field = append(label(name), $('select', { 'aria-label': name })) as HTMLSelectElement;
			for (const [id, text] of list) { append(field, $('option', { value: id }, text)); }
			field.value = value;
			return field;
		};
		const name = input('Rule name', old?.name ?? '');
		name.maxLength = 80;
		const when = select('When', Object.entries(triggers), old?.when ?? 'agent.idle');
		const available = old?.last === undefined ? 0 : old.last + old.cooldown * 60000;
		const suggested = Math.ceil(Math.max(Date.now() + 600000, available) / 60000) * 60000;
		const start = input('First run', localTime(resume ? suggested : old?.next ?? suggested), 'datetime-local');
		const minutes = input('Repeat every (minutes)', String(old?.minutes ?? 15), 'number');
		const choices: [string, string][] = [['', 'Any · notifications only']];
		for (const a of this.events.targets) { choices.push([a.name, a.name]); }
		for (const t of this.project.snapshot.plan?.tasks ?? []) { choices.push(['#' + t.id, 'T' + t.id + ' · ' + t.title + ' — ' + (t.owner || 'unassigned')]); }
		const target = select('Agent or plan task', choices, old?.task ? '#' + old.task : old?.agent ?? '');
		const action = select('Action', [['notify', 'Notify me'], ['instruct_agent', 'Instruct agent']], old?.action ?? 'notify');
		const cooldown = input('Cooldown (minutes)', String(old?.cooldown ?? 10), 'number');
		const max = input('Max live runs per session', String(old?.max ?? 2), 'number');
		const body = append(this.form, $('label', undefined, 'Message or instruction'));
		const text = append(body, $('textarea', { rows: 5, maxlength: 3000 })) as HTMLTextAreaElement;
		text.value = old?.text ?? '{{event}}';
		append(this.form, $('p', undefined, '{{agent}}   {{task}}   {{objective}}   {{event}}   {{idle_duration}}'));
		const dry = append(this.form, $('label'));
		const enabled = append(this.form, $('label'));
		const active = append(enabled, $('input', { type: 'checkbox', 'aria-label': 'Enable rule' })) as HTMLInputElement;
		active.checked = resume || (old?.enabled ?? true);
		append(enabled, $('span', undefined, ' Enable rule'));
		const check = append(dry, $('input', { type: 'checkbox' })) as HTMLInputElement;
		check.checked = old?.logOnly ?? true;
		append(dry, $('span', undefined, ' Log Only · record what would happen without sending'));
		let reset: HTMLInputElement | undefined;
		if (old?.count) {
			const line = append(this.form, $('label'));
			reset = append(line, $('input', { type: 'checkbox' })) as HTMLInputElement;
			append(line, $('span', undefined, ' Reset run count on save · keep cooldown'));
			if (old.when === 'once' && !old.enabled) {
				append(this.form, $('p', undefined, 'Re-enabling this rule with a new time automatically resets its run count.'));
			}
		}
		const hint = append(this.form, $('p'));
		const update = () => {
			const kind = when.value as Trigger;
			start.parentElement!.hidden = !timed(kind);
			minutes.parentElement!.hidden = kind !== 'interval';
			action.options[1].disabled = advisory(kind);
			if (advisory(kind)) { action.value = 'notify'; }
			hint.textContent = action.value === 'notify' ? 'Notifications appear in Sona.' : 'Uses a turn. Only idle agents with an open, unblocked assignment can receive instructions.';
		};
		when.onchange = action.onchange = update;
		update();
		const error = append(this.form, $('div.error', { role: 'alert' }));
		const actions = append(this.form, $('.event-row'));
		button(actions, 'Save Rule', async () => {
			const kind = when.value as Trigger;
			const task = target.value.startsWith('#');
			const r: Rule = { id: old?.id ?? generateUuid(), name: name.value.trim(), when: kind, next: timed(kind) ? new Date(start.value).getTime() : undefined,
				minutes: +minutes.value, agent: !task && target.value || undefined, task: task ? +target.value.slice(1) : undefined, action: action.value as Rule['action'],
				cooldown: +cooldown.value, max: +max.value, text: text.value.trim(), logOnly: check.checked, enabled: active.checked };
			const issue = validate(r);
			if (issue) { error.textContent = issue; return; }
			if (timed(kind) && r.next! <= Date.now()) { error.textContent = 'Choose a future start time.'; return; }
			if (kind === 'once' && r.enabled && old?.last !== undefined && r.next! < old.last + r.cooldown * 60000) {
				error.textContent = 'Choose a time after the cooldown ends at ' + new Date(old.last + r.cooldown * 60000).toLocaleString() + '.';
				return;
			}
			if (!r.logOnly && r.action === 'instruct_agent' && !(await this.dialogs.confirm({ message: 'Enable automatic instructions for ' + target.selectedOptions[0].text + '?', detail: r.text, primaryButton: 'Enable' })).confirmed) { return; }
			if (session !== this.session || old && !this.events.rules.includes(old)) { error.textContent = 'Rule or session changed. Reopen the editor.'; return; }
			try { await this.events.save(r, reset?.checked); clearNode(this.form); }
			catch (e) { error.textContent = String(e); }
		}, true);
		button(actions, 'Cancel', () => clearNode(this.form));
		name.focus();
	}
}
