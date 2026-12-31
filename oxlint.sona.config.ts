// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from 'oxlint';
import upstream from './oxlint.config.ts';

// Preserve upstream checks, including Microsoft's header on upstream files.
// Sona's two source directories use the long or short Apache notice.
const root = import.meta.dirname;
const files = globSync('src/vs/{platform,workbench/contrib}/elasticMessage/**/*.ts', { cwd: root });
const short: string[] = [];
const long: string[] = [];
for (const file of files) {
	(readFileSync(join(root, file), 'utf8').startsWith('//') ? short : long).push(file);
}

export default defineConfig({
	...upstream,
	overrides: [
		...upstream.overrides ?? [],
		{ files: short, rules: { 'header/header': ['error', 'line', [' Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.']] } },
		{ files: long, rules: { 'header/header': ['error', 'block', [
			'---------------------------------------------------------------------------------------------',
			' *  Part of Sona. This file does not come from Code - OSS.',
			' *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.',
			' *--------------------------------------------------------------------------------------------'
		], 2] } }
	]
});
