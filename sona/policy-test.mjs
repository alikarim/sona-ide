// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
// Exercise the pinned addon with deterministic OS responses. No device settings change.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

test('policy snapshots, shared registration, changes while attaching and failed attachment', { skip: process.platform !== 'darwin' }, () => {
	const require = createRequire(import.meta.url);
	const addon = dirname(realpathSync(require.resolve('@vscode/policy-watcher')));
	const include = dirname(createRequire(join(addon, 'package.json')).resolve('node-addon-api'));
	const temp = mkdtempSync(join(tmpdir(), 'sona-policy-'));
	try {
		const shim = join(temp, 'fixture.hh');
		writeFileSync(shim, String.raw`
#include "PolicyWatcher.hh"
#undef Boolean
#include <unistd.h>
#include <cstdio>
static CFPropertyListRef Read(CFStringRef key, CFStringRef domain) {
  if (!access("empty", F_OK)) return nullptr;
  if (CFEqual(key, CFSTR("text"))) return CFRetain(domain);
  if (CFEqual(key, CFSTR("enabled"))) return CFRetain(kCFBooleanTrue);
  int value = !access("updated", F_OK) ? 42 : 7;
  return CFNumberCreate(nullptr, kCFNumberIntType, &value);
}
static bool Start(FSEventStreamRef) {
  auto file = fopen("starts", "a");
  fputs("1", file);
  fclose(file);
  while (access("release", F_OK)) usleep(1000);
  return access("fail", F_OK) != 0;
}
#define CFPreferencesCopyAppValue Read
#define CFPreferencesAppValueIsForced(key, app) true
// Capture the callback and the queue supplied to CoreServices, then
// deliver a change on that queue after the simulated registration.
static FSEventStreamCallback callback;
static dispatch_queue_t events;
#define FSEventStreamCreate(a,b,c,d,e,f,g) (callback = b, FSEventStreamCreate(a,b,c,d,e,f,g))
#define FSEventStreamSetDispatchQueue(s,q) (events = q, FSEventStreamSetDispatchQueue(s,q))
static bool StartAndNotify(FSEventStreamRef stream) {
  if (!Start(stream)) return false;
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0), ^{
    while (access("event", F_OK)) usleep(1000);
    dispatch_async(events, ^{
      char path[] = "/Library/Managed Preferences/";
      char *paths[] = { path };
      FSEventStreamEventFlags flags[] = { 0 };
      FSEventStreamEventId ids[] = { 1 };
      callback(stream, nullptr, 1, paths, flags, ids);
    });
  });
  return true;
}
#define FSEventStreamStart StartAndNotify
#define FSEventStreamStop(stream) ((void)0)
`);
		execFileSync('clang++', ['-std=c++20', '-fblocks', '-DMACOS', '-bundle', '-undefined', 'dynamic_lookup',
			'-framework', 'CoreServices', '-Isrc', '-I' + include, '-I' + join(dirname(process.execPath), '../include/node'),
			'-include', shim, 'src/main.cc', ...['PolicyWatcher', 'BooleanPolicy', 'StringPolicy', 'NumberPolicy', 'UnionPolicy'].map(n => 'src/macos/' + n + '.cc'),
			'-o', join(temp, 'fixture.node')], { cwd: addon, timeout: 60000 });
		writeFileSync(join(temp, 'run.cjs'), String.raw`
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { setTimeout: sleep } = require('node:timers/promises');
const watch = require('./fixture.node');
const touch = name => fs.writeFileSync(name, '');
async function until(predicate) {
	for (let i = 0; i < 500; ++i) { if (predicate()) return; await sleep(10); }
	throw new Error('missing policy update');
}
(async () => {
	const definitions = { text: { type: 'string' }, enabled: { type: 'boolean' }, limit: { type: 'number' }, choice: { type: ['number','string'] } };
	const received = [];
	let first = watch('first', definitions, row => received.push(row));
	await until(() => received.length && fs.existsSync('starts'));
	assert.deepEqual(received[0], { text: 'first', limit: 7, enabled: true, choice: 7 });
	let latest;
	for (let i = 0; i < 30; ++i) {
		const next = watch('replacement', definitions, row => latest = row);
		first.dispose();
		first = next;
	}
	const other = watch('second', definitions, row => received.push(row));
	await until(() => latest?.text === 'replacement' && received.at(-1).text === 'second');
	// The initial callback and replacement snapshots completed with Start still blocked.
	touch('updated');
	if (process.argv[2] === 'fail') touch('fail');
	if (process.argv[2] === 'close') { first.dispose(); other.dispose(); return; }
	touch('release');
	await until(() => latest.limit === 42 && received.at(-1).choice === 42);
	touch('empty');
	touch('event');
	await until(() => latest.limit === undefined && received.at(-1).text === undefined);
	assert.deepEqual(latest, { text: undefined, limit: undefined, enabled: undefined, choice: undefined });
	first.dispose(); other.dispose();
	await sleep(100);
	assert.equal(fs.readFileSync('starts','utf8'), '1');
})().catch(error => { console.error(error); process.exit(1); });
`);
		for (const mode of ['attach', 'fail', 'close']) {
			for (const name of ['starts', 'updated', 'release', 'fail', 'empty', 'event']) { rmSync(join(temp, name), { force: true }); }
			assert.doesNotThrow(() => execFileSync(process.execPath, ['run.cjs', mode], { cwd: temp, timeout: 12000, killSignal: 'SIGKILL' }));
		}
	} finally { rmSync(temp, { recursive: true, force: true }); }
});
