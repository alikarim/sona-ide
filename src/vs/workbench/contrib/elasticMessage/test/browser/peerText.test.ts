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

	test('structured parts stay literal even next to formatted text', () => {
		const parts = [{ type: 'text', text: '**Files**' }, { type: 'file', path: '**name**.md' }, { type: 'url', url: 'file:///tmp/path' }];
		const body = peerText(parts, false);
		assert.deepStrictEqual([...body.children].map(el => el.textContent), ['Files', 'File: **name**.md', 'Link: file:///tmp/path']);
		assert.deepStrictEqual([body.getElementsByTagName('strong').length, body.getElementsByTagName('a').length], [1, 0]);
	});
});
