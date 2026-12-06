/**
 * Cổng Dịch Chuyển Ngẫu Nhiên (Request #10) — deterministic portal sites + the shared teleport
 * outcome roll.
 *
 * Sites are a pure function of (seed, halfWidth, length), exactly like the meteor sites: every client
 * renders the same warning circles / vortex gates at the same match-elapsed seconds, and the bots
 * on the server see the same portals — zero extra network traffic for the visuals.
 *
 * The OUTCOME of a teleport is also a pure function: `portalOutcome(seed, siteId, playerId, n)` only
 * depends on the match seed, the site, the player id and how many times that player has teleported so
 * far. The client evaluates it eagerly (so the duck jumps the instant it touches the gate) and the
 * server re-evaluates the identical roll when it authorises the jump — nobody can pick their own warp.
 */
import {
  PORTAL_ACTIVE_MS,
  PORTAL_BACK_MAX_M,
  PORTAL_BACK_MIN_M,
  PORTAL_COLORS,
  PORTAL_FIRST_Z,
  PORTAL_FINISH_CLAMP_M,
  PORTAL_FORWARD_MAX_M,
  PORTAL_FORWARD_MIN_M,
  PORTAL_LAST_GAP_M,
  PORTAL_LATERAL_MAX_M,
  PORTAL_ODDS,
  PORTAL_PERIOD_MAX_S,
  PORTAL_PERIOD_MIN_S,
  PORTAL_RADIUS,
  PORTAL_SPACING,
  PORTAL_WARNING_MS,
} from './constants';
import { prng } from './obstacles';

export interface PortalSite {
  id: number;
  x: number;
  z: number;
  /** seconds between two openings at this site */
  period: number;
  /** seconds — the gate OPENS at t = phase (then every period) and stays active for PORTAL_ACTIVE_MS */
  phase: number;
}

export type PortalStage = 'none' | 'warning' | 'active';

export interface PortalPhase {
  stage: PortalStage;
  /** 0..1 inside the stage */
  k: number;
  /** match-elapsed seconds when the gate (opened / will open) became active */
  tOpen: number;
  /** match-elapsed seconds when the gate closes */
  tClose: number;
}

const WARN_S = PORTAL_WARNING_MS / 1000;
const ACTIVE_S = PORTAL_ACTIVE_MS / 1000;

/** Deterministic list of portal sites along the whole river (every biome gets its share) */
export function portalSites(seed: number, halfWidth: number, length: number): PortalSite[] {
  const rnd = prng((seed ^ 0x27d4eb2f) >>> 0);
  const sites: PortalSite[] = [];
  const zStart = -PORTAL_FIRST_Z;
  const zEnd = -(length - PORTAL_LAST_GAP_M);
  const lim = Math.max(1, halfWidth - 3.2);
  let id = 1;
  for (let z = zStart; z > zEnd; z -= PORTAL_SPACING * (0.8 + rnd() * 0.5)) {
    const period = Math.round((PORTAL_PERIOD_MIN_S + rnd() * (PORTAL_PERIOD_MAX_S - PORTAL_PERIOD_MIN_S)) * 10) / 10;
    // the first opening happens a while into the race (never during the countdown / first seconds), then every period
    const phase = Math.round((6 + rnd() * Math.max(1, period - 6)) * 10) / 10;
    sites.push({ id: id++, x: Math.round((rnd() * 2 - 1) * lim * 100) / 100, z: Math.round(z), period, phase });
  }
  return sites;
}

/**
 * What a site is doing at match-elapsed time `tSec`. Each period is: open at `phase` (+ k·period) →
 * active for 8 s → closed until the next opening, with the 2 s warning telegraph right before it.
 */
export function portalPhaseAt(site: PortalSite, tSec: number): PortalPhase {
  const period = site.period;
  const sinceOpen = (((tSec - site.phase) % period) + period) % period; // 0..period, 0 = just opened
  if (sinceOpen < ACTIVE_S) {
    const tOpen = tSec - sinceOpen;
    return { stage: 'active', k: sinceOpen / ACTIVE_S, tOpen, tClose: tOpen + ACTIVE_S };
  }
  const toOpen = period - sinceOpen; // seconds until the gate opens next
  if (toOpen <= WARN_S) {
    return { stage: 'warning', k: 1 - toOpen / WARN_S, tOpen: tSec + toOpen, tClose: tSec + toOpen + ACTIVE_S };
  }
  return { stage: 'none', k: 0, tOpen: tSec + toOpen, tClose: tSec + toOpen + ACTIVE_S };
}

/** True when a gate at (site.x, site.z) is active and the point (x, z) lies inside its radius */
export function portalCatches(site: PortalSite, x: number, z: number, tSec: number, radius = PORTAL_RADIUS): boolean {
  if (portalPhaseAt(site, tSec).stage !== 'active') return false;
  const dx = x - site.x;
  const dz = z - site.z;
  return dx * dx + dz * dz <= radius * radius;
}

export type PortalOutcomeKind = 'forward' | 'lateral' | 'back';

export interface PortalOutcome {
  kind: PortalOutcomeKind;
  /** signed metres along the track: > 0 forward, < 0 backward */
  dz: number;
  /** lateral scramble only: the new lane (metres from the centreline); null otherwise */
  x: number | null;
}

/**
 * Integer hash → uniform float in [0, 1). State-free so the server can replay the client's roll.
 */
function roll01(seed: number, siteId: number, playerId: string, n: number, salt: number): number {
  let h = Math.imul(siteId + 0x51ed27, 0x9e3779b1) ^ Math.imul(n + 1 + salt * 7919, 0x85ebca77) ^ (seed | 0);
  for (let i = 0; i < playerId.length; i++) h = Math.imul(h ^ playerId.charCodeAt(i), 0x01000193);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}

const r1 = (v: number) => Math.round(v * 10) / 10;

/**
 * The outcome of the n-th teleport (0-based) of `playerId` through site `siteId` in a match with `seed`.
 * `halfWidth` keeps the lateral lane inside the river; the finish-line / start clamps are applied by the
 * caller because they depend on the duck's current progress (see `applyPortalOutcome`).
 */
export function portalOutcome(seed: number, siteId: number, playerId: string, n: number, halfWidth: number): PortalOutcome {
  const r = roll01(seed, siteId, playerId, n, 0);
  if (r < PORTAL_ODDS.forward) {
    const dz = PORTAL_FORWARD_MIN_M + roll01(seed, siteId, playerId, n, 1) * (PORTAL_FORWARD_MAX_M - PORTAL_FORWARD_MIN_M);
    return { kind: 'forward', dz: r1(dz), x: null };
  }
  if (r < PORTAL_ODDS.forward + PORTAL_ODDS.lateral) {
    const dz = roll01(seed, siteId, playerId, n, 1) * PORTAL_LATERAL_MAX_M;
    const lim = Math.max(1, halfWidth - 2.4);
    const x = (roll01(seed, siteId, playerId, n, 2) * 2 - 1) * lim;
    return { kind: 'lateral', dz: r1(dz), x: r1(x) };
  }
  const dz = PORTAL_BACK_MIN_M + roll01(seed, siteId, playerId, n, 1) * (PORTAL_BACK_MAX_M - PORTAL_BACK_MIN_M);
  return { kind: 'back', dz: -r1(dz), x: null };
}

/**
 * Applies an outcome to a duck at (x, progress) on a track of `length` metres and returns the clamped
 * destination + the delta that was actually applied (after the fairness clamps):
 *   forward warps never land closer than PORTAL_FINISH_CLAMP_M to the finish line,
 *   backward warps never go before the start (progress 0).
 */
export function applyPortalOutcome(
  o: PortalOutcome,
  x: number,
  progress: number,
  length: number,
  halfWidth: number,
): { x: number; progress: number; dz: number; clamped: boolean } {
  const lim = Math.max(1, halfWidth - 2.4);
  let nx = o.x !== null ? Math.max(-lim, Math.min(lim, o.x)) : Math.max(-lim, Math.min(lim, x));
  let metres = o.dz;
  let clamped = false;
  if (o.kind === 'forward') {
    const room = length * (1 - progress) - PORTAL_FINISH_CLAMP_M;
    if (room < metres) {
      metres = Math.max(0, room);
      clamped = true;
    }
  } else if (o.kind === 'back') {
    const room = progress * length;
    if (-metres > room) {
      metres = -Math.max(0, room);
      clamped = true;
    }
  }
  // the forward branch above already capped `metres` to leave ≥ 50 m before the line; this is the
  // belt-and-braces guard for the lateral kind (its +0…+12 m could otherwise cross the clamp zone)
  if (o.kind !== 'back' && metres > 0) {
    const room = length * (1 - progress) - PORTAL_FINISH_CLAMP_M - metres;
    if (room < 0) {
      metres = Math.max(0, metres + room);
      clamped = true;
    }
  }
  const np = Math.max(0, Math.min(1, progress + metres / length));
  return { x: Math.round(nx * 100) / 100, progress: np, dz: Math.round(metres * 10) / 10, clamped };
}

/** Vietnamese toast text for a teleport ("Dịch chuyển +32m!" / "Dịch chuyển ngang!" / "Dịch chuyển lùi -18m!") */
export function portalToast(o: { kind: PortalOutcomeKind; dz: number }): string {
  if (o.kind === 'lateral') return 'Dịch chuyển ngang!';
  if (o.kind === 'forward') return `Dịch chuyển +${Math.round(o.dz)}m!`;
  return `Dịch chuyển lùi ${Math.round(o.dz)}m!`;
}

export const PORTAL_HEX = { purple: PORTAL_COLORS.purple, cyan: PORTAL_COLORS.cyan } as const;
