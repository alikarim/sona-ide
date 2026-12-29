// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
// The source-only CLI runs under Node's TypeScript loader. Limit remapping to
// the two shared helpers whose compiled imports use .js in the workbench.
import { registerHooks } from 'node:module';
const root = new URL('../src/vs/platform/elasticMessage/', import.meta.url).href;
const helpers = new Set(['node/gitSafety.js', 'common/sessionId.js'].map(path => root + path));
registerHooks({
	resolve(specifier, context, next) {
		if (context.parentURL?.startsWith(root) && specifier.startsWith('.') && helpers.has(new URL(specifier, context.parentURL).href)) {
			return next(specifier.slice(0, -3) + '.ts', context);
		}
		return next(specifier, context);
	}
});
