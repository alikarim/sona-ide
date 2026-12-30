/*---------------------------------------------------------------------------------------------
 *  Part of Sona. This file does not come from Code - OSS.
 *  Copyright 2026 Ali Karim and contributors. Licensed under the Apache License 2.0, see sona/LICENSE.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { commandsOf, listProcesses, processTree } from '../../node/agentCommands.js';

suite('Commands of an agent', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	// As Claude Code and Codex looked on macOS
	const table = `
    1     0 ??       Ss     0.0   1000 25-01:00:00 /sbin/launchd
   10     1 ttys008  Ss+    0.0   1000    04:43:55 /Apps/Sona Two.app/bin/em
   11    10 ttys008  S+     7.5 400000    04:43:55 claude
   12    11 ttys008  S+     0.0   3000    04:43:54 node
   20    11 ??       Ss     0.0   3000       01:04 /bin/zsh
   21    20 ??       S      1.0  30000       01:04 /opt/bin/cargo
   22    21 ??       R     90.5 800000       00:18 /opt/bin/rustc
   23    20 ??       S      0.0   1000       01:04 tail
   30    11 ??       Z      0.0      0       00:11 (em)
   31    11 ??       Ss     0.0   2000       00:11 /Apps/Sona Two.app/bin/em
   40     1 ttys014  Ss+    0.0   3000    04:46:39 /Apps/Sona Two.app/bin/em
   41    40 ttys014  S+     0.1 300000    04:46:39 codex
   42    41 ttys014  S      0.0   9000    04:46:38 example-mcp
   43    41 ??       Ss    61.0 800000  2-00:06:50 /Library/Python.app/MacOS/Python
   44    41 ttys099  Ss     0.0   1000       00:09 -zsh
   45    41 ??       Ss     0.0   1000       00:07 server --token secret`;

	test('a shared scan distinguishes an absent launcher from an observed idle one', () => {
		const lookup = processTree(table);
		assert.deepStrictEqual(lookup(10), commandsOf(table, 10));
		assert.deepStrictEqual(lookup(40), commandsOf(table, 40));
		assert.deepStrictEqual(lookup(44), []);
		assert.strictEqual(lookup(30), undefined);
		assert.strictEqual(lookup(99), undefined);
	});

	test('names what an agent runs, with all below it, and not its helpers', () => {
		assert.deepStrictEqual(commandsOf(table, 10), [{ pid: 20, program: 'cargo', seconds: 64, cpu: 91.5, memory: 834000 * 1024 }]);
	});

	test('knows long times and shells, and leaves out arguments', () => {
		assert.deepStrictEqual(commandsOf(table, 40).map(({ program, seconds }) => [program, seconds]), [['Python', 2 * 86400 + 410], ['-zsh', 9], ['server', 7]]);
	});

	test('an agent that has ended runs nothing', () => {
		assert.deepStrictEqual(commandsOf(table, 99), []);
	});

	test('bounds cycles and tracks commands without a controlling terminal', () => {
		const cycle = '10 11 ?? S 0.0 100 00:01 em\n11 10 ?? S 1.0 20 00:01 cargo';
		assert.deepStrictEqual(commandsOf(cycle, 10).map(c => [c.pid, c.memory]), [[11, 20480]]);
		assert.deepStrictEqual(commandsOf(cycle.replaceAll('??', 'ttys008'), 10), []);
	});

	test('reads the processes of this computer', async function () {
		if (process.platform === 'win32') {
			this.skip();
		}
		assert.ok(new RegExp(`^\\s*${process.pid}\\s`, 'm').test(await listProcesses()));
	});
});
