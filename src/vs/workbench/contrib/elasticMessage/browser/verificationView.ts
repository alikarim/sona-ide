// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { dirname, join } from '../../../../base/common/path.js';
import { URI } from '../../../../base/common/uri.js';
import { ITaskCheckout, IScopeAudit } from '../../../../platform/elasticMessage/common/taskScope.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { ITerminalService } from '../../terminal/browser/terminal.js';
import { engineProgram } from './agentNames.js';
import type { IAgentWork } from './agentSessions.js';
import type { IPlan, IPlanTask } from './plan.js';
import { linked, taskChecks } from './specs.js';
import { FailureStage, ICheckResult, resultKeys, singleLine } from './taskEvidence.js';
import type { Proposal } from './verifierRequest.js';
import { contractLines } from './verification.js';

type Run = Required<Pick<ICheckResult, 'command' | 'output' | 'exitCode'>>;
export interface VerificationEdit {
	readonly proposal?: Proposal;
	readonly work: IAgentWork;
	checkout: ITaskCheckout;
	readonly runs: Map<string, Run>;
}

export type Button = (parent: HTMLElement, label: string, click: () => void | Promise<void>, primary?: boolean) => HTMLButtonElement;

export function scopeSummary(a: IScopeAudit): string {
	const source = a.source === 'candidate' ? 'Candidate compared with its first parent' : a.source === 'worktree' ?
		'Isolated worktree · changes in the assigned checkout' : 'Shared checkout · observed changes, authorship unknown';
	return source + ' · ' + (a.status === 'unavailable' ? 'Audit unavailable' :
		a.total + (a.total === 1 ? ' path · ' : ' paths · ') + (a.status === 'undeclared' ? 'No declared scope' : a.status === 'outside' ?
			'Outside write scope · ' + a.outside.slice(0, 5).join(', ').slice(0, 400) + (a.outside.length > 5 || a.outside.join(', ').length > 400 ? '…' : '') : 'Within declared scope') + (a.truncated ? ' · showing up to 200 paths' : ''));
}

export function history(card: HTMLElement, task: IPlanTask) {
	if (task.legacyCompletion) {
		append(card, $('p.detail', undefined, 'Previous completion · ' + task.legacyCompletion.refs.join(', ') + ' · ' + (task.legacyCompletion.evidence || 'No note')));
	}
	for (const d of task.prerequisiteDecisions ?? []) {
		append(card, $('p.detail', undefined, 'Accepted T' + d.prerequisite + ' · ' + d.previousRefs.join(', ') + ' → ' + d.currentRefs.join(', ') + ' · ' + d.reason));
	}
	for (const [i, a] of (task.verification ?? []).entries()) {
		const row = append(card, $('details.verification-history'));
		append(row, $('summary', undefined, 'Attempt ' + (i + 1) + ' · ' + (a.failureStage ? 'Failed · ' + a.failureStage :
			a.checks.every(c => c.status === 'pass') ? 'Passed' : 'Inconclusive') + ' · ' + a.verifier + ' · ' + new Date(a.at).toLocaleString()));
		if (a.proposal) {
			append(row, $('p.detail', undefined, 'Proposed by @' + a.proposal.agent + ' · confirmed by ' + a.confirmedBy + (a.verifier === 'You' ? ' with edits' : '')));
			for (const m of a.proposal.messages) { append(row, $('div.detail', undefined, m.request + ' → ' + m.reply)); }
		}
		if (a.commit) { append(row, $('p.detail', undefined, (a.baseline ? a.baseline + ' → ' : '') + a.commit)); }
		if (a.scope) {
			append(row, $('p.detail', undefined, scopeSummary(a.scope)));
			if (a.scope.outside.length) { append(row, $('pre', undefined, a.scope.outside.join('\n'))); }
		}
		for (const c of a.checks) {
			append(row, $('p', undefined, c.check + ' · ' + c.status + ' · ' + c.summary));
			if (c.exitCode !== undefined) { append(row, $('pre', undefined, c.command + ' · Exit ' + c.exitCode + '\n' + c.output)); }
		}
	}
}

export function validCommand(value: string): boolean {
	return singleLine(value, 1000) && !value.includes('$' + '{');
}

/** The helper prints a completion marker only after a confirmed child has actually exited. */
export async function runVisibleCheck(terminals: ITerminalService, trust: IWorkspaceTrustManagementService, cwd: string, command: string, current: () => boolean): Promise<Run | undefined> {
	if (!validCommand(command) || !linePath(cwd)) { throw new Error('Use one command line without control characters or terminal substitutions.'); }
	if (!trust.isWorkspaceTrusted() || !current()) { throw new Error('Reopen verification in the trusted project.'); }
	const terminal = await terminals.createTerminal({ config: {
		name: 'Task check', executable: join(dirname(engineProgram()), 'task-check'), args: [cwd, command],
		cwd: URI.file(cwd), isTransient: true, waitOnExit: true
	} });
	const store = new DisposableStore();
	try {
		store.add(trust.onDidChangeTrust(trusted => { if (!trusted) { terminal.dispose(); } }));
		if (!trust.isWorkspaceTrusted() || !current()) { terminal.dispose(); return; }
		let buffer = '';
		const exit = new Promise<unknown>(resolve => {
			store.add(terminal.onData(text => { buffer = (buffer + text).slice(-12000); }));
			store.add(terminal.onExit(resolve));
			store.add(terminal.onDisposed(() => resolve(undefined)));
			if (terminal.exitCode !== undefined) { resolve(terminal.exitCode); }
		});
		await terminals.focusInstance(terminal);
		const code = await exit;
		if (typeof code !== 'number' || !current() || !trust.isWorkspaceTrusted()) { return; }
		const text = buffer.replace(/\r/g, '');
		const marker = '\nCheck exit ' + code + '\n';
		const start = text.indexOf(marker);
		if (start < 0) { return; }
		const output = text.slice(start + marker.length).replace(/\n$/, '').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '').slice(0, 4000);
		return { command, output, exitCode: code };
	} finally { store.dispose(); }
}

const linePath = (s: string) => singleLine(s, 4096) && !s.includes('$' + '{');

export function verificationView(parent: HTMLElement, plan: IPlan, task: IPlanTask, edit: VerificationEdit, button: Button,
	run: (command: string) => Promise<Run | undefined>) {
	append(parent, $('h2', undefined, 'Verify T' + task.id + ' · ' + task.title));
	if (edit.proposal) {
		append(parent, $('p.scope-warning', undefined, 'Proposal from @' + edit.proposal.source.agent + ' · Review each finding and the failure stage. You decide whether to record or route this work.'));
	}
	append(parent, $('p', undefined, task.doneWhen));
	for (const r of linked(plan, task)) {
		append(parent, $('p.detail', undefined, r.key + ' · ' + r.item.rule + ' · Given ' + r.item.given + ' · When ' + r.item.when + ' · Then ' + r.item.then));
	}
	for (const text of contractLines(task)) { append(parent, $('div.detail', undefined, text)); }
	const audit = append(parent, $('article'));
	const renderAudit = () => {
		clearNode(audit);
		const { audit: result, head, baseline } = edit.checkout;
		append(audit, $('strong', undefined, 'Scope audit'));
		append(audit, $(result.status === 'clean' ? 'p' : 'p.scope-warning', undefined, scopeSummary(result)));
		if (head) { append(audit, $('p.detail', undefined, (baseline ? baseline.slice(0, 12) + ' → ' : '') + head.slice(0, 12))); }
		if (result.changed.length) {
			const paths = append(audit, $('details'));
			append(paths, $('summary', undefined, 'Changed paths'));
			const outside = new Set(result.outside);
			append(paths, $('pre', undefined, result.changed.map(path => (outside.has(path) ? 'Outside · ' : '') + path).join('\n')));
		}
	};
	renderAudit();
	append(parent, $('p.detail', undefined, 'Record one result per check. Only a confirmed pass for all checks releases dependents. Omit secrets.'));
	const definitions = taskChecks(plan, task);
	const rows = resultKeys(task).map(key => {
		const c = definitions.find(d => d.key === key)?.check;
		const card = append(parent, $('article'));
		append(card, $('strong', undefined, key + (c ? ' · ' + c.title : ' · Completion criteria')));
		if (c) {
			append(card, $('p', undefined, 'Method · ' + c.method));
			append(card, $('p', undefined, 'Expected evidence · ' + c.expectedEvidence));
			if (c.invariants.length) { append(card, $('p.detail', undefined, 'Invariants · ' + c.invariants.join(' / '))); }
		}
		if (c?.kind === 'command' && edit.checkout.audit.source !== 'candidate') {
			const details = append(card, $('details'));
			append(details, $('summary', undefined, 'Optional operator check'));
			append(details, $('p.detail', undefined, 'Runs in ' + edit.checkout.cwd + ' with your permissions. Enter a program and literal arguments. Quotes group spaces. Output and command are saved with your result.'));
			const command = append(append(details, $('label.field', undefined, 'Command')), $<HTMLTextAreaElement>('textarea', { rows: 1, 'aria-label': 'Check command' }));
			const result = append(details, $('pre'));
			const show = () => {
				const saved = edit.runs.get(key);
				result.textContent = saved ? saved.command + ' · Exit ' + saved.exitCode + '\n' + saved.output : '';
			};
			show();
			const row = append(details, $('.line'));
			button(row, 'Run check in terminal…', async () => {
				edit.runs.delete(key);
				result.textContent = 'Waiting for Enter in the terminal…';
				let value: Run | undefined;
				try { value = await run(command.value); }
				catch (error) { result.textContent = 'No result recorded.'; throw error; }
				if (value) { edit.runs.set(key, value); show(); }
				else { result.textContent = 'Cancelled or interrupted · no result recorded.'; }
				command.dispatchEvent(new Event('input', { bubbles: true }));
			});
			button(row, 'Discard output', () => { edit.runs.delete(key); show(); });
		}
		const status = append(append(card, $('label.field', undefined, 'Result')), $<HTMLSelectElement>('select', { 'aria-label': 'Result for ' + key }));
		for (const value of ['inconclusive', 'pass', 'fail']) { append(status, $('option', { value }, value)); }
		const summary = append(append(card, $('label.field', undefined, 'Evidence summary')), $<HTMLTextAreaElement>('textarea', { rows: 2, 'aria-label': 'Evidence for ' + key }));
		const proposed = edit.proposal?.checks.find(p => p.check === key);
		if (proposed) {
			status.value = proposed.status;
			summary.value = proposed.summary;
		}
		return (): ICheckResult => {
			if (!singleLine(summary.value, 1000)) { throw new Error('Enter one line of evidence for ' + key + ' up to 1,000 characters without control characters.'); }
			return { check: key, status: status.value as ICheckResult['status'], summary: summary.value.trim(), ...edit.runs.get(key) };
		};
	});
	const stage = append(append(parent, $('label.field', undefined, 'If a check failed, return the work to')), $<HTMLSelectElement>('select', { 'aria-label': 'Failure stage' }));
	for (const [value, label] of [['', 'Choose for failures…'], ['implementation', 'Implementation · reopen for the owner'], ['specification', 'Specification · revise affected requirements'], ['planning', 'Planning · review dependencies and scope']]) {
		append(stage, $('option', { value }, label));
	}
	if (edit.proposal?.failureStage) { stage.value = edit.proposal.failureStage; }
	return { renderAudit, read: () => {
		const checks = rows.map(read => read());
		if (checks.some(c => c.status === 'fail') !== !!stage.value) { throw new Error('Choose a failure stage only when a check fails.'); }
		return { checks, ...stage.value ? { failureStage: stage.value as FailureStage } : {} };
	} };
}
