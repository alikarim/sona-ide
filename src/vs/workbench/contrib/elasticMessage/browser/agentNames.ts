/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import { FileAccess } from '../../../../base/common/network.js';
import { join } from '../../../../base/common/path.js';
import { isLinux } from '../../../../base/common/platform.js';
import { dirname, isEqual, joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IEmAgent } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import { IFileService } from '../../../../platform/files/common/files.js';

export const HOSTS = [
	{ id: 'claude', label: 'Claude Code' },
	{ id: 'codex', label: 'Codex' },
	{ id: 'agy', label: 'Antigravity' },
	{ id: 'pi', label: 'Pi' },
	{ id: 'model', label: 'Local Model' },
	{ id: 'server', label: 'OpenAI-Compatible Server' },
];

/** Hosts with a working directory managed by the EM launcher. */
export function supportsWorktree(host: string): boolean {
	return ['claude', 'codex', 'agy', 'pi'].includes(host);
}

/** The engine that comes with Sona. */
export function engineProgram(): string {
	return join(FileAccess.asFileUri('').fsPath, '..', 'bin', 'em');
}

/** The rule of the engine for names. */
const NAME = /^[a-z][a-z0-9-]{0,31}$/;
const RESERVED = ['broker', 'user'];

export function isAgentName(name: unknown): name is string {
	return typeof name === 'string' && NAME.test(name) && !RESERVED.includes(name);
}

/** The project of a folder, by the rule of the engine: the nearest repository around its real path, or the folder itself. */
export async function projectOf(fileService: IFileService, folder: URI): Promise<string> {
	const real = await fileService.realpath(folder) ?? folder;
	for (let at = real; ; at = dirname(at)) {
		if (await fileService.exists(joinPath(at, '.git'))) {
			return at.fsPath;
		}
		if (isEqual(at, dirname(at))) {
			return real.fsPath;
		}
	}
}

/** Agents of one project can talk to each other. */
export function inProject(agent: IEmAgent, project: string): boolean {
	return isLinux ? agent.project === project : agent.project.toLowerCase() === project.toLowerCase();
}

export function freeName(host: string, agents: readonly IEmAgent[]): string {
	for (let i = 1; ; i++) {
		if (!agents.some(agent => agent.name === `${host}-${i}`)) {
			return `${host}-${i}`;
		}
	}
}

/** The name for the engine that comes nearest to what a person typed: "Code Reviewer" gives `code-reviewer`. */
export function nameFrom(typed: string): string {
	return typed.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+/, '').slice(0, 32).replace(/-+$/, '');
}

export function nameProblem(name: string, agents: readonly IEmAgent[]): string | undefined {
	if (!isAgentName(name)) {
		return localize('name.rule', "Give it a name that begins with a letter.");
	}
	if (agents.some(agent => agent.name === name && agent.state !== 'gone')) {
		return localize('name.taken', "{0} is already running.", name);
	}
	return undefined;
}
