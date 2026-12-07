// Quiz pacing probe (Request #11b) — Playwright, 1 page (host) + bots, default 7 s quiz interval.
//
//   PORT=3002 TEST_HOOKS=1 npx tsx src/index.ts &            (NO QUIZ_INTERVAL_MS override → 7 s)
//   cp server/test/probes/quiz-pacing.probe.mjs /tmp/pw/ && cd /tmp/pw && PW_DIR=/tmp/pw node quiz-pacing.probe.mjs
//
// Verifies, in a real browser, that the countdown to the next question starts right after the card pick:
//   1. while the three cards are on screen there is no "Câu hỏi tiếp theo sau Ns" badge yet,
//   2. quiz:ended arrives within a second of the pick (no 20 s window, no extra delay),
//   3. the badge appears as soon as the cards are gone and reads 5–7 s,
//   4. the next question pops 6.5–8 s after the pick — independent of the buff that was just applied.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
const { chromium } = createRequire(`${process.env.PW_DIR ?? '/tmp/pw'}/package.json`)('playwright');

const BASE = process.env.TEST_URL ?? 'http://127.0.0.1:3002';
const SHOT = process.env.SHOT_DIR ?? '/home/user/screenshots';
mkdirSync(SHOT, { recursive: true });
const INTERVAL = 7_000;

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await (await browser.newContext({ viewport: { width: 1024, height: 640 } })).newPage();
const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('console.error ' + m.text().slice(0, 200)); });

let passed = 0;
let failed = 0;
const check = (ok, label, detail = '') => { (ok ? passed++ : failed++); console.log(`${ok ? '✅' : '❌'} ${label}${detail ? ' — ' + detail : ''}`); };

await page.goto(`${BASE}/?debug=1`);
await page.locator('input[placeholder="Nhập biệt danh…"]').fill('Chủ Phòng');
await page.getByRole('button', { name: /Tạo Phòng/ }).click();
await page.waitForSelector('text=Người chơi trong phòng');
await page.getByRole('button', { name: /Chủ phòng tham gia đua/ }).click(); // Request #14: the creator spectates by default — this probe needs a racing host
await page.waitForSelector('button[aria-pressed="true"]', { timeout: 5000 });
for (let i = 0; i < 2; i++) { await page.getByRole('button', { name: /Thêm Bot/ }).click(); await page.waitForTimeout(500); }
await page.getByRole('button', { name: /Bắt Đầu/ }).click();
await page.waitForSelector('canvas', { timeout: 20000 });
await page.bringToFront();
await page.waitForFunction(() => !!window.__duckStore && window.__duckStore.getState().screen === 'game', null, { timeout: 20000, polling: 50 });

// event log with a shared clock
await page.evaluate(() => {
  window.__log = [];
  window.__t0 = performance.now();
  const s = window.__duckSocket;
  for (const ev of ['quiz:question', 'quiz:result', 'quiz:ended', 'cards:applied']) s.on(ev, (p) => window.__log.push({ t: Math.round(performance.now() - window.__t0), ev, kind: p.effect?.kind ?? '' }));
  window.__mark = (ev) => window.__log.push({ t: Math.round(performance.now() - window.__t0), ev });
});
const badgeCount = () => page.evaluate(() => [...document.querySelectorAll('div,span')].filter((d) => d.children.length === 0 && /Câu hỏi tiếp theo sau/.test(d.textContent ?? '')).length);
const badgeSecs = () => page.evaluate(() => { const m = document.body.innerText.match(/Câu hỏi tiếp theo sau\s*(\d+)s/); return m ? Number(m[1]) : null; });

const results = [];
for (let round = 0; round < 2; round++) {
  await page.waitForFunction(() => !!window.__duckStore.getState().quiz, null, { timeout: 60000, polling: 50 });
  await page.evaluate(() => { window.__log = []; window.__mark('QUESTION_VISIBLE'); }); // fresh log per round
  await page.waitForTimeout(2500); // read the question like a player
  await page.evaluate(() => window.__mark('ANSWER'));
  await page.keyboard.press('1');
  await page.waitForFunction(() => !!window.__duckStore.getState().cards, null, { timeout: 10000, polling: 50 });
  await page.waitForTimeout(700); // the server has long since been able to close the question (only my pick is pending)
  const badgeDuringCards = await badgeCount();
  const quizOpen = await page.evaluate(() => window.__log.every((l) => l.ev !== 'quiz:ended')); // nobody but me has to pick → still open
  await page.evaluate(() => window.__mark('PICK'));
  await page.getByRole('button', { name: 'Lá bài 2' }).click({ force: true });
  await page.waitForFunction(() => window.__duckStore.getState().cards === null, null, { timeout: 5000, polling: 50 }); // reveal finished
  await page.evaluate(() => window.__mark('CARDS_GONE'));
  if (round === 0) await page.screenshot({ path: `${SHOT}/93-quiz-countdown.png` });
  const badgeSecsNow = await badgeSecs();
  await page.waitForFunction(() => !!window.__duckStore.getState().quiz, null, { timeout: 30000, polling: 50 });
  await page.evaluate(() => window.__mark('NEXT_QUESTION'));
  const log = await page.evaluate(() => window.__log.splice(0));
  const at = (ev, nth = 0) => log.filter((l) => l.ev === ev)[nth]?.t;
  const pick = at('PICK');
  const endedAfterPick = at('quiz:ended') - pick;
  const nextAfterPick = at('NEXT_QUESTION') - pick;
  const applied = log.find((l) => l.ev === 'cards:applied')?.kind ?? '?';
  results.push({ round, badgeDuringCards, quizOpenBeforePick: quizOpen, endedAfterPick, badgeSecsNow, nextAfterPick, applied });
  check(badgeDuringCards === 0, `round ${round + 1}: no countdown badge while the cards are on screen`, `badges=${badgeDuringCards}`);
  check(quizOpen, `round ${round + 1}: the question stays open until the pick (it does not end on a timer after the answer)`);
  check(endedAfterPick >= 0 && endedAfterPick < 1000, `round ${round + 1}: quiz:ended lands right after the pick (≤ 1 s)`, `${endedAfterPick} ms after the pick`);
  // (headless GL renders at a few fps, so the reveal + DOM check can eat a second → accept 3–7)
  check(badgeSecsNow !== null && badgeSecsNow >= 3 && badgeSecsNow <= 7, `round ${round + 1}: the badge appears as soon as the cards are gone and reads 3–7 s`, `badge=${badgeSecsNow}s`);
  check(nextAfterPick >= INTERVAL - 500 && nextAfterPick <= INTERVAL + 1500, `round ${round + 1}: the next question pops ~7 s after the pick, whatever card was applied (${applied})`, `${(nextAfterPick / 1000).toFixed(2)} s after the pick`);
}
check(errors.length === 0, 'no page errors', errors.slice(0, 2).join(' | '));
console.log(`\n${passed}/${passed + failed} pacing checks passed`);
console.log(JSON.stringify(results));
await browser.close();
process.exit(failed ? 1 : 0);
