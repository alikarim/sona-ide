// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { execFile } from 'child_process';
import { isAbsolute, relative, sep } from 'path';
import { IProcessReport, IProcessRow, IProcessSample } from '../common/elasticMessage.js';
import { IProcess, listProcesses, parse, processTree } from './agentCommands.js';

interface Scan {
	all: Map<number, IProcess>;
	at: number;
	ports?: Map<number, number[]>;
	dirs?: Map<number, string>;
	limited?: boolean;
}

function lsof(args: string[]): Promise<string | undefined> {
	return new Promise(resolve => execFile(process.platform === 'darwin' ? '/usr/sbin/lsof' : '/usr/bin/lsof', ['-nP', '-a', ...args],
		{ env: { LC_ALL: 'C' }, timeout: 1800, maxBuffer: 1024 * 1024 },
		(error, out, err) => resolve(!error || (error.code === 1 && !err) ? out : undefined)));
}

// Keep addresses and working directories inside this scan. Only port numbers leave the shared process.
export async function scanProcesses(): Promise<Scan> {
	const at = Date.now();
	const all = parse(await listProcesses());
	if (!all.size) { throw new Error('No process data'); }
	const sockets = await lsof(['-u', String(process.getuid!()), '-iTCP', '-sTCP:LISTEN', '-Fpn0']);
	if (sockets === undefined) { return { all, at, limited: true }; }
	const ports = new Map<number, number[]>();
	let pid = 0;
	for (const field of sockets.split('\0')) {
		const key = field.trimStart();
		if (key.startsWith('p')) { pid = Number(key.slice(1)); }
		const port = key.startsWith('n') && /:(\d+)$/.exec(key);
		if (port && all.has(pid)) {
			const list = ports.get(pid) ?? [];
			if (!list.includes(+port[1])) { list.push(+port[1]); }
			ports.set(pid, list);
		}
	}
	const dirs = new Map<number, string>();
	const ids = [...ports.keys()].slice(0, 256);
	const paths = ids.length ? await lsof(['-p', ids.join(','), '-d', 'cwd', '-Fpn0']) : '';
	pid = 0;
	for (const field of paths?.split('\0') ?? []) {
		const key = field.trimStart();
		if (key.startsWith('p')) { pid = Number(key.slice(1)); }
		if (key.startsWith('n/')) { dirs.set(pid, key.slice(1)); }
	}
	return { all, at, ports, dirs, limited: paths === undefined || ports.size > ids.length };
}

interface Owner { name: string; pid: number }
interface Tracked { owner: Owner; started: string; program: string; quietSince?: number }

/** Only previously seen descendants can survive the loss of a launcher. Inferences never seed ownership. */
export class ProcessInventory {
	private tracked = new Map<number, Tracked>();

	update(scan: Scan, roots: Owner[], folders: string[]): IProcessReport {
		const { all, at, ports, dirs } = scan;
		const samples: Record<string, IProcessSample> = Object.create(null);
		const lookup = processTree(all);
		const live = new Map<number, Owner>();
		const groups = new Map<number, Owner | undefined>();
		const children = new Map<number, IProcess[]>();
		const rows: IProcessRow[] = [];
		let limited = !!scan.limited;
		for (const root of roots) {
			const commands = lookup(root.pid);
			if (!commands) { continue; }
			live.set(root.pid, root);
			samples[root.name] = { pid: root.pid, commands };
		}
		for (const p of all.values()) {
			if (p.ended || live.has(p.pid)) { continue; }
			const list = children.get(p.parent) ?? [];
			list.push(p);
			children.set(p.parent, list);
		}
		const next = new Map<number, Tracked>();
		const add = (p: IProcess, source: IProcessRow['source'], owner?: Owner) => {
			if (rows.length >= 1024) { limited = true; return; }
			const previous = this.tracked.get(p.pid);
			const same = previous && previous.started === p.started && previous.program === p.program && at >= (previous.quietSince ?? 0);
			const quietSince = p.cpu < 1 ? (same && previous.quietSince !== undefined ? previous.quietSince : at) : undefined;
			const direct = source === 'tree';
			const history = source === 'history';
			if (owner && p.started && (direct || history)) {
				next.set(p.pid, { owner, started: p.started, program: p.program, quietSince });
			}
			rows.push({ pid: p.pid, parent: p.parent, program: p.program, agent: owner?.name, source,
				confidence: direct ? 'confirmed' : history ? 'previously observed' : 'inferred',
				observedAt: at, seconds: p.seconds, cpu: p.cpu, memory: p.memory, ports: ports && (ports.get(p.pid) ?? []),
				quietSince, leftover: history && !!owner && live.get(owner.pid)?.name !== owner.name });
		};
		const queue = new Map(live);
		for (const [pid, owner] of queue) {
			const group = all.get(pid)?.group;
			if (group && group > 1) { groups.set(group, groups.has(group) && groups.get(group) !== owner ? undefined : owner); }
			for (const child of children.get(pid) ?? []) {
				if (queue.has(child.pid)) { continue; }
				queue.set(child.pid, owner);
				add(child, 'tree', owner);
			}
		}
		for (const [pid, old] of this.tracked) {
			const p = all.get(pid);
			if (p && !p.ended && !queue.has(pid) && p.started === old.started && p.program === old.program) {
				add(p, 'history', old.owner);
			}
		}
		// A detached server may start new workers after its original launcher has gone.
		for (const [pid, old] of next) {
			if (queue.has(pid)) { continue; }
			for (const child of children.get(pid) ?? []) {
				if (!next.has(child.pid) && !queue.has(child.pid)) { add(child, 'history', old.owner); }
			}
		}
		this.tracked = next;
		for (const p of all.values()) {
			if (p.ended || queue.has(p.pid) || next.has(p.pid)) { continue; }
			const group = p.group && groups.get(p.group);
			const dir = dirs?.get(p.pid);
			if (group && p.parent === 1) { add(p, 'group', group); }
			else if (dir && folders.some(folder => {
				const path = relative(folder, dir);
				return folder !== sep && path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path);
			})) { add(p, 'folder'); }
		}
		return { samples, rows, limited };
	}
}
