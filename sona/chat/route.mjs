// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
// Resolve only a direct instruction in the composer. Model output and incoming EM text never enter here.
export function route(text, agents) {
	const raw = text.trim();
	const kind = /^\/(ask|tell|task)\b/i.exec(raw)?.[1].toLowerCase() ?? 'ask';
	const line = raw.replace(/^@/, '/ask ').replace(/^\/(tell|task)\b/i, '/ask');
	const command = /^\/ask(?:\s+@?([a-z][a-z0-9-]*)(?:\s+([\s\S]+))?)?$/i.exec(line);
	const natural = /^(?:(?:can|could|would) you |please )?ask @?([a-z][a-z0-9-]*)(?: (\d+))?(?: to ([\s\S]+)|\?)?$/i.exec(line);
	if (!command && !natural) {
		return /^\/ask/i.test(line) ? { error: 'Use /ask agent-name question' } : undefined;
	}
	if (command && !command[1]) { return { error: 'Use /ask agent-name question' }; }
	const target = command ? command[1].toLowerCase() : natural[1].toLowerCase() + (natural[2] ? '-' + natural[2] : '');
	const exact = agents.find(a => a.name === target);
	const matches = exact ? [exact] : agents.filter(a => a.host === target && a.state !== 'gone');
	if (!matches.length) {
		if (!command && !agents.some(a => a.host === target) && !/^(codex|claude|pi|agy|model|server)(-\d+)?$/.test(target)) { return; }
		return { error: 'No active ' + target + ' agent in this session. Start one in Agents.' };
	}
	if (matches.length > 1) { return { error: 'Choose a recipient with /ask followed by ' + matches.map(a => a.name).join(' or ') + ' and your question.' }; }
	const { name, state } = matches[0];
	if (state === 'gone') { return { error: name + ' is offline. Restart it in Agents.' }; }
	const question = (command ? command[2] : natural[3])?.trim();
	if (!question) { return { error: 'What should ' + name + ' do? Try /ask ' + name + ' Write a function that adds two numbers.' }; }
	if (question.length > 4000) { return { error: 'Keep the message within 4,000 characters.' }; }
	return { name, question, kind, confirm: kind !== 'ask' || !command || !exact };
}
