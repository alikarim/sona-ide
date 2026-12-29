// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { promises } from 'fs';
import { Event } from '../../../base/common/event.js';
import { parse } from '../../../base/common/json.js';
import { toDisposable } from '../../../base/common/lifecycle.js';
import { isAbsolute } from '../../../base/common/path.js';
import { extUri } from '../../../base/common/resources.js';
import { URI } from '../../../base/common/uri.js';
import type { IServerChannel } from '../../../base/parts/ipc/common/ipc.js';
import type { INativeHostService } from '../../native/common/native.js';
import { isSingleFolderWorkspaceIdentifier, isWorkspaceIdentifier } from '../../workspace/common/workspace.js';
import { isStoredWorkspaceFolder, toWorkspaceFolders } from '../../workspaces/common/workspaces.js';
import { SESSION_ID } from '../common/elasticMessage.js';

const windowId = /^window:([1-9][0-9]*)$/;
const validSession = (s: unknown): s is string => typeof s === 'string' && SESSION_ID.test(s);
const agent = (s: unknown) => typeof s === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(s);
const model = (s: unknown) => typeof s === 'string' && /^[a-f0-9]{24}$/.test(s);

/** The renderer supplies arguments, never the list of allowed project roots. */
export async function windowFolders(native: INativeHostService, id: number): Promise<string[]> {
	const windows = await native.getWindows({ includeAuxiliaryWindows: false });
	const workspace = windows.find(w => w.id === id)?.workspace;
	const local = (uri: URI) => uri.scheme === 'file' && !uri.authority;
	if (isSingleFolderWorkspaceIdentifier(workspace) && local(workspace.uri)) { return [workspace.uri.fsPath]; }
	if (!isWorkspaceIdentifier(workspace) || !local(workspace.configPath)) { return []; }
	const path = workspace.configPath.fsPath;
	const stat = await promises.stat(path);
	if (!stat.isFile() || stat.size > 4 * 1024 * 1024) { return []; }
	const folders = parse(await promises.readFile(path, 'utf8'))?.folders;
	if (!Array.isArray(folders)) { return []; }
	return toWorkspaceFolders(folders.filter(isStoredWorkspaceFolder), workspace.configPath, extUri)
		.filter(f => local(f.uri)).map(f => f.uri.fsPath);
}

/** Each window has one session subscription. Releasing both events releases the binding. */
export class ElasticMessageChannel implements IServerChannel {
	private readonly sessions = new Map<string, { session: string; count: number }>();
	constructor(private readonly service: IServerChannel, private readonly roots: (id: number) => Promise<string[]>) { }

	listen<T>(ctx: string, event: string, session: unknown): Event<T> {
		if (typeof ctx !== 'string' || !windowId.test(ctx) || !validSession(session) ||
			!['onDynamicDidChangeState', 'onDynamicDidReceiveMessages'].includes(event)) { return Event.None; }
		return (listener, self, disposables) => {
			const binding = this.sessions.get(ctx) ?? { session, count: 0 };
			if (binding.session !== session || [...this.sessions].some(([owner, b]) => owner !== ctx && b.session === session)) {
				return Event.None(listener);
			}
			const subscription = this.service.listen<T>(ctx, event, session)(listener, self);
			this.sessions.set(ctx, binding);
			binding.count++;
			const result = toDisposable(() => {
				subscription.dispose();
				if (--binding.count === 0) { this.sessions.delete(ctx); }
			});
			if (Array.isArray(disposables)) { disposables.push(result); } else { disposables?.add(result); }
			return result;
		};
	}

	async call<T>(ctx: string, command: string, args: unknown = []): Promise<T> {
		const match = typeof ctx === 'string' && windowId.exec(ctx);
		if (!match || !Array.isArray(args)) { throw new Error('Expected a window request.'); }
		const [a, b, c, d] = args;
		const owns = (s: unknown) => validSession(s) && this.sessions.get(ctx)?.session === s;
		const folder = async () => typeof a === 'string' && isAbsolute(a) && !a.includes('\0') && (await this.roots(Number(match[1]))).includes(a);
		let allowed = false;
		switch (command) {
			case 'getOpen': case 'getHome': case 'getInferenceCatalog': allowed = args.length === 0; break;
			case 'getState': case 'getCommands': allowed = args.length === 1 && owns(a); break;
			case 'prepareComposer': allowed = args.length === 2 && owns(a) && agent(b); break;
			case 'sendDraft':
				allowed = args.length === 4 && owns(a) && agent(b) && Number.isSafeInteger(c) && c > 1 &&
					!!d && agent(d.to) && d.to !== b && ['ask', 'tell', 'task'].includes(d.kind) &&
					typeof d.text === 'string' && d.text.trim().length > 0 && d.text.length <= 4000;
				break;
			case 'getMessages': allowed = args.length <= 2 && owns(a) && (b === undefined || Number.isSafeInteger(b) && b > 0); break;
			case 'agentWorktree': allowed = args.length === 4 && typeof d === 'boolean' && typeof c === 'string' && owns(b) && await folder() && owns(b); break;
			case 'getCandidateDesign': allowed = args.length === 2 && typeof b === 'string' && await folder(); break;
			case 'getMergeBuild': allowed = args.length === 3 && typeof b === 'string' && typeof c === 'string' && await folder(); break;
			case 'launchInference': case 'setInferenceLoaded': allowed = args.length === 2 && model(a) && typeof b === 'boolean'; break;
			case 'saveInferenceSettings': allowed = args.length === 1 && !!a && typeof a === 'object' && !Array.isArray(a); break;
		}
		if (!allowed) { throw new Error('Invalid request or session outside this window.'); }
		return this.service.call<T>(ctx, command, args);
	}
}
