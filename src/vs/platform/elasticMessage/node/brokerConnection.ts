// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { createConnection, Socket } from 'net';
import { DeferredPromise } from '../../../base/common/async.js';
import { Disposable } from '../../../base/common/lifecycle.js';

export const TIMEOUT = 5000;

export class BrokerRefusal extends Error {
	constructor(message: string, readonly code?: number, readonly reason?: string) { super(message); }
	get unsupported(): boolean { return this.code === -32601 || this.reason === 'unknown_method'; }
}

/** One connection to the broker's socket: a JSON object per line in each direction. */
export class BrokerConnection extends Disposable {

	private readonly calls = new Map<number, DeferredPromise<unknown>>();
	private lastId = 0;
	private rest = '';
	private buffered = 0;
	private closed: Error | undefined;

	get ended(): boolean { return !!this.closed; }

	private constructor(private readonly socket: Socket) {
		super();
		socket.setEncoding('utf8');
		socket.on('data', data => this.read(String(data)));
		socket.on('error', error => this.fail(error));
		socket.on('end', () => this.fail(new Error('The broker ended the connection.')));
		socket.on('close', () => this.fail(new Error('The broker closed the connection.')));
	}

	static open(path: string): Promise<BrokerConnection> {
		return new Promise((resolve, reject) => {
			const socket = createConnection(path);
			const timer = setTimeout(() => socket.destroy(new Error('The broker did not accept the connection.')), TIMEOUT);
			const failed = (err: Error) => { clearTimeout(timer); reject(err); };
			socket.once('error', failed);
			socket.once('connect', () => {
				clearTimeout(timer);
				socket.off('error', failed);
				resolve(new BrokerConnection(socket));
			});
		});
	}

	call<T>(method: string, params: object, timeout = TIMEOUT): Promise<T> {
		if (this.closed) {
			return Promise.reject(this.closed);
		}
		const id = ++this.lastId;
		const result = new DeferredPromise<unknown>();
		this.calls.set(id, result);
		// Not only this call is lost: later answers could not be trusted to be in time either.
		const timer = setTimeout(() => this.fail(new Error(`The broker did not answer ${method}.`)), timeout);
		this.socket.write(JSON.stringify({ v: 'em/0.3', id, method, params }) + '\n');
		return result.p.finally(() => clearTimeout(timer)) as Promise<T>;
	}

	private read(data: string): void {
		if (this.closed) { return; }
		const lines = data.split('\n');
		for (let i = 0; i < lines.length; i++) {
			this.buffered += Buffer.byteLength(lines[i]);
			if (this.buffered > 16 * 1024 * 1024) {
				return this.fail(new Error('Broker reply exceeds 16 MiB.'));
			}
			this.rest += lines[i];
			if (i === lines.length - 1) { return; }
			const line = this.rest;
			this.rest = '';
			this.buffered = 0;
			let answer: { id: number; result?: unknown; error?: { message?: string; code?: number; data?: { name?: string } } } | null;
			try {
				answer = JSON.parse(line);
			} catch {
				return this.fail(new Error('The broker sent something that is not JSON.'));
			}
			if (typeof answer?.id !== 'number') {
				return this.fail(new Error('The broker sent something that is no answer.'));
			}
			const call = this.calls.get(answer.id);
			if (!call || !!answer.error === Object.hasOwn(answer, 'result')) {
				return this.fail(new Error('The broker sent an unexpected reply.'));
			}
			this.calls.delete(answer.id);
			if (answer.error) {
				const { message, code, data } = answer.error;
				const detail = typeof message === 'string' && message.trim() ? message : JSON.stringify({ code, data: data ?? answer.error });
				call.error(new BrokerRefusal(detail.slice(0, 2048), code, data?.name));
			} else {
				call.complete(answer.result);
			}
		}
	}

	private fail(error: Error): void {
		if (this.closed) {
			return;
		}
		this.closed = error;
		this.rest = '';
		this.buffered = 0;
		this.socket.destroy();
		for (const call of this.calls.values()) {
			call.error(error);
		}
		this.calls.clear();
	}

	override dispose(): void {
		this.fail(new Error('Closed.'));
		super.dispose();
	}
}
