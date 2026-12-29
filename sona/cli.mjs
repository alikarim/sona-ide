#!/usr/bin/env node
// Copyright 2026 Ali Karim and contributors. Apache License 2.0, see sona/LICENSE.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';

const help = `sona pull OWNER/REPO[:QUANT_OR_FILE.gguf] [--revision REF] [--dry-run]
sona list

Install a Hugging Face GGUF or MLX model in ~/.sona/models.
Use a quantization such as :Q4_K_M when a repository has several GGUF files.
For gated models, accept the model terms and set HF_TOKEN before pulling.`;

const root = join(process.env.EM_HOME || join(homedir(), '.sona'), 'models');
const hash = value => createHash('sha256').update(value).digest('hex');

function select(files, selector) {
	const ggufs = files.filter(f => /\.gguf$/i.test(f.rfilename) && !/(^|\/)mmproj/i.test(f.rfilename));
	if (ggufs.length || selector) {
		const exact = ggufs.find(f => f.rfilename === selector);
		const candidates = exact ? [exact] : ggufs.filter(f => !selector ||
			f.rfilename.toLowerCase().split(/[./-]/).includes(selector.toLowerCase()));
		if (candidates.length !== 1 || /-\d{5}-of-\d{5}\.gguf$/i.test(candidates[0].rfilename)) {
			throw new Error('Choose one standalone GGUF with :QUANT or :FILE.gguf. Available files:\n' + ggufs.slice(0, 30).map(f => f.rfilename).join('\n'));
		}
		return candidates;
	}
	const mlx = files.filter(f => !f.rfilename.includes('/') && /^(?:model(?:-\d+-of-\d+)?\.safetensors|[\w.-]+\.json|tokenizer\.model|chat_template\.jinja|merges\.txt)$/.test(f.rfilename));
	if (!mlx.some(f => f.rfilename === 'config.json') || !mlx.some(f => f.rfilename.endsWith('.safetensors')) ||
		!mlx.some(f => ['tokenizer.json', 'tokenizer.model'].includes(f.rfilename))) {
		throw new Error('Expected a standalone GGUF or MLX weights with a config and tokenizer.');
	}
	return mlx;
}

async function main([command, spec, ...args]) {
	if (!command || ['-h', '--help', 'help'].includes(command) || spec === '--help') {
		console.log(help);
		return;
	}
	if (command === 'list') {
		const { readdir } = await import('node:fs/promises');
		console.log(root);
		for (const name of (await readdir(root).catch(e => { if (e.code === 'ENOENT') { return []; } throw e; })).sort()) {
			if (!name.startsWith('.')) { console.log(name); }
		}
		return;
	}
	const match = /^([\w-][\w.-]*\/[\w-][\w.-]*)(?::([^:]+))?$/.exec(spec ?? '');
	if (command !== 'pull' || !match) { throw new Error(help); }
	const [, repo, selector] = match;
	let revision = 'main', dry = false;
	while (args.length) {
		const option = args.shift();
		if (option === '--dry-run') { dry = true; }
		else if (option === '--revision' && args[0] && /^[\w-][\w.-]*$/.test(args[0])) { revision = args.shift(); }
		else { throw new Error(help); }
	}
	const hub = 'https://huggingface.co';
	const headers = process.env.HF_TOKEN ? { Authorization: 'Bearer ' + process.env.HF_TOKEN } : {};
	async function request(url, timeout) {
		const response = await fetch(hub + url, { headers, signal: AbortSignal.timeout(timeout) });
		if (!response.ok) { throw new Error('Hugging Face returned HTTP ' + response.status + ' for ' + repo); }
		return response;
	}
	const info = await (await request('/api/models/' + repo + '/revision/' + encodeURIComponent(revision) + '?blobs=true', 30000)).json();
	if (!/^[a-f0-9]{40}$/.test(info.sha)) { throw new Error('Missing model revision.'); }
	const files = select(info.siblings, selector);
	for (const f of files) {
		if (!/^[\w.-]+(?:\/[\w.-]+)*$/.test(f.rfilename) || f.rfilename.split('/').some(x => x.startsWith('.')) ||
			f.rfilename.split('/').length > 5 || !Number.isSafeInteger(f.size) || f.size < 0 ||
			(/\.(gguf|safetensors)$/i.test(f.rfilename) && !f.size) || (f.lfs && !/^[a-f0-9]{64}$/.test(f.lfs.sha256))) {
			throw new Error('Invalid remote file metadata.');
		}
	}
	const bytes = files.reduce((n, f) => n + f.size, 0);
	const label = repo.replace('/', '--') + '-' + hash(JSON.stringify([repo, info.sha, files.map(f => f.rfilename).sort()])).slice(0, 16);
	const dest = join(root, label);
	console.log(repo + '@' + info.sha + ' · ' + bytes.toLocaleString() + ' bytes');
	for (const f of files) { console.log('  ' + f.rfilename); }
	if (dry) { return; }
	await mkdir(root, { recursive: true, mode: 0o700 });
	if (await stat(dest).catch(e => { if (e.code !== 'ENOENT') { throw e; } })) {
		for (const f of files) {
			if ((await stat(join(dest, f.rfilename))).size !== f.size) { throw new Error('Incomplete installation at ' + dest); }
		}
		console.log('Already installed: ' + dest);
		return;
	}
	const disk = await statfs(root);
	if (bytes > disk.bavail * disk.bsize) { throw new Error('Insufficient free space.'); }
	const stage = await mkdtemp(join(root, '.pull-'));
	try {
		for (const f of files) {
			const path = join(stage, f.rfilename);
			await mkdir(dirname(path), { recursive: true });
			const response = await request('/' + repo + '/resolve/' + info.sha + '/' + f.rfilename, 12 * 3600000);
			const digest = createHash('sha256');
			let count = 0, last = 0;
			await pipeline(response.body, async function* (chunks) {
				for await (const data of chunks) {
					count += data.length;
					if (count > f.size) { throw new Error('File larger than declared.'); }
					if (process.stderr.isTTY && Date.now() - last > 500) {
						process.stderr.write('\r' + f.rfilename + ' ' + Math.floor(100 * count / f.size) + '%');
						last = Date.now();
					}
					digest.update(data);
					yield data;
				}
			}, createWriteStream(path, { flags: 'wx', mode: 0o600 }));
			if (last) { process.stderr.write('\r' + f.rfilename + ' 100%\n'); }
			if (count !== f.size || (f.lfs && digest.digest('hex') !== f.lfs.sha256)) {
				throw new Error('Verification failed for ' + f.rfilename);
			}
		}
		await writeFile(join(stage, '.sona-source.json'), JSON.stringify({ repo, revision: info.sha, bytes }), { mode: 0o600 });
		await rename(stage, dest);
		console.log('Installed: ' + dest + '\nRefresh Models in Sona.');
	} finally {
		await rm(stage, { recursive: true, force: true });
	}
}

main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
