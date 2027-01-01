// Part of Sona. Starts, reloads, quits and reopens Sona with scripted agents; no model is used.
// Its parts do not depend on each other and run at the same time.
// usage: node sona/agents-test.mjs APP [PICTURES]    APP is Sona.app, or `dev` for the sources after `pnpm run transpile-client`
// macOS asks for the login password when a new build wants the keychain, and Sona waits for the answer. So a stand-in is used; KEYCHAIN=real uses the real one.
import { execFileSync, spawn } from 'child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { cpus, loadavg } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';
if (!process.env.PART) {
	const requested = (process.env.PARTS ?? '1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34').split(',');
	const run = part => new Promise(done => { let out = ''; const p = spawn(process.execPath, process.argv.slice(1), { env: { ...process.env, PART: part } }); p.stdout.on('data', d => out += d); p.stderr.on('data', d => out += d); p.on('close', code => { console.log(`part ${part}\n${out.trim()}`); done(code); }); });
	const foreground = ['23', '24', '29', '30', '33', '34'];
	const parts = await Promise.all(requested.filter(p => !foreground.includes(p)).map(run));
	// Keep visible operator terminal scenarios in the foreground.
	for (const part of foreground) { if (requested.includes(part)) { parts.push(await run(part)); } }
	process.exit(parts.every(code => code === 0) ? 0 : 1);
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..'), { chromium } = createRequire(join(root, 'package.json'))('playwright-core');
const dev = process.argv[2] === 'dev', app = dev ? join(root, '.build/electron/Sona.app') : resolve(process.argv[2]), pictures = process.argv[3], EM = process.env.EM ?? (dev ? join(root, 'bin/em') : join(app, 'Contents/Resources/app/bin/em'));
const H = realpathSync(mkdtempSync('/tmp/sona-t')), shop = join(H, 'shop'), home = join(H, 'em'); for (const d of ['shop', 'bin', 'data/User']) { mkdirSync(join(H, d), { recursive: true }); }
// Case 1 needs two 480px groups plus the sidebar, including after a reload.
// Cases 9 and 15 click Activity Bar buttons that overflow on short displays.
// Case 11 needs the review toolbar and feedback visible above the merge check terminal.
// Case 24 keeps the sidebar and the expanded conversation visible together.
const wide = process.env.GITHUB_ACTIONS === 'true' && ['1', '9', '11', '15', '24', '29', '30', '31', '32', '33', '34'].includes(process.env.PART);
writeFileSync(join(shop, 'README.md'), '# shop\n'); writeFileSync(join(H, 'data/User/settings.json'), JSON.stringify({ ...wide ? { 'window.zoomLevel': -3, 'window.newWindowDimensions': 'maximized' } : {}, 'files.simpleDialog.enable': process.env.PART === '15', 'window.dialogStyle': 'custom', 'window.menuStyle': 'custom' }));
// Stands in for Claude Code: notes how it was started, reports its conversation, then runs what the test writes into its file.
writeFileSync(join(H, 'bin/claude'), `#!/bin/sh
N=$(printf '%s ' "$@" | tr '\\n' ' ' | sed -n 's/.*You are \`\\([a-z0-9-]*\\)\`.*/\\1/p'); export S=$(printf '%s ' "$@" | tr -d "'" | sed -n 's/.*--home \\([^ ]*\\) hook.*/\\1/p' | head -1); echo "$N $1 $2" >> ${H}/starts; echo "$S" >> ${H}/homes; : > ${H}/$N.do
echo "{\\"session_id\\": \\"$2\\", \\"source\\": \\"startup\\"}" | ${EM} --home "$S" hook claude start; echo "scripted agent $N"
tail -n +1 -f ${H}/$N.do | while read -r l; do eval "$l"; done
`); chmodSync(join(H, 'bin/claude'), 0o755);
const sleep = ms => new Promise(r => setTimeout(r, ms)), until = async (what, f, s = 30) => { for (let i = 0; i < s * 5; i++) { try { const v = await f(); if (v) { return v; } } catch { } await sleep(200); } throw new Error(`not seen: ${what}`); };
// Each session has a folder of its own; the last one that an agent started in, unless another is named.
const sessions = () => readFileSync(join(H, 'homes'), 'utf8').trim().split('\n'), status = (session = sessions().at(-1)) => JSON.parse(execFileSync(EM, ['--home', session, 'status', '--all', '--json'], { encoding: 'utf8' })), agent = (n, session) => status(session).agents.find(a => a.name === n), starts = () => readFileSync(join(H, 'starts'), 'utf8').trim().split('\n');
const act = (n, command) => appendFileSync(join(H, `${n}.do`), command + '\n'), hook = (n, e) => act(n, `echo '{}' | ${EM} --home "$S" hook claude ${e} > /dev/null`);
const tool = (n, name, args) => act(n, `printf '%s\\n' '${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })}' | ${EM} --home "$S" mcp > /dev/null`);
// As the Dock or Cmd+Q asks. A second SIGTERM would kill Electron without a question.
const quit = () => execFileSync('osascript', ['-l', 'JavaScript', '-e', `ObjC.import('AppKit'); $.NSRunningApplication.runningApplicationWithProcessIdentifier(${sona.pid}).terminate`]);
let sona, launch, browser, page, checks = 0; const ok = (what, v) => { if (!v) { throw new Error(`wrong: ${what}`); } checks++; console.log(`ok  ${what}`); };
async function open(shows, folders = [shop]) {
	const env = { ...process.env, PATH: `${join(H, 'bin')}:${process.env.PATH}`, EM_HOME: home, VSCODE_CLI: '1', ...dev ? { NODE_ENV: 'development', VSCODE_DEV: '1' } : {} }; delete env.ELECTRON_RUN_AS_NODE;
	const activePort = join(H, 'data', 'DevToolsActivePort');
	launch = (...folder) => {
		rmSync(activePort, { force: true });
		return spawn(join(app, 'Contents/MacOS/Sona'), [...dev ? [root] : [], '--user-data-dir', join(H, 'data'), '--shared-data-dir', join(H, 'shared'), '--extensions-dir', join(H, 'ext'), '--remote-debugging-port=0', '--disable-workspace-trust', ...process.env.KEYCHAIN === 'real' ? [] : ['--use-mock-keychain'], '--skip-welcome', ...folder], { env, stdio: 'ignore' });
	};
	sona = launch(...folders);
	browser = await until('the debugging port', () => chromium.connectOverCDP('http://127.0.0.1:' + readFileSync(activePort, 'utf8').split('\n')[0])); await window(shows);
}
// The sources, which load thousands of files one by one, take half a minute on a busy computer.
const window = async (shows = '.elastic-message-view:visible') => { const from = Date.now(); page = await until('the window', () => browser.contexts()[0].pages().find(p => p.url().includes('workbench'))); await page.locator(shows).first().waitFor({ timeout: 150000 }); const s = (Date.now() - from) / 1000; if (s > 20) { console.log(`slow: ${s.toFixed(0)} s until the window was there, at a load of ${loadavg()[0].toFixed(0)} on ${cpus().length} processors`); } };
const command = async name => { await page.keyboard.press('F1'); await page.waitForSelector('.quick-input-widget input'); await page.keyboard.type(name); await page.waitForSelector(`.quick-input-list .monaco-list-row.focused:has-text("${name}")`, { timeout: 15000 }); await page.keyboard.press('Enter'); };
const navigate = async (section, pageName) => {
	await page.locator('.part.activitybar .action-label[aria-label^="' + section + '"]').first().click();
	const primary = { Project: 'Project Context', Design: 'Specs', Plan: 'Plan and merge requests', Automation: 'Events and Orchestrator' }[section];
	const bar = page.locator('.sona-section:visible').filter({ has: page.getByText(primary, { exact: true }) }).first();
	await bar.locator('[aria-pressed="true"]').filter({ hasText: primary }).waitFor();
	if (primary !== pageName) { await bar.getByText(pageName, { exact: true }).click(); }
};
const picture = async n => pictures && page.screenshot({ path: join(pictures, `${n}.png`) });
const row = (section, text) => page.locator(`.pane:has(.pane-header[aria-label^="${section}"]) .elastic-message-view .monaco-list-row:has-text("${text}")`);
const listed = () => page.locator('.pane:has(.pane-header[aria-label^="Agents"]) .elastic-message-view .monaco-list-row .em-label').allInnerTexts();
const choose = async text => { await command('Agents: Continue Session'); const item = page.locator(`.quick-input-list .monaco-list-row:has-text("${text}")`).first(); await item.waitFor({ timeout: 15000 }); await item.click(); };
/** Opens the project again, which begins a new session, and goes on with the last one. */
async function reopen() { await open(); await sleep(1000); await choose('Architect'); }
async function start(name, tasksFrom, role) {
	await command('Agents: Start Agent'); const form = page.locator('.sona-start-agent'); await form.waitFor(); if (!tasksFrom) { await picture('1-form'); }
	if (role) { await form.locator('select[aria-label="Role"]').selectOption(role); }
	await form.locator('input[type=text], .monaco-inputbox input').first().fill(name); if (tasksFrom) { await form.locator(`.other:has-text("${tasksFrom}") span`).last().click(); await picture('2-tasks'); }
	await form.locator('.monaco-button:has-text("Start Agent")').click(); const id = name.toLowerCase().replaceAll(' ', '-');
	await until(`${name} rests`, () => agent(id)?.state === 'idle'); await row('Agents', name).waitFor();
}
// On a busy computer Electron can take minutes to exit (README, "Quitting"), so this waits long and says how long it was.
const ended = async () => {
	const from = Date.now(), sample = setTimeout(() => process.env.SAMPLES && spawn('sample', [String(sona.pid), '2', '-file', join(process.env.SAMPLES, `quit-${sona.pid}.txt`)], { stdio: 'ignore' }), 10000);
	await until('the end of Sona', () => sona.exitCode !== null || sona.signalCode, 300); clearTimeout(sample);
	const s = (Date.now() - from) / 1000; if (s > 5) { console.log(`slow: ${s.toFixed(0)} s until Sona had ended, at a load of ${loadavg()[0].toFixed(0)} on ${cpus().length} processors`); }
};
const both = () => until('both again', () => ['architect', 'reviewer'].every(n => agent(n).state === 'idle'), 60);
const twoTerminals = () => until('two terminals', async () => await page.locator('.editor-group-container .terminal-wrapper').count() === 2);
async function giveTask(text = 'Review the parser.') {
	tool('architect', 'task', { to: 'reviewer', text }); await until('the task', () => status().requests[0]); hook('reviewer', 'stop'); await until('it works', () => agent('reviewer').state === 'working'); tool('reviewer', 'answer', { id: status().requests[0].id, outcome: 'accepted', text: 'Starting.' });
	await until('accepted', () => status().requests[0].state === 'accepted'); await sleep(1500);
}
async function startingAndReopening() {
	await open();
	if (wide) { console.log('CI editor width:', await page.locator('.part.editor').first().evaluate(el => el.clientWidth)); }
	ok('an empty window offers all agents', await page.locator('.sona-welcome .card').count() === 6); await start('Architect'); await start('Reviewer', 'Architect');
	ok('two agents run, each with its first conversation', starts().length === 2 && starts().every(l => l.includes(' --session-id ')));
	await twoTerminals(); ok('their terminals stand side by side', await page.locator('.editor-group-container').count() === 2);
	await giveTask(); ok('the one who may give tasks gave one', true); ok('what they do is recorded, though nobody has opened the Monitor', readFileSync(join(sessions().at(-1), 'activity.jsonl'), 'utf8').includes('"working"')); await picture('3-running');
	const pids = ['architect', 'reviewer'].map(n => agent(n).pid);
	await row('Agents', 'Architect').click(); await until('its terminal', async () => await page.locator('.editor-group-container.active .tab.active:has-text("architect")').count()); ok('a click on an agent shows its terminal', true);

	await command('Developer: Reload Window'); await sleep(3000); await window(); await until('terminals again', async () => await page.locator('.editor-group-container .terminal-wrapper').count() === 2);
	ok('a reload keeps the same programs', ['architect', 'reviewer'].every((n, i) => agent(n).pid === pids[i]) && starts().length === 2);
	await command('Agents: Monitor');
	await page.locator('.monitor-tabs button:text-is("Processes")').click();
	await until('restored terminal observations', async () => {
		const lines = await page.locator('.sona-live .terminal-activity').allInnerTexts();
		return ['Architect', 'Reviewer'].every((name, i) => lines.some(line => line.includes(name + ' · PID ' + pids[i])));
	});
	ok('Monitor reattaches both terminals after window reload', true);
	await row('Agents', 'Reviewer').click(); await until('its terminal', async () => await page.locator('.editor-group-container.active .tab.active:has-text("reviewer")').count()); ok('and still knows which terminal is whose', true);

	await sleep(1500); quit(); await page.waitForSelector('.monaco-dialog-box:has-text("reviewer is still working")', { timeout: 10000 }); await picture('4-quit'); await page.click('.monaco-dialog-box .monaco-button:has-text("Cancel")'); await sleep(1500);
	ok('quitting asks while an agent works, and can be cancelled', sona.exitCode === null && agent('reviewer').pid === pids[1]);
	quit(); await page.click('.monaco-dialog-box .monaco-button:has-text("Interrupt")'); await ended(); await until('both gone', () => ['architect', 'reviewer'].every(n => agent(n).state === 'gone')); ok('then the agents end with it', true);
	ok('a task that had begun is not repeated on its own', status().requests[0].state === 'uncertain');

	const first = starts(), old = sessions()[0]; await open(); await sleep(3000); ok('a project that is opened again begins with a new session', starts().length === 2 && (await listed()).length === 0 && await page.locator('.sona-welcome .card').count() === 6 && await row('Needs You', 'Review').count() === 0 && await page.locator('.tab').count() === 0);
	await choose('Architect, Reviewer'); await both(); const again = starts().slice(2);
	ok('continuing the earlier one continues both conversations', sessions().every(s => s === old) && again.length === 2 && first.every(l => again.includes(l.replace('--session-id', '--resume'))));
	await twoTerminals(); await sleep(2000); await picture('5-again'); ok('side by side', await page.locator('.editor-group-container').count() === 2);
	ok('and the person is asked about it', await row('Needs You', 'Review the parser.').count() === 1 && await row('Open Requests', 'Review').count() === 0 && !(await row('Agents', 'Reviewer').innerText()).includes('Open Request') && await page.locator('.statusbar-item:has-text("Needs You: 1")').count() === 1);
	ok('the sidebar shows the agents again', await page.locator('.elastic-message-view').first().isVisible());

	await page.keyboard.press('Meta+Shift+E'); await page.waitForSelector('.explorer-folders-view'); await sleep(1500); quit(); await ended();
	await open('.explorer-folders-view'); await sleep(4000);
	ok('a sidebar left on the files opens on the files', await page.locator('.explorer-folders-view').isVisible() && await page.locator('.elastic-message-view:visible').count() === 0);

}
async function conversationsAndSizes() {
	await open(); await start('Architect'); await start('Reviewer', 'Architect'); await twoTerminals(); await giveTask('Review the parser. **Check inputs** <b>plain</b>'); quit(); await page.click('.monaco-dialog-box .monaco-button:has-text("Interrupt")'); await ended(); await reopen(); await both(); await twoTerminals(); await sleep(2000);
	await command('Focus on Conversations View');
	await page.click('.statusbar-item:has-text("Needs You")');
	await page.locator('.part.panel .decision:visible').waitFor();
	ok('status opens the decision and keeps Agents visible', await row('Conversations', 'Review the parser.').isVisible());
	await row('Conversations', 'Review the parser.').click(); await page.locator('.part.panel .elastic-message-page .message').first().waitFor();
	ok('a conversation opens below, and both terminals stay', await page.locator('.part.editor .terminal-wrapper:visible').count() === 2 && await page.locator('.part.panel .elastic-message-page .message').count() === 4); await picture('6-conversation'); // the task, that it was accepted, and what the engine told each of them
	const panel = page.locator('.part.panel .elastic-message-page:visible');
	await panel.locator('.message .text strong:text-is("Check inputs")').waitFor();
	const toggle = panel.getByRole('button', { name: 'Raw text', exact: true });
	await toggle.click();
	ok('Conversation can show source without interpreting HTML', (await panel.locator('.message').first().innerText()).includes('**Check inputs** <b>plain</b>') && !await panel.locator('.message .text :is(strong,b)').count());
	await toggle.click();
	// For some milliseconds after the command palette closes, upstream still gives it the Enter key; nobody types that fast.
	await page.click('.part.panel [aria-label^="Hide Panel"]'); await command('Focus on Conversations View'); await page.locator('.pane:has(.pane-header[aria-label^="Conversations"]) .monaco-list:focus').waitFor(); await sleep(300); await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); await page.locator('.part.panel .elastic-message-page .message:visible').first().waitFor({ timeout: 8000 }); ok('the keyboard opens it too', true);
	await row('Needs You', 'Review the parser.').click(); await page.locator('.part.panel .decision:visible').waitFor(); ok('a decision too', await page.locator('.part.editor .terminal-wrapper:visible').count() === 2); await picture('7-decision');
	ok('retrying an interrupted task calls for a check before more work', (await page.locator('.part.panel .decision:visible').innerText()).includes('Ask Reviewer to check what changed and continue only if needed.'));
	await toggle.click();
	// Interrupted, the agent is asked to look; what it says belongs to the decision, and the command names it.
	tool('reviewer', 'answer', { id: status().requests[0].id, outcome: 'unclear', text: 'Looked at the parser; nothing shows it. **Unclear**' }); await page.locator('.decision .found:has-text("Reviewer looked and cannot tell: Looked at the parser; nothing shows it.")').waitFor({ timeout: 15000 }); ok('what the agent found is shown', status().requests[0].findings_total === 1); await picture('7b-found');
	ok('a new finding keeps Raw text selected for the interrupted task', await toggle.getAttribute('aria-pressed') === 'true' && (await panel.locator('.decision .text').innerText()).includes('**Check inputs**') && (await panel.locator('.decision .found').innerText()).includes('**Unclear**'));
	await toggle.click();
	ok('Needs You formats both message and finding', await panel.locator('.decision .text strong').count() === 1 && await panel.locator('.decision .found strong').count() === 1);
	await toggle.click();
	ok('raw decision retains peer text and operator controls', (await panel.locator('.found').innerText()).includes('**Unclear**') && !await panel.locator('.decision .text b').count());
	await page.getByRole('button', { name: 'Copy Close Command' }).click(); await until('copied', () => page.locator('.decision .monaco-button:has-text("Copied")').count()); ok('they name what was shown', (await page.locator('.monaco-aria-container').innerText()).includes(`close -- ${status().requests[0].id} 1 1`)); ok('its commands are copied and not run', status().requests[0].state === 'uncertain');
	// As the person does it: in a terminal, without `em` in the PATH.
	const copied = (await page.locator('.monaco-aria-container').innerText()).match(/Copied: (\S.*? close -- msg_\S+ 1 1)/)[1]; execFileSync('script', ['-q', '/dev/null', '/bin/sh', '-c', copied], { env: { PATH: '/usr/bin:/bin', HOME: H }, stdio: ['ignore', 'pipe', 'pipe'] });
	await row('Needs You', 'Review the parser.').waitFor({ state: 'detached', timeout: 15000 }); ok('pasted into a terminal, it closes the task', status().requests[0].state === 'cancelled');

	// An editor in front makes the window ask for its terminals earlier; upstream then opened shells in their places.
	await row('Agents', 'Architect').click(); await page.keyboard.press('Meta+p'); await page.waitForSelector('.quick-input-widget input'); await page.keyboard.type('README.md'); await page.waitForSelector('.quick-input-list .monaco-list-row.focused:has-text("README.md")'); await page.keyboard.press('Enter'); await page.waitForSelector('.tab.active:has-text("README.md")'); await sleep(1500);
	const count = starts().length; quit(); await ended(); await reopen(); await both(); await sleep(2000);
	ok('both continue also behind an open file', starts().length === count + 2 && starts().slice(count).every(l => l.includes(' --resume ')) && await page.locator('.tab:has-text("zsh")').count() === 0);
	await page.locator('.tab:has-text("README.md")').click(); await page.locator('.tab.active:has-text("README.md") .tab-actions a').click(); const size = (w, h) => page.evaluate(([w, h]) => window.resizeTo(w, h), [w, h]);
	const terminals = () => page.locator('.part.editor .terminal-wrapper:visible').count(), show = (n, count) => until(n, async () => await terminals() === count);
	await size(1440, 900); await show('two terminals', 2); await size(1000, 700); await sleep(1000);
	const widths = await page.locator('.part.editor .editor-group-container').evaluateAll(all => all.map(e => e.clientWidth)); ok('a smaller one shares its room', widths.length === 2 && Math.abs(widths[0] - widths[1]) < 5 && widths[0] >= 300); await size(800, 600); await show('one terminal', 1); await row('Agents', 'Architect').click(); await sleep(800); const chosen = await page.locator('.part.editor .tab.active:visible').innerText();
	await row('Agents', 'Reviewer').click(); await sleep(800); ok('a narrow window shows one terminal, that of the chosen agent', await terminals() === 1 && chosen.includes('Architect') && (await page.locator('.part.editor .tab.active:visible').innerText()).includes('Reviewer')); await picture('8-narrow');
	const before = starts().length; quit(); await ended(); await reopen(); await until('both a last time', () => starts().length === before + 2 && ['architect', 'reviewer'].every(n => agent(n).state === 'idle'), 60);
	ok('in a narrow window both continue as tabs', await terminals() === 1 && await page.locator('.part.editor .tab:has-text("Architect"), .part.editor .tab:has-text("Reviewer")').count() === 2);
}
async function projectsAndRemoving() {
	const agents = () => page.locator('.pane:has(.pane-header[aria-label^="Agents"]) .elastic-message-view .monaco-list-row .em-label').allInnerTexts(), listed = (what, names) => until(what, async () => (await agents()).sort().join() === names.join());
	const running = n => page.locator(`.statusbar-item:has-text("${n} Running")`).waitFor({ timeout: 10000 });
	await open(); await start('Architect'); await start('Reviewer', 'Architect'); const own = sessions()[0]; tool('architect', 'tell', { to: 'reviewer', text: 'About the shop.' }); await row('Conversations', 'About the shop.').waitFor();
	// A second window, on another project
	const farm = join(H, 'farm'), first = page; mkdirSync(farm); launch(farm); page = await until('a second window', () => browser.contexts()[0].pages().find(p => p !== first && p.url().includes('workbench'))); const second = page; await page.locator('.elastic-message-view:visible').first().waitFor({ timeout: 40000 }); await running(0);
	ok('a window of another project shows no agents of the first', (await agents()).length === 0 && await row('Conversations', 'About').count() === 0); await start('Farmer'); await running(1);
	ok('it shows its own', (await agents()).join() === 'Farmer'); await picture('9-second'); page = first; await page.bringToFront(); await sleep(2500); ok('and the first window does not', (await agents()).sort().join() === 'Architect,Reviewer'); await running(2);

	// One that runs is stopped, after a question; one that has ended goes at once.
	const remove = async name => { await row('Agents', name).hover(); await row('Agents', name).locator('.em-actions .action-label').click(); }, pid = agent('reviewer', own).pid;
	await remove('Reviewer'); await page.waitForSelector('.monaco-dialog-box:has-text("Stop and remove Reviewer?")', { timeout: 10000 }); await picture('10-remove'); await page.click('.monaco-dialog-box .monaco-button:has-text("Cancel")'); await sleep(1500); ok('removing a running agent asks, and can be cancelled', agent('reviewer', own).pid === pid && (await agents()).length === 2);
	await remove('Reviewer'); await page.click('.monaco-dialog-box .monaco-button:has-text("Stop & Remove")'); await listed('one agent', ['Architect']); ok('it ends, its terminal closes and it leaves the list', agent('reviewer', own).state === 'gone' && await page.locator('.tab:has-text("Reviewer")').count() === 0); await picture('11-removed');
	process.kill(agent('architect', own).pid); await until('it has ended', async () => (await row('Agents', 'Architect').innerText()).includes('Not Running')); await row('Agents', 'Architect').click({ button: 'right' }); await page.locator('.monaco-menu .action-label:has-text("Remove")').click(); await listed('no agent', []); ok('one that has ended goes by right-clicking, without a question', true);
	await command('Developer: Reload Window'); await sleep(3000); page = await until('the window again', () => browser.contexts()[0].pages().find(p => p !== second && p.url().includes('workbench'))); await page.locator('.elastic-message-view:visible').first().waitFor({ timeout: 40000 }); await running(0); await sleep(1500); ok('both stay away after a reload', (await agents()).length === 0 && sessions().some(s => agent('farmer', s)?.state === 'idle'));
	const count = starts().length; await start('Reviewer'); ok('started again it is back, with its conversation', (await agents()).join() === 'Reviewer' && starts().at(-1).includes(' --resume ') && starts().length === count + 1);
}
// The same project in two windows, with other agents in each
async function twoSessionsOfOneProject() {
	const windows = () => browser.contexts()[0].pages().filter(p => p.url().includes('workbench'));
	await open(); await start('Architect'); await start('Reviewer', 'Architect'); tool('architect', 'tell', { to: 'reviewer', text: 'Only for the first.' }); await row('Conversations', 'Only for the first.').waitFor(); const first = page, one = sessions().at(-1);
	await command('Agents: New Session'); page = await until('a second window', () => windows().find(p => p !== first)); await page.locator('.elastic-message-view:visible').first().waitFor({ timeout: 40000 }); await sleep(3000);
	ok('a new session opens the same project in a second window', await page.locator('.sona-welcome .card').count() === 6 && (await page.title()).includes('shop')); ok('it begins empty', (await listed()).length === 0 && await row('Conversations', 'Only').count() === 0); await picture('12-new-session');
	await start('Tester'); await start('Writer'); const two = sessions().at(-1), names = s => status(s).agents.map(a => a.name).sort().join();
	ok('each has its own agents', one !== two && names(one) === 'architect,reviewer' && names(two) === 'tester,writer' && (await listed()).sort().join() === 'Tester,Writer');
	act('tester', `echo '${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'tell', arguments: { to: 'architect', text: 'Hello?' } } })}' | ${EM} --home "$S" mcp > ${H}/answer`); await until('an answer', () => readFileSync(join(H, 'answer'), 'utf8').includes('no participant `architect`')); ok('an agent cannot write to one of the other session', true);
	tool('tester', 'tell', { to: 'writer', text: 'Only for the second.' }); await row('Conversations', 'Only for the second.').waitFor(); const second = page; page = first; await page.bringToFront(); await sleep(2000);
	ok('the first window has not changed', (await listed()).sort().join() === 'Architect,Reviewer' && await row('Conversations', 'second').count() === 0 && await row('Conversations', 'Only for the first.').count() === 1); await picture('13-first-session');
	await command('Agents: Continue Session'); await page.locator('.quick-input-list .monaco-list-row:has-text("Tester, Writer"):has-text("open in another window")').waitFor({ timeout: 15000 }); ok('the other session is named as open', await page.locator('.quick-input-list .codicon-trash').count() === 0); await page.keyboard.press('Escape');

	// The second window closes; its session can be continued from the first, which keeps its own.
	page = second; await page.bringToFront(); await page.keyboard.press('Meta+Shift+w').catch(e => { if (!e.message.includes('has been closed')) { throw e; } }); await until('one window', () => windows().length === 1); await until('its agents have ended', () => status(two).agents.every(a => a.state === 'gone')); page = first; await page.bringToFront(); const count = starts().length; await sleep(1500);
	await choose('Tester, Writer'); page = await until('its window again', () => windows().find(p => p !== first)); await page.locator('.elastic-message-view:visible').first().waitFor({ timeout: 40000 }); await until('both go on', () => ['tester', 'writer'].every(n => agent(n, two)?.state === 'idle'), 60);
	ok('continued in a window of its own', starts().length === count + 2 && starts().slice(count).every(l => l.includes(' --resume ')) && sessions().slice(count).every(s => s === two) && ['architect', 'reviewer'].every(n => agent(n, one).state === 'idle')); await row('Conversations', 'Only for the second.').waitFor(); await picture('14-continued');

	// Started without a project, it opens none; both sessions are offered, and one is deleted.
	quit(); await ended(); await open('.sona-welcome', []); await sleep(2000); ok('without a project it begins empty', windows().length === 1 && await page.locator('.sona-welcome .card').count() === 1 && starts().length === count + 2); await picture('15-no-project');
	await command('Agents: Continue Session'); const item = page.locator('.quick-input-list .monaco-list-row:has-text("Architect, Reviewer")'); await item.waitFor({ timeout: 15000 }); await picture('16-choose'); await item.hover(); await item.locator('.codicon-trash').click(); await page.click('.monaco-dialog-box .monaco-button:has-text("Delete")'); await until('it is gone', () => !existsSync(one)); ok('a session can be deleted, and the other stays', existsSync(join(two, 'em.db')) && existsSync(join(shop, 'README.md')));
	await page.locator('.quick-input-list .monaco-list-row:has-text("Tester, Writer")').click(); await sleep(3000); page = await until('the window', () => windows()[0]); await until('both go on again', () => ['tester', 'writer'].every(n => agent(n, two)?.state === 'idle'), 60); await until('they are listed', async () => (await listed()).sort().join() === 'Tester,Writer'); ok('the other one continues from there', starts().length === count + 4);
}
// What an agent is there for: it is told at the start, when it changes, and once if it stops before. Takes 100 seconds, because that is how long it may rest.
async function orchestrator() {
	const paired = process.env.PART === '30';
	const calls = [];
	const server = createServer(async (req, res) => {
		let body = '';
		for await (const chunk of req) { body += chunk; }
		calls.push(JSON.parse(body));
		const suggestion = process.env.PART === '22' ? { decisions: 'Review grammar', blockers: 'Waiting for examples', actions: 'Propose T1' } : calls.length < 3 ? { action: 'assign', task: 1, agent: 'architect', summary: 'Ready to specify the grammar.' } :
			{ action: 'ask', agent: 'architect', topic: 'environment', summary: 'Check the environment.' };
		res.writeHead(200, { 'Content-Type': 'application/json' });
		res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(suggestion) } }], usage: { total_tokens: 123, cost_usd: 0.002 } }));
	});
	await new Promise(done => server.listen(0, '127.0.0.1', done));
	try {
		mkdirSync(join(home, 'inference'), { recursive: true });
		writeFileSync(join(home, 'inference/settings.json'), JSON.stringify({ folder: '', context: 8192, cacheMiB: 0, slots: 1, idleMinutes: 5, budgetGiB: 1, temperature: 0, prompt: '',
			endpoints: [{ model: 'scripted', url: 'http://127.0.0.1:' + server.address().port + '/v1', keyEnv: '' }] }));
		await open();
		await start('Architect');
		await start('Reviewer');
		const session = sessions()[0];
		if (paired) {
			await command('Agents: Direct Messaging Access');
			const input = page.locator('.quick-input-widget input:visible').first();
			await until('participant prompt', async () => await input.inputValue() === 'sona', 8);
			await input.press('Enter');
			await page.locator('.quick-input-list .monaco-list-row:visible').filter({ hasText: 'Connect as sona' }).first().click();
			await operatorReply(session, 'allow pair_', 'yes');
		}
		const read = () => JSON.parse(readFileSync(join(session, 'sona.json'), 'utf8'));
		const assigned = () => read().agents.find(a => a.name === 'architect').work?.planTask;
		await command('Agents: Plan');
		const plan = page.locator('.sona-plan:visible');
		const click = (root, name) => root.getByRole('button', { name, exact: true }).click({ timeout: 8000 });
		await click(plan, '+ Add task');
		await plan.getByLabel('Objective', { exact: true }).fill('Specify the grammar');
		await plan.getByLabel('Reached when').fill('Empty input is covered');
		await plan.getByLabel('Owner').selectOption('architect');
		await click(plan, 'Save task');
		await plan.locator('article[data-task="1"]').waitFor();
		await command('Agents: Project Context');
		await click(page.locator('.sona-project-context:visible'), 'Orchestrator');
		const view = page.locator('.sona-events');
		await view.getByLabel('Review mode', { exact: true }).waitFor({ timeout: 8000 });
		ok('Project Context opens Orchestrator settings', true);
		await click(view, 'Cancel');
		const confirm = name => page.locator('.monaco-dialog-box .monaco-button:has-text("' + name + '")').click({ timeout: 8000 });
		const configure = async mode => {
			await click(view, 'Orchestrator');
			await view.getByLabel('Review mode', { exact: true }).selectOption(mode);
			await view.getByLabel('Review model').selectOption({ index: 1 }, { timeout: 8000 });
			await view.getByLabel('API maximum USD per million tokens').fill('1');
			await click(view, 'Save Orchestrator');
			await confirm('Allow reviews');
			await view.getByText(mode === 'ask' ? 'Orchestrator · Ask & Investigate' : 'Orchestrator · Observe', { exact: true }).waitFor({ timeout: 8000 });
		};
		const rule = async (name, dry) => {
			await click(view, 'New Rule');
			await view.getByLabel('Rule name').fill(name);
			await view.getByLabel('When', { exact: true }).selectOption('interval');
			await view.getByLabel('Action', { exact: true }).selectOption('orchestrator_cycle');
			if (!dry) { await view.getByLabel(/Log Only/).uncheck(); }
			await click(view, 'Save Rule');
			const item = view.locator('.entry').filter({ has: view.page().getByText(name, { exact: true }) }).first();
			await click(item, 'Run Now');
		};
		await configure('observe');
		if (process.env.PART === '22') { await start('Tester'); }
		// Broker idle alone doesn't establish that the first process sample is available.
		await command('Agents: Monitor');
		await page.getByText('No commands observed for five seconds or longer.', { exact: true }).waitFor({ timeout: 30000 });
		if (process.env.PART === '22') {
			await command('Agents: Meetings');
			const panel = page.locator('.sona-meetings:visible');
			await click(panel, 'New Meeting');
			ok('meetings have no simulation setting', !await panel.getByLabel(/Preview only|Log Only/).count());
			await panel.getByLabel('Meeting name').fill('Grammar sync');
			await panel.getByLabel('Agenda').fill('Review dependencies');
			await panel.getByLabel('Send as').selectOption('reviewer');
			await click(panel, 'Select all');
			await panel.getByLabel('Rounds').selectOption('2');
			await panel.getByLabel('Facilitator').selectOption('orchestrator');
			await panel.getByLabel('Schedule', { exact: true }).selectOption('once');
			await panel.getByRole('button', { name: 'Schedule Meeting' }).waitFor();
			await panel.getByLabel('Schedule', { exact: true }).selectOption('manual');
			await click(panel, 'Start Now');
			ok('invitations await confirmation', !calls.length && !status().requests.length);
			await confirm('Send Invitations');
			await sleep(2000);
			await until('two questions', () => status().requests.length === 2);
			for (const q of status().requests) {
				ok('one check-in from reviewer to ' + q.to, q.from === 'reviewer' && q.kind === 'ask');
				hook(q.to, 'tool');
				tool(q.to, 'answer', { id: q.id, outcome: 'reply', text: 'Private reply ' + q.to });
				hook(q.to, 'stop');
			}
			await panel.getByLabel('Follow-up attendee').waitFor({ timeout: 15000 });
			ok('metered tool-free minutes', calls.length === 1 && !calls[0].tools && JSON.stringify(calls[0]).includes('Private reply'));
			await until('attendees idle', () => ['architect', 'tester'].every(n => agent(n).state === 'idle'));
			await panel.getByLabel('Blockers', { exact: true }).fill('Human draft');
			await panel.getByLabel('Decision for architect').fill('Review empty input.');
			await panel.getByLabel('Follow-up attendee').selectOption('architect');
			await panel.getByPlaceholder('Conflict or dependency').fill('Which examples?');
			await click(panel, 'Ask round two');
			await until('single dependency question', () => status().requests.length === 3);
			const q = status().requests.find(r => r.state !== 'answered');
			ok('targeted second round', q.to === 'architect');
			hook('architect', 'tool');
			tool('architect', 'answer', { id: q.id, outcome: 'reply', text: 'Empty input.' });
			hook('architect', 'stop');
			await panel.getByLabel('Decision for architect').waitFor({ timeout: 15000 });
			ok('round cap', calls.length === 2 && !await panel.getByText('Ask round two').count());
			ok('round two preserves human edits and scoped decisions', await panel.getByLabel('Blockers', { exact: true }).inputValue() === 'Human draft' && await panel.getByLabel('Decision for architect').inputValue() === 'Review empty input.');
			await until('architect idle', () => agent('architect').state === 'idle');
			await picture('meeting-minutes');
			await click(panel, 'Save minutes and adjourn');
			await panel.getByText(/Round 2 · Ended/).waitFor({ timeout: 12000 });
			const minutes = await until('saved minutes', () => {
				const row = JSON.parse(readFileSync(join(session, 'meetings.jsonl'), 'utf8'));
				return row.stage === 'Ended' && row;
			});
			ok('minutes exclude raw replies and preserve scoped decisions', minutes.decisions === 'Review grammar' && minutes.blockers === 'Human draft' && !minutes.unsaved && !JSON.stringify(minutes).includes('Private reply') && minutes.seats.every(s => s.notice === 'Adjourned' && !!s.decision === (s.name === 'architect')));
			ok('no assignment mutation', !assigned());
			return;
		}
		await command('Agents: Events');
		await rule('Dry', true);
		await view.getByText('Log Only · Would review').waitFor();
		ok('dry runs spend no tokens', !calls.length);
		await rule('First', false);
		await view.getByText('Ready to specify the grammar.', { exact: true }).waitFor({ timeout: 12000 });
		ok('observe has no tools and cannot apply a proposal', !calls[0].tools && !assigned() && !await view.getByText('Review and approve').count());
		ok('review receives plan and criteria', JSON.stringify(calls[0]).includes('Empty input is covered'));
		await configure('ask');
		await rule('Second', false);
		await view.getByText('Proposed action · architect').waitFor({ timeout: 12000 });
		ok('proposal leaves the assignment untouched', !assigned());
		await picture('orchestrator-proposal');
		await click(view, 'Review and approve');
		await confirm('Apply');
		await until('assignment', () => assigned() === 1);
		ok('approval assigns the planned objective', readFileSync(join(session, 'briefs/architect'), 'utf8').includes('Specify the grammar'));
		await rule('Third', false);
		await view.getByLabel('Send question as').selectOption(paired ? '@sona' : 'reviewer', { timeout: 12000 });
		ok('no question before approval', !status().requests.length);
		await click(view, 'Review and approve');
		await confirm('Send question');
		await until('question', () => status().requests.length === 1);
		await view.getByText(/architect · 1\/2 questions/).waitFor({ timeout: 5000 });
		ok('per-agent question budget is visible', true);
		const question = status().requests[0];
		ok('question is bound to approved participants and topic', question.from === (paired ? 'sona' : 'reviewer') && question.to === 'architect' && question.kind === 'ask');
		await view.getByText(/Verify by/).waitFor({ timeout: 5000 });
		hook('architect', 'tool');
		await sleep(1500);
		ok('activity alone does not verify a reply', !await view.getByText(/Verified · reply/).count());
		tool('architect', 'answer', { id: question.id, outcome: 'reply', text: 'No blocker.' });
		await view.getByText(/Verified · reply received/).waitFor({ timeout: 12000 });
		ok('EM reply verified and usage accumulated', (await view.innerText()).includes('369 / 50,000 tokens'));
		ok('delta includes assignment change', calls[2].messages[1].content.includes('changesSinceReview') && calls[2].messages[1].content.includes('Assigned'));
		await picture('orchestrator-history');
	} finally { server.closeAllConnections(); server.close(); }
}

async function eventRules() {
	await open();
	await command('Agents: Start Agent');
	const form = page.locator('.sona-start-agent');
	await form.locator('.monaco-inputbox input').first().fill('Architect');
	await form.locator('input[aria-label="Objective"]').fill('Parse prices.');
	await form.locator('.monaco-button:has-text("Start Agent")').click();
	await until('it rests', () => agent('architect')?.state === 'idle');
	const home = sessions()[0];
	const participants = await new Promise((resolve, reject) => {
		const socket = createConnection(join(home, 'broker.sock'));
		let data = '';
		socket.on('error', reject).setTimeout(5000, () => socket.destroy(new Error('Reach query timed out')));
		socket.on('data', chunk => {
			data += chunk;
			if (data.includes('\n')) { socket.destroy(); resolve(JSON.parse(data).result); }
		});
		socket.write(JSON.stringify({ v: 'em/0.3', id: 1, method: 'participants.list', params: { include_reach: true } }) + '\n');
	});
	ok('the first agent registers a session-local route', participants[0]?.reach?.via === 'sona' && participants[0].reach.target === home.split('/').at(-1) + '/architect');
	await command('Agents: Events');
	const view = page.locator('.sona-events');
	const click = name => view.getByRole('button', { name, exact: true }).click();
	await click('New Rule');
	await view.getByLabel('Rule name').fill('Check progress');
	await view.getByLabel('When', { exact: true }).selectOption('interval');
	await view.getByLabel('Agent or plan task').selectOption('architect');
	await view.getByLabel('Action', { exact: true }).selectOption('instruct_agent');
	await view.locator('textarea').fill('Check {{objective}} for {{agent}}');
	await navigate('Automation', 'Meetings');
	await navigate('Automation', 'Events and Orchestrator');
	await view.getByLabel('Rule name').waitFor();
	ok('automation restores the rule text, trigger and target', await view.locator('textarea').inputValue() === 'Check {{objective}} for {{agent}}' && await view.getByLabel('When', { exact: true }).inputValue() === 'interval' && await view.getByLabel('Agent or plan task').inputValue() === 'architect');
	ok('rules start in Log Only', await view.getByLabel(/Log Only/).isChecked());
	await picture('events');
	await click('Save Rule');
	await sleep(6000);
	await click('Run Now');
	await view.getByText('Log Only · Would instruct').waitFor();
	const file = join(sessions()[0], 'briefs/architect.now');
	ok('dry run writes no instruction', !existsSync(file));
	await click('Edit');
	await view.getByLabel(/Log Only/).uncheck();
	await click('Save Rule');
	await page.locator('.monaco-dialog-box .monaco-button:has-text("Enable")').click();
	await click('Run Now');
	await until('the instruction is published', () => existsSync(file), 7);
	ok('scheduled text is scoped to the assigned objective', readFileSync(file, 'utf8') === 'Check Parse prices. for architect');
	await click('Run Now');
	await view.getByText('Skipped · Cooldown').waitFor();
	ok('cooldown also guards manual runs', true);
	await click('Pause');
	ok('paused rules cannot run', await view.getByRole('button', { name: 'Run Now' }).isDisabled());
	await click('Resume');
	await until('audit persisted', () => readFileSync(join(sessions()[0], 'events.jsonl'), 'utf8').includes('Cooldown'));
	ok('event history excludes instructions', !readFileSync(join(sessions()[0], 'events.jsonl'), 'utf8').includes('Parse prices.'));
	await picture('event-log');
	const summary = view.locator('.details:has(strong)');
	ok('pause and resume preserve the queued run', (await summary.innerText()).includes('1/2'));
	await click('Edit');
	await view.getByLabel(/Reset run count/).check();
	await click('Save Rule');
	await page.locator('.monaco-dialog-box .monaco-button:has-text("Enable")').click();
	await view.getByText('Run count reset').waitFor();
	ok('explicit reset restores the budget', (await summary.innerText()).includes('0/2'));
	await click('Run Now');
	await until('cooldown survives a reset', async () => await view.getByText('Skipped · Cooldown').count() === 2);
	ok('reset keeps cooldown', (await summary.innerText()).includes('0/2'));
	await click('Delete');
	await page.locator('.monaco-dialog-box .monaco-button:has-text("Delete")').click();
	await view.getByText(/No rules yet/).waitFor();
	ok('delete removes the rule', true);
}

async function goals() {
	const read = f => existsSync(f) ? readFileSync(f, 'utf8') : '', field = (form, label) => form.locator(`input[aria-label="${label}"]`), dialog = page => page.locator('.sona-start-agent'), role = form => form.locator('select[aria-label="Role"]');
	await open(); await command('Agents: Start Agent'); let form = dialog(page); await form.waitFor(); await form.locator('.monaco-inputbox input').first().fill('Tester');
	await field(form, 'Goal of This Session').fill('Ship the shop.'); await role(form).selectOption('Tester'); await field(form, 'Objective').fill('Parse prices.'); await field(form, 'Reached When').fill('npm test passes'); await form.locator('.other:has-text("Remind It Once") span').last().click(); await picture('17-goal'); await form.locator('.monaco-inputbox input').first().fill('Architect');
	await form.locator('.monaco-button:has-text("Start Agent")').click(); await until('it rests', () => agent('architect')?.state === 'idle'); await row('Agents', 'Architect').waitFor(); const s = sessions()[0], told = read(join(s, 'run/architect.txt'));
	ok('an agent is told its goal from the top down', ['Ship the shop.', 'Your role: Tester', '- Do not weaken a test', 'Parse prices.', 'npm test passes'].every((x, i, all) => told.includes(x) && (!i || told.indexOf(all[i - 1]) < told.indexOf(x)))); ok('its objective stands in the list', (await row('Agents', 'Architect').innerText()).includes('Parse prices.'));
	await command('Agents: Start Agent'); form = dialog(page); await form.waitFor(); ok('the next one has the goal of the session, and nothing else', await field(form, 'Goal of This Session').inputValue() === 'Ship the shop.' && await field(form, 'Objective').inputValue() === ''); await form.locator('.monaco-inputbox input').first().fill('Reviewer'); await form.locator('.monaco-button:has-text("Start Agent")').click(); await until('it rests', () => agent('reviewer')?.state === 'idle');
	// It works, then rests with a waiter, as Claude Code does.
	act('architect', `echo '{}' | ${EM} --home "$S" hook claude prompt; sleep 3; echo '{}' | ${EM} --home "$S" hook claude stop; (echo '{}' | ${EM} --home "$S" hook claude wait 2> ${H}/woken) &`); await sleep(60000); ok('for a minute nothing happens', !read(join(H, 'woken')) && !(await row('Agents', 'Architect').innerText()).includes('Goal Open'));
	await until('it is woken', () => read(join(H, 'woken')).includes('your objective is still open'), 45); ok('it is reminded, and works', agent('architect').state === 'working' && !existsSync(join(s, 'briefs/architect.now'))); ok('the one without an objective is left alone', !(await row('Agents', 'Reviewer').innerText()).includes('Goal Open') && !existsSync(join(s, 'briefs/reviewer.now')));
	const menu = async (name, item) => { await row('Agents', name).click({ button: 'right' }); await page.locator(`.monaco-menu .action-label:text-is("${item}")`).click(); };
	await menu('Architect', 'Goal...'); form = dialog(page); await form.waitFor(); await field(form, 'Objective').fill('Parse dates.'); await field(form, 'Goal of This Session').fill('Ship it in May.'); await picture('18-change'); await form.locator('.monaco-button:has-text("Save")').click(); await row('Agents', 'Parse dates.').waitFor();
	for (const n of ['architect', 'reviewer']) { act(n, `echo '{}' | ${EM} --home "$S" hook claude tool > ${H}/${n}.told`); } await until('both are told', () => ['architect', 'reviewer'].every(n => read(join(H, `${n}.told`)).includes('Ship it in May.')), 10); ok('a change is told with the next step, to each its own part', read(join(H, 'architect.told')).includes('Parse dates.') && !read(join(H, 'reviewer.told')).includes('Parse dates.'));
	for (const n of ['architect', 'reviewer']) { hook(n, 'stop'); } await until('both rest', () => ['architect', 'reviewer'].every(n => agent(n).state === 'idle')); await menu('Architect', 'Goal Reached'); await row('Agents', 'Reached: Parse dates.').waitFor(); ok('the person says that it is reached', !read(join(s, 'briefs/architect')).includes('Parse dates.')); await picture('19-reached');
	// Sona looks once a second. Before it has seen that they rest, it asks whether to interrupt them, and waits for the answer.
	for (const n of ['Architect', 'Reviewer']) { await row('Agents', n).filter({ hasText: 'Idle' }).waitFor(); }
	const count = starts().length; quit(); await ended(); await reopen(); await until('both again', () => starts().length === count + 2 && ['architect', 'reviewer'].every(n => agent(n).state === 'idle'), 60); await row('Agents', 'Reached: Parse dates.').waitFor(); ok('the goals are still there after quitting', read(join(s, 'run/reviewer.txt')).includes('Ship it in May.'));
}
// Chosen from a list, changed for one agent or, on a page, for all that get it later.
async function roles() {
	const file = join(home, 'roles.json'), own = () => existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')).roles : [], shown = p => page.locator(`.sona-roles ${p}`), item = name => shown(`.item:has(.name:text-is("${name}"))`), field = label => shown(`[aria-label="${label}"]:is(input, textarea)`), button = name => shown(`.monaco-button:text-is("${name}")`);
	const form = () => page.locator('.sona-start-agent'), choice = () => form().locator('select[aria-label="Role"]'), text = () => form().locator('textarea'), told = n => readFileSync(join(sessions()[0], `run/${n}.txt`), 'utf8');
	await open(); await navigate('Project', 'Roles'); await item('Architect').waitFor(); ok('fifteen standard roles', await shown('.item').count() === 15); ok('nothing is written before a change', !existsSync(file));
	await shown('input[type=search]').fill('Reviewer');
	ok('role search narrows the list', await shown('.item').count() === 2);
	await shown('input[type=search]').fill('');
	await item('Reviewer').click(); await until('its text', async () => (await field('Instructions').inputValue()).includes('Do not change files')); await picture('20-roles'); await field('Instructions').click(); await page.keyboard.press('Meta+ArrowDown'); await page.keyboard.press('Enter'); await page.keyboard.type('- Answer in Azerbaijani.');
	await item('Reviewer (changed)').waitFor(); await until('it is saved', () => own()[0]?.instructions.endsWith('- Answer in Azerbaijani.')); ok('what is typed is saved by itself, and the cursor stays', await field('Instructions').evaluate(e => e === e.ownerDocument.activeElement));
	await button('New Role').click(); await until('a new one', async () => await field('Name').inputValue() === 'New Role'); await field('Name').fill('Tester'); await shown('.hint.problem').waitFor(); await sleep(1000); ok('a name that is taken is not saved', own().at(-1).name === 'New Role');
	await navigate('Project', 'Project Context');
	await navigate('Project', 'Roles');
	await until('invalid role restored', async () => await field('Name').inputValue() === 'Tester');
	ok('unsaved role kept without overwriting its template', own().at(-1).name === 'New Role');
	await field('Name').click(); // Wait for the restored input to be visible and stable before replacing the invalid draft.
	await field('Name').fill('Release Manager'); await field('What It Is For').fill('Prepares a release'); await field('Instructions').fill('- Check the version twice.'); await item('Release Manager').waitFor(); await until('all of it', () => own().at(-1).instructions === '- Check the version twice.');
	await button('Copy').click(); await item('Release Manager Copy').waitFor(); await until('the copy', async () => await field('Name').inputValue() === 'Release Manager Copy'); await button('Delete').click(); await page.locator('.monaco-dialog-box .monaco-button:text-is("Delete")').click(); await until('it is gone', async () => await item('Release Manager Copy').count() === 0); ok('a role is copied and deleted', own().length === 2);
	await item('Release Manager').click();
	await until('selected role', async () => await field('Name').inputValue() === 'Release Manager');
	await button('Project Context').click();
	const context = page.locator('.sona-project-context:visible');
	const block = name => context.locator('.item').filter({ hasText: name });
	const edit = context.locator('textarea');
	const navContext = () => navigate('Project', 'Project Context');
	await context.waitFor();
	ok('Project Context is a separate editor', await page.locator('.tab.active:has-text("Project Context")').count() === 1);
	await block('Policies').click();
	await edit.fill('Do not publish.');
	await block('Tech Stack').click();
	await edit.fill('TypeScript');
	await context.getByText('New Block…', { exact: true }).click();
	const key = page.locator('.quick-input-widget input:visible').first();
	await key.fill('Best Practices'); await key.press('Enter');
	await until('suggested key', async () => await key.inputValue() === 'best_practices');
	await key.press('Enter');
	await block('{{best_practices}}').waitFor();
	const description = context.getByLabel('Placeholder description', { exact: true });
	const hint = 'Use for release reviews before publishing a tag.';
	await description.fill(hint);
	await edit.fill('Check the tag.');
	await picture('24-placeholder-description');
	const actions = name => context.getByRole('button', { name: 'More actions for ' + name, exact: true });
	const menuItem = name => page.locator('.monaco-menu .action-label').filter({ hasText: name }).first();
	await actions('Best Practices').click();
	await menuItem('Rename').waitFor();
	await picture('20-block-menu');
	await menuItem('Rename').click();
	await key.fill('Release Practices'); await key.press('Enter');
	await actions('Release Practices').waitFor();
	ok('rename keeps placeholder and instructions', await block('Release Practices').innerText().then(t => t.includes('{{best_practices}}')) && await edit.inputValue() === 'Check the tag.');
	await actions('Release Practices').click();
	await menuItem('Change Placeholder').click();
	await key.fill('stack'); await key.press('Enter');
	await page.getByText('This placeholder is already in use.', { exact: true }).first().waitFor();
	await key.fill('release'); await key.press('Enter');
	await page.locator('.monaco-dialog-box .monaco-button:has-text("Change Placeholder")').click();
	await block('{{release}}').waitFor();
	ok('description follows display name and placeholder changes', await description.inputValue() === hint);
	ok('changing a placeholder keeps its instructions', await edit.inputValue() === 'Check the tag.');
	await actions('Policies').click();
	await menuItem('Copy Placeholder').waitFor();
	ok('built-in keys are protected', await menuItem('Change Placeholder').count() === 0 && await menuItem('Delete Block').count() === 0);
	await page.keyboard.press('Escape');
	await context.getByText('New Block…', { exact: true }).click();
	await key.fill('Temporary'); await key.press('Enter');
	await until('temporary key', async () => await key.inputValue() === 'temporary');
	await key.press('Enter');
	await actions('Temporary').click();
	await menuItem('Delete Block').click();
	await page.locator('.monaco-dialog-box .monaco-button:has-text("Delete")').click();
	await actions('Temporary').waitFor({ state: 'detached' });
	await block('{{release}}').click();
	ok('deleting a custom block preserves other instructions', await edit.inputValue() === 'Check the tag.');
	await context.getByText('Roles', { exact: true }).click();
	await item('Release Manager').waitFor();
	await navContext(); await context.waitFor();
	ok('unsaved custom instructions survive a tab switch', await edit.inputValue() === 'Check the tag.');
	await block('Policies').click();
	ok('switching blocks preserves edits', await edit.inputValue() === 'Do not publish.');
	await picture('20-project-context');
	await context.getByText('Save Context', { exact: true }).click();
	await until('context persisted', () => readFileSync(join(home, 'role-context.json'), 'utf8').includes('Check the tag.'));
	await context.getByText('Roles', { exact: true }).click();
	await shown('.role-tokens button:text-is("{{release}}")').waitFor();
	ok('Roles shows the placeholder description', await shown('.role-tokens button:text-is("{{release}}")').getAttribute('title') === hint);
	await navContext(); await actions('Release Practices').waitFor();
	await block('{{release}}').click();
	ok('saved description reopens with the block', await description.inputValue() === hint);
	ok('saved display name and key reload together', (await block('Release Practices').innerText()).includes('{{release}}'));
	await context.getByText('Roles', { exact: true }).click();
	await shown('.role-tokens button:text-is("{{release}}")').waitFor();
	await button('Preview').waitFor();
	const template = '{{stack}}\n{{policies}}\n' + 'Verify the build.\n'.repeat(250) + '{{release}}';
	await field('Instructions').fill(template);
	await button('Preview').click();
	const both = template.replace('{{stack}}', 'TypeScript').replace('{{policies}}', 'Do not publish.').replace('{{release}}', 'Check the tag.');
	ok('long preview expands project and custom blocks', await shown('.role-preview').textContent() === both);
	await until('template saved', () => own().at(-1).instructions === template);
	await command('Agents: Start Agent'); await form().waitFor(); await choice().selectOption('Release Manager');
	ok('new agent dialog has no prompt body', await text().count() === 0);
	await form().locator('.monaco-inputbox input').first().fill('Boss');
	await form().locator('input[aria-label="Objective"]').fill('Check release notes');
	await form().getByText('Edit Roles', { exact: true }).click();
	await form().waitFor({ state: 'detached' });
	await field('Instructions').waitFor();
	ok('link opens the selected role without launching an agent', await field('Name').inputValue() === 'Release Manager' && !existsSync(join(H, 'starts')));
	await button('Start Agent…').click(); await form().waitFor();
	ok('starting from Roles restores the launch draft and chosen role', await choice().locator('option:checked').textContent() === 'Release Manager' && await form().locator('.monaco-inputbox input').first().inputValue() === 'Boss' && await form().locator('input[aria-label="Objective"]').inputValue() === 'Check release notes');
	const goal = form().locator('input[aria-label="Objective"]');
	await goal.fill('x'.repeat(8000));
	await form().locator('.monaco-button:has-text("Start Agent")[aria-disabled=true]').waitFor();
	ok('oversize expanded brief is blocked before launch', await form().locator('.hint.problem').last().isVisible());
	await goal.fill('Check release notes');
	await picture('21-role');
	await form().locator('.monaco-button:has-text("Start Agent")').click();
	await until('it rests', () => agent('boss')?.state === 'idle');
	ok('EM delivers the complete expanded role past character 3000', told('boss').includes(`Your role: Release Manager\n${both}`));
	ok('the role itself stays a template', own().at(-1).instructions === template);
	await command('Agents: Roles'); await item('Release Manager').click(); await until('its text', async () => await field('Name').inputValue() === 'Release Manager'); await field('Instructions').fill('- Something else.'); await until('it is saved', () => own().at(-1).instructions === '- Something else.');
	await row('Agents', 'Boss').click({ button: 'right' }); await page.locator('.monaco-menu .action-label:text-is("Goal...")').click(); await form().waitFor(); ok('an agent keeps what it was given', await text().inputValue() === both); await form().locator('input[aria-label="Objective"]').press('Escape'); await form().waitFor({ state: 'detached' }); ok('Escape closes the form', true);
	const boss = row('Agents', 'Boss');
	const refresh = async () => {
		await boss.click({ button: 'right' });
		await page.locator('.monaco-menu .action-label:text-is("Refresh Brief...")').click();
	};
	const brief = () => readFileSync(join(sessions().at(-1), 'briefs/boss'), 'utf8');
	await until('changed role indicated', async () => (await boss.innerText()).includes('Instructions differ'));
	await refresh();
	await page.locator('.monaco-dialog-box .monaco-button:text-is("Cancel")').click();
	ok('cancel keeps the assigned text', brief().includes(both));
	await refresh();
	await page.locator('.monaco-dialog-box .monaco-button:text-is("Refresh Brief")').click();
	await until('refresh applied', async () => brief().includes('- Something else.') && !(await boss.innerText()).includes('Instructions differ'));
	ok('manual refresh preserves the objective and does not request a turn', brief().includes('Check release notes') && !existsSync(join(sessions().at(-1), 'briefs/boss.now')));
	await item('Reviewer (changed)').click(); await until('its text', async () => await field('Name').inputValue() === 'Reviewer'); await button('Restore').click(); await page.locator('.monaco-dialog-box .monaco-button:text-is("Restore")').click(); await item('Reviewer').waitFor(); await until('the first text', async () => !(await field('Instructions').inputValue()).includes('Azerbaijani')); ok('a standard role is restored', own().length === 1);
}
// Who is responsible for what, how far it is, and what it came to.
async function tasks() {
	const on = p => page.locator(`.sona-live ${p}`), tile = async name => (await on(`.tile:has(.label:text-is("${name}")) .value`).innerText()).trim(), column = name => on(`.column[aria-label="${name}"]`), person = name => on(`tbody tr:has(.name:text-is("${name}"))`), answer = (id, outcome, text) => tool('reviewer', 'answer', { id, outcome, text }), latest = text => status().requests.find(r => r.parts[0].text === text)?.id;
	const give = async text => { tool('architect', 'task', { to: 'reviewer', text }); return until(text, () => latest(text)); }, card = (name, text) => column(name).locator(`.card:has-text("${text}")`);
	await open(); await command('Agents: Tasks'); await on('p:has-text("No agent works in this session yet")').waitFor(); ok('it says what will be here', true); await start('Architect'); await start('Reviewer', 'Architect'); await command('Agents: Tasks'); await person('Reviewer').waitFor(); ok('without tasks there is no made-up number', await tile('Open') === '0' && await tile('Typical Time') === '–' && await on('.bar').count() === 0);
	const one = await give('Review the parser.'), two = await give('Check the prices.'); hook('reviewer', 'stop'); await card('Waiting', 'Check the prices.').waitFor(); await until('it works', () => agent('reviewer').state === 'working'); answer(one, 'accepted', 'Starting.'); await card('In Progress', 'Review the parser.').waitFor(); ok('a task moves on when it is accepted', await column('Waiting').locator('.card').count() === 1 && await tile('Open') === '2');
	answer(one, 'progress', 'Half of the files are read.'); await card('In Progress', 'Half of the files are read.').waitFor(); ok('the list says who works on what, and what was said last', (await person('Reviewer').innerText()).includes('Review the parser.') && (await person('Reviewer').innerText()).includes('Half of the files are read.') && !(await person('Architect').innerText()).includes('parser')); ok('the table fits beside a terminal', await on('.wide').evaluate(e => e.scrollWidth <= e.clientWidth)); await picture('22-tasks');
	await sleep(1500); answer(one, 'done', 'No faults found.'); await card('Finished', 'No faults found.').waitFor(); ok('a finished one is counted, with its time', await tile('Done') === '1' && /^\d+ (sec|min)$/.test(await tile('Typical Time')) && await on('.bar').count() === 7 && await on('.period').last().getAttribute('aria-label').then(l => l.endsWith('1 task done')));
	answer(two, 'accepted', 'Starting.'); await card('In Progress', 'Check the prices.').waitFor(); answer(two, 'failed', 'There is no price list.'); await card('Finished', 'Failed').waitFor(); ok('one that failed does not count as done', await tile('Done') === '1' && (await on('.tile:has(.label:text-is("Done"))').innerText()).includes('1 ended otherwise'));
	await person('Reviewer').locator('.monaco-button').click(); const form = page.locator('.sona-start-agent'); await form.waitFor(); await form.locator('input[aria-label="Objective"]').fill('Review all of it.'); await form.locator('select[aria-label="Role"]').selectOption('Reviewer'); await form.locator('.monaco-button:has-text("Save")').click(); await until('its objective', async () => (await person('Reviewer').innerText()).includes('Review all of it.')); ok('the objective is set from here', await tile('Objectives Reached') === '0 of 1');
	await card('Finished', 'No faults found.').click(); await page.locator('.part.panel .elastic-message-page .message:has-text("Half of the files are read.")').waitFor(); ok('a card opens the conversation', true); await page.click('.part.panel [aria-label^="Hide Panel"]');
	const three = await give('Fix the names.'); hook('reviewer', 'stop'); answer(three, 'accepted', 'Starting.'); await card('In Progress', 'Fix the names.').waitFor(); await on('select[aria-label="Agent"]').selectOption('Architect'); await until('only its own', async () => await on('.card').count() === 0 && await on('tbody tr').count() === 1); ok('only one agent can be shown', await tile('Open') === '0'); await on('select[aria-label="Agent"]').selectOption('All Agents'); await on('select[aria-label="Time"]').selectOption('Last 30 Days'); await until('30 days', async () => await on('.period').count() === 30); await on('.chart').scrollIntoViewIfNeeded(); await on('.period').last().hover(); await sleep(1200); await picture('23-month');
	await row('Agents', 'Reviewer').click({ button: 'right' }); await page.locator('.monaco-menu .action-label:text-is("Stop and Remove...")').click(); await page.locator('.monaco-dialog-box .monaco-button:has-text("Stop & Remove")').click(); await card('Needs You', 'Fix the names.').waitFor({ timeout: 60000 }); ok('an interrupted task waits for the person', await tile('Needs You') === '1'); await picture('24-needs-you');
	const decision = page.locator('.part.panel .decision:visible').filter({ hasText: 'Fix the names.' });
	const hide = () => page.click('.part.panel [aria-label^="Hide Panel"]');
	await on('button.tile.attention').click(); await decision.waitFor();
	ok('the task count opens the matching decision', true);
	await hide(); await card('Needs You', 'Fix the names.').click(); await page.locator('.part.panel .decision:visible').waitFor(); ok('and leads to the decision', true); ok('no agent was asked anything for this', status().requests.length === 3);
	await hide(); await command('Agents: Monitor');
	const look = on('button.look').filter({ hasText: 'Fix the names.' });
	await look.waitFor();
	ok('a decision is separate from terminal waits and live debts', await tile('Needs You') === '1' && await tile('Waits for You') === '0' && !/waits for Reviewer|owes Architect/.test(await on('.strips').innerText()));
	await on('button.tile.attention').press('Enter'); await decision.waitFor();
	ok('keyboard opens Needs You from Monitor', true);
	await hide();
	// Hold down on the label while a new observation arrives, then release slightly to one side.
	await look.locator('.title').hover();
	const box = await look.locator('.title').boundingBox();
	await page.mouse.down();
	try {
		hook('architect', 'tool');
		await until('agent works during the click', () => agent('architect').state === 'working');
		await sleep(350);
		await page.mouse.move(box.x + box.width / 2 + 2, box.y + box.height / 2);
	} finally { await page.mouse.up(); }
	await decision.waitFor();
	ok('a pointer click across a live refresh opens the decision', (await page.evaluate(() => window.getSelection().toString())) === '');
	hook('architect', 'stop');
}
// Who works, who rests, who waits for the person, and how it was before.
async function monitor() {
	const on = p => page.locator(`.sona-live ${p}`), tile = async name => (await on(`.tile:has(.label:text-is("${name}")) .value`).innerText()).trim(), agentRow = name => on(`.strip-row:has(.name:text-is("${name}"))`), says = (name, text) => until(`${name}: ${text}`, async () => (await agentRow(name).innerText()).includes(text), 20), look = text => on(`.look:has-text("${text}")`), file = () => join(sessions().at(-1), 'activity.jsonl');
	await open(); await command('Agents: Monitor'); await on('p:has-text("No agent works in this session yet")').waitFor(); await start('Architect'); await start('Reviewer', 'Architect'); await command('Agents: Monitor'); await on('.monitor-tabs button:text-is("All")').click(); await agentRow('Reviewer').waitFor(); await until('both rest', async () => await tile('Idle') === '2'); ok('when nothing stands out, it says so', await on('.well').isVisible() && await tile('Working Now') === '0');
	await giveTask(); await says('Reviewer', 'Working for'); ok('who works, and on what', (await agentRow('Reviewer').innerText()).includes('Review the parser.') && await tile('Working Now') === '1'); ok('who rests, and why', (await agentRow('Architect').innerText()).includes('waits for Reviewer'));
	hook('reviewer', 'permission'); await look('Reviewer waits for you').waitFor(); ok('who waits for the person stands on top', await tile('Waits for You') === '1' && (await look('Reviewer waits for you').innerText()).includes('In its terminal, for '));
	// A command as Claude Code runs it, cut off from the terminal; and a helper, which is not.
	act('architect', `perl -MPOSIX -e 'POSIX::setsid(); exec "/bin/sh", "-c", "echo \\$\\$ > ${H}/command; sleep 300; true"' &`); act('architect', 'perl -e "sleep 300" &');
	await says('Architect', 'sleep still runs'); const runs = await on('.commands tbody tr').allInnerTexts(); ok('what an idle agent still runs, without its helpers', runs.length === 1 && /Architect\s+sleep\s+\d+ sec\s+0 %/.test(runs[0])); ok('inventory attributes a child by ancestry', (await on('.inventory tbody tr').allInnerTexts()).some(text => /Architect.*sleep.*confirmed/s.test(text)));
	ok('terminal PID is attached without displaying its text', (await on('.terminal-activity').allInnerTexts()).some(text => /Architect.*PID/.test(text)));
	await picture('25-monitor'); const pid = +readFileSync(join(H, 'command'), 'utf8'); if (!(pid > 1)) { throw new Error('no process'); } process.kill(-pid); await on('p:has-text("No commands observed for five seconds or longer")').waitFor(); ok('until it ends', true);
	await on('.strips').scrollIntoViewIfNeeded();
	ok('the time selector stays visible while scrolling', await on('.monitor-tabs').evaluate(tabs => {
		const root = tabs.closest('.sona-live'), filters = tabs.parentElement;
		root.scrollTop = root.scrollHeight;
		const top = filters.getBoundingClientRect().top;
		return Math.abs(top - root.getBoundingClientRect().top) < 2 && tabs.clientWidth > 170;
	}));
	await on('button.tile:has-text("Waits for You")').click();
	await page.locator('.part.editor .tab.active:has-text("Reviewer")').waitFor();
	ok('the terminal wait count opens its agent', true);
	await command('Agents: Monitor');
	await look('Reviewer waits for you').click(); await page.locator('.part.editor .tab.active:has-text("Reviewer")').waitFor(); ok('and leads to its terminal', true); hook('reviewer', 'tool'); await command('Agents: Monitor'); await look('Reviewer waits for you').waitFor({ state: 'detached' });
	await sleep(3000); const written = readFileSync(file(), 'utf8'); ok('states are written down, and nothing that was said', written.includes('"blocked"') && !written.includes('parser')); ok('the strip shows also a short wait for the person', await agentRow('Reviewer').locator('.part.blocked').count() === 1); await on('select[aria-label="Time"]').selectOption('Last Hour'); await until('the work', () => agentRow('Reviewer').locator('.part.working').count()); ok('in an hour, short work too', true);
	answerDone(); await until('done', () => status().requests[0].state === 'answered'); hook('reviewer', 'stop'); await says('Reviewer', 'Idle for'); await says('Architect', 'Idle for'); quit(); await ended();
	// Six made-up hours before, with one in which Sona was closed.
	const now = Date.now();
	const before = [JSON.stringify({ at: now - 22 * 3600e3, to: now - 7 * 3600e3, states: { reviewer: 'idle' } })];
	let seed = 7; const random = () => (seed = seed * 16807 % 2147483647) / 2147483647; const states = { architect: 'idle', reviewer: 'idle' }; for (let at = now - 7 * 3600e3; at < now - 10 * 60e3; at += 60e3) { if (at > now - 4 * 3600e3 && at < now - 3 * 3600e3) { continue; } for (const n in states) { if (random() < 0.08) { states[n] = ['working', 'working', 'idle', 'blocked'][Math.floor(random() * 4)]; } } before.push(JSON.stringify({ at, states })); } writeFileSync(file(), before.join('\n') + '\n' + readFileSync(file(), 'utf8'));
	await reopen(); await both(); await command('Agents: Monitor');
	// The process table in All can grow while we hover. Use the timeline itself
	// and measure the current strip again after each live refresh.
	await on('.monitor-tabs button:text-is("Timeline")').click();
	await agentRow('Reviewer').waitFor();
	await until('the earlier hours', async () => await agentRow('Reviewer').locator('.part').count() > 10);
	ok('what was before is still there after quitting', /\d+ hr/.test(await agentRow('Reviewer').locator('.sums').innerText()));
	const strip = agentRow('Reviewer').locator('.strip');
	const tip = (share, text) => until(text, async () => {
		const width = await strip.evaluate(e => e.getBoundingClientRect().width);
		await strip.hover({ position: { x: width * share, y: 9 }, timeout: 1000 });
		await strip.hover({ position: { x: width * share, y: 10 }, timeout: 1000 });
		return (await strip.locator('.tip').innerText()).includes(text);
	}, 5);
	await tip(0.55, 'not recorded');
	ok('a time nobody saw is not made up', true);
	await tip(0.3, ' to ');
	ok('a pointer names state and time', true);
	ok('its label is not cut off', await strip.locator('.tip').evaluate(e => {
		const page = e.closest('.sona-live').getBoundingClientRect(), tip = e.getBoundingClientRect();
		return tip.right <= page.right && tip.left >= page.left;
	}));
	await tip(0.05, 'in range');
	ok('hover shows the full idle period and the part in range', /Idle.*15 hr.*in range/s.test(await strip.locator('.tip').innerText()));
	// Hover on the widened edge of the brief wait, outside its actual time interval.
	const waitMarker = strip.locator('.part.blocked').last();
	const marker = await waitMarker.boundingBox();
	ok('a brief wait has a visible minimum width', marker.width === 3);
	await page.mouse.move(marker.x + 1.5, marker.y + marker.height / 2);
	ok('hover follows the painted wait marker', (await strip.locator('.tip').innerText()).includes('Waits for You'));
	await tip(0.05, 'in range');
	const values = agentRow('Reviewer').locator('.sum-value');
	ok('idle total and latest interval have separate values', await values.count() === 4 && !['', '–'].includes(await values.nth(3).innerText()));
	await strip.focus();
	await page.keyboard.press('ArrowLeft');
	ok('keyboard reveals a recorded interval', (await strip.locator('.tip').innerText()).includes(' to '));
	await picture('26-history');
	await page.evaluate(() => window.resizeTo(790, 760));
	await until('narrow summary layout', () => agentRow('Reviewer').locator('.sum-label').first().isVisible());
	await agentRow('Reviewer').evaluate(e => e.scrollIntoView({ block: 'nearest' }));
	ok('durations fit in a narrow editor', await agentRow('Reviewer').evaluate(e => [...e.querySelectorAll('.live-state,.sum-value')].every(s => s.scrollWidth <= s.clientWidth + 1 && s.scrollHeight <= s.clientHeight + 1) && e.scrollWidth <= e.clientWidth + 1));
	ok('a long current idle streak wraps without truncating', await agentRow('Reviewer').locator('.live-state').evaluate(e => {
		const copy = e.cloneNode(false);
		copy.textContent = 'Idle for at least 14 hr 55 min';
		copy.style.width = '145px';
		e.after(copy);
		const fits = copy.scrollWidth <= copy.clientWidth && copy.clientHeight > e.clientHeight;
		copy.remove();
		return fits;
	}));
	await strip.evaluate(e => e.blur());
	await page.mouse.move(5, 5);
	await picture('26-narrow');

	// Observe one disposable process while attached, then check both choices after the launcher exits.
	await on('.monitor-tabs button:text-is("Processes")').click();
	act('architect', `perl -MPOSIX -e 'POSIX::setsid(); open my $out, ">", "${H}/monitored" or die; print $out $$; close $out; exec "sleep", "90"' &`);
	const child = await until('test sleeper', () => Number(readFileSync(join(H, 'monitored'), 'utf8')));
	if (!Number.isSafeInteger(child) || child <= 1) { throw new Error('Missing disposable process'); }
	const item = on('.inventory tbody tr').filter({ hasText: 'sleep · ' + child });
	const stop = item.locator('.stop-leftover');
	await item.filter({ hasText: 'confirmed' }).waitFor();
	ok('attached child has no stop action', !(await stop.count()));
	process.kill(agent('architect').pid);
	await stop.click();
	await page.click('.monaco-dialog-box .monaco-button:has-text("Cancel")');
	process.kill(child, 0);
	ok('cancelling leaves the selected child alive', true);
	await stop.click();
	await page.click('.monaco-dialog-box .monaco-button:has-text("Stop process")');
	await until('observed child gone', () => {
		try { process.kill(child, 0); return false; } catch (error) { return error.code === 'ESRCH'; }
	}, 10);
	ok('confirmed stop ends the selected previously observed leftover', true);
}
async function reviews() {
	const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: shop, encoding: 'utf8' }).trim();
	git('init', '-q', '-b', 'main');
	git('config', 'user.name', 'Test'); git('config', 'user.email', 'test@example.invalid'); git('config', 'commit.gpgsign', 'false');
	const design = (kind, value) => writeFileSync(join(shop, 'sona.' + kind + '.json'), JSON.stringify(value));
	const screen = entity => ({ screens: [{ title: 'Start', blocks: [{ kind: 'heading', text: 'Invoices' }] }, { title: 'Rows', blocks: [{ kind: 'table', entity }] }] });
	design('models', { entities: [{ name: 'Invoice', primaryKey: 'id', fields: { id: 'string' } }] });
	design('data', { Invoice: [{ id: 'Workspace row' }] });
	design('mockups', screen('Invoice'));
	git('add', '.'); git('commit', '-qm', 'base'); git('switch', '-qc', 'feature');
	design('mockups', screen('MissingEntity'));
	design('data', { Invoice: [{ id: 'Candidate row' }] });
	writeFileSync(join(shop, 'change'), 'ready'); git('add', '.'); git('commit', '-qm', 'feature'); git('switch', '-q', 'main');
	const build = code => execFileSync(process.execPath, [join(root, 'sona/check-merge.mjs'), 'feature', 'main', process.execPath, '-e', code], { cwd: shop, stdio: 'pipe' });
	let rejected = false;
	try { build('process.exit(0)'); } catch (error) { rejected = String(error.stderr).includes('Missing model MissingEntity on Rows'); }
	ok('broken inactive screen blocks passing check', rejected && !git('for-each-ref', 'refs/sona/builds'));
	git('switch', '-q', 'feature'); design('mockups', screen('Invoice')); git('add', '.'); git('commit', '-qm', 'repair'); git('switch', '-q', 'main');
	let failed = false;
	try { build('process.exit(1)'); } catch { failed = true; }
	ok('failed build has no candidate', failed && !git('for-each-ref', 'refs/sona/builds'));
	build("require('assert').equal(require('fs').readFileSync('change','utf8'),'ready')");
	let sha = git('rev-parse', 'refs/sona/builds/+/feature/+');
	ok('candidate has exact target and source parents', git('show', '-s', '--format=%P', sha) === git('rev-parse', 'main') + ' ' + git('rev-parse', 'feature'));
	await open(); await start('Author', undefined, 'Developer');
	for (const name of ['Alice', 'Bob']) { await start(name, undefined, 'Merge Request Reviewer'); }
	const showSpecs = async () => navigate('Design', 'Specs');
	await showSpecs();
	const specs = page.locator('.sona-specs:visible'), choose = name => specs.getByRole('button', { name, exact: true });
	await choose('+ New spec').click();
	await specs.getByLabel('Title', { exact: true }).fill('Discard me');
	await command('File: Revert File');
	await choose('+ New spec').click();
	ok('Revert File clears the open spec form', await specs.getByLabel('Title', { exact: true }).inputValue() === '');
	for (const [label, value] of [['Title', 'Parsing'], ['Objective', 'Handle empty input'], ['EARS requirement', 'When input is empty, the parser shall return zero.'], ['Given', 'a parser'], ['When', 'input is empty'], ['Then', 'the result is zero'], ['Test reference (optional)', 'test-empty']]) {
		await specs.getByLabel(label, { exact: true }).fill(value);
	}
	await choose('+ Requirement').click();
	await specs.getByLabel('EARS requirement', { exact: true }).last().fill('Temporary\nsecond line');
	await choose('Move up').last().click();
	ok('moving multiline requirements keeps their IDs', await specs.locator('legend').first().innerText() === 'REQ-002' && (await specs.getByLabel('EARS requirement', { exact: true }).first().inputValue()).includes('\n'));
	await choose('Delete requirement').first().click();
	ok('deleting a draft preserves the remaining ID', await specs.locator('legend').count() === 1 && await specs.locator('legend').innerText() === 'REQ-001');
	await choose('Save draft').click();
	const md = await specs.locator('pre').innerText();
	ok('versioned Markdown with scenario and test reference', ['id: SPEC-001', 'status: draft', '## REQ-001', 'Given a parser', 'Then the result is zero', 'test-empty'].every(x => md.includes(x)));
	await choose('Adopt v1').click(); await specs.getByText('Approved v1').waitFor();
	await command('Agents: Plan');
	const plan = page.locator('.sona-plan:visible'), button = name => plan.getByRole('button', { name, exact: true });
	await button('Plan sprint').click(); await plan.getByLabel('Sprint goal').fill('Ship parser'); await plan.getByLabel('Definition of Done').fill('All checks pass'); await button('Save sprint').click();
	await button('+ Add task').click();
	for (const [label, value] of [['Objective', 'Parse input'], ['Reached when', 'Examples pass'], ['Source branch', 'feature'], ['Target branch', 'main']]) {
		await plan.getByLabel(label, { exact: true }).fill(value);
	}
	await plan.getByLabel('Owner').selectOption('author');
	await plan.getByLabel(/SPEC-001 v1 REQ-001/).check();
	for (const name of ['Include in sprint', 'Reviewer · alice', 'Reviewer · bob']) { await plan.getByLabel(name).check(); }
	await button('Save task').click(); await button('Sprint').click(); await button('Assign to Author').click();
	await button('Merge Requests').click();
	const checkInPlan = async command => {
		await button('Run merge check').click();
		await plan.getByLabel('Test command').fill(command);
		await plan.getByLabel('Protected paths').fill('README.md');
		await button('Start check').click();
		await page.locator('.monaco-dialog-box .monaco-button:has-text("Run check")').click();
	};
	await checkInPlan('echo started > ' + join(H, 'checking') + '; sleep 90');
	await until('terminal starts verification', () => existsSync(join(H, 'checking')), 20);
	await command('Agents: Plan');
	await button('Cancel merge check').click();
	await until('cancelled verifier cleans up', () => !git('for-each-ref', 'refs/sona/builds') && !git('for-each-ref', 'refs/sona/attempts') && git('worktree', 'list', '--porcelain').split('worktree ').length === 2, 15);
	ok('cancellation retires the build and checkout', true);
	await checkInPlan('test "$(cat change)" = ready');
	await until('verified from Plan', () => git('for-each-ref', 'refs/sona/builds/+/feature/+'), 20);
	sha = git('rev-parse', 'refs/sona/builds/+/feature/+');
	ok('in-app merge check leaves the original project untouched', git('branch', '--show-current') === 'main' && !existsSync(join(shop, 'change')));
	await command('Agents: Plan');
	await button('Open review').click();
	let text = await plan.locator('code').innerText({ timeout: 8000 });
	ok('review tied to tested merge', text.includes(sha));
	await button('Preview candidate').click();
	const frozen = page.locator('.sona-design:visible');
	await frozen.getByText('Read-only candidate · ' + sha).waitFor({ timeout: 10000 });
	await frozen.getByRole('button', { name: 'Rows' }).click();
	await frozen.getByText('Candidate row').waitFor();
	ok('review shows exact candidate and saved criteria', (await frozen.innerText()).includes('SPEC-001 v1 REQ-001') && !(await frozen.innerText()).includes('Workspace row') && await frozen.getByRole('button', { name: /Edit|Create/ }).count() === 0);
	await frozen.getByRole('button', { name: 'Data Models' }).click();
	await frozen.locator('.entity').waitFor();
	ok('same commit supplies schema', (await frozen.innerText()).includes('Invoice'));
	await command('Agents: Plan');
	const brief = readFileSync(join(sessions().at(-1), 'briefs/author'), 'utf8');
	await until('owner knows submission is already open', () => readFileSync(join(sessions().at(-1), 'briefs/author'), 'utf8').includes('Sona review already open for ' + sha));
	ok('sprint and review criteria reach owner', ['Ship parser', 'All checks pass', 'alice, bob', 'SPEC-001 v1 REQ-001', 'Then the result is zero'].every(x => brief.includes(x)));
	await button('Review changes').click();
	const diff = page.locator('.sona-review:visible');
	const action = name => diff.getByRole('button', { name, exact: true });
	const pick = diff.getByLabel('Changed file');
	const note = async (side, text) => {
		await action('Comment on ' + side).click();
		await diff.getByLabel('Review comment').fill(text);
		await action('Add comment').click();
	};
	await pick.waitFor({ timeout: 10000 });
	ok('code review pins both sides to the tested merge', (await diff.locator('.heading').innerText()).includes(sha) && await pick.locator('option').count() === 2);
	await pick.selectOption({ index: 0 });
	ok('additions have no original line', await action('Comment on base').isDisabled());
	await diff.locator('.modified .line-numbers').first().click();
	await diff.getByLabel('Review comment').fill('Explain why this is ready.');
	const cancelClose = async () => {
		await page.locator('.tab.active:has-text("Changes") .tab-actions .action-label').last().click();
		const discard = page.locator('.monaco-dialog-box:visible').filter({ hasText: 'Discard unsent review comments?' });
		await discard.getByRole('button', { name: 'Cancel' }).click();
	};
	await cancelClose();
	ok('close protects typed review text', await diff.getByLabel('Review comment').inputValue() === 'Explain why this is ready.');
	await action('Add comment').click();
	await cancelClose();
	ok('close protects staged comments', await diff.locator('.note').count() === 1);
	await diff.locator('.sona-line-note').first().waitFor();
	await action('Edit').click();
	const counter = diff.getByText(/characters left/);
	const beforeEdit = await counter.innerText();
	await diff.getByLabel('Review comment').fill('Explain why this is ready.' + 'x'.repeat(1700));
	ok('live review budget includes long edits', await counter.innerText() !== beforeEdit && await action('Save comment').isEnabled());
	await action('Save comment').click();
	await action('Edit').click();
	await diff.getByLabel('Review comment').fill('Explain why this is ready.');
	await action('Save comment').click();
	ok('editing replaces the staged comment', await diff.locator('.note').count() === 1);
	await pick.selectOption({ index: 1 });
	await note('base', 'Preserve the original invoice.');
	if (pictures) { await diff.screenshot({ path: join(pictures, 'candidate-review.png'), scale: 'css' }); }
	const send = action('Send feedback & resume');
	const pending = join(sessions().at(-1), 'briefs/author.now');
	const dialog = page.locator('.monaco-dialog-box:visible');
	await send.click(); await dialog.getByRole('button', { name: 'Cancel' }).click();
	ok('cancel keeps both comments without waking the owner', !existsSync(pending) && await diff.locator('.note').count() === 2);
	await send.click(); await dialog.getByRole('button', { name: /Send & resume/ }).click();
	await until('one review batch', () => existsSync(pending), 6);
	// The brief can reach disk before the review editor replaces its controls.
	await diff.locator('.notice').filter({ hasText: 'Feedback queued for author.' }).waitFor();
	const batch = readFileSync(pending, 'utf8');
	ok('feedback reaches the current owner with both line anchors and no file content', [sha, text.split(' ')[1], '"change" · candidate L1', '"sona.data.json" · base L1', 'Preserve the original invoice.', 'Explain why this is ready.'].every(x => batch.includes(x)) && !batch.includes('Candidate row'));
	rmSync(pending);
	await note('candidate', 'Review this again.');
	await command('Agents: Plan');
	await button('Brief Alice').click();
	const alice = () => readFileSync(join(sessions().at(-1), 'briefs/alice'), 'utf8');
	await until('review brief', () => alice().includes(sha));
	ok('reviewer gets criteria and exact ballot', ['Ship parser', 'All checks pass', 'SPEC-001 v1 REQ-001', 'test-empty', 'SONA-MR', 'APPROVE|CHANGES'].every(x => alice().includes(x)));
	const vote = (name, choice) => tool(name, 'tell', { to: 'author', text: text.match(/SONA-MR [^ ]+ [^ ]+/)[0] + ' ' + choice + ' evidence' });
	const complete = button('Verify & complete');
	vote('alice', 'APPROVE'); await plan.getByText('alice · Approved · evidence').waitFor();
	ok('one of two cannot accept', await complete.isDisabled());
	vote('bob', 'CHANGES'); await plan.getByText('bob · Changes requested · evidence').waitFor();
	ok('dissent blocks acceptance', await complete.isDisabled());
	vote('bob', 'APPROVE'); await until('consensus', () => complete.isEnabled());
	await complete.click(); await plan.locator('.notice:has-text("fast-forward")').waitFor();
	ok('consensus alone does not integrate', git('rev-parse', 'main') !== sha);
	git('switch', '-q', 'feature'); git('commit', '--allow-empty', '-qm', 'revision'); git('switch', '-q', 'main');
	await complete.click(); await plan.locator('.notice:has-text("Branches changed")').waitFor();
	ok('changed head rejected', git('rev-parse', 'main') !== sha);
	build("require('assert').equal(require('fs').readFileSync('change','utf8'),'ready')");
	sha = git('rev-parse', 'refs/sona/builds/+/feature/+');
	await page.locator('.tab').filter({ hasText: 'Changes · ' }).first().click();
	await send.click(); await dialog.getByRole('button', { name: /Send & resume/ }).click();
	await diff.locator('.notice').filter({ hasText: /Build changed/ }).waitFor({ timeout: 5000 });
	ok('rebuild blocks stale feedback without discarding the draft', !existsSync(pending) && await diff.locator('.note').count() === 1);
	await page.locator('.tab.active:has-text("Changes") .tab-actions .action-label').last().click();
	await dialog.getByRole('button', { name: 'Discard comments' }).click();
	await diff.waitFor({ state: 'hidden' });
	ok('confirmed discard closes the review without publishing', !existsSync(pending));
	await command('Agents: Plan');
	await button('Check build').click();
	await until('revised candidate', async () => (await plan.locator('code').innerText()).includes(sha));
	text = await plan.locator('code').innerText();
	await until('old review retired', () => alice().includes('Stop this assignment') && !alice().includes('SONA-MR'));
	ok('obsolete reviewer brief withdrawn', true);
	await button('Start review by Alice').click();
	await until('reviewer reassigned to new candidate', () => alice().includes(sha) && existsSync(join(sessions().at(-1), 'briefs/alice.now')));
	ok('reviewer can wake for a replacement round', true);
	ok('rebuild requires two fresh votes', await complete.isDisabled() && await plan.getByText(/· Pending/).count() === 2);
	vote('alice', 'APPROVE'); vote('bob', 'APPROVE'); await until('fresh consensus', () => complete.isEnabled());
	git('merge', '--ff-only', sha); await complete.click(); await plan.locator('article[data-state=Done]').waitFor();
	ok('exact reviewed merge can complete', git('rev-parse', 'main') === sha);
	await showSpecs(); await specs.getByText(/T1 Parse input/).waitFor();
	ok('spec linked to merge candidate', (await specs.innerText()).includes(sha));
	await choose('Revise').click(); await specs.getByLabel('Then', { exact: true }).fill('return a numeric zero');
	await choose('Save draft').click(); await choose('Adopt v2').click();
	await specs.getByText(/Older version/).waitFor();
	ok('revision preserves completed history', await specs.locator('details').count() === 2 && (await specs.innerText()).includes(sha));
}

async function coordination() {
	await open();
	const plan = () => page.locator('.sona-plan:visible');
	const show = async () => {
		await navigate('Plan', 'Plan and merge requests');
		await plan().getByText('+ Add task', { exact: true }).waitFor();
	};
	const button = (label, parent = plan()) => parent.getByRole('button', { name: label, exact: true });
	const task = id => plan().locator(`article[data-task="${id}"]`);
	const state = async (id, value) => until('T' + id + ' ' + value, async () => await task(id).getAttribute('data-state', { timeout: 500 }) === value);
	const brief = name => readFileSync(join(sessions().at(-1), 'briefs', name), 'utf8');
	const receive = async (name, id, text) => {
		const file = join(H, 'delivery-' + id);
		act(name, `echo '{}' | ${EM} --home "$S" hook claude tool > ${file}`);
		await until('engine delivered T' + id, () => readFileSync(file, 'utf8').includes('[T' + id + '] ' + text), 12);
		hook(name, 'stop');
		await until('agent resting after T' + id, () => agent(name).state === 'idle');
	};
	const add = async (id, objective, criterion, owner, needs) => {
		await button('+ Add task').click();
		await plan().getByLabel('Objective', { exact: true }).fill(objective);
		await plan().getByLabel('Reached when').fill(criterion);
		await plan().getByLabel('Owner').selectOption(owner);
		for (const n of needs) { await plan().getByRole('checkbox', { name: new RegExp('^T' + n + ' ') }).check(); }
		await button('Save task').click();
		await task(id).waitFor();
	};
	await show();
	await button('Edit goal').click();
	await plan().getByLabel('Session goal', { exact: true }).fill('Ship a reliable parser');
	await button('Save session goal').click();
	await plan().getByText('Ship a reliable parser', { exact: true }).waitFor();
	await start('Architect'); await start('Reviewer', 'Architect'); await show();
	ok('both agents see the session goal', ['architect', 'reviewer'].every(n => brief(n).includes('Ship a reliable parser')));
	await add(1, 'Specify the grammar', 'Examples cover empty input', 'architect', []);
	await add(2, 'Check the examples', 'All examples parse', 'reviewer', [1]);
	await add(3, 'Write the reference', 'Every rule has an example', 'architect', [1]);
	await add(4, 'Review the release', 'No gaps remain', 'reviewer', [2, 3]);
	await state(1, 'Ready'); await state(2, 'Waiting');
	ok('no implicit assignment or premature dispatch', !brief('architect').includes('Specify the grammar') && !(await button('Assign to Reviewer', task(2)).count()));
	await button('Edit', task(1)).click();
	await plan().getByRole('checkbox', { name: /^T4 / }).check();
	await button('Save task').click();
	await plan().locator('.notice:has-text("depend on itself")').waitFor();
	await button('Cancel').click();
	ok('a cycle is rejected without changing the plan', await task(1).getAttribute('data-state') === 'Ready');
	await button('Assign to Architect', task(1)).click(); await state(1, 'Assigned');
	ok('the assignment reaches just its owner with its criterion', brief('architect').includes('[T1] Specify the grammar') && brief('architect').includes('Examples cover empty input') && !brief('reviewer').includes('Specify the grammar'));
	await receive('architect', 1, 'Specify the grammar');
	ok('engine delivers the first objective', true);
	await button('Verify & complete', task(1)).click(); await state(1, 'Done'); await state(2, 'Ready'); await state(3, 'Ready');
	ok('two parallel tasks become ready and neither starts', !brief('reviewer').includes('Check the examples') && !brief('architect').includes('Write the reference'));
	await button('Assign to Reviewer', task(2)).click(); await state(2, 'Assigned');
	await button('Assign to Architect', task(3)).click(); await state(3, 'Assigned');
	await Promise.all([receive('reviewer', 2, 'Check the examples'), receive('architect', 3, 'Write the reference')]);
	ok('engine delivers separate objectives on both branches', true);
	await button('Verify & complete', task(2)).click(); await state(2, 'Done'); await state(4, 'Waiting');
	await button('Dependencies').click();
	ok('three dependency stages', await plan().locator('section').count() === 3);
	await button('Board').click();
	ok('four board columns', await plan().locator('section').count() === 4);
	await button('Outline').click(); await picture('plan');
	if (pictures) { await plan().screenshot({ path: join(pictures, 'plan-page.png') }); }
	await button('Verify & complete', task(3)).click(); await state(4, 'Ready');
	ok('the final task waits for both branches', !brief('reviewer').includes('Review the release'));
	await command('Developer: Reload Window'); await sleep(2500); await window(); await show();
	await state(1, 'Done'); await state(3, 'Done'); await state(4, 'Ready');
	ok('reload restores the plan and assignments stay manual', await plan().locator('article').count() === 4 && !brief('reviewer').includes('Review the release'));
	await button('Assign to Reviewer', task(4)).click(); await state(4, 'Assigned');
	await receive('reviewer', 4, 'Review the release');
	ok('engine delivers the final objective after reload', true);
	await button('Verify & complete', task(4)).click(); await state(4, 'Done');
	ok('all four tasks verified, no broker tasks invented', await plan().locator('[data-state="Done"]').count() === 4 && status().requests.length === 0);
	await add(5, 'Prepare handoff', 'Summary written', 'reviewer', [4]);
	await button('Assign & start', task(5)).click(); await state(5, 'Assigned');
	const reminder = join(sessions().at(-1), 'briefs/reviewer.now');
	await until('owner wake', () => existsSync(reminder));
	ok('dispatch writes one wake request', existsSync(reminder));
	await button('Send feedback & resume', task(5)).click();
	await plan().getByLabel('Failure or new evidence for Reviewer').fill('Preserve the fixture. Check the two-tool case.');
	await button('Send & resume').click();
	await until('recovery evidence', () => readFileSync(reminder, 'utf8').includes('two-tool case'));
	ok('recovery sends the actual failure to the owner', true);
	await button('Send feedback & resume', task(5)).click();
	const draft = plan().getByLabel('Failure or new evidence for Reviewer');
	await draft.fill('Also check the date boundary.');
	await button('Send & resume').click();
	await plan().locator('.notice:has-text("still waiting")').waitFor();
	ok('unread feedback survives and the new draft stays editable', readFileSync(reminder, 'utf8').includes('two-tool case') && await draft.inputValue() === 'Also check the date boundary.');
	// Simulate pickup in the isolated scripted session, then retry the preserved form.
	if (!reminder.startsWith(H + '/')) { throw new Error('expected a test session'); }
	rmSync(reminder);
	await button('Send & resume').click();
	await until('second message after pickup', () => readFileSync(reminder, 'utf8') === 'Also check the date boundary.');
	ok('draft can be sent after pickup', !await draft.isVisible());
	await button('Refresh brief', task(5)).click();
	await button('Edit goal').click();
	const sessionGoal = plan().getByLabel('Session goal', { exact: true });
	await button('Save session goal').click();
	await button('Edit goal').click();
	await sessionGoal.fill('Verify the examples with the revised cutoff.');
	ok('refresh and an unchanged goal keep unread feedback', readFileSync(reminder, 'utf8') === 'Also check the date boundary.');
	await button('Save session goal').click();
	await until('new session goal', () => brief('reviewer').includes('revised cutoff'));
	ok('changed goal withdraws earlier feedback', !existsSync(reminder));
	const reviewer = agent('reviewer');
	if (!sessions().at(-1).startsWith(H + '/') || !(reviewer.pid > 1)) { throw new Error('expected the scripted reviewer'); }
	process.kill(reviewer.pid);
	await task(5).getByText(/Owner offline/).waitFor();
	await button('Withdraw objective', task(5)).click(); await state(5, 'Waiting');
	await button('Edit', task(5)).click();
	await plan().getByLabel('Owner').selectOption('architect');
	await button('Save task').click(); await state(5, 'Ready');
	ok('an offline assignment can be withdrawn and replanned without starting it', !brief('architect').includes('Prepare handoff') && !brief('reviewer').includes('Prepare handoff'));
}

async function design() {
	await open();
	const nav = name => navigate('Design', name);
	const panel = page.locator('.sona-design:visible');
	const click = name => panel.getByRole('button', { name, exact: true }).click();
	const file = name => join(shop, 'sona.' + name + '.json');
	await nav('Data Models');
	await panel.locator('.diagram svg path').waitFor({ state: 'attached', timeout: 12000 });
	ok('ERD has two entities and one relationship', await panel.locator('.entity').count() === 2 && await panel.locator('.diagram path').count() === 1);
	ok('example leaves project untouched', !existsSync(file('models')));
	await picture('models');
	for (const [kind, destination] of [['models', 'Data Models'], ['data', 'Data Models'], ['mockups', 'Preview']]) {
		await nav(destination);
		await click('Create sona.' + kind + '.json');
		await until('created ' + kind, () => existsSync(file(kind)));
		await page.locator('.tab.active:has-text("sona.' + kind + '.json")').waitFor();
	}
	await nav('Data Models'); await click('Schema'); await panel.getByText(/projectId.*References Project/).waitFor();
	await click('Mock data'); await panel.getByText('Orchard', { exact: true }).waitFor();
	ok('schema and mock rows', await panel.locator('tbody tr').count() === 4);
	await nav('Preview'); await click('Phone'); await click('View tasks');
	await panel.locator('.frame.phone table').waitFor();
	ok('screen change focuses destination', await panel.locator('.frame h2').evaluate(el => el.ownerDocument.activeElement === el));
	ok('wireframe navigates in phone mode', await panel.locator('.frame.phone tbody tr').count() === 2);
	await click('Desktop'); await panel.locator('.frame:not(.phone) table').waitFor();
	await picture('preview');
	await panel.getByRole('button', { name: 'Phone' }).focus();
	const data = JSON.parse(readFileSync(file('data'), 'utf8'));
	data.Task[0].title = 'Revised by fixture';
	writeFileSync(file('data'), JSON.stringify(data));
	await panel.getByText('Revised by fixture').waitFor({ timeout: 12000 });
	ok('saved fixture changes reach preview', true);
	ok('reload restores keyboard focus', await panel.getByRole('button', { name: 'Phone' }).evaluate(el => el.ownerDocument.activeElement === el));
	data.Task[0].projectId = 999;
	writeFileSync(file('data'), JSON.stringify(data));
	await panel.getByText(/Missing Project for Task.projectId/).waitFor({ timeout: 12000 });
	ok('missing parent reported', !await panel.locator('tbody tr').count());
	await command('Agents: Roles');
	const roles = page.locator('.sona-roles .item .name');
	await roles.first().waitFor();
	const names = await roles.allTextContents();
	ok('design and data roles available beside Architect', names.length === 15 && ['UI/UX Designer', 'Wireframe Designer', 'Data Modeler', 'Mock Data Generator', 'Architect'].every(name => names.includes(name)));
}

async function isolatedCheckout() {
	const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: shop, encoding: 'utf8' }).trim();
	git('init', '-q', '-b', 'main'); git('add', '.');
	git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '--no-gpg-sign', '-qm', 'base');
	// Every selected host is a local fixture, including the Codex companion.
	const hosts = [['Claude Code', 'claude'], ['Codex', 'codex'], ['Antigravity', 'agy'], ['Pi', 'pi']];
	for (const [, host] of hosts) {
		const stub = join(H, 'bin', host);
		writeFileSync(stub, `#!/bin/sh
if [ "$1" = app-server ]; then
  pwd -P > ${H}/companion
  touch "\${3#unix://}"
  exec sleep 15
fi
pwd -P > ${H}/${host}.checkout
`);
		chmodSync(stub, 0o755);
	}
	await open();
	for (const [label, host] of hosts) {
		await command('Agents: Start Agent');
		const form = page.locator('.sona-start-agent:visible');
		await form.locator('select[aria-label="Provider"]').selectOption(label);
		await form.locator('input[aria-label="Name"]').fill('dev-' + host);
		await form.getByRole('checkbox', { name: /separate Git worktree/ }).check();
		await form.locator('.monaco-button:has-text("Start Agent")').click();
		const dir = await until(host + ' working directory', () => readFileSync(join(H, host + '.checkout'), 'utf8').trim());
		const branch = git('-C', dir, 'branch', '--show-current');
		ok(label + ' gets the assigned worktree', dir !== shop && branch.startsWith('sona/') && branch.endsWith('/dev-' + host));
		if (host === 'codex') { ok('Codex companion shares the checkout', readFileSync(join(H, 'companion'), 'utf8').trim() === dir); }
	}
	await command('Agents: Manage Worktrees');
	const tree = page.locator('.quick-input-list .monaco-list-row').filter({ hasText: 'Dev Claude' }).first();
	await tree.waitFor({ timeout: 10000 });
	ok('retained trees show protection before removal', (await tree.innerText()).includes('Remove the agent first'));
	await page.keyboard.press('Escape');
	// The Claude stand-in has exited. Eligibility also requires retiring the agent.
	const dir = readFileSync(join(H, 'claude.checkout'), 'utf8').trim();
	const branch = git('-C', dir, 'branch', '--show-current');
	const claude = row('Agents', 'Dev Claude');
	await claude.hover();
	await claude.locator('.em-actions .action-label').click();
	await claude.waitFor({ state: 'detached' });
	await command('Agents: Manage Worktrees');
	await tree.waitFor();
	ok('a retired agent offers clean checkout removal', (await tree.innerText()).includes('Clean and merged'));
	await tree.click();
	await page.locator('.monaco-dialog-box .monaco-button:has-text("Remove worktree")').click();
	await until('checkout removed', () => !existsSync(dir));
	ok('removal keeps the branch', git('rev-parse', branch) === git('rev-parse', 'HEAD'));
	ok('original checkout untouched', git('status', '--porcelain') === '' && git('branch', '--show-current') === 'main');
}

async function fullPages() {
	await open(); await start('Architect'); await start('Reviewer', 'Architect'); await twoTerminals();
	const visible = () => page.locator('.part.editor .terminal-wrapper:visible').count();
	await until('initial split', async () => await visible() === 2);
	for (const name of ['Plan', 'Tasks', 'Meetings', 'Events', 'Monitor', 'Specs', 'Data Models', 'Preview', 'Manage Models', 'Roles', 'Project Context']) {
		await command('Agents: ' + name);
		const content = page.locator('.part.editor :is(.elastic-message-page, .sona-events):visible');
		await until(name + ' occupies the editor area', async () => await visible() === 0 && await content.count() === 1);
		ok(name + ' gets the full editor width', await content.evaluate(el => el.getBoundingClientRect().width >= el.closest('.part.editor').clientWidth - 5));
	}
	await row('Agents', 'Reviewer').click();
	await until('restored split', async () => await visible() === 2);
	ok('both terminals survive switching back', agent('reviewer').state === 'idle' && agent('architect').state === 'idle');
	const resize = width => page.evaluate(w => window.resizeTo(w, 700), width);
	await resize(790);
	await until('narrow layout', async () => await visible() === 1);
	await command('Agents: Tasks');
	await until('narrow full page', async () => await visible() === 0);
	await resize(1440);
	await until('wide full page', async () => await page.locator('.part.editor .elastic-message-page:visible').evaluate(el => el.clientWidth > 850));
	await row('Agents', 'Architect').click();
	await until('both agents after resizing on Tasks', async () => await visible() === 2);
	ok('resize restores two terminals without a leftover page', await page.locator('.part.editor .elastic-message-page:visible').count() === 0);
}

async function localTelemetry() {
	await open();
	const settings = async () => {
		await command('Agents: Project Context');
		const context = page.locator('.sona-project-context:visible');
		await context.waitFor();
		if (!await context.getByLabel('Enable OpenTelemetry').isVisible()) { await context.getByText('Monitoring', { exact: true }).click(); }
		return context;
	};
	const context = await settings();
	const enabled = context.getByLabel('Enable OpenTelemetry');
	ok('telemetry is opt-in', !await enabled.isChecked());
	await enabled.check();
	const limit = context.getByLabel('Telemetry history limit');
	const save = context.getByText('Save Monitoring', { exact: true });
	await limit.fill('501');
	ok('retention is bounded', await save.getAttribute('aria-disabled') === 'true');
	await limit.fill('25');
	await save.click();
	await start('Builder');
	await until('builder idle', () => agent('builder')?.state === 'idle');
	const sample = { resourceMetrics: [{ scopeMetrics: [{ metrics: [
		{ name: 'claude_code.token.usage', sum: { aggregationTemporality: 1, dataPoints: [{ timeUnixNano: '100', asInt: '27', attributes: [{ key: 'type', value: { stringValue: 'input' } }] }] } }
	] }] }] };
	writeFileSync(join(H, 'sample.json'), JSON.stringify(sample));
	act('builder', `echo "Authorization: ${'$'}{OTEL_EXPORTER_OTLP_HEADERS#Authorization=}" | /usr/bin/curl -fsS -H @- -H 'Content-Type: application/json' --data-binary @${H}/sample.json "$OTEL_EXPORTER_OTLP_METRICS_ENDPOINT"`);
	await command('Agents: Monitor');
	await page.locator('.monitor-tabs button:text-is("Usage & Cost")').click();
	const row = page.locator('.sona-live .telemetry tbody tr').first();
	await until('usage from launch env', async () => (await row.innerText()).includes('27'));
	ok('partial data and missing cost stay visible', /Partial.*metrics.*27.*Unavailable/s.test(await row.innerText()));
	ok('summary saved', readFileSync(join(sessions().at(-1), 'telemetry.jsonl'), 'utf8').includes('"tokens":27'));
	await picture('27-telemetry');
	await page.locator('.monitor-tabs button:text-is("Overview")').click();
	const request = async (code, label) => {
		const at = Date.now();
		const attributes = [{ key: 'success', value: { boolValue: code === 200 } }];
		if (code !== 200) { attributes.push({ key: 'status_code', value: { intValue: code } }, { key: 'error', value: { stringValue: 'PRIVATE_WARNING' } }); }
		const span = { name: 'claude_code.llm_request', startTimeUnixNano: String(at - 1) + '000000', endTimeUnixNano: String(at) + '000000', attributes };
		writeFileSync(join(H, 'request.json'), JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [span] }] }] }));
		act('builder', `echo "Authorization: ${'$'}{OTEL_EXPORTER_OTLP_HEADERS#Authorization=}" | /usr/bin/curl -fsS -H @- -H 'Content-Type: application/json' --data-binary @${H}/request.json "$OTEL_EXPORTER_OTLP_TRACES_ENDPOINT"`);
		const alerts = page.locator('.sona-live .look:is(.provider-warning,.provider-error,.provider-pending)');
		await until('provider ' + code, async () => label ? (await alerts.allInnerTexts()).some(text => text.includes(label)) : await alerts.count() === 0);
		ok('provider status ' + code, !(await page.locator('.sona-live').innerText()).includes('PRIVATE_WARNING'));
	};
	await request(429, 'Rate limited · reset time unknown');
	await picture('28-rate-limit');
	await request(401, 'Authentication required');
	await request(403, 'Access denied');
	await request(200);
	ok('provider error text excluded from history', !readFileSync(join(sessions().at(-1), 'telemetry.jsonl'), 'utf8').includes('PRIVATE_WARNING'));
	const pid = agent('builder').pid;
	await command('Developer: Reload Window');
	await sleep(3000);
	await window();
	await until('same builder after reload', () => agent('builder')?.pid === pid && agent('builder').state === 'idle');
	await settings();
	await context.locator('.telemetry-status:has-text("Listening on loopback")').waitFor();
	if (pid <= 1 || agent('builder')?.pid !== pid) { throw new Error('Test agent changed'); }
	process.kill(pid);
	await until('scripted agent gone', () => agent('builder')?.state === 'gone');
	await context.locator('.telemetry-status:has-text("waiting for a new agent")').waitFor();
	ok('restored agent exit revokes its receiver', true);
	await enabled.uncheck();
	await save.click();
	await context.getByText('Receiver off', { exact: true }).waitFor();
	ok('receiver stops on disable', true);
	quit(); await ended();
}

async function backgroundMonitoring() {
	await open();
	await command('Agents: Project Context');
	const context = page.locator('.sona-project-context:visible');
	await context.getByText('Monitoring', { exact: true }).click();
	const field = name => context.getByLabel(name + ' in seconds', { exact: true });
	const save = context.getByText('Save Monitoring', { exact: true });
	await field('Active sampling').fill('0');
	ok('invalid sampling cannot be applied', await save.getAttribute('aria-disabled') === 'true');
	await context.getByText('Instruction Blocks', { exact: true }).click();
	await context.getByText('Monitoring', { exact: true }).click();
	ok('pending intervals survive switching panels', await field('Active sampling').inputValue() === '0' && await save.getAttribute('aria-disabled') === 'true');
	await field('Active sampling').fill('3');
	await field('Background sampling').fill('6');
	await field('Idle warning').fill('30');
	await save.click();
	await context.getByText('Monitoring settings saved.', { exact: true }).waitFor();
	await command('Agents: Start Agent');
	const form = page.locator('.sona-start-agent');
	await form.locator('.monaco-inputbox input').first().fill('Builder');
	await form.locator('input[aria-label="Objective"]').fill('Check the package');
	await form.locator('.other:has-text("Remind It Once") span').last().click();
	await form.locator('.monaco-button:has-text("Start Agent")').click();
	await until('builder idle', () => agent('builder')?.state === 'idle');
	const journal = join(sessions().at(-1), 'monitoring.jsonl');
	const history = () => existsSync(journal) ? readFileSync(journal, 'utf8') : '';
	hook('builder', 'prompt');
	await until('Sona observes work before resting', () => readFileSync(join(sessions().at(-1), 'activity.jsonl'), 'utf8').includes('"builder":"working"'));
	act('builder', `perl -MPOSIX -e 'POSIX::setsid(); exec "/bin/sh", "-c", "sleep 45; true"' &`);
	hook('builder', 'stop');
	await until('builder rests with a command', () => agent('builder')?.state === 'idle');
	await until('command detected without Monitor', () => history().includes('"executing"'));
	quit();
	const warning = page.locator('.monaco-dialog-box:visible').filter({ hasText: /Builder is still working/i });
	await warning.getByRole('button', { name: 'Cancel' }).click({ timeout: 10000 });
	ok('quit warns while an idle agent has a running command', agent('builder')?.state === 'idle');
	await sleep(32000);
	ok('background work prevents a false idle warning and wake', !history().includes('"stopped"') && !history().includes('"queued"') && !existsSync(join(sessions().at(-1), 'briefs/builder.now')));
	await until('command ended', () => history().includes('"clear"'), 35);
	act('builder', `(echo '{}' | ${EM} --home "$S" hook claude wait 2> ${H}/woken) &`);
	await until('one reminder after the full idle grace period', () => history().includes('"queued"'), 55);
	await until('reminder reaches the agent and work resumes', () => readFileSync(join(H, 'woken'), 'utf8').includes('your objective is still open') && history().includes('"working"'), 30);
	ok('one wake followed by observed work', true);
	ok('only transition metadata was written', !history().includes('Check the package') && !history().includes('sleep') && history().split('"queued"').length === 2);
	await command('Agents: Project Context');
	if (!await field('Idle warning').isVisible()) { await context.getByText('Monitoring', { exact: true }).click(); }
	await context.getByText('One-time reminder queued', { exact: true }).waitFor();
	ok('monitoring retains the chosen threshold', await field('Idle warning').inputValue() === '30');
	await picture('25-monitoring');
	await context.getByText('Open Monitor', { exact: true }).click();
	await page.locator('.sona-live .strip-row:has-text("Builder")').waitFor();
	ok('Monitor clears the warning when work resumes', await page.locator('.sona-live .look:has-text("Builder rests")').count() === 0);
}

async function noProject() {
	await open('.sona-welcome', []);
	const bar = page.locator('.part.activitybar .composite-bar');
	const nav = label => bar.locator('.action-label[aria-label^="' + label + '"]').first();
	await nav('Roles').waitFor();
	await nav('Models').waitFor();
	const projectOnly = ['Agents', 'Project', 'Design', 'Plan', 'Automation', 'Monitor'];
	const visible = await bar.locator('.action-label').evaluateAll(items => items.map(item => item.getAttribute('aria-label')));
	ok('empty window hides project destinations', projectOnly.every(name => !visible.some(label => label?.startsWith(name))));
	ok('open project and continue session stay available', await page.locator('.sona-welcome .card').count() === 1 && await page.locator('.sona-welcome').innerText().then(text => text.includes('Continue Session')));
	ok('empty window hides the agent status button', await page.locator('[id="status.elasticMessage"]').count() === 0);
	await picture('22-no-project');
	await nav('Roles').click();
	const editor = page.locator('.sona-roles:visible');
	await editor.locator('.item').first().waitFor();
	ok('global roles are editable without launch or context actions', await editor.getByText('New Role', { exact: true }).isVisible() && !await editor.getByText('Project Context', { exact: true }).isVisible() && !await editor.getByText('Start Agent…', { exact: true }).isVisible());
	await nav('Models').click();
	await page.locator('.tab.active:has-text("Models")').waitFor();
	ok('model settings open without a project', true);
	await command('Agents: Teams');
	const teams = page.locator('.sona-teams:visible');
	await teams.getByLabel('Team', { exact: true }).selectOption({ label: 'Review pair · Starter' });
	await teams.getByRole('button', { name: 'Save Team as…' }).click();
	const input = page.locator('.quick-input-widget:visible input').first();
	await input.fill('Global review'); await input.press('Enter');
	await teams.getByRole('button', { name: 'Delete Team…' }).waitFor();
	ok('the personal library accepts worktree Teams without a project', JSON.parse(readFileSync(join(home, 'teams.json'), 'utf8')).teams[0].name === 'Global review');
	await teams.getByRole('button', { name: 'Start Team…' }).click();
	await teams.locator('.team-status').filter({ hasText: 'trusted workspace' }).waitFor();
	ok('a project is required to start those members', await teams.getByRole('button', { name: 'Start members' }).isDisabled() && !existsSync(join(H, 'starts')));
	quit(); await ended();
	await open('.part.activitybar .action-label[aria-label^="Project"]', [shop]);
	const labels = await page.locator('.part.activitybar .composite-bar .action-label').evaluateAll(items => items.map(item => item.getAttribute('aria-label')));
	ok('opening a project restores agents first and project second', labels[0]?.startsWith('Agents') && labels[1]?.startsWith('Project'));
	await page.locator('[id="status.elasticMessage"]').waitFor();
	ok('project restores the agent status button', true);
	await picture('23-with-project');
}

async function mixedMeeting() {
	// Local stand-ins invoke the bundled hooks from the correct process trees.
	for (const host of ['agy', 'pi']) {
		const input = host === 'agy' ? { conversationId: 'local', rootConversationId: 'local' } : { reason: 'startup', idle: true };
		writeFileSync(join(H, 'bin', host), `#!/bin/sh
set -eu
for S in "${home}"/sessions/*; do [ ! -S "$S/broker.sock" ] || break; done
echo "$S" >> "${H}/homes"
echo '${JSON.stringify(input)}' | "${EM}" --home "$S" hook ${host} start
if [ "${host}" = pi ]; then
  "${EM}" --home "$S" hook pi wait </dev/null > "${H}/wake"
  echo '{"point":"idle"}' | "${EM}" --home "$S" hook pi take > "${H}/delivery.tmp"
  mv "${H}/delivery.tmp" "${H}/delivery"
  while [ ! -f "${H}/confirmed" ]; do sleep 0.1; done
  "${EM}" --home "$S" hook pi confirm < "${H}/confirm"
  "${EM}" --home "$S" mcp < "${H}/reply"
fi
exec sleep 120
`, { mode: 0o755 });
	}
	await open();
	for (const [host, name] of [['Antigravity', 'lead'], ['Pi', 'tester']]) {
		await command('Agents: Start Agent');
		const form = page.locator('.sona-start-agent:visible');
		await form.getByLabel('Provider', { exact: true }).selectOption(host);
		await form.locator('input[aria-label="Name"]').fill(name);
		await form.locator('.monaco-button:has-text("Start Agent")').click();
		await until(host + ' reports idle', () => agent(name)?.state === 'idle');
	}
	await command('Agents: Monitor');
	await page.locator('.monitor-tabs button:text-is("Processes")').click();
	for (const name of ['lead', 'tester']) {
		await page.locator('.sona-live .terminal-activity').filter({ hasText: 'PID ' + agent(name).pid }).waitFor({ timeout: 30000 });
		await page.locator('.sona-live .inventory tr').filter({ has: page.getByRole('rowheader', { name, exact: false }) }).filter({ hasText: 'confirmed · tree' }).first().waitFor({ timeout: 30000 });
	}
	await command('Agents: Meetings');
	const panel = page.locator('.sona-meetings:visible');
	const click = name => panel.getByRole('button', { name, exact: true }).click();
	await click('New Meeting');
	await panel.getByLabel('Meeting name').fill('Check attendance');
	await panel.getByLabel('Agenda').fill('Which checks ran?');
	await panel.getByLabel('Send as').selectOption('lead');
	await click('Select all');
	await click('Start Now');
	await page.locator('.monaco-dialog-box .monaco-button:has-text("Send Invitations")').waitFor();
	ok('mixed meeting waits for the person', !status().requests.length);
	await page.locator('.monaco-dialog-box .monaco-button:has-text("Send Invitations")').click();
	const question = await until('Antigravity question to Pi', () => status().requests.find(q => q.from === 'lead' && q.to === 'tester' && q.kind === 'ask'));
	const delivery = await until('Pi receives meeting through adapter', () => JSON.parse(readFileSync(join(H, 'delivery'), 'utf8')));
	ok('Pi waiter woke for the agenda', delivery.text.includes('Which checks ran?') && !!delivery.receipt);
	writeFileSync(join(H, 'reply'), JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'answer', arguments: { id: question.id, outcome: 'reply', text: 'Keyboard checks passed.' } } }) + '\n');
	writeFileSync(join(H, 'confirm'), JSON.stringify({ receipt: delivery.receipt }));
	writeFileSync(join(H, 'confirmed'), '');
	await panel.getByText(/Keyboard checks passed/).first().waitFor({ timeout: 20000 });
	ok('meeting records the answer against the original request', status().requests.some(q => q.id === question.id && q.state === 'answered'));
	await picture('mixed-meeting');
}

async function deferredPlan() {
	await open();
	await command('Agents: Plan');
	const plan = page.locator('.sona-plan:visible');
	const root = page.locator('.sona-goal-planning:visible');
	const button = name => root.getByRole('button', { name, exact: true });
	const click = name => button(name).click({ timeout: 10000 });
	const fill = (label, value) => root.getByLabel(label, { exact: true }).fill(value, { timeout: 8000 });
	const goal = 'Preserve text on export';
	await plan.getByText('Edit goal').click();
	await plan.getByLabel('Session goal').fill(goal);
	await plan.getByText('Save session goal').click();
	await plan.getByText(goal, { exact: true }).waitFor();
	await plan.getByText('Plan from goal…').click();
	await fill('Requirement', 'Opening an exported file preserves the original text');
	ok('manual planning begins with the saved goal and no model', await root.getByText(goal, { exact: true }).isVisible() && await button('Propose work…').isDisabled());
	await click('Continue to Specs');
	for (const [field, value] of [['Specification title', 'Export'], ['Given', 'Text containing accented characters'], ['When', 'Exported and reopened'], ['Then', 'The text matches exactly']]) { await fill(field, value); }
	await click('Continue to Tasks');
	await fill('Objective', 'Preserve the original text');
	await fill('Done when', 'Export reads back unchanged');
	await click('Continue to Review');
	ok('a missing check blocks review', await root.getByText(/Complete the title, method and expected evidence/).isVisible() && await button('5 Team').isDisabled());
	await click('2 Specs');
	await fill('Check title', 'Text round trip');
	await fill('Verification method', 'Export and reopen accented text');
	await fill('Expected evidence', 'Identical code points');
	await click('3 Tasks');
	await root.getByText('Task details · optional').click();
	await fill('Write scope (advisory)', '../outside');
	await click('Continue to Review');
	ok('parent paths block approval', await root.getByText(/Use relative paths/).isVisible() && await button('5 Team').isDisabled());
	await fill('Write scope (advisory)', 'src/export/');
	await click('Continue to Review');
	await click('Approve as human');
	await click('Continue to Team');
	for (let i = 0; i < 2; i++) {
		await click('Rename slot…');
		const rename = page.locator('.quick-input-widget:visible input').first();
		await rename.press('Escape');
		await rename.waitFor({ state: 'hidden' });
	}
	ok('repeated rename cancellation leaves one seat', await root.getByLabel('Host', { exact: true }).count() === 1 && await button('Rename slot…').count() === 1);
	await root.getByLabel('Host', { exact: true }).selectOption('claude');
	await click('Continue to Plan');
	await click('Review launch…');
	await button('Start 1 member').waitFor({ timeout: 12000 });
	const id = (await root.locator('.team-status').innerText()).split(' · ')[1];
	const record = () => JSON.parse(readFileSync(join(home, 'sessions', id, 'sona.json'), 'utf8'));
	await click('Save for later');
	await plan.getByText('Open Teams').waitFor({ timeout: 12000 });
	ok('a saved plan has no attempted terminals and retains the approval', record().team.pending.join() === 'developer' && record().plan.specs[0].history[0].planningReview.by === 'You' && !existsSync(join(H, 'starts')));
	ok('deferred plan retains manual scope and check', record().plan.tasks[0].writeScope[0] === 'src/export/' && record().plan.tasks[0].checks[0] === 'SPEC-001 v1 V-001');
	await plan.getByText('Open Teams').click();
	const teams = page.locator('.sona-teams:visible');
	await teams.getByText('Resume launch…', { exact: true }).click();
	await teams.getByText('Start 1 member', { exact: true }).click();
	await until('resumed developer', () => agent('developer')?.state === 'idle');
	ok('resume starts only the approved seat with the original goal and no assignment', starts().length === 1 && record().goal === goal && !record().team.pending.length && !record().agents[0].work.planTask);
}

async function goalPlanning() {
	const goal = 'Keep the last seat safe during concurrent enrollment';
	const rule = 'A seat can be allocated only once';
	const proposal = { title: 'Last available seat', questions: [], requirements: [
		{ rule, given: 'One seat remains', when: 'Two students enroll at once', then: 'Exactly one succeeds', test: 'Run a barrier test and compare the two results', design: 'Use one transaction to preserve capacity' }
	], verification: [
		{ id: 'V-001', title: 'Last seat race', method: 'Submit synchronized requests', kind: 'test', expectedEvidence: 'One admission and one rejection', requirements: ['REQ-001'], invariants: ['Capacity stays nonnegative'] }
	], tasks: [
		{ title: 'Reserve seats atomically', role: 'developer', doneWhen: 'Overbooking is prevented', requirements: [1], needs: [], checks: ['V-001'],
			preconditions: ['A course has one open seat'], writeScope: ['src/enrollment/'], invariants: ['No duplicate enrollments'], deliverables: ['Atomic reservation'] },
		{ title: 'Exercise competing requests', role: 'tester', doneWhen: 'Check both responses and the stored enrollment', requirements: [1], needs: [1], deliverables: ['Race test'], writeScope: null }
	] };
	const calls = [];
	const server = createServer(async (req, res) => {
		let body = '';
		for await (const chunk of req) { body += chunk; }
		calls.push(JSON.parse(body));
		const result = calls.length <= 2 ? proposal : calls.length === 3 ? { approved: false, summary: 'Check remaining capacity too.' } :
			{ approved: true, summary: 'Includes a race test and verifies the remaining capacity.' };
		res.writeHead(200, { 'Content-Type': 'application/json' });
		const fence = '\x60\x60\x60';
		const content = calls.length === 1 ? '{"title":' : fence + 'json\n' + JSON.stringify(result) + '\n' + fence;
		res.end(JSON.stringify({ choices: [{ finish_reason: calls.length === 1 ? 'length' : 'stop', message: { content } }], usage: { total_tokens: 123 } }));
	});
	await new Promise(done => server.listen(0, '127.0.0.1', done));
	try {
		mkdirSync(join(home, 'inference'), { recursive: true });
		writeFileSync(join(home, 'inference/settings.json'), JSON.stringify({ folder: '', context: 8192, cacheMiB: 0, slots: 1, idleMinutes: 5, budgetGiB: 1, temperature: 0, prompt: '',
			endpoints: [{ model: 'scripted', url: 'http://127.0.0.1:' + server.address().port + '/v1', keyEnv: '' }] }));
		await open();
		await navigate('Plan', 'Goal planning');
		const view = page.locator('.sona-goal-planning:visible');
		const button = name => view.getByRole('button', { name, exact: true });
		const click = name => button(name).click({ timeout: 8000 });
		const confirm = name => page.locator('.monaco-dialog-box .monaco-button').filter({ hasText: name }).first().click({ timeout: 8000 });
		const field = label => view.getByLabel(label, { exact: true });
		writeFileSync(join(shop, 'Cargo.toml'), 'private fixture content');
		await click('Detect project tools');
		await view.getByText('Cargo.toml', { exact: true }).waitFor();
		await field('Session goal').fill(goal);
		await field('Requirement').fill(rule);
		await click('Save draft');
		await field('Session goal').fill('Changed');
		await click('Restore saved draft');
		await confirm('Restore');
		await until('restored', async () => await field('Session goal').inputValue() === goal);
		ok('draft stays local and restores without agents', !calls.length && !existsSync(join(H, 'starts')));
		await field('Planning model').selectOption({ index: 1 });
		await click('Propose work…');
		await confirm('Send');
		await view.getByText(/response was truncated/).waitFor({ timeout: 12000 });
		ok('truncation is explicit and retains the original draft', await field('Requirement').inputValue() === rule && calls.length === 1);
		await click('Propose work…');
		await confirm('Send');
		await field('Given').waitFor({ timeout: 12000 });
		ok('the planner receives only the explicit scope over the tool-free route', !calls[0].tools && calls[0].max_tokens === 4096 && calls[0].messages.at(-1).content.includes(goal) && calls[0].messages.at(-1).content.includes('Cargo.toml') && !JSON.stringify(calls).includes('private fixture content') && !JSON.stringify(calls).includes(shop));
		ok('proposal carries the rule and acceptance scenario', await field('Requirement').inputValue() === rule && await field('Then').inputValue() === 'Exactly one succeeds');
		ok('a fenced proposal includes the verification contract', await field('Expected evidence').inputValue() === 'One admission and one rejection');
		await field('Expected evidence').scrollIntoViewIfNeeded();
		await picture('goal-verification');
		await click('Continue to Tasks');
		const dependency = field('1 · Reserve seats atomically');
		await dependency.uncheck();
		await field('Write scope (advisory)').last().fill('src/enrollment/race.test.ts');
		await click('Continue to Review');
		await click('Approve as human');
		await click('Continue to Team');
		await click('Continue to Plan');
		ok('same-stage scope overlap warns without blocking review', await view.getByText(/overlapping write scopes/).isVisible() && await button('Review launch…').isEnabled());
		await click('3 Tasks');
		await dependency.check();
		await click('Continue to Review');
		await click('Request agent review…');
		await confirm('Send');
		await view.getByText('Check remaining capacity too.').waitFor();
		ok('changes requested blocks team formation', await button('5 Team').isDisabled() && !existsSync(join(H, 'starts')));
		await click('3 Tasks');
		await field('Done when').last().fill('Check both responses, stored enrollment and remaining capacity');
		await click('Continue to Review');
		await click('Request agent review…');
		await confirm('Send');
		await button('Continue to Team').waitFor({ timeout: 12000 });
		ok('approval covers the edited work and grants no execution rights', calls[3].messages.at(-1).content.includes('remaining capacity') && calls[3].max_tokens === 512 && !calls[3].tools && !existsSync(join(H, 'starts')));
		await button('Continue to Team').scrollIntoViewIfNeeded();
		await picture('goal-review');
		await click('Continue to Team');
		for (const picker of await field('Host').all()) { await picker.selectOption('claude'); }
		await click('Continue to Plan');
		ok('reviewed tasks are arranged in dependency order', await view.getByText('Stage 2').count() === 1 && await view.getByText(/overlapping write scopes/).count() === 0 && !existsSync(join(H, 'starts')));
		await picture('goal-plan');
		await click('Review launch…');
		await click('Start 2 members');
		const plan = page.locator('.sona-plan:visible');
		const task = id => plan.locator('article[data-task="' + id + '"]');
		await until('two agents and plan', async () => await plan.isVisible() && agent('developer')?.state === 'idle' && agent('tester')?.state === 'idle');
		const session = sessions()[0];
		const record = () => JSON.parse(readFileSync(join(session, 'sona.json'), 'utf8'));
		const saved = record();
		ok('session adopts the reviewed goal and spec with the team', saved.goal === goal && saved.plan.specs[0].history[0].planningReview.by === 'Model · scripted' && saved.plan.tasks[0].links[0] === 'SPEC-001 v1 REQ-001' && saved.agents.map(a => a.work.roleId).join() === 'developer,tester');
		ok('launch grants no task senders and assigns no objective', saved.agents.every(a => !a.work.objective && !a.tasksFrom.length) && !status().requests.length);
		ok('task card and saved work reference the same spec check', saved.plan.tasks[0].checks.join() === 'SPEC-001 v1 V-001' && (await task(1).innerText()).includes('Submit synchronized requests'));
		await picture('goal-task');
		await task(1).getByRole('button', { name: /^Assign to / }).click();
		const brief = () => readFileSync(join(session, 'briefs/developer'), 'utf8');
		await until('versioned assignment', () => record().agents[0].work.planTask === 1 && brief().includes('SPEC-001 v1 REQ-001'));
		ok('only the ready owner receives the linked scenario', brief().includes(goal) && brief().includes('Exactly one succeeds') && brief().includes('preserve capacity') && await task(2).getAttribute('data-state') === 'Waiting');
		ok('brief includes the check, expected evidence, invariants and advisory scope', ['SPEC-001 v1 V-001', 'One admission and one rejection', 'Capacity stays nonnegative', 'src/enrollment/', 'Atomic reservation'].every(text => brief().includes(text)));
		await task(1).getByText('Verify & complete').click();
		const evidence = plan.getByLabel('Evidence for SPEC-001 v1 V-001');
		const recordResults = () => plan.getByText('Record results…').click();
		await evidence.fill('bad\u200bresult');
		await recordResults();
		await plan.getByText(/without control characters/).waitFor({ timeout: 8000 });
		ok('invalid evidence is rejected before saving', !record().plan.tasks[0].done);
		await plan.getByText('Cancel', { exact: true }).click();
		ok('cancelled verification does not release dependent work', !record().plan.tasks[0].done && await task(2).getAttribute('data-state') === 'Waiting');
		await task(1).getByText('Verify & complete').click();
		await evidence.fill('Barrier test observed one admission');
		await plan.getByLabel('Result for SPEC-001 v1 V-001').selectOption('pass');
		await recordResults();
		await confirm('Complete task');
		await until('dependent ready', async () => await task(2).getAttribute('data-state') === 'Ready');
		ok('verification releases the dependent task without dispatching', record().plan.tasks[0].evidence.includes('Barrier test') && !record().agents[1].work.planTask);
		await plan.getByText('Plan from goal…').click();
		await field('Requirement').fill('Reject duplicate requests');
		await click('Continue to Specs');
		for (const [key, value] of [['Specification title', 'Duplicates'], ['Given', 'A student has a seat'], ['When', 'The same request arrives twice'], ['Then', 'Keep one enrollment'], ['Check title', 'Repeat request'], ['Verification method', 'Repeat a request and compare seat counts'], ['Expected evidence', 'One occupied seat']]) { await field(key).fill(value); }
		await click('Continue to Tasks');
		await field('Objective').fill('Handle repeated requests');
		await field('Done when').fill('One seat is occupied');
		await click('Continue to Review');
		await click('Approve as human');
		await click('2 Specs');
		await field('Then').fill('Keep exactly one enrollment');
		ok('editing a scenario invalidates human approval', await button('5 Team').isDisabled());
		await click('4 Review');
		await click('Approve as human');
		await click('Continue to Team');
		await click('Continue to Plan');
		await click('Adopt plan…');
		await confirm('Adopt');
		await until('updated plan', () => record().plan.tasks.length === 3);
		const updated = record().plan;
		ok('manual adoption preserves completed work and the roster', updated.tasks[0].done && updated.tasks[2].owner === 'developer' && updated.tasks[2].links[0] === 'SPEC-002 v1 REQ-001' && starts().length === 2 && calls.length === 4);
		await navigate('Design', 'Specs');
		const specs = page.locator('.sona-specs:visible');
		await specs.getByRole('button', { name: 'Revise', exact: true }).first().click();
		await specs.getByLabel('Expected evidence').fill('One admission and zero seats left');
		await specs.getByText('Save draft', { exact: true }).scrollIntoViewIfNeeded();
		await picture('goal-spec-revision');
		await specs.getByText('Save draft', { exact: true }).click();
		await specs.getByText('Adopt v2', { exact: true }).click();
		await specs.getByText('Approved v2', { exact: true }).waitFor();
		const history = record().plan.specs[0].history;
		ok('revision versions verification with the spec and retains prior evidence', history[0].verification[0].expectedEvidence === 'One admission and one rejection' && history[1].verification[0].expectedEvidence === 'One admission and zero seats left' && record().plan.tasks[0].checks[0] === 'SPEC-001 v1 V-001' && record().plan.tasks[0].evidence.includes('Barrier test'));
		await navigate('Plan', 'Plan and merge requests');
		await task(2).getByText('Edit', { exact: true }).click();
		await plan.getByText('Save task', { exact: true }).click();
		await task(2).getByText(/^SPEC-001 v2 V-001/).waitFor();
		const relinked = record().plan.tasks[1];
		ok('editing a pending task relinks checks and preserves deliverables', relinked.checks[0] === 'SPEC-001 v2 V-001' && relinked.deliverables[0] === 'Race test' && relinked.links[0] === 'SPEC-001 v2 REQ-001');
		const original = record().plan.tasks[0].verification;
		ok('relink alone keeps the dependent waiting on the previous check', await task(2).getAttribute('data-state') === 'Waiting' && original[0].checks[0].check === 'SPEC-001 v1 V-001');
		await task(2).getByText('Accept & continue…').scrollIntoViewIfNeeded();
		await picture('verification-prerequisite');
		await task(2).getByText('Accept & continue…').click();
		const reason = page.locator('.quick-input-widget:visible input').first();
		await reason.fill('The saved barrier test already checked remaining capacity');
		await reason.press('Enter');
		await until('explicitly accepted', async () => await task(2).getAttribute('data-state') === 'Ready');
		const decision = record().plan.tasks[1].prerequisiteDecisions[0];
		ok('acceptance binds the reason to both sets of versioned references', decision.reason.includes('barrier') && decision.previousRefs.length === 2 && decision.currentRefs.every(k => k.includes(' v2 ')));
		await navigate('Design', 'Specs');
		await specs.getByRole('button', { name: 'Revise', exact: true }).first().click();
		await specs.getByLabel('Expected evidence').fill('One admission with a rejection log');
		await specs.getByText('Save draft', { exact: true }).click();
		await specs.getByText('Adopt v3', { exact: true }).click();
		await specs.getByText('Approved v3', { exact: true }).waitFor();
		await navigate('Plan', 'Plan and merge requests');
		await task(2).getByText('Re-verify T1').click();
		await confirm('Reopen');
		await plan.getByText('Save task', { exact: true }).click();
		await until('relinked prerequisite', () => record().plan.tasks[0].checks[0].includes(' v3 '));
		const reopened = record().plan.tasks[0];
		ok('a newer revision expires acceptance and re-verification preserves history only', !reopened.done && !reopened.evidence && JSON.stringify(original) === JSON.stringify(reopened.verification) && await task(2).getAttribute('data-state') === 'Waiting');
		await until('reopened task ready for reassignment', async () => await task(1).getAttribute('data-state') === 'Ready', 5);
		await task(1).getByRole('button', { name: /^Assign to / }).click();
		await until('new prerequisite brief', () => brief().includes('SPEC-001 v3 V-001'));
		ok('re-verification requires a fresh assignment and uses the new check', !record().agents[0].work.reached && !record().plan.tasks[0].done);
	} finally { server.close(); }
}


async function verification() {
	const git = (...args) => execFileSync('git', ['-C', shop, '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { encoding: 'utf8' }).trim();
	git('init', '-q', '-b', 'trunk');
	writeFileSync(join(shop, 'check.sh'), 'printf "%s" "$1" > ../ran\nprintf "\\033[31mMismatch\\033[0m\\000\\n"\nexit 7\n');
	git('add', '.');
	git('commit', '--no-gpg-sign', '-qm', 'fixture');
	const head = git('rev-parse', 'HEAD');
	await open();
	if (pictures && !wide) { await page.evaluate(() => window.resizeTo(1480, 1120)); }
	await navigate('Plan', 'Goal planning');
	const view = page.locator('.sona-goal-planning:visible');
	const field = label => view.getByLabel(label, { exact: true });
	const click = name => view.getByRole('button', { name, exact: true }).click({ timeout: 10000 });
	const confirm = name => page.locator('.monaco-dialog-box .monaco-button').filter({ hasText: name }).first().click({ timeout: 9000 });
	await field('Session goal').fill('Preserve text on export');
	await field('Requirement').fill('Preserve accented characters');
	await click('Continue to Specs');
	for (const [key, value] of [['Specification title', 'Export'], ['Given', 'An accented name'], ['When', 'Exported as CSV'], ['Then', 'The name matches exactly'],
		['Check title', 'Text round trip'], ['Verification method', 'Compare the exported name with the original'], ['Expected evidence', 'Identical UTF-8 bytes'], ['Check invariants (one per line)', 'No missing accents']]) { await field(key).fill(value); }
	await field('Check kind').selectOption('command');
	if (process.env.PART === '34') {
		for (const title of ['Header', 'Column order', 'Newline']) {
			await click('Add verification check');
			await field('Check title').last().fill(title);
			await field('Verification method').last().fill('Inspect the CSV ' + title);
			await field('Expected evidence').last().fill('Matches the reference sample');
		}
	}
	await click('Continue to Tasks');
	await click('Add task');
	await field('Requested role').last().selectOption('tester');
	for (const [i, title] of ['Implement CSV export', 'Test exported names'].entries()) {
		await field('Objective').nth(i).fill(title);
		await field('Done when').nth(i).fill('The exported name is unchanged');
		await view.getByText('Task details · optional').nth(i).click();
		await field('Write scope (advisory)').nth(i).fill(i ? 'src/export.test.ts' : 'src/');
	}
	if (process.env.PART === '34') {
		await field('Invariants').first().fill('Keep the first row');
		await field('Deliverables').first().fill('CSV writer');
		await view.locator('fieldset').filter({ hasText: 'Wait for completed tasks' }).last().getByRole('checkbox').check();
	}
	for (const name of ['Continue to Review', 'Approve as human', 'Continue to Team']) { await click(name); }
	for (const picker of await field('Host').all()) { await picker.selectOption('claude'); }
	for (const box of await field('Separate Git worktree').all()) { await box.uncheck(); }
	for (const name of ['Continue to Plan', 'Review launch…', 'Start 2 members']) { await click(name); }
	const plan = page.locator('.sona-plan:visible');
	const task = id => plan.locator('article[data-task="' + id + '"]');
	const assign = async id => {
		await task(id).getByRole('button', { name: /^Assign to / }).click({ timeout: 12000 });
	};
	const verify = () => task(1).getByText('Verify & complete').click({ timeout: 9000 });
	await until('two agents in a shared checkout', async () => await plan.isVisible() && agent('developer')?.state === 'idle' && agent('tester')?.state === 'idle');
	const session = sessions()[0], record = () => JSON.parse(readFileSync(join(session, 'sona.json'), 'utf8')), saved = () => record().plan.tasks[0];
	const brief = () => readFileSync(join(session, 'briefs/developer'), 'utf8');
	await assign(1);
	await until('captured baseline', () => record().agents[0].work.assignmentBase === head);
	if (process.env.PART === '34') { return independentVerification({ plan, task, session, saved, record, confirm }); }
	await assign(2);
	await page.getByText('Overlapping writes in a shared checkout', { exact: true }).waitFor({ timeout: 8000 });
	await picture('verification-overlap');
	await confirm('Cancel');
	ok('overlapping dispatch awaits explicit approval', !record().agents[1].work.planTask);
	await assign(2);
	await confirm('Assign anyway');
	await until('accepted overlap', () => record().agents[1].work.planTask === 2);
	ok('operator may explicitly allow overlap', record().agents.every(a => a.work.assignmentBase === head));
	await task(2).getByText('Withdraw objective').click();
	await until('withdrawn', () => !record().agents[1].work.planTask);
	mkdirSync(join(shop, 'src'));
	writeFileSync(join(shop, 'src/export.ts'), 'export {};\n');
	writeFileSync(join(shop, 'README.md'), '# export\n');
	await verify();
	const evidence = plan.getByLabel('Evidence for SPEC-001 v1 V-001');
	const result = plan.getByLabel('Result for SPEC-001 v1 V-001');
	const submit = async (summary, stage, action) => {
		await evidence.fill(summary);
		if (stage) { await result.selectOption('fail'); await plan.getByLabel('Failure stage').selectOption(stage); }
		await plan.getByText('Record results…').click();
		await confirm(action);
	};
	await plan.getByText(/Outside write scope/).waitFor({ timeout: 8000 });
	ok('scope audit labels observed edits and reports the unexpected file', (await plan.innerText()).includes('authorship unknown') && (await plan.innerText()).includes('README.md'));
	await submit('Need the source sample', '', 'Record attempt');
	await until('inconclusive', () => saved().verification?.length === 1);
	ok('inconclusive evidence retains the assignment', !saved().done && record().agents[0].work.planTask === 1);
	await verify();
	await plan.getByText('Optional operator check').click();
	const input = plan.getByLabel('Check command');
	const run = () => plan.getByText('Run check in terminal…').click();
	await input.fill('echo one\necho two');
	await run();
	await plan.getByText(/one command line/).waitFor({ timeout: 6000 });
	ok('multiline command blocked before a terminal opens', !existsSync(join(H, 'ran')));
	const command = '/bin/sh check.sh "literal ; $HOME"';
	await input.fill(command);
	const operator = async () => {
		await run();
		await page.locator('.terminal-wrapper:visible .xterm-helper-textarea:focus').waitFor({ timeout: 9000 });
		await until('operator running', () => execFileSync('ps', ['-axww', '-o', 'command='], { encoding: 'utf8' }).split('\n')
			.some(line => line.includes('check-task.mjs') && line.includes(shop) && line.includes(command)), 10);
		await sleep(350);
	};
	await operator();
	ok('opening the terminal alone runs no check', !existsSync(join(H, 'ran')));
	await page.keyboard.type('x');
	await plan.getByText(/Cancelled or interrupted/).waitFor({ timeout: 9000 });
	ok('typing cancels without a side effect', !existsSync(join(H, 'ran')));
	await operator();
	await picture('verification-terminal');
	await page.keyboard.press('Enter');
	await plan.getByText(/Exit 7/).waitFor({ timeout: 10000 });
	ok('only Enter runs the literal arguments in the selected workspace', readFileSync(join(H, 'ran'), 'utf8') === 'literal ; $HOME');
	await page.click('.part.panel [aria-label^="Hide Panel"]');
	await plan.getByText('Changed paths').click();
	await evidence.fill('Accented name changed in export');
	await result.selectOption('fail');
	await plan.getByLabel('Failure stage').selectOption('implementation');
	await picture('verification-results');
	await submit('Accented name changed in export', 'implementation', 'Reopen task');
	await until('failed implementation', () => saved().verification.length === 2);
	const attempt = saved().verification[1], check = attempt.checks[0];
	ok('recorded exit, sanitized output and scope refer to this checkout', check.exitCode === 7 && check.output.trim() === 'Mismatch' && check.command === command &&
		attempt.scope.outside.join() === 'README.md' && attempt.scope.changed.includes('src/export.ts') && attempt.commit === head);
	ok('implementation failure reopens without dispatch or active evidence', !saved().done && !saved().evidence && !record().agents[0].work.planTask);
	await assign(1);
	await until('repair brief', () => brief().includes('Accented name changed'));
	ok('repair brief cites the failed check and invariant only', brief().includes('V-001') && brief().includes('No missing accents') && !brief().includes('Mismatch') && !brief().includes('source sample'));
	await verify();
	await submit('Awaiting sample from operator', '', 'Record attempt');
	await until('pending repair evidence', () => saved().verification.length === 3);
	await task(1).getByText('Verify & complete').waitFor();
	ok('an inconclusive retry keeps the repair brief and assignment active', await task(1).getByText('Verify & complete').isEnabled() && brief().includes('Accented name changed'));
	await verify();
	await submit('Need a separate fixture before export', 'planning', 'Review plan');
	await plan.getByText(/release the planning hold/).waitFor({ timeout: 9000 });
	ok('planning failure holds until a reviewed edit', saved().planningHold && !record().agents[0].work.planTask);
	await plan.getByLabel('Reached when', { exact: true }).fill('Compare the exported name with the fixture');
	await plan.getByText('Save task').click();
	await assign(1);
	await verify();
	await submit('Clarify whether normalization is allowed', 'specification', 'Revise spec');
	const specs = page.locator('.sona-specs:visible');
	await specs.getByText(/Review failed verification/).first().waitFor({ timeout: 10000 });
	await picture('verification-revision');
	ok('specification failure opens a versioned draft with the exact check and requirement', !!record().plan.specs[0].draft && (await specs.innerText()).includes('SPEC-001 v1 REQ-001') && (await specs.innerText()).includes('Clarify whether normalization'));
	await specs.getByLabel('Expected evidence').fill('Exactly the same bytes before normalization');
	await specs.getByText('Save draft', { exact: true }).click();
	await navigate('Plan', 'Plan and merge requests');
	await until('affected tasks held', async () => await task(2).getAttribute('data-state') === 'Waiting');
	ok('draft blocks other tasks sharing the check', (await task(2).innerText()).includes('Waiting for revision'));
	await navigate('Design', 'Specs');
	await specs.getByText('Adopt v2', { exact: true }).click();
	await specs.getByText('Approved v2', { exact: true }).waitFor();
	await navigate('Plan', 'Plan and merge requests');
	await task(1).getByText('Edit', { exact: true }).click();
	await plan.getByText('Save task', { exact: true }).click();
	await until('relinked', () => saved().checks[0].includes(' v2 '));
	await assign(1);
	await verify();
	await plan.getByLabel('Evidence for SPEC-001 v2 V-001').fill('Fixture matches the original bytes');
	await plan.getByLabel('Result for SPEC-001 v2 V-001').selectOption('pass');
	await plan.getByText('Record results…').click();
	await confirm('Complete task');
	await until('task verified', () => saved().done);
	ok('verification against v2 preserves all v1 attempts', saved().verification.length === 6 && JSON.stringify(attempt) === JSON.stringify(saved().verification[1]) && saved().verification[5].checks[0].check === 'SPEC-001 v2 V-001');
	await task(1).locator('.verification-history').nth(1).locator('summary').click();
	await picture('verification-history');
}

async function independentVerification({ plan, task, session, saved, record, confirm }) {
	const button = name => plan.getByRole('button', { name, exact: true });
	const request = () => task(1).getByText('Request verification…').click({ timeout: 9000 });
	const questions = () => status().requests.filter(r => r.from === 'sona' && r.kind === 'ask');
	const input = page.locator('.quick-input-widget input:visible').first();
	const choices = page.locator('.quick-input-list .monaco-list-row:visible');
	await request();
	await plan.getByText(/Connect as sona in Chat/).waitFor({ timeout: 6000 });
	ok('unpaired verification sends nothing', !questions().length);
	await command('Agents: Direct Messaging Access');
	await until('access for sona', async () => await input.inputValue() === 'sona', 8);
	await input.press('Enter');
	await choices.filter({ hasText: 'Connect as sona' }).first().click();
	await operatorReply(session, 'allow pair_', 'yes');
	writeFileSync(join(shop, 'README.md'), 'Shared edit');
	const begin = async () => {
		await until('tester ready', () => agent('tester')?.state === 'idle');
		await request();
		await choices.filter({ hasText: '@tester' }).waitFor({ timeout: 9000 });
		if (await choices.filter({ hasText: '@developer' }).count()) { throw new Error('Owner offered as verifier'); }
		await choices.filter({ hasText: '@tester' }).click();
		await button('Send batch 1…').waitFor({ timeout: 7000 });
	};
	const send = async i => {
		const count = questions().length;
		const el = button('Send batch ' + i + '…');
		await el.click({ timeout: 12000 });
		await confirm('Send batch');
		const next = await until('exact new verification question', () => questions()[count], 10);
		const text = next.parts[0].text;
		const body = JSON.parse(text.split('\n').at(-1));
		if (next.to !== 'tester' || !text.includes(next.id) || text.length > 4000 || !text.includes('No sandbox') ||
			body.owner !== 'developer' || body.scope.outside.join() !== 'README.md' || body.invariants[0] !== 'Keep the first row' ||
			body.deliverables[0] !== 'CSV writer' || body.requirements[0].id !== 'SPEC-001 v1 REQ-001' || body.checks.length !== body.keys.length) {
			throw new Error('Wrong verifier, scope or incomplete criteria');
		}
		return { ...next, keys: body.keys };
	};
	const reply = async (q, failure = false, wrong = false) => {
		const checks = q.keys.map((check, i) => ({ check, status: failure && !i ? 'fail' : 'pass', summary: failure && !i ? 'Missing CSV header' : 'Matches the sample' }));
		const text = JSON.stringify({ turn: wrong ? 'other' : q.id, checks, ...failure ? { failureStage: 'implementation' } : {} });
		hook('tester', 'tool');
		tool('tester', 'answer', { id: q.id, outcome: 'reply', text });
		hook('tester', 'stop');
		await until('answer received by broker', () => questions().some(r => r.id === q.id && r.state === 'answered'), 12);
	};
	await begin();
	ok('owner excluded and both complete batches previewed before sending', !questions().length && await button('Send batch 2…').isDisabled() &&
		await plan.locator('pre.verifier-message').count() === 2 && (await plan.innerText()).includes('No sandbox'));
	if (pictures) {
		await page.locator('.notifications-toasts').getByText(/Connected as sona in/).first().waitFor({ state: 'hidden', timeout: 15000 });
		await picture('independent-preview');
	}
	await button('Send batch 1…').click();
	await confirm('Cancel');
	ok('cancelling a send creates no question', !questions().length);
	const bad = await send(1);
	ok('paired ask matches the approved preview exactly', bad.parts[0].text === await plan.locator('pre.verifier-message').first().textContent());
	await reply(bad, false, true);
	await plan.getByText(/Cannot use this reply/).waitFor({ timeout: 9000 });
	ok('wrong turn cannot unlock the next batch or propose a verdict', await button('Send batch 2…').isDisabled() && await button('Review findings…').isDisabled() && !saved().verification);
	await button('Back to Plan').click();
	const review = async failure => {
		await begin();
		const first = await send(1);
		const total = questions().length;
		await reply(first, failure);
		await until('second batch eligible', async () => await button('Send batch 2…').isEnabled(), 10);
		if (total !== questions().length || !await button('Review findings…').isDisabled()) { throw new Error('Automatic second question or partial findings'); }
		const second = await send(2);
		if ([...first.keys, ...second.keys].join() !== saved().checks.join()) { throw new Error('Dropped or duplicated checks'); }
		await reply(second);
		await button('Review findings…').click({ timeout: 10000 });
		await plan.getByText(/Proposal from @tester/).waitFor({ timeout: 9000 });
	};
	await review(false);
	ok('all passes await human confirmation and the dependent stays gated', !saved().done && !saved().verification && record().agents[0].work.planTask === 1);
	writeFileSync(join(shop, 'new-file.txt'), 'State changed after the proposal');
	await button('Record results…').click();
	await plan.getByText(/Stale verification/).waitFor({ timeout: 8000 });
	ok('changed checkout rejects a previously complete proposal', !saved().verification);
	await button('Cancel').click();
	rmSync(join(shop, 'new-file.txt'));
	await review(true);
	ok('failure route is a proposal only', !saved().verification && await plan.getByLabel('Failure stage').inputValue() === 'implementation');
	await picture('independent-proposal');
	await button('Record results…').click();
	await confirm('Cancel');
	ok('declining the route keeps the assignment', !saved().verification && record().agents[0].work.planTask === 1);
	await button('Record results…').click();
	await confirm('Reopen task');
	await until('confirmed failure', () => saved().verification?.length === 1);
	const attempt = saved().verification[0];
	ok('confirmation binds both broker exchanges to the recorded verdict', attempt.proposal.messages.length === 2 && attempt.confirmedBy === 'You' && attempt.verifier === '@tester' &&
		attempt.failureStage === 'implementation' && !record().agents[0].work.planTask && !saved().done);
	await task(1).getByRole('button', { name: /^Assign to / }).click();
	await review(false);
	await button('Record results…').click();
	await confirm('Complete task');
	await until('operator released T2', async () => saved().done && await task(2).getAttribute('data-state') === 'Ready');
	ok('only confirmed v1 passes release the dependent without dispatching', saved().verification.length === 2 && saved().verification[1].checks.length === 4 &&
		!record().agents[1].work.planTask && questions().length === 7 && !existsSync(join(H, 'ran')));
	await task(1).locator('.verification-history').last().locator('summary').click();
	await picture('independent-history');
	const exchange = saved().verification[1].proposal.messages[1];
	await command('Developer: Reload Window');
	await sleep(2500);
	await window();
	await command('Agents: Plan');
	const history = page.locator('.sona-plan:visible article[data-task="1"] .verification-history').last();
	await history.locator('summary').click({ timeout: 12000 });
	const detail = await history.innerText();
	ok('reload retains confirmed exchange IDs without resending', detail.includes(exchange.request) && detail.includes(exchange.reply) &&
		detail.includes('Proposed by @tester · confirmed by You') && questions().length === 7);
}

async function launchTeam() {
	const git = (...args) => execFileSync('git', ['-C', shop, '-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { encoding: 'utf8' }).trim();
	git('init', '-q', '-b', 'trunk');
	const commit = () => git('commit', '--no-gpg-sign', '--allow-empty', '-qm', 'fixture');
	commit();
	await open();
	await navigate('Project', 'Teams');
	const root = page.locator('.sona-teams:visible'), button = name => root.getByRole('button', { name, exact: true });
	await root.getByLabel('Team', { exact: true }).selectOption({ label: 'Frontend feature · Starter' });
	const review = async () => {
		await button('Start Team…').click();
		await root.getByLabel('Provider for @builder').selectOption('claude');
		await button('Start 3 members').waitFor({ timeout: 10000 });
		return (await root.locator('.team-status').innerText()).split(' · ')[1];
	};
	const id = await review();
	const session = join(home, 'sessions', id), file = join(session, 'sona.json'), record = () => JSON.parse(readFileSync(file, 'utf8'));
	const checkout = shop + '-sona-' + id + '-builder';
	await picture('launch');
	commit();
	await button('Start 3 members').click();
	const dialog = page.locator('.monaco-dialog-box');
	await dialog.filter({ hasText: 'reviewed configuration changed' }).waitFor({ timeout: 10000 });
	ok('HEAD changes invalidate the review before writing or starting', !existsSync(file) && !existsSync(checkout) && !existsSync(join(H, 'starts')));
	await dialog.locator('.monaco-button').first().click();
	await review();
	const briefs = join(session, 'briefs'), blocked = join(briefs, 'reviewer');
	mkdirSync(briefs, { recursive: true });
	symlinkSync(join(shop, 'README.md'), blocked);
	await button('Start 3 members').click();
	await dialog.filter({ hasText: 'is a link' }).waitFor({ timeout: 12000 });
	ok('a blocked brief leaves a recoverable snapshot and no attempted terminals', record().team.pending.length === 3 && existsSync(join(checkout, '.git')) && !existsSync(join(H, 'starts')) && readFileSync(join(shop, 'README.md'), 'utf8') === '# shop\n');
	rmSync(blocked);
	await dialog.locator('.monaco-button').first().click();
	await button('Resume launch…').click();
	await button('Start 3 members').waitFor({ timeout: 10000 });
	ok('resume uses the frozen host and worktree', await root.getByLabel('Provider for @builder').isDisabled() && await root.getByLabel('Provider for @builder').inputValue() === 'claude');
	await button('Start 3 members').click();
	const names = ['lead', 'builder', 'reviewer'];
	const ready = () => names.every(n => agent(n)?.state === 'idle');
	await until('three members or launch error', async () => await dialog.isVisible() || ready());
	if (await dialog.isVisible()) { throw new Error(await dialog.innerText()); }
	const { agents, plan, team } = record();
	ok('launch resolves task permissions and isolates the builder', existsSync(join(checkout, '.git')) && agents[1].tasksFrom.join() === 'lead' && agents.every(a => a.host === 'claude') && starts().length === 3);
	ok('approved bindings and branch are saved before terminals', team.head === git('rev-parse', 'HEAD') && !team.pending.length && team.prepared.join() === 'builder' && plan.tasks[1].mr.target === 'trunk' && plan.tasks[1].mr.source === 'sona/' + id + '/builder' && plan.tasks[1].needs.join() === '1');
	await command('Agents: Save Session as Team');
	await root.locator('.team-message').filter({ hasText: 'Review the session copy' }).waitFor();
	await button('Save Team as…').click();
	const input = page.locator('.quick-input-widget:visible input').first();
	await input.fill('Next project');
	await input.press('Enter');
	const personal = join(home, 'teams.json');
	await until('session copy', () => existsSync(personal));
	const text = readFileSync(personal, 'utf8'), copy = JSON.parse(text).teams[0];
	ok('the copy carries slots, meetings and gates without runtime identifiers', copy.members[1].tasksFrom[0] === '@lead' && copy.orchestration.meetings[0].name === 'Kickoff' && copy.strategy.stages[1].reviewers.join() === '@reviewer' && ![id, H, team.head].some(s => text.includes(s)));
	await until('all agents recorded', () => record().running.length === 3);
	rmSync(personal);
	quit(); await ended(); await open(); await sleep(1000); await choose('Builder');
	await until('continued Team', () => starts().length === 6 && ready(), 60);
	ok('Continue Session restores the same worktree and remapped hosts after deleting the library', sessions().every(s => s === session) && record().team.head === team.head && existsSync(join(checkout, '.git')) && starts().length === 6);
}

async function personalTeams() {
	const file = join(home, 'teams.json'), library = () => JSON.parse(readFileSync(file, 'utf8'));
	await open(); await navigate('Project', 'Teams');
	const root = page.locator('.sona-teams:visible'), button = name => root.getByRole('button', { name, exact: true });
	const nameItem = async (label, name) => {
		await button(label).click();
		const input = page.locator('.quick-input-widget:visible input').first();
		await input.fill(name); await input.press('Enter');
	};
	const confirm = label => page.locator('.monaco-dialog-box .monaco-button').filter({ hasText: label }).first().click();
	await root.getByLabel('Team', { exact: true }).selectOption({ label: 'Review pair · Starter' });
	await root.locator('.team-status').filter({ hasText: 'Launch check' }).waitFor();
	await nameItem('Save Team as…', 'Personal pair');
	await button('Delete Team…').waitFor();
	ok('save an isolated Team in a non-Git folder', library().teams[0].members[0].isolated);
	await button('Strategy').click();
	await root.getByLabel('Objective', { exact: true }).first().fill('');
	await button('Members').click();
	ok('an invalid Strategy does not block saving Members', await button('Save').isDisabled() && await button('Save component…').isEnabled());
	await nameItem('Save component…', 'Pair');
	await button('Delete component…').waitFor();
	const data = library();
	data.teams.push({ ...data.teams[0], name: 'Second window' });
	writeFileSync(file, JSON.stringify(data));
	await until('external Team', async () => await root.locator('select[aria-label=Team] option').filter({ hasText: 'Second window' }).count() === 1, 10);
	await button('Strategy').click();
	ok('library changes refresh the list while keeping a local draft', await root.getByLabel('Objective', { exact: true }).first().inputValue() === '');
	await button('Members').click();
	await root.getByLabel('Remind once for an assigned objective').first().check();
	await nameItem('Save component…', 'Pair');
	await confirm('Overwrite');
	await root.locator('.team-message').filter({ hasText: 'Saved “Pair”' }).waitFor();
	ok('overwrite replaces one component by name', library().components.length === 1 && library().components[0].value[0].remind);
	await button('Delete component…').click();
	await page.locator('.quick-input-list .monaco-list-row:visible').filter({ hasText: 'Pair' }).first().click();
	await confirm('Delete');
	await until('component deleted', () => !library().components.length);
	await button('Delete Team…').click(); await confirm('Delete');
	await until('personal Team deleted', () => library().teams.length === 1);
	ok('deleting the component and Team preserves the other window’s entry', library().teams[0].name === 'Second window' && !existsSync(join(H, 'starts')));
	const first = page;
	await command('Agents: New Session');
	page = await until('second project window', () => browser.contexts()[0].pages().find(p => p !== first && p.url().includes('workbench')));
	await page.locator('.elastic-message-view:visible').first().waitFor({ timeout: 60000 });
	await navigate('Project', 'Teams');
	await page.locator('.sona-teams:visible').getByRole('button', { name: 'Save Team as…' }).click();
	const input = page.locator('.quick-input-widget:visible input').first();
	await input.fill('Shared planning'); await input.press('Enter');
	await until('the second window’s save', async () => await root.locator('select[aria-label=Team] option').filter({ hasText: 'Shared planning' }).count() === 1);
	ok('two open editors share personal Teams', library().teams.length === 2);
	await command('Agents: Start Team');
	await page.locator('.quick-input-list .monaco-list-row:visible').filter({ hasText: 'Shared planning' }).first().click();
	await page.locator('.team-sheet h2').filter({ hasText: 'Shared planning' }).waitFor();
	await page.locator('.team-sheet').getByRole('button', { name: 'Back to Teams' }).click();
	ok('the Agents picker reviews the selected Team without launching on cancel', !existsSync(join(H, 'starts')));
}

async function teams() {
	execFileSync('git', ['init', '-q', '-b', 'main', shop]);
	const file = join(home, 'teams.json'), library = () => JSON.parse(readFileSync(file, 'utf8'));
	await open();
	await navigate('Project', 'Teams');
	const root = page.locator('.sona-teams:visible'), status = root.locator('.team-status');
	const button = name => root.getByRole('button', { name, exact: true });
	const team = root.getByLabel('Team', { exact: true });
	const saveAs = async (label, name) => {
		await button(label).click();
		const input = page.locator('.quick-input-widget:visible input').first();
		await input.fill(name);
		await input.press('Enter');
		await root.locator('.team-message').filter({ hasText: 'Saved “' + name + '”' }).waitFor();
	};
	await status.filter({ hasText: 'Compatible' }).waitFor();
	ok('Team preview opens without writing personal configuration', !existsSync(file));
	await team.selectOption({ label: 'Frontend feature · Starter' });
	await status.filter({ hasText: '3 members' }).waitFor();
	await picture('teams');
	await button('Orchestration').click();
	await root.getByLabel('Schedule').selectOption('interval');
	await root.getByLabel('Every (minutes)').fill('0');
	ok('preflight blocks invalid meeting cadence', await button('Save Team as…').isDisabled());
	await root.getByLabel('Every (minutes)').fill('45');
	await saveAs('Save component…', 'Weekly review');
	ok('standalone schedule stores an interval and no active timer', library().teams.length === 0 && library().components[0].value.meetings[0].minutes === 45 && !('next' in library().components[0].value.meetings[0]));
	await saveAs('Save Team as…', 'UI review');
	ok('Team stores slot references without starting agents', library().teams[0].members[1].tasksFrom[0] === '@lead' && !existsSync(join(H, 'starts')));
	await button('Strategy').click();
	await root.getByLabel('Objective', { exact: true }).first().fill('Specify keyboard navigation');
	await navigate('Project', 'Roles');
	await navigate('Project', 'Teams');
	ok('draft survives changing editors', await root.getByLabel('Objective', { exact: true }).first().inputValue() === 'Specify keyboard navigation');
	await button('Save').click();
	await until('updated personal Team', () => library().teams[0].strategy.stages[0].title === 'Specify keyboard navigation');
	await team.selectOption({ label: 'Review pair · Starter' });
	await status.filter({ hasText: '2 members' }).waitFor();
	await button('Orchestration').click();
	await button('Use from…').click();
	await page.locator('.quick-input-list .monaco-list-row:visible').filter({ hasText: 'Weekly review' }).first().click();
	await status.filter({ hasText: 'Unknown slot' }).waitFor();
	ok('unresolved component bindings block a save and leave the saved Team alone', await button('Save Team as…').isDisabled() && library().teams.length === 1 && !existsSync(join(H, 'starts')));
}

async function navigation() {
	await open();
	const button = name => page.locator(`.part.activitybar .action-item:has(.action-label[aria-label^="${name}"])`).first();
	const badge = name => button(name).locator('.badge-content').textContent();
	await button('Plan').waitFor();
	const labels = await page.locator('.part.activitybar .composite-bar .action-item .action-label').evaluateAll(items => items.map(item => item.getAttribute('aria-label')));
	ok('six project destinations lead the activity bar', ['Agents', 'Project', 'Design', 'Plan', 'Automation', 'Monitor'].every((name, index) => labels[index]?.startsWith(name)));
	ok('grouped pages do not occupy extra buttons', ['Roles','Teams','Preview','Models','Tasks','Meetings','Needs You'].every(name => !labels.some(l => l?.startsWith(name))));
	await navigate('Plan', 'Agent delegations');
	await page.locator('.tab.active:has-text("Tasks")').waitFor();
	await button('Project').focus();
	for (let i = 0; i < 4; i++) { await page.keyboard.press('ArrowDown'); }
	await until('keyboard focus on Monitor', async () => button('Monitor').evaluate(e => e.contains(e.ownerDocument.activeElement)), 3);
	await page.keyboard.press('Enter');
	await page.locator('.tab.active:has-text("Monitor")').waitFor();
	ok('the keyboard opens Monitor from Tasks', true);
	await navigate('Plan', 'Agent delegations');
	await page.locator('.tab.active:has-text("Tasks")').waitFor();
	ok('the pages are reused', await page.locator('.part.editor .tab:has-text("Tasks")').count() === 1);
	await navigate('Automation', 'Events and Orchestrator');
	await page.locator('.tab.active:has-text("Events")').waitFor();
	ok('automation opens Events', true);
	await start('Architect'); await start('Reviewer', 'Architect');
	await until('running count', async () => await badge('Agents') === '2');
	await giveTask();
	await until('unfinished count', async () => await badge('Plan') === '1');
	ok('one active task, no alerts', !await badge('Monitor'));
	const groups = await page.locator('.editor-group-container').count();
	await button('Monitor').click();
	await page.locator('.tab.active:has-text("Monitor")').waitFor();
	ok('navigation keeps both terminals', await page.locator('.editor-group-container').count() === groups && starts().length === 2 && ['architect', 'reviewer'].every(name => agent(name)?.state !== 'gone'));
	const reviewer = agent('reviewer');
	if (!sessions().at(-1).startsWith(H + '/') || !(reviewer.pid > 1)) { throw new Error('expected the scripted reviewer'); }
	process.kill(reviewer.pid);
	await until('pending decision', async () => await badge('Monitor') === '1');
	await page.locator('.sona-live button.look:has-text("Review the parser.")').waitFor();
	ok('the Monitor badge matches Worth a Look', await page.locator('.sona-live button.look:visible').count() === Number(await badge('Monitor')));
	await row('Needs You', 'Review the parser.').click();
	await page.locator('.part.panel .decision:visible').waitFor();
	ok('an interrupted task still counts until resolved', await badge('Plan') === '1' && await badge('Agents') === '1');
	const operator = page.getByRole('button', { name: 'Open in Operator Terminal', exact: true }).last();
	const decisionId = status().requests[0].id;
	const prompting = () => execFileSync('ps', ['-axww', '-o', 'command='], { encoding: 'utf8' }).split('\n').some(line => line.includes('Press Enter to proceed') && line.includes(decisionId));
	const openDecision = async () => {
		await operator.click();
		await page.locator('.terminal-wrapper:visible .xterm-helper-textarea:focus').waitFor();
		await until('operator prompt', prompting);
	};
	await openDecision();
	ok('opening an operator terminal does not decide', status().requests[0].state === 'uncertain');
	await page.keyboard.type('cancel');
	await page.keyboard.press('Enter');
	await until('prompt closed', () => !prompting());
	ok('declining in the terminal leaves the request pending', status().requests[0].state === 'uncertain');
	await row('Needs You', 'Review the parser.').click();
	await openDecision();
	await page.keyboard.press('Enter');
	await until('operator close', () => status().requests[0].state === 'cancelled');
	ok('Enter in the operator terminal closes the selected task', !prompting());
	await picture('navigation');
	if (pictures) {
		const box = await page.locator('.part.sidebar').boundingBox();
		await page.screenshot({ path: join(pictures, 'navigation-detail.png'), clip: { x: 0, y: box.y, width: box.x + box.width, height: 410 } });
	}
}

async function operatorReply(own, action, reply, pause = 0) {
	const running = () => execFileSync('ps', ['-axww', '-o', 'command='], { encoding: 'utf8' }).split('\n')
		.some(line => line.includes('--home ' + own + ' client ' + action));
	await until('operator process ' + action, running, 10);
	const focus = page.locator('.part.panel .terminal-wrapper:visible .xterm-helper-textarea:focus');
	await focus.waitFor({ timeout: 6000 });
	await sleep(pause + 400);
	if (!running() || !await focus.count()) { throw new Error('Operator terminal changed'); }
	await page.keyboard.type(reply);
	await page.keyboard.press('Enter');
	await until('operator exit', () => !running(), 12);
	await page.locator('.part.panel .terminal-wrapper:visible').first().waitFor({ state: 'hidden', timeout: 8000 });
}

// Exercise the real visible terminal on our own disposable home only. No approval is sent by Sona.
async function messagingAccess() {
	execFileSync('git', ['init', '-q', shop]);
	const sub = join(shop, 'src');
	mkdirSync(sub);
	await open(undefined, [sub]);
	await start('Architect');
	const own = sessions().at(-1);
	const client = () => status(own).clients?.find(c => c.name === 'sona' && c.project === shop);
	const menu = async (label, name = 'sona') => {
		await row('Agents', 'Architect').focus();
		await command('Agents: Direct Messaging Access');
		const input = page.locator('.quick-input-widget input:visible').first();
		await until('participant prompt', async () => await input.inputValue() === 'sona', 8);
		await input.fill(name);
		await input.press('Enter');
		await page.locator('.quick-input-list .monaco-list-row:visible').filter({ hasText: label }).first().click({ timeout: 10000 });
	};
	await menu('Connect as architect', 'architect');
	await page.getByText(/A worker already owns architect/).first().waitFor({ timeout: 6000 });
	ok('worker name collision leaves the agent alone', !client() && agent('architect').state === 'idle');
	await menu('Connect as sona');
	await operatorReply(own, 'allow pair_', 'no');
	await page.getByText('The operator did not confirm this request.', { exact: true }).first().waitFor({ timeout: 6000 });
	ok('decline creates no route', !client());
	await menu('Connect as sona');
	await operatorReply(own, 'allow pair_', 'yes', 32000);
	await until('process approved', () => client()?.pid > 1);
	await page.getByText(/Connected as sona in/).first().waitFor({ timeout: 6000 });
	ok('pending socket survives the idle cutoff and a subfolder pairs at its Git root', client().project === shop && client().pid !== agent('architect').pid);
	await menu('Disconnect');
	await until('retained offline route', () => client()?.pid === null);
	await page.getByText(/Disconnected\. A registered route/).first().waitFor({ timeout: 6000 });
	ok('disconnect leaves the route in history', !!client());
	const connected = page.locator('.notifications-toasts').getByText(/Connected as sona in/).first();
	await connected.waitFor({ state: 'hidden', timeout: 15000 });
	await menu('Connect as sona');
	await operatorReply(own, 'allow pair_', 'yes');
	await connected.waitFor({ timeout: 6000 });
	await until('second approval', () => client()?.pid > 1);
	await menu('Revoke route');
	await operatorReply(own, 'revoke --exact sona ' + shop, 'revoke');
	await until('route removed', () => !client());
	ok('operator revokes the exact route', !client());
}

async function groups() {
	await open();
	if (pictures && !wide) { await page.evaluate(() => window.resizeTo(1480, 1040)); }
	await start('Architect');
	await start('Reviewer');
	await command('Agents: Chat');
	const sidebar = page.locator('.part.auxiliarybar .sona-dm:visible');
	const editor = page.locator('.part.editor .sona-dm:visible');
	const button = (name, area = sidebar) => area.getByRole('button', { name, exact: true });
	await button('New group…').click();
	const picker = page.locator('.quick-input-list .monaco-list-row:visible');
	for (const name of ['architect', 'reviewer']) {
		await picker.filter({ hasText: name }).locator('.monaco-checkbox').click();
	}
	await page.locator('.quick-input-widget .monaco-button:text-is("OK")').click({ timeout: 5000 });
	await page.getByText('Group name', { exact: false }).first().waitFor({ timeout: 5000 });
	const input = page.locator('.quick-input-widget input:visible').first();
	await input.fill('Grammar');
	await input.press('Enter');
	const draft = sidebar.getByLabel('Group post');
	await draft.fill('Local examples\nCover blanks');
	await button('Expand').click();
	const other = editor.getByLabel('Group post');
	await other.waitFor();
	ok('group shares its multiline draft across views', await other.inputValue() === await draft.inputValue());
	await other.press('Meta+Enter');
	await sidebar.locator('article').waitFor();
	ok('local group post reaches both views without pairing or waking anyone', !status().requests.length && !status().clients?.length && !await draft.inputValue());
	await button('Connect as sona…').click();
	await operatorReply(sessions()[0], 'allow pair_', 'yes');
	await until('paired', async () => await button('architect').isEnabled());
	await button('architect').click();
	await button('reviewer').click();
	await draft.fill('Which tests?');
	await button('Post and invite 2', editor).click();
	const first = await until('first turn', () => status().requests[0]);
	ok('ordered group starts with one targeted question and prior local context', first.from === 'sona' && first.to === 'architect' && first.parts[0].text.includes('Cover blanks') && status().requests.length === 1);
	await button('Cancel question').waitFor({ timeout: 6000 });
	if (!await button('Delete group…').isDisabled()) { throw new Error('Active turn permits deletion'); }
	if (pictures) {
		await page.locator('.notifications-toasts').getByText(/Connected as sona in/).first().waitFor({ state: 'hidden', timeout: 15000 });
		await picture('group-turn');
	}
	const reply = (q, text) => {
		hook(q.to, 'tool');
		tool(q.to, 'answer', { id: q.id, outcome: 'reply', text });
		hook(q.to, 'stop');
	};
	reply(first, 'Try **empty** first');
	const second = await until('second turn', () => status().requests.find(r => r.to === 'reviewer'));
	ok('second speaker receives the first answer with a distinct turn reference', second.from === 'sona' && second.parts[0].text.includes('Try **empty** first') && second.id !== first.id && second.parts[0].text.includes(second.id));
	await button('Cancel question').click();
	await until('cancelled', () => status().requests.some(r => r.id === second.id && r.state === 'cancelled'));
	ok('cancel is limited to the identified question', status().requests.find(r => r.id === first.id).state === 'answered');
	await button('Back').click();
	await until('workers idle', () => ['architect', 'reviewer'].every(n => agent(n).state === 'idle'));
	await command('Agents: Meetings');
	const panel = page.locator('.sona-meetings:visible');
	await button('New Meeting', panel).click();
	await panel.getByLabel('Meeting name').fill('Scope');
	await panel.getByLabel('Agenda').fill('Grammar risks');
	ok('paired client is available as meeting sender', await panel.getByLabel('Send as').inputValue() === '@sona');
	await button('Start Now', panel).click();
	ok('meeting waits for confirmation', status().requests.length === 2);
	await page.locator('.monaco-dialog-box .monaco-button:has-text("Send Invitations")').click();
	await sidebar.locator('article').filter({ hasText: 'Grammar risks' }).waitFor({ timeout: 10000 });
	const check = await until('meeting invitation', () => status().requests.find(r => r.parts[0].text.includes('Grammar risks')));
	ok('Start Now opens a protected group and invites one attendee', await button('Delete group…').isDisabled() && check.from === 'sona' && status().requests.length === 3);
	reply(check, 'One blocker');
	const next = await until('next attendee', () => status().requests.find(r => r.to !== check.to && r.parts[0].text.includes('Grammar risks')));
	ok('meeting attendees share only the meeting context', next.parts[0].text.includes('One blocker') && !next.parts[0].text.includes('Cover blanks'));
	reply(next, 'Ready');
	await panel.getByLabel('Decisions', { exact: true }).fill('Prioritize tests');
	await panel.getByLabel('Blockers', { exact: true }).fill('Missing cases');
	await panel.getByLabel('Proposed action items', { exact: true }).fill('Add samples');
	await button('Save minutes and adjourn', panel).click();
	await panel.getByText(/Round 1 · Ended/).waitFor({ timeout: 12000 });
	await sidebar.locator('article').filter({ hasText: 'Prioritize tests' }).waitFor();
	ok('minutes appear in the group and release the speaker controls', await button('architect').isEnabled() && status().requests.length === 4);
	await draft.fill('Afterwards');
	await button('Post locally').click();
	if (pictures) {
		await panel.locator('summary').filter({ hasText: 'Round 1 · Ended' }).click();
		await picture('group-minutes');
	}
	// Restart only the broker belonging to this disposable profile. A late
	// answer should still land in this group without advancing the queue.
	await until('ready for a final prompt', () => ['architect', 'reviewer'].every(n => agent(n).state === 'idle'));
	await button('architect').click();
	await button('reviewer').click();
	await draft.fill('Before restart');
	await button('Post and invite 2').click();
	const last = await until('last prompt', () => status().requests.find(r => r.parts[0].text.includes('Before restart')));
	await button('Cancel question').waitFor({ timeout: 6000 });
	const own = sessions()[0];
	const broker = () => Number(readFileSync(join(own, 'broker.pid'), 'utf8'));
	const pid = broker();
	if (!realpathSync(own).startsWith(home + '/') || !(pid > 1) ||
		execFileSync('ps', ['-ww', '-p', String(pid), '-o', 'command='], { encoding: 'utf8' }).trim() !== realpathSync(EM) + ' --home ' + own + ' broker') {
		throw new Error('Disposable broker identity changed');
	}
	process.kill(pid, 'SIGTERM');
	await until('broker recovery', () => broker() > 1 && broker() !== pid && status().requests.some(q => q.id === last.id), 15);
	reply(last, 'Recovered reply');
	await sidebar.locator('article').filter({ hasText: 'Recovered reply' }).waitFor({ timeout: 12000 });
	await button('Connect as sona…').waitFor({ timeout: 6000 });
	await button('Back').click();
	await button('Open group Grammar').click();
	ok('restarted broker routes the exact late answer without replaying the queue', status().requests.length === 5 && !(await sidebar.innerText()).includes('Recovered reply'));
	await command('Developer: Reload Window');
	await sleep(3000);
	await window();
	await command('Agents: Chat');
	await button('Open group Scope').click();
	await sidebar.locator('article').filter({ hasText: 'Afterwards' }).waitFor();
	const restored = (await sidebar.innerText()).includes('Missing cases');
	await button('Delete group…').click();
	const dialog = page.locator('.monaco-dialog-box:visible');
	await dialog.getByText('Cancel', { exact: true }).click({ timeout: 6000 });
	await button('Delete group…').click();
	await dialog.getByText('Delete group', { exact: true }).click({ timeout: 6000 });
	await button('Open group Grammar').waitFor({ timeout: 6000 });
	ok('adjourned group survives reload without replay until confirmed deletion', restored && status().requests.length === 5 && !await button('Open group Scope').count());
}

async function directMessages() {
	execFileSync('git', ['init', '-q', shop]);
	const sub = join(shop, 'src');
	mkdirSync(sub);
	await open(undefined, [sub]);
	await start('Architect');
	const own = sessions().at(-1);
	const direct = page.locator('.part.auxiliarybar .sona-dm:visible');
	const expanded = page.locator('.part.editor .sona-dm:visible');
	const list = direct.locator('.dm-contact');
	const button = (name, area = direct) => area.getByRole('button', { name, exact: true });
	const text = direct.locator('textarea');
	const questions = () => status(own).requests.filter(r => r.kind === 'ask' && r.from === 'sona');
	const client = () => status(own).clients?.find(c => c.name === 'sona' && c.project === shop);
	ok('Chat starts hidden', !await direct.count());
	await page.keyboard.press('Meta+Alt+b');
	await list.waitFor({ timeout: 8000 });
	ok('secondary sidebar opens one worker in a repository subfolder', await list.count() === 1 && (await list.innerText()).includes('Architect'));
	await page.keyboard.press('Meta+Alt+b');
	await direct.waitFor({ state: 'hidden', timeout: 5000 });
	await row('Agents', 'Architect').click({ button: 'right' });
	try {
		// BaseMenuActionViewItem ignores mouse-up for its first 100 ms to prevent accidental selection.
		await page.locator('.monaco-menu .action-label:text-is("Message...")').click({ delay: 150 });
		await text.waitFor({ timeout: 8000 });
	} catch (error) {
		// Report layout and menu state without printing any conversation or workspace text.
		const state = await page.evaluate(() => {
			const sidebar = document.querySelector('.part.auxiliarybar');
			return {
				viewport: [innerWidth, innerHeight], menuOpen: !!document.querySelector('.monaco-menu')?.getClientRects().length,
				sidebar: sidebar && [sidebar.clientWidth, sidebar.clientHeight],
				contacts: sidebar?.querySelectorAll('.dm-contact').length, room: !!sidebar?.querySelector('.dm-room'),
				composerHidden: sidebar?.querySelector('.dm-compose')?.hidden, textarea: !!sidebar?.querySelector('.sona-dm textarea')
			};
		}).catch(() => 'window unavailable');
		console.error('Chat after Message...', state);
		throw error;
	}
	ok('right-click opens read-only conversation', await button('Send').isDisabled() && !client());
	await picture('direct-read');
	const question = 'Which test covers this?\nPlease quote its name.';
	await text.fill(question);
	await button('Expand chat in editor').click();
	const edit = expanded.locator('textarea');
	await edit.waitFor();
	ok('expand shares a multiline draft', await edit.inputValue() === question);
	await edit.fill(question + ' Thanks.');
	await until('same draft in sidebar', async () => await text.inputValue() === question + ' Thanks.');
	await button('Connect as sona…').click();
	await operatorReply(own, 'allow pair_', 'yes');
	await until('approved in both views', async () => client()?.pid && await button('Send').isEnabled() && await button('Send', expanded).isEnabled());
	ok('approved as sona with just one worker', status(own).agents.length === 1 && client().project === shop);
	await button('Send', expanded).click();
	const first = await until('one question', () => questions()[0]);
	await button('Cancel question').waitFor({ timeout: 6000 });
	ok('one pending question and both composers clear', questions().length === 1 && first.to === 'architect' && first.parts[0].text === question + ' Thanks.' && !await text.inputValue() && !await edit.inputValue());
	await button('Back to conversations').click();
	await list.focus();
	hook('architect', 'tool');
	tool('architect', 'answer', { id: first.id, outcome: 'reply', text: 'test_empty_price <b>plain</b> **Checked** [link](command:open) ![image](https://example.invalid/test)\n\n[CI]: failing' });
	await until('worker has answered', () => questions()[0]?.state === 'answered', 8);
	await direct.locator('.dm-unread').waitFor({ timeout: 10000 });
	ok('a visible but unfocused editor leaves the answer unread', await direct.locator('.dm-unread').innerText() === '1');
	await list.click();
	await direct.locator('.dm-content').filter({ hasText: 'test_empty_price <b>plain</b>' }).waitFor();
	ok('answer renders as plain text and settles the question', !await direct.locator('.dm-content b').count() && !await button('Cancel question').count());
	const incoming = direct.locator('article[data-incoming] .dm-content');
	ok('both Chat views format replies with no links or images', await incoming.locator('strong').count() === 1 && await expanded.locator('.dm-content strong').count() === 1 && !await page.locator('.dm-content :is(a,b,img,button)').count());
	ok('both Chat views keep status lines beside formatted text', (await incoming.innerText()).includes('[CI]: failing') && (await expanded.locator('article[data-incoming] .dm-content').innerText()).includes('[CI]: failing'));
	await button('Raw text').click();
	ok('the sidebar can inspect exact source independently', (await incoming.innerText()).includes('**Checked** [link](command:open)') && !await incoming.locator('strong').count() && await expanded.locator('.dm-content strong').count() === 1);
	await button('Raw text').click();
	await picture('direct-answer');
	await sleep(350);
	await button('Back to conversations').click();
	ok('focused visible answer clears unread', !await direct.locator('.dm-unread').count());
	await list.click();
	await button('Note').click();
	await direct.locator('article[data-incoming] button').first().click();
	await text.fill('Thanks, noted.');
	await text.press('Meta+Enter');
	await direct.locator('.dm-content:text-is("Thanks, noted.")').waitFor({ timeout: 7000 });
	ok('threaded note quotes the answer without creating an obligation', questions().length === 1 && !await button('Cancel question').count() &&
		(await direct.locator('article.dm-out').last().locator('.dm-quote').innerText()).includes('test_empty_price'));
	await button('Question').click();
	await text.fill('Can we postpone this?');
	await button('Send').click();
	await button('Cancel question').click();
	await until('cancel reflected in EM', () => questions().some(q => q.state === 'cancelled'));
	ok('cancel targets only the open question', questions()[0].state === 'answered');
	await text.fill('Which branch should we review?');
	await button('Send').click();
	await button('Cancel question').waitFor({ timeout: 8000 });
	const unanswered = await until('open question', () => questions().find(q => q.state === 'open'));
	hook('architect', 'tool');
	for (let i = 0; i < 3; i++) { hook('architect', 'stop'); }
	await until('two unanswered reminders', () => questions().some(q => q.id === unanswered.id && q.state === 'escalated'));
	await button('Needs You').waitFor({ timeout: 8000 });
	await button('Needs You', expanded).waitFor({ timeout: 8000 });
	ok('an escalated question leaves both pending lists', !await button('Cancel question').count() && !await button('Cancel question', expanded).count());
	await button('Needs You').click();
	const card = page.locator('.part.panel .decision:visible').filter({ hasText: 'Which branch should we review?' });
	await card.waitFor({ timeout: 8000 });
	ok('Chat opens the matching decision without acting', questions().find(q => q.id === unanswered.id)?.state === 'escalated');
	ok('question decisions explain asking again and closing without a reply', (await card.innerText()).includes('Ask Architect the same question again.') && (await card.innerText()).includes('No reply will be required.'));
	await picture('direct-decision');
	await card.getByRole('button', { name: 'Open in Operator Terminal', exact: true }).first().click();
	await page.locator('.part.panel .terminal-wrapper:visible .xterm-helper-textarea:focus').waitFor({ timeout: 8000 });
	await until('retry confirmation', () => execFileSync('ps', ['-axww', '-o', 'command='], { encoding: 'utf8' }).split('\n')
		.some(line => line.includes('Press Enter to proceed') && line.includes(own) && line.includes('retry') && line.includes(unanswered.id)));
	await page.keyboard.press('Enter');
	await until('same question reopened', () => questions().some(q => q.id === unanswered.id && q.state === 'open' && q.attempt === 2));
	await button('Cancel question').waitFor({ timeout: 8000 });
	await button('Cancel question', expanded).waitFor({ timeout: 8000 });
	ok('operator retry restores both Chat views for the same ID', !await button('Needs You').count() && !await button('Needs You', expanded).count());
	await button('Cancel question').click();
	await until('retried question withdrawn', () => questions().some(q => q.id === unanswered.id && q.state === 'cancelled'));
	await button('Show live agent').click();
	await page.locator('.editor-group-container.active .tab.active:has-text("architect")').waitFor();
	await command('Agents: Chat');
	await button('Manage access').click();
	await page.locator('.quick-input-list .monaco-list-row:visible').filter({ hasText: 'Disconnect' }).first().click();
	await until('disconnect', async () => client()?.pid === null && await button('Send').isDisabled() && !!await button('Connect as sona…').count());
	ok('disconnect preserves history and worker', await direct.locator('.dm-content').count() >= 5 && starts().length === 1);
	const draft = 'After restarting\ncheck the second branch.';
	await text.fill(draft);
	await button('Back to conversations').click();
	await button('As sona').click();
	const input = page.locator('.quick-input-widget input:visible').first();
	await input.fill('other');
	await input.press('Enter');
	await button('As other').waitFor();
	await list.click();
	ok('a different participant has separate history, approval and draft', !await text.inputValue() && !await direct.locator('article').count() && !!await button('Connect as other…').count());
	await button('Back to conversations').click();
	await button('As other').click();
	await input.fill('sona');
	await input.press('Enter');
	await button('As sona').waitFor();
	await list.click();
	hook('architect', 'tool'); // Take the note before ending this turn.
	hook('architect', 'stop');
	await until('agent rests', () => agent('architect').state === 'idle', 8);
	await command('Developer: Reload Window');
	await sleep(3000);
	await window();
	await row('Agents', 'Architect').waitFor({ timeout: 15000 });
	await command('Agents: Chat');
	await list.click();
	await until('restored history', async () => await direct.locator('article').count() >= 5);
	ok('reload restores draft and history without enabling Send', await text.inputValue() === draft && await button('Send').isDisabled());
	tool('architect', 'tell', { to: 'sona', text: 'A note while disconnected.' });
	await direct.locator('.dm-content:text-is("A note while disconnected.")').waitFor({ timeout: 8000 });
	ok('the disconnected route still receives notes', client().pid === null);
	process.kill(agent('architect').pid);
	await direct.locator('.dm-title:has-text("Offline")').waitFor({ timeout: 10000 });
	ok('offline history cannot restart a worker', await button('Show live agent').isDisabled() && await text.inputValue() === draft && starts().length === 1);
	await picture('direct-offline');
}

async function composer() {
	await open();
	await start('Architect');
	await start('Reviewer', 'Architect');
	const compose = async (line, cancel = false) => {
		await command('Agents: Send Message');
		await page.locator('.quick-input-list .monaco-list-row:has-text("Architect")').first().click();
		const input = page.locator('.quick-input-widget input:visible').first();
		await input.fill(line);
		await input.press('Enter');
		const confirmation = page.locator('.monaco-dialog-box');
		await confirmation.waitFor({ timeout: 8000 });
		if (cancel) { await page.keyboard.press('Escape'); }
		else { await confirmation.locator('.monaco-button:has-text("Send")').click(); }
		await confirmation.waitFor({ state: 'hidden' });
	};
	await compose('/ask reviewer Is it ready?', true);
	ok('cancel sends nothing', status().requests.length === 0);
	await compose('@reviewer Is it ready?');
	await until('the question', () => status().requests.length === 1, 10);
	const question = status().requests[0];
	ok('question attributed to the selected launcher', question.from === 'architect' && question.to === 'reviewer' && question.kind === 'ask');
	await compose('/tell reviewer Please check rounding.');
	await row('Conversations', 'Please check rounding.').waitFor({ timeout: 10000 });
	ok('a notice creates no debt', status().requests.length === 1);
	await compose('/task reviewer Add a regression test.');
	await until('the task', () => status().requests.length === 2, 10);
	ok('task uses the existing permission', status().requests.some(r => r.kind === 'task' && r.from === 'architect' && r.to === 'reviewer'));
}

async function inference() {
	writeFileSync(join(H, 'bin/pi'), `#!/bin/sh
touch "${H}/pi-ran"
exit 1
`, { mode: 0o755 });
	mkdirSync(join(home, 'models'), { recursive: true });
	writeFileSync(join(home, 'models', 'sample.gguf'), 'GGUF');
	const requests = [];
	const server = createServer(async (req, res) => {
		let data = '';
		for await (const chunk of req) { data += chunk; }
		const body = JSON.parse(data);
		requests.push(body);
		const last = body.messages.at(-1);
		res.writeHead(200, { 'Content-Type': 'text/event-stream' });
		const send = (delta, finish_reason = null) => res.write('data: ' + JSON.stringify({
			id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 1, model: body.model,
			choices: [{ index: 0, delta, finish_reason }],
			usage: finish_reason ? { prompt_tokens: 40, completion_tokens: 2, total_tokens: 42 } : undefined
		}) + '\n\n');
		const tool = last.content === 'list agents';
		send({ role: 'assistant', ...tool ? { tool_calls: [{ index: 0, id: 'call1', type: 'function', function: { name: 'agents', arguments: '{}' } }] }
			: { content: last.role === 'tool' ? 'List received' : '**Reply ' + requests.length + '**' } });
		if (last.content === 'stop please') { return; }
		send({}, tool ? 'tool_calls' : 'stop');
		res.end('data: [DONE]\n\n');
	});
	await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
	server.unref();
	await open();
	await navigate('Project', 'Models');
	const view = page.locator('.sona-inference');
	await view.getByText('sample.gguf', { exact: true }).waitFor();
	ok('installed model available without loading it', await view.getByText('Load', { exact: true }).isVisible());
	await view.locator('textarea').fill('Keep answers brief.');
	await view.getByText('Add server', { exact: true }).click();
	await view.getByLabel('Base URL').fill('http://127.0.0.1:' + server.address().port + '/v1');
	await view.getByLabel('Model ID').fill('test-api');
	await view.getByText('Add server', { exact: true }).click();
	await view.getByLabel('Base URL').last().fill('http://127.0.0.1:8081/v1');
	await view.getByLabel('Model ID').last().fill('unconfigured-api');
	await view.getByLabel('Key variable (optional)').last().fill('SONA_KEY_MISSING_TEST_15');
	await view.getByText('Add server', { exact: true }).click();
	await view.getByLabel('Base URL').last().fill('http://127.0.0.1:' + server.address().port + '/v1');
	await view.getByLabel('Model ID').last().fill('z-second');
	await view.getByText('Refresh', { exact: true }).click();
	await navigate('Project', 'Roles');
	await navigate('Project', 'Models');
	await view.getByLabel('Model ID').last().waitFor();
	ok('model drafts survive refresh and tab changes', await view.locator('textarea').inputValue() === 'Keep answers brief.' && await view.getByLabel('Model ID').last().inputValue() === 'z-second');
	await view.getByText('Save settings', { exact: true }).click();
	await view.getByText('test-api', { exact: true }).waitFor();
	ok('system prompt persisted', JSON.parse(readFileSync(join(home, 'inference/settings.json'), 'utf8')).prompt === 'Keep answers brief.');
	await picture('models');
	await command('Agents: Start Agent');
	const form = page.locator('.sona-start-agent');
	const provider = form.locator('select[aria-label="Provider"]');
	const model = form.locator('select[aria-label="Model"]');
	await provider.selectOption({ label: 'Pi' });
	ok('Pi has no model override', !await model.isVisible());
	await provider.selectOption({ label: 'Local Model' });
	ok('Local Model shows only installed weights', await model.locator('option').count() === 2 && (await model.innerText()).includes('sample.gguf'));
	await provider.selectOption({ label: 'OpenAI-Compatible Server' });
	ok('only configured endpoints are offered', await model.locator('option').count() === 4 && !(await model.innerText()).includes('sample.gguf'));
	await model.selectOption({ index: 1 });
	await form.locator('.monaco-inputbox input').first().fill('Remote');
	await form.locator('.monaco-button:has-text("Start Agent")').click();
	const session = () => join(home, 'sessions', readdirSync(join(home, 'sessions'))[0]);
	const record = () => JSON.parse(readFileSync(join(session(), 'sona.json'), 'utf8'));
	await until('native agent ready', () => status(session()).agents.some(a => a.host === 'server' && a.state === 'idle'));
	writeFileSync(join(H, 'homes'), session() + '\n');
	ok('EM registered a native model agent without Pi', !existsSync(join(H, 'pi-ran')));
	ok('server and model preference saved', record().agents[0].host === 'server' && !!record().agents[0].inference);
	const chat = page.locator('.sona-chat:visible');
	const ask = async text => {
		await chat.getByText('Ready', { exact: true }).waitFor();
		await chat.locator('textarea').fill(text);
		await chat.locator('textarea').press('Enter');
	};
	await chat.getByText('Ready', { exact: true }).waitFor({ timeout: 7000 });
	ok('native chat hides the agent terminal', !await page.locator('.terminal-wrapper:visible').count());
	await ask('hello');
	await chat.getByText('Reply 1').waitFor({ timeout: 7000 });
	ok('stream request with system prompt and EM tools', requests[0].stream && requests[0].messages[0].content.includes('Keep answers brief.') && requests[0].tools.length > 0);
	// A streamed delta is visible before the final snapshot enables regeneration.
	await chat.getByText('Ready', { exact: true }).waitFor();
	const retry = chat.locator('.retry');
	await chat.evaluate(root => root.addEventListener('click', event => {
		if (event.target.closest('.retry')) { root.dataset.retryClicked = 'true'; }
	}, { capture: true, once: true }));
	try {
		await retry.click();
		await until('regeneration request', () => requests.length >= 2);
		await chat.getByText('Reply 2').waitFor();
		await chat.getByText('Ready', { exact: true }).waitFor();
	} catch (error) {
		console.error('Regeneration state', { requests: requests.length, clicked: await chat.getAttribute('data-retry-clicked'),
			status: await chat.locator('.status').allTextContents(), errors: await chat.locator('[role=alert]').count() });
		throw error;
	}
	ok('regenerate replaces the answer', !await chat.getByText('Reply 1').count());
	await ask('stop please');
	await chat.locator('.live strong').waitFor();
	await chat.getByText('Stop', { exact: true }).click();
	await chat.getByText('Ready').waitFor();
	await ask('list agents');
	await chat.getByText('List received').waitFor();
	ok('EM tool round trip after Stop', await chat.locator('.tool-result').count() === 1 && !await chat.locator('.retry').count());
	if (pictures) { await page.screenshot({ path: join(pictures, 'chat.png'), scale: 'css' }); }
	const selector = chat.getByLabel('Model', { exact: true });
	const first = await selector.inputValue();
	const second = await selector.locator('option', { hasText: 'z-second' }).getAttribute('value');
	await selector.selectOption(second);
	await chat.locator('.intro').waitFor();
	await until('model selection persisted', () => record().agents[0].inference === second);
	await chat.getByLabel('Attach text files').click();
	const picker = page.locator('.quick-input-widget input:visible').first();
	await picker.fill(join(shop, 'README.md'), { timeout: 5000 });
	await picker.press('Enter');
	await chat.locator('button.file').waitFor({ timeout: 5000 });
	await chat.getByLabel('Model tools').uncheck();
	await ask('read this');
	await chat.locator('.retry').waitFor();
	const sent = requests.at(-1);
	ok('direct prompt omits disabled tools', !sent.tools?.length);
	ok('attachment goes to selected model without previous turns', sent.model === 'z-second' && sent.messages.length === 2 && sent.messages[1].content.includes('# shop'));
	await selector.selectOption(first);
	await chat.getByText('List received').waitFor();
	ok('switching back restores previous history', !await chat.locator('article .file').count());
	await start('Codex');
	await row('Agents', 'Remote').click();
	await chat.getByText('List received').waitFor();
	const before = requests.length;
	await ask('can you ask codex');
	await chat.getByText(/What should codex do/).waitFor({ timeout: 6000 });
	ok('incomplete ask stays in composer', !status().requests.length && requests.length === before);
	await ask('ask codex to write a function');
	const confirm = page.locator('.monaco-dialog-box');
	await confirm.getByText('write a function', { exact: true }).waitFor({ timeout: 6000 });
	ok('asks for confirmation before forwarding', !status().requests.length);
	await confirm.locator('.monaco-button:has-text("Ask codex")').click();
	await chat.getByText(/EM accepted the question for codex/).waitFor({ timeout: 6000 });
	ok('one EM question with model tools off, no inference or retry', status().requests.length === 1 && requests.length === before && !await chat.locator('.retry').count());
	hook('codex', 'stop');
	await until('scripted recipient picks up question', () => agent('codex').state === 'working');
	tool('codex', 'answer', { id: status().requests[0].id, outcome: 'reply', text: 'function add(a,b){ return a+b; }' });
	await until('scripted answer accepted', () => status().requests[0].state === 'answered');
	await chat.locator('.peer').getByText(/function add/).waitFor({ timeout: 10000 });
	ok('broker answer in chat', status().requests[0].state === 'answered');
	await chat.getByText('Ready', { exact: true }).waitFor();
	server.close();
	await command('Agents: Start Agent');
	await provider.selectOption({ label: 'OpenAI-Compatible Server' });
	await model.selectOption({ index: 2 });
	await form.locator('.monaco-inputbox input').first().fill('Missing Key');
	await form.locator('.monaco-button:has-text("Start Agent")').click();
	await page.getByText('SONA_KEY_MISSING_TEST_15', { exact: false }).filter({ visible: true }).first().waitFor();
	ok('an unavailable model leaves no new agent in the session', record().agents.length === 2);
}

const answerDone = () => tool('reviewer', 'answer', { id: status().requests[0].id, outcome: 'done', text: 'No faults.' });
try {
	await ({ 1: startingAndReopening, 2: conversationsAndSizes, 3: projectsAndRemoving, 4: twoSessionsOfOneProject, 5: goals, 6: roles, 7: tasks, 8: monitor, 9: navigation, 10: coordination, 11: reviews, 12: design, 13: fullPages, 14: isolatedCheckout, 15: inference, 16: composer, 17: noProject, 18: backgroundMonitoring, 19: localTelemetry, 20: eventRules, 21: orchestrator, 22: orchestrator, 23: messagingAccess, 24: directMessages, 25: teams, 26: mixedMeeting, 27: launchTeam, 28: personalTeams, 29: groups, 30: orchestrator, 31: goalPlanning, 32: deferredPlan, 33: verification, 34: verification })[process.env.PART](); console.log(`${checks} checks passed`);
} catch (e) { console.error(`FAILED ${e.message}`); await page?.screenshot({ path: join(pictures ?? H, `failed-${process.env.PART}.png`) }).catch(() => { }); console.error(existsSync(join(H, 'starts')) ? starts().join('\n') : 'no agent was started'); process.exitCode = 1; }
finally { await browser?.close().catch(() => { }); sona?.kill('SIGKILL'); for (const s of existsSync(join(H, 'homes')) ? new Set(sessions()) : []) { try { const pid = +readFileSync(join(s, 'broker.pid'), 'utf8'); if (pid > 1) { process.kill(pid); } } catch { } } await sleep(1000); if (!process.exitCode && process.env.KEEP_TMP !== '1') { rmSync(H, { recursive: true, force: true }); } else { console.error(`kept: ${H}`); } process.exit(process.exitCode ?? 0); }
