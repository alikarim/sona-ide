// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { build } from '../../build/node_modules/esbuild/lib/main.js';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
const out = resolve(process.argv[2] ?? 'bin');
const notices = new Map();
for (const [entry, platform, filename] of [['stream.mjs', 'node', 'model-stream.mjs'], ['view.mjs', 'browser', 'model-view.js']]) {
	const result = await build({ metafile: true, entryPoints: [resolve(import.meta.dirname, entry)], outfile: resolve(out, filename),
		bundle: true, format: 'esm', minify: true, platform, target: 'es2023', legalComments: 'eof',
		banner: platform === 'node' ? { js: "import { createRequire } from 'node:module';const require = createRequire(import.meta.url);" } : {} });
	for (const file of Object.keys(result.metafile.inputs)) {
		const pkg = file.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)/)?.[1];
		if (!pkg || notices.has(pkg)) { continue; }
		const { name, version, license } = JSON.parse(readFileSync(resolve(pkg, 'package.json'), 'utf8'));
		const files = readdirSync(pkg).filter(f => /^(license|notice|copying)(\.|$)/i.test(f));
		const texts = files.map(f => readFileSync(resolve(pkg, f), 'utf8'));
		// Both 1.12.0 tarballs omit the repository license. Recheck on upgrades.
		// https://github.com/earendil-works/pi/blob/145f6b3a1f9239e82e587ad60a17290227ae1b55/LICENSE
		if (!files.length && ['@earendil-works/pi-ai', '@earendil-works/pi-telemetry'].includes(name) && version === '1.12.0' && license === 'MIT') {
			texts.push(readFileSync(resolve(import.meta.dirname, 'pi-LICENSE.txt'), 'utf8'));
		}
		if (!texts.some(text => text.trim())) { throw new Error('Missing bundled notices for ' + name + '@' + version); }
		notices.set(pkg, [name + ' ' + version + ' (' + license + ')', ...texts].join('\n'));
	}
}
writeFileSync(resolve(out, 'model-notices.txt'), [...notices.values()].join('\n\n'));
