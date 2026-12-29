// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { randomBytes } from 'crypto';
import { createServer, Socket } from 'net';
import { IEmDraft } from '../common/elasticMessage.js';

interface Link {
	close(): void;
	pid?: number;
	send?(draft: IEmDraft): Promise<string>;
}

/** A one-use rendezvous per launcher. No broker credentials, shell input or workspace files. */
export class Composer {
	private readonly links = new Map<string, Link>();

	async prepare(session: string, name: string): Promise<string> {
		const id = session + '/' + name;
		if (this.links.has(id)) { throw new Error('This sender is already connected or starting.'); }
		if (this.links.size >= 128) { throw new Error('Too many active agents.'); }
		const key = randomBytes(32).toString('hex');
		const proof = randomBytes(32).toString('hex');
		const server = createServer();
		server.maxConnections = 8;
		const clients = new Set<Socket>();
		let active: Socket | undefined;
		let pending: { resolve(id: string): void; reject(e: Error): void; timer: ReturnType<typeof setTimeout> } | undefined;
		const link: Link = { close: () => {
			if (this.links.get(id) !== link) { return; }
			this.links.delete(id);
			clearTimeout(expiry);
			if (server.listening) { server.close(); }
			for (const client of clients) { client.destroy(); }
			if (pending) {
				clearTimeout(pending.timer);
				pending.reject(new Error('Delivery unconfirmed. Check Conversations before retrying.'));
				pending = undefined;
			}
		} };
		const expiry = setTimeout(link.close, 30000);
		this.links.set(id, link);
		server.on('connection', socket => {
			clients.add(socket);
			socket.setEncoding('utf8').setTimeout(5000, () => socket.destroy());
			socket.on('error', () => socket.destroy());
			socket.on('close', () => { clients.delete(socket); if (active === socket) { link.close(); } });
			let buffer = '';
			socket.on('data', chunk => {
				buffer += chunk;
				if (buffer.length > 65536) { socket.destroy(); return; }
				if (!buffer.endsWith('\n')) { return; }
				try {
					const message = JSON.parse(buffer);
					buffer = '';
					if (!active) {
						if (message.key !== key || message.name !== name || !Number.isSafeInteger(message.pid) || message.pid <= 1) { socket.destroy(); return; }
						clearTimeout(expiry);
						active = socket;
						server.close();
						for (const other of clients) { if (other !== socket) { other.destroy(); } }
						socket.setTimeout(0);
						socket.write(proof + '\n');
						link.pid = message.pid;
						link.send = draft => new Promise((resolve, reject) => {
							if (pending || socket.destroyed) { reject(new Error('Sender busy or disconnected.')); return; }
							pending = { resolve, reject, timer: setTimeout(link.close, 8000) };
							socket.write(JSON.stringify({ kind: draft.kind, to: draft.to, text: draft.text }) + '\n');
						});
					} else if (socket === active && pending) {
						clearTimeout(pending.timer);
						if (typeof message.id === 'string' && message.id) { pending.resolve(message.id); }
						else { pending.reject(new Error(message.error || 'No EM receipt. Check Conversations.')); }
						pending = undefined;
					} else { socket.destroy(); }
				} catch { socket.destroy(); }
			});
		});
		return new Promise((resolve, reject) => {
			server.on('error', e => { link.close(); reject(e); });
			server.listen(0, '127.0.0.1', () => {
				const addr = server.address();
				if (!addr || typeof addr === 'string' || this.links.get(id) !== link) { server.close(); reject(new Error('Composer unavailable.')); return; }
				resolve([addr.port, key, proof].join(':'));
			});
		});
	}

	send(session: string, from: string, pid: number, draft: IEmDraft): Promise<string> {
		const link = this.links.get(session + '/' + from);
		if (!link?.send || link.pid !== pid) { throw new Error('Sender disconnected or changed. Check the running agents.'); }
		return link.send(draft);
	}

	dispose(): void { for (const link of this.links.values()) { link.close(); } }
}
