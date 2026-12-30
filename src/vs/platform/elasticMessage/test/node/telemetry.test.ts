// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import * as assert from 'assert';
import { promises as fs } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TelemetryCollector } from '../../node/telemetryCollector.js';
import { Measurements, measureReview } from '../../node/telemetryMetrics.js';

const attr = (key: string, stringValue: string) => ({ key, value: { stringValue } });
const metrics = (...metrics: unknown[]) => ({ resourceMetrics: [{ scopeMetrics: [{ metrics }] }] });
function counter(value: number, start: number, end: number, mode: number, reverse = false) {
	const attributes = [attr('type', 'input'), attr('model', 'private')];
	if (reverse) { attributes.reverse(); }
	return { name: 'claude_code.token.usage', sum: { aggregationTemporality: mode, dataPoints: [
		{ attributes, startTimeUnixNano: String(start), timeUnixNano: String(end), asDouble: value }
	] } };
}

suite('Opt-in usage', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	test('review OTel meters retain reported costs and leave missing or invalid values unknown', () => {
		assert.deepStrictEqual(measureReview(123, 0.002), { tokens: 123, cost: 0.002 });
		assert.deepStrictEqual(measureReview(120), { tokens: 120, cost: undefined });
		assert.deepStrictEqual(measureReview(-1, NaN), { tokens: undefined, cost: undefined });
	});

	test('replaces cumulative values, separates resets and ignores stale exports', () => {
		const m = new Measurements('dev', 'claude');
		m.receive('metrics', metrics(counter(4, 1, 5, 2), counter(7, 1, 10, 2, true), counter(7, 1, 10, 2), counter(3, 1, 4, 2), counter(2, 11, 14, 2)));
		assert.strictEqual(m.row().tokens, 9);
		assert.strictEqual(m.row().cost, undefined);
		assert.ok(m.row().partial);
	});
	test('delta retries, disjoint series, cost, unknown temporality and log duplication', () => {
		const m = new Measurements('dev', 'claude');
		const output = counter(3, 1, 5, 1);
		output.sum.dataPoints[0].attributes[0] = attr('type', 'output');
		m.receive('metrics', metrics(counter(4, 1, 5, 1), counter(4, 1, 5, 1), counter(2, 5, 9, 1), output,
			{ ...counter(0.0001, 1, 5, 1), name: 'claude_code.cost.usage' }, counter(100, 10, 20, 0)));
		m.receive('logs', { resourceLogs: [{ scopeLogs: [{ logRecords: [{ attributes: [attr('input_tokens', '5')] }] }] }] });
		assert.strictEqual(m.row().tokens, 9);
		assert.strictEqual(m.row().cost, 0.0001);
		assert.ok(m.row().partial);
	});
	test('uses the Codex histogram total once, excluding components and v2 aliases', () => {
		const m = new Measurements('dev', 'codex');
		const histogram = { aggregationTemporality: 1, dataPoints: ['total', 'input', 'output', 'cached_input'].map(token =>
			({ sum: 13, count: '1', startTimeUnixNano: '1', timeUnixNano: '3', attributes: [attr('token_type', token)] })) };
		m.receive('metrics', metrics({ name: 'codex.turn.v2.token_usage', histogram }));
		assert.strictEqual(m.row().tokens, undefined);
		m.receive('metrics', metrics({ name: 'codex.turn.token_usage', histogram }));
		assert.strictEqual(m.row().tokens, 13);
		assert.strictEqual(m.row().cost, undefined);
	});

	async function fixture(write?: ConstructorParameters<typeof TelemetryCollector>[1]) {
		const home = await fs.mkdtemp(join(tmpdir(), 'sona-otel-'));
		await fs.mkdir(join(home, 'aaaa'));
		const service = store.add(new TelemetryCollector(home, write));
		const launch = await service.prepare('aaaa', 'dev', 'claude');
		const post = async (signal: string, data: string, token = launch.token) => {
			const reply = await fetch(launch.endpoint + '/v1/' + signal, { method: 'POST',
				headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: data });
			await reply.text();
			return reply.status;
		};
		return { home, service, launch, post, file: join(home, 'aaaa', 'telemetry.jsonl') };
	}
	test('idle time between turns does not mean a delta export was lost', () => {
		const meter = new Measurements('dev', 'claude');
		meter.receive('metrics', metrics(counter(13, 1, 2, 1), counter(13, 100, 101, 1)));
		assert.strictEqual(meter.row().tokens, 26);
		assert.strictEqual(meter.row().partial, false);
		meter.receive('metrics', metrics(counter(7, 99, 102, 1)));
		assert.strictEqual(meter.row().tokens, 26);
		assert.strictEqual(meter.row().partial, true);
	});

	test('revokes while a write is blocked and persists only the newest unsaved totals once', async () => {
		let release!: () => void;
		const blocked = new Promise<void>(resolve => release = resolve);
		const totals: number[] = [];
		const { home, service, launch, post } = await fixture(async (_home, _session, rows) => {
			totals.push(rows[0].tokens!);
			await blocked;
		});
		try {
			await service.prepare('aaaa', 'other', 'claude');
			await post('metrics', JSON.stringify(metrics(counter(4, 1, 2, 1))));
			const first = service.snapshot('aaaa', 10);
			await post('metrics', JSON.stringify(metrics(counter(5, 2, 3, 1))));
			service.stop('aaaa', launch.launch);
			assert.equal(await post('logs', '{}'), 401);
			assert.deepStrictEqual(totals, [4]);
			release();
			await first;
			const result = await service.snapshot('aaaa', 10);
			assert.deepStrictEqual(totals, [4, 9]);
			assert.deepStrictEqual(result.rows.map(r => r.agent), ['other']);
		} finally { release(); await fs.rm(home, { recursive: true, force: true }); }
	});

	test('broker lifecycle keeps a fresh launch through old gone state, revokes on its own exit', async () => {
		const { home, service } = await fixture();
		try {
			const gone = { name: 'dev', host: 'claude', state: 'gone' };
			service.observe('aaaa', [gone]);
			assert.ok((await service.snapshot('aaaa', 10)).listening);
			service.observe('aaaa', [{ ...gone, state: 'working', pid: 42 }]);
			service.observe('bbbb', [gone]);
			assert.ok((await service.snapshot('aaaa', 10)).listening);
			service.observe('aaaa', [gone]);
			assert.ok(!(await service.snapshot('aaaa', 10)).listening);
		} finally { await fs.rm(home, { recursive: true, force: true }); }
	});

	test('checks launch credentials, rejects large and malformed bodies, isolates sessions and rotates tokens', async () => {
		const { home, service, post } = await fixture();
		try {
			assert.strictEqual(await post('logs', '{}', 'other'), 401);
			assert.strictEqual(await post('logs', '{'), 400);
			assert.strictEqual(await post('logs', 'x'.repeat(524289)), 413);
			assert.strictEqual(await post('logs', JSON.stringify({ resourceLogs: [] })), 200);
			assert.deepStrictEqual((await service.snapshot('bbbb', 20)).rows, []);
			await service.prepare('aaaa', 'dev', 'claude');
			assert.strictEqual(await post('logs', '{}'), 401);
			service.stop('aaaa');
			assert.strictEqual((await service.snapshot('aaaa', 10)).listening, false);
		} finally { await fs.rm(home, { recursive: true, force: true }); }
	});
	test('drops synthetic prompt and response markers from enhanced traces, logs, metrics and history', async () => {
		const { home, service, post, file } = await fixture();
		try {
			const attributes = [attr('prompt', 'SONA_PROBE_MARKER'), attr('response', 'SONA_RESPONSE_MARKER'), attr('agent', 'spoof')];
			const spans = [{ name: 'claude_code.llm_request', attributes, startTimeUnixNano: '1000000', endTimeUnixNano: '8000000' }];
			assert.strictEqual(await post('traces', JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans }] }] })), 200);
			assert.strictEqual(await post('logs', JSON.stringify({ resourceLogs: [{ scopeLogs: [{ logRecords: [{ attributes }] }] }] })), 200);
			const metric = counter(10, 1, 2, 1);
			metric.sum.dataPoints[0].attributes.push(...attributes);
			await post('metrics', JSON.stringify(metrics(metric)));
			const report = await service.snapshot('aaaa', 10);
			assert.strictEqual(report.rows[0].latency, 7);
			assert.strictEqual(report.rows[0].tokens, 10);
			assert.strictEqual(report.rows[0].agent, 'dev');
			assert.doesNotMatch(JSON.stringify(report) + await fs.readFile(file, 'utf8'), /MARKER|spoof|private/);
		} finally { await fs.rm(home, { recursive: true, force: true }); }
	});
	test('short launches flush once with the chosen limit and revoke the previous credential', async () => {
		const { home, service, file } = await fixture();
		try {
			const old = JSON.stringify({ observedAt: Date.now(), agent: 'before' }) + '\n';
			await fs.writeFile(file, old.repeat(20), { mode: 0o600 });
			const fresh = await service.prepare('aaaa', 'builder', 'claude', 15);
			const response = await fetch(fresh.endpoint + '/v1/metrics', { method: 'POST', headers: {
				'Content-Type': 'application/json', Authorization: 'Bearer ' + fresh.token
			}, body: JSON.stringify(metrics(counter(1, 1, 2, 1))) });
			assert.equal(response.status, 200);
			await response.text();
			service.stop('aaaa', fresh.launch);
			await service.snapshot('aaaa', 15);
			const rows = (await fs.readFile(file, 'utf8')).trim().split('\n');
			assert.equal(rows.length, 15);
			assert.equal(JSON.parse(rows[14]).agent, 'builder');
			assert.equal((await service.snapshot('aaaa', 15)).rows.length, 1);
		} finally { await fs.rm(home, { recursive: true, force: true }); }
	});
	test('keeps bounded history, prunes old samples and refuses linked files', async () => {
		const { home, service, post, file } = await fixture();
		try {
			await fs.writeFile(file, '{"observedAt":1}\n', { mode: 0o600 });
			for (let n = 1; n <= 12; n++) {
				await post('metrics', JSON.stringify(metrics(counter(n, n, n + 1, 1))));
				await service.snapshot('aaaa', 10);
			}
			const lines = (await fs.readFile(file, 'utf8')).trim().split('\n');
			assert.strictEqual(lines.length, 10);
			assert.ok(lines.every(line => JSON.parse(line).observedAt > 1));
			await fs.unlink(file);
			const target = join(home, 'private');
			await fs.writeFile(target, 'untouched');
			await fs.symlink(target, file);
			await post('metrics', JSON.stringify(metrics(counter(5, 13, 14, 1))));
			assert.ok((await service.snapshot('aaaa', 10)).storageError);
			assert.strictEqual(await fs.readFile(target, 'utf8'), 'untouched');
		} finally { await fs.rm(home, { recursive: true, force: true }); }
	});
});

suite('Provider availability', () => {
	const ns = (ms: number) => String(ms * 1000000);
	const integer = (key: string, intValue: number | string) => ({ key, value: { intValue } });
	const span = (name: string, ms: number, attributes: unknown[], events?: unknown[]) =>
		({ resourceSpans: [{ scopeSpans: [{ spans: [{ name, startTimeUnixNano: ns(ms - 1), endTimeUnixNano: ns(ms), attributes, events }] }] }] });
	const logs = (...logRecords: unknown[]) => ({ resourceLogs: [{ scopeLogs: [{ logRecords }] }] });

	test('Claude requires a confirmed newer request and ignores late errors and usage', () => {
		const m = new Measurements('a', 'claude');
		const failure = { timeUnixNano: ns(10), attributes: [attr('event.name', 'api_error'), integer('status_code', 429), attr('error', 'SECRET')] };
		m.receive('logs', logs(failure));
		const warning = { source: 'otlp', confidence: 'reported', status: 'rate_limited', observedAt: 10 };
		assert.deepStrictEqual(m.row().warning, warning);
		assert.ok(!JSON.stringify(m.row()).includes('SECRET'));
		const success = (at: number) => span('claude_code.llm_request', at, [{ key: 'success', value: { boolValue: true } }]);
		m.receive('traces', success(10));
		m.receive('metrics', metrics(counter(5, 1, 12000000, 1)));
		m.receive('traces', span('claude_code.llm_request', 12, []));
		assert.deepStrictEqual(m.row().warning, warning);
		m.receive('traces', success(13));
		m.receive('logs', logs(failure));
		assert.strictEqual(m.row().warning, undefined);
	});

	test('Codex uses request events, including zero log timestamps and nested trace events', () => {
		const m = new Measurements('a', 'codex');
		const request = (at: number, code: string, name = 'codex.api_request') =>
			({ timeUnixNano: '0', observedTimeUnixNano: ns(at), attributes: [attr('event.name', name), integer('http.response.status_code', code)] });
		m.receive('logs', logs(request(10, '401')));
		assert.strictEqual(m.row().warning?.status, 'auth_required');
		m.receive('traces', span('responses.stream_request', 13, [], [{
			timeUnixNano: ns(12), attributes: [attr('event.name', 'codex.api_request'), attr('http.response.status_code', '403')]
		}]));
		m.receive('logs', logs(request(13, '200', 'other'), request(14, '429x')));
		assert.strictEqual(m.row().warning?.status, 'access_denied');
		m.receive('logs', logs(request(15, '200')));
		assert.strictEqual(m.row().warning, undefined);
	});

	test('model and server holds survive a passed reset until completion', () => {
		for (const host of ['model', 'server']) {
			const m = new Measurements('a', host);
			m.receive('traces', span('sona.request_error', 10, [integer('status_code', '429'), integer('sona.reset_ms', '12')]));
			m.receive('traces', span('unrelated', 14, [integer('status_code', 200)]));
			assert.strictEqual(m.row().warning?.resetsAt, 12);
			m.receive('traces', span('sona.completion', 15, []));
			assert.strictEqual(m.row().warning, undefined);
		}
	});
});
