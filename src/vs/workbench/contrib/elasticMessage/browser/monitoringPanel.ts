// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { $, addDisposableListener, append, clearNode } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { displayName } from './elasticMessageModel.js';
import { IHealthHistory, reasons } from './healthHistory.js';
import { defaults, IMonitoringSettings, IProjectState, validSettings } from './projectState.js';

export function renderMonitoring(page: HTMLElement, store: DisposableStore, project: IProjectState, history: IHealthHistory): void {
	const body = append(page, $('.monitoring-settings'));
	const form = append(body, $('section'));
	append(form, $('h3', undefined, 'Monitoring intervals'));
	append(form, $('p.detail', undefined, 'These settings apply to this workspace. Monitoring runs while the window is open and uses no model calls.'));
	const fields = new Map<keyof IMonitoringSettings, HTMLInputElement>();
	const field = (key: keyof IMonitoringSettings, name: string, min: number, max: number, hint: string) => {
		const label = append(form, $('label.interval'));
		append(label, $('strong', undefined, name));
		const input = append(label, $<HTMLInputElement>('input', { type: 'number', min, max, step: 1, 'aria-label': name + ' in seconds' }));
		input.value = String(project.settings[key]);
		fields.set(key, input);
		append(label, $('span', undefined, 'sec'));
		append(label, $('span.detail', undefined, hint));
	};
	field('active', 'Active sampling', 3, 30, 'While Monitor is visible or an idle agent has an open objective.');
	field('background', 'Background sampling', 3, 120, 'For other live terminal agents. Must be at least the active interval.');
	field('idle', 'Idle warning', 30, 3600, 'Flag unexplained inactivity. Only objectives with reminders enabled can wake an agent.');
	field('long', 'Long command', 60, 86400, 'Ask for a progress check instead of assuming a long command has stalled.');
	const actions = append(form, $('.role-toolbar'));
	const save = store.add(new Button(actions, defaultButtonStyles));
	save.label = 'Save Monitoring';
	const reset = store.add(new Button(actions, { ...defaultButtonStyles, secondary: true }));
	reset.label = 'Restore Defaults';
	const notice = append(form, $('p.detail', { role: 'status' }));
	const validate = () => {
		const seconds = (key: keyof IMonitoringSettings) => fields.get(key)!.valueAsNumber;
		const value = { active: seconds('active'), background: seconds('background'), idle: seconds('idle'), long: seconds('long') };
		const invalid = [...fields.values()].find(input => !input.value || !input.validity.valid);
		save.enabled = validSettings(value);
		notice.textContent = invalid ? 'Enter a whole number from ' + invalid.min + ' to ' + invalid.max + ' for ' + invalid.getAttribute('aria-label') + '.' : !save.enabled ? 'Background sampling must be at least the active interval.' : '';
		return value;
	};
	for (const input of fields.values()) { store.add(addDisposableListener(input, 'input', validate)); }
	store.add(reset.onDidClick(() => {
		for (const [key, input] of fields) { input.value = String(defaults[key]); }
		validate();
		notice.textContent = 'Save to apply the default intervals.';
	}));
	store.add(save.onDidClick(() => {
		const value = validate();
		if (save.enabled) {
			project.configure(value);
			notice.textContent = 'Monitoring settings saved.';
		}
	}));

	const panel = append(body, $('section'));
	append(panel, $('h3', undefined, 'Current session'));
	const summary = append(panel, $('p.detail'));
	const agents = append(panel, $('.observations'));
	const refresh = () => {
		const { state, observations, sampledAt } = project.snapshot;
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
