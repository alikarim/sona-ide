// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { randomBytes } from 'crypto';
import { constants, promises as fs } from 'fs';
import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import { join } from 'path';
import { SESSION_ID } from '../common/sessionId.js';
import { ITelemetryLaunch, ITelemetryRow, ITelemetrySnapshot } from '../common/telemetry.js';
import { Measurements } from './telemetryMetrics.js';

const LIMIT = 512 * 1024;
const DAY = 86400000;
interface Entry {
	session: string;
	launch: string;
	meter: Measurements;
	key: string;
	expires: number;
	second: number;
	count: number;
	limit: number;
	recent: ITelemetryRow[];
}

async function persist(home: string, session: string, rows: ITelemetryRow[], limit: number) {
	const folder = join(home, session);
	for (const dir of [home, folder]) {
		const info = await fs.lstat(dir);
		if (!info.isDirectory() || info.uid !== process.getuid!()) { throw new Error('Invalid session folder'); }
	}
	const file = await fs.open(join(folder, 'telemetry.jsonl'), constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
	try {
		const stat = await file.stat();
		if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid!() || (stat.mode & 0o077)) { throw new Error('Unsafe telemetry file'); }
		const old = stat.size <= LIMIT ? await file.readFile('utf8') : '';
		const now = Date.now();
		const lines = old.split('\n').filter(line => {
			if (!line || line.length > 600) { return false; }
			try {
				const at = JSON.parse(line).observedAt;
				return Number.isSafeInteger(at) && at <= now && now - at <= 14 * DAY;
			} catch { return false; }
		});
		const text = [...lines, ...rows.map(row => JSON.stringify(row))].slice(-limit).join('\n') + '\n';
		if (Buffer.byteLength(text) > LIMIT) { throw new Error('Telemetry file limit'); }
		if (text !== old) {
			await file.write(text, 0, 'utf8');
			await file.truncate(Buffer.byteLength(text));
		}
	} finally { await file.close(); }
}

/** One loopback listener. Credentials select the launch, never payload resource labels. */
export class TelemetryCollector {
	private server?: Server;
	private opening?: Promise<string>;
	private readonly entries = new Map<string, Entry>();
	private readonly pending = new Map<string, Promise<ITelemetrySnapshot>>();
	private disposed = false;

	constructor(private readonly home: string) { }

	private open(): Promise<string> {
		if (this.opening) { return this.opening; }
		const server = this.server = createServer({ maxHeaderSize: 8192, requestTimeout: 5000, headersTimeout: 5000 }, (req, res) => this.accept(req, res));
		server.maxConnections = 24;
		server.setTimeout(5000, socket => socket.destroy());
		server.keepAliveTimeout = 1000;
		return this.opening = new Promise<string>((resolve, reject) => {
			server.on('error', error => { this.close(); reject(error); });
			server.listen(0, '127.0.0.1', () => {
				const address = server.address();
				if (!address || typeof address === 'string' || this.disposed) { server.close(); reject(new Error('No telemetry listener')); return; }
				resolve('http://127.0.0.1:' + address.port);
			});
		});
	}

	async prepare(session: string, agent: string, host: string, limit = 100): Promise<ITelemetryLaunch> {
		if (this.disposed || !Number.isInteger(limit) || limit < 10 || limit > 500 || !SESSION_ID.test(session) || !/^[a-z][a-z0-9-]{0,31}$/.test(agent) || !['claude', 'codex', 'model', 'server'].includes(host)) {
			throw new Error('Invalid telemetry launch');
		}
		const endpoint = await this.open();
		if (this.disposed) { throw new Error('Telemetry closed'); }
		for (const [key, entry] of this.entries) {
			if (entry.expires < Date.now() || (entry.session === session && entry.meter.agent === agent)) { this.entries.delete(key); }
		}
		if (this.entries.size >= 128) { throw new Error('Telemetry capacity'); }
		const token = randomBytes(32).toString('hex');
		const launch = randomBytes(12).toString('hex');
		const key = 'Bearer ' + token;
		this.entries.set(key, { session, key, launch, meter: new Measurements(agent, host), expires: Date.now() + DAY, second: 0, count: 0, limit, recent: [] });
		return { endpoint, token, launch };
	}

	stop(session: string, launch?: string) {
		for (const [key, entry] of this.entries) {
			if (entry.session !== session || (launch && entry.launch !== launch)) { continue; }
			// Flush short-lived launches that end before the next shared tick. Revoke immediately.
			if (launch && entry.meter.row().observedAt) { void this.snapshot(session, entry.limit); }
			this.entries.delete(key);
		}
		if (!this.entries.size && this.server?.listening) { this.close(); }
	}

	private close() {
		this.server?.close();
		this.server?.closeAllConnections();
		this.server = undefined;
		this.opening = undefined;
	}

	dispose() { this.disposed = true; this.entries.clear(); this.close(); }

	private accept(req: IncomingMessage, res: ServerResponse) {
		const end = (code: number) => {
			res.writeHead(code, { 'Content-Type': 'application/json', Connection: 'close' });
			res.end('{}');
		};
		req.on('error', () => res.destroy());
		const entry = this.entries.get(req.headers.authorization ?? '');
		if (!entry || entry.expires < Date.now()) { return end(401); }
		const signal = /^\/v1\/(traces|logs|metrics)$/.exec(req.url ?? '')?.[1];
		if (req.method !== 'POST' || !signal) { return end(404); }
		if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json' || req.headers['content-encoding']) { return end(415); }
		const second = Math.floor(Date.now() / 1000);
		if (entry.second !== second) { entry.second = second; entry.count = 0; }
		if (++entry.count > 32) { entry.meter.partial = true; return end(429); }
		if (Number(req.headers['content-length']) > LIMIT) { entry.meter.partial = true; return end(413); }
		const chunks: Buffer[] = [];
		let size = 0;
		req.on('data', (chunk: Buffer) => {
			if (res.writableEnded) { return; }
			size += chunk.length;
			if (size > LIMIT) { entry.meter.partial = true; return end(413); }
			chunks.push(chunk);
		});
		req.on('end', () => {
			if (res.writableEnded) { return; }
			if (this.entries.get(entry.key) !== entry) { return end(401); }
			try {
				entry.meter.receive(signal, JSON.parse(Buffer.concat(chunks).toString('utf8')));
				entry.expires = Date.now() + DAY;
				end(200);
			} catch { entry.meter.partial = true; end(400); }
		});
	}

	snapshot(session: string, limit: number): Promise<ITelemetrySnapshot> {
		if (!SESSION_ID.test(session) || !Number.isInteger(limit) || limit < 10 || limit > 500) { throw new Error('Invalid telemetry request'); }
		const busy = this.pending.get(session);
		if (busy) { return busy; }
		const rows: ITelemetryRow[] = [];
		const changed: ITelemetryRow[] = [];
		const owners = new Map<ITelemetryRow, Entry>();
		for (const entry of this.entries.values()) {
			if (entry.session !== session || entry.expires < Date.now()) { continue; }
			entry.limit = limit;
			const row = entry.meter.row();
			rows.push(row);
			if (row.observedAt && entry.recent.at(-1)?.observedAt !== row.observedAt) { changed.push(row); owners.set(row, entry); }
		}
		const result = { rows, listening: rows.length > 0 };
		if (!changed.length) { return Promise.resolve(result); }
		const write = persist(this.home, session, changed, limit).then(() => {
			for (const [row, entry] of owners) {
				entry.recent = [...entry.recent, row].slice(-Math.min(limit, 64));
			}
			return result;
		}, () => ({ ...result, storageError: true })).finally(() => this.pending.delete(session));
		this.pending.set(session, write);
		return write;
	}
}
