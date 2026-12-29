// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
const require = createRequire(new URL('../build/package.json', import.meta.url));
const { sign } = require('@electron/osx-sign');
const app = resolve(process.argv[2]);
const identity = process.env.SONA_SIGN_IDENTITY;
if (!identity?.startsWith('Developer ID Application: ') ||
	!execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8' }).includes('"' + identity + '"')) {
	throw new Error('Choose a valid Developer ID Application certificate from the login keychain.');
}
const dir = resolve(import.meta.dirname, '../build/azure-pipelines/darwin');
await sign({
	app, identity, platform: 'darwin', type: 'distribution', preAutoEntitlements: false,
	optionsForFile(file) {
		const helper = file.match(/ Helper(?: \((GPU|Renderer|Plugin)\))?\.app(?:\/|$)/);
		const name = !helper ? 'app' : helper[1] ? 'helper-' + helper[1].toLowerCase() : 'helper';
		return { hardenedRuntime: true, entitlements: join(dir, name + '-entitlements.plist') };
	}
});
