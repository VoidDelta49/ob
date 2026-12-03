// Close-up renders of the floating hands (bridge + grip) for checking their poses.
// Usage: npm run build && node tools/hands-shot.mjs [--bridge open|closed|rail|mech] [--elev rad] [--cb x,z] [--aim yaw]
//          [--cams "yaw,pitch,dist;..."] [--q medium] [--size 900x600] [--out shots/hands/h]
// Camera yaw is relative to the aim direction (0 = behind the cue, π/2 = from the right side).
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';

let chromium; // local playwright, else the global one (as tools/screenshot.mjs)
try { ({ chromium } = await import('playwright')); } catch {
  ({ chromium } = createRequire(path.join(execSync('npm root -g').toString().trim(), 'x.js'))('playwright'));
}

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith('--') ? [...a, [v.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : true]] : a), []));
const [w, h] = (args.size || '900x600').split('x').map(Number);
const out = args.out || 'shots/hands/h';
fs.mkdirSync(path.dirname(out), { recursive: true });
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: w, height: h } });
await page.clock.install();
page.on('pageerror', (e) => console.error('pageerror:', e.message));
page.on('console', (m) => m.type() === 'error' && console.error('console:', m.text()));
await page.goto('file://' + path.resolve('dist/index.html') + '?ctl=realistic&q=' + (args.q || 'medium'));
for (let i = 0; i < 50 && !(await page.evaluate(() => !!window.__pool)); i++) await page.clock.runFor(100);
await page.evaluate(() => { window.__pool.newGame('practice'); window.__pool.quickRack(); window.__pool.chalkFull(); });
await page.clock.runFor(1500);
const aim = +(args.aim || 0);
await page.evaluate(({ cb, aim, elev, bridge }) => {
  const p = window.__pool;
  if (cb) { const b = p.world.ball(0); [b.x, b.z] = cb; }
  p.setAim(aim);
  if (elev) p.setElev(elev);
  if (bridge) p.setBridge(bridge);
}, { cb: args.cb && args.cb.split(',').map(Number), aim, elev: args.elev && +args.elev, bridge: args.bridge });
await page.clock.runFor(300);
console.log(JSON.stringify(await page.evaluate(() => window.__pool.elev)));
// orbit around the bridge (or the grip with --grip)
const g = args.grip ? 1.1 : 0.2;
await page.evaluate(([aim, g]) => { const b = window.__pool.world.ball(0); window.__pool.focus = [b.x - Math.cos(aim) * g, g > 1 ? 0.12 : 0.03, b.z - Math.sin(aim) * g]; }, [aim, g]);
const cams = (args.cams || '1.9,0.35,0.5;0.35,0.5,0.55;2.6,0.9,0.45').split(';').map((c) => c.split(',').map(Number));
for (const [i, [yaw, pitch, dist]] of cams.entries()) {
  await page.evaluate(([y, p, d]) => window.__pool.setCam(y, p, d), [aim + yaw, pitch, dist]);
  await page.clock.runFor(100);
  const file = `${out}-${i}.png`;
  fs.writeFileSync(file, Buffer.from((await page.evaluate(() => window.__pool.snapshot())).split(',')[1], 'base64'));
  console.log(file);
}
await browser.close();
