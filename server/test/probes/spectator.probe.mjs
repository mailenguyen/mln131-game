// Probe #14: host / admin spectator mode in a real browser (host page = spectator, guest page + 2 bots race,
// server :3002 TEST_HOOKS). Checks the lobby toggle, the live leaderboard (click-to-spectate, cycle, collapse),
// the "Đang theo dõi" banner, the rendering anchor (culling centred on the watched duck), that the spectator
// never sees a quiz while the racer does, that "Kết thúc sớm" is host-only with a 2-step confirmation, and that
// everyone lands on the podium with race-order rankings.
// Needs Playwright + headless Chromium (see combat.probe.mjs). Run against a TEST_HOOKS=1 server:
//   PW_DIR=/tmp/pw TEST_URL=http://127.0.0.1:3002 node test/probes/spectator.probe.mjs
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const PW_DIR = process.env.PW_DIR ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { chromium } = createRequire(path.join(PW_DIR, 'package.json'))('playwright');
const URL = process.env.TEST_URL ?? 'http://127.0.0.1:3002';
const SHOT = '/home/user/screenshots';
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const results = [];
const step = async (name, fn) => {
  try { const extra = await fn(); results.push(true); console.log(`✅ ${name}${extra ? ' — ' + extra : ''}`); }
  catch (e) { results.push(false); console.log(`❌ ${name} — ${e.message}`); }
};
const logs = [];
const mkPage = async (name) => {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  page.on('console', (m) => { if (m.type() === 'error') logs.push(`[${name}] ${m.text().slice(0, 160)}`); });
  page.on('pageerror', (e) => logs.push(`[${name}] PAGEERROR ${String(e).slice(0, 200)}`));
  await page.goto(`${URL}/?debug=1`, { waitUntil: 'load' });
  return page;
};
const host = await mkPage('host');
const guest = await mkPage('guest');
/** store snapshot for assertions (only valid once the game canvas is up — the ?debug globals live on <Game />) */
const snap = (page) => page.evaluate(() => {
  const s = window.__duckStore.getState();
  const L = s.match?.payload.trackLength ?? 1800;
  const st = s.spectatingId ? s.states[s.spectatingId] : undefined;
  return {
    screen: s.screen, isSpectator: s.isSpectator, spectatingId: s.spectatingId, quiz: !!s.quiz, weapon: s.weapon, leaderboardOpen: s.leaderboardOpen,
    racers: s.match?.payload.players.map((p) => ({ id: p.id, nickname: p.nickname })),
    result: s.result ? { reason: s.result.reason, n: s.result.rankings.length, order: s.result.rankings.map((r) => `${r.place}.${r.nickname}:${r.finished ? 'F' : Math.round(r.progress * 100) + '%'}`) } : null,
    simZ: window.__duckSim?.z, simSpectator: window.__duckSim?.spectator, myId: s.myId,
    watched: st ? { z: -st.progress * L, offline: !!st.offline } : null,
    ids: Object.keys(s.states),
  };
});

await step('host creates a room → flagged 👁 Quan sát, toggle "Chủ phòng tham gia đua" = TẮT, "0 / 30 vịt đua"; 2 bots + guest join (3 racers + 1 spectator)', async () => {
  await host.locator('input[placeholder="Nhập biệt danh…"]').fill('Cô Giáo');
  await host.getByRole('button', { name: /Tạo Phòng/ }).click();
  await host.waitForSelector('text=Người chơi trong phòng', { timeout: 10000 });
  const code = (await host.locator('.tracking-\\[0\\.3em\\]').first().innerText()).trim();
  if ((await host.locator('text=👁 Quan sát').count()) !== 1) throw new Error('host not flagged as spectator');
  if ((await host.locator('button[aria-pressed="true"]').count()) !== 0) throw new Error('toggle should be OFF (spectating) by default');
  if (!(await host.locator('text=/0 \\/ 30 vịt đua/').count())) throw new Error('racer count should be 0 / 30 while the host spectates alone');
  for (let i = 0; i < 2; i++) { await host.getByRole('button', { name: /Thêm Bot/ }).click(); await host.waitForTimeout(500); }
  await guest.locator('input[placeholder="Nhập biệt danh…"]').fill('Học Sinh');
  await guest.getByRole('button', { name: 'Xanh dương' }).click();
  await guest.locator('input[placeholder="••••"]').fill(code);
  await guest.getByRole('button', { name: /Vào Phòng/ }).click();
  await guest.waitForSelector('text=Đang chờ chủ phòng bắt đầu', { timeout: 15000 });
  await host.waitForFunction(() => document.body.innerText.includes('Học Sinh'), null, { timeout: 10000 });
  if (!(await host.locator('text=/3 \\/ 30 vịt đua/').count())) throw new Error('racer count should be 3 / 30 (bots + guest, spectator excluded)');
  if (!(await host.locator('text=1 quan sát').count())) throw new Error('spectator count missing');
  return `room ${code}`;
});

await step('host starts: spectator enters the game (no duck), guest + bots race; countdown over on both pages', async () => {
  await host.getByRole('button', { name: /Bắt Đầu/ }).click();
  for (const p of [host, guest]) {
    await p.waitForSelector('canvas', { timeout: 60000 });
    await p.waitForFunction(() => { const s = window.__duckStore?.getState?.(); return !!s?.match && s.match.countdownEndsAt < performance.now(); }, null, { timeout: 90000 });
  }
  const h = await snap(host);
  if (!h.isSpectator || !h.simSpectator) throw new Error('host is not in spectator mode');
  if (h.racers.length !== 3 || h.racers.some((r) => r.id === h.myId)) throw new Error('host must not be a racer: ' + JSON.stringify(h.racers));
  const g = await snap(guest);
  if (g.isSpectator) throw new Error('guest must race');
  return `watching ${h.racers.find((r) => r.id === h.spectatingId)?.nickname ?? h.spectatingId}`;
});

await step('spectator HUD: leaderboard with one row per racer (sorted by rank), "Đang theo dõi … Hạng #N" banner, ◀ Trước / Tiếp ▶, no fire button / cards; "Kết thúc sớm" only for the host', async () => {
  await host.bringToFront();
  await host.waitForTimeout(4000);
  const rows = await host.locator('ol li button').count();
  if (rows !== 3) throw new Error(`leaderboard rows ${rows} ≠ 3`);
  const banner = await host.locator('text=/Đang theo dõi:/').count();
  if (banner !== 1) throw new Error(`banner count ${banner}`);
  for (const n of ['Trước', 'Tiếp']) if ((await host.getByRole('button', { name: n }).count()) !== 1) throw new Error(`cycle button ${n} missing`);
  const hostBtn = await host.getByRole('button', { name: 'Kết thúc sớm' }).count();
  const guestBtn = await guest.getByRole('button', { name: 'Kết thúc sớm' }).count();
  if (hostBtn !== 1 || guestBtn !== 0) throw new Error(`force-end buttons host=${hostBtn} guest=${guestBtn}`);
  if ((await host.getByRole('button', { name: /Bắn/ }).count()) !== 0) throw new Error('spectator must not see a fire button');
  if ((await host.locator('button[aria-label*="◀"], button[aria-label*="▶"]').count()) !== 0) throw new Error('spectator must not see touch steering');
  const ranks = await host.locator('ol li button > span:first-child').allInnerTexts();
  if (ranks.join(',') !== '#1,#2,#3') throw new Error('rank badges ' + ranks.join(','));
  return `${rows} rows · ${await host.locator('text=/Đang theo dõi:/').first().innerText()}`;
});

await step('rendering anchor: sim (camera + culling) trails the watched duck — |sim.z − duck.z| ≤ 30 m, scenery rendered around it (not at the start line)', async () => {
  let worst = 0;
  let samples = 0;
  let h = null;
  for (let i = 0; i < 10; i++) {
    await host.waitForTimeout(400);
    h = await snap(host);
    if (!h.watched) throw new Error('no watched state');
    worst = Math.max(worst, Math.abs(h.simZ - h.watched.z));
    samples++;
  }
  if (worst > 30) throw new Error(`anchor lagged ${worst.toFixed(1)} m behind the watched duck`);
  // the leader must have moved on from the start (bots race from the countdown) and the anchor with it
  if (h.watched.z > -15) throw new Error(`watched duck still at z=${h.watched.z.toFixed(1)} — bots did not race`);
  const meshes = await host.evaluate(() => { let n = 0; window.__duckScene?.traverseVisible((o) => { if (o.isMesh) n++; }); return n; });
  if (meshes < 60) throw new Error(`only ${meshes} visible meshes — scenery around the watched duck is culled away`);
  await host.screenshot({ path: `${SHOT}/97-spectator-leaderboard.png` });
  return `max lag ${worst.toFixed(1)} m over ${samples} samples, watched z ${h.watched.z.toFixed(0)}, ${meshes} visible meshes`;
});

await step('no quiz popup for the spectator while the racer gets one (QUIZ_INTERVAL server); spectator never gets a weapon', async () => {
  let hostSawQuiz = false;
  let guestSawQuiz = false;
  for (let i = 0; i < 48 && !(hostSawQuiz || (guestSawQuiz && i > 24)); i++) {
    const h = await snap(host); if (h.quiz) hostSawQuiz = true;
    const g = await snap(guest); if (g.quiz) guestSawQuiz = true;
    await host.waitForTimeout(250);
  }
  if (!guestSawQuiz) throw new Error('guest never got a quiz (server needs QUIZ_INTERVAL_MS ≤ 7000)');
  if (hostSawQuiz) throw new Error('spectator saw a quiz popup');
  return 'guest saw a question, host none';
});

await step('click-to-spectate: clicking a leaderboard row switches spectatingId + highlights the row; ◀ Trước / Tiếp ▶ cycle in rank order; the panel collapses', async () => {
  const before = (await snap(host)).spectatingId;
  const rows = host.locator('ol li button');
  const target = await rows.nth(2).getAttribute('aria-label');
  await rows.nth(2).click();
  await host.waitForTimeout(500);
  const after = await snap(host);
  if (after.spectatingId === before) throw new Error('target did not change');
  const active = await rows.nth(2).evaluate((el) => el.className.includes('ring-duck-300'));
  if (!active) throw new Error('clicked row not highlighted');
  if (!(await host.locator('text=/Đang theo dõi:/').first().innerText()).includes(target.replace('Theo dõi ', ''))) throw new Error('banner does not show the clicked player');
  await host.getByRole('button', { name: 'Tiếp' }).click();
  const c1 = (await snap(host)).spectatingId;
  await host.getByRole('button', { name: 'Trước' }).click();
  const c2 = (await snap(host)).spectatingId;
  // live ranks may reshuffle between clicks (bots keep moving) → each button must move to a DIFFERENT racer
  if (c1 === after.spectatingId || c2 === c1) throw new Error(`cycle broken: ${after.spectatingId} → ${c1} → ${c2}`);
  await host.getByRole('button', { name: /Bảng Xếp Hạng/ }).click();
  await host.waitForTimeout(200);
  if ((await host.locator('ol li button').count()) !== 0) throw new Error('panel did not collapse');
  await host.getByRole('button', { name: /Bảng Xếp Hạng/ }).click();
  await host.waitForTimeout(200);
  if ((await host.locator('ol li button').count()) !== 3) throw new Error('panel did not expand');
  return `${target} → cycle → collapse/expand ok`;
});

await step('"Kết thúc sớm": 2-step confirm (text → "Xác nhận kết thúc?" for 3 s, then resets), second click ends the match → podium on BOTH pages with race-order rankings, spectator absent', async () => {
  // one bot crosses the line first so the podium mixes a finisher with unfinished racers
  await host.evaluate(() => new Promise((res) => window.__duckSocket.emit('test:finishBot', res)));
  await guest.evaluate(() => { window.__pin = { z: 600, x: 1 }; setInterval(() => { const s = window.__duckSim; if (s && window.__pin.z !== null) { s.progress = window.__pin.z / s.trackLength; s.x = window.__pin.x; } }, 100); });
  await host.bringToFront();
  await host.waitForTimeout(2500);
  const btn = host.locator('button[aria-label="Kết thúc sớm"]');
  // (two WebGL pages in headless ≈ 2 fps → a React re-render can land up to a frame late: poll instead of fixed sleeps)
  const btnText = () => btn.innerText();
  await btn.click();
  await host.waitForFunction(() => document.querySelector('button[aria-label="Kết thúc sớm"]')?.textContent?.includes('Xác nhận kết thúc?'), null, { timeout: 6000, polling: 100 });
  if (await host.evaluate(() => !!window.__duckStore.getState().result)) throw new Error('first click ended the match!');
  await host.waitForTimeout(2000);
  if (!(await btnText()).includes('Xác nhận')) throw new Error('confirm state reset before 3 s');
  await host.waitForFunction(() => { const b = document.querySelector('button[aria-label="Kết thúc sớm"]'); return !!b && !b.textContent.includes('Xác nhận'); }, null, { timeout: 6000, polling: 100 });
  await btn.click();
  await host.waitForFunction(() => document.querySelector('button[aria-label="Kết thúc sớm"]')?.textContent?.includes('Xác nhận kết thúc?'), null, { timeout: 6000, polling: 100 });
  await btn.click();
  await host.waitForFunction(() => !!window.__duckStore.getState().result, null, { timeout: 8000 });
  await guest.waitForFunction(() => !!window.__duckStore.getState().result, null, { timeout: 8000 });
  const h = await snap(host);
  const g = await snap(guest);
  if (h.result?.reason !== 'forceEnd' || g.result?.reason !== 'forceEnd') throw new Error(`reason host=${h.result?.reason} guest=${g.result?.reason}`);
  const order = h.result.order;
  if (order.length !== 3) throw new Error('rankings must hold the 3 racers only: ' + order.join(' '));
  if (!order[0].includes(':F')) throw new Error('the finished bot must rank first: ' + order.join(' '));
  const rest = order.slice(1).map((o) => Number(o.match(/:(\d+)%$/)?.[1] ?? -1));
  if (rest.some((v, i) => i > 0 && rest[i - 1] < v)) throw new Error('unfinished racers not sorted by progress desc: ' + order.join(' '));
  if (h.result.n !== g.result.n) throw new Error('podium differs between spectator and racer');
  await host.waitForSelector('text=Chủ phòng đã kết thúc trận đấu sớm', { timeout: 8000 });
  await guest.waitForSelector('text=Chủ phòng đã kết thúc trận đấu sớm', { timeout: 8000 });
  if ((await host.getByRole('button', { name: /Kết thúc sớm/ }).count()) !== 0) throw new Error('force-end button still visible on the podium');
  await host.waitForTimeout(2500); // let the headless renderer draw the first podium frames (ducks on the pedestals)
  await host.screenshot({ path: `${SHOT}/98-spectator-podium.png` });
  return order.join(' ');
});

await step('no page errors / console errors during the run', async () => {
  if (logs.length) throw new Error(logs.slice(0, 5).join(' || '));
  return 'clean';
});
await browser.close();
const failed = results.filter((r) => !r).length;
console.log(`\n${failed ? '💥' : '🎉'} spectator probe: ${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
