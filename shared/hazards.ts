// Environmental hazards (Request #7): sandstorm / blizzard gusts and the caldera meteor shower.
// Pure, seed-deterministic functions of (zone, match-elapsed seconds, seed) so the server, every client
// and the bots all agree on the exact same wind and the exact same lethal windows.
import {
  BLIZZARD_PUSH,
  METEOR_FALL_MS,
  METEOR_HIT_WINDOW_MS,
  METEOR_MAX_ACTIVE,
  METEOR_PERIOD_MIN_S,
  METEOR_SITE_SPACING,
  METEOR_WARNING_MS,
  SANDSTORM_PUSH,
  WIND_GUST_MS,
  WIND_PERIOD_MS,
  WIND_RAMP_MS,
} from './constants';
import { prng } from './obstacles';

// ------------------------------------------------------------------- wind ----

export type WindKind = 'sand' | 'snow' | null;

export interface Wind {
  /** 'sand' = Bão Cát (desert), 'snow' = Gió Tuyết (glacier), null = calm */
  kind: WindKind;
  /** lateral direction of the gust (+1 / −1); 0 while calm */
  dir: 1 | -1 | 0;
  /** 0..1 — ramps in/out over WIND_RAMP_MS so the gust never yanks the duck */
  strength: number;
  /** signed lateral push in m/s at the current strength (dir × full push × strength) */
  push: number;
}

const CALM: Wind = { kind: null, dir: 0, strength: 0, push: 0 };

/** Integer hash → direction ±1 for the n-th gust (same for every zone, varies with the seed) */
function gustDir(seed: number, gustIndex: number): 1 | -1 {
  let h = Math.imul(gustIndex + 1, 2654435761) ^ (seed | 0);
  h ^= h >>> 15;
  h = Math.imul(h, 2246822519);
  h ^= h >>> 13;
  return (h >>> 0) & 1 ? 1 : -1;
}

/** Per-seed phase offset (0..3999 ms) so two matches don't share the same gust clock */
function gustOffset(seed: number): number {
  return (Math.imul(seed | 0, 73244475) >>> 0) % 4000;
}

/**
 * Wind at `tSec` seconds of match time in biome `zone` (0 forest, 1 desert, 2 glacier, 3 caldera).
 * One gust every WIND_PERIOD_MS lasting WIND_GUST_MS (attack + release over WIND_RAMP_MS); both weather
 * zones share the schedule and the direction, the desert pushes at 40 % and the glacier at 20 % of the
 * steering speed.
 */
export function windAt(zone: number, tSec: number, seed: number): Wind {
  const kind: WindKind = zone === 1 ? 'sand' : zone === 2 ? 'snow' : null;
  if (kind === null) return CALM;
  const shifted = Math.max(0, tSec * 1000) - gustOffset(seed); // ms since this seed's first gust cycle
  if (shifted < 0) return { kind, dir: 0, strength: 0, push: 0 };
  const gustIndex = Math.floor(shifted / WIND_PERIOD_MS);
  const intoCycle = shifted - gustIndex * WIND_PERIOD_MS; // ms into the current period
  if (intoCycle >= WIND_GUST_MS) return { kind, dir: 0, strength: 0, push: 0 };
  const strength = Math.max(0, Math.min(1, intoCycle / WIND_RAMP_MS, (WIND_GUST_MS - intoCycle) / WIND_RAMP_MS));
  const dir = gustDir(seed, gustIndex);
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
/** Request #12: seconds a site stays live per cycle (telegraph incl. fall + lethal window + harmless splash) */
export const METEOR_LIVE_S = METEOR_WARNING_MS / 1000 + SPLASH_S;

/**
 * Deterministic list of impact sites along the volcanic stretch (zone 3).
 *
 * Request #12 — guaranteed ≤ METEOR_MAX_ACTIVE simultaneous meteors: every site shares ONE period sized so
 * that n × METEOR_LIVE_S / period ≤ METEOR_MAX_ACTIVE, and the first-impact phases are the evenly spaced
 * multiples of period / n (seed-shuffled, so the pattern still feels random along the track). With phases
 * exactly period/n apart, at most ceil(METEOR_LIVE_S / (period / n)) ≤ METEOR_MAX_ACTIVE sites are live
 * (warning / fall / impact / splash) at any instant — server and clients evaluate the same pure function.
 */
export function meteorSites(seed: number, halfWidth: number, length: number): MeteorSite[] {
  const rnd = prng((seed ^ 0x5bd1e995) >>> 0);
  const sites: MeteorSite[] = [];
  const zStart = -length * 0.765;
  const zEnd = -length * 0.985;
  const lim = Math.max(1, halfWidth - 2.6);
  let id = 1;
  for (let z = zStart; z > zEnd; z -= METEOR_SITE_SPACING * (0.8 + rnd() * 0.5)) {
    sites.push({ id: id++, x: Math.round((rnd() * 2 - 1) * lim * 100) / 100, z: Math.round(z), period: METEOR_PERIOD_MIN_S, phase: 0 });
  }
  const n = sites.length;
  if (n === 0) return sites;
  // period ≥ n × live / METEOR_MAX_ACTIVE  →  ≤ METEOR_MAX_ACTIVE overlapping live windows (0.1 s margin for rounding)
  const period = Math.max(METEOR_PERIOD_MIN_S, Math.ceil(((n * METEOR_LIVE_S) / METEOR_MAX_ACTIVE) * 10) / 10 + 0.1);
  // seeded shuffle of the n phase slots (k × period / n), then a shared base offset so the first impact is ≥ 1.5 s
  const slots = Array.from({ length: n }, (_, k) => k);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [slots[i], slots[j]] = [slots[j], slots[i]];
  }
  const base = 1.5;
  sites.forEach((s, i) => {
    s.period = Math.round(period * 10) / 10;
    s.phase = Math.round((base + (slots[i] * period) / n) * 100) / 100;
  });
  return sites;
}

/** Request #12: true while `site` is in warning / fall / impact / splash at `tSec` */
export function meteorIsLive(site: MeteorSite, tSec: number): boolean {
  return meteorPhaseAt(site, tSec).stage !== 'none';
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
