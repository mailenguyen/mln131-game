/**
 * Deterministic environmental hazards — pure functions of (match seed, match-elapsed seconds,
 * track geometry). Every client evaluates them locally for its own duck and the server does the
 * same for the bots, so 20–30 players see identical gusts and meteor impacts with zero extra
 * network traffic.
 *
 *  - Bão Cát (desert, zone 1): periodic 4 s crosswind gusts → steady lateral push.
 *  - Gió Tuyết (glacier, zone 2): same schedule, weaker push + slippery steering ("drift").
 *  - Mưa Thiên Thạch (volcanic, zone 3): fixed impact sites, each on its own period; a red
 *    warning ring telegraphs the impact 2 s ahead, then the meteor falls and splashes.
 */
import {
  BLIZZARD_PUSH,
  METEOR_FALL_MS,
  METEOR_HIT_WINDOW_MS,
  METEOR_PERIOD_MAX_S,
  METEOR_PERIOD_MIN_S,
  METEOR_SITE_SPACING,
  METEOR_WARNING_MS,
  SANDSTORM_PUSH,
  WIND_GUST_MS,
  WIND_PERIOD_MS,
  WIND_RAMP_MS,
} from './constants';
import { prng } from './obstacles';

export type WindKind = 'sand' | 'snow' | null;

export interface WindState {
  kind: WindKind;
  /** +1 pushes right, −1 pushes left, 0 = no gust */
  dir: 1 | -1 | 0;
  /** 0..1 — ramps in/out over WIND_RAMP_MS */
  strength: number;
  /** lateral push in m/s (sign = direction); what the physics adds to the duck's vx */
  push: number;
}

/** Deterministic ±1 for gust #k of a seed (integer hash, no state) */
export function gustDirection(seed: number, k: number): 1 | -1 {
  let h = Math.imul(k + 1, 0x9e3779b1) ^ (seed | 0);
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca77);
  h ^= h >>> 13;
  return (h >>> 0) & 1 ? 1 : -1;
}

/** Seed-dependent phase so two rooms don't gust on the same wall-clock second */
export function gustOffsetMs(seed: number): number {
  return (Math.imul(seed | 0, 0x45d9f3b) >>> 0) % 4000;
}

/**
 * Crosswind at match-elapsed time `tSec` for a duck in zone `zone`.
 * Gusts are 4 s long, one every 11 s; direction alternates per gust via a seeded hash.
 */
export function windAt(zone: number, tSec: number, seed: number): WindState {
  const kind: WindKind = zone === 1 ? 'sand' : zone === 2 ? 'snow' : null;
  if (!kind) return { kind: null, dir: 0, strength: 0, push: 0 };
  const tMs = Math.max(0, tSec * 1000);
  const offset = gustOffsetMs(seed);
  const sinceStart = tMs - offset;
  if (sinceStart < 0) return { kind, dir: 0, strength: 0, push: 0 };
  const k = Math.floor(sinceStart / WIND_PERIOD_MS);
  const inCycle = sinceStart - k * WIND_PERIOD_MS;
  if (inCycle >= WIND_GUST_MS) return { kind, dir: 0, strength: 0, push: 0 };
  const ramp = Math.min(1, inCycle / WIND_RAMP_MS, (WIND_GUST_MS - inCycle) / WIND_RAMP_MS);
  const strength = Math.max(0, ramp);
  const dir = gustDirection(seed, k);
  const full = kind === 'sand' ? SANDSTORM_PUSH : BLIZZARD_PUSH;
  return { kind, dir, strength, push: dir * full * strength };
}

// ---------------------------------------------------------------- meteors ----

export interface MeteorSite {
  id: number;
  x: number;
  z: number;
  /** seconds between two impacts at this site */
  period: number;
  /** seconds — first impact happens at t = phase (then every period) */
  phase: number;
}

export type MeteorStage = 'none' | 'warning' | 'fall' | 'impact' | 'splash';

export interface MeteorPhase {
  stage: MeteorStage;
  /** 0..1 inside the stage */
  k: number;
  /** match-elapsed seconds of the impact this cycle (also set while warning) */
  tImpact: number;
  /** seconds since the impact (≤ 0 before) */
  since: number;
}

const SPLASH_S = 0.8; // the splash/aftermath stays visible this long after the impact

/** Deterministic list of impact sites along the volcanic stretch (zone 3) */
export function meteorSites(seed: number, halfWidth: number, length: number): MeteorSite[] {
  const rnd = prng((seed ^ 0x5bd1e995) >>> 0);
  const sites: MeteorSite[] = [];
  const zStart = -length * 0.765;
  const zEnd = -length * 0.985;
  const lim = Math.max(1, halfWidth - 2.6);
  let id = 1;
  for (let z = zStart; z > zEnd; z -= METEOR_SITE_SPACING * (0.8 + rnd() * 0.5)) {
    const period = Math.round((METEOR_PERIOD_MIN_S + rnd() * (METEOR_PERIOD_MAX_S - METEOR_PERIOD_MIN_S)) * 10) / 10;
    const phase = Math.round((1.5 + rnd() * (period - 2.5)) * 10) / 10;
    sites.push({ id: id++, x: Math.round((rnd() * 2 - 1) * lim * 100) / 100, z: Math.round(z), period, phase });
  }
  return sites;
}

/** What a site is doing at match-elapsed time `tSec` */
export function meteorPhaseAt(site: MeteorSite, tSec: number): MeteorPhase {
  const warn = METEOR_WARNING_MS / 1000;
  const fall = METEOR_FALL_MS / 1000;
  const period = site.period;
  const sinceImpact = (((tSec - site.phase) % period) + period) % period; // 0..period
  if (sinceImpact <= SPLASH_S) {
    // 'impact' = lethal window (0–0.35 s); 'splash' = the harmless aftermath the renderer still draws
    const lethal = sinceImpact <= METEOR_HIT_WINDOW_MS / 1000;
    return { stage: lethal ? 'impact' : 'splash', k: sinceImpact / SPLASH_S, tImpact: tSec - sinceImpact, since: sinceImpact };
  }
  const toImpact = period - sinceImpact; // seconds until the next impact
  if (toImpact <= warn) {
    const elapsed = warn - toImpact;
    const stage: MeteorStage = toImpact <= fall ? 'fall' : 'warning';
    return { stage, k: elapsed / warn, tImpact: tSec + toImpact, since: -toImpact };
  }
  return { stage: 'none', k: 0, tImpact: tSec + toImpact, since: -toImpact };
}

/** True when the duck at (x, z) is inside the lethal circle of `site` at `tSec` */
export function meteorHits(site: MeteorSite, x: number, z: number, tSec: number, radius: number, pad = 0): boolean {
  const ph = meteorPhaseAt(site, tSec);
  if (ph.stage !== 'impact') return false;
  const dx = x - site.x;
  const dz = z - site.z;
  const rr = radius + pad;
  return dx * dx + dz * dz <= rr * rr;
}
