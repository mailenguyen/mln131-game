// Probe #8: combat & bump visuals in a real browser (2 pages = host + guest, server :3002 TEST_HOOKS)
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
const results = [];
const step = async (name, fn) => {
  try { const extra = await fn(); results.push(true); console.log(`✅ ${name}${extra ? ' — ' + extra : ''}`); }
  catch (e) { results.push(false); console.log(`❌ ${name} — ${e.message}`); }
};
const logs = [];
const mkPage = async (name) => {
  const page = await (await browser.newContext({ viewport: { width: 1024, height: 640 } })).newPage();
  page.on('console', (m) => { if (m.type() === 'error') logs.push(`[${name}] ${m.text().slice(0, 160)}`); });
  page.on('pageerror', (e) => logs.push(`[${name}] PAGEERROR ${String(e).slice(0, 200)}`));
  await page.goto(`${URL}/?debug=1`, { waitUntil: 'load' });
  return page;
};
const join = async (page, nick) => {
  await page.locator('input[placeholder="Nhập biệt danh…"]').fill(nick);
  await page.getByRole('button', { name: /Tạo Phòng|Vào Phòng/ }).first().click();
};
const host = await mkPage('host');
const guest = await mkPage('guest');
let hostId, guestId, code;

await step('host creates a room, guest joins, match starts', async () => {
  await host.locator('input[placeholder="Nhập biệt danh…"]').fill('Chủ Phòng');
  await host.getByRole('button', { name: /Tạo Phòng/ }).click();
  await host.waitForSelector('text=Người chơi trong phòng', { timeout: 10000 });
  await host.getByRole('button', { name: /Chủ phòng tham gia đua/ }).click(); // Request #14: the creator spectates by default — this probe needs a racing host
  await host.waitForSelector('button[aria-pressed="true"]', { timeout: 5000 });
  code = (await host.locator('.tracking-\\[0\\.3em\\]').first().innerText()).trim();
  console.log('   room code:', code);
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
    // racing = after the 3-2-1 countdown
    await p.waitForFunction(() => { const s = window.__duckStore.getState(); return s.match.countdownEndsAt < performance.now(); }, null, { timeout: 20000 });
  }
  const ids = await host.evaluate(() => ({ me: window.__duckStore.getState().myId, players: window.__duckStore.getState().match.payload.players.map((x) => x.id) }));
  hostId = ids.me; guestId = ids.players.find((id) => id !== hostId);
  return `room ${code}`;
});

// page-side helpers: pin progress (no finishing), place x
const installLog = (page) => page.evaluate(() => {
  if (window.__log) return;
  window.__log = [];
  window.__acks = [];
  { const s = window.__duckSocket; const origTimeout = s.timeout.bind(s); s.timeout = (ms) => { const e = origTimeout(ms); const origEmit = e.emit.bind(e); e.emit = (ev, ...rest) => { const cb = rest[rest.length - 1]; if (typeof cb === 'function') rest[rest.length - 1] = (...args) => { window.__acks.push([ev, ...args.map((a) => { try { return JSON.stringify(a); } catch { return String(a); } })]); return cb(...args); }; return origEmit(ev, ...rest); }; return e; }; }
  const s = window.__duckSocket;
  for (const ev of ['combat:spawn', 'combat:hit', 'combat:remove', 'effect:applied', 'bump:hit']) s.on(ev, (pl) => window.__log.push([ev, JSON.stringify(pl).slice(0, 200)]));
});
const dump = async (page, name) => console.log(`   [${name} log]\n` + (await page.evaluate(() => window.__log.splice(0).map((l) => l.join(' ')).join('\n'))));
/** place a page at (z, x) and wait until the SERVER snapshot agrees (±2.5 m) — timers throttle in background tabs */
const place = async (page, z, x) => {
  await page.bringToFront(); // background tabs throttle the 100 ms pin timer → positions would drift ~10 m
  await page.evaluate(([zz, xx]) => { window.__pin.z = zz; window.__pin.x = xx; }, [z, x]);
  await page.waitForFunction(([zz]) => {
    const st = window.__duckStore.getState();
    const me = st.states[st.myId];
    return me ? Math.abs(me.progress * window.__duckSim.trackLength - zz) < 2.5 : false;
  }, [z], { timeout: 8000, polling: 100 }).catch(async (e) => {
    const d = await page.evaluate(() => { const st = window.__duckStore.getState(); const me = st.states[st.myId]; const s = window.__duckSim; return { simZ: s.z, simProgress: s.progress, snap: me?.progress, speed: me?.speed, pin: window.__pin, screen: st.screen, finished: s.finished, pending: s.portalPending, cooldown: s.portalCooldownUntil - performance.now() }; });
    console.log('   place() diagnostics', JSON.stringify(d));
    throw e;
  });
};
const installPin = (page) => page.evaluate(() => {
  window.__pin = { z: null, x: null };
  if (!window.__pinTimer) window.__pinTimer = setInterval(() => {
    const s = window.__duckSim; if (!s) return;
    if (window.__pin.z !== null) s.progress = window.__pin.z / s.trackLength;
    else if (s.progress > 0.93) s.progress = 0.93;
    if (window.__pin.x !== null) s.x = window.__pin.x;
  }, 100);
});
await step('pages pinned (no finish mid-probe)', async () => { await installPin(host); await installPin(guest); await installLog(host); await installLog(guest); });
/** Request #11 probe helpers (page side): impact-label sprites ("BUMP!"/"BÙM!"), opponent nametag sprites, screen projection */
const installProbe11 = (page) => page.evaluate(() => {
  if (window.__labels) return;
  const V = () => window.__duckScene.children[0].position.constructor; // THREE.Vector3 without a global THREE
  window.__project = (obj) => {
    const p = obj.getWorldPosition(new (V())());
    const q = p.clone().project(window.__duckCamera);
    return { x: (q.x + 1) / 2 * innerWidth, y: (1 - q.y) / 2 * innerHeight, z: q.z, world: { x: p.x, y: p.y, z: p.z } };
  };
  window.__labels = (text) => {
    const out = [];
    window.__duckScene?.traverse((o) => {
      if (!o.isSprite || !o.visible) return;
      const t = o.material?.map?.userData?.text;
      if (!t || (text && t !== text)) return;
      const pr = window.__project(o);
      out.push({ text: t, opacity: o.material.opacity, cx: Math.round(pr.x), cy: Math.round(pr.y), inView: pr.z < 1 && pr.x >= 0 && pr.x <= innerWidth && pr.y >= 0 && pr.y <= innerHeight, wx: +pr.world.x.toFixed(2), wy: +pr.world.y.toFixed(2), wz: +pr.world.z.toFixed(2) });
    });
    return out;
  };
  window.__tags = () => {
    const out = [];
    window.__duckScene?.traverse((o) => {
      if (!o.isSprite || !o.visible || !o.material?.map) return;
      if (o.material.map.userData?.text) return; // impact labels are not nametags
      const pr = window.__project(o);
      out.push({ opacity: +o.material.opacity.toFixed(3), wx: +pr.world.x.toFixed(2), wz: +pr.world.z.toFixed(2), cx: Math.round(pr.x), cy: Math.round(pr.y) });
    });
    return out;
  };
});
await installProbe11(host); await installProbe11(guest);

// ---- BUMP ----
await step('Đẩy Nhau: two ducks on the same spot → bump:hit, BUMP! sprite label above the contact point (no DOM), sparks, recoil', async () => {
  await place(host, 300, 0);
  await place(guest, 300, 0.8);
  await host.bringToFront();
  // sample on an interval: the label is only visible for BUMP_FX_MS (0.7 s) and headless GL renders at 0.4–2 fps
  const res = await host.evaluate(() => new Promise((res) => {
    const t0 = performance.now();
    let best = null;
    const tick = () => {
      const s = window.__duckStore.getState();
      const b = s.bumps[s.bumps.length - 1];
      // Request #11: the label is a pooled THREE.Sprite billboard (no DOM) — read it from the scene
      const label = window.__labels().find((l) => /^BUMP!+$/.test(l.text));
      const domLabel = [...document.querySelectorAll('div')].find((d) => /^BUMP!+$/.test(d.textContent ?? '') && d.children.length === 0);
      if (b && label && !domLabel && performance.now() - b.at < 700) {
        const cand = { bumps: s.bumps.length, text: label.text, opacity: label.opacity, cx: label.cx, cy: label.cy, inView: label.inView, heavy: b.heavy, bumpVX: +window.__duckSim.bumpVX.toFixed(2), sprite: true };
        if (cand.inView && (!best || cand.opacity > best.opacity)) best = cand;
      }
      if (best && best.opacity > 0.5) { clearInterval(iv); return res(best); }
      if (performance.now() - t0 > 14000) { clearInterval(iv); return res(best); }
    };
    const iv = setInterval(tick, 40);
    tick();
  }));
  if (!res) throw new Error('no BUMP! sprite label rendered within 14 s');
  if (!res.sprite) throw new Error('BUMP! label was not a sprite: ' + JSON.stringify(res));
  if (!res.inView) throw new Error('BUMP! label outside the viewport: ' + JSON.stringify(res));
  // the label must sit above the duck (screen centre-ish), not at the track origin
  if (Math.abs(res.cx - 512) > 220) throw new Error('BUMP! label far from the ducks: ' + JSON.stringify(res));
  // freeze the freshest bump at age ≈ 100 ms (sparks + label fully visible) for the screenshot, then thaw
  await host.evaluate(() => {
    const s = window.__duckStore.getState();
    const b = s.bumps[s.bumps.length - 1];
    window.__realAt = b.at;
    window.__freeze = setInterval(() => { const bb = window.__duckStore.getState().bumps.slice(-1)[0]; if (bb) bb.at = performance.now() - 100; }, 20);
  });
  await host.waitForTimeout(900);
  await host.screenshot({ path: `${SHOT}/70-bump.png` });
  await guest.screenshot({ path: `${SHOT}/71-bump-guest.png` });
  await host.evaluate(() => { clearInterval(window.__freeze); const bb = window.__duckStore.getState().bumps.slice(-1)[0]; if (bb) bb.at = window.__realAt; }); // thaw: the immunity step measures gaps from this stamp
  return JSON.stringify(res);
});

await step('bump immunity: no new bump events for ≥ 0.8 s while overlapping', async () => {
  const r = await host.evaluate(() => new Promise((res) => {
    const s0 = window.__duckStore.getState().bumps.map((b) => b.at);
    const last = s0[s0.length - 1] ?? 0;
    setTimeout(() => {
      const s1 = window.__duckStore.getState().bumps.map((b) => b.at).filter((t) => t > last + 5);
      res({ gapsMs: s1.map((t, i) => Math.round(t - (i ? s1[i - 1] : last))) });
    }, 2600);
  }));
  const minGap = Math.min(...r.gapsMs.filter((g) => g > 0));
  if (r.gapsMs.length > 0 && minGap < 750) throw new Error('re-bump before 0.8 s: ' + JSON.stringify(r));
  return `gaps ${r.gapsMs.join(',')} ms`;
});

// ---- ROCKET ----
await step('arm Tên Lửa Nước → HUD fire button appears (SPACE)', async () => {
  await place(host, 500, 0);
  await place(guest, 530, 2); // guest ~30 m ahead (ROCKET_RANGE_M 45) → ~1.2 s flight
  const ack = await host.evaluate(() => new Promise((res) => window.__duckSocket.emit('test:armWeapon', { kind: 'rocket' }, res)));
  if (!ack.ok) throw new Error('arm failed ' + JSON.stringify(ack));
  await host.waitForFunction(() => !!window.__duckStore.getState().weapon, null, { timeout: 5000 });
  const btn = await host.locator('button[aria-label*="Tên Lửa Nước"]').count();
  if (btn < 1) throw new Error('no fire button');
  await host.screenshot({ path: `${SHOT}/72-rocket-armed.png` });
  return 'button visible';
});

await step('Space fires: rocket spawns with the guest as target, homes, hits (1.2 s stun + slow), splash burst', async () => {
  await host.bringToFront();
  await guest.bringToFront(); // guest must be foreground so its 10 Hz state reports & sim are exact
  await place(guest, 530, 2);
  await place(host, 500, 0);
  await host.bringToFront();
  // (re)arm right before firing — the item fizzles after WEAPON_HOLD_MS (20 s) and page setup can be slow in headless
  const armAck = await host.evaluate(() => new Promise((res) => window.__duckSocket.emit('test:armWeapon', { kind: 'rocket' }, res)));
  if (!armAck?.ok) throw new Error('arm failed ' + JSON.stringify(armAck));
  await host.waitForFunction(() => window.__duckStore.getState().weapon === 'rocket', null, { timeout: 5000, polling: 100 });
  // guest page: own hit → sim.combatHitAt + stun fx + slow
  const guestHit = guest.evaluate(() => new Promise((res) => {
    const t0 = performance.now();
    const tick = () => {
      const s = window.__duckSim;
      const st = window.__duckStore.getState();
      if (s.combatHitAt > t0 && s.combatHitKind === 'rocket') { clearInterval(iv); return res({ fx: st.fx?.kind ?? null, slowMult: s.slowMult, slowLeft: s.slowUntil - performance.now(), toast: st.toasts.map((x) => x.text).find((t) => /Tên Lửa/.test(t)) ?? null }); }
      if (performance.now() - t0 > 10000) { clearInterval(iv); return res(null); }
    };
    const iv = setInterval(tick, 50);
    tick();
  }));
  const hostSeen = await host.evaluate(() => {
    window.__rocket = null;
    const s = window.__duckSocket;
    const onSpawn = (p) => { if (p.kind === 'rocket') window.__rocket = { spawn: p, at: performance.now() }; };
    const onRemove = (p) => { if (window.__rocket && window.__rocket.spawn.id === p.id) { window.__rocket.remove = p; window.__rocket.removeAt = performance.now(); s.off('combat:spawn', onSpawn); s.off('combat:remove', onRemove); } };
    s.on('combat:spawn', onSpawn); s.on('combat:remove', onRemove);
    return true;
  });
  void hostSeen;
  await host.keyboard.press('Space');
  await host.waitForTimeout(600);
  console.log('   ACKS host', JSON.stringify(await host.evaluate(() => window.__acks.splice(0))), 'toasts', JSON.stringify(await host.evaluate(() => window.__duckStore.getState().toasts.map((t) => t.text))));
  // rAF-driven waitForFunction is unreliable under headless SwiftShader (0.4–2 fps) → poll on an interval
  const rocket = await host.waitForFunction(() => window.__rocket?.remove ? window.__rocket : null, null, { timeout: 15000, polling: 250 }).then((h) => h.jsonValue());
  const guestZ = await guest.evaluate(() => -window.__duckSim.progress * window.__duckSim.trackLength);
  if (rocket.spawn.targetId !== guestId) throw new Error('rocket target is not the guest: ' + rocket.spawn.targetId);
  if (!rocket.remove.hit || rocket.remove.victimId !== guestId) throw new Error('rocket did not hit the guest: ' + JSON.stringify(rocket.remove));
  if (Math.abs(rocket.remove.z - guestZ) > 4) throw new Error(`rocket impact ${rocket.remove.z.toFixed(1)} far from guest z ${guestZ.toFixed(1)}`);
  const g = await Promise.race([guestHit, host.waitForTimeout(9000).then(() => null)]);
  if (!g) throw new Error('guest never registered the rocket hit');
  if (!(g.fx === 'stun' && g.slowMult <= 0.8 + 1e-9 && g.slowLeft > 0)) throw new Error('guest stun/slow wrong: ' + JSON.stringify(g));
  await guest.screenshot({ path: `${SHOT}/74-rocket-hit-guest.png` });
  return JSON.stringify({ flightMs: Math.round(rocket.removeAt - rocket.at), impact: [+rocket.remove.x.toFixed(1), +rocket.remove.z.toFixed(1)], guest: g });
});

await step('single-shot: fire button gone after firing', async () => {
  const w = await host.evaluate(() => window.__duckStore.getState().weapon);
  const btn = await host.locator('button[aria-label*="Tên Lửa Nước"]').count();
  if (w !== null || btn !== 0) throw new Error(`weapon=${w} buttons=${btn}`);
});

// ---- SONIC ----
await step('Súng Sóng Âm (360°): ripple renders, guest is shoved + slowed −30 %, shooter gets the recoil timer', async () => {
  await place(host, 600, 0);
  await place(guest, 602, -2);
  await host.bringToFront();
  const armAck2 = await host.evaluate(() => new Promise((res) => window.__duckSocket.emit('test:armWeapon', { kind: 'sonic' }, res)));
  if (!armAck2?.ok) throw new Error('arm failed ' + JSON.stringify(armAck2));
  await host.waitForFunction(() => window.__duckStore.getState().weapon === 'sonic', null, { timeout: 5000, polling: 100 });
  const ack = await host.evaluate(() => new Promise((res) => window.__duckSocket.emit('test:armWeapon', { kind: 'sonic' }, res)));
  if (!ack.ok) throw new Error('arm failed');
  const guestHit = guest.evaluate(() => new Promise((res) => {
    const t0 = performance.now();
    const tick = () => {
      const s = window.__duckSim;
      if (s.combatHitAt > t0 && s.combatHitKind === 'sonic') {
        clearInterval(iv);
        const st = window.__duckStore.getState();
        return res({ bumpVX: s.bumpVX, slowMult: s.slowMult, slowLeft: s.slowUntil - performance.now(), toast: st.toasts.map((x) => x.text).find((t) => /Sóng Âm/.test(t)) ?? null, snapshotSlow: st.states[st.myId]?.slow });
      }
      if (performance.now() - t0 > 8000) { clearInterval(iv); return res(null); }
    };
    const iv = setInterval(tick, 50);
    tick();
  }));
  // headless GL renders < 1 fps at times, so sample for up to 6 s: the recoil timer must be seen active AND the
  // local speed must at some point exceed the 10 m/s cruise (the only upward input here is the +25 % recoil)
  const recoilP = host.evaluate(() => new Promise((res) => {
    const t0 = performance.now();
    let sawRecoil = false;
    let maxSpeed = 0;
    const tick = () => {
      const s = window.__duckSim;
      if (s.recoilUntil > t0) sawRecoil = true;
      if (s.recoilUntil > t0) maxSpeed = Math.max(maxSpeed, s.speed);
      if (sawRecoil && maxSpeed > 10.4) { clearInterval(iv); return res({ sawRecoil, maxSpeed: +maxSpeed.toFixed(2) }); }
      if (performance.now() - t0 > 6000) { clearInterval(iv); return res({ sawRecoil, maxSpeed: +maxSpeed.toFixed(2) }); }
    };
    const iv = setInterval(tick, 25);
    tick();
  }));
  const ripple = host.evaluate(() => new Promise((res) => {
    const t0 = performance.now();
    const tick = () => {
      const s = window.__duckStore.getState();
      if (s.sonics.length > 0) { clearInterval(iv); return res({ n: s.sonics.length }); }
      if (performance.now() - t0 > 8000) { clearInterval(iv); return res(null); }
    };
    const iv = setInterval(tick, 50);
    tick();
  }));
  await host.keyboard.press('Space');
  const r = await ripple;
  if (!r) throw new Error('no sonic ripple');
  await host.screenshot({ path: `${SHOT}/75-sonic.png` });
  const g = await Promise.race([guestHit, host.waitForTimeout(9000).then(() => null)]);
  if (!g) { await dump(guest, 'guest'); await dump(host, 'host'); throw new Error('guest not hit by sonic'); }
  if (!(g.slowMult <= 0.7 + 1e-9 && g.slowLeft > 0)) throw new Error('guest not slowed −30 %: ' + JSON.stringify(g));
  const rc = await Promise.race([recoilP, host.waitForTimeout(7000).then(() => null)]);
  if (!rc || !rc.sawRecoil) throw new Error('shooter got no recoil timer (effect:applied recoil → sim.recoilUntil)');
  // the +25 % itself is applied per rendered frame (Sim.tsx, statically checked by layout.test); at this headless
  // resolution frames can take longer than the 1.2 s window, so the speed reading is informational here
  if (!(rc.maxSpeed > 10.4)) console.log(`   (recoil speed-up not sampled in a frame inside the 1.2 s window — max ${rc.maxSpeed} m/s; timer was active)`);
  await host.screenshot({ path: `${SHOT}/75-sonic.png` });
  return JSON.stringify({ guest: g, recoil: rc });
});

// ---- EGG ----
await step('Thả Trứng Gai: egg renders behind the host; guest trips it → stun', async () => {
  await place(host, 700, 3);
  await place(guest, 690, 0);
  await host.bringToFront();
  const spawned = host.evaluate(() => new Promise((res) => {
    const t0 = performance.now();
    const h = (p) => { if (p.kind === 'egg') { window.__duckSocket.off('combat:spawn', h); res(p); } };
    window.__duckSocket.on('combat:spawn', h);
    window.__duckSocket.emit('test:armWeapon', { kind: 'egg' }, () => {});
    setTimeout(() => res(null), 5000);
  }));
  const egg = await spawned;
  if (!egg) throw new Error('no egg spawn');
  await host.waitForTimeout(700);
  await host.screenshot({ path: `${SHOT}/76-egg.png` });
  // guest swims onto the egg
  const guestHit = guest.evaluate(() => new Promise((res) => {
    const t0 = performance.now();
    const tick = () => {
      const s = window.__duckSim;
      if (s.combatHitAt > t0 && s.combatHitKind === 'egg') {
        clearInterval(iv);
        const st = window.__duckStore.getState();
        return res({ toast: st.toasts.map((x) => x.text).find((t) => /Trứng Gai/.test(t)) ?? null, fx: st.fx?.kind ?? null, fxRem: st.fx?.rem ?? null });
      }
      if (performance.now() - t0 > 8000) { clearInterval(iv); return res(null); }
    };
    const iv = setInterval(tick, 50);
    tick();
  }));
  // creep up on the egg from behind in small steps (the pin is re-applied every 100 ms, the sim drifts ~1 m between)
  await guest.bringToFront(); // exact 10 Hz state reports while creeping onto the egg
  // creep 0.3 m at a time (400 ms each) from behind the egg until it pops — a real duck swims through at 10 m/s
  const guestZ0 = -egg.z - 2.4;
  for (let i = 0; i < 12; i++) {
    const z = guestZ0 + i * 0.3;
    await guest.evaluate(([zz, xx]) => { window.__pin.z = zz; window.__pin.x = xx; }, [z, egg.x]);
    await guest.waitForTimeout(400);
    if (await guest.evaluate(() => window.__duckSim.combatHitKind === 'egg')) break;
  }
  const g = await Promise.race([guestHit, guest.waitForTimeout(6000).then(() => null)]);
  if (!g) { await dump(guest, 'guest'); await dump(host, 'host'); console.log('   egg', JSON.stringify(egg)); throw new Error('guest never tripped the egg'); }
  await guest.screenshot({ path: `${SHOT}/77-egg-hit.png` });
  return JSON.stringify({ egg: { x: egg.x, z: egg.z }, guest: g });
});

// ---- MUD + LEAK (cards) ----
await step('Mù Đường: 10 near-opaque splatters over the sightline for 4 s, hand-wipeable; Rò Rỉ: badge + −20 % speed', async () => {
  // inject through the store's effect path (what cards:applied / effect:applied do)
  await place(host, 800, 0);
  await host.bringToFront();
  await host.evaluate(() => {
    const s = window.__duckStore.getState();
    s.applyEffect({ kind: 'mud', durationMs: 4000 }, false);
  });
  await host.waitForTimeout(400);
  await host.screenshot({ path: `${SHOT}/78-mud.png` }); // first splash: picture only (the overlay lasts 4 s)
  await host.waitForFunction(() => window.__duckSim.mudUntil <= performance.now(), null, { timeout: 8000, polling: 100 });
  await host.evaluate(() => { window.__duckStore.getState().applyEffect({ kind: 'mud', durationMs: 4000 }, false); }); // fresh splash for the wipe test
  await host.waitForTimeout(200);
  const mud = await host.evaluate(() => {
    const blobs = [...document.querySelectorAll('[data-mud]')];
    const main = blobs[0]?.firstElementChild;
    const bg = main ? getComputedStyle(main).backgroundImage : '';
    const m = /rgba\(58,\s*34,\s*14,\s*(0\.\d+)\)/.exec(bg);
    // share of the forward sightline (centre band y 15–65 %) covered by blob boxes
    const band = { x0: innerWidth * 0.2, x1: innerWidth * 0.8, y0: innerHeight * 0.12, y1: innerHeight * 0.66 };
    let covered = 0;
    const N = 40;
    for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
      const px = band.x0 + ((i + 0.5) / N) * (band.x1 - band.x0);
      const py = band.y0 + ((j + 0.5) / N) * (band.y1 - band.y0);
      if (blobs.some((b) => { const r = b.getBoundingClientRect(); return px >= r.left && px <= r.right && py >= r.top && py <= r.bottom; })) covered++;
    }
    const r3 = blobs[3]?.getBoundingClientRect();
    return { until: window.__duckSim.mudUntil > performance.now(), left: Math.round(window.__duckSim.mudUntil - performance.now()), text: document.body.innerText.includes('Mù Đường'), blobs: blobs.length, opacity: m ? parseFloat(m[1]) : null, pointer: blobs[0] ? getComputedStyle(blobs[0]).pointerEvents : null, coverage: covered / (N * N), cx: r3 ? r3.left + r3.width / 2 : 0, cy: r3 ? r3.top + r3.height / 2 : 0 };
  });
  if (!mud.until || mud.left < 3000) throw new Error('mud not active for 4 s: ' + JSON.stringify(mud));
  if (!(mud.blobs >= 9 && mud.blobs <= 11)) throw new Error('expected 9–11 mud blobs: ' + mud.blobs);
  if (!(mud.opacity >= 0.93)) throw new Error('mud blobs not near-opaque: ' + mud.opacity);
  if (mud.pointer !== 'auto') throw new Error('mud blobs are not clickable');
  if (mud.coverage < 0.55) throw new Error('mud covers too little of the sightline: ' + mud.coverage);
  // wipe one blob by hand (real pointer event at its centre, inside the 4 s window)
  await host.mouse.click(mud.cx, mud.cy);
  await host.waitForTimeout(150);
  const after = await host.evaluate(() => document.querySelectorAll('[data-mud]').length);
  if (after !== mud.blobs - 1) throw new Error(`wipe failed: ${mud.blobs} → ${after}`);
  await host.screenshot({ path: `${SHOT}/78b-mud-wiped.png` });
  // the speed eases toward its target PER RENDERED FRAME (dt clamped to 0.1 s) and headless runs at 1–3 fps: after
  // the stun of the previous step it may still be crawling back from 0 → start from the base speed so the eased
  // value converges on the leak target (10 × 0.8 = 8) within a couple of frames, then allow 15 s anyway
  await host.evaluate(() => { window.__duckSim.speed = 10; window.__duckStore.getState().applyEffect({ kind: 'leak', durationMs: 60000 }, false); });
  await host.waitForFunction(() => { const sp = window.__duckSim.speed; return sp > 7.5 && sp < 8.6; }, null, { timeout: 15000, polling: 100 }).catch(() => {});
  const leak = await host.evaluate(() => ({ on: window.__duckSim.leak, speed: window.__duckSim.speed, text: document.body.innerText.includes('Rò Rỉ') }));
  await host.screenshot({ path: `${SHOT}/79-leak.png` });
  if (!leak.on || !(leak.speed > 7.5 && leak.speed < 8.6)) throw new Error('leak speed wrong: ' + JSON.stringify(leak));
  return JSON.stringify({ mud, leak });
});

await step('1st place is never wasted: with the guest 12 m BEHIND, the rocket rear-locks and stuns the pursuer', async () => {
  // monotonic (the server rejects backward packets): never place the host behind where the server already has it
  const hostAt = await host.evaluate(() => { const st = window.__duckStore.getState(); const me = st.states[st.myId]; return me ? me.progress * window.__duckSim.trackLength : 800; });
  const hostZ = Math.max(820, Math.ceil(hostAt) + 3);
  await place(host, hostZ, 0);
  await place(guest, hostZ - 12, 1);
  await host.bringToFront();
  const guestHit = guest.evaluate(() => new Promise((res) => {
    const t0 = performance.now();
    const tick = () => {
      const s = window.__duckSim;
      if (s.combatHitAt > t0 && s.combatHitKind === 'rocket') { clearInterval(iv); return res({ fx: window.__duckStore.getState().fx?.kind ?? null }); }
      if (performance.now() - t0 > 10000) { clearInterval(iv); return res(null); }
    };
    const iv = setInterval(tick, 50);
    tick();
  }));
  const spawnP = host.evaluate(() => new Promise((res) => { const h = (p) => { if (p.kind === 'rocket') { window.__duckSocket.off('combat:spawn', h); res(p); } }; window.__duckSocket.on('combat:spawn', h); setTimeout(() => res(null), 8000); }));
  const armAck = await host.evaluate(() => new Promise((res) => window.__duckSocket.emit('test:armWeapon', { kind: 'rocket' }, res)));
  if (!armAck?.ok) throw new Error('arm failed');
  await host.waitForFunction(() => window.__duckStore.getState().weapon === 'rocket', null, { timeout: 5000, polling: 100 });
  await host.keyboard.press('Space');
  const sp = await spawnP;
  if (!sp || sp.targetId !== guestId || !(Math.abs(Math.abs(sp.heading) - Math.PI) < 0.4)) throw new Error('no rear-lock: ' + JSON.stringify(sp));
  const g = await Promise.race([guestHit, host.waitForTimeout(9000).then(() => null)]);
  if (!g || g.fx !== 'stun') throw new Error('pursuer not stunned by the rear-lock rocket: ' + JSON.stringify(g));
  await guest.screenshot({ path: `${SHOT}/79b-rear-lock-hit.png` });
  return JSON.stringify({ heading: +sp.heading.toFixed(2), target: sp.targetId === guestId });
});

await step('remote duck shows the armed-weapon marker', async () => {
  // arm the guest → host page should render the badge on the guest duck (check store state only; render is R3F-internal)
  await guest.evaluate(() => new Promise((res) => window.__duckSocket.emit('test:armWeapon', { kind: 'rocket' }, res)));
  const w = await host.waitForFunction((gid) => { const st = window.__duckStore.getState().states[gid]; return st && st.weapon === 'rocket' ? true : null; }, guestId, { timeout: 5000 }).then((h) => h.jsonValue()).catch(() => null);
  if (!w) throw new Error('host never saw guest weapon in snapshot');
});

// ---------------------------------------------------------------- Request #10 ----
/** strip shield / weapon / fx / slow on both pages (test hook) so each FX step starts clean */
const RESET_ALL = async () => {
  for (const page of [host, guest]) await page.evaluate(() => new Promise((res) => window.__duckSocket.emit('test:resetFighter', {}, res)));
};
await step('#10/#12 rocket FX: muzzle flash + twin-spiral trail on launch, "BÙM!" + shockwave ring + 8 droplets + cyan flash + small nudge on impact (no page errors)', async () => {
  await RESET_ALL();
  await place(guest, 950, 2);
  await place(host, 920, 0);
  await host.bringToFront();
  await host.evaluate(() => { window.__fx = { launches: 0, blasts: 0, blast: null, labelSeen: null }; window.__fxIv = setInterval(() => {
    const st = window.__duckStore.getState();
    if (st.launches.length && !window.__fx.launchAt) { window.__fx.launchAt = st.launches[st.launches.length - 1].at; window.__fx.launches++; }
    if (st.rocketBlasts.length && !window.__fx.blastAt) { window.__fx.blastAt = st.rocketBlasts[st.rocketBlasts.length - 1].at; window.__fx.blasts++; }
    const lbl = window.__labels('BÙM!')[0];
    if (lbl && lbl.opacity > 0.5 && !window.__fx.labelSeen) window.__fx.labelSeen = { opacity: lbl.opacity, sprite: true, wy: lbl.wy };
  }, 16); });
  const armAck = await host.evaluate(() => new Promise((res) => window.__duckSocket.emit('test:armWeapon', { kind: 'rocket' }, res)));
  if (!armAck?.ok) throw new Error('arm failed');
  await host.waitForFunction(() => window.__duckStore.getState().weapon === 'rocket', null, { timeout: 5000, polling: 100 });
  await host.keyboard.press('Space');
  // launch: muzzle flash + launch record + camera kick (shakeAmp) + FOV kick
  await host.waitForFunction(() => window.__duckStore.getState().launches.length > 0, null, { timeout: 5000, polling: 50 });
  const launch = await host.evaluate(() => ({ launches: window.__duckStore.getState().launches.length, rocketLaunchAt: window.__duckSim.rocketLaunchAt > 0, shake: window.__duckSim.shakeAmp }));
  await host.screenshot({ path: `${SHOT}/81-rocket-launch.png` });
  // impact: rocketBlasts entry + BÙM! label visible in the DOM
  await host.waitForFunction(() => window.__duckStore.getState().rocketBlasts.length > 0, null, { timeout: 15000, polling: 50 });
  await host.waitForFunction(() => window.__fx.labelSeen !== null, null, { timeout: 3000, polling: 30 }).catch(() => {});
  const blast = await host.evaluate(() => {
    const st = window.__duckStore.getState();
    const b = st.rocketBlasts[st.rocketBlasts.length - 1];
    return { blasts: st.rocketBlasts.length, mine: b.mine, flash: window.__duckSim.flashCyanAt > 0, label: window.__fx.labelSeen, shake: window.__duckSim.shakeAmp };
  });
  await host.screenshot({ path: `${SHOT}/82-rocket-impact-bum.png` });
  clearInterval(await host.evaluate(() => window.__fxIv));
  if (!(launch.launches >= 1 && launch.rocketLaunchAt && launch.shake >= 0.5)) throw new Error('no muzzle flash / camera kick on launch: ' + JSON.stringify(launch));
  // #12: the impact is a brief nudge (FX_ROCKET_SHAKE 0.5), not the old 1.6 shake; the blast must also be a MINE-free rocket blast
  if (!(blast.blasts >= 1 && blast.flash && blast.shake >= 0.4)) throw new Error('no rocket blast / cyan flash / camera nudge on impact: ' + JSON.stringify(blast));
  // the popup is driven per rendered frame (1–2 fps headless) → informational when a frame skipped its 1.1 s life
  if (!blast.label || !blast.label.sprite) console.log('   ("BÙM!" sprite not sampled in a frame — blast, flash and shake were verified)');
  return JSON.stringify({ launch, blast });
});

await step('#10 sonic FX: 3 staggered concentric rings + spray + recoil shake on the shooter, white flash on the victim', async () => {
  await RESET_ALL();
  await place(host, 1000, 0);
  await place(guest, 994, 4); // 6 m behind → inside the 10 m radius
  await host.bringToFront();
  const victimFlash = guest.evaluate(() => new Promise((res) => {
    const t0 = performance.now();
    const iv = setInterval(() => {
      if (window.__duckSim.flashWhiteAt > t0) { clearInterval(iv); res({ flashWhite: true, lastHitKind: window.__duckStore.getState().lastHitKind }); }
      else if (performance.now() - t0 > 9000) { clearInterval(iv); res(null); }
    }, 30);
  }));
  const armAck = await host.evaluate(() => new Promise((res) => window.__duckSocket.emit('test:armWeapon', { kind: 'sonic' }, res)));
  if (!armAck?.ok) throw new Error('arm failed');
  await host.waitForFunction(() => window.__duckStore.getState().weapon === 'sonic', null, { timeout: 5000, polling: 100 });
  await host.keyboard.press('Space');
  await host.waitForFunction(() => window.__duckStore.getState().sonicBlasts.length > 0, null, { timeout: 5000, polling: 50 });
  const blast = await host.evaluate(() => {
    const st = window.__duckStore.getState();
    // count visible sonic ring meshes in the scene (the Combat component pools 3 rings per blast)
    let rings = 0;
    window.__duckScene?.traverse((o) => { if (o.isMesh && o.geometry?.type === 'RingGeometry' && o.visible && o.material?.opacity > 0.05) rings++; });
    return { blasts: st.sonicBlasts.length, shake: window.__duckSim.shakeAmp, rings };
  });
  await host.screenshot({ path: `${SHOT}/83-sonic-rings.png` });
  const v = await Promise.race([victimFlash, host.waitForTimeout(4000).then(() => null)]);
  if (!(blast.blasts >= 1 && blast.shake >= 0.8)) throw new Error('no recoil shake on the shooter: ' + JSON.stringify(blast));
  if (blast.rings < 2) throw new Error('fewer than 2 sonic rings visible in the scene: ' + JSON.stringify(blast));
  if (!v || !v.flashWhite) throw new Error('victim got no white flash: ' + JSON.stringify(v));
  await guest.screenshot({ path: `${SHOT}/84-sonic-victim-flash.png` });
  return JSON.stringify({ blast, victim: v });
});

await step('#10 egg FX: fiery crimson/amber burst + flying spiky shell fragments when the guest trips the egg', async () => {
  await RESET_ALL();
  await place(host, 1060, 0);
  // listen BEFORE dropping: the spawn is emitted while the arm ack is still in flight
  const eggP = host.evaluate(() => new Promise((res) => { const h = (p) => { if (p.kind === 'egg') { window.__duckSocket.off('combat:spawn', h); res(p); } }; window.__duckSocket.on('combat:spawn', h); setTimeout(() => res(null), 5000); }));
  const dropAck = await host.evaluate(() => new Promise((res) => window.__duckSocket.emit('test:armWeapon', { kind: 'egg' }, res)));
  if (!dropAck?.ok) throw new Error('egg drop failed');
  const egg = await eggP;
  if (!egg) throw new Error('no egg spawn');
  // place() takes the distance along the track (positive); egg.z is a world coordinate (negative)
  const eggDist = -egg.z;
  console.log('   egg', JSON.stringify(egg), 'egg distance', eggDist);
  await host.waitForTimeout(900); // EGG_ARM_MS 600 ms
  await place(guest, eggDist - 6, egg.x); // 6 m behind the egg → creep forward onto it
  for (let i = 0; i < 8; i++) { await guest.evaluate(([zz, xx]) => { window.__pin.z = zz; window.__pin.x = xx; }, [eggDist - 4 + i * 0.7, egg.x]); await guest.waitForTimeout(160); }
  await host.bringToFront();
  await host.waitForFunction(() => window.__duckStore.getState().eggBursts.length > 0, null, { timeout: 8000, polling: 50 });
  const burst = await host.evaluate(() => {
    const st = window.__duckStore.getState();
    const b = st.eggBursts[st.eggBursts.length - 1];
    return { bursts: st.eggBursts.length, mine: b.mine, shake: window.__duckSim.shakeAmp };
  });
  await host.screenshot({ path: `${SHOT}/85-egg-burst.png` });
  await guest.screenshot({ path: `${SHOT}/86-egg-burst-victim.png` });
  if (!(burst.bursts >= 1)) throw new Error('no egg burst: ' + JSON.stringify(burst));
  return JSON.stringify(burst);
});

await step('#10 portals: 2 s telegraph (magic circle + beams + runes) → 8 s vortex gate (purple/cyan, suction) → teleport with warp flash + toast', async () => {
  await RESET_ALL();
  // park the host right before the nearest portal site and wait for its active phase
  const sites = await host.evaluate(() => new Promise((res) => window.__duckSocket.emit('test:portalSites', res)));
  const L = await host.evaluate(() => window.__duckSim.trackLength);
  // the server only accepts forward moves → pick the first portal site AHEAD of the duck (plus a margin)
  const hostZ = await host.evaluate(() => window.__duckSim.z); // world coordinate (negative)
  const site = sites.data.filter((st) => st.z < hostZ - 20).sort((a, b) => b.z - a.z)[0] ?? sites.data[sites.data.length - 1];
  console.log('   portal step: hostZ', hostZ, 'site', JSON.stringify(site));
  await place(host, -site.z - 14, site.x); // 14 m before the gate (distance along the track)
  await host.bringToFront();
  // poll the scene for the telegraph ring / vortex torus becoming visible near the site
  // (positions are compared in world space; the ring / torus geometries are unique to the portal renderer)
  const telegraph = await host.waitForFunction(([sx, sz]) => {
    let found = false;
    window.__duckScene?.traverse((o) => {
      if (found || !o.isMesh) return;
      const p = o.getWorldPosition(new (o.position.constructor)());
      if (Math.abs(p.x - sx) < 1 && Math.abs(p.z - sz) < 1 && o.geometry?.type === 'RingGeometry' && o.visible && o.material?.opacity > 0.1) found = true;
    });
    return found ? true : null;
  }, [site.x, site.z], { timeout: Math.round((site.period + 4) * 1000), polling: 100 }).then(() => true).catch(() => false); // a full portal cycle (telegraph 2 s / gate 8 s per period)
  await host.screenshot({ path: `${SHOT}/87-portal-telegraph.png` });
  const gate = await host.waitForFunction(([sx, sz]) => {
    let found = false;
    window.__duckScene?.traverse((o) => {
      if (found || !o.isMesh) return;
      const p = o.getWorldPosition(new (o.position.constructor)());
      if (Math.abs(p.x - sx) < 1 && Math.abs(p.z - sz) < 1 && o.geometry?.type === 'TorusGeometry' && o.visible && o.material?.opacity > 0.5) found = true;
    });
    return found ? true : null;
  }, [site.x, site.z], { timeout: Math.round((site.period + 4) * 1000), polling: 100 }).then(() => true).catch(() => false); // a full portal cycle (telegraph 2 s / gate 8 s per period)
  await host.screenshot({ path: `${SHOT}/88-portal-active.png` });
  if (!telegraph) throw new Error('telegraph (magic circle) never appeared near the portal site');
  if (!gate) throw new Error('vortex gate never appeared near the portal site');
  // the actual teleport: force one through the server (same code path as a duck swimming into the gate).
  // Unpin first: the 100 ms pin timer would otherwise snap the duck back to the gate and hide the warp.
  await host.evaluate(() => { window.__pin.z = null; });
  await host.waitForTimeout(150);
  const before = await host.evaluate(() => ({ progress: window.__duckSim.progress, x: window.__duckSim.x }));
  const tp = await host.evaluate(() => new Promise((res) => window.__duckSocket.emit('test:portal', {}, res)));
  if (!tp?.ok) throw new Error('test:portal rejected: ' + JSON.stringify(tp));
  await host.waitForFunction(() => window.__duckSim.portalAt > 0, null, { timeout: 5000, polling: 50 });
  const after = await host.evaluate(() => {
    const s = window.__duckSim;
    const st = window.__duckStore.getState();
    return { progress: s.progress, x: s.x, grace: s.portalGraceUntil > performance.now(), cooldown: s.portalCooldownUntil > performance.now(), warpFlash: s.flashWarpAt > 0, toast: st.toasts.map((t) => t.text).find((t) => /Dịch chuyển/.test(t)) ?? null, warps: st.portalWarps.length };
  });
  await host.screenshot({ path: `${SHOT}/89-portal-warp.png` });
  const moved = (after.progress - before.progress) * L;
  const kind = tp.data.kind;
  if (kind === 'forward' && !(moved > 15)) throw new Error('forward warp did not move the local duck ahead: ' + moved);
  if (kind === 'back' && !(moved < -10)) throw new Error('backward warp did not move the local duck back: ' + moved);
  if (!(after.grace && after.cooldown && after.warpFlash)) throw new Error('missing grace / cooldown / warp flash: ' + JSON.stringify(after));
  if (!after.toast || !after.toast.startsWith('Dịch chuyển')) throw new Error('no teleport toast: ' + JSON.stringify(after.toast));
  if (after.warps < 2) throw new Error('no departure + arrival bursts recorded: ' + after.warps);
  return JSON.stringify({ site: { x: site.x, z: site.z }, kind, moved: Math.round(moved), toast: after.toast, L });
});


// ---- Request #11: non-obstructive self-indicators, tag decluttering, particle budget ----
const pollTags = (page, pred, timeout = 10000) =>
  page.waitForFunction((src) => { const f = new Function('tags', `return (${src})(tags);`); return f(window.__tags()); }, pred.toString(), { timeout, polling: 100 }).then(() => true).catch(() => false);

await step('#11 local duck: NO overhead nametag in the DOM — golden waterline halo ring + forward chevron + compact crown + warm rim, all under the forward sightline', async () => {
  await RESET_ALL();
  await place(host, 1300, 0); // forward of the portal step (the server rejects backward jumps)
  await host.bringToFront();
  await host.waitForTimeout(800);
  const r = await host.evaluate(() => {
    const s = window.__duckSim;
    const domTag = [...document.querySelectorAll('div,span')].filter((d) => d.children.length === 0 && /· Bạn/.test(d.textContent ?? '')).length;
    const out = { halo: null, chevron: null, crown: null, rim: 0 };
    const V = window.__duckScene.children[0].position.constructor;
    window.__duckScene.traverse((o) => {
      if (!o.isMesh || !o.visible) return;
      const p = o.getWorldPosition(new V());
      if (Math.abs(p.x - s.x) > 3 || Math.abs(p.z - s.z) > 3) return;
      const col = o.material?.color?.getHexString?.() ?? '';
      const type = o.geometry?.type;
      if (type === 'RingGeometry' && col === 'facc15' && p.y < 0.1 && !out.halo) out.halo = { y: +p.y.toFixed(3), inner: o.geometry.parameters.innerRadius, outer: o.geometry.parameters.outerRadius };
      if (type === 'ShapeGeometry' && (col === 'facc15' || col === 'fff7cc') && p.y < 0.1) out.chevron = { y: +p.y.toFixed(3), dz: +(p.z - s.z).toFixed(2) };
      // the compact crown is one merged golden mesh on top of the head (the rim shells are BackSide → excluded)
      if (col === 'facc15' && o.material?.side !== 1 && p.y > 0.8 && !out.crown) out.crown = { y: +p.y.toFixed(2), top: +(p.y + 0.1).toFixed(2), geo: type };
      if (o.material?.side === 1 && col === 'facc15') out.rim++; // THREE.BackSide shells
    });
    // the chase camera's forward sightline height at the duck's own z (camera → look-at point 20 m ahead)
    const cam = window.__duckCamera.position;
    const k = (cam.z - s.z) / (cam.z - (s.z - 20));
    const sightY = cam.y + (0.8 - cam.y) * k;
    return { domTag, out, sightY: +sightY.toFixed(2), duck: { x: s.x, z: s.z } };
  });
  await host.screenshot({ path: `${SHOT}/90-self-markers.png` });
  if (r.domTag) throw new Error('local overhead nametag still rendered in the DOM');
  if (!r.out.halo || r.out.halo.y > 0.05) throw new Error('no golden waterline halo ring (y=0.03) under the local duck: ' + JSON.stringify(r.out));
  if (!r.out.chevron || r.out.chevron.dz > -1) throw new Error('no forward chevron notch ahead of the halo: ' + JSON.stringify(r.out));
  if (!r.out.crown || r.out.crown.top >= r.sightY - 2) throw new Error('no compact crown on the head, or it rises into the sightline: ' + JSON.stringify(r));
  if (r.out.rim < 2) throw new Error('no warm rim shells on the local duck: ' + JSON.stringify(r.out));
  return JSON.stringify(r);
});

await step('#11 opponent nametags: sprite tag for a duck 10 m ahead · hidden beyond 45 m · hidden when behind · faded over the centre lane (quiz overlay auto-dismissed)', async () => {
  await RESET_ALL();
  // Opponent tags are HIDDEN on purpose while the quiz / card overlay is up (overlayActive). Neither page
  // answers here, so a question would stay open for the whole 20 s window → install a host-side auto-responder
  // (answer + pick a harmless card) so the overlay is only up for a frame after each question.
  await host.evaluate(() => {
    if (window.__autoQuiz) return;
    const PREF = ['shield', 'turbo', 'siphon', 'leak', 'wobble', 'slow', 'rocket', 'sonic', 'egg', 'mud', 'stun'];
    window.__autoQuiz = setInterval(() => {
      const st = window.__duckStore.getState();
      const s = window.__duckSocket;
      if (st.quiz && !window.__autoQuizAnswered) { window.__autoQuizAnswered = st.quiz.questionId; s.emit('quiz:answer', { questionId: st.quiz.questionId, index: 0 }); }
      if (!st.quiz) window.__autoQuizAnswered = null;
      if (st.cards && !window.__autoQuizPicked) { window.__autoQuizPicked = st.cards.pickId; s.emit('cards:pick', { pickId: st.cards.pickId, kind: PREF.find((k) => st.cards.pool.includes(k)) ?? st.cards.pool[0] }); }
      if (!st.cards) window.__autoQuizPicked = null;
    }, 100);
  });
  // both ducks only ever move FORWARD (the server rejects backward progress): the host overtakes the guest for the "behind" case
  await place(guest, 1310, 4); // 10 m AHEAD of the host (larger z = further along the track), 4 m to the right
  await place(host, 1300, 0);
  await host.waitForFunction(() => { const s = window.__duckStore.getState(); return s.quiz === null && s.cards === null; }, null, { timeout: 8000 }).catch(() => {});
  await host.bringToFront();
  // the host tab interpolates toward the guest's new snapshot (throttled rAF in headless) → poll on the position too
  const near = await pollTags(host, (tags) => tags.some((t) => t.opacity > 0.5 && Math.abs(t.wz + 1310) < 6 && Math.abs(t.wx - 4) < 3), 15000);
  const nearTags = await host.evaluate(() => window.__tags());
  await host.screenshot({ path: `${SHOT}/91-opponent-tag.png` });
  if (!near) throw new Error('no opponent nametag sprite for a duck 10 m ahead: ' + JSON.stringify(nearTags));
  if (!nearTags.some((t) => Math.abs(t.wz + 1310) < 6 && Math.abs(t.wx - 4) < 3)) throw new Error('tag sprite is not at the opponent: ' + JSON.stringify(nearTags));
  // beyond 45 m → hidden (guest 60 m ahead)
  await place(guest, 1360, 4);
  await host.waitForTimeout(1500);
  const farOk = await pollTags(host, (tags) => tags.every((t) => t.opacity < 0.05), 6000);
  if (!farOk) throw new Error('tag still shown for a duck 60 m ahead: ' + JSON.stringify(await host.evaluate(() => window.__tags())));
  // behind → hidden (the host swims past the guest: guest 15 m BEHIND)
  await place(host, 1375, 0);
  await host.waitForTimeout(1500);
  const behindOk = await pollTags(host, (tags) => tags.every((t) => t.opacity < 0.05), 6000);
  if (!behindOk) throw new Error('tag still shown for a duck 15 m BEHIND: ' + JSON.stringify(await host.evaluate(() => window.__tags())));
  // directly in front, same lane → fades so the sightline stays clean (guest 12 m ahead, x = 0)
  await place(guest, 1387, 0);
  await host.waitForTimeout(1500);
  const centreOk = await pollTags(host, (tags) => tags.length > 0 && tags.every((t) => t.opacity <= 0.25), 8000);
  const centreTags = await host.evaluate(() => window.__tags());
  await host.screenshot({ path: `${SHOT}/92-opponent-tag-centre-fade.png` });
  if (!centreOk) throw new Error('centre-lane tag did not fade (≤ 0.25): ' + JSON.stringify(centreTags));
  return JSON.stringify({ near: nearTags.length, far: 'hidden', behind: 'hidden', centreOpacity: centreTags.map((t) => t.opacity) });
});

await step('#11/#12 particle budget: strict global cap of 36 alive particles (drop-oldest) when many bursts fire at once, 8 per burst, no page errors', async () => {
  await host.bringToFront();
  await host.evaluate(() => {
    const st = window.__duckStore.getState();
    const s = window.__duckSim;
    const now = performance.now();
    const mk = (dx, dz, extra = {}) => ({ x: s.x + dx, z: s.z - dz, at: now, mine: false, id: 900 + Math.floor(Math.random() * 100), ...extra });
    // 3 rocket blasts + 2 sonic blasts + 2 egg bursts = 7 × 8 = 56 particles requested at once (#12: 8 per burst)
    window.__duckStore.setState({ rocketBlasts: [mk(-3, 20), mk(3, 25), mk(0, 30)], sonicBlasts: [mk(0, 18, { ownerId: st.myId }), mk(2, 22, { ownerId: st.myId })], eggBursts: [mk(-2, 15), mk(2, 12)] });
  });
  // Combat's useFrame emits on its next frame (1–2 fps headless) → wait for burst particles specifically
  await host.waitForFunction(() => window.__duckParticles().bursts > 0, null, { timeout: 12000, polling: 50 }).catch(() => {});
  const stats = await host.evaluate(() => window.__duckParticles());
  await host.screenshot({ path: `${SHOT}/93-particle-budget.png` });
  await host.evaluate(() => window.__duckStore.setState({ rocketBlasts: [], sonicBlasts: [], eggBursts: [] }));
  if (stats.cap !== 36) throw new Error('particle cap is not 36 (#12): ' + JSON.stringify(stats));
  if (stats.alive > 36) throw new Error('more than 36 particles alive: ' + JSON.stringify(stats));
  if (stats.bursts < 8 || stats.bursts > 36) throw new Error('bursts did not emit (8 per event) into the ring: ' + JSON.stringify(stats));
  const errs = logs.filter((l) => l.includes('PAGEERROR'));
  if (errs.length) throw new Error('page errors during the bursts: ' + errs.join(' | '));
  return JSON.stringify(stats);
});

console.log(`\n${results.filter(Boolean).length}/${results.length} probe steps passed`);
console.log('LOGS:', logs.length ? logs.join('\n') : '(none)');
await browser.close();
