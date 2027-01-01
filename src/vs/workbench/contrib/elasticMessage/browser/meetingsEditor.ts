// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import './media/events.css';
import { $, append, clearNode, Dimension } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize2 } from '../../../../nls.js';
import { Action2 } from '../../../../platform/actions/common/actions.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { DraftInput, FormDraft, FormPane } from './formDraft.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { DirectChatView } from './directChat.js';
import { GroupChats, IGroupChats } from './groupChats.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { pageHeight, sectionBar } from './pages.js';
import { Rule, Schedule, validate } from './eventRules.js';
import { IProjectEvents, ProjectEvents } from './projectEvents.js';

interface MeetingsEdit { session: string; old?: Schedule }

export class MeetingsInput extends DraftInput<FormDraft<MeetingsEdit>> {
	override get typeId() { return 'sona.input.meetings'; }
	override getName() { return 'Meetings'; }
	override getIcon() { return Codicon.commentDiscussion; }
}

export class MeetingsAction extends Action2 {
	constructor() {
		super({ id: 'elasticMessage.meetings', title: localize2('meetings', "Meetings"), category: localize2('agents', "Agents"), icon: Codicon.commentDiscussion, f1: true });
	}
	async run(accessor: ServicesAccessor) {
		await accessor.get(IEditorService).openEditor(new MeetingsInput(accessor.get(IDialogService)), { pinned: true, revealIfOpened: true });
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

export class MeetingsEditor extends FormPane<MeetingsEdit> {
	static readonly ID = 'sona.editor.meetings';
	private page!: HTMLElement;
	private form!: HTMLElement;
	private list!: HTMLElement;
	private log!: HTMLElement;
	private session = '';
	constructor(group: IEditorGroup,
		@ITelemetryService telemetry: ITelemetryService,
		@IThemeService theme: IThemeService,
		@ICommandService private readonly commands: ICommandService,
		@IStorageService storage: IStorageService,
		@IProjectEvents private readonly events: ProjectEvents,
		@IViewsService private readonly views: IViewsService,
		@IGroupChats private readonly groups: GroupChats,
		@IDialogService private readonly dialogs: IDialogService
	) {
		super(MeetingsEditor.ID, group, telemetry, theme, storage);
	}

	protected createEditor(parent: HTMLElement) {
		this._register(sectionBar(parent, this.getId(), this.commands));
		this.page = append(parent, $('.sona-events.sona-meetings'));
		const header = append(this.page, $('.event-row'));
		append(header, $('h2', undefined, 'Meetings'));
		const add = button(header, 'New Meeting', () => this.edit(), true);
		append(this.page, $('p', undefined, 'Schedules use local time and run while this session is open. Missed meetings are skipped. Review runs and skips in Events.'));
		this.form = append(this.page, $('.event-form'));
		this.log = append(this.page, $('div'));
		this.list = append(this.page, $('div'));
		const refresh = () => {
			if (this.session !== this.events.id) { this.session = this.events.id; this.showForm(this.editor?.draft); }
			add.disabled = !this.session;
			this.schedule();
		};
		this._register(this.events.onDidChange(refresh));
		this._register(this.events.meetings.onDidChange(() => { this.minutes(); this.schedule(); }));
		refresh();
		this.minutes();
	}

	private async openGroup(id: string) {
		const g = this.groups.find(id);
		if (!g) { await this.dialogs.info('This group was deleted or is unavailable in this project.'); return; }
		(await this.views.openView<DirectChatView>(DirectChatView.ID, true))?.openGroup(g);
	}

	private start(rule: Schedule) {
		this.events.run(rule);
		const live = this.events.meetings.active;
		if (live?.groupId) { void this.openGroup(live.groupId); }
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

	protected showForm(draft?: FormDraft<MeetingsEdit>): void {
		clearNode(this.form);
		if (!draft) { return; }
		const data = draft.data;
		if (data.session !== this.session || (data.old && !this.events.rules.includes(data.old))) {
			this.unavailable(this.form, draft);
			return;
		}
		this.edit(data.old, draft);
	}

	layout(size: Dimension) { this.page.style.height = pageHeight(this.page, size); }

	private schedule() {
		clearNode(this.list);
		const rules = this.events.rules.filter(r => r.meeting);
		append(this.list, $('h3', undefined, 'Meetings & schedules'));
		if (!rules.length) { append(this.list, $('p', undefined, 'Create a meeting to choose an agenda and attendees.')); }
		for (const r of rules) {
			const row = append(this.list, $('.event-row.entry'));
			const info = append(row, $('div.details'));
			append(info, $('strong', undefined, r.name));
			append(info, $('p', undefined, r.text));
			append(info, $('p', undefined, [r.meeting!.attendees.join(', '), r.when === 'interval' ? 'Every ' + r.minutes + ' min' : r.when === 'once' ? 'Once' : 'On demand',
				r.enabled && r.next && new Date(r.next).toLocaleString(), r.logOnly ? 'Draft · No invitations scheduled' : !r.enabled && 'Paused'].filter(Boolean).join(' · ')));
			if (!r.logOnly) {
				button(row, 'Start Now', () => this.start(r), true).disabled = !r.enabled || !!this.events.meetings.active;
				button(row, r.enabled ? 'Pause' : 'Resume', () => {
					if (!r.enabled && r.next && r.next <= Date.now()) { this.edit(r); }
					else { void this.events.save({ ...r, enabled: !r.enabled }); }
				});
			}
			button(row, r.logOnly ? 'Review draft' : 'Edit', () => this.edit(r), r.logOnly);
			button(row, 'Delete', async () => {
				if (this.keepDraft()) { return; }
				if ((await this.dialogs.confirm({ message: 'Delete this schedule?', primaryButton: 'Delete' })).confirmed) { this.events.remove(r); }
			});
		}
		const latest = this.events.log.find(e => rules.some(r => r.name === e.rule));
		if (latest) { append(this.list, $('p', { role: 'status' }, 'Last run · ' + new Date(latest.at).toLocaleString() + ' · ' + latest.rule + ' · ' + (latest.result === 'Log Only · Would start meeting' ? 'No invitations sent' : latest.result))); }
	}

	private edit(old?: Schedule, draft?: FormDraft<MeetingsEdit>) {
		if (!draft && this.keepDraft()) { return; }
		clearNode(this.form);
		const session = this.session;
		append(this.form, $('h3', undefined, old ? 'Edit meeting' : 'New meeting'));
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
		const name = input('Meeting name', old?.name ?? '');
		const agenda = append(label('Agenda'), $('textarea', { maxlength: 1200 })) as HTMLTextAreaElement;
		agenda.value = old?.text ?? '';
		const names = this.events.targets.map(a => a.name);
		const sender = select('Send as', [['@sona', 'sona · paired Chat client'], ...names.map((n): [string, string] => [n, n])], old?.meeting?.sender ?? '@sona');
		const facilitator = select('Facilitator', [['human', 'Human'], ['orchestrator', 'Orchestrator']], old?.meeting?.facilitator ?? 'human');
		const rounds = select('Rounds', [['1', 'One check-in'], ['2', 'Check-in + optional follow-up']], String(old?.meeting?.rounds ?? 1));
		const expired = old?.when === 'once' && old.next !== undefined && old.next <= Date.now();
		if (expired) { append(this.form, $('p', undefined, 'The original time has passed. Start now or choose a new time.')); }
		const when = select('Schedule', [['manual', 'Now'], ['once', 'Once'], ['interval', 'Recurring']], expired ? 'manual' : old?.when ?? 'manual');
		const next = input('First run', localTime(old?.next ?? Date.now() + 600000), 'datetime-local');
		const interval = input('Every (minutes)', String(old?.minutes ?? 60), 'number');
		when.onchange = () => { next.disabled = when.value === 'manual'; interval.disabled = when.value !== 'interval'; };
		when.dispatchEvent(new Event('change'));
		const cooldown = input('Cooldown (minutes)', String(old?.cooldown ?? 10), 'number');
		const max = input('Run limit', String(old?.max ?? 10), 'number');
		const reset = old?.count ? input('Reset run count', '', 'checkbox') : undefined;
		const group = append(this.form, $('fieldset.event-row'));
		append(group, $('legend', undefined, 'Attendees'));
		const checks = names.map(n => {
			const box = append(append(group, $('label', undefined, n)), $('input', { type: 'checkbox' })) as HTMLInputElement;
			box.checked = old?.meeting?.attendees.includes(n) ?? n !== sender.value;
			return box;
		});
		sender.onchange = () => checks.forEach((b, i) => { b.disabled = names[i] === sender.value; if (b.disabled) { b.checked = false; } });
		sender.dispatchEvent(new Event('change'));
		button(group, 'Select all', () => {
			checks.forEach(b => b.checked = !b.disabled);
			group.dispatchEvent(new Event('input', { bubbles: true }));
		});
		append(this.form, $('p', undefined, 'Pair sona in Chat for ordered turns and a shared transcript. A worker sender uses individual invitations. Invitations ask attendees to report progress without editing files. Orchestrator drafts use the configured review model, including external endpoints, and share its budget.'));
		const error = append(this.form, $('.error'));
		const row = append(this.form, $('.event-row'));
		const submit = button(row, 'Start Now', async () => {
			const r: Rule = { id: old?.id ?? generateUuid(), action: 'start_meeting', name: name.value.trim(), text: agenda.value.trim(),
				when: when.value as Rule['when'], next: next.disabled ? undefined : new Date(next.value).getTime(), minutes: interval.valueAsNumber,
				cooldown: cooldown.valueAsNumber, max: max.valueAsNumber, enabled: true, logOnly: false,
				meeting: { sender: sender.value, attendees: names.filter((_, i) => checks[i].checked), rounds: rounds.value === '2' ? 2 : 1,
					facilitator: facilitator.value === 'human' ? 'human' : 'orchestrator' } };
			const issue = validate(r);
			if (issue || r.next && r.next <= Date.now()) { error.textContent = issue ?? 'Choose a future start time.'; return; }
			const now = r.when === 'manual';
			const paired = now && sender.value === '@sona';
			const binding = () => this.groups.meetingBinding(r.meeting!.attendees);
			const original = paired && binding();
			if (paired && !original) {
				error.textContent = 'Connect as sona in Chat and select attendees from one project.';
				return;
			}
			if (!(await this.dialogs.confirm({ message: now ? 'Send invitations now?' : 'Schedule this meeting?',
				detail: ['From ' + sender.value + ' to ' + r.meeting!.attendees.join(', '), r.text,
					sender.value === '@sona' ? 'Speakers receive excerpts from earlier answers in this group. Pairing must be active at start.' : '',
					now ? '' : 'First invitations at ' + new Date(r.next!).toLocaleString() + (r.when === 'interval' ? ', then every ' + r.minutes + ' minutes' : ''),
					r.meeting!.facilitator === 'orchestrator' ? 'Sends agenda and replies to the configured review model.' : 'Human minutes'].filter(Boolean).join('\n'),
				primaryButton: now ? 'Send Invitations' : 'Schedule Meeting' })).confirmed) { return; }
			if (!this.form.contains(name) || session !== this.session || old && !this.events.rules.includes(old)) { return; }
			const changed = () => paired && binding() !== original;
			const message = 'The project, pairing or attendees changed. Review before starting.';
			if (changed()) { error.textContent = message; return; }
			try {
				const saved = await this.submit(this.form, () => this.events.save(r, reset?.checked));
				if (session !== this.session || !this.form.contains(name)) { return; }
				this.clearForm();
				if (changed()) { append(this.form, $('p.error', undefined, message)); return; }
				if (now) { this.start(saved); }
			} catch (e) { error.textContent = String(e); }
		}, true);
		const update = () => { submit.textContent = when.value === 'manual' ? 'Start Now' : 'Schedule Meeting'; };
		when.addEventListener('change', update);
		update();
		button(row, 'Cancel', () => this.clearForm());
		this.track(this.form, { session, old }, draft);
		if (!draft) { name.focus(); }
	}

	private minutes() {
		clearNode(this.log);
		const service = this.events.meetings;
		for (const m of service.history) {
			const live = m === service.active;
			const box = append(this.log, $(live ? '.event-form' : 'details.entry'));
			append(box, $(live ? 'h3' : 'summary', undefined, [m.name, new Date(m.at).toLocaleString(), 'Round ' + m.round, m.stage].join(' · ') + (!live && m.unsaved ? ' · Unsent edits' : '')));
			append(box, $('p', undefined, m.agenda + ' · via ' + m.spec.sender + ' · ' + m.spec.facilitator));
			if (m.groupId) { button(box, 'Open group chat', () => this.openGroup(m.groupId!)); }
			if (m.note) { append(box, $('p', undefined, m.note)); }
			for (const s of m.seats) {
				append(box, $('p', undefined, s.name + ' · ' + (s.absent ? 'Absent · ' + s.absent : [s.notice, s.decision, ...(live ? s.answers : []), s.received !== undefined && s.received + '/' + s.questions.length + ' replies'].filter(Boolean).join(' · ') || 'Awaiting reply')));
			}
			if (!live) {
				if (m.unsaved) {
					append(box, $('p', undefined, 'Unsent edits saved on this Mac. Copy them before discarding. Only the last 30 meetings are kept.'));
					const recovered = (title: string, value: string) => {
						const field = append(append(box, $('label', undefined, title)), $('textarea', { rows: 3 })) as HTMLTextAreaElement;
						field.readOnly = true;
						field.value = value;
					};
					for (const key of ['decisions', 'blockers', 'actions'] as const) {
						if (m.unsaved[key] !== undefined) { recovered('Unsent ' + key, m.unsaved[key]); }
					}
					for (const [name, value] of Object.entries(m.unsaved.scoped ?? {})) { recovered('Unsent decision for ' + name, value); }
					button(box, 'Discard unsent edits', async () => {
						if ((await this.dialogs.confirm({ message: 'Discard the unsent edits for ' + m.name + '?', primaryButton: 'Discard' })).confirmed) {
							service.discard(m);
						}
					});
				}
				for (const line of ['Decisions · ' + m.decisions, 'Blockers · ' + m.blockers, 'Proposed actions · ' + m.actions]) { append(box, $('p', undefined, line)); }
				continue;
			}
			if (m.stage === 'Waiting') {
				append(box, $('p', undefined, 'Replies due by ' + new Date(m.deadline).toLocaleTimeString()));
				button(box, 'End early', () => service.end(m, { decisions: '', blockers: '', actions: '' }, new Map()));
			}
			if (m.stage !== 'Review') { continue; }
			append(box, $('p', undefined, 'Auto-adjourn at ' + new Date(m.deadline).toLocaleTimeString() + '. Unsent edits stay on this Mac. Proposals require separate approval in Plan.'));
			if (m.round === 1 && m.spec.rounds === 2 && m.seats.some(s => s.answers.length)) {
				append(box, $('p', undefined, 'Round two keeps your edits. Review them again after the replies.'));
				const row = append(box, $('.fields'));
				const who = append(row, $('select', { 'aria-label': 'Follow-up attendee' })) as HTMLSelectElement;
				for (const s of m.seats.filter(s => s.answers.length)) { append(who, $('option', { value: s.name }, s.name)); }
				const q = append(row, $('input', { placeholder: 'Conflict or dependency', maxlength: 500 })) as HTMLInputElement;
				const error = append(box, $('.error'));
				button(row, 'Ask round two', () => {
					error.textContent = service.followUp(m, who.value, q.value) ?? '';
				});
			}
			const fields = append(box, $('.fields'));
			const field = (title: string, key: 'decisions' | 'blockers' | 'actions' | 'scoped', name = '') => {
				const parent = key === 'scoped' ? recipients : fields;
				const maxlength = key === 'scoped' ? 500 : 1000;
				const el = append(append(parent, $('label', undefined, title)), $('textarea', { maxlength, rows: 3 })) as HTMLTextAreaElement;
				const scopedEdits = m.unsaved?.scoped;
				el.value = key === 'scoped' ? (scopedEdits && Object.hasOwn(scopedEdits, name) ? scopedEdits[name] : '') : m.unsaved?.[key] ?? m[key];
				el.oninput = () => service.edit(m, key, el.value, name);
				return el;
			};
			const decisions = field('Decisions', 'decisions');
			const blockers = field('Blockers', 'blockers');
			const actions = field('Proposed action items', 'actions');
			append(box, $('p', undefined, m.groupId ? 'Minutes stay in the group. Only filled-in individual decisions are sent to workers.' : 'Only the individual decision below accompanies each return-to-work message.'));
			const recipients = append(box, $('.fields'));
			const scoped = new Map(m.seats.filter(s => s.questions.length).map(s => [s.name, field('Decision for ' + s.name, 'scoped', s.name)]));
			button(box, 'Save minutes and adjourn', () => service.end(m, { decisions: decisions.value, blockers: blockers.value, actions: actions.value },
				new Map([...scoped].map(([name, el]) => [name, el.value]))), true);
		}
	}
}
