// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { createHash } from 'crypto';
import { ITelemetryRow } from '../common/telemetry.js';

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

	private metric(metric: RecordValue) {
		const codex = this.host === 'codex';
		const claude = this.host === 'claude';
		const cost = claude && metric.name === 'claude_code.cost.usage';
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
				else if (mode === 1 && start > old.end && this.host !== 'model' && this.host !== 'server') { this.partial = true; }
			}
			this.series.set(key, { start, end, value, mode });
			if (cost) { this.cost = (this.cost ?? 0) + increment; }
			else { this.tokens = (this.tokens ?? 0) + increment; }
		}
	}

	row(): ITelemetryRow {
		return { agent: this.agent, host: this.host, observedAt: this.observedAt, source: 'otlp', confidence: 'reported',
			signals: [...this.signals], tokens: this.tokens, estimated: this.estimated, cost: this.cost, latency: this.latency, partial: this.partial };
	}
}
