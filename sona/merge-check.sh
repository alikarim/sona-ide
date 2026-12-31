#!/bin/sh
# Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
set -eu
bin=$(cd -P "$(dirname "$0")" && pwd)
unset NODE_OPTIONS NODE_REPL_EXTERNAL_MODULE
if [ -x "$bin/../../../MacOS/Sona" ]; then
	export ELECTRON_RUN_AS_NODE=1
	exec "$bin/../../../MacOS/Sona" "$bin/check-merge.mjs" "$@"
fi
exec "$bin/../.tools/node/bin/node" "$bin/check-merge.mjs" "$@"
