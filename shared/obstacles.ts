/**
 * Deterministic river obstacle layout, shared by the server (bot simulation) and
 * every client (rendering + local collision). Generated from the match seed so all
 * players see exactly the same river.
 *
 *  - Waves every ~30–44 m, each with a guaranteed free gap (≥ 3.4 m wide).
 *  - Hazards: floating logs (hit → stumble), rocks & lily pads (slow zones),
 *    whirlpools (lateral push). Boost chevrons hug the gap edge = riskier line.
 */
import {
  MINE_MAX_VX,
  MINE_RADIUS,
  MOVING_LOG_MAX_VX,
  MOVING_LOG_MAX_VX_CROSS,
  MOVING_LOG_SHARE,
  MOVING_LOG_SPEED_MAX,
  MOVING_LOG_SPEED_MIN,
  PADDLE_SPEED_MAX,
  PADDLE_SPEED_MIN,
  PADDLE_THICKNESS,
  WHIRL_PULL_RADIUS_MULT,
} from './constants';
import { biomeIndexAtZ } from './biomes';
import { obstacleX, paddleAngle } from './types';
import type { Gap, Obstacle, ObstacleKind, TrackLayout, Wave } from './types';

/** Forgiving hit-box radius around the duck's centre */
export const DUCK_HIT_RADIUS = 0.3;

/** Furthest any part of an obstacle can reach from its anchor in x (bounds checks) */
export function obstacleExtent(o: Obstacle): number {
  const half = o.kind === 'log' || o.kind === 'pad' || o.kind === 'ice' || o.kind === 'ramp' || o.kind === 'paddle' ? o.w / 2 : o.r;
  return half + (o.range ?? 0);
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const r2 = (v: number) => Math.round(v * 100) / 100;

/** FNV-1a 32-bit string hash → seed */
export function hashSeed(str: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** mulberry32 PRNG */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateLayout(seed: number, halfWidth: number, length: number): TrackLayout {
  const rnd = prng(seed);
  const obstacles: Obstacle[] = [];
  const waves: Wave[] = [];
  let id = 1;
  const edge = halfWidth - 0.6;
  const span = 2 * edge;

  // One free gap per ~22 m of river (1–6): wide rivers always offer several clear lanes.
  const nGaps = clamp(Math.round(span / 22), 1, 6);
  const spacing = span / nGaps;
  // All gaps of a wave share one lateral shift around fixed base positions. The shift is a
  // bounded random walk: its range keeps even the widest gap inside the river and each step
  // is ≤ 9 m, so every gap has a reachable predecessor in the previous wave.
  const base: number[] = Array.from({ length: nGaps }, (_, k) => -edge + (k + 0.5) * spacing);
  const maxGapW = 5.2;
  const shiftLo = -edge + maxGapW / 2 + 0.8 - base[0];
  const shiftHi = edge - maxGapW / 2 - 0.8 - base[nGaps - 1];
  const shiftStep = Math.min(9, spacing * 0.35, shiftHi - shiftLo);
  let shift = 0;
  let z = -70; // 7 s of clean water before the first wave

  /** Fit a circular hazard (radius within [rMin, rMax]) inside [from, to]; null if even rMin can't fit */
  const placeCircle = (from: number, to: number, rMin: number, rMax: number) => {
    const width = to - from;
    const fit = (width - 0.4) / 2;
    if (fit < rMin) return null;
    const r = Math.min(rMax, rMin + rnd() * (rMax - rMin), fit);
    const cx = from + r + 0.2 + rnd() * Math.max(0, width - 2 * r - 0.4);
    return { r: r2(r), cx: r2(cx) };
  };

  /**
   * A moving log that never leaves [from, to] at ANY time: x(t) = x + sin(t·speed + phase)·range
   * with x ± range ± w/2 ⊂ [from, to]; speed · range ≤ maxVx (floored, so rounding can't exceed it).
   */
  const movingLogIn = (from: number, to: number, zAt: number, w: number, maxVx: number, phase: number, dir: number): Obstacle | null => {
    const width = to - from;
    if (width < w + 2.4 + 0.6) return null;
    const cx = from + width / 2;
    const margin = 0.3;
    const range = Math.max(1.2, Math.min(cx - w / 2 - from - margin, to - cx - w / 2 - margin, 9));
    const speed = Math.floor(Math.min(MOVING_LOG_SPEED_MAX, MOVING_LOG_SPEED_MIN + rnd() * (MOVING_LOG_SPEED_MAX - MOVING_LOG_SPEED_MIN), maxVx / range) * 100) / 100;
    return {
      id: id++, kind: 'log', x: r2(cx), z: r2(zAt), w: r2(w), d: 1.3, r: 0, dir, phase: r2(phase), moving: true, speed, range: r2(range),
    };
  };

  /**
   * Khúc Gỗ Trôi Chéo: two moving logs 6 m apart sweeping the same stretch in OPPOSITE
   * directions (phase 0 vs π) at different speeds → an S-curve chicane. Both stay inside [from, to].
   */
  const placeCross = (from: number, to: number, zAt: number, lastZ: number): boolean => {
    if (to - from < 9) return false;
    const wA = Math.min(to - from - 3.4, 3 + rnd() * 2);
    const a = movingLogIn(from, to, zAt, wA, MOVING_LOG_MAX_VX_CROSS, 0, 1);
    if (!a) return false;
    const zB = zAt - 6 < lastZ ? zAt + 6 : zAt - 6;
    const wB = Math.min(to - from - 3.4, 3 + rnd() * 2);
    const b = movingLogIn(from, to, zB, wB, MOVING_LOG_MAX_VX_CROSS, Math.PI, -1);
    if (!b) return false;
    // "at different speeds": nudge B below A when the draw happened to match (slower = still within the vx cap)
    if (b.speed === a.speed) b.speed = Math.round(Math.max(0.3, (a.speed ?? 0.6) - 0.12) * 100) / 100;
    obstacles.push(a, b);
    return true;
  };

  /** Thủy Lôi Gai: 1–3 bobbing spiked mines inside [from, to]; some patrol slowly (never leave the stretch) */
  const placeMines = (from: number, to: number, zAt: number) => {
    const width = to - from;
    if (width < 2 * MINE_RADIUS + 1.2) return;
    const n = Math.min(3, Math.max(1, Math.floor(width / 3.2)));
    for (let k = 0; k < n; k++) {
      const sub = width / n;
      const f = from + k * sub;
      const t = f + sub;
      if (t - f < 2 * MINE_RADIUS + 1) continue;
      const moving = rnd() < 0.5 && t - f >= 2 * MINE_RADIUS + 2.4;
      const cx = moving ? (f + t) / 2 : f + MINE_RADIUS + 0.5 + rnd() * Math.max(0, t - f - 2 * MINE_RADIUS - 1);
      const range = moving ? r2(Math.max(0.8, Math.min(cx - MINE_RADIUS - f - 0.3, t - cx - MINE_RADIUS - 0.3, 2.6))) : 0;
      const speed = moving ? Math.floor(Math.min(0.9, 0.35 + rnd() * 0.55, MINE_MAX_VX / range) * 100) / 100 : 0;
      obstacles.push({
        id: id++, kind: 'mine', x: r2(cx), z: r2(zAt + (rnd() - 0.5) * 2.2), w: 0, d: 0, r: MINE_RADIUS, dir: 0,
        phase: r2(rnd() * 6.283), moving, speed, range,
      });
    }
  };

  /** Guồng Nước: a wooden bar (length w) spinning around its pivot; the swept disc never leaves [from, to] */
  const placePaddle = (from: number, to: number, zAt: number): boolean => {
    const width = to - from;
    if (width < 7) return false;
    const w = r2(Math.min(width - 0.6, 7 + rnd() * 3));
    const speed = r2(PADDLE_SPEED_MIN + rnd() * (PADDLE_SPEED_MAX - PADDLE_SPEED_MIN));
    obstacles.push({
      id: id++, kind: 'paddle', x: r2(from + width / 2), z: r2(zAt), w, d: 0, r: 0, dir: rnd() < 0.5 ? -1 : 1,
      phase: r2(rnd() * 6.283), speed,
    });
    return true;
  };

  /** One hazard cluster (log / rock / lily pads / whirlpool / mines / paddle) inside [from, to] at depth z */
  const placeHazard = (from: number, to: number, zAt: number, zone: number, lastZ: number) => {
    const width = to - from;
    if (width < 2.6) return;
    // Zone-gated mix: the forest keeps the classic set, later biomes add mines & paddles and more chicanes
    const mineShare = zone === 1 ? 0.36 : zone === 2 ? 0.26 : zone === 3 ? 0.36 : 0;
    const paddleShare = zone === 1 ? 0.2 : zone === 2 ? 0.3 : zone === 3 ? 0.2 : 0;
    const crossShare = zone === 0 ? 0.1 : 0.3;
    const t = rnd();
    if (t < mineShare) {
      placeMines(from, to, zAt);
      return;
    }
    if (t < mineShare + paddleShare) {
      if (!placePaddle(from, to, zAt)) placeMines(from, to, zAt);
      return;
    }
    const u = rnd();
    if (u < crossShare && width >= 9) {
      if (placeCross(from, to, zAt, lastZ)) return;
    }
    if (u < 0.42 && width >= 3.4) {
      // ~50 % of logs patrol horizontally ("Khúc Gỗ Trôi Di Chuyển"). The patrol range is
      // derived from the segment edges so the log never enters a clear gap at ANY time:
      //   x(t) = x + sin(t · speed + phase) · range  with  x ± range ± w/2 ⊂ [from, to].
      // Peak speed (speed · range) is capped so the movement stays readable.
      const moving = rnd() < MOVING_LOG_SHARE && width >= 5;
      const w = moving ? Math.min(width - 3.4, 3 + rnd() * 2.5) : Math.min(width - 0.4, 4 + rnd() * 10);
      const cx = moving
        ? from + width / 2
        : from + 0.2 + w / 2 + rnd() * Math.max(0, width - w - 0.4);
      const margin = 0.3;
      const range = moving
        ? r2(Math.max(1.2, Math.min(cx - w / 2 - from - margin, to - cx - w / 2 - margin, 9)))
        : 0;
      // floor (not round) the angular speed so speed · range never exceeds the vx cap after rounding
      const speed = moving
        ? Math.floor(Math.min(MOVING_LOG_SPEED_MAX, MOVING_LOG_SPEED_MIN + rnd() * (MOVING_LOG_SPEED_MAX - MOVING_LOG_SPEED_MIN), MOVING_LOG_MAX_VX / range) * 100) / 100
        : 0;
      obstacles.push({
        id: id++,
        kind: 'log',
        x: r2(cx),
        z: r2(zAt),
        w: r2(w),
        d: 1.3,
        r: 0,
        dir: 0,
        phase: r2(rnd() * 6.283),
        moving,
        speed,
        range,
      });
    } else if (u < 0.62) {
      // rock (sometimes with a companion rock / lily pad)
      const c = placeCircle(from, to, 0.8, 1.4)!;
      obstacles.push({ id: id++, kind: 'rock', x: c.cx, z: r2(zAt + (rnd() - 0.5) * 1.5), w: 0, d: 0, r: c.r, dir: 0, phase: 0 });
      if (width > 6.5 && rnd() < 0.55) {
        const c2 = placeCircle(from, to, 1.0, 1.7);
        if (c2 && Math.abs(c2.cx - c.cx) >= c.r + c2.r + 0.3) {
          obstacles.push({
            id: id++,
            kind: zone === 0 && rnd() < 0.5 ? 'lily' : 'rock',
            x: c2.cx,
            z: r2(zAt + (rnd() - 0.5) * 2.5),
            w: 0,
            d: 0,
            r: c2.r,
            dir: 0,
            phase: r2(rnd() * 6.283),
          });
        }
      }
    } else if (u < 0.82) {
      // lily pad cluster (forest only — later biomes get rocks instead)
      const n = zone === 0 ? 1 + Math.floor(rnd() * Math.min(3, Math.max(1, width / 2.8))) : 1;
      for (let k = 0; k < n; k++) {
        const c = placeCircle(from, to, 1.0, 1.8);
        if (!c) break;
        obstacles.push({ id: id++, kind: zone === 0 ? 'lily' : 'rock', x: c.cx, z: r2(zAt + (rnd() - 0.5) * 2.5), w: 0, d: 0, r: c.r, dir: 0, phase: r2(rnd() * 6.283) });
      }
    } else {
      // whirlpool (forest / desert / glacier; the caldera is too shallow) — falls back to a rock
      const w = zone === 3 ? null : placeCircle(from, to, 1.6, 2.6);
      if (w) {
        obstacles.push({ id: id++, kind: 'whirl', x: w.cx, z: r2(zAt), w: 0, d: 0, r: w.r, dir: rnd() < 0.5 ? -1 : 1, phase: r2(rnd() * 6.283) });
      } else {
        const c = placeCircle(from, to, 1.0, 1.8)!;
        obstacles.push({ id: id++, kind: 'rock', x: c.cx, z: r2(zAt), w: 0, d: 0, r: c.r, dir: 0, phase: r2(rnd() * 6.283) });
      }
    }
  };

  // mines scatter ±1.1 m around their wave and pads/ramps sit +3.5 m / +7 m behind it, so the last
  // wave stops 2 m earlier than the "nothing past length − 45 m" rule to keep every obstacle inside it
  const lastZ = -(length - 45 - 2);
  while (z > lastZ) {
    const zone = biomeIndexAtZ(z, length);
    shift = clamp(shift + (rnd() * 2 - 1) * shiftStep, shiftLo, shiftHi);
    const gaps: Gap[] = base.map((b) => {
      const w = 3.4 + rnd() * 1.8;
      return { x: r2(b + shift), w: r2(w) };
    }); // ascending by construction (same shift for every gap)
    waves.push({ z: r2(z), gaps });

    // Hazards fill the water between the gaps; long stretches get several clusters side by side.
    let cursor = -edge;
    const segments = gaps.map((g) => {
      const seg = { from: cursor, to: g.x - g.w / 2 };
      cursor = g.x + g.w / 2;
      return seg;
    });
    segments.push({ from: cursor, to: edge });
    for (const seg of segments) {
      const width = seg.to - seg.from;
      if (width < 2.6) continue;
      const n = Math.max(1, Math.round(width / 9));
      const sub = width / n;
      for (let i = 0; i < n; i++) {
        const from = seg.from + i * sub;
        placeHazard(from, from + sub, z, zone, lastZ);
      }
    }

    // Cầu Sóng Nhảy Vọt — a glowing ramp ~7 m before the wave, lined up with a hazard stretch
    // (never the first wave): ride it and the 1.2 s arc clears the rocks / logs / mines below.
    if (waves.length > 1 && rnd() < (zone === 2 ? 0.35 : 0.5)) {
      const seg = segments.filter((sg) => sg.to - sg.from >= 3.8);
      if (seg.length) {
        const sg = seg[Math.floor(rnd() * seg.length)];
        const zR = r2(Math.min(z + 7, -63));
        obstacles.push({ id: id++, kind: 'ramp', x: r2(sg.from + (sg.to - sg.from) / 2), z: zR, w: 3.2, d: 4.2, r: 0, dir: 0, phase: r2(rnd() * 6.283) });
      }
    }

    // Boosts sit inside the gaps: emerald chevrons everywhere, translucent ice strips in the glacier
    // (hugging one edge = the riskier line), up to 3 per wave.
    let padsHere = 0;
    for (const g of gaps) {
      if (padsHere >= 3 || rnd() >= 0.7) continue;
      const side = rnd() < 0.5 ? -1 : 1;
      const ice = zone === 2;
      obstacles.push({
        id: id++,
        kind: ice ? 'ice' : 'pad',
        x: r2(ice ? g.x : g.x + side * Math.max(0, g.w / 2 - 1.5)),
        z: r2(z + 3.5),
        w: ice ? Math.min(2.6, g.w - 0.6) : 2.8,
        d: ice ? 5.5 : 3.0,
        r: 0,
        dir: 0,
        phase: r2(rnd() * 6.283),
      });
      padsHere++;
    }

    z -= 30 + rnd() * 14;
  }

  obstacles.sort((a, b) => b.z - a.z);
  return { seed, halfWidth, length, obstacles, waves };
}

/** The gap of `wave` nearest to x (what a bot / the HUD should aim for) */
export function nearestGap(wave: Wave, x: number): Gap {
  let best = wave.gaps[0];
  for (const g of wave.gaps) if (Math.abs(g.x - x) < Math.abs(best.x - x)) best = g;
  return best;
}

/** Distance from point (x, z) to the rotating paddle bar at match time `t` */
export function paddleDistance(o: Obstacle, x: number, z: number, t = 0): number {
  const a = paddleAngle(o, t);
  const hx = Math.cos(a) * (o.w / 2);
  const hz = Math.sin(a) * (o.w / 2);
  // segment (o.x − h, o.z − h) → (o.x + h, o.z + h)
  const px = x - (o.x - hx);
  const pz = z - (o.z - hz);
  const len2 = 4 * (hx * hx + hz * hz);
  const k = len2 > 0 ? Math.max(0, Math.min(1, (px * 2 * hx + pz * 2 * hz) / len2)) : 0;
  const dx = px - k * 2 * hx;
  const dz = pz - k * 2 * hz;
  return Math.hypot(dx, dz);
}

/** Circle test for the duck (centre x,z with forgiving radius) against one obstacle at match time `t` */
export function hitsObstacle(o: Obstacle, x: number, z: number, t = 0): boolean {
  const pad = DUCK_HIT_RADIUS;
  if (o.kind === 'log' || o.kind === 'pad' || o.kind === 'ice' || o.kind === 'ramp') {
    return Math.abs(x - obstacleX(o, t)) <= o.w / 2 + pad && Math.abs(z - o.z) <= o.d / 2 + pad;
  }
  if (o.kind === 'paddle') return paddleDistance(o, x, z, t) <= PADDLE_THICKNESS + pad;
  const dx = x - obstacleX(o, t);
  const dz = z - o.z;
  const rr = o.r + pad;
  return dx * dx + dz * dz <= rr * rr;
}

/** Obstacle kinds that hurt (used by the gap-safety checks & the bots) */
export const HAZARD_KINDS: ReadonlySet<ObstacleKind> = new Set<ObstacleKind>(['log', 'rock', 'lily', 'whirl', 'mine', 'paddle']);

/**
 * Lateral suction of a whirlpool on a duck at (x, z), in m/s (sign = push direction).
 * Linear falloff from the full pull at the core to zero at WHIRL_PULL_RADIUS_MULT × r.
 */
export function whirlPull(w: Obstacle, x: number, z: number, pull: number): number {
  const dist = Math.hypot(x - w.x, z - w.z);
  const R = w.r * WHIRL_PULL_RADIUS_MULT;
  if (dist >= R) return 0;
  return w.dir * pull * (1 - dist / R);
}

/**
 * Whirlpools whose SUCTION zone (WHIRL_PULL_RADIUS_MULT × r) contains the duck at (x, z).
 * `hitsObstacle` only covers the visual ring, so the outer pull needs its own query.
 */
export function queryWhirlPulls(layout: TrackLayout, z: number, x: number): Obstacle[] {
  const res: Obstacle[] = [];
  const obs = layout.obstacles;
  // whirlpools have r ≤ 2.6 → pull radius ≤ 6.5 m; scan ±8 m in z via binary search
  const range = 8;
  let lo = 0;
  let hi = obs.length;
  const zMax = z + range;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (obs[mid].z > zMax) lo = mid + 1;
    else hi = mid;
  }
  const zMin = z - range;
  for (let i = lo; i < obs.length; i++) {
    const o = obs[i];
    if (o.z < zMin) break;
    if (o.kind !== 'whirl') continue;
    const R = o.r * WHIRL_PULL_RADIUS_MULT;
    const dx = x - o.x;
    const dz = z - o.z;
    if (dx * dx + dz * dz <= R * R) res.push(o);
  }
  return res;
}

export interface Nearby {
  logs: Obstacle[];
  zones: Obstacle[]; // rocks + lily pads (anything that slows)
  rocks: Obstacle[]; // solid rocks only → hard stun
  whirls: Obstacle[];
  pads: Obstacle[];
  mines: Obstacle[]; // Thủy Lôi Gai → explosion, 1.5 s stun
  paddles: Obstacle[]; // Guồng Nước bars → stumble like a log
  ices: Obstacle[]; // Vệt Băng Tăng Tốc → +45 %, low grip
  ramps: Obstacle[]; // Cầu Sóng Nhảy Vọt → 1.2 s arc over everything below
}

/**
 * All obstacles overlapping the duck at (x, z) at match-elapsed time `t` (seconds);
 * only inspects ±range metres in z. Moving logs are tested at their current position.
 */
export function queryObstacles(layout: TrackLayout, z: number, x: number, range = 6, t = 0): Nearby {
  const res: Nearby = { logs: [], zones: [], rocks: [], whirls: [], pads: [], mines: [], paddles: [], ices: [], ramps: [] };
  const obs = layout.obstacles; // sorted by z descending
  let lo = 0;
  let hi = obs.length;
  const zMax = z + range;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (obs[mid].z > zMax) lo = mid + 1;
    else hi = mid;
  }
  const zMin = z - range;
  for (let i = lo; i < obs.length; i++) {
    const o = obs[i];
    if (o.z < zMin) break;
    if (!hitsObstacle(o, x, z, t)) continue;
    if (o.kind === 'log') res.logs.push(o);
    else if (o.kind === 'pad') res.pads.push(o);
    else if (o.kind === 'whirl') res.whirls.push(o);
    else if (o.kind === 'mine') res.mines.push(o);
    else if (o.kind === 'paddle') res.paddles.push(o);
    else if (o.kind === 'ice') res.ices.push(o);
    else if (o.kind === 'ramp') res.ramps.push(o);
    else {
      res.zones.push(o);
      if (o.kind === 'rock') res.rocks.push(o);
    }
  }
  return res;
}

/** The first wave ahead of z (within `lookahead` metres), or null */
export function nextWave(layout: TrackLayout, z: number, lookahead: number): Wave | null {
  for (const w of layout.waves) {
    if (w.z < z && w.z >= z - lookahead) return w;
  }
  return null;
}
