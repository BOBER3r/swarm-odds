// Real-time check: open a URL, let it run, report fps/stats and save a screenshot.
//   node livecheck.mjs <url> [seconds=12] [WxH=1920x1080] [out.png]
import { chromium } from 'playwright';
const [url, secs = '12', size = '1920x1080', out = 'out/shots/live.png'] = process.argv.slice(2);
const [W, H] = size.split('x').map(Number);
const browser = await chromium.launch({ headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
page.on('console', (m) => { if (m.type() === 'error') console.error('[page]', m.text()); });
page.on('pageerror', (e) => console.error('[page error]', e.message));
await page.goto(url);
await page.waitForFunction(() => !!window.__swarm);
const samples = [];
for (let i = 0; i < Number(secs); i++) {
  await page.waitForTimeout(1000);
  samples.push(await page.evaluate(() => window.__swarm.stats()));
}
await page.screenshot({ path: out });
const fps = samples.map((s) => Math.round(s.fps));
console.log('fps per second:', fps.join(' '));
console.log('min fps', Math.min(...fps.slice(1)), '· peak', JSON.stringify(samples.reduce((a, b) => (b.sprites + b.segs > a.sprites + a.segs ? b : a))));
console.log('status:', await page.evaluate(() => document.querySelector('[data-k=status]').textContent), '· markets:', await page.evaluate(() => document.querySelector('[data-k=done]').textContent + document.querySelector('[data-k=total]').textContent));
await browser.close();
