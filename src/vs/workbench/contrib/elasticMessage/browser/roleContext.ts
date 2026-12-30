// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.

/** Project blocks are written by the user. Never load prompts from the checkout. */
export const LONGEST_BRIEF = 12000;
export const builtinBlocks = new Map([
	['project', { label: 'Project', hint: 'Describe the product, who uses it and the constraints agents should understand.' }],
	['stack', { label: 'Tech Stack', hint: 'List languages, frameworks, versions and tools used in this project.' }],
	['policies', { label: 'Policies', hint: 'Describe approvals, privacy rules and actions that require permission.' }],
	['checks', { label: 'Checks', hint: 'List the commands and acceptance checks agents should run before handing off work.' }],
]);

export const validBlockName = (key: string) => /^[a-z][a-z0-9_-]{0,39}$/.test(key);

export function serializeBlocks(blocks: ReadonlyMap<string, string>): string {
	const sections: string[] = [];
	for (const [key, value] of blocks) {
		if (!validBlockName(key)) { throw new Error('Invalid block name.'); }
		if (/^##(?:\s|$)/m.test(value)) { throw new Error('In {{' + key + '}}, use ### for subheadings. ## starts a separate block.'); }
		if (value.trim() || !builtinBlocks.has(key)) { sections.push('## ' + key + '\n' + value.trimEnd()); }
	}
	return sections.join('\n\n');
}

export function projectBlocks(text: string): Map<string, string> {
	const blocks = new Map([...builtinBlocks.keys()].map(key => [key, '']));
	const seen = new Set<string>();
	let key = '';
	for (const line of text.split(/\r?\n/)) {
		if (/^##(?:\s|$)/.test(line)) {
			key = line.slice(2).trim();
			if (!validBlockName(key)) { throw new Error('Use a short lowercase block name such as ## security.'); }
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
