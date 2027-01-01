// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { spawn } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';
import { once } from 'node:events';

// Arguments are literal. Only whitespace and matching quotes have syntax.
function split(command) {
	const args = [];
	let quote = '', token = '', started = false;
	for (const ch of command) {
		if (quote) {
			if (ch === quote) { quote = ''; } else { token += ch; }
		} else if (ch === '"' || ch === "'") {
			quote = ch;
			started = true;
		} else if (ch === ' ') {
			if (started) { args.push(token); }
			started = false;
			token = '';
		} else {
			started = true;
			token += ch;
		}
	}
	if (started) { args.push(token); }
	if (quote || !args[0]) { throw new Error('Enter a program and arguments with matching quotes.'); }
	return args;
}

async function main() {
	const [cwd, command] = process.argv.slice(2);
	if (!process.stdin.isTTY || cwd !== process.cwd() || !command || command.length > 1000 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(cwd + command)) {
		throw new Error('Check the terminal, command and working directory.');
	}
	const [program, ...args] = split(command);
	process.stdin.setRawMode(true);
	process.stdout.write('Working directory · ' + cwd + '\nCommand · ' + command + '\nPress Enter to run, or type anything to cancel. ');
	const [key] = await once(process.stdin, 'data');
	process.stdin.setRawMode(false);
	process.stdin.pause();
	if (key.length !== 1 || key[0] !== 13 && key[0] !== 10) {
		console.log('\nCancelled.');
		return;
	}
	const env = { ...process.env };
	delete env.ELECTRON_RUN_AS_NODE;
	console.log('\nRunning check…');
	const child = spawn(program, args, { cwd, env, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
	let output = '';
	for (const stream of [child.stdout, child.stderr]) {
		stream.setEncoding('utf8');
		stream.on('data', data => { if (output.length < 32000) { output += data.slice(0, 32000 - output.length); } });
	}
	const [code] = await once(child, 'close');
	if (code === null) { throw new Error('Check interrupted.'); }
	const clean = stripVTControlCharacters(output).replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\p{Cf}]/gu, '');
	console.log('Check exit ' + code + '\n' + (clean.length > 4000 ? clean.slice(0, 3998) + '\n…' : clean));
	process.exitCode = code;
}

main().catch(() => { console.error('\nNo result. Check the program, arguments and working directory.'); process.exitCode = 1; });
