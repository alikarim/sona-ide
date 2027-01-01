// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { $, addDisposableListener, append, clearNode, getWindow } from '../../../../base/browser/dom.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { manageAccess } from './clientAccess.js';
import { showDecision } from './conversationViews.js';
import { DirectProject } from './directMessages.js';
import { GroupChats, IGroupChats } from './groupChats.js';
import { Group } from './groupTurns.js';
import { peerText } from './peerText.js';

export async function createGroup(groups: GroupChats, scope: DirectProject, quick: IQuickInputService) {
	const choices = groups.direct.agents(scope).filter(a => a.name !== 'sona').map(a => ({ label: a.name, description: a.state }));
	const members = await quick.pick(choices, { canPickMany: true, placeHolder: 'Choose up to 16 workers in ' + scope.project });
	if (!members?.length) { return; }
	const title = await quick.input({ prompt: 'Group name', validateInput: async v => !v.trim() || v.length > 80 ? 'Use 1–80 characters.' : undefined });
	if (!title) { return; }
	const current = groups.direct.projects.find(p => p.session === scope.session && p.project === scope.project && p.name === 'sona');
	if (!current) { throw new Error('The Chat project or participant changed.'); }
	return groups.create(current, title, members.map(m => m.label));
}

/** Both surfaces observe the same draft, ordered speakers and send guard. */
export class GroupPane extends Disposable {
	private readonly body = $('.dm-room.group-room', { tabindex: -1 });
	private readonly transcript = $('.dm-log', { role: 'log', 'aria-label': 'Group conversation', tabindex: 0 });
	private readonly actions = $('.dm-questions');
	private readonly status = $('.dm-feedback', { role: 'status' });
	private readonly mode = $('.dm-mode', { role: 'group', 'aria-label': 'Speaker order' });
	private readonly text = $<HTMLTextAreaElement>('textarea', { rows: 3, maxlength: 1500, 'aria-label': 'Group post', placeholder: 'Write a local post…' });
	private readonly visible: IntersectionObserver;
	private readonly tools = this._register(new DisposableStore());
	private readonly rows = new Map<string, HTMLElement>();
	private last = '';
	private frame = 0;
	private raw = false;
	constructor(parent: HTMLElement, private readonly group: Group, back: (() => void) | undefined, expand: (() => void) | undefined,
		@IDialogService dialogs: IDialogService,
		@IGroupChats private readonly groups: GroupChats,
		@IInstantiationService private readonly services: IInstantiationService,
		@INotificationService private readonly notify: INotificationService,
	) {
		super();
		const bar = append(this.body, $('.dm-bar'));
		if (back) { this.button(bar, 'Back', back); }
		append(bar, $('.dm-title', undefined, $('strong', { title: group.project }, group.title)));
		const raw = this.button(bar, 'Raw text', () => {
			this.raw = !this.raw;
			raw.setAttribute('aria-pressed', String(this.raw));
			this.last = '';
			this.update();
		});
		if (expand) { this.button(bar, 'Expand', expand); }
		const access = $('.dm-access');
		const remove = this.button(access, 'Delete group…', async () => {
			if (!groups.canDelete(group)) { return; }
			const result = await dialogs.confirm({
				message: 'Delete group “' + group.title + '”?',
				detail: 'This removes the local conversation and draft. Broker history and saved meeting records remain.',
				primaryButton: 'Delete group'
			});
			if (!result.confirmed || this._store.isDisposed) { return; }
			if (!groups.deleteGroup(group)) { this.notify.warn('Group changed. Check the active meeting or turn.'); }
		});
		const compose = $('.dm-compose');
		const help = $('.dm-hint', undefined, 'Select speakers in order to share excerpts. No speakers means a local post.');
		const submit = this.button(compose, 'Post locally', () => groups.post(group, group.draft, group.order));
		submit.className = 'dm-primary';
		compose.prepend(help, this.mode, this.text);
		this.body.append(access, this.transcript, this.actions, this.status, compose);
		append(parent, this.body);
		this._register(addDisposableListener(this.text, 'input', () => {
			group.draft = this.text.value;
			groups.save(group);
		}));
		this._register(addDisposableListener(this.text, 'keydown', e => {
			if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.isComposing) {
				e.stopPropagation(); e.preventDefault();
				if (!e.repeat && !submit.disabled) { submit.click(); }
			}
		}));
		const win = getWindow(parent);
		this.visible = new win.IntersectionObserver(() => this.measure(), { root: this.transcript });
		this._register({ dispose: () => { this.visible.disconnect(); win.cancelAnimationFrame(this.frame); } });
		this._register(addDisposableListener(this.body, 'focusin', () => this.measure()));
		this._register(addDisposableListener(win, 'focus', () => this.measure()));
		this._register(addDisposableListener(this.transcript, 'scroll', () => this.measure()));
		const speakers = group.members.map(name => this.button(this.mode, name, () => {
			group.order = group.order.includes(name) ? group.order.filter(n => n !== name) : [...group.order, name];
			groups.save(group);
		}));
		let actionsKey = '';
		const update = () => {
			const scope = groups.scope(group);
			const connected = groups.connected(group);
			const active = groups.active(group) ?? group.turns.findLast(t => groups.canCancel(group, t));
			const decision = active?.sent && groups.direct.model.needsYou.find(q => q.id === active.sent);
			const cancel = active && groups.canCancel(group, active);
			remove.disabled = !groups.canDelete(group);
			compose.hidden = this.transcript.hidden = this.actions.hidden = !scope;
			this.status.textContent = !scope ? 'Group unavailable in this project or session.' :
				[active?.note, group.feedback, group.queue.length ? 'Next · ' + group.queue.map(n => n.agent).join(' → ') : ''].filter(Boolean).join(' · ');
			const key = JSON.stringify([scope?.access.state, connected, active?.status, active?.id, cancel, decision && decision.id, groups.direct.model.hasOlder, group.meeting, groups.direct.trusted]);
			if (actionsKey !== key) {
				actionsKey = key;
				this.tools.clear();
				clearNode(this.actions);
				clearNode(access);
				if (scope) {
					append(access, $('span', undefined, connected ? 'Connected as sona' : 'Local only'));
					if (groups.direct.trusted) {
						this.button(access, connected ? 'Manage access' : 'Connect as sona…', () => this.services.invokeFunction(manageAccess, groups.scope(group) ?? scope, !connected), this.tools);
					}
					append(access, remove);
					if (active) {
						append(this.actions, $('span', undefined, '@' + active.agent + ' · ' + active.status));
						if (cancel) { this.button(this.actions, 'Cancel question', () => groups.cancel(group, active), this.tools); }
						if (decision) { this.button(this.actions, 'Needs You', () => this.services.invokeFunction(showDecision, decision.id), this.tools); }
						if (groups.direct.model.hasOlder) { this.button(this.actions, 'Load earlier messages', () => groups.direct.model.loadOlder(), this.tools); }
						if (active.status === 'checking') { this.button(this.actions, 'Check again', () => groups.check(group, active), this.tools); }
						if (active.status === 'absent' && !group.meeting) {
							if (!active.supervised) {
								this.button(this.actions, 'Retry invitation', () => groups.retry(group, active), this.tools).disabled = !connected;
							}
							this.button(this.actions, 'Dismiss', () => { active.status = 'skipped'; groups.stop(group); groups.save(group); }, this.tools);
						}
					}
				}
			}
			if (this.text.value !== group.draft) { this.text.value = group.draft; }
			this.text.disabled = !groups.direct.trusted;
			for (const [i, b] of speakers.entries()) {
				const name = group.members[i];
				const index = group.order.indexOf(name);
				b.textContent = (index < 0 ? '' : (index + 1) + ' · ') + name;
				b.setAttribute('aria-pressed', String(index >= 0));
				b.disabled = index < 0 && (!connected || !!active || !!group.meeting);
			}
			submit.disabled = !scope || !group.draft.trim() || !groups.direct.trusted || !!group.order.length && (!connected || !!active || !!group.meeting);
			submit.textContent = group.order.length ? 'Post and invite ' + group.order.length : 'Post locally';
			if (!scope) { this.text.value = ''; this.visible.disconnect(); clearNode(this.transcript); this.rows.clear(); this.last = ''; return; }
			this.update();
		};
		this._register(groups.onDidChange(update));
		this._register(groups.direct.onDidChange(update));
		update();
	}

	private button(parent: HTMLElement, label: string, run: () => unknown, store?: DisposableStore) {
		const button = append(parent, $<HTMLButtonElement>('button', { type: 'button' }, label));
		const listener = addDisposableListener(button, 'click', async () => {
			try { await run(); } catch (e) { this.notify.error(String(e)); }
		});
		if (store) { store.add(listener); } else { this._register(listener); }
		return button;
	}

	focus() { this.text.focus(); }

	private update() {
		const log = this.transcript;
		const key = JSON.stringify(this.group.posts.map(p => [p.id, p.kind === 'notice' ? p.text : '']));
		if (this.last === key) { return; }
		const follow = !this.last || log.scrollHeight - log.scrollTop - log.clientHeight < 24;
		const offset = log.scrollTop;
		this.last = key;
		this.rows.clear();
		this.visible.disconnect();
		clearNode(log);
		if (!this.group.posts.length) { append(log, $('p.dm-info', undefined, 'Start a discussion. Posting locally does not wake any worker.')); }
		for (const p of this.group.posts) {
			const row = append(log, $('article', { 'data-message': p.id }));
			if (p.kind === 'post') { row.classList.add('dm-out'); }
			append(row, $('.dm-meta', undefined, $('strong', undefined, p.author), $('time', undefined, new Date(p.at).toLocaleTimeString())));
			append(row, peerText([{ type: 'text', text: p.text }], this.raw || p.kind === 'notice')).classList.add('dm-content');
			this.rows.set(p.id, row);
			this.visible.observe(row);
		}
		log.scrollTop = follow ? log.scrollHeight : offset;
		this.measure();
	}

	private measure() {
		if (this.frame || this._store.isDisposed) { return; }
		this.frame = getWindow(this.body).requestAnimationFrame(() => {
			this.frame = 0;
			const doc = this.body.ownerDocument;
			if (!doc.hasFocus() || !this.body.contains(doc.activeElement)) { return; }
			const area = this.transcript.getBoundingClientRect();
			const outer = this.body.getBoundingClientRect();
			const shown = new Set<string>();
			for (const [id, row] of this.rows) {
				const rect = row.getBoundingClientRect();
				const top = Math.max(area.top, outer.top, rect.top);
				const bottom = Math.min(area.bottom, outer.bottom, rect.bottom);
				if (rect.height && bottom - top >= Math.min(24, rect.height) &&
					row.contains(doc.elementFromPoint(rect.left + rect.width / 2, (top + bottom) / 2))) { shown.add(id); }
			}
			this.groups.mark(this.group, shown);
		});
	}
}
