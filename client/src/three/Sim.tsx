import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { Group } from 'three';
import {
  BASE_SPEED,
  BLIZZARD_GRIP,
  BUMP_DECAY,
  FX_SONIC_VICTIM_FLASH_MS,
  ICE_DURATION_MS,
  ICE_GRIP,
  ICE_SPEED_MULT,
  JUMP_HEIGHT,
  JUMP_MS,
  LOG_KNOCKBACK_M,
  LOG_SPEED_MULT,
  LOG_STUMBLE_MS,
  METEOR_KNOCKBACK_M,
  METEOR_RADIUS,
  METEOR_SHAKE_RADIUS,
  METEOR_STUN_MS,
  MINE_KNOCKBACK_M,
  MINE_STUN_MS,
  OBSTACLE_COOLDOWN_MS,
  PAD_DURATION_MS,
  PAD_SPEED_MULT,
  ROCK_HIT_COOLDOWN_MS,
  ROCK_KNOCKBACK_M,
  ROCK_STUN_MS,
  PORTAL_RADIUS,
  SONIC_RECOIL_MULT,
  SPEED_MULT,
  STATE_INTERVAL_MS,
  STEER_SPEED,
  WHIRL_CORE_SHOVE_M,
  WHIRL_CORE_SLOW_MS,
  WHIRL_CORE_SLOW_MULT,
  WHIRL_PUSH,
  WHIRL_SPEED_MULT,
  WHIRL_SPIN_MS,
  ZONE_SPEED_MULT,
} from '@shared/constants';
import type { MatchPlayer } from '@shared/types';
import { queryObstacles, queryWhirlPulls, whirlPull, type Nearby } from '@shared/obstacles';
import type { Obstacle } from '@shared/types';
import { biomeIndexAt } from '@shared/biomes';
import { meteorHits, meteorPhaseAt, meteorSites, windAt, type MeteorSite } from '@shared/hazards';
import { portalPhaseAt, portalSites, type PortalSite } from '@shared/portals';
import { useStore } from '../store';
import { selectTags, sim, clamp } from '../sim';
import { pickSpectateTarget } from '../lib/standings';
import { input } from '../input';
import { socket } from '../socket';
import { fireWeapon } from '../socket';
import { sfx } from '../lib/sfx';
import { Duck, type DuckAnim } from './Duck';
import { BurstFx, RockImpactFx, SelfHalo, SplashTrail } from './Effects';

const NOTHING: Nearby = { logs: [], zones: [], rocks: [], whirls: [], pads: [], mines: [], paddles: [], ices: [], ramps: [] };

/**
 * Request #14 — admin spectator frame: there is no local duck to integrate. `sim` (x / z / progress / speed)
 * is driven from the WATCHED racer's snapshots with the same dead-reckoning + easing RemoteDuck uses, so the
 * chase camera, the active-window culling (`inWindow`, 25 m behind → 130 m ahead), biomes, weather, portals and
 * obstacles all centre on that duck exactly as they do for a player. Nothing here allocates or touches React state
 * except a target switch (which also snaps the anchor → the camera hard-cuts instead of swooping across the river).
 */
function spectatorFrame(s: ReturnType<typeof useStore.getState>, dt: number, now: number) {
  const match = s.match;
  if (!match) return;
  const L = match.payload.trackLength;
  const players = match.payload.players;
  let id = s.spectatingId;
  let st = id ? s.states[id] : undefined;
  if (!id || !st || st.offline || s.gone.includes(id)) {
    const next = pickSpectateTarget(players, s.states, s.gone, s.finishedIds, s.finishMsById, id ?? null);
    if (next !== id) {
      sim.spectateSnap = true;
      // the (rare) target change is a store update → off the frame loop, never a setState inside useFrame
      if (next) setTimeout(() => useStore.getState().setSpectating(next), 0);
    }
    id = next;
    st = id ? s.states[id] : undefined;
    if (!id) return;
  }
  const lane = players.find((q) => q.id === id);
  if (now < match.countdownEndsAt || !st) {
    // countdown (or no snapshot yet): sit on the watched duck's lane at the start line
    sim.x = lane?.x0 ?? 0;
    sim.progress = 0;
    sim.z = 0;
    sim.speed = 0;
    sim.steer = 0;
    sim.spectateSnap = false;
    return;
  }
  const age = Math.min(0.5, Math.max(0, (now - st.recvAt) / 1000));
  const tProg = Math.min(1, st.progress + (st.speed * age) / L);
  const tz = -tProg * L;
  // ease normally (≈1 m trail at 60 fps); snap on a target switch or when the watched duck is > 12 m away
  // (slow frames: the 50 ms dt clamp would otherwise let the anchor fall behind a fast duck)
  const k = sim.spectateSnap || Math.abs(tz - sim.z) > 12 ? 1 : 1 - Math.exp(-dt * 12);
  sim.spectateSnap = false;
  sim.progress += (tProg - sim.progress) * k;
  sim.z = -sim.progress * L;
  sim.x += (st.x - sim.x) * k;
  sim.speed += (st.speed - sim.speed) * k;
  sim.steer = 0;
  sim.y = 0;
  // the environment (wind gusts / veil) is evaluated around the WATCHED duck, from the same shared clock
  const wind = windAt(biomeIndexAt(sim.progress), sim.matchTime(), sim.seed);
  sim.env.wind = wind.kind;
  sim.env.windDir = wind.dir;
  sim.env.windStrength = wind.strength;
  sim.env.meteor = false;
  selectTags(s.states, L, s.myId);
}

/** module-level so the frame loop never allocates a closure */
function consumeShield(s: ReturnType<typeof useStore.getState>, what: string) {
  s.consumeShield();
  socket.emit('shield:consumed');
  sfx.shield();
  s.pushToast(`🛡️ Khiên Lông Vàng đã chặn ${what}!`, 'good');
}

/**
 * Advances the LOCAL duck every frame (runs before the ducks & camera mount order-wise):
 *  - auto forward swim at BASE_SPEED × effect multiplier × obstacle modifiers
 *  - A/D or ←/→ steering (inverted under "Loạng Choạng"). Steering stays ENABLED while the
 *    quiz is open; lateral velocity is exactly `steer · STEER_SPEED + whirl suction + wind`,
 *    so with no key held (and outside any whirlpool / gust) the duck never drifts sideways.
 *  - obstacle collisions (logs — including moving & crossing logs — rocks, lily pads,
 *    whirlpools, mines, paddle bars), boosts (chevrons, ice strips), ramp jumps and the
 *    environmental hazards (sandstorm / blizzard crosswinds, meteor impacts), all derived
 *    from the shared seed + match clock so every player and the bots agree.
 *  - reports position to the server ~12Hz
 *  - NOTE: no duck-to-duck collision — ducks pass through each other by design (30-player crowds)
 */
export function Sim() {
  const meteors = useRef<MeteorSite[] | null>(null);
  const portals = useRef<PortalSite[] | null>(null);

  useFrame((_, rawDt) => {
    if (!sim.active) return;
    const s = useStore.getState();
    if (s.screen !== 'game' || !s.match) return;
    const dt = Math.min(rawDt, 0.05); // Request #13: hard 50 ms clamp — a stalled tab can never teleport the duck
    const now = performance.now();

    // ---- Request #14: admin spectator — no local duck, `sim` trails the watched racer (camera + culling anchor) ----
    if (sim.spectator) {
      spectatorFrame(s, dt, now);
      return;
    }

    // ---- opponent nametag selection (Request #11): closest ≤ 6 within 45 m ahead ----
    selectTags(s.states, s.match.payload.trackLength, s.myId);

    if (now < s.match.countdownEndsAt) {
      sim.speed = 0;
      return;
    }
    if (meteors.current === null) {
      meteors.current = meteorSites(sim.seed, sim.halfWidth, sim.trackLength);
      portals.current = portalSites(sim.seed, sim.halfWidth, sim.trackLength);
    }
    const tMatch = sim.matchTime();
    // Cổng Dịch Chuyển grace: 1.2 s of obstacle / hazard immunity right after a teleport
    const portalGrace = sim.portalGraceUntil > now;

    const fx = s.fx && s.fx.until > now ? s.fx : null;
    const inverted = fx?.kind === 'wobble';
    const rockStunned = sim.rockStunUntil > now; // "Bị Choáng" from a solid rock / mine / meteor
    const halted = fx?.kind === 'stun' || rockStunned;
    const shielded = s.shieldUntil !== null && s.shieldUntil > now;
    const lim = sim.halfWidth - 1.2;
    const zone = biomeIndexAt(sim.progress);
    const wind = windAt(zone, tMatch, sim.seed);

    // ---- finished: coast gently past the line, no hazards / quiz / cards / reports ----
    if (sim.finished) {
      sim.speed += (0 - sim.speed) * Math.min(1, dt * 0.6); // ~4 s glide-out
      sim.steer = 0;
      sim.vx = 0;
      sim.whirlPush = 0;
      sim.windPush = 0;
      sim.vy = 0;
      sim.y = 0;
      sim.zoneSlow = false;
      sim.inWhirl = false;
      sim.inWhirlCore = false;
      sim.env.wind = null;
      sim.env.windDir = 0;
      sim.env.windStrength = 0;
      sim.env.meteor = false;
      if (sim.speed > 0.02) sim.z -= sim.speed * dt; // keeps drifting beyond the finish line
      return;
    }

    // ---- speed: server effect × local obstacle modifiers -------------------------
    let targetSpeed = BASE_SPEED * (fx ? SPEED_MULT[fx.kind] : 1);
    if (sim.stumbleUntil > now) targetSpeed *= LOG_SPEED_MULT;
    if (sim.padUntil > now) targetSpeed *= PAD_SPEED_MULT;
    if (sim.iceUntil > now) targetSpeed *= ICE_SPEED_MULT; // Vệt Băng Tăng Tốc
    if (sim.recoilUntil > now) targetSpeed *= SONIC_RECOIL_MULT; // Súng Sóng Âm propulsion recoil (+25 %)
    if (sim.slowUntil > now) targetSpeed *= sim.slowMult; // Tên Lửa Nước / Súng Sóng Âm follow-up slow
    if (sim.leak) targetSpeed *= 0.8; // Rò Rỉ: −20 % until the next quiz
    if (sim.zoneSlow) targetSpeed *= ZONE_SPEED_MULT; // lily pads only (rocks stun instead)
    if (sim.inWhirl) targetSpeed *= WHIRL_SPEED_MULT;
    if (sim.whirlSlowUntil > now) targetSpeed *= WHIRL_CORE_SLOW_MULT;
    if (rockStunned) targetSpeed = 0;
    sim.speed += (targetSpeed - sim.speed) * Math.min(1, dt * (halted ? 10 : 5));
    if (halted && sim.speed < 0.05) sim.speed = 0;

    // ---- ramp jump: 1.2 s parabola, airborne ducks ignore everything below -------
    if (sim.jumpUntil > now) {
      const k = 1 - (sim.jumpUntil - now) / JUMP_MS; // 0 → 1
      sim.y = 4 * JUMP_HEIGHT * k * (1 - k);
      sim.vy = (4 * JUMP_HEIGHT * (1 - 2 * k)) / (JUMP_MS / 1000);
    } else {
      sim.y = 0;
      sim.vy = 0;
    }
    const airborne = sim.jumpUntil > now;

    // ---- steering (always available, also while a question is open) --------------
    // steerIn is a raw −1/0/+1 from the keys; `sim.steer` only smooths the ramp-in/out,
    // and with no key held it converges to exactly 0 → zero lateral velocity. Gusts (Gió
    // Tuyết) and ice strips lower the grip so the ramp-in/out is slower = drift.
    sim.grip = (wind.kind === 'snow' ? BLIZZARD_GRIP : 1) * (sim.iceUntil > now ? ICE_GRIP : 1);
    let steerIn = rockStunned ? 0 : (input.right ? 1 : 0) - (input.left ? 1 : 0);
    if (inverted) steerIn = -steerIn;
    const g = sim.grip;
    sim.steer =
      steerIn === 0
        ? Math.abs(sim.steer) < 0.02
          ? 0
          : sim.steer * Math.max(0, 1 - dt * 14 * g)
        : sim.steer + (steerIn - sim.steer) * Math.min(1, dt * 10 * g);
    sim.windPush = wind.push; // Bão Cát / Gió Tuyết: steady crosswind during a gust
    if (wind.strength > 0 && !sim.windActive) sfx.wind();
    sim.windActive = wind.strength > 0;
    // Đẩy Nhau: recoil from a bump decays exponentially and adds to the lateral velocity
    if (sim.bumpVX !== 0) {
      sim.bumpVX *= Math.max(0, 1 - dt * BUMP_DECAY);
      if (Math.abs(sim.bumpVX) < 0.05) sim.bumpVX = 0;
    }
    sim.vx = sim.steer * STEER_SPEED + sim.whirlPush + sim.windPush + sim.bumpVX; // the lateral velocity sources
    sim.x += sim.vx * dt;
    // never shoved through the riverbank: clamp + kill the recoil at the edge
    if (sim.x < -lim) {
      sim.x = -lim;
      if (sim.bumpVX < 0) sim.bumpVX = 0;
    } else if (sim.x > lim) {
      sim.x = lim;
      if (sim.bumpVX > 0) sim.bumpVX = 0;
    }

    // ---- fire the armed item (Space / touch button) ------------------------------
    if (input.fire) {
      input.fire = false;
      if (s.weapon && !sim.finished) void fireWeapon();
    }

    if (sim.progress < 1) {
      sim.progress = Math.min(1, sim.progress + (sim.speed * dt) / sim.trackLength);
      sim.z = -sim.progress * sim.trackLength;
      if (sim.progress >= 1) {
        // crossed the line: tell the server once; the server locks the place and replies
        // with player:finished (which sets sim.finished). Stop reporting after that.
        socket.emit('player:state', { x: Math.round(sim.x * 100) / 100, progress: 1, speed: Math.round(sim.speed * 100) / 100 });
        sim.lastSent = now;
      }
    }

    // ---- Cổng Dịch Chuyển Ngẫu Nhiên (Request #10): swim into an active gate → ask the server ----
    // The server re-rolls the shared deterministic outcome, applies the clamps and answers with
    // portal:teleport (store applies the new position). Until then the duck keeps swimming.
    if (portals.current && !portalGrace && sim.portalPending === null && now >= sim.portalCooldownUntil) {
      for (const site of portals.current) {
        const dz = site.z - sim.z;
        if (dz > 6 || dz < -6) continue;
        if (portalPhaseAt(site, tMatch).stage !== 'active') continue;
        if (!airborne && Math.hypot(sim.x - site.x, sim.z - site.z) <= PORTAL_RADIUS) {
          sim.portalPending = { siteId: site.id, at: now };
          // the cooldown starts here: a dropped / late answer can never cause a chain-teleport
          sim.portalCooldownUntil = now + 3500;
          socket.emit('player:state', { x: Math.round(sim.x * 100) / 100, progress: Math.round(sim.progress * 10000) / 10000, speed: Math.round(sim.speed * 100) / 100, portal: site.id });
          break;
        }
      }
      // safety: a pending request the server never answered (disconnected / rejected) expires after 1 s
      if (sim.portalPending && now - sim.portalPending.at > 1000) sim.portalPending = null;
    }

    // ---- obstacles (active at all times — the player keeps full steering) --------
    if (sim.layout) {
      // grace after a portal jump: nothing below can hit the duck (like a ramp jump)
      const near = airborne || portalGrace ? NOTHING : queryObstacles(sim.layout, sim.z, sim.x, 7, tMatch);

      for (const log of near.logs) {
        if ((sim.hitCooldown[log.id] ?? 0) > now) continue;
        sim.hitCooldown[log.id] = now + OBSTACLE_COOLDOWN_MS;
        if (shielded) {
          consumeShield(s, log.dir !== 0 ? 'khúc gỗ chéo' : log.moving ? 'khúc gỗ di chuyển' : 'khúc gỗ');
          continue;
        }
        sim.stumbleUntil = now + LOG_STUMBLE_MS;
        sim.progress = Math.max(0, sim.progress - LOG_KNOCKBACK_M / sim.trackLength);
        sim.z = -sim.progress * sim.trackLength;
        sfx.hit();
        s.pushToast(
          log.dir !== 0 ? '🪵 Vấp phải Khúc Gỗ Chéo! Tốc độ −35% trong 1,2s' : log.moving ? '🪵 Vấp phải Khúc Gỗ Di Chuyển! Tốc độ −35% trong 1,2s' : '🪵 Vấp phải Khúc Gỗ Trôi! Tốc độ −35% trong 1,2s',
          'bad',
        );
      }

      // Guồng Nước — the spinning paddle bars hit like logs (stumble + knockback)
      for (const bar of near.paddles) {
        if ((sim.hitCooldown[bar.id] ?? 0) > now) continue;
        sim.hitCooldown[bar.id] = now + OBSTACLE_COOLDOWN_MS;
        if (shielded) {
          consumeShield(s, 'Guồng Nước');
          continue;
        }
        sim.stumbleUntil = now + LOG_STUMBLE_MS;
        sim.progress = Math.max(0, sim.progress - LOG_KNOCKBACK_M / sim.trackLength);
        sim.z = -sim.progress * sim.trackLength;
        sfx.hit();
        s.pushToast('🛶 Bị Guồng Nước đánh trúng! Tốc độ −35% trong 1,2s', 'bad');
      }

      // Bèo Tây (lily pads) stay a soft −30 % slow zone …
      sim.zoneSlow = near.zones.some((o) => o.kind === 'lily') && !shielded;
      // … while solid rocks (Đá Ngầm) are a hard 1.5 s stun "Bị Choáng".
      for (const rock of near.rocks) {
        if ((sim.hitCooldown[rock.id] ?? 0) > now) continue;
        sim.hitCooldown[rock.id] = now + ROCK_HIT_COOLDOWN_MS; // stun + 1 s grace → never stuck
        if (shielded) {
          consumeShield(s, 'Đá Ngầm');
          continue;
        }
        sim.rockStunUntil = now + ROCK_STUN_MS;
        sim.rockHitAt = now;
        sim.progress = Math.max(0, sim.progress - ROCK_KNOCKBACK_M / sim.trackLength);
        sim.z = -sim.progress * sim.trackLength;
        sfx.rock();
        s.pushToast('🪨 Đụng Đá Bị Choáng! Đứng yên 1,5s', 'bad');
      }

      // Thủy Lôi Gai — spiked mines: explosion, 1.5 s stun + knockback (shield absorbs)
      for (const mine of near.mines) {
        if ((sim.hitCooldown[mine.id] ?? 0) > now) continue;
        sim.hitCooldown[mine.id] = now + ROCK_HIT_COOLDOWN_MS;
        if (shielded) {
          consumeShield(s, 'Thủy Lôi Gai');
          continue;
        }
        sim.rockStunUntil = now + MINE_STUN_MS;
        sim.rockHitAt = now;
        sim.mineHitAt = now;
        sim.shakeUntil = now + 300;
        sim.shakeAmp = 0.5; // Request #12: small camera nudge instead of a heavy shake (the burst is 8 sparks)
        sim.progress = Math.max(0, sim.progress - MINE_KNOCKBACK_M / sim.trackLength);
        sim.z = -sim.progress * sim.trackLength;
        sfx.boom();
        s.pushToast('💥 Đạp trúng Thủy Lôi Gai! Đứng yên 1,5s', 'bad');
      }

      // Xoáy Nước — suction zone = 2.5 × ring radius, pull up to 80 % of the steering speed
      // at the core (linear falloff). Steering against it (8 m/s) wins, standing still does not.
      let push = 0;
      let coreHit: Obstacle | null = null;
      if (!airborne) {
        for (const w of queryWhirlPulls(sim.layout, sim.z, sim.x)) {
          push += whirlPull(w, sim.x, sim.z, WHIRL_PUSH);
          const dist = Math.hypot(sim.x - w.x, sim.z - w.z);
          if (dist < w.r && (sim.hitCooldown[-w.id] ?? 0) <= now) coreHit = w;
        }
      }
      sim.whirlPush = push;
      sim.inWhirl = push !== 0;
      sim.inWhirlCore = false;
      if (coreHit) {
        sim.hitCooldown[-coreHit.id] = now + OBSTACLE_COOLDOWN_MS;
        if (shielded) {
          consumeShield(s, 'Xoáy Nước');
        } else {
          sim.inWhirlCore = true;
          sim.whirlSpinUntil = now + WHIRL_SPIN_MS;
          sim.whirlSlowUntil = now + WHIRL_CORE_SLOW_MS;
          // shoved off-centre: sideways (spin direction) and slightly backwards
          const away = sim.x >= coreHit.x ? 1 : -1;
          sim.x = clamp(sim.x + away * WHIRL_CORE_SHOVE_M * 0.6 + coreHit.dir * WHIRL_CORE_SHOVE_M * 0.4, -lim, lim);
          sim.progress = Math.max(0, sim.progress - 0.5 / sim.trackLength);
          sim.z = -sim.progress * sim.trackLength;
          sfx.whirl();
          s.pushToast('🌀 Bị Xoáy Nước cuốn vào! Xoay 360° · tốc độ −45% trong 1,5s', 'bad');
        }
      }

      for (const pad of near.pads) {
        if ((sim.hitCooldown[pad.id] ?? 0) > now) continue;
        sim.hitCooldown[pad.id] = now + OBSTACLE_COOLDOWN_MS;
        sim.padUntil = now + PAD_DURATION_MS;
        sfx.pad();
        s.pushToast('🌊 Dòng Chảy Tăng Tốc! +25% tốc độ trong 1,5s', 'good');
      }

      // Vệt Băng Tăng Tốc (glacier): +45 % for 1.5 s, but the sheet is slippery
      for (const ice of near.ices) {
        if ((sim.hitCooldown[ice.id] ?? 0) > now) continue;
        sim.hitCooldown[ice.id] = now + OBSTACLE_COOLDOWN_MS;
        sim.iceUntil = now + ICE_DURATION_MS;
        sfx.ice();
        s.pushToast('🧊 Vệt Băng Tăng Tốc! +45% tốc độ trong 1,5s', 'good');
      }

      // Cầu Sóng Nhảy Vọt: launch into a 1.2 s arc that clears everything below
      for (const ramp of near.ramps) {
        if ((sim.hitCooldown[ramp.id] ?? 0) > now) continue;
        sim.hitCooldown[ramp.id] = now + OBSTACLE_COOLDOWN_MS;
        sim.jumpUntil = now + JUMP_MS;
        sfx.jump();
        s.pushToast('🌊 Cầu Sóng Nhảy Vọt!', 'good');
      }
    } else {
      sim.whirlPush = 0;
      sim.inWhirl = false;
      sim.inWhirlCore = false;
      sim.zoneSlow = false;
    }

    // ---- Mưa Thiên Thạch (caldera): deterministic impact sites -------------------
    let meteorNear = false;
    if (zone === 3 && !portalGrace) { // meteors fall from above — a ramp jump does not protect (portal grace does)
      for (const site of meteors.current) {
        const dz = site.z - sim.z;
        if (dz > 12 || dz < -80) continue; // only the stretch around / ahead of the duck
        meteorNear = true;
        if (Math.abs(dz) > METEOR_SHAKE_RADIUS) continue;
        const dist = Math.hypot(sim.x - site.x, dz);
        if (meteorPhaseAt(site, tMatch).stage === 'impact' && dist < METEOR_SHAKE_RADIUS && dist >= METEOR_RADIUS) {
          // a near miss still rattles the camera (decays with distance)
          sim.shakeUntil = now + 500;
          sim.shakeAmp = Math.max(sim.shakeAmp, 0.7 * (1 - dist / METEOR_SHAKE_RADIUS));
        }
        if (Math.abs(dz) > 6) continue;
        if (!meteorHits(site, sim.x, sim.z, tMatch, METEOR_RADIUS)) continue;
        if ((sim.hitCooldown[-site.id] ?? 0) > now) continue;
        sim.hitCooldown[-site.id] = now + OBSTACLE_COOLDOWN_MS;
        if (shielded) {
          consumeShield(s, 'thiên thạch');
          continue;
        }
        sim.rockStunUntil = now + METEOR_STUN_MS;
        sim.rockHitAt = now;
        sim.meteorHitAt = now;
        sim.shakeUntil = now + 400;
        sim.shakeAmp = 0.6; // Request #12: small camera nudge instead of a heavy shake
        sim.progress = Math.max(0, sim.progress - METEOR_KNOCKBACK_M / sim.trackLength);
        sim.z = -sim.progress * sim.trackLength;
        sfx.boom();
        s.pushToast('☄️ Thiên thạch rơi trúng! Đứng yên 1,5s', 'bad');
      }
    }
    sim.env.wind = wind.kind;
    sim.env.windDir = wind.dir;
    sim.env.windStrength = wind.strength;
    sim.env.meteor = meteorNear;

    // ---- report ------------------------------------------------------------------
    if (sim.portalPending && now - sim.portalPending.at > 1000) sim.portalPending = null;
    if (now - sim.lastSent >= STATE_INTERVAL_MS) {
      sim.lastSent = now;
      socket.emit('player:state', {
        x: Math.round(sim.x * 100) / 100,
        progress: Math.round(sim.progress * 10000) / 10000,
        speed: Math.round(sim.speed * 100) / 100,
      });
    }
  });
  return null;
}

export function LocalDuck({ player }: { player: MatchPlayer }) {
  const group = useRef<Group>(null);
  const anim = useRef<DuckAnim>({ speedRatio: 1, fxKind: null, steer: 0, shield: false });
  // Request #10: white flash shell on the local duck when a combat hit lands on it (sonic shove / rocket / egg)
  const hitFlash = useRef<THREE.Mesh>(null);
  const hitFlashMat = useMemo(() => new THREE.MeshBasicMaterial({ color: '#FFFFFF', transparent: true, opacity: 0, depthWrite: false, toneMapped: false, blending: THREE.AdditiveBlending }), []);

  useFrame(() => {
    const g = group.current;
    if (!g) return;
    g.position.set(sim.x, sim.y, sim.z);
    const s = useStore.getState();
    const now = performance.now();
    anim.current.speedRatio = sim.speed / BASE_SPEED;
    anim.current.fxKind =
      s.fx && s.fx.until > now
        ? s.fx.kind
        : sim.rockStunUntil > now
        ? 'stun'
        : sim.stumbleUntil > now
        ? 'stumble'
        : sim.padUntil > now || sim.iceUntil > now || sim.recoilUntil > now
        ? 'pad'
        : null;
    anim.current.steer = sim.steer;
    anim.current.shield = s.shieldUntil !== null && s.shieldUntil > now;
    anim.current.vy = sim.vy; // ramp jump: pitch up while rising, down while falling
    anim.current.air = sim.y; // no splash trail while airborne
    // 360° spin after being pulled into a whirlpool core (eased, one full turn)
    const spinLeft = sim.whirlSpinUntil - now;
    anim.current.spin = spinLeft > 0 ? 1 - spinLeft / WHIRL_SPIN_MS : -1;
    // combat hit flash (shell grows + fades over 0.38 s)
    if (hitFlash.current) {
      const age = now - sim.combatHitAt;
      if (sim.combatHitAt > 0 && age < FX_SONIC_VICTIM_FLASH_MS && sim.combatHitKind !== null) {
        hitFlash.current.visible = true;
        hitFlash.current.scale.setScalar(1.6 + (age / FX_SONIC_VICTIM_FLASH_MS) * 0.9);
        hitFlashMat.opacity = (1 - age / FX_SONIC_VICTIM_FLASH_MS) * 0.85;
      } else {
        hitFlash.current.visible = false;
      }
    }
  });

  return (
    <>
      <group ref={group}>
        {/* Request #11: no overhead nametag for the local duck — golden waterline halo + compact crown instead */}
        <Duck color={player.color} accessory={player.accessory} animRef={anim} self />
        <SelfHalo />
        <RockImpactFx />
        <BurstFx trigger="mineHitAt" colors={['#FF7A1A', '#FFD166', '#D7263D', '#4B4B4B']} />
        <BurstFx trigger="meteorHitAt" colors={['#FF3B1F', '#FFB347', '#FFFFFF', '#3B1F1A']} />
        <mesh ref={hitFlash} position={[0, 0.7, 0]} material={hitFlashMat} visible={false}>
          <sphereGeometry args={[1, 14, 10]} />
        </mesh>
      </group>
      <SplashTrail targetRef={group} animRef={anim} />
    </>
  );
}
