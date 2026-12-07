import { BASE_SPEED, NAMETAG, SPEED_MULT, TRACK_LENGTH } from '@shared/constants';
import type { EffectKind, MatchPlayer, TrackLayout } from '@shared/types';
import type { WindKind } from '@shared/hazards';
import { matchElapsedSeconds } from '@shared/types';
import { generateLayout } from '@shared/obstacles';

/**
 * Mutable, render-loop friendly state of the LOCAL player's duck.
 * Lives outside React so useFrame can read/write it 60×/s without re-renders.
 */
export const sim = {
  active: false,
  x: 0,
  z: 0,
  progress: 0,
  speed: 0,
  steer: 0,
  vx: 0, // lateral velocity (m/s) = steer · STEER_SPEED + whirl suction
  laneX: 0,
  halfWidth: 10,
  trackLength: TRACK_LENGTH,
  lastSent: 0,
  /** performance.now()-based end of the 3-2-1 countdown = t₀ of matchElapsedSeconds() */
  countdownEndsAt: 0,
  // deterministic obstacle layout for this match
  layout: null as TrackLayout | null,
  // local, client-side obstacle states (not server-authoritative effects)
  stumbleUntil: 0,
  rockStunUntil: 0, // "Bị Choáng": speed 0 + steering locked (Đụng Đá Bị Choáng)
  rockHitAt: 0, // performance.now() of the last rock impact (camera shake + particles)
  padUntil: 0,
  zoneSlow: false,
  inWhirl: false, // inside a whirlpool pull zone
  inWhirlCore: false, // pulled into the inner core this frame
  whirlPush: 0, // lateral suction (m/s) from the whirlpools this frame — recomputed every frame
  whirlSpinUntil: 0, // 360° spin animation while > now
  whirlSlowUntil: 0, // −45 % after a core hit
  hitCooldown: {} as Record<number, number>,
  // ---- biomes & environmental hazards (Request #7) ----
  /** seed of the current match (wind gusts / meteor sites are derived from it) */
  seed: 0,
  /** Cầu Sóng Nhảy Vọt: airborne while > now; y follows a 1.2 s parabola (no obstacle hits) */
  jumpUntil: 0,
  y: 0,
  vy: 0,
  /** Vệt Băng Tăng Tốc: +45 % / low grip while > now */
  iceUntil: 0,
  /** Bão Cát / Gió Tuyết lateral crosswind this frame (m/s, sign = direction) */
  windPush: 0,
  /** steering responsiveness multiplier (blizzard drift, ice) — 1 = normal */
  grip: 1,
  /** last Thủy Lôi Gai / meteor impact on this duck (explosion FX + camera shake) */
  mineHitAt: 0,
  meteorHitAt: 0,
  /** generic camera shake (nearby meteor/mine explosions) */
  shakeUntil: 0,
  /** a gust was active last frame → play the whoosh once per gust */
  windActive: false,
  shakeAmp: 0,
  /** what the HUD shows about the environment right now (recomputed every frame) */
  env: { wind: null as WindKind, windDir: 0 as 1 | -1 | 0, windStrength: 0, meteor: false },
  // ---- combat (Request #8) ----
  /** Đẩy Nhau: lateral recoil from a bump (m/s), decays exponentially; added to sim.vx */
  bumpVX: 0,
  /** combat slow (rocket / sonic / Rò Rỉ) — multiplied into the target speed */
  slowUntil: 0,
  slowMult: 1,
  /** Súng Sóng Âm propulsion recoil (+25 %) — local timer, independent of the card fx */
  recoilUntil: 0,
  leak: false,
  /** last bump this duck was involved in (sparks + BUMP! label) */
  bumpAt: 0,
  bumpHeavy: false,
  /** last combat hit ON this duck (rocket / sonic / egg) → burst + shake */
  combatHitAt: 0,
  combatHitKind: null as null | 'rocket' | 'sonic' | 'egg',
  /** Mù Đường: muddy spots over the screen until this time */
  mudUntil: 0,
  // ---- Cổng Dịch Chuyển (Request #10) ----
  /** the local duck is waiting for the server's portal:teleport answer (gate already touched) */
  portalPending: null as null | { siteId: number; at: number },
  /** no gate may catch this duck before this time (3.5 s personal cooldown, set when the jump is requested) */
  portalCooldownUntil: 0,
  /** obstacle / hazard immunity after a teleport (1.2 s) — hazards are skipped while > now */
  portalGraceUntil: 0,
  /** last teleport arrival (departure / arrival vortex bursts + warp flash) */
  portalAt: 0,
  portalKind: null as null | 'forward' | 'lateral' | 'back',
  // ---- explosive weapon FX (Request #10) ----
  /** last rocket launch by the local duck (muzzle flash + camera kick) */
  rocketLaunchAt: 0,
  /** screen-edge flash requests: 0 = none, else performance.now() of the request */
  flashCyanAt: 0,
  flashWhiteAt: 0,
  flashWarpAt: 0,
  /** Request #12 diagnostics: ms the one-off scene shader pre-compile took at load (0 = not run yet) */
  shadersCompiledMs: 0,
  /**
   * Request #14 — admin spectator: there is no local duck. `sim.x / z / progress / speed` are then the
   * CAMERA ANCHOR that trails the spectated racer (store.spectatingId), so the chase camera, the active-window
   * culling (inWindow), biomes, weather, portals and obstacles all centre on whichever duck is being watched.
   */
  spectator: false,
  /** next spectator frame snaps the anchor onto the new target (hard camera cut instead of a cross-river swoop) */
  spectateSnap: false,
  /** This duck crossed the finish line: place is locked, it coasts, no hazards/quiz/cards/state reports */
  finished: false,
  finishPlace: 0,
  finishMs: 0,
  /**
   * Request #11 — the ≤ NAMETAG.maxVisible opponents (within NAMETAG.range AHEAD) whose nametag is shown
   * this frame. Filled once per frame by selectTags() (runs in Sim's useFrame, before the ducks).
   */
  tagSet: new Set<string>(),
  /** Match-elapsed seconds used by the deterministic moving logs (shared clock base) */
  matchTime(): number {
    return matchElapsedSeconds(performance.now(), this.countdownEndsAt);
  },
};

/**
 * Fixed-size top-N insertion slots (module-level → no per-frame allocation).
 * Pick the closest `NAMETAG.maxVisible` opponents within `NAMETAG.range` metres AHEAD of the local duck;
 * top-`NAMETAG.leaders` get a distance discount so the race leaders stay readable in a crowd.
 */
const tagSlots: { id: string | null; key: number }[] = Array.from({ length: NAMETAG.maxVisible }, () => ({ id: null, key: Infinity }));
export function selectTags(states: Record<string, { progress: number }>, trackLength: number, myId: string | null): void {
  const L = trackLength || TRACK_LENGTH;
  for (let i = 0; i < tagSlots.length; i++) {
    tagSlots[i].id = null; // stale ids would otherwise linger in tagSet after an opponent leaves the window
    tagSlots[i].key = Infinity;
  }
  const leaders = topThreeIds(states, NAMETAG.leaders);
  for (const id in states) {
    if (id === myId) continue;
    const dist = sim.z + states[id].progress * L; // metres AHEAD of the local duck (world z is negative)
    if (dist < 2.5 || dist > NAMETAG.range) continue; // behind / level / too far → no tag
    const key = dist * (leaders.has(id) ? 0.6 : 1);
    // insertion into the sorted top-N (small N → plain shift)
    let j = tagSlots.length - 1;
    if (key >= tagSlots[j].key) continue;
    while (j > 0 && tagSlots[j - 1].key > key) {
      tagSlots[j].id = tagSlots[j - 1].id;
      tagSlots[j].key = tagSlots[j - 1].key;
      j--;
    }
    tagSlots[j].id = id;
    tagSlots[j].key = key;
  }
  sim.tagSet.clear();
  for (let i = 0; i < tagSlots.length; i++) {
    const id = tagSlots[i].id;
    if (id !== null) sim.tagSet.add(id);
  }
}

export function resetSim(
  me: MatchPlayer,
  halfWidth: number,
  trackLength: number,
  seed: number,
  resume?: { x?: number; progress?: number; countdownEndsAt?: number } | null,
) {
  sim.active = true;
  sim.halfWidth = halfWidth;
  sim.trackLength = trackLength;
  sim.countdownEndsAt = resume?.countdownEndsAt ?? 0;
  sim.inWhirlCore = false;
  sim.laneX = me.x0;
  sim.x = resume?.x ?? me.x0;
  sim.progress = Math.min(1, Math.max(0, resume?.progress ?? 0));
  sim.z = -sim.progress * trackLength;
  sim.speed = 0;
  sim.steer = 0;
  sim.vx = 0;
  sim.lastSent = 0;
  sim.layout = generateLayout(seed, halfWidth, trackLength);
  sim.stumbleUntil = 0;
  sim.rockStunUntil = 0;
  sim.rockHitAt = 0;
  sim.padUntil = 0;
  sim.zoneSlow = false;
  sim.inWhirl = false;
  sim.inWhirlCore = false;
  sim.whirlPush = 0;
  sim.whirlSpinUntil = 0;
  sim.whirlSlowUntil = 0;
  sim.hitCooldown = {};
  sim.seed = seed;
  sim.jumpUntil = 0;
  sim.y = 0;
  sim.vy = 0;
  sim.iceUntil = 0;
  sim.windPush = 0;
  sim.grip = 1;
  sim.mineHitAt = 0;
  sim.meteorHitAt = 0;
  sim.shakeUntil = 0;
  sim.shakeAmp = 0;
  sim.windActive = false;
  sim.env = { wind: null, windDir: 0, windStrength: 0, meteor: false };
  sim.bumpVX = 0;
  sim.slowUntil = 0;
  sim.slowMult = 1;
  sim.recoilUntil = 0;
  sim.leak = false;
  sim.bumpAt = 0;
  sim.bumpHeavy = false;
  sim.combatHitAt = 0;
  sim.combatHitKind = null;
  sim.mudUntil = 0;
  sim.portalPending = null;
  sim.portalCooldownUntil = 0;
  sim.portalGraceUntil = 0;
  sim.portalAt = 0;
  sim.portalKind = null;
  sim.rocketLaunchAt = 0;
  sim.flashCyanAt = 0;
  sim.flashWhiteAt = 0;
  sim.flashWarpAt = 0;
  sim.finished = false;
  sim.spectator = false;
  sim.spectateSnap = false;
  sim.finishPlace = 0;
  sim.finishMs = 0;
}

/**
 * Request #14: spectator session for a match this client has no duck in. Same reset (seed → layout, clock),
 * but `sim.spectator` makes the frame loop follow `store.spectatingId` instead of integrating a local duck.
 */
export function startSpectatorSim(halfWidth: number, trackLength: number, seed: number, countdownEndsAt: number) {
  resetSim({ id: '', nickname: '', colorId: '', color: '#fff', accessory: 'none', isBot: false, lane: 0, x0: 0 }, halfWidth, trackLength, seed, { countdownEndsAt });
  sim.spectator = true;
}

export function stopSim() {
  sim.active = false;
}

/**
 * Ids of the top-N ducks by progress (the nametags that always stay fully visible).
 * Recomputed only when a new snapshot arrives (the `states` object identity changes).
 */
let topCacheFor: Record<string, { progress: number }> | null = null;
let topCache: Set<string> = new Set();
export function topThreeIds(states: Record<string, { progress: number }>, n = 3): Set<string> {
  if (states !== topCacheFor) {
    topCacheFor = states;
    topCache = new Set(
      Object.entries(states)
        .sort((a, b) => b[1].progress - a[1].progress)
        .slice(0, n)
        .map(([id]) => id),
    );
  }
  return topCache;
}

export function speedMultiplier(kind: EffectKind | null): number {
  return kind ? SPEED_MULT[kind] : 1;
}

export const BASE = BASE_SPEED;
export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
