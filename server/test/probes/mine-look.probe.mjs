// Probe: Thủy Lôi Gai look — dark-red body + blink (Request #8 §4)
// Needs Playwright + a headless Chromium: `npm i -D playwright && npx playwright install chromium` (in server/),
// or point PW_DIR at any folder whose node_modules contains playwright (e.g. PW_DIR=/tmp/pw).
// Run against a TEST_HOOKS=1 server (see README ✅ Tests).
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const PW_DIR = process.env.PW_DIR ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { chromium } = createRequire(path.join(PW_DIR, 'package.json'))('playwright');
const URL = process.env.TEST_URL ?? 'http://127.0.0.1:3002';
const SHOT = '/home/user/screenshots';
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await (await browser.newContext({ viewport: { width: 1024, height: 640 } })).newPage();
const logs = [];
page.on('console', (m) => { if (m.type() === 'error') logs.push(m.text().slice(0, 160)); });
page.on('pageerror', (e) => logs.push('PAGEERROR ' + String(e).slice(0, 200)));
await page.goto(`${URL}/?debug=1`);
await page.locator('input[placeholder="Nhập biệt danh…"]').fill('Thợ Săn Mìn');
await page.getByRole('button', { name: /Tạo Phòng/ }).click();
await page.waitForSelector('text=Người chơi trong phòng', { timeout: 10000 });
await page.getByRole('button', { name: /Thêm Bot/ }).click();
await page.getByRole('button', { name: /Bắt Đầu/ }).click();
await page.waitForSelector('canvas', { timeout: 15000 });
await page.waitForFunction(() => !!window.__duckStore && window.__duckStore.getState().match && window.__duckStore.getState().match.countdownEndsAt < performance.now(), null, { timeout: 25000, polling: 100 });
const mine = await page.evaluate(() => { const o = window.__duckSim.layout.obstacles.find((x) => x.kind === 'mine'); return o ? { z: o.z, x: o.x, r: o.r } : null; });
console.log('first mine', JSON.stringify(mine));
// freeze the duck 3 m behind and 1.6 m beside the mine (patrolling mines drift ±; close enough for a clear view)
await page.evaluate(([z, x]) => {
  window.__pin = { z: -z + 3, x: x + 1.6 };
  window.__pinTimer = setInterval(() => { const s = window.__duckSim; s.progress = window.__pin.z / s.trackLength; s.x = window.__pin.x; s.speed = 0; }, 30);
}, [mine.z, mine.x]);
await page.waitForTimeout(2500);
// read the mine body material's emissiveIntensity over 2.6 s (≈ 2.4 blink cycles)
const readEi = () => page.evaluate(() => { let f = null; window.__duckScene?.traverse((o) => { if (!f && o.isInstancedMesh && o.material?.emissive && o.material.color?.getHexString() === '7a1414') f = o; }); return f ? { ei: +f.material.emissiveIntensity.toFixed(2), em: '#' + f.material.emissive.getHexString() } : null; });
const series = [];
for (let i = 0; i < 30; i++) { series.push({ t: i * 90, ...(await readEi()) }); await page.waitForTimeout(60); }
const eis = series.map((x) => x.ei).filter((x) => x !== undefined);
console.log('mine emissiveIntensity series', JSON.stringify(series.map((x) => x.ei)));
console.log('blink range', Math.min(...eis), '→', Math.max(...eis), 'emissive', [...new Set(series.map((x) => x.em))].join(','));
// screenshots conditioned on the current phase (the material is updated in the same frame that renders)
let lit = false, dark = false;
for (let i = 0; i < 80 && !(lit && dark); i++) {
  const st = await readEi();
  if (!st) break;
  if (!lit && st.ei > 0.8) { await page.screenshot({ path: `${SHOT}/80-mine-lit.png` }); lit = true; console.log('lit shot at ei', st.ei); }
  else if (!dark && st.ei < 0.3) { await page.screenshot({ path: `${SHOT}/80-mine-dark.png` }); dark = true; console.log('dark shot at ei', st.ei); }
  await page.waitForTimeout(150);
}
const rel = await page.evaluate(([z, x]) => { const s = window.__duckSim; return { dz: +(z - s.z).toFixed(2), dx: +(x - s.x).toFixed(2) }; }, [mine.z, mine.x]);
console.log('duck→mine', JSON.stringify(rel));
console.log('errors:', logs.length ? logs.join('\n') : '(none)');
await browser.close();
