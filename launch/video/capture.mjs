#!/usr/bin/env node
// Deterministic capture of the swarm-odds dashboard.
//
// The dashboard is opened with ?capture=1, which stops its own clock. This script then steps
// it one frame at a time (window.__swarm.step()), screenshots each frame and pipes the PNGs
// into ffmpeg. Same input, same video, regardless of how fast this machine renders.
//
//   node capture.mjs --mock                                   draft from the built-in mock run
//   node capture.mjs --run ../../runs/<id>.jsonl              final from a recorded real run
//   node capture.mjs --run <file> --size 1080x1080 --out out/final-1080x1080.mp4
//   node capture.mjs --mock --shots 1,3,6,9,14,19,24          stills only (out/shots/*.png)
//
// Options: --size WxH (1920x1080) · --fps N (60) · --out FILE · --seed N (mock) · --crf N (15)
//          --from S --to S (render part of the timeline) · --no-director (plain dashboard)
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(here, '../../dashboard/dist');

const args = process.argv.slice(2);
const flag = (n) => args.includes('--' + n);
const opt = (n, d) => { const i = args.indexOf('--' + n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };

const [W, H] = opt('size', '1920x1080').split('x').map(Number);
const fps = Number(opt('fps', 60));
const runFile = opt('run', '');
const mock = flag('mock') || !runFile;
const shots = opt('shots', '') ? opt('shots', '').split(',').map(Number) : null;
const out = path.resolve(here, opt('out', `out/${mock ? 'draft' : 'final'}-${W}x${H}.mp4`));
const tag = opt('tag', mock ? 'mock' : 'run');

if (!fs.existsSync(path.join(dist, 'index.html'))) {
  console.error('dashboard/dist is missing. Run `pnpm build` in swarm/dashboard first.');
  process.exit(1);
}
if (runFile && !fs.existsSync(runFile)) { console.error('run file not found: ' + runFile); process.exit(1); }

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/__run.jsonl' && runFile) {
    res.writeHead(200, { 'content-type': 'application/x-ndjson' });
    fs.createReadStream(runFile).pipe(res);
    return;
  }
  const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
  const file = path.join(dist, rel);
  if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const qs = new URLSearchParams({ capture: '1', fps: String(fps) });
if (!flag('no-director')) qs.set('director', '1');
if (mock) { qs.set('mock', '1'); qs.set('seed', opt('seed', '7')); } else qs.set('replay', '/__run.jsonl');
if (opt('speed', '')) qs.set('speed', opt('speed', ''));
const url = `http://127.0.0.1:${port}/?${qs}`;

const browser = await chromium.launch({
  headless: true,
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--force-color-profile=srgb', '--hide-scrollbars'],
});
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
page.on('console', (m) => { if (m.type() === 'error') console.error('[page]', m.text()); });
page.on('pageerror', (e) => console.error('[page error]', e.message));
await page.goto(url);
await page.evaluate(() => window.__swarmReady);
await page.waitForFunction(() => !!window.__swarm);
const info = await page.evaluate(() => {
  const gl = document.createElement('canvas').getContext('webgl2');
  const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
  return { duration: window.__swarm.duration, gpu: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown' };
});
const from = Number(opt('from', 0));
const to = Number(opt('to', info.duration));
console.log(`gpu: ${info.gpu}\ntimeline: ${info.duration.toFixed(2)} s · rendering ${from}-${to} s at ${W}x${H}@${fps}`);

const cdp = await page.context().newCDPSession(page);
const grab = async () => Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true })).data, 'base64');
const stepTo = (frame) => page.evaluate((f) => { while (window.__swarm.frame <= f) window.__swarm.step(); }, frame);

const started = Date.now();
if (shots) {
  const dir = path.resolve(here, 'out/shots');
  fs.mkdirSync(dir, { recursive: true });
  for (const t of shots.slice().sort((a, b) => a - b)) {
    await stepTo(Math.round(t * fps));
    const f = path.join(dir, `${tag}-${W}x${H}-${String(t).replace('.', '_')}s.png`);
    fs.writeFileSync(f, await grab());
    console.log('shot', f);
  }
} else {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const ff = spawn('ffmpeg', [
    '-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-c:v', 'png', '-i', '-',
    '-c:v', 'libx264', '-preset', 'slow', '-crf', opt('crf', '15'), '-pix_fmt', 'yuv420p',
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
    '-movflags', '+faststart', '-r', String(fps), out,
  ], { stdio: ['pipe', 'inherit', 'inherit'] });
  const f0 = Math.round(from * fps), f1 = Math.round(to * fps);
  for (let f = f0; f < f1; f++) {
    await stepTo(f);
    const png = await grab();
    if (!ff.stdin.write(png)) await new Promise((r) => ff.stdin.once('drain', r));
    if ((f - f0) % 120 === 0) process.stdout.write(`\rframe ${f - f0}/${f1 - f0}`);
  }
  ff.stdin.end();
  await new Promise((r) => ff.on('close', r));
  console.log(`\nwrote ${out}`);
}
const stats = await page.evaluate(() => window.__swarm.stats());
console.log('stats', JSON.stringify(stats), `· ${((Date.now() - started) / 1000).toFixed(1)} s wall`);
await browser.close();
server.close();
