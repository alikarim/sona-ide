// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { build } from '../build/node_modules/esbuild/lib/main.js';
import { chmod, copyFile, readFile, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const bin = resolve(process.argv[2] ?? 'bin');
const here = import.meta.dirname;
await build({
	entryPoints: [join(here, 'check-merge.mjs')], bundle: true, platform: 'node', format: 'esm',
	outfile: join(bin, 'check-merge.mjs'), target: 'es2023',
	// The bundled checker resolves the shared TS helpers at build time.
	plugins: [{ name: 'source-loader', setup(b) {
		b.onLoad({ filter: /\/git-modules\.mjs$/ }, () => ({ contents: '' }));
	} }]
});
await copyFile(join(here, 'merge-check.sh'), join(bin, 'merge-check'));
await chmod(join(bin, 'merge-check'), 0o755);
await copyFile(join(here, 'check-task.mjs'), join(bin, 'check-task.mjs'));
await copyFile(join(here, 'task-check.sh'), join(bin, 'task-check'));
await chmod(join(bin, 'task-check'), 0o755);
await copyFile(join(here, 'cli.mjs'), join(bin, 'cli.mjs'));
if (process.argv[2]) {
	// Keep the OS shell command installer and existing bin/code links working.
	const path = join(bin, 'code');
	const original = await readFile(path, 'utf8');
	const line = 'CLI="$CONTENTS/Resources/app/out/cli.js"';
	if (original.split(line).length !== 2) { throw new Error('Unrecognized desktop CLI launcher.'); }
	await writeFile(path, original.replace(line, line + '\ncase "$1" in pull|list) CLI="$CONTENTS/Resources/app/bin/cli.mjs" ;; esac'));
	await symlink('code', join(bin, 'sona'));
}
