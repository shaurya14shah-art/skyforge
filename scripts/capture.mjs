// Headless visual check (no window opens): drives the app through key moments and
// writes a contact sheet to captures/sheet.png. Needs the dev server on :5193.
import puppeteer from 'puppeteer-core';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const APP_URL = process.env.APP_URL ?? 'http://localhost:5193/';
const out = new URL('../captures/', import.meta.url).pathname;
mkdirSync(out, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true,
  args: process.env.GPU ? ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(APP_URL, { waitUntil: 'load' });
await page.waitForFunction(() => window.skyforge, { timeout: 20000 });

const frames = (n) => page.evaluate((n) => new Promise((r) => { let k = 0; const f = () => (++k >= n ? r() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);
const settle = () => frames(90);
// advance the sim by `s` simulated seconds without real-time waiting
const advance = (s) => page.evaluate((s) => { const a = window.skyforge; a.running = true; const n = Math.round(s / a.sim.dt); for (let i = 0; i < n && !a.sim.done; i++) a.sim.step(); a.timeScale = 1; }, s);

const shots = [
  ['standby · mountains', async () => { await settle(); }],
  ['in flight · follow', async () => { await advance(70); await page.evaluate(() => window.skyforge.setCamera('follow')); await settle(); }],
  ['in flight · chart', async () => { await advance(90); await page.evaluate(() => window.skyforge.setCamera('chart')); await settle(); }],
  ['after-action', async () => { await advance(2000); await page.evaluate(() => window.skyforge.setCamera('orbit')); await settle(); }],
  ['urban · strong wind', async () => {
    await page.evaluate(() => { const a = window.skyforge; a.spec.terrain.kind = 'urban'; a.spec.weather.windSpeed = 12; a.rebuildWorld(); a.setCamera('orbit'); });
    await advance(140); await settle();
  }],
  ['coastline · follow', async () => {
    await page.evaluate(() => { const a = window.skyforge; a.spec.terrain.kind = 'coastline'; a.spec.weather.windSpeed = 6; a.rebuildWorld(); });
    await advance(60); await page.evaluate(() => window.skyforge.setCamera('follow')); await settle();
  }],
];

const files = [];
for (const [name, fn] of shots) {
  await fn();
  const file = `${out}${files.length}.png`;
  await page.screenshot({ path: file });
  files.push([name, file]);
  console.log('captured', name);
}
const info = await page.evaluate(() => ({ events: window.skyforge.sim.events.map(e => `${e.t.toFixed(1)} ${e.text}`) }));
console.log(info.events.join('\n'));

const html = `<body style="margin:0;background:#1d3557;display:grid;grid-template-columns:1fr 1fr;gap:6px;padding:6px;font:14px monospace;color:#efe7d4">${files.map(([n, f]) =>
  `<figure style="margin:0"><img style="width:100%;display:block" src="data:image/png;base64,${readFileSync(f).toString('base64')}"><figcaption>${n}</figcaption></figure>`).join('')}</body>`;
writeFileSync(`${out}sheet.html`, html);
const p2 = await browser.newPage();
await p2.setViewport({ width: 1500, height: 1400 });
await p2.goto('file://' + out + 'sheet.html');
await p2.screenshot({ path: `${out}sheet.png`, fullPage: true });
console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'no page errors');
await browser.close();
