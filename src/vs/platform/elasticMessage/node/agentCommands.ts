/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'child_process';
import { IEmCommand } from '../common/elasticMessage.js';

/** Programs that only run another one. */
const WRAPPERS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish', 'env', 'nice', 'timeout', 'sandbox-exec']);

export interface IProcess {
	readonly group?: number;
	readonly started?: string;
	readonly pid: number;
	readonly parent: number;
	readonly tty: string;
	readonly ended: boolean;
	readonly cpu: number;
	readonly memory: number;
	readonly seconds: number;
	readonly program: string;
}

/** The arguments are not asked for: they may hold a password or a key. */
export function listProcesses(): Promise<string> {
	return new Promise((resolve, reject) => execFile(process.platform === 'linux' ? '/usr/bin/ps' : '/bin/ps', ['-axo', 'pid=,ppid=,pgid=,lstart=,tty=,stat=,%cpu=,rss=,etime=,comm='],
		{ env: { LC_ALL: 'C' }, timeout: 5000, maxBuffer: 8 * 1024 * 1024 }, (error, out) => error ? reject(error) : resolve(out)));
}

export function parse(table: string): Map<number, IProcess> {
	const all = new Map<number, IProcess>();
	for (const line of table.split('\n')) {
		const match = /^\s*(\d+)\s+(\d+)\s+(?:(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+\d+:\d+:\d+\s+\d{4})\s+)?(\S+)\s+(\S+)\s+([\d.]+)\s+(\d+)\s+(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)\s+(.+?)\s*$/.exec(line);
		if (match) {
			const [, pid, parent, group, started, tty, stat, cpu, memory, days, hours, minutes, seconds, path] = match;
			all.set(Number(pid), {
				started, group: Number(group) || undefined, pid: Number(pid), parent: Number(parent), tty, ended: stat.startsWith('Z'), cpu: Number(cpu), memory: Number(memory) * 1024,
				seconds: ((Number(days ?? 0) * 24 + Number(hours ?? 0)) * 60 + Number(minutes)) * 60 + Number(seconds),
				// A program can call itself what it likes, also something with arguments.
				program: path.split(' -')[0].split('/').pop()!.slice(0, 40),
			});
		}
	}
	return all;
}

export function processTree(table: string | Map<number, IProcess>) {
	const all = typeof table === 'string' ? parse(table) : table;
	const children = new Map<number, IProcess[]>();
	for (const process of all.values()) {
		if (!process.ended && process.pid !== process.parent) {
			const list = children.get(process.parent) ?? [];
			list.push(process);
			children.set(process.parent, list);
		}
	}
	return (pid: number): IEmCommand[] | undefined => {
		const root = all.get(pid);
		return root && !root.ended ? descendants(root, children) : undefined;
	};
}

export function commandsOf(table: string, agent: number): IEmCommand[] {
	return processTree(table)(agent) ?? [];
}

/**
 * The commands that run below an agent's process. Claude Code and Codex cut a command off from their terminal, and their
 * permanent helpers, such as MCP servers, keep it: that tells them apart. A command that has left its agent is not found.
 */
function descendants(root: IProcess, children: Map<number, IProcess[]>): IEmCommand[] {
	const seen = new Set<number>([root.pid]);
	const below = (from: IProcess): IProcess[] => {
		const found = [from];
		for (const process of found) {
			for (const child of children.get(process.pid) ?? []) {
				if (!seen.has(child.pid)) { seen.add(child.pid); found.push(child); }
			}
		}
		return found;
	};
	const commands: IEmCommand[] = [];
	const parents = [root];
	for (const parent of parents) {
		for (const process of children.get(parent.pid) ?? []) {
			if (seen.has(process.pid)) { continue; }
			seen.add(process.pid);
			if (process.tty === root.tty && !/^\?+$/.test(root.tty)) {
				parents.push(process);
				continue;
			}
			const tree = below(process);
			const program = (tree.find(({ program }) => !WRAPPERS.has(program.replace(/^-/, ''))) ?? process).program;
			if (program !== 'em') { // waits for messages
				const sum = (of: (process: IProcess) => number) => tree.reduce((sum, process) => sum + of(process), 0);
				commands.push({ pid: process.pid, program, seconds: process.seconds, cpu: sum(({ cpu }) => cpu), memory: sum(({ memory }) => memory) });
			}
		}
	}
	return commands.sort((a, b) => b.seconds - a.seconds || a.pid - b.pid);
}
