// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { constants, promises } from 'fs';
import { Event } from '../../../base/common/event.js';
import { parse } from '../../../base/common/json.js';
import { toDisposable } from '../../../base/common/lifecycle.js';
import { basename, dirname, isAbsolute, join } from '../../../base/common/path.js';
import { extUri } from '../../../base/common/resources.js';
import { URI } from '../../../base/common/uri.js';
import type { IServerChannel } from '../../../base/parts/ipc/common/ipc.js';
import type { INativeHostService } from '../../native/common/native.js';
import { isSingleFolderWorkspaceIdentifier, isWorkspaceIdentifier } from '../../workspace/common/workspace.js';
import { isStoredWorkspaceFolder, toWorkspaceFolders } from '../../workspaces/common/workspaces.js';
import { isClientCommand, participant } from '../common/clientAccess.js';
import { validScopeRequest } from '../common/taskScope.js';
import { SESSION_ID } from '../common/elasticMessage.js';

const windowId = /^window:([1-9][0-9]*)$/;
const validSession = (s: unknown): s is string => typeof s === 'string' && SESSION_ID.test(s);
const agent = (s: unknown) => typeof s === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(s);
const model = (s: unknown) => typeof s === 'string' && /^[a-f0-9]{24}$/.test(s);

/** The renderer supplies arguments, never the list of allowed project roots. */
export async function windowFolders(native: INativeHostService, id: number, binding?: { root: string; session: string }): Promise<string[]> {
	const windows = await native.getWindows({ includeAuxiliaryWindows: false });
	const window = windows.find(w => w.id === id);
	if (!window) { throw new Error('Unknown Sona window.'); }
	const workspace = window.workspace;
	const local = (uri: URI) => uri.scheme === 'file' && !uri.authority;
	if (isSingleFolderWorkspaceIdentifier(workspace) && local(workspace.uri)) { return [workspace.uri.fsPath]; }
	if (!isWorkspaceIdentifier(workspace) || !local(workspace.configPath)) { return []; }
	const path = workspace.configPath.fsPath;
	// Sona creates one workspace per continued session. Check the path
	// supplied by the main process before trusting any renderer-selected id.
	if (binding && dirname(dirname(path)) === join(dirname(binding.root), 'windows') && basename(dirname(path)) !== binding.session) {
		throw new Error('Session outside this window.');
	}
	const stat = await promises.stat(path);
	if (!stat.isFile() || stat.size > 4 * 1024 * 1024) { return []; }
	const folders = parse(await promises.readFile(path, 'utf8'))?.folders;
	if (!Array.isArray(folders)) { return []; }
	return toWorkspaceFolders(folders.filter(isStoredWorkspaceFolder), workspace.configPath, extUri)
		.filter(f => local(f.uri)).map(f => f.uri.fsPath);
}

/** Each window has one session subscription. Releasing both events releases the binding. */
export class ElasticMessageChannel implements IServerChannel {
	private readonly sessions = new Map<string, { session: string; count: number; ready: Promise<boolean> }>();
	private readonly rates = new Map<string, { since: number; count: number }>();

	private allow(ctx: string): boolean {
		const now = performance.now();
		const bucket = this.rates.get(ctx);
		if (bucket && now - bucket.since < 1000) { return ++bucket.count <= 100; }
		for (const [key, value] of this.rates) {
			if (now - value.since >= 1000) { this.rates.delete(key); }
		}
		if (this.rates.size >= 256) { return false; }
		this.rates.set(ctx, { since: now, count: 1 });
		return true;
	}

	// Read session metadata independently of the requesting renderer. A new
	// session may have no record yet, but cannot inherit an existing broker.
	private async matchesWindow(id: number, session: string): Promise<boolean> {
		const root = await this.home();
		const folders = await this.roots(id, { root, session });
		const dir = join(root, session);
		try {
			if (!(await promises.lstat(dir)).isDirectory()) { return false; }
			const file = await promises.open(join(dir, 'sona.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
			try {
				const stat = await file.stat();
				if (!stat.isFile() || stat.size > 16 * 1024 * 1024) { return false; }
				const record = JSON.parse(await file.readFile('utf8'));
				return Array.isArray(record.folders) && record.folders.length > 0 && record.folders.every((uri: unknown) =>
					typeof uri === 'string' && folders.some(folder => URI.file(folder).toString() === uri));
			} finally {
				await file.close();
			}
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { return false; }
			const files = await promises.readdir(dir).catch(e => (e as NodeJS.ErrnoException).code === 'ENOENT' ? [] as string[] : ['em.db']);
			return !files.includes('em.db') && !files.includes('broker.sock') && !files.includes('sona.json');
		}
	}
	constructor(private readonly service: IServerChannel, private readonly roots: (id: number, binding?: { root: string; session: string }) => Promise<string[]>, private readonly home: () => Promise<string>) { }

	listen<T>(ctx: string, event: string, session: unknown): Event<T> {
		if (typeof ctx !== 'string' || !windowId.test(ctx) || !validSession(session) ||
			!['onDynamicDidChangeState', 'onDynamicDidReceiveMessages'].includes(event)) { return Event.None; }
		return (listener, self, disposables) => {
			if (!this.allow(ctx)) { return Event.None(listener); }
			const binding = this.sessions.get(ctx) ?? {
				session, count: 0, ready: this.matchesWindow(Number(ctx.slice(7)), session).catch(() => false)
			};
			if (binding.count >= 2 || binding.session !== session || [...this.sessions].some(([owner, b]) => owner !== ctx && b.session === session)) {
				return Event.None(listener);
			}
			let subscription: { dispose(): void } | undefined;
			let active = true;
			binding.ready.then(ok => {
				if (ok && active && this.sessions.get(ctx) === binding) {
					subscription = this.service.listen<T>(ctx, event, session)(listener, self);
				}
			});
			this.sessions.set(ctx, binding);
			binding.count++;
			const result = toDisposable(() => {
				active = false;
				subscription?.dispose();
				if (--binding.count === 0) { this.sessions.delete(ctx); }
			});
			if (Array.isArray(disposables)) { disposables.push(result); } else { disposables?.add(result); }
			return result;
		};
	}

	async call<T>(ctx: string, command: string, args: unknown = []): Promise<T> {
		const match = typeof ctx === 'string' && windowId.exec(ctx);
		if (!match || !Array.isArray(args)) { throw new Error('Expected a window request.'); }
		if (!this.allow(ctx)) { throw new Error('Too many requests from this window.'); }
		const binding = this.sessions.get(ctx);
		if (binding && command !== 'getHome' && command !== 'getOpen' && !(await binding.ready)) {
			throw new Error('Session outside this window.');
		}
		const [a, b, c, d] = args;
		const owns = (s: unknown) => validSession(s) && binding?.session === s && this.sessions.get(ctx) === binding;
		const folder = async () => typeof a === 'string' && isAbsolute(a) && !a.includes('\0') && (await this.roots(Number(match[1]))).includes(a);
		let allowed = false;
		switch (command) {
			case 'getOpen': case 'getHome': case 'getInferenceCatalog': allowed = args.length === 0; break;
			case 'stopLeftover': allowed = args.length === 3 && owns(a) && Number.isSafeInteger(b) && b > 1 && typeof c === 'string' && /^[a-f0-9-]{36}$/.test(c); break;
			case 'getCommands': {
				if (args.length !== 1 || !owns(a)) { break; }
				const roots = await this.roots(Number(match[1]));
				if (owns(a)) { return this.service.call<T>(ctx, command, [a, roots]); }
				break;
			}
			case 'clientAccess': {
				if (args.length !== 4 || !owns(a) || typeof b !== 'string' || !isAbsolute(b) || b.includes('\0') ||
					!participant(c) || !isClientCommand(d)) { break; }
				// Never trust a canonical project, executable, window ID or validity flag from the caller.
				const current = async (directory: string) => {
					const root = await this.home();
					return owns(a) && (await this.roots(Number(match[1]), { root, session: a })).includes(directory) && owns(a);
				};
				if (!(await current(b))) { break; }
				return this.service.call<T>(ctx, command, [a, b, c, d, current]);
			}
			case 'canRegisterReach':
			case 'getState': allowed = args.length === 1 && owns(a); break;
			case 'prepareTelemetry': allowed = args.length === 4 && owns(a) && agent(b) && Number.isInteger(d) && d >= 10 && d <= 500 && ['claude', 'codex', 'model', 'server'].includes(c); break;
			case 'getTelemetry': allowed = args.length === 2 && owns(a) && Number.isInteger(b) && b >= 10 && b <= 500; break;
			case 'stopTelemetry': allowed = owns(a) && (args.length === 1 || (args.length === 2 && typeof b === 'string' && /^[a-f0-9]{24}$/.test(b))); break;
			case 'prepareComposer': allowed = args.length === 2 && owns(a) && agent(b); break;
			case 'sendDraft':
				allowed = args.length === 4 && owns(a) && agent(b) && Number.isSafeInteger(c) && c > 1 &&
					!!d && agent(d.to) && d.to !== b && ['ask', 'tell', 'task'].includes(d.kind) &&
					typeof d.text === 'string' && d.text.trim().length > 0 && d.text.length <= 4000;
				break;
			case 'getMessages': allowed = args.length <= 2 && owns(a) && (b === undefined || Number.isSafeInteger(b) && b > 0); break;
			case 'inspectWorktree': allowed = (args.length === 3 || (args.length === 4 && typeof d === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(d))) && agent(c) && owns(b) && await folder() && owns(b); break;
			case 'checkTeam':
				allowed = args.length === 3 && owns(b) && Array.isArray(c) && c.length > 0 && c.length <= 16 &&
					c.every(m => m && agent(m.name) && typeof m.isolated === 'boolean' && typeof m.prepared === 'boolean' &&
						(['model', 'server'].includes(m.host) ? !m.isolated && model(m.inference) :
							['claude', 'codex', 'agy', 'pi'].includes(m.host) && m.inference === undefined)) &&
					new Set(c.map(m => m.name)).size === c.length && await folder() && owns(b);
				break;
			case 'agentWorktree': allowed = (args.length === 4 || args.length === 5 && typeof args[4] === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(args[4])) && typeof d === 'boolean' && typeof c === 'string' && owns(b) && await folder() && owns(b); break;
			case 'getTaskCheckout': allowed = args.length === 4 && owns(b) && agent(c) && validScopeRequest(d) && await folder() && owns(b); break;
			case 'getCandidateDiff': allowed = args.length === 4 && typeof b === 'string' && typeof c === 'string' && typeof d === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(d) && await folder(); break;
			case 'getCandidateDesign': allowed = args.length === 2 && typeof b === 'string' && await folder(); break;
			case 'getMergeBuild': allowed = args.length === 3 && typeof b === 'string' && typeof c === 'string' && await folder(); break;
			case 'reviewProject': allowed = (args.length === 4 || args.length === 5 && args[4] === 'plan') && owns(a) && model(b) && typeof c === 'boolean' && typeof d === 'string' && d.length > 0 && d.length <= 20000; break;
			case 'launchInference': case 'setInferenceLoaded': allowed = args.length === 2 && model(a) && typeof b === 'boolean'; break;
			case 'saveInferenceSettings': allowed = args.length === 1 && !!a && typeof a === 'object' && !Array.isArray(a); break;
		}
		if (!allowed) { throw new Error('Invalid request or session outside this window.'); }
		return this.service.call<T>(ctx, command, args);
	}
}
