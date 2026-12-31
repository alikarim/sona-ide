// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { $, addDisposableListener, append, clearNode } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { displayName } from './elasticMessageModel.js';
import { IHealthHistory, reasons } from './healthHistory.js';
import { defaults, IMonitoringSettings, IProjectState, validSettings } from './projectState.js';

export function renderMonitoring(page: HTMLElement, store: DisposableStore, project: IProjectState, history: IHealthHistory, draft: IMonitoringSettings | undefined, edit: (value?: IMonitoringSettings) => void): void {
	const initial = draft ?? project.settings;
	const body = append(page, $('.monitoring-settings'));
	const form = append(body, $('section'));
	append(form, $('h3', undefined, 'Monitoring intervals'));
	append(form, $('p.detail', undefined, 'These settings apply to this workspace. Monitoring runs while the window is open and uses no model calls.'));
	const fields = new Map<Exclude<keyof IMonitoringSettings, 'telemetry' | 'retention'>, HTMLInputElement>();
	const field = (key: Exclude<keyof IMonitoringSettings, 'telemetry' | 'retention'>, name: string, min: number, max: number, hint: string) => {
		const label = append(form, $('label.interval'));
		append(label, $('strong', undefined, name));
		const input = append(label, $<HTMLInputElement>('input', { type: 'number', min, max, step: 1, 'aria-label': name + ' in seconds' }));
		input.value = String(initial[key]);
		fields.set(key, input);
		append(label, $('span', undefined, 'sec'));
		append(label, $('span.detail', undefined, hint));
	};
	field('active', 'Active sampling', 3, 30, 'While Monitor is visible or an idle agent has an open objective.');
	field('background', 'Background sampling', 3, 120, 'For other live terminal agents. Must be at least the active interval.');
	field('idle', 'Idle warning', 30, 3600, 'Flag unexplained inactivity. Only objectives with reminders enabled can wake an agent.');
	field('long', 'Long command', 60, 86400, 'Ask for a progress check instead of assuming a long command has stalled.');
	append(form, $('h3', undefined, 'OpenTelemetry'));
	const option = append(form, $('label'));
	const enabled = append(option, $<HTMLInputElement>('input', { type: 'checkbox', 'aria-label': 'Enable OpenTelemetry' }));
	enabled.checked = initial.telemetry;
	append(option, $('span', undefined, ' Enable for newly started agents'));
	append(form, $('p.detail', undefined, 'Collect local usage, timing and provider warnings from Claude Code, Codex and model agents. Warnings pause automatic idle reminders. No prompts, tool arguments or responses are saved in telemetry. Disable to stop collection. Restart agents to change their exporters.'));
	const historyLabel = append(form, $('label.interval'));
	append(historyLabel, $('strong', undefined, 'History limit'));
	const retention = append(historyLabel, $<HTMLInputElement>('input', { type: 'number', min: 10, max: 500, step: 1, 'aria-label': 'Telemetry history limit' }));
	retention.value = String(initial.retention);
	append(historyLabel, $('span', undefined, 'rows'));
	append(historyLabel, $('span.detail', undefined, 'Keep 10–500 summaries per session. Entries older than 14 days are pruned on write.'));
	const receiver = append(form, $('p.detail.telemetry-status'));
	const actions = append(form, $('.role-toolbar'));
	const save = store.add(new Button(actions, defaultButtonStyles));
	save.label = 'Save Monitoring';
	const reset = store.add(new Button(actions, { ...defaultButtonStyles, secondary: true }));
	reset.label = 'Restore Defaults';
	const notice = append(form, $('p.detail', { role: 'status' }));
	const validate = () => {
		const seconds = (key: Exclude<keyof IMonitoringSettings, 'telemetry' | 'retention'>) => fields.get(key)!.valueAsNumber;
		const value = { telemetry: enabled.checked, retention: retention.valueAsNumber, active: seconds('active'), background: seconds('background'), idle: seconds('idle'), long: seconds('long') };
		const invalid = [...fields.values()].find(input => !input.value || !input.validity.valid);
		save.enabled = validSettings(value);
		notice.textContent = !retention.value || !retention.validity.valid ? 'Enter a history limit of 10 to 500 rows.' : invalid ? 'Enter a whole number from ' + invalid.min + ' to ' + invalid.max + ' for ' + invalid.getAttribute('aria-label') + '.' : !save.enabled ? 'Background sampling must be at least the active interval.' : '';
		return value;
	};
	validate();
	for (const input of [...fields.values(), retention, enabled]) { store.add(addDisposableListener(input, 'input', () => edit(validate()))); }
	store.add(reset.onDidClick(() => {
		enabled.checked = false;
		retention.value = String(defaults.retention);
		for (const [key, input] of fields) { input.value = String(defaults[key]); }
		edit(validate());
		notice.textContent = 'Save to apply the default intervals.';
	}));
	store.add(save.onDidClick(() => {
		const value = validate();
		if (save.enabled) {
			project.configure(value);
			edit();
			notice.textContent = 'Monitoring settings saved.';
		}
	}));

	const panel = append(body, $('section'));
	append(panel, $('h3', undefined, 'Current session'));
	const summary = append(panel, $('p.detail'));
	const agents = append(panel, $('.observations'));
	const refresh = () => {
		const { state, observations, sampledAt, telemetry } = project.snapshot;
		receiver.textContent = !project.settings.telemetry ? 'Receiver off' : !telemetry ? 'Receiver status unavailable' : telemetry.storageError ? 'History unavailable · check session file permissions' :
			!telemetry.listening ? 'Enabled · waiting for a new agent' : 'Listening on loopback · ' + telemetry.rows.filter(r => r.observedAt).length + ' of ' + telemetry.rows.length + ' agents reporting' + (telemetry.rows.some(r => r.partial) ? ' · Partial signals' : '');
		summary.textContent = !state.connected ? 'Broker disconnected. Monitoring paused.' : !observations.size ? 'No running agents.' :
			sampledAt !== undefined ? 'Processes sampled at ' + new Date(sampledAt).toLocaleTimeString() : 'No current process sample.';
		clearNode(agents);
		for (const [name, observation] of observations) {
			const status = { clear: 'No command observed', executing: 'Command observed', unknown: 'Process status unknown', unsupported: 'Limited process visibility', 'long-running': 'Long-running command', 'no-shell': 'Model without shell tools' }[observation];
			append(agents, $('.observation', undefined, $('strong', undefined, displayName(name)), $('span', undefined, status)));
		}
	};
	store.add(project.onDidChange(refresh));
	refresh();
	append(panel, $('h3', undefined, 'Recent history'));
	const list = append(panel, $('.monitor-history'));
	const update = () => {
		clearNode(list);
		if (!history.entries.length) { append(list, $('p.detail', undefined, 'Warnings, reminders and changes in activity will appear here.')); }
		for (const event of history.entries.slice(-50).reverse()) {
			append(list, $('.observation', undefined, $('time.detail', { title: new Date(event.at).toLocaleString() }, new Date(event.at).toLocaleTimeString()), $('strong', undefined, displayName(event.agent)), $('span', undefined, reasons[event.reason])));
		}
	};
	store.add(history.onDidChange(update));
	update();
}
