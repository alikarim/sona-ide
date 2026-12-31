// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import './media/peerText.css';
import { $, append } from '../../../../base/browser/dom.js';
import { lexer, Token, Tokenizer, Tokens } from '../../../../base/common/marked/marked.js';
import { IEmPart } from '../../../../platform/elasticMessage/common/elasticMessage.js';
import { plainText } from './elasticMessageModel.js';

// Reference definitions disappear into Marked's link lookup. Keep lines such
// as "[CI]: failing" in the message, including inside lists and quotations.
class PeerTokenizer extends Tokenizer {
	override def(): undefined { return undefined; }
}

/** Peer input supplies text, never element names, markup, URLs or styles. Keep
 * links, images and HTML visible as source, including their destinations. */
function write(parent: HTMLElement, tokens: readonly Token[], depth = 0): void {
	if (depth > 32) { throw new Error('Deeply nested Markdown'); }
	const children = (target: HTMLElement, token: { raw: string; tokens?: Token[] }) => {
		if (token.tokens) { write(target, token.tokens, depth + 1); }
		else { target.append(token.raw); }
	};
	for (const token of tokens) {
		switch (token.type) {
			case 'space': break;
			case 'paragraph':
				children(tokens.length === 1 ? parent : append(parent, $('p')), token);
				break;
			case 'heading':
				children(append(parent, $('h' + token.depth)), token);
				break;
			case 'blockquote': case 'strong': case 'em': case 'del':
				children(append(parent, $(token.type)), token);
				break;
			case 'br': case 'hr':
				append(parent, $(token.type));
				break;
			case 'code':
				append(parent, $('pre', undefined, $('code', undefined, token.text)));
				break;
			case 'codespan':
				// The inline lexer encodes HTML characters once. The DOM takes text.
				append(parent, $('code', undefined, token.text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&#39;', '\'').replaceAll('&amp;', '&')));
				break;
			case 'list': {
				const list = append(parent, $(token.ordered ? 'ol' : 'ul'));
				if (typeof token.start === 'number') { list.setAttribute('start', String(token.start)); }
				for (const item of token.items) {
					const li = append(list, $('li'));
					if (item.task) { li.append(item.checked ? '[x] ' : '[ ] '); }
					write(li, item.tokens, depth + 1);
				}
				break;
			}
			case 'table': {
				// GFM pads short rows to the header width. Bound the resulting DOM.
				if ((token.rows.length + 1) * token.header.length > 1024) { throw new Error('Large table'); }
				const table = append(parent, $('table'));
				const row = (group: HTMLElement, cells: Tokens.TableCell[], tag: 'td' | 'th') => {
					const tr = append(group, $('tr'));
					for (const cell of cells) { write(append(tr, $(tag)), cell.tokens, depth + 1); }
				};
				row(append(table, $('thead')), token.header, 'th');
				const body = append(table, $('tbody'));
				for (const cells of token.rows) { row(body, cells, 'td'); }
				break;
			}
			case 'text':
				children(parent, token);
				break;
			default:
				parent.append(token.raw);
		}
	}
}

/** Keep structured data, file paths and URL parts separate from Markdown. */
export function peerText(parts: readonly IEmPart[], raw: boolean): HTMLElement {
	const body = $('.peer-text', { dir: 'auto' });
	if (!raw) {
		try {
			for (const part of parts) {
				if (part.type === 'text') {
					const target = parts.length === 1 ? body : append(body, $('div'));
					write(target, lexer(part.text ?? '', { gfm: true, tokenizer: new PeerTokenizer() }));
				}
				else { append(body, $('div', undefined, plainText([part]))); }
			}
			return body;
		} catch {
			// Malformed or deeply nested content should still be readable.
		}
	}
	body.textContent = plainText(parts);
	return body;
}
