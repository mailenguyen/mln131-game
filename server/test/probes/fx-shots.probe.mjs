/**
 * Screenshots of the Request #10 FX (explosive weapons + portals) for the README.
 * Run a TEST_HOOKS server first (PORT=3002 QUIZ_INTERVAL_MS=600000 TEST_HOOKS=1 npx tsx src/index.ts), then:
 *   PW_DIR=/tmp/pw node test/probes/fx-shots.probe.mjs
 * Headless WebGL runs at 1–2 fps, so each burst is FROZEN mid-animation (its `at` is rewritten to a constant
 * age every 30 ms) until the screenshot is taken, then removed. Output: screenshots/82–89.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const PW_DIR = process.env.PW_DIR ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { chromium } = createRequire(`${PW_DIR}/package.json`)('playwright');
const URL = process.env.TEST_URL ?? 'http://127.0.0.1:3002';
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await (await browser.newContext({ viewport: { width: 1024, height: 640 } })).newPage();
page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
await page.goto(`${URL}/?debug=1`);
await page.locator('input[placeholder="Nhập biệt danh…"]').fill('Chủ Phòng');
await page.getByRole('button', { name: /Tạo Phòng/ }).click();
await page.waitForSelector('text=Người chơi trong phòng', { timeout: 20000 });
await page.getByRole('button', { name: /Thêm Bot/ }).click();
await page.getByRole('button', { name: /Bắt Đầu/ }).click();
await page.waitForSelector('canvas', { timeout: 20000 });
await page.waitForFunction(() => !!window.__duckStore && window.__duckStore.getState().match && window.__duckStore.getState().match.countdownEndsAt < performance.now(), null, { timeout: 30000, polling: 100 });
const S = '/home/user/screenshots';
// pin the duck (speed 0) so the camera stays put while we stage effects
await page.evaluate(() => {
  const s = window.__duckSim;
  window.__pin = { z: 400, x: 0 };
  window.__pinTimer = setInterval(() => { const q = window.__duckSim; if (!q) return; q.progress = window.__pin.z / q.trackLength; q.x = window.__pin.x; q.speed = 0; }, 30);
});
await page.waitForTimeout(2500);
const freeze = async (key, make, ageMs) => {
  await page.evaluate(([k, age, src]) => {
    const mk = new Function('s', 'me', 'at', `return (${src})(s, me, at);`);
    const st = window.__duckStore.getState();
    const entry = mk(window.__duckSim, st.myId, performance.now() - age);
    window.__duckStore.setState({ [k]: [{ ...entry, id: 999 }] });
    clearInterval(window.__freezeIv);
    window.__freezeIv = setInterval(() => { const cur = window.__duckStore.getState()[k]; if (cur && cur.length) window.__duckStore.setState({ [k]: [{ ...cur[0], at: performance.now() - age }] }); }, 30);
  }, [key, ageMs, make.toString()]);
};
const thaw = async (key) => page.evaluate((k) => { clearInterval(window.__freezeIv); window.__duckStore.setState({ [k]: [] }); }, key);

// 1) rocket blast 10 m ahead of the duck, 380 ms into the 900 ms animation (dome ~75 %, droplets flying, BÙM! up)
await freeze('rocketBlasts', (s) => ({ x: s.x, z: s.z - 10, mine: false }), 380);
await page.waitForTimeout(1800);
await page.screenshot({ path: `${S}/82-rocket-impact-bum.png` });
await thaw('rocketBlasts');

// 2) sonic blast around the duck, 300 ms in (3 staggered rings + spray)
await freeze('sonicBlasts', (s, me) => ({ ownerId: me, x: s.x, z: s.z }), 300);
await page.waitForTimeout(1800);
await page.screenshot({ path: `${S}/83-sonic-rings.png` });
await thaw('sonicBlasts');

// 3) egg burst 5 m ahead, 300 ms in (fiery core + shell fragments)
await freeze('eggBursts', (s) => ({ x: s.x, z: s.z - 5, mine: false }), 300);
await page.waitForTimeout(1800);
await page.screenshot({ path: `${S}/85-egg-burst.png` });
await thaw('eggBursts');

// 4) portals: drive the duck to the nearest upcoming site and poll the scene until the telegraph ring / the vortex torus shows
const sites = await page.evaluate(() => new Promise((res) => window.__duckSocket.emit('test:portalSites', res)));
const site = sites.data.filter((st) => st.z < -420).sort((a, b) => b.z - a.z)[0]; // a site in the meadow, well after the start
await page.evaluate(([zz, xx]) => { window.__pin.z = zz; window.__pin.x = xx; }, [-site.z - 16, site.x]);
await page.waitForTimeout(2500);
const seenNear = async (type, minOpacity) => page.evaluate(([sx, sz, ty, mo]) => {
  let found = false;
  window.__duckScene.traverse((o) => { if (found || !o.isMesh || !o.visible) return; const p = o.getWorldPosition(o.position.clone()); if (Math.abs(p.x - sx) < 1.5 && Math.abs(p.z - sz) < 1.5 && o.geometry?.type === ty && (o.material?.opacity ?? 1) > mo) found = true; });
  return found;
}, [site.x, site.z, type, minOpacity]);
const t0 = Date.now();
let gotWarn = false, gotActive = false;
while (Date.now() - t0 < 60000 && !(gotWarn && gotActive)) {
  if (!gotWarn && (await seenNear('RingGeometry', 0.15))) { gotWarn = true; await page.screenshot({ path: `${S}/87-portal-telegraph.png` }); console.log('telegraph shot at', Date.now() - t0, 'ms'); }
  if (!gotActive && (await seenNear('TorusGeometry', 0.5))) { gotActive = true; await page.screenshot({ path: `${S}/88-portal-active.png` }); console.log('active shot at', Date.now() - t0, 'ms'); }
  await page.waitForTimeout(150);
}
console.log('portal shots', { gotWarn, gotActive, site });
// 5) warp: force a teleport while the duck is near → the departure + arrival bursts + violet flash (freeze the flash for the shot)
const tp = await page.evaluate(() => new Promise((res) => window.__duckSocket.emit('test:portal', {}, res)));
await page.waitForFunction(() => window.__duckSim.portalAt > 0, null, { timeout: 5000, polling: 50 });
await page.evaluate(() => { clearInterval(window.__pinTimer); window.__duckSim.flashWarpAt = performance.now(); window.__freezeWarp = setInterval(() => { window.__duckSim.flashWarpAt = performance.now() - 150; const s = window.__duckStore.getState(); if (s.portalWarps.length) window.__duckStore.setState({ portalWarps: s.portalWarps.map((w) => ({ ...w, at: performance.now() - 300 })) }); }, 30); });
await page.waitForTimeout(1200);
await page.screenshot({ path: `${S}/89-portal-warp.png` });
await page.evaluate(() => clearInterval(window.__freezeWarp));
console.log('warp', JSON.stringify(tp.data), 'toast', JSON.stringify(await page.evaluate(() => window.__duckStore.getState().toasts.map((t) => t.text))));
await browser.close();
