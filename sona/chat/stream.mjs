// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { stream } from '@earendil-works/pi-ai/api/openai-completions';

export async function completion(config, messages, tools, signal, providerFetch, emit) {
	const { id, name, context, baseUrl, apiKey } = config;
	const model = {
		id, name, baseUrl, api: 'openai-completions', provider: 'model', reasoning: false, input: ['text'],
		contextWindow: context, maxTokens: Math.min(2048, Math.floor(context / 4)),
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		compat: { supportsStore: false, supportsDeveloperRole: false, maxTokensField: 'max_tokens' }
	};
	// Keep existing on-disk transcripts readable by the command-line adapter too.
	const names = new Map();
	const transcript = messages.map(({ role, content, tool_calls, tool_call_id }, timestamp) => {
		if (role === 'system') { return { role, content, timestamp, toolsAdded: tools.map(t => t.function) }; }
		if (role === 'user') { return { role, content, timestamp }; }
		const parts = content ? [{ type: 'text', text: content }] : [];
		if (role === 'tool') {
			return { role: 'toolResult', content: parts, toolCallId: tool_call_id, toolName: names.get(tool_call_id), isError: false, timestamp };
		}
		for (const call of tool_calls ?? []) {
			names.set(call.id, call.function.name);
			parts.push({ type: 'toolCall', id: call.id, name: call.function.name, arguments: JSON.parse(call.function.arguments) });
		}
		return { role, content: parts, timestamp, model: id, provider: model.provider, api: model.api, stopReason: tool_calls ? 'toolUse' : 'stop' };
	});
	const events = stream(model, { messages: transcript }, { apiKey, signal, maxTokens: model.maxTokens, maxRetries: 0, fetch: providerFetch });
	for await (const e of events) {
		if (e.type === 'text_delta') { emit({ type: 'delta', text: e.delta }); }
		if (e.type === 'error') { throw new Error(e.error.errorMessage || 'Generation stopped.'); }
		if (e.type === 'done') {
			const { content, usage } = e.message;
			if (usage?.totalTokens) { emit({ type: 'usage', tokens: usage.totalTokens }); }
			return {
				role: 'assistant', content: content.filter(c => c.type === 'text').map(c => c.text).join(''),
				tool_calls: content.filter(c => c.type === 'toolCall').map(c => ({
					id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.arguments) }
				}))
			};
		}
	}
	throw new Error('The model closed the stream without a final response.');
}
