// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { route } from './route.mjs';
import { html, render, nothing } from 'lit-html';
import { live } from 'lit-html/directives/live.js';

const icon = name => html`<span class=${'codicon codicon-' + name} aria-hidden="true"></span>`;
const text = value => typeof value === 'string' ? value : JSON.stringify(value);
function message(row, api, state, index) {
	if (row.role === 'tool') {
		return html`<details class="tool-result"><summary>${icon('check')} Tool result</summary><pre>${row.content}</pre></details>`;
	}
	const assistant = row.role === 'assistant';
	const task = row.peer && /kind="task"/.test(row.content);
	return html`<article class=${row.peer ? 'peer' : row.role}>
		<div class="by">${icon(row.peer ? 'mail' : assistant ? 'hubot' : 'account')}
			${row.peer ? task ? 'EM task' : 'Elastic Message' : assistant ? state.name : 'You'}</div>
		${row.files?.map(name => html`<span class="file">${icon('file-text')} ${name}</span>`)}
		${row.content && assistant ? api.markdown(row.content, index) : html`<div class="plain">${row.content}</div>`}
		${row.direct ? html`<div class="plain">${icon(row.failed ? 'warning' : 'mail')} ${row.failed ? 'EM error' : 'EM accepted the ' + (row.kind === 'task' ? 'task' : row.kind === 'tell' ? 'update' : 'question') + ' for ' + row.direct} · ${row.receipt}</div>` : nothing}
		${row.tool_calls?.map(call => html`<details><summary>${icon('tools')} EM · ${call.function.name}</summary><pre>${text(call.function.arguments)}</pre></details>`)}
	</article>`;
}

export function draw(root, state, api) {
	const { busy, rows, context, tokens, draft, files, ended, connected } = state;
	const log = root.querySelector('.chat-log');
	const follow = !log || log.scrollHeight - log.clientHeight - log.scrollTop < 90 || state.scroll;
	state.scroll = false;
	const disabled = !connected || ended || busy || state.switching;
	const last = rows.findLastIndex(m => m.role === 'user');
	const canRetry = last >= 0 && !rows[last].peer && !rows[last].direct && !rows.slice(last).some(m => m.tool_calls || m.role === 'tool');
	const recipient = route(draft, api.agents());
	const verb = recipient?.kind === 'task' ? 'Assign to' : recipient?.kind === 'tell' ? 'Tell' : 'Ask';
	const warning = recipient && files.length ? 'Remove attachments before asking another agent.' : recipient?.error;
	const submit = () => {
		// Enter can arrive before the next scheduled render. Resolve the current draft again.
		const current = route(state.draft, api.agents());
		if (disabled || current?.error || (current && state.files.length)) { return; }
		if (current) { api.ask(current.name, current.question, current.confirm, current.kind); }
		else { api.send(); }
	};
	const ratio = context ? Math.min(100, Math.round(tokens * 100 / context)) : 0;
	const provider = state.server ? 'OpenAI-Compatible Server' : 'Local Model';
	render(html`
		<header>
			<div class="identity">${icon('hubot')} <strong>${state.name}</strong>
				<span class="status">${ended ? 'Ended' : !connected ? 'Connecting…' : busy ? 'Working' : 'Ready'}</span></div>
			<label title="Switch models. Each model keeps a separate history.">${icon(state.server ? 'cloud' : 'chip')}
				<select aria-label="Model" ?disabled=${disabled} @change=${e => api.switchModel(e.target.value)}>
					${state.models.map(m => html`<option .value=${m.id} .selected=${live(m.id === state.id)}>${m.label}</option>`)}
				</select>
			</label>
			<button title="Manage Models" aria-label="Manage Models" @click=${api.manage}>${icon('settings-gear')}</button>
		</header>
		<section class="chat-log" role="log" aria-label="Conversation">
			<div class="thread">
			${!rows.length && !ended ? html`<div class="intro">
				${icon(state.server ? 'cloud' : 'chip')}
				<h2>Chat with ${state.name}</h2>
				<p>${provider} · ${state.models.find(m => m.id === state.id)?.label ?? 'Connecting…'}</p>
				<p>Ask a question, attach a text file or coordinate with another agent through Elastic Message.</p>
			</div>` : nothing}
			${rows.map((row, i) => message(row, api, state, i))}
			${busy ? html`<article class="assistant live"><div class="by">${icon('loading codicon-modifier-spin')} ${state.name}</div>
				${state.partial ? api.markdown(state.partial) : 'Working…'}</article>` : nothing}
			${canRetry && !disabled ? html`<button class="retry" @click=${api.regenerate}>${icon('refresh')} Regenerate</button>` : nothing}
			</div>
		</section>
		<footer>
		${state.error ? html`<div class="error" role="alert">${state.error}</div>` : nothing}
		<div class="composer">
			${files.map((f, i) => html`<button class="file" title="Remove attachment" @click=${() => api.remove(i)}>${icon('file-text')} ${f.name} ${icon('close')}</button>`)}
			<textarea rows="3" aria-label="Message" placeholder="Message ${state.name}…" ?disabled=${ended}
				.value=${live(draft)} @input=${e => { state.draft = e.target.value; api.update(); }}
				@keydown=${e => {
					if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
					if (e.key === 'Escape' && busy) { e.preventDefault(); api.stop(); }
				}}></textarea>
			<div class="actions">
				<button aria-label="Attach text files" title="Attach text files" ?disabled=${disabled} @click=${api.attach}>${icon('attach')}</button>
				<label title="Allow EM tools on direct prompts. Incoming EM work always has tools."><input type="checkbox" .checked=${live(state.tools)} ?disabled=${disabled}
					@change=${e => { state.tools = e.target.checked; api.update(); }}> Model tools</label>
				<span class="usage" title="Last reported context usage, or an estimate when unavailable">
					${context ? html`<meter min="0" max="100" .value=${ratio}></meter> ${state.estimated ? '≈' : ''}${tokens.toLocaleString()} / ${context.toLocaleString()}` : nothing}
				</span>
				${busy ? html`<button class="primary" @click=${api.stop}>${icon('debug-stop')} Stop</button>`
					: html`<button class="primary" ?disabled=${disabled || !!warning || !draft.trim() && !files.length} @click=${submit}>${icon('send')} ${recipient?.name ? verb + ' ' + recipient.name : 'Send'}</button>`}
			</div>
		</div>
		<div class="hint">${warning || (recipient ? 'Direct EM message · Only the text goes to ' + recipient.name : state.server ? 'Messages and attachments go to the selected server.' : 'Enter to send · Shift+Enter for a new line · /ask, /tell, /task or @name')}</div>
		</footer>
	`, root);
	if (follow) { const el = root.querySelector('.chat-log'); el.scrollTop = el.scrollHeight; }
}
export function clear(root) { render(nothing, root); }
