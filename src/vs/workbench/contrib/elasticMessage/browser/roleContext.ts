// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.

/** Project blocks are written by the user. Never load prompts from the checkout. */
export const LONGEST_BRIEF = 12000;
export const PROJECT_TEMPLATE = '## project\n\n## stack\n\n## policies\n\n## checks\n';
const defaults = ['project', 'stack', 'policies', 'checks'];

export function projectBlocks(text: string): Map<string, string> {
	const blocks = new Map(defaults.map(key => [key, '']));
	const seen = new Set<string>();
	let key = '';
	for (const line of text.split(/\r?\n/)) {
		if (/^##(?:\s|$)/.test(line)) {
			key = line.slice(2).trim();
			if (!/^[a-z][a-z0-9_-]{0,39}$/.test(key)) { throw new Error('Use a short lowercase block name such as ## security.'); }
			if (seen.has(key)) { throw new Error('Duplicate block: ' + key); }
			seen.add(key);
			blocks.set(key, '');
		} else if (key) {
			blocks.set(key, blocks.get(key) + line + '\n');
		} else if (line.trim()) {
			throw new Error('Start with a block heading such as ## project.');
		}
	}
	return blocks;
}

/** A single pass keeps literal templates in the project text intact. */
export function expandRole(text: string, blocks: ReadonlyMap<string, string>): string {
	let length = 0;
	return text.replace(/\{\{([a-z][a-z0-9_-]*)\}\}/g, (_, key: string) => {
		const value = blocks.get(key);
		if (value === undefined) { throw new Error('Define {{' + key + '}} in Project Context or remove it from the role.'); }
		const block = value.trim();
		length += block.length;
		if (length > LONGEST_BRIEF) { throw new Error('Project blocks exceed 12,000 characters. Remove a block or shorten its content.'); }
		return block;
	}).trim();
}
