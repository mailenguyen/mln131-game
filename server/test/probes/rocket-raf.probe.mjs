// Probe #13: frame-time probe for firing the Water Rocket (host page + guest target, server :3002 TEST_HOOKS).
// Records, inside the page, from ~3 s BEFORE the first Space press until ~2.5 s after the last impact:
//   • rAF timestamps            → frame deltas (maxFrameMs)        — what the player would feel as a stutter
//   • main-thread heartbeat     → setTimeout(0) gaps               — pure main-thread blocking (JS / sync GL)
//   • gl.render() wall time     → per-frame render submission cost — shader compile / link sync shows up here
//   • PerformanceObserver longtask entries (> 50 ms main-thread tasks)
// Three rockets are fired: one single shot, then two rockets in the air at once (pool reuse, two trails).
// Headless Chromium renders WebGL in software (SwiftShader) at only a few fps, so the ABSOLUTE rAF deltas are
// dominated by rasterisation, not by game code. The pass criteria therefore compare the fire/impact windows with
// the SAME page's pre-fire baseline and bound the main-thread work directly; every number is printed.
// Needs Playwright + headless Chromium (see combat.probe.mjs). Run against a TEST_HOOKS=1 server:
//   PW_DIR=/tmp/pw TEST_URL=http://127.0.0.1:3002 node test/probes/rocket-raf.probe.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const PW_DIR = process.env.PW_DIR ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { chromium } = createRequire(path.join(PW_DIR, 'package.json'))('playwright');
const URL = process.env.TEST_URL ?? 'http://127.0.0.1:3002';
const SHOT = '/home/user/screenshots';
const VIEWPORT = (process.env.PW_VIEWPORT ?? '480x300').split('x').map(Number);
const WARMUP_MS = Number(process.env.PW_WARMUP_MS ?? 8000);
// ---- pass criteria (see header): fire/impact windows must stay within these bounds of the page's own baseline ----
const RAF_MAX_FACTOR = 2; // fire-window max rAF delta ≤ baseline max × factor + RAF_MAX_PAD_MS
const RAF_MAX_PAD_MS = 100;
const RENDER_MAX_FACTOR = 2; // same for the per-frame gl.render cost
const RENDER_MAX_PAD_MS = 8;
const HB_MAX_FACTOR = 2; // same for the main-thread heartbeat gap
const HB_MAX_PAD_MS = 50;
const ABS_FREEZE_MS = 1500; // a single frame / heartbeat gap longer than this is a freeze, whatever the baseline
const MIN_FLIGHT_FRAMES = 1; // the rocket must be rendered while it flies (headless SwiftShader: ~1 fps with 2 WebGL pages → 1–2 frames per 1 s flight)

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const results = [];
const step = async (name, fn) => {
  try { const extra = await fn(); results.push(true); console.log(`✅ ${name}${extra ? ' — ' + extra : ''}`); }
  catch (e) { results.push(false); console.log(`❌ ${name} — ${e.message}`); }
};
const logs = [];
const mkPage = async (name) => {
  const page = await (await browser.newContext({ viewport: { width: VIEWPORT[0], height: VIEWPORT[1] } })).newPage();
  page.on('console', (m) => { if (m.type() === 'error') logs.push(`[${name}] ${m.text().slice(0, 160)}`); });
  page.on('pageerror', (e) => logs.push(`[${name}] PAGEERROR ${String(e).slice(0, 200)}`));
  await page.goto(`${URL}/?debug=1`, { waitUntil: 'load' });
  return page;
};
const host = await mkPage('host');
const guest = await mkPage('guest');

await step('host creates a room, guest joins, match starts, both pages pinned (host z 500, guest z 530 + 2 m)', async () => {
  await host.locator('input[placeholder="Nhập biệt danh…"]').fill('Chủ Phòng');
  await host.getByRole('button', { name: /Tạo Phòng/ }).click();
  await host.waitForSelector('text=Người chơi trong phòng', { timeout: 10000 });
  await host.getByRole('button', { name: /Chủ phòng tham gia đua/ }).click(); // Request #14: the creator spectates by default — this probe needs a racing host
  await host.waitForSelector('button[aria-pressed="true"]', { timeout: 5000 });
  const code = (await host.locator('.tracking-\\[0\\.3em\\]').first().innerText()).trim();
  await guest.locator('input[placeholder="Nhập biệt danh…"]').fill('Khách');
  await guest.getByRole('button', { name: 'Xanh dương' }).click();
  await guest.locator('input[placeholder="••••"]').fill(code);
  await guest.getByRole('button', { name: /Vào Phòng/ }).click();
  await guest.waitForSelector('text=Đang chờ chủ phòng bắt đầu', { timeout: 15000 });
  await host.waitForFunction(() => document.body.innerText.includes('Khách'), null, { timeout: 10000 });
  await host.getByRole('button', { name: /Bắt Đầu/ }).click();
  for (const p of [host, guest]) {
    await p.waitForSelector('canvas', { timeout: 15000 });
    await p.waitForFunction(() => !!window.__duckStore && !!window.__duckStore.getState().match, null, { timeout: 20000 });
    await p.waitForFunction(() => { const s = window.__duckStore.getState(); return s.match.countdownEndsAt < performance.now(); }, null, { timeout: 20000 });
  }
  for (const p of [host, guest]) {
    await p.evaluate(() => {
      window.__pin = { z: null, x: null };
      if (!window.__pinTimer) window.__pinTimer = setInterval(() => {
        const s = window.__duckSim; if (!s) return;
        if (window.__pin.z !== null) s.progress = window.__pin.z / s.trackLength;
        else if (s.progress > 0.93) s.progress = 0.93;
        if (window.__pin.x !== null) s.x = window.__pin.x;
      }, 100);
    });
  }
  await guest.evaluate(() => { window.__pin.z = 530; window.__pin.x = 2; });
  await host.evaluate(() => { window.__pin.z = 500; window.__pin.x = 0; });
  return `room ${code}, viewport ${VIEWPORT.join('x')}`;
});

// page-side instrumentation (installed once): rAF deltas, main-thread heartbeat, gl.render cost, long tasks, events
const installFt = (page) => page.evaluate(() => {
  if (window.__ft) return;
  const F = (window.__ft = { raf: [], hb: [], render: [], long: [], events: [], installedAt: performance.now() });
  const rafLoop = (t) => { F.raf.push(t); window.__ftRaf = requestAnimationFrame(rafLoop); };
  window.__ftRaf = requestAnimationFrame(rafLoop);
  let prev = performance.now();
  const hbLoop = () => { const n = performance.now(); F.hb.push([n, n - prev]); prev = n; window.__ftHb = setTimeout(hbLoop, 0); };
  window.__ftHb = setTimeout(hbLoop, 0);
  const gl = window.__duckGl;
  if (gl && !gl.__ftWrapped) {
    const orig = gl.render.bind(gl);
    gl.render = (sc, cam) => { const t0 = performance.now(); orig(sc, cam); F.render.push([t0, performance.now() - t0]); };
    gl.__ftWrapped = true;
  }
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) F.long.push([e.startTime, e.duration]); }).observe({ entryTypes: ['longtask'] }); } catch { /* unsupported */ }
  window.addEventListener('keydown', (e) => { if (e.code === 'Space') F.events.push(['fire', performance.now()]); }, true);
  const s = window.__duckSocket;
  s.on('combat:spawn', (p) => { F.events.push(['spawn:' + p.kind, performance.now()]); });
  s.on('combat:remove', (p) => { F.events.push([p.hit ? 'remove:hit' : 'remove:miss', performance.now()]); });
});
const arm = async (page) => {
  const ack = await page.evaluate(() => new Promise((res) => window.__duckSocket.emit('test:armWeapon', { kind: 'rocket' }, res)));
  if (!ack?.ok) throw new Error('arm failed ' + JSON.stringify(ack));
  await page.waitForFunction(() => window.__duckStore.getState().weapon === 'rocket', null, { timeout: 5000, polling: 50 });
};
const evCount = (page, prefix) => page.evaluate((p) => window.__ft.events.filter((e) => e[0].startsWith(p)).length, prefix);
/** fire one rocket and wait for its combat:remove (server-authoritative impact), then let the blast play out */
const fireAndWait = async (label, { settleMs = 2500, expectFlightFrames = true } = {}) => {
  await host.bringToFront();
  const before = await evCount(host, 'remove');
  const tPress = Date.now();
  await host.keyboard.press('Space');
  await host.waitForFunction((b) => window.__ft.events.filter((e) => e[0].startsWith('remove')).length > b, before, { timeout: 15000, polling: 100 });
  const ev = await host.evaluate(() => window.__ft.events.slice(-4));
  const spawn = ev.find((e) => e[0] === 'spawn:rocket');
  const remove = ev.find((e) => e[0].startsWith('remove'));
  if (!spawn) throw new Error('no rocket spawn after Space');
  const flightMs = Math.round(remove[1] - spawn[1]);
  const frames = await host.evaluate(([a, b]) => window.__ft.raf.filter((t) => t >= a && t <= b).length, [spawn[1], remove[1]]);
  if (expectFlightFrames && frames < MIN_FLIGHT_FRAMES) throw new Error(`${label}: rocket rendered in only ${frames} frame(s) during its ${flightMs} ms flight`);
  if (remove[0] !== 'remove:hit') throw new Error(`${label}: rocket did not hit — ${remove[0]}`);
  if (settleMs) await host.waitForTimeout(settleMs);
  void tPress;
  return `${label}: flight ${flightMs} ms, rendered in ${frames} frame(s), ${remove[0]}`;
};

await step('instrumentation installed (rAF deltas, main-thread heartbeat, gl.render cost, long tasks) + warm-up', async () => {
  await host.bringToFront();
  await installFt(host);
  const t0 = Date.now();
  await host.waitForTimeout(WARMUP_MS);
  const n = await host.evaluate(() => window.__ft.raf.length);
  if (n < 5) throw new Error(`only ${n} rAF frames in ${WARMUP_MS} ms — page not rendering`);
  return `${WARMUP_MS} ms, ${n} frames (${(n / (WARMUP_MS / 1000)).toFixed(1)} fps headless)`;
});

await step('fire #1 (single rocket): Space → combat:spawn → impact (combat:remove hit), blast plays', async () => {
  await guest.bringToFront();
  await guest.evaluate(() => { window.__pin.z = 530; window.__pin.x = 2; });
  await host.bringToFront();
  await host.evaluate(() => { window.__pin.z = 500; window.__pin.x = 0; });
  await arm(host);
  return await fireAndWait('single');
});

await step('fire #2 + #3 (two rockets in the air at once): re-arm while #2 flies, both hit', async () => {
  await host.bringToFront();
  await host.evaluate(() => { window.__pin.z = 500; window.__pin.x = 0; });
  const before = await evCount(host, 'remove');
  await arm(host);
  await host.keyboard.press('Space');
  await host.waitForFunction((b) => window.__ft.events.filter((e) => e[0] === 'spawn:rocket').length > b, await evCount(host, 'spawn'), { timeout: 5000, polling: 50 });
  // second rocket while the first is still flying (guest 30 m ahead → ~1.2 s flight; headless is slower)
  await arm(host);
  await host.keyboard.press('Space');
  await host.waitForFunction((b) => window.__ft.events.filter((e) => e[0].startsWith('remove')).length >= b + 2, before, { timeout: 20000, polling: 100 });
  const ev = await host.evaluate(() => window.__ft.events.slice(-5));
  const spawns = ev.filter((e) => e[0] === 'spawn:rocket');
  const removes = ev.filter((e) => e[0].startsWith('remove'));
  if (spawns.length < 2 || removes.length < 2) throw new Error('expected two spawns + two removes: ' + JSON.stringify(ev));
  if (removes.some((r) => r[0] !== 'remove:hit')) throw new Error('a rocket missed: ' + JSON.stringify(removes));
  await host.screenshot({ path: `${SHOT}/95-rocket-raf-double.png` });
  await host.waitForTimeout(2500);
  return `spawn gap ${Math.round(spawns[1][1] - spawns[0][1])} ms, flights ${removes.map((r, i) => Math.round(r[1] - spawns[i][1])).join(' / ')} ms`;
});

// ---- analysis ----
const summary = { bundle: null, viewport: VIEWPORT.join('x'), baseline: null, windows: {}, verdict: null };
await step('analysis: rAF deltas / heartbeat gaps / gl.render cost per window vs the pre-fire baseline', async () => {
  const ft = await host.evaluate(() => ({ raf: window.__ft.raf, hb: window.__ft.hb, render: window.__ft.render, long: window.__ft.long, events: window.__ft.events }));
  await host.evaluate(() => { cancelAnimationFrame(window.__ftRaf); clearTimeout(window.__ftHb); });
  const bundle = await host.evaluate(() => Array.from(document.scripts).map((s) => s.src).find((s) => /assets\/index-/.test(s))?.split('/').pop() ?? null);
  summary.bundle = bundle;
  const fires = ft.events.filter((e) => e[0] === 'fire').map((e) => e[1]);
  const firstRemove = ft.events.find((e) => e[0].startsWith('remove'))[1];
  const lastRemove = ft.events.filter((e) => e[0].startsWith('remove')).at(-1)[1];
  if (fires.length < 2) throw new Error('expected 2 Space presses, got ' + fires.length);
  const firstFire = fires[0];
  const rafPairs = ft.raf.slice(1).map((t, i) => [t, t - ft.raf[i]]);
  const stats = (pairs) => {
    const v = pairs.map((p) => p[1]).sort((a, b) => a - b);
    if (!v.length) return { n: 0, max: 0, p95: 0, mean: 0, over100: 0, over250: 0, over500: 0, over1000: 0 };
    return { n: v.length, max: +v.at(-1).toFixed(1), p95: +v[Math.min(v.length - 1, Math.floor(v.length * 0.95))].toFixed(1), mean: +(v.reduce((a, b) => a + b, 0) / v.length).toFixed(1), over100: v.filter((x) => x > 100).length, over250: v.filter((x) => x > 250).length, over500: v.filter((x) => x > 500).length, over1000: v.filter((x) => x > 1000).length };
  };
  const inWin = (pairs, a, b) => pairs.filter((p) => p[0] >= a && p[0] < b);
  const wins = {
    baseline: [firstFire - 3000, firstFire],
    fire1: [firstFire, firstRemove + 2500],
    fire23: [fires[1], lastRemove + 2500],
    fireAll: [firstFire, lastRemove + 2500],
  };
  const table = {};
  for (const [k, [a, b]] of Object.entries(wins)) {
    table[k] = { rafMs: stats(inWin(rafPairs, a, b)), heartbeatMs: stats(inWin(ft.hb, a, b)), renderMs: stats(inWin(ft.render, a, b)), longTasks: ft.long.filter((l) => l[0] >= a && l[0] < b).length };
  }
  summary.baseline = table.baseline;
  summary.windows = { fire1: table.fire1, fire23: table.fire23, fireAll: table.fireAll };
  const fmt = (s) => `n ${s.n}, mean ${s.mean}, p95 ${s.p95}, max ${s.max} ms (>100: ${s.over100}, >250: ${s.over250}, >500: ${s.over500}, >1000: ${s.over1000})`;
  for (const [k, w] of Object.entries(table)) console.log(`   [${k}] rAF ${fmt(w.rafMs)}\n   [${k}] heartbeat ${fmt(w.heartbeatMs)}\n   [${k}] gl.render ${fmt(w.renderMs)} | long tasks ${w.longTasks}`);
  const base = table.baseline;
  const firesTable = [table.fire1, table.fire23];
  const problems = [];
  for (const [name, w] of [['fire#1', table.fire1], ['fire#2+#3', table.fire23]]) {
    if (w.rafMs.n && w.rafMs.max > base.rafMs.max * RAF_MAX_FACTOR + RAF_MAX_PAD_MS) problems.push(`${name}: max rAF ${w.rafMs.max} ms > baseline ${base.rafMs.max} × ${RAF_MAX_FACTOR} + ${RAF_MAX_PAD_MS}`);
    if (w.heartbeatMs.n && w.heartbeatMs.max > base.heartbeatMs.max * HB_MAX_FACTOR + HB_MAX_PAD_MS) problems.push(`${name}: max heartbeat gap ${w.heartbeatMs.max} ms > baseline ${base.heartbeatMs.max} × ${HB_MAX_FACTOR} + ${HB_MAX_PAD_MS}`);
    if (w.renderMs.n && w.renderMs.max > base.renderMs.max * RENDER_MAX_FACTOR + RENDER_MAX_PAD_MS) problems.push(`${name}: max gl.render ${w.renderMs.max} ms > baseline ${base.renderMs.max} × ${RENDER_MAX_FACTOR} + ${RENDER_MAX_PAD_MS}`);
    if (w.rafMs.max > ABS_FREEZE_MS) problems.push(`${name}: a frame lasted ${w.rafMs.max} ms (freeze)`);
    if (w.heartbeatMs.max > ABS_FREEZE_MS) problems.push(`${name}: main thread blocked ${w.heartbeatMs.max} ms (freeze)`);
  }
  summary.verdict = problems.length ? 'FAIL' : 'PASS';
  summary.problems = problems;
  console.log('   PROBE_JSON ' + JSON.stringify(summary));
  if (problems.length) throw new Error(problems.join(' | '));
  const fa = table.fireAll;
  return `bundle ${bundle}; baseline max rAF ${base.rafMs.max} ms / heartbeat ${base.heartbeatMs.max} ms / gl.render ${base.renderMs.max} ms; fire→impact windows max rAF ${Math.max(firesTable[0].rafMs.max, firesTable[1].rafMs.max)} ms, heartbeat ${Math.max(firesTable[0].heartbeatMs.max, firesTable[1].heartbeatMs.max)} ms, gl.render ${Math.max(firesTable[0].renderMs.max, firesTable[1].renderMs.max)} ms, long tasks ${fa.longTasks}`;
});

await step('no page errors / console errors during the run', async () => {
  if (logs.length) throw new Error(logs.slice(0, 5).join(' || '));
  return 'clean';
});
await host.screenshot({ path: `${SHOT}/96-rocket-raf-end.png` });
await browser.close();
const failed = results.filter((r) => !r).length;
console.log(`\n${failed ? '💥' : '🎉'} rocket-raf probe: ${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
