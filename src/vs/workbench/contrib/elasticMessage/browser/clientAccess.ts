// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { Event, Emitter } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { join } from '../../../../base/common/path.js';
import { localize2 } from '../../../../nls.js';
import { Action2 } from '../../../../platform/actions/common/actions.js';
import { ClientCommand, ClientResult, participant } from '../../../../platform/elasticMessage/common/clientAccess.js';
import { IElasticMessageService } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import { createDecorator, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../platform/quickinput/common/quickInput.js';
import { TerminalExitReason } from '../../../../platform/terminal/common/terminal.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../platform/workspace/common/workspaceTrust.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { ITerminalInstance, ITerminalService } from '../../terminal/browser/terminal.js';
import { engineProgram } from './agentNames.js';
import { IAgentSessions, isPlainFolder } from './agentSessions.js';

type Pending = Extract<ClientResult, { state: 'pending' }>;

/** Pairing always runs the bundled program directly. Revoke needs its own confirmation because the CLI revokes immediately. */
export function operatorCommand(home: string, value: ClientResult, approve: boolean) {
	const program = engineProgram();
	if ([program, home, value.project].some(path => path.includes('$' + '{') || /[\x00-\x1f\x7f]/.test(path))) {
		throw new Error('Use a plain local path for the operator terminal.');
	}
	if (approve) {
		if (value.state !== 'pending' || !/^pair_[A-Z0-9]{10,26}$/.test(value.request)) { throw new Error('No current pairing.'); }
		return { executable: program, args: ['--home', home, 'client', 'allow', value.request] };
	}
	return {
		executable: '/bin/sh',
		args: ['-c', 'printf "Remove messaging access and the offline route for %s in %s?\\nSession home: %s\\nType revoke to continue: " "$1" "$2" "$3"; IFS= read -r answer && [ "$answer" = revoke ] || exit 1; shift 3; exec "$@"',
			'operator', value.name, value.project, home, program, '--home', home, 'client', 'revoke', '--exact', value.name, value.project]
	};
}

export const IOperatorWindows = createDecorator<IOperatorWindows>('sonaOperatorWindows');
export interface IOperatorWindows {
	readonly _serviceBrand: undefined;
	readonly onDidSwitch: Event<void>;
}

export interface AccessScope {
	readonly session: string;
	readonly folder: string;
	readonly name: string;
	readonly project: string;
}

const accessChanged = new Emitter<void>();
export const onDidManageAccess = accessChanged.event;

export class ClientAccessAction extends Action2 {
	constructor() {
		super({ id: 'elasticMessage.clientAccess', title: localize2('clientAccess', "Direct Messaging Access..."), category: localize2('agents', "Agents"), f1: true });
	}

	run(accessor: ServicesAccessor): Promise<void> { return manageAccess(accessor); }
}

/** Only a local UI gesture supplies an existing scope. Command arguments are ignored. */
export async function manageAccess(accessor: ServicesAccessor, scope?: AccessScope, connect = false): Promise<void> {
	try {
		await operate(accessor, scope, connect);
	} finally {
		accessChanged.fire();
	}
}

async function operate(accessor: ServicesAccessor, scope: AccessScope | undefined, connect: boolean): Promise<void> {
	const sessions = accessor.get(IAgentSessions);
	const service = accessor.get(IElasticMessageService);
	const quick = accessor.get(IQuickInputService);
	const notify = accessor.get(INotificationService);
	const terminals = accessor.get(ITerminalService);
	const trust = accessor.get(IWorkspaceTrustManagementService);
	const workspace = accessor.get(IWorkspaceContextService);
	const host = accessor.get(IHostService);
	const windows = accessor.get(IOperatorWindows);
	await sessions.ready;
	const session = sessions.id;
	const home = sessions.home.fsPath;
	if (!trust.isWorkspaceTrusted() || !session || home !== join(await service.getHome(), session)) {
		throw new Error('Use a trusted project and a Sona-managed session. For an external home, approve requests in your own operator terminal.');
	}
	const folders = workspace.getWorkspace().folders.filter(f => isPlainFolder(f.uri) && !f.uri.authority);
	if (!folders.length) { throw new Error('Open a local project to manage messaging access.'); }
	const selected = scope ? folders.find(f => f.uri.fsPath === scope.folder) : folders.length === 1 ? folders[0] : (await quick.pick(folders.map(f => ({ label: f.name, description: f.uri.fsPath, folder: f })), { placeHolder: 'Choose a project' }))?.folder;
	if (!selected) { return; }
	const folder = selected.uri.fsPath;
	const name = scope?.name ?? await quick.input({ value: 'sona', prompt: 'Messaging participant for this project', validateInput: async v => participant(v) ? undefined : 'Use a lowercase name starting with a letter, up to 32 letters, digits or hyphens. Choose a name other than user or broker.' });
	if (!name) { return; }
	const current = () => (!scope || session === scope.session) && sessions.id === session && sessions.home.fsPath === home && trust.isWorkspaceTrusted() &&
		workspace.getWorkspace().folders.some(f => f.uri.toString() === selected.uri.toString());
	const request = (cmd: ClientCommand) => {
		if (!current()) { throw new Error('The session or project changed.'); }
		return service.clientAccess(session, folder, name, cmd);
	};
	const state = await request({ kind: 'status' });
	if (!current()) { return; }
	if (scope && state.project !== scope.project) { throw new Error('Project changed. Select the project again.'); }
	if (state.state === 'unsupported') { notify.warn(state.reason); return; }
	const actions = state.state === 'open' || state.state === 'pending' ?
		[{ label: state.state === 'open' ? 'Disconnect' : 'Cancel pairing', detail: 'Drop sending access. Registered routes still receive notes.', id: 'disconnect' }] :
		[{ label: 'Connect as ' + name, detail: 'Approve questions, notices and cancellation of your own questions in a visible operator terminal.', id: 'connect' }];
	actions.push({ label: 'Revoke route...', detail: 'Remove sending access and stop new notes. Existing questions can still settle.', id: 'revoke' });
	if (connect && (state.state === 'pending' || state.state === 'open')) { return; }
	const action = connect ? { id: 'connect' } : await quick.pick(actions, { title: name + ' · ' + state.project, placeHolder: 'Session ' + session + ' · ' + (state.state === 'open' ? 'Connected' : state.state === 'pending' ? 'Awaiting approval' : 'Read-only') });
	if (!action || !current()) { return; }
	if (action.id === 'disconnect' && (state.state === 'open' || state.state === 'pending')) {
		const result = await request({ kind: 'disconnect', ticket: state.ticket });
		if (current() && result.state === 'readonly') { notify.info(result.reason); }
		return;
	}
	const approve = action.id === 'connect';
	const value = await request({ kind: approve ? 'connect' : 'status' });
	let pending: Pending | undefined = approve && value.state === 'pending' ? value : undefined;
	const cancel = async () => {
		const ticket = pending?.ticket;
		pending = undefined;
		if (ticket) { await service.clientAccess(session, folder, name, { kind: 'disconnect', ticket }).catch(() => undefined); }
	};
	if (!current() || state.project !== value.project || !host.hasFocus) { await cancel(); return; }
	if (approve && !pending) {
		if (value.state === 'open') { notify.info('Connected as ' + name + ' in ' + value.project); }
		else if (value.state === 'readonly' || value.state === 'unsupported') { notify.warn(value.reason); }
		return;
	}
	const store = new DisposableStore();
	let terminal: ITerminalInstance | undefined;
	let stale = false;
	const abort = () => { stale = true; terminal?.dispose(); };
	try {
		store.add(sessions.onDidChange(abort));
		store.add(workspace.onDidChangeWorkspaceFolders(abort));
		store.add(trust.onDidChangeTrust(abort));
		store.add(windows.onDidSwitch(abort));
		if (pending) {
			const timer = setTimeout(abort, Math.max(0, pending.expires - Date.now()));
			store.add({ dispose: () => clearTimeout(timer) });
		}
		terminal = await terminals.createTerminal({ config: {
			...operatorCommand(home, value, approve), name: 'Operator · ' + (approve ? 'Approve ' : 'Revoke ') + name + ' · ' + session,
			initialText: pending ? 'Sona expects ' + pending.request + ' · PID ' + pending.pid + ' · ' + name + ' · session ' + session + '\r\nCompare these with the request below before approving.' : undefined,
			cwd: '/', ignoreConfigurationCwd: true, ignoreShellIntegration: true, strictEnv: true, isTransient: true
		} });
		if (stale || !current()) { terminal.dispose(); return; }
		const instance = terminal;
		const exit = new Promise<number | undefined>(resolve => {
			store.add(instance.onExit(code => {
				resolve(typeof code === 'number' ? code : undefined);
				// A declined prompt is an expected exit. Report it here rather than as a shell crash.
				if (typeof code === 'number') { instance.dispose(TerminalExitReason.Process); }
			}));
			store.add(instance.onDisposed(() => resolve(instance.exitCode)));
			if (instance.isDisposed || instance.exitCode !== undefined) { resolve(instance.exitCode); }
		});
		await terminals.focusInstance(instance);
		const code = await exit;
		if (stale || !current() || code !== 0) { notify.info('The operator did not confirm this request.'); return; }
		if (!pending) {
			await request({ kind: 'status' });
			notify.info('Revoked ' + name + ' for ' + value.project);
			return;
		}
		const result = await request({ kind: 'check', ticket: pending.ticket });
		if (!stale && current() && result.state === 'open' && result.ticket === pending.ticket && result.project === value.project) {
			pending = undefined;
			notify.info('Connected as ' + name + ' in ' + result.project);
		} else {
			notify.warn('Approval could not be verified. Check the session and connect again.');
		}
	} finally {
		store.dispose();
		terminal?.dispose();
		await cancel();
	}
}
