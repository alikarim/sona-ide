// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { generateUuid } from '../../../base/common/uuid.js';
import type { IEmMessage } from './elasticMessage.js';

/** Retain this ID with the draft until history resolves an uncertain outcome. */
export function clientMessageId(): string {
	return 'msg_' + generateUuid().replaceAll('-', '').slice(0, 24).toUpperCase();
}

export interface ReceiptQuery {
	readonly kind: 'receipt';
	readonly id: string;
	readonly cancel?: string;
}

export type ClientCommand =
	| ReceiptQuery
	| { kind: 'status' } | { kind: 'connect' }
	| { kind: 'check' | 'disconnect'; ticket: string }
	| { kind: 'send'; ticket: string; id: string; message: 'ask' | 'inform'; to: string; text: string; replyTo?: string }
	| { kind: 'send'; ticket: string; id: string; message: 'cancel'; replyTo: string };

export type Receipt =
	| { state: 'stored'; id: string; message: IEmMessage }
	| { state: 'absent'; id: string; question?: 'open' | 'closed' | 'needsYou' }
	| { state: 'unsettled'; id: string };

export type ClientResult = { name: string; project: string; pid: number } & (
	| { state: 'readonly' | 'unsupported'; reason: string }
	| Receipt
	| { state: 'refused'; reason: string }
	| { state: 'pending'; ticket: string; request: string; expires: number }
	| { state: 'open'; ticket: string }
	| { state: 'sent'; id: string; repeat: boolean; note: string }
	| { state: 'uncertain'; id: string }
);

export function participant(value: unknown): value is string {
	return typeof value === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(value) && value !== 'broker' && value !== 'user';
}
export function messageId(value: unknown): value is string {
	return typeof value === 'string' && /^msg_[A-Z0-9]{10,26}$/.test(value);
}

/** Whitelist structured operations, including their exact fields. No privileged or generic broker RPC. */
export function isClientCommand(value: unknown): value is ClientCommand {
	if (!value || typeof value !== 'object' || Array.isArray(value)) { return false; }
	const cmd = value as Record<string, unknown>;
	const only = (...keys: string[]) => Object.keys(cmd).every(k => keys.includes(k));
	if (cmd.kind === 'status' || cmd.kind === 'connect') { return only('kind'); }
	if (cmd.kind === 'receipt') {
		return only('kind', 'id', 'cancel') && messageId(cmd.id) && (cmd.cancel === undefined || messageId(cmd.cancel));
	}
	if (typeof cmd.ticket !== 'string' || !/^[a-f0-9-]{36}$/.test(cmd.ticket)) { return false; }
	if (cmd.kind === 'check' || cmd.kind === 'disconnect') { return only('kind', 'ticket'); }
	if (cmd.kind !== 'send' || !messageId(cmd.id)) { return false; }
	if (cmd.message === 'cancel') { return messageId(cmd.replyTo) && only('kind', 'ticket', 'message', 'id', 'replyTo'); }
	return (cmd.message === 'ask' || cmd.message === 'inform') && participant(cmd.to) && typeof cmd.text === 'string' &&
		cmd.text.length <= 4000 && !!cmd.text.trim() && (cmd.replyTo === undefined || messageId(cmd.replyTo)) &&
		only('kind', 'ticket', 'message', 'id', 'replyTo', 'to', 'text');
}
