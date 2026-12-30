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

export const validBlockLabel = (label: string) => label.trim().length > 0 && label.length <= 80 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(label);

export function suggestBlockKey(label: string): string {
	const slug = label.normalize('NFKD').replace(/\p{M}/gu, '').replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase()
		.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
	return (/^\d/.test(slug) ? 'block_' + slug : slug).slice(0, 40).replace(/_+$/, '');
}

export function serializeBlocks(blocks: ReadonlyMap<string, string>, labels?: ReadonlyMap<string, string>): string {
	const sections: string[] = [];
	for (const [key, value] of blocks) {
		if (!validBlockName(key)) { throw new Error('Invalid block name.'); }
		if (/^##(?:\s|$)/m.test(value)) { throw new Error('In {{' + key + '}}, use ### for subheadings. ## starts a separate block.'); }
		const label = labels?.get(key);
		if (label !== undefined && !validBlockLabel(label)) { throw new Error('Invalid instruction block name.'); }
		if (value.trim() || label || !builtinBlocks.has(key)) { sections.push('## ' + key + (label ? ' | ' + label.trim() : '') + '\n' + value.trimEnd()); }
	}
	return sections.join('\n\n');
}

export function projectBlocks(text: string): Map<string, string> {
	return parseContext(text).blocks;
}

export function parseContext(text: string) {
	const labels = new Map<string, string>();
	const blocks = new Map([...builtinBlocks.keys()].map(key => [key, '']));
	const seen = new Set<string>();
	let key = '';
	for (const line of text.split(/\r?\n/)) {
		if (/^##(?:\s|$)/.test(line)) {
			const heading = line.slice(2).trim();
			const separator = heading.indexOf(' | ');
			key = separator < 0 ? heading : heading.slice(0, separator);
			if (separator >= 0) {
				const label = heading.slice(separator + 3).trim();
				if (!validBlockLabel(label)) { throw new Error('Invalid instruction block name.'); }
				labels.set(key, label);
			}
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
	return { blocks, labels };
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
