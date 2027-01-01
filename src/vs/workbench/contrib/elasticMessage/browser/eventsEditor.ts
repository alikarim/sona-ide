// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import './media/events.css';
import { $, append, clearNode, Dimension } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize2 } from '../../../../nls.js';
import { Action2 } from '../../../../platform/actions/common/actions.js';
import { questionInterval, questionLimit } from './orchestrator.js';
import { validReview } from './orchestration.js';
import { IElasticMessageService } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { DraftInput, FormDraft, FormPane } from './formDraft.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { pageHeight, sectionBar } from './pages.js';
import { IProjectEvents, ProjectEvents } from './projectEvents.js';
import { IProjectState } from './projectState.js';
import { advisory, Rule, Schedule, timed, Trigger, triggers, validate } from './eventRules.js';

interface EventsEdit { session: string; old?: Schedule; resume?: boolean; orchestrator?: boolean }

export class EventsInput extends DraftInput<FormDraft<EventsEdit>> {
	override get typeId() { return 'sona.input.events'; }
	override getName() { return 'Events'; }
	override getIcon() { return Codicon.calendar; }
}

export class EventsAction extends Action2 {
	constructor() {
		super({ id: 'elasticMessage.events', title: localize2('events', "Events"), category: localize2('agents', "Agents"), icon: Codicon.calendar, f1: true });
	}
	async run(accessor: ServicesAccessor, section?: string) {
		const editor = await accessor.get(IEditorService).openEditor(new EventsInput(accessor.get(IDialogService)), { pinned: true, revealIfOpened: true });
		if (section === 'orchestrator' && editor instanceof EventsEditor) { await editor.showOrchestrator(); }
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

export class EventsEditor extends FormPane<EventsEdit> {
	static readonly ID = 'sona.editor.events';
	private page!: HTMLElement;
	private form!: HTMLElement;
	private list!: HTMLElement;
	private log!: HTMLElement;
	private reviews!: HTMLElement;
	private session = '';
	constructor(group: IEditorGroup,
		@ITelemetryService telemetry: ITelemetryService,
		@IThemeService theme: IThemeService,
		@ICommandService private readonly commands: ICommandService,
		@IStorageService storage: IStorageService,
		@IProjectEvents private readonly events: ProjectEvents,
		@IProjectState private readonly project: IProjectState,
		@IElasticMessageService private readonly engine: IElasticMessageService,
		@IDialogService private readonly dialogs: IDialogService
	) {
		super(EventsEditor.ID, group, telemetry, theme, storage);
	}

	protected createEditor(parent: HTMLElement) {
		this._register(sectionBar(parent, this.getId(), this.commands));
		this.page = append(parent, $('.sona-events'));
		const header = append(this.page, $('.event-row'));
		append(header, $('h2', undefined, 'Events'));
		button(header, 'Orchestrator', () => this.showOrchestrator());
		const add = button(header, 'New Rule', () => this.edit(), true);
		append(this.page, $('p', undefined, 'Rules run while this session is open. Missed times are logged and skipped. Times use your local time zone.'));
		this.form = append(this.page, $('.event-form'));
		this.reviews = append(this.page, $('.orchestrator'));
		this._register(this.events.orchestrator.onDidChange(() => this.renderOrchestrator()));
		this.renderOrchestrator();
		append(this.page, $('h3', undefined, 'Rules & Schedules'));
		this.list = append(this.page, $('div'));
		append(this.page, $('h3', undefined, 'Event Log'));
		this.log = append(this.page, $('div'));
		const refresh = () => {
			if (this.session !== this.events.id) { this.session = this.events.id; this.showForm(this.editor?.draft); }
			add.disabled = !this.session;
			this.render();
		};
		this._register(this.events.onDidChange(refresh));
		refresh();
	}

	private keepDraft(): boolean {
		if (this.editor?.busy) { return true; }
		if (!this.editor?.isDirty()) { return false; }
		void this.dialogs.info('Save or cancel the current draft before starting another edit.');
		return true;
	}

	private clearForm(): void {
		this.finishForm();
		clearNode(this.form);
	}

	protected showForm(draft?: FormDraft<EventsEdit>): void {
		clearNode(this.form);
		if (!draft) { return; }
		const data = draft.data;
		if (data.session !== this.session || (data.old && !this.events.rules.includes(data.old))) {
			this.unavailable(this.form, draft);
			return;
		}
		if (data.orchestrator) { void this.showOrchestrator(draft); }
		else { this.edit(data.old, data.resume, draft); }
	}

	layout(size: Dimension) { this.page.style.height = pageHeight(this.page, size); }

	async showOrchestrator(draft?: FormDraft<EventsEdit>) {
		if (!draft && this.keepDraft()) { return; }
		const service = this.events.orchestrator;
		const session = this.events.id;
		clearNode(this.form);
		const pane = append(this.form, $('div'));
		append(pane, $('h3', undefined, 'Orchestrator'));
		append(pane, $('p', undefined, 'Choose a model from Models. Create a rule with the Review project action to schedule reviews or run one now. Log Only rules use no model calls.'));
		const c = service.ledger.config;
		const fields = append(pane, $('.fields'));
		const select = (name: string) => append(append(fields, $('label', undefined, name)), $<HTMLSelectElement>('select', { 'aria-label': name }));
		const mode = select('Review mode');
		for (const [id, name] of [['off', 'Paused'], ['observe', 'Observe'], ['ask', 'Ask & Investigate']]) { append(mode, $('option', { value: id }, name)); }
		mode.value = c.enabled ? c.investigate ? 'ask' : 'observe' : 'off';
		const model = select('Review model');
		append(model, $('option', { value: '' }, 'Select a model'));
		const number = (name: string, value: number) => {
			const el = append(append(fields, $('label', undefined, name)), $<HTMLInputElement>('input', { type: 'number', 'aria-label': name, step: 'any' }));
			el.value = String(value);
			return el;
		};
		const tokens = number('Session review tokens', c.tokens);
		const verify = number('Verify replies within (minutes)', c.verify);
		const dollars = number('Session review budget (USD)', c.dollars);
		const rate = number('API maximum USD per million tokens', c.rate);
		const prompt = append(append(pane, $('label', undefined, 'Review prompt')), $<HTMLTextAreaElement>('textarea', { rows: 5, maxlength: 3000 }));
		prompt.value = c.prompt;
		append(pane, $('p', undefined, 'Observe records summaries. Ask & Investigate proposes one action for your approval. Reviews use a dedicated model without tools. They include project context, approved requirements, plan, agent and process metadata. Review limits exclude worker turns.'));
		append(pane, $('p', undefined, 'Sona reserves tokens before each call. For API models set the highest applicable rate. Cost uses reported USD when available and that rate otherwise. Missing usage pauses reviews.'));
		const error = append(pane, $('div.error', { role: 'alert' }));
		const actions = append(pane, $('.event-row'));
		const save = button(actions, 'Save Orchestrator', async () => {
			const selected = model.selectedOptions[0];
			const external = selected?.dataset.external === 'true';
			const config = { enabled: mode.value !== 'off', investigate: mode.value === 'ask', model: model.value, external,
				tokens: +tokens.value, verify: +verify.value, dollars: +dollars.value, rate: +rate.value, prompt: prompt.value.trim() };
			if (!validReview(config)) { error.textContent = 'Choose a model, at least 1,024 tokens, a positive budget and a verification interval from 1 to 1,440 minutes. API models also need a maximum rate.'; return; }
			if (config.enabled && external && !(await this.dialogs.confirm({ message: 'Send project reviews to this API model?', detail: selected.text + '\nIncludes project context, requirements, assignments and activity. Worker messages and terminal text are excluded.', primaryButton: 'Allow reviews' })).confirmed) { return; }
			if (!this.form.contains(pane) || !pane.isConnected || session !== this.events.id) { return; }
			try { await this.submit(this.form, () => service.configure(config)); if (this.form.contains(pane)) { this.clearForm(); } }
			catch (e) { error.textContent = String(e); }
		}, true);
		button(actions, 'Cancel', () => this.clearForm());
		save.disabled = true;
		pane.inert = true;
		try {
			const catalog = await this.engine.getInferenceCatalog();
			if (!this.form.contains(pane)) { return; }
			for (const m of catalog.models) {
				const option = append(model, $('option', { value: m.id }, m.name + ' · ' + (m.runtime === 'API' ? m.path : m.runtime)));
				option.dataset.external = String(m.runtime === 'API');
			}
			if (catalog.models.some(m => m.id === c.model)) { model.value = c.model; }
			if (!catalog.models.length) { error.textContent = 'Add a local model or configure a server in Models first.'; }
			save.disabled = false;
		} catch { error.textContent = 'Could not load the model catalog.'; }
		if (this.form.contains(pane)) {
			this.track(this.form, { session, orchestrator: true }, draft);
			pane.inert = false;
		}
	}

	private renderOrchestrator() {
		const parent = this.reviews;
		clearNode(parent);
		const service = this.events.orchestrator;
		const { config, history, tokens, dollars, asks } = service.ledger;
		if (!config.enabled && !history.length) { return; }
		const row = append(parent, $('.event-row.entry'));
		const mode = !config.enabled ? 'Paused' : service.busy ? 'Review in progress' : config.investigate ? 'Ask & Investigate' : 'Observe';
		append(row, $('strong.details', undefined, 'Orchestrator · ' + mode));
		append(row, $('span', undefined, tokens.toLocaleString() + ' / ' + config.tokens.toLocaleString() + ' tokens · ' + (history.some(h => h.estimated) ? '≈ ' : '') + 'USD ' + dollars.toFixed(4) + ' / ' + config.dollars));
		if (config.enabled) { button(row, 'Pause reviews', () => service.configure({ ...config, enabled: false })); }
		if (config.investigate || asks.length) {
			append(parent, $('p', undefined, 'Questions per agent this session · up to ' + questionLimit + ' · at least ' + questionInterval / 60000 + ' minutes apart'));
			for (const name of new Set(asks.map(a => a.target))) {
				const sent = asks.filter(a => a.target === name);
				const next = Math.max(...sent.map(a => a.issued)) + questionInterval;
				const detail = sent.length >= questionLimit ? 'session limit reached' : 'next allowed at ' + new Date(next).toLocaleTimeString();
				append(parent, $('p', undefined, name + ' · ' + sent.length + '/' + questionLimit + ' questions · ' + detail));
			}
		}
		const p = service.pending;
		if (p) {
			append(parent, $('h3', undefined, 'Proposed action · ' + p.decision.agent));
			append(parent, $('p', undefined, p.decision.summary));
			append(parent, $('pre', undefined, service.detail(p)));
			const actions = append(parent, $('.event-row'));
			let sender: HTMLSelectElement | undefined;
			if (p.decision.action === 'ask') {
				sender = append(actions, $<HTMLSelectElement>('select', { 'aria-label': 'Send question as' }));
				append(sender, $('option', { value: '' }, 'Select an idle sender'));
				for (const a of service.senders) { append(sender, $('option', { value: a.name }, a.name)); }
				if (service.paired) { append(sender, $('option', { value: '@sona' }, 'sona · paired Chat client')); }
				else { append(actions, $('span', undefined, 'Connect as sona in Chat to ask without a second worker.')); }
				button(actions, 'Refresh senders', () => this.renderOrchestrator());
			}
			const approve = button(actions, 'Review and approve', () => service.approve(p, sender?.value), true);
			if (sender) { approve.disabled = true; sender.onchange = () => approve.disabled = !sender?.value; }
			button(actions, 'Dismiss', () => service.dismiss());
		}
		if (history.length) {
			const details = append(parent, $<HTMLDetailsElement>('details'));
			details.open = true;
			append(details, $('summary', undefined, 'Review history'));
			for (const h of history) {
				const item = append(details, $('div.entry'));
				append(item, $('strong', undefined, [new Date(h.at).toLocaleString(), h.rule, h.target, h.status, h.deadline && 'Verify by ' + new Date(h.deadline).toLocaleString()].filter(Boolean).join(' · ')));
				if (h.tokens) { append(item, $('p', undefined, h.tokens.toLocaleString() + ' tokens · ' + (h.estimated ? '≈ ' : '') + 'USD ' + h.cost!.toFixed(4))); }
				if (h.summary) { append(item, $('p', undefined, h.summary)); }
			}
		}
	}

	private render() {
		clearNode(this.list);
		clearNode(this.log);
		if (!this.events.rules.length) { append(this.list, $('p', undefined, 'No rules yet. Start with Log Only to preview a rule.')); }
		for (const r of this.events.rules) {
			if (r.action === 'start_meeting') { append(this.list, $('p', undefined, r.name + ' · Manage on the Meetings page')); continue; }
			const row = append(this.list, $('.event-row.entry'));
			const info = append(row, $('div.details'));
			append(info, $('strong', undefined, r.name));
			const when = r.when === 'interval' ? 'Every ' + r.minutes + ' min' : triggers[r.when];
			const next = timed(r.when) && r.enabled && r.next ? new Date(r.next).toLocaleString() : '';
			append(info, $('p', undefined, [when, next, r.task ? 'T' + r.task : r.agent, r.logOnly ? 'Log Only' : r.action === 'notify' ? 'Notify' : r.action === 'orchestrator_cycle' ? 'Review' : 'Instruct', r.count + '/' + r.max, !r.enabled && 'Paused'].filter(Boolean).join(' · ')));
			button(row, 'Run Now', () => this.events.run(r)).disabled = !r.enabled;
			button(row, r.enabled ? 'Pause' : 'Resume', async () => {
				if (!r.enabled && timed(r.when) && r.next! <= Date.now()) { this.edit(r, true); }
				else { await this.events.save({ ...r, enabled: !r.enabled }); }
			});
			button(row, 'Edit', () => this.edit(r));
			button(row, 'Delete', async () => {
				if (this.keepDraft()) { return; }
				if ((await this.dialogs.confirm({ message: 'Delete “' + r.name + '”?', primaryButton: 'Delete' })).confirmed) {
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

	private edit(old?: Schedule, resume = false, draft?: FormDraft<EventsEdit>) {
		if (!draft && this.keepDraft()) { return; }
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
		const when = select('When', Object.entries(triggers).filter(([k]) => k !== 'manual'), old?.when ?? 'agent.idle');
		const available = old?.last === undefined ? 0 : old.last + old.cooldown * 60000;
		const suggested = Math.ceil(Math.max(Date.now() + 600000, available) / 60000) * 60000;
		const start = input('First run', localTime(resume ? suggested : old?.next ?? suggested), 'datetime-local');
		const minutes = input('Repeat every (minutes)', String(old?.minutes ?? 15), 'number');
		const choices: [string, string][] = [['', 'Any · notifications only']];
		for (const a of this.events.targets) { choices.push([a.name, a.name]); }
		for (const t of this.project.snapshot.plan?.tasks ?? []) { choices.push(['#' + t.id, 'T' + t.id + ' · ' + t.title + ' — ' + (t.owner || 'unassigned')]); }
		const target = select('Agent or plan task', choices, old?.task ? '#' + old.task : old?.agent ?? '');
		const action = select('Action', [['notify', 'Notify me'], ['instruct_agent', 'Instruct agent'], ['orchestrator_cycle', 'Review project']], old?.action ?? 'notify');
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
			action.options[1].disabled = action.options[2].disabled = advisory(kind);
			if (advisory(kind)) { action.value = 'notify'; }
			hint.textContent = action.value === 'orchestrator_cycle' ? 'Review the project with your Orchestrator settings. The message gives focus to this review.' : action.value === 'notify' ? 'Notifications appear in Sona.' : 'Uses a turn. Only idle agents with an open, unblocked assignment can receive instructions.';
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
			if (!this.form.contains(name) || session !== this.session || old && !this.events.rules.includes(old)) { error.textContent = 'Rule or session changed. Reopen the editor.'; return; }
			try { await this.submit(this.form, () => this.events.save(r, reset?.checked)); if (this.form.contains(name)) { this.clearForm(); } }
			catch (e) { error.textContent = String(e); }
		}, true);
		button(actions, 'Cancel', () => this.clearForm());
		this.track(this.form, { session, old, resume }, draft);
		if (!draft) { name.focus(); }
	}
}
