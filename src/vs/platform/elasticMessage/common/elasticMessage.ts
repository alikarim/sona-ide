/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import type { IScopeRequest, ITaskCheckout } from './taskScope.js';
import type { ClientCommand, ClientResult } from './clientAccess.js';
import type { ITelemetryLaunch, ITelemetrySnapshot } from './telemetry.js';
import type { IModelCatalog, IModelSettings, IReviewResponse } from './inference.js';
import { Event } from '../../../base/common/event.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';

export const IElasticMessageService = createDecorator<IElasticMessageService>('elasticMessageService');
export const ELASTIC_MESSAGE_CHANNEL = 'elasticMessage';

/** What the broker of Elastic Message answers (em/0.3, `specs/02-protocol.md` there). Names are those on the wire. */
export interface IEmDraft {
	readonly kind: 'ask' | 'tell' | 'task';
	readonly to: string;
	readonly text: string;
}

export interface IEmMessage {
	readonly id: string;
	readonly seq: number;
	readonly thread: string;
	/** An agent, or `broker` for a notice. */
	readonly from: string;
	readonly to: readonly string[];
	readonly kind: string;
	readonly parts: readonly IEmPart[];
	readonly reply_to?: string;
	readonly created_at: string;
}

export interface IEmPart {
	readonly type: string;
	readonly text?: string;
	readonly data?: unknown;
	readonly path?: string;
	readonly blob?: string;
	readonly lines?: string;
	readonly url?: string;
}

export interface IEmAgent {
	/** Inert operator metadata. Never launch a program or dial a URL from this value. */
	readonly reach?: { readonly via: string; readonly target: string; readonly resume?: boolean };
	readonly delivery_waiting?: boolean;
	readonly name: string;
	readonly host: string;
	readonly state: string;
	readonly project: string;
	/** The process that started it, while it runs. */
	readonly pid?: number | null;
}

export interface IEmRequest {
	readonly id: string;
	readonly thread: string;
	readonly from: string;
	readonly to: string;
	readonly kind: string;
	readonly state: string;
	readonly reminders: number;
	/** Each asking has a number. */
	readonly attempt: number;
	/** Why it changed last: `undelivered`, `not_accepted`, `unresolved` or `time_unknown`; `null` for another reason. */
	readonly why: string | null;
	/** `asked` if the receiver was asked to look whether the work was done and has not said; or what it said. */
	readonly checked: string | null;
	/** What the receiver found when it looked, oldest first. */
	readonly findings: readonly IEmFinding[];
	/** How many it reported in this attempt. */
	readonly findings_total: number;
	readonly waits_for: string | null;
	readonly parts: readonly IEmPart[];
	readonly history: readonly { readonly event: string; readonly cause: string; readonly at: number; readonly why?: string }[];
}

export interface IEmFinding {
	readonly attempt: number;
	/** `not_done` or `unclear`. */
	readonly found: string;
	readonly note: string;
	readonly at: number;
}

export interface IEmPage {
	readonly messages: readonly IEmMessage[];
	readonly more: boolean;
}

export interface IEmState {
	readonly connected: boolean;
	/** Why there is no connection, for the person. */
	readonly problem?: string;
	readonly agents: readonly IEmAgent[];
	/** Requests that are not closed. */
	readonly requests: readonly IEmRequest[];
}

export interface IProcessRow {
	readonly pid: number;
	readonly parent: number;
	readonly program: string;
	readonly agent?: string;
	readonly source: 'tree' | 'history' | 'group' | 'folder';
	readonly confidence: 'confirmed' | 'previously observed' | 'inferred';
	readonly observedAt: number;
	readonly seconds: number;
	readonly cpu: number;
	readonly memory: number;
	readonly ports?: readonly number[];
	readonly quietSince?: number;
	readonly leftover: boolean;
	/** Present only for a previously confirmed child observed after its launcher exited. */
	readonly stopId?: string;
}

export interface IProcessReport {
	readonly samples: Readonly<Record<string, IProcessSample>>;
	readonly rows: readonly IProcessRow[];
	readonly limited?: boolean;
}

export interface ICandidateFile {
	readonly path: string;
	readonly status: string;
	readonly beforeMode: string;
	readonly afterMode: string;
	readonly before?: string;
	readonly after?: string;
	readonly skipped?: string;
}

export interface IProcessSample {
	readonly pid: number;
	readonly commands: readonly IEmCommand[];
}

/** A command that an agent has started and that still runs. Its arguments are not read. */
export interface IEmCommand {
	readonly pid: number;
	readonly program: string;
	readonly seconds: number;
	/** In percent of one processor, with everything below it. */
	readonly cpu: number;
	/** In bytes, with everything below it. */
	readonly memory: number;
}

/** The id of a session: the name of its folder, so nothing that could lead elsewhere. */
export { SESSION_ID } from './sessionId.js';

/**
 * Each session has its own store and broker. The paired sender can ask, inform and cancel its own questions.
 * Approval, revocation and operator decisions stay in the operator terminal.
 */
export interface ITeamHost {
	name: string;
	host: string;
	isolated: boolean;
	prepared: boolean;
	inference?: string;
}

export interface IElasticMessageService {
	readonly _serviceBrand: undefined;
	onDynamicDidChangeState(session: string): Event<IEmState>;
	/** Messages that came after the newest page that somebody has read. May repeat. */
	onDynamicDidReceiveMessages(session: string): Event<readonly IEmMessage[]>;
	clientAccess(session: string, folder: string, name: string, command: ClientCommand): Promise<ClientResult>;
	getState(session: string): Promise<IEmState>;
	/** Probe the current broker before adding advisory routing to an agent launch. */
	canRegisterReach(session: string): Promise<boolean>;
	/** The newest messages, or those before a `seq`. */
	getMessages(session: string, before?: number): Promise<IEmPage>;
	/** What the agents of a session run now, by their names. */
	stopLeftover(session: string, pid: number, stopId: string): Promise<void>;
	getCommands(session: string): Promise<IProcessReport>;
	/** The committed design files for a local candidate. */
	getCandidateDesign(folder: string, commit: string): Promise<Record<string, string>>;
	getTaskCheckout(folder: string, session: string, name: string, request: IScopeRequest): Promise<ITaskCheckout>;
	getCandidateDiff(folder: string, source: string, target: string, commit: string): Promise<readonly ICandidateFile[]>;
	inspectWorktree(folder: string, session: string, name: string, removeHead?: string): Promise<{ path: string; head: string; reason: string }>;
	checkTeam(folder: string, session: string, hosts: readonly ITeamHost[]): Promise<{ branch: string; head: string }>;
	agentWorktree(folder: string, session: string, name: string, create: boolean, expectedHead?: string): Promise<string>;
	getMergeBuild(folder: string, source: string, target: string): Promise<{ candidate: string; merged: boolean }>;
	/** The folder with a folder for each session. */
	getHome(): Promise<string>;
	getInferenceCatalog(): Promise<IModelCatalog>;
	saveInferenceSettings(settings: IModelSettings): Promise<void>;
	setInferenceLoaded(id: string, loaded: boolean): Promise<void>;
	prepareTelemetry(session: string, agent: string, host: string, limit: number): Promise<ITelemetryLaunch>;
	getTelemetry(session: string, limit: number): Promise<ITelemetrySnapshot>;
	stopTelemetry(session: string, launch?: string): Promise<void>;
	prepareComposer(session: string, name: string): Promise<string>;
	sendDraft(session: string, from: string, pid: number, draft: IEmDraft): Promise<string>;
	reviewProject(session: string, id: string, external: boolean, prompt: string, purpose?: 'plan'): Promise<IReviewResponse>;
	launchInference(id: string, server: boolean): Promise<string[]>;
	/** The sessions that a window shows now. */
	getOpen(): Promise<string[]>;
}
