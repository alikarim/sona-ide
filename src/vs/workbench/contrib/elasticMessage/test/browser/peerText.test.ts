// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { peerText } from '../../browser/peerText.js';

suite('Peer message formatting', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('builds headings, emphasis, lists, quotes, code and tables without changing source', () => {
		const text = [
			'## Review', '', '**Done** and *tested* with ~~old~~ `x < y && z`', '', '> Check this', '',
			'3. first', '4. second', '', '- [x] verified', '', '| File | Count |', '| --- | --- |', '| a.ts | 2 |',
			'', '```ts', 'if (x < y) { return "<button>"; }', '```',
		].join('\n');
		const parts = [{ type: 'text', text }];
		const formatted = peerText(parts, false);
		const raw = peerText(parts, true);
		const contents = (tag: string) => [...formatted.getElementsByTagName(tag)].map(child => child.textContent);
		assert.deepStrictEqual(['h2', 'strong', 'em', 'del', 'blockquote', 'li', 'th', 'td', 'code', 'input', 'button'].map(contents), [
			['Review'], ['Done'], ['tested'], ['old'], ['Check this'], ['first', 'second', '[x] verified'],
			['File', 'Count'], ['a.ts', '2'], ['x < y && z', 'if (x < y) { return "<button>"; }'], [], []
		]);
		assert.deepStrictEqual([raw.childElementCount, raw.textContent], [0, text]);
	});

	test('HTML, links, images, theme icons and commands stay literal and inert', () => {
		const examples = [
			'<b>plain</b>', '<script>alert(1)</script>', '<img src="https://example.invalid/test">', '<button>Approve</button>',
			'[Run](command:workbench.action.quit)', 'https://example.invalid/path', '![remote](https://example.invalid/icon.png)',
			'![local](file:///tmp/picture)', '![data](data:image/png;base64,AA)', '$(warning) Needs You', '<a href="command:open">click</a>',
			'text & <literal> with 1 < 2', '<video poster="https://example.invalid/sample"></video>',
		];
		for (const text of examples) {
			const body = peerText([{ type: 'text', text }], false);
			assert.deepStrictEqual([body.childElementCount, body.textContent], [0, text]);
		}
	});

	test('status lines and reference destinations stay visible inside a formatted report', () => {
		const text = [
			'## Checks', '', '[CI]: failing', '[CI]: blocked', '', '> [Tests]: skipped', '', '- [Lint]: pending',
			'', 'See [report][CI]', '', '[report]: https://example.invalid/results', '',
			'| Suite | Result |', '| --- | --- |', '| UI | ~~passed~~ |', '', '```', '[Build]: queued', '```'
		].join('\n');
		const parts = [{ type: 'text', text }];
		const body = peerText(parts, false);
		assert.ok(body.textContent.includes('[CI]: failing\n[CI]: blocked'));
		assert.ok(body.textContent.includes('See [report][CI]'));
		assert.ok(body.textContent.includes('[report]: https://example.invalid/results'));
		const first = (tag: string) => body.getElementsByTagName(tag)[0]?.textContent;
		assert.deepStrictEqual(['h2', 'blockquote', 'li', 'th', 'del', 'code', 'a'].map(first),
			['Checks', '[Tests]: skipped', '[Lint]: pending', 'Suite', 'passed', '[Build]: queued', undefined]);
		assert.strictEqual(peerText(parts, true).textContent, text);
	});

	test('a message consisting only of a definition-like status is readable', () => {
		for (const text of ['[status]: blocked', '[CI]: failing\n[Tests]: skipped', '[go]: command:open', '[note]: "results"']) {
			const body = peerText([{ type: 'text', text }], false);
			assert.deepStrictEqual([body.textContent, body.childElementCount], [text, 0]);
		}
	});

	test('structured parts stay literal even next to formatted text', () => {
		const parts = [{ type: 'text', text: '**Files**' }, { type: 'file', path: '**name**.md' }, { type: 'url', url: 'file:///tmp/path' }];
		const body = peerText(parts, false);
		assert.deepStrictEqual([...body.children].map(el => el.textContent), ['Files', 'File: **name**.md', 'Link: file:///tmp/path']);
		assert.deepStrictEqual([body.getElementsByTagName('strong').length, body.getElementsByTagName('a').length], [1, 0]);
	});
});
