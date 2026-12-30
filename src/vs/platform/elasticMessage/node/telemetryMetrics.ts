// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { createHash } from 'crypto';
import { IProviderWarning, ITelemetryRow } from '../common/telemetry.js';

type RecordValue = Record<string, unknown>;
function object(value: unknown): RecordValue {
	if (!value || typeof value !== 'object' || Array.isArray(value)) { throw new Error('Expected object'); }
	return value as RecordValue;
}
function array(value: unknown): RecordValue[] {
	if (!Array.isArray(value) || value.length > 4096) { throw new Error('Expected array'); }
	return value.map(object);
}
function nanos(n: unknown): bigint {
	if (typeof n !== 'string' || !/^\d{1,20}$/.test(n)) { throw new Error('Invalid timestamp'); }
	return BigInt(n);
}

interface Series { start: bigint; end: bigint; value: number; mode: number }

/** One accumulator per launch. Only keep the digest of attributes and explicitly allowed measurements. */
export class Measurements {
	private readonly series = new Map<string, Series>();
	private readonly signals = new Set<string>();
	private tokens?: number;
	private estimated = false;
	private cost?: number;
	private latency?: number;
	private latest = 0n;
	private availabilityAt = 0;
	private warning?: IProviderWarning;
	private observedAt = 0;
	partial = false;

	constructor(readonly agent: string, readonly host: string) { }

	receive(signal: string, body: unknown) {
		const [resource, scope, records] = signal === 'metrics' ? ['resourceMetrics', 'scopeMetrics', 'metrics'] :
			signal === 'logs' ? ['resourceLogs', 'scopeLogs', 'logRecords'] : ['resourceSpans', 'scopeSpans', 'spans'];
		for (const group of array(object(body)[resource])) {
			for (const batch of array(group[scope])) {
				for (const record of array(batch[records])) {
					if (signal === 'metrics') { this.metric(record); }
					else if (signal === 'logs') { this.availability(record, false); }
					else if (signal === 'traces') {
						if (this.host === 'codex') {
							for (const event of array(record.events ?? [])) { this.availability(event, false); }
						} else { this.availability(record, true); }
					}
					if (signal === 'traces' && ['sona.completion', 'claude_code.llm_request', 'responses.stream_request'].includes(String(record.name))) {
						const start = nanos(record.startTimeUnixNano);
						const end = nanos(record.endTimeUnixNano);
						if (end > this.latest && end >= start && end - start < 86400000000000n) {
							this.latest = end;
							this.latency = Number((end - start) / 1000000n);
						}
					}
					this.signals.add(signal);
					this.observedAt = Date.now();
				}
			}
		}
	}

	// Request evidence only. Idle turns, usage exports and generic HTTP spans cannot establish recovery.
	private availability(record: RecordValue, span: boolean) {
		const attrs = array(record.attributes ?? []);
		if (attrs.length > 128) { return; }
		const field = (key: string) => {
			const found = attrs.filter(a => a.key === key);
			return found.length === 1 ? object(found[0].value) : undefined;
		};
		const event = field('event.name')?.stringValue;
		const model = this.host === 'server' || this.host === 'model';
		const codex = this.host === 'codex';
		let success = false;
		if (this.host === 'claude') {
			if (span ? record.name !== 'claude_code.llm_request' : event !== 'api_error') { return; }
			success = span && field('success')?.boolValue === true;
		} else if (codex) {
			if (event !== 'codex.api_request') { return; }
		} else if (model) {
			if (!span || (record.name !== 'sona.completion' && record.name !== 'sona.request_error')) { return; }
			success = record.name === 'sona.completion';
		} else { return; }
		const status = field(codex ? 'http.response.status_code' : 'status_code');
		const code = status?.intValue ?? status?.stringValue;
		if (codex) { success = code === 200 || code === '200'; }
		const failure = code === 429 || code === '429' ? 'rate_limited'
			: code === 401 || code === '401' ? 'auth_required'
			: code === 403 || code === '403' ? 'access_denied' : undefined;
		if (!failure && (!success || (code !== undefined && code !== 200 && code !== '200') || (span && object(record.status ?? {}).code === 2))) { return; }
		const timestamp = span ? record.endTimeUnixNano : record.timeUnixNano === '0' || !record.timeUnixNano ? record.observedTimeUnixNano : record.timeUnixNano;
		if (typeof timestamp !== 'string' || !/^[0-9]{1,20}$/.test(timestamp)) { return; }
		if (span && (typeof record.startTimeUnixNano !== 'string' || !/^\d{1,20}$/.test(record.startTimeUnixNano)
			|| BigInt(record.startTimeUnixNano) > BigInt(timestamp))) { return; }
		const observedAt = Number(BigInt(timestamp) / 1000000n);
		// Hold on ties and remember successful requests even when stale failures arrive later.
		if (!observedAt || observedAt > Date.now() + 60000 || observedAt < this.availabilityAt || (!failure && observedAt === this.availabilityAt)) { return; }
		this.availabilityAt = observedAt;
		if (!failure) { this.warning = undefined; return; }
		const reset = model && failure === 'rate_limited' ? field('sona.reset_ms')?.intValue : undefined;
		const at = typeof reset === 'string' && /^\d{1,15}$/.test(reset) ? Number(reset) : reset;
		const resetsAt = typeof at === 'number' && Number.isSafeInteger(at) && at >= observedAt && at <= 8640000000000000 ? at : undefined;
		this.warning = { status: failure, observedAt, ...(resetsAt === undefined ? {} : { resetsAt }), source: 'otlp', confidence: 'reported' };
	}

	private metric(metric: RecordValue) {
		const codex = this.host === 'codex';
		const claude = this.host === 'claude';
		const cost = claude && metric.name === 'claude_code.cost.usage' || this.host === 'orchestrator' && metric.name === 'sona.review.cost';
		const name = codex ? 'codex.turn.token_usage' : claude ? 'claude_code.token.usage' : 'sona.tokens';
		if (!cost && metric.name !== name) { return; }
		const data = object(codex ? metric.histogram : metric.sum);
		const mode = data.aggregationTemporality;
		if (mode !== 1 && mode !== 2) { this.partial = true; return; }
		for (const point of array(data.dataPoints)) {
			const attrs = array(point.attributes ?? []);
			if (attrs.length > 64 || point.flags === 1) { this.partial = true; continue; }
			const kind = attrs.find(a => a.key === (codex ? 'token_type' : 'type'))?.value;
			const type = kind && object(kind).stringValue;
			if (codex && type !== 'total') { continue; }
			if (claude && !cost && !['input', 'output', 'cacheRead', 'cacheCreation'].includes(String(type))) { this.partial = true; continue; }
			if (!codex && !claude && attrs.some(a => a.key === 'estimated' && object(a.value).boolValue === true)) { this.estimated = true; }
			const raw = codex ? point.sum : point.asDouble ?? point.asInt;
			const value = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw;
			if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1e12 || (!cost && !Number.isSafeInteger(value))) {
				this.partial = true; continue;
			}
			const start = nanos(point.startTimeUnixNano ?? '0');
			const end = nanos(point.timeUnixNano);
			if (end <= 0n || start > end) { this.partial = true; continue; }
			const key = createHash('sha256').update(JSON.stringify([metric.name, attrs.map(a => JSON.stringify([a.key, a.value])).sort()])).digest('hex');
			const old = this.series.get(key);
			if (!old && this.series.size >= 256) { this.partial = true; continue; }
			if (old && end <= old.end) {
				if (end < old.end || value !== old.value) { this.partial = true; }
				continue;
			}
			let increment = value;
			if (old) {
				if (old.mode !== mode) { this.partial = true; continue; }
				if (mode === 2 && old.start === start) {
					if (value < old.value) { this.partial = true; continue; }
					increment -= old.value;
				} else if (start < old.end && start !== 0n) { this.partial = true; continue; }
				// Disjoint delta intervals may have idle time between them. A gap alone does not establish loss.
			}
			this.series.set(key, { start, end, value, mode });
			if (cost) { this.cost = (this.cost ?? 0) + increment; }
			else { this.tokens = (this.tokens ?? 0) + increment; }
		}
	}

	row(): ITelemetryRow {
		return { ...(this.warning && { warning: this.warning }), agent: this.agent, host: this.host, observedAt: this.observedAt, source: 'otlp', confidence: 'reported',
			signals: [...this.signals], tokens: this.tokens, estimated: this.estimated, cost: this.cost, latency: this.latency, partial: this.partial };
	}
}

export function measureReview(tokens?: number, cost?: number) {
	// Reuse the local OTel accumulator. Only numeric usage crosses this boundary.
	const meter = new Measurements('review', 'orchestrator');
	const metric = (name: string, value: number) => ({ name, sum: { aggregationTemporality: 1,
		dataPoints: [{ asDouble: value, timeUnixNano: String(Date.now()) + '000000' }] } });
	const metrics = [];
	if (tokens !== undefined) { metrics.push(metric('sona.tokens', tokens)); }
	if (cost !== undefined) { metrics.push(metric('sona.review.cost', cost)); }
	meter.receive('metrics', { resourceMetrics: [{ scopeMetrics: [{ metrics }] }] });
	const row = meter.row();
	return { tokens: row.tokens, cost: row.cost };
}
