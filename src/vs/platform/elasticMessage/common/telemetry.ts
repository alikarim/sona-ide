// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
export interface ITelemetryLaunch {
	readonly endpoint: string;
	readonly token: string;
	readonly launch: string;
}

export interface ISubagentRow {
	readonly id: string;
	readonly parentAgent: string;
	readonly role?: string;
	readonly state: 'running' | 'completed' | 'failed' | 'unknown';
	readonly startedAt?: number;
	readonly endedAt?: number;
	readonly currentTool?: string;
	readonly source: 'otlp' | 'adapter';
	readonly confidence: 'reported' | 'inferred';
	readonly observedAt: number;
}

export interface IProviderWarning {
	readonly status: 'rate_limited' | 'auth_required' | 'access_denied';
	readonly observedAt: number;
	readonly resetsAt?: number;
	readonly source: 'otlp';
	readonly confidence: 'reported';
}

export interface ITelemetryRow {
	readonly warning?: IProviderWarning;
	readonly source: 'otlp';
	readonly confidence: 'reported';
	readonly agent: string;
	readonly host: string;
	readonly observedAt: number;
	readonly signals: readonly string[];
	readonly tokens?: number;
	readonly estimated?: boolean;
	readonly cost?: number;
	readonly latency?: number;
	readonly partial: boolean;
}

export interface ITelemetrySnapshot {
	readonly rows: readonly ITelemetryRow[];
	readonly listening: boolean;
	readonly storageError?: boolean;
}

export function telemetryLaunch(host: string, args: string[], launch?: ITelemetryLaunch) {
	const env: Record<string, string | null> = { SONA_OTLP_ENDPOINT: null, SONA_OTLP_TOKEN: null };
	if (!launch) { return env; }
	const { endpoint, token } = launch;
	if (host === 'model' || host === 'server') {
		return { ...env, SONA_OTLP_ENDPOINT: endpoint, SONA_OTLP_TOKEN: token };
	}
	// Use an environment credential, never a command-line flag. Override inherited per-signal routes.
	const headers = 'Authorization=Bearer ' + token;
	env.OTEL_EXPORTER_OTLP_HEADERS = headers;
	env.OTEL_EXPORTER_OTLP_ENDPOINT = endpoint;
	env.OTEL_EXPORTER_OTLP_PROTOCOL = 'http/json';
	// Codex rejects literal 'none' and its default span batch can exceed the receiver's body limit.
	env.OTEL_EXPORTER_OTLP_COMPRESSION = null;
	env.OTEL_BSP_MAX_EXPORT_BATCH_SIZE = '32';
	env.OTEL_LOG_USER_PROMPTS = '0';
	env.OTEL_LOG_ASSISTANT_RESPONSES = '0';
	env.OTEL_LOG_RAW_API_BODIES = '0';
	env.OTEL_LOG_MANAGED_SETTINGS = '0';
	env.OTEL_LOG_TOOL_DETAILS = '0';
	env.OTEL_LOG_TOOL_CONTENT = '0';
	env.BETA_TRACING_ENDPOINT = null;
	env.OTEL_METRIC_EXPORT_INTERVAL = '5000';
	env.OTEL_LOGS_EXPORT_INTERVAL = '5000';
	for (const signal of ['logs', 'metrics', 'traces']) {
		const prefix = 'OTEL_EXPORTER_OTLP_' + signal.toUpperCase();
		env[prefix + '_ENDPOINT'] = endpoint + '/v1/' + signal;
		env[prefix + '_PROTOCOL'] = 'http/json';
		env[prefix + '_HEADERS'] = headers;
		env[prefix + '_COMPRESSION'] = null;
	}
	if (host === 'claude') {
		env.CLAUDE_CODE_ENABLE_TELEMETRY = '1';
		env.CLAUDE_CODE_ENHANCED_TELEMETRY_BETA = '1';
		env.OTEL_METRICS_EXPORTER = env.OTEL_LOGS_EXPORTER = env.OTEL_TRACES_EXPORTER = 'otlp';
	} else if (host === 'codex') {
		if (!args.includes('--')) { args.push('--'); }
		args.push('-c', 'otel.log_user_prompt=false');
		for (const [key, signal] of [['exporter', 'logs'], ['metrics_exporter', 'metrics'], ['trace_exporter', 'traces']]) {
			args.push('-c', 'otel.' + key + '={otlp-http={endpoint="' + endpoint + '/v1/' + signal + '",protocol="json"}}');
		}
	}
	return env;
}
