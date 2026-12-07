/**
 * Unit tests for the deterministic river layout (shared/obstacles.ts).
 * Run:  cd server && node --import tsx test/layout.test.mjs
 */
import { generateLayout, hitsObstacle, queryObstacles, hashSeed, nearestGap, paddleDistance } from '../../shared/obstacles.ts';
import { BIOMES, biomeIndexAt, biomeWeights } from '../../shared/biomes.ts';
import { windAt, meteorSites, meteorPhaseAt, meteorHits } from '../../shared/hazards.ts';
import {
  BLIZZARD_PUSH, LOG_KNOCKBACK_M, METEOR_PERIOD_MAX_S, METEOR_PERIOD_MIN_S, METEOR_RADIUS, MOVING_LOG_MAX_VX, MOVING_LOG_MAX_VX_CROSS,
  riverHalfWidth, MAX_PLAYERS, RIVER_WIDTH_SCALE, SANDSTORM_PUSH, STEER_SPEED, WHIRL_PULL_RADIUS_MULT, WHIRL_PUSH, WHIRL_PULL_RATIO, WIND_GUST_MS,
  TRACK_LENGTH, QUIZ_INTERVAL_MS,
} from '../../shared/constants.ts';
import { obstacleX, obstacleVX } from '../../shared/types.ts';
import { portalSites, portalPhaseAt, portalCatches, portalOutcome, applyPortalOutcome, portalToast } from '../../shared/portals.ts';

import { readFileSync as __readFileSync } from 'node:fs';
/** Read a workspace source file (used by the source-scan checks). */
const read = (rel) => __readFileSync(new URL(rel, import.meta.url), 'utf8');

const results = [];
const check = (name, cond, extra = '') => {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? ` — ${extra}` : ''}`);
  if (!cond) process.exitCode = 1;
};

const HALf_WIDTHS = [riverHalfWidth(2), riverHalfWidth(3), riverHalfWidth(9), riverHalfWidth(MAX_PLAYERS)]; // 2, 3, 9 … 30 players
const SEEDS = [1, 2, 3, 42, 1337, 99991, hashSeed('1234:m_abcdef01')];

let totalObstacles = 0;
let totalWaves = 0;
const kindsSeen = new Set();
let gapViolations = 0;
let boundsViolations = 0;
let sortViolations = 0;
let reachViolations = 0;
let spacingViolations = 0;
let overlapViolations = 0;
let emptyWaveViolations = 0;

for (const halfWidth of HALf_WIDTHS) {
  for (const seed of SEEDS) {
    const layout = generateLayout(seed, halfWidth, TRACK_LENGTH);
    totalObstacles += layout.obstacles.length;
    totalWaves += layout.waves.length;
    for (const o of layout.obstacles) {
      kindsSeen.add(o.kind);
      const extent = (o.kind === 'log' || o.kind === 'paddle' || o.kind === 'ice' || o.kind === 'ramp' ? o.w / 2 : o.r) + (o.range ?? 0);
      if (Math.abs(o.x) + extent > halfWidth + 1e-6) boundsViolations++;
      if (o.z > -60 || o.z < -(TRACK_LENGTH - 45)) boundsViolations++; // first wave at −70, last before −(length−45)
    }
    // sorted by z descending (binary search in queryObstacles relies on it)
    for (let i = 1; i < layout.obstacles.length; i++) if (layout.obstacles[i - 1].z < layout.obstacles[i].z) sortViolations++;

    for (let i = 0; i < layout.waves.length; i++) {
      const w = layout.waves[i];
      if (!w.gaps.length) emptyWaveViolations++;
      for (let gi = 0; gi < w.gaps.length; gi++) {
        const g = w.gaps[gi];
        // the advertised gap must be free of hazards (pads are boosts, not hazards) —
        // checked at several match times so moving logs never sweep into a gap
        const samples = 9;
        const TIMES = [0, 1.3, 2.9, 5.5, 9.1, 17.7, 41.3, 123.4];
        for (const t of TIMES) {
          for (let k = 0; k < samples; k++) {
            const x = g.x - g.w / 2 + 0.35 + (k / (samples - 1)) * (g.w - 0.7);
            const near = queryObstacles(layout, w.z, x, 1, t);
            if (near.logs.length || near.zones.length || near.whirls.length) gapViolations++;
          }
        }
        if (g.w < 3.4 - 1e-6) gapViolations++;
        if (Math.abs(g.x) + g.w / 2 > halfWidth + 1e-6) boundsViolations++;
        // gaps inside one wave are sorted and keep ≥ 2 m of water between them
        if (gi > 0) {
          const pg = w.gaps[gi - 1];
          if (g.x - g.w / 2 - (pg.x + pg.w / 2) < 2 - 1e-6) overlapViolations++;
        }
        if (i > 0) {
          const nearest = Math.min(...layout.waves[i - 1].gaps.map((pg) => Math.abs(pg.x - g.x)));
          if (nearest > 9 + 1e-6) reachViolations++; // reachable at boost speed
        }
        // nearestGap() really returns the closest gap
        const ng = nearestGap(w, g.x + 0.5);
        if (ng !== g) emptyWaveViolations++;
      }
      if (i > 0) {
        const dz = layout.waves[i - 1].z - w.z;
        if (dz < 30 - 1e-6 || dz > 44 + 1e-6) spacingViolations++;
      }
    }
  }
}

check('layout is deterministic for the same seed', JSON.stringify(generateLayout(42, 10, 1200)) === JSON.stringify(generateLayout(42, 10, 1200)));
check('different seeds give different rivers', JSON.stringify(generateLayout(42, 10, 1200)) !== JSON.stringify(generateLayout(43, 10, 1200)));
check('hashSeed is stable & 32-bit', hashSeed('1234:m_abc') === hashSeed('1234:m_abc') && hashSeed('1234:m_abc') >>> 0 === hashSeed('1234:m_abc'));
check('layout includes all nine obstacle kinds', ['log', 'rock', 'lily', 'whirl', 'pad', 'mine', 'paddle', 'ice', 'ramp'].every((k) => kindsSeen.has(k)), [...kindsSeen].join(','));
check(`obstacles generated for every width (${HALf_WIDTHS.join(' · ')})`, totalObstacles > 500, `${totalObstacles} obstacles / ${totalWaves} waves over ${HALf_WIDTHS.length * SEEDS.length} layouts`);
check('every wave leaves clear passable gaps (≥ 3.4 m, inside the river)', gapViolations === 0, `${gapViolations} violations`);
check('every wave has at least one gap & nearestGap() picks it', emptyWaveViolations === 0, `${emptyWaveViolations} violations`);
check('gaps inside a wave are sorted and ≥ 2 m apart', overlapViolations === 0, `${overlapViolations} violations`);
check('all obstacles stay inside the river & the racing stretch', boundsViolations === 0, `${boundsViolations} violations`);
check('obstacles sorted by z descending', sortViolations === 0, `${sortViolations} violations`);
check('every gap has a reachable predecessor (≤ 9 m lateral shift)', reachViolations === 0, `${reachViolations} violations`);
check('waves are spaced 30–44 m apart', spacingViolations === 0, `${spacingViolations} violations`);

// ---- width scaling: wider rivers get proportionally more gaps & hazards per wave ----
const narrow = generateLayout(5, riverHalfWidth(2), 1200);
const wide = generateLayout(5, riverHalfWidth(MAX_PLAYERS), 1200);
const perWave = (L) => L.obstacles.length / L.waves.length;
check('river is 2.2× wider than before at every player count', [2, 3, 10, 30].every((n) => Math.abs(riverHalfWidth(n) - 2.2 * Math.max(8, Math.min(24, 2.2 * n + 2))) < 1e-9), `2p→${riverHalfWidth(2)} m half · 30p→${riverHalfWidth(MAX_PLAYERS)} m half (${(2 * riverHalfWidth(MAX_PLAYERS)).toFixed(0)} m river, ${((2 * riverHalfWidth(MAX_PLAYERS)) / MAX_PLAYERS).toFixed(1)} m lanes)`);
check('small rooms already get a river for 10–12 ducks side by side', 2 * riverHalfWidth(2) >= 30, `${(2 * riverHalfWidth(2)).toFixed(1)} m`);
check('wide rivers have several gaps per wave, narrow ones fewer', wide.waves[0].gaps.length >= 5 && narrow.waves[0].gaps.length >= 2 && wide.waves[0].gaps.length > narrow.waves[0].gaps.length, `2p: ${narrow.waves[0].gaps.length} gaps · 30p: ${wide.waves[0].gaps.length} gaps`);
check('hazards per wave scale with the width', perWave(wide) > perWave(narrow) * 2, `2p: ${perWave(narrow).toFixed(1)} · 30p: ${perWave(wide).toFixed(1)}`);
check('RIVER_WIDTH_SCALE is 2.2', RIVER_WIDTH_SCALE === 2.2);

// ---- collision queries ----
const L = generateLayout(7, 10, 1200);
const log = L.obstacles.find((o) => o.kind === 'log');
check('log hit-test hits its centre and misses 1 m past its end', hitsObstacle(log, obstacleX(log, 0), log.z, 0) && !hitsObstacle(log, obstacleX(log, 0) + log.w / 2 + 1, log.z, 0));
const qHit = queryObstacles(L, log.z, obstacleX(log, 0), 6);
check('queryObstacles reports the log', qHit.logs.some((o) => o.id === log.id) && qHit.zones.length === 0);
const qMiss = queryObstacles(L, log.z + 40, log.x, 2);
check('queryObstacles finds nothing 40 m away', qMiss.logs.length + qMiss.zones.length + qMiss.whirls.length + qMiss.pads.length === 0);
const rock = L.obstacles.find((o) => o.kind === 'rock');
const qRock = queryObstacles(L, rock.z, rock.x, 6);
check('rock hit-test → slow zone', qRock.zones.some((o) => o.id === rock.id));
const whirl = L.obstacles.find((o) => o.kind === 'whirl');
const qWhirl = queryObstacles(L, whirl.z, whirl.x + whirl.r - 0.1, 6);
check('whirlpool edge still inside its pull radius', qWhirl.whirls.some((o) => o.id === whirl.id));
const pad = L.obstacles.find((o) => o.kind === 'pad');
const qPad = queryObstacles(L, pad.z, pad.x, 6);
check('boost pad hit-test', qPad.pads.some((o) => o.id === pad.id));
check('knock-back from a log stays under the server tolerance', LOG_KNOCKBACK_M <= 2, `${LOG_KNOCKBACK_M} m`);

// ---------- moving logs (deterministic, gap-safe, moderate speed) ----------
{
  let logs = 0;
  let moving = 0;
  let shareViolations = 0;
  let gapSweepViolations = 0;
  let speedViolations = 0;
  let syncViolations = 0;
  let peakVx = 0;
  for (const halfWidth of HALf_WIDTHS) {
    for (const seed of SEEDS) {
      const L = generateLayout(seed, halfWidth, 1200);
      const mv = L.obstacles.filter((o) => o.kind === 'log' && o.moving);
      logs += L.obstacles.filter((o) => o.kind === 'log').length;
      moving += mv.length;
      for (const o of mv) {
        if (!o.speed || !o.range || o.range < 1.2) speedViolations++;
        const vx = o.speed * o.range;
        const cap = o.dir !== 0 ? MOVING_LOG_MAX_VX_CROSS : MOVING_LOG_MAX_VX; // crossing pairs may be faster
        peakVx = Math.max(peakVx, vx);
        if (vx > cap + 1e-6) speedViolations++;
        if (Math.abs(o.x) + o.range + o.w / 2 > halfWidth + 1e-6) speedViolations++;
        // deterministic position: same (seed, t) → same x, no network sync needed
        if (Math.abs(obstacleX(o, 12.34) - obstacleX(o, 12.34)) > 1e-9) syncViolations++;
        if (Math.abs(obstacleX(o, 0) - (o.x + Math.sin(o.phase) * o.range)) > 1e-9) syncViolations++;
        // the log never leaves its patrol band
        for (let t = 0; t < 40; t += 0.37) {
          const x = obstacleX(o, t);
          if (Math.abs(x - o.x) > o.range + 1e-9) speedViolations++;
          if (Math.abs(obstacleVX(o, t)) > cap + 1e-6) speedViolations++;
        }
      }
      // moving logs must never sweep into any advertised gap at any time
      for (const w of L.waves) {
        for (const g of w.gaps) {
          for (let t = 0; t < 60; t += 0.91) {
            for (const o of mv) {
              if (o.z !== w.z) continue;
              const x = obstacleX(o, t);
              if (Math.abs(x - g.x) < o.w / 2 + g.w / 2 - 1e-9) gapSweepViolations++;
            }
          }
        }
      }
    }
  }
  const share = moving / logs;
  if (share < 0.3 || share > 0.85) shareViolations++;
  check('most logs are moving logs (singles ~50 % + every crossing pair)', shareViolations === 0, `${moving}/${logs} = ${(share * 100).toFixed(0)} %`);
  check('moving logs have a real patrol range, bounded speed and stay inside the river', speedViolations === 0, `${speedViolations} violations · peak vx ${peakVx.toFixed(2)} m/s`);
  check('moving logs never sweep into a clear gap (sampled over 60 s)', gapSweepViolations === 0, `${gapSweepViolations} violations`);
  check('moving-log position is a pure function of (seed, matchElapsed)', syncViolations === 0);
}

// ---------- biomes: four equal quarters, blended palettes ----------
check('4 biomes → zones are equal quarters of the track', BIOMES.length === 4 && [0, 0.249, 0.25, 0.4999, 0.5, 0.75, 0.999, 1].map(biomeIndexAt).join('') === '00112333', [0, 0.249, 0.25, 0.4999, 0.5, 0.75, 0.999, 1].map(biomeIndexAt).join(''));
{
  const ws = [0, 0.1, 0.24, 0.25, 0.2625, 0.5, 0.7375, 0.9, 1].map(biomeWeights);
  const sumsOk = ws.every((w) => Math.abs(w.reduce((a, b) => a + b, 0) - 1) < 1e-9 && w.every((v) => v >= -1e-9));
  const blendOk = Math.abs(biomeWeights(0.25)[0] - 0.5) < 1e-9 && Math.abs(biomeWeights(0.25)[1] - 0.5) < 1e-9 && biomeWeights(0.1)[0] === 1 && biomeWeights(0.9)[3] === 1 && biomeWeights(0.5)[1] > 0 && biomeWeights(0.5)[1] < 1;
  check('biome weights sum to 1, pure inside a stretch, 50/50 at the boundary', sumsOk && blendOk, JSON.stringify(biomeWeights(0.25)));
}

// ---------- zone-gated obstacle kinds ----------
{
  let iceOutside = 0, mineInForest = 0, paddleInForest = 0, lilyOutside = 0, rampBad = 0, rampCount = 0, iceCount = 0, mineCount = 0, paddleCount = 0;
  let mineSweep = 0, paddleSweep = 0, crossBad = 0, crossCount = 0;
  for (const halfWidth of HALf_WIDTHS) {
    for (const seed of SEEDS) {
      const L = generateLayout(seed, halfWidth, 1200);
      // hazards are typed by their WAVE's zone and may sit a few metres off the wave line,
      // so allow ±5 m around a biome boundary before calling something "outside" its zone
      const zoneOf = (o) => [-5, 0, 5].map((dz) => biomeIndexAt(-(o.z + dz) / 1200));
      for (const o of L.obstacles) {
        const zn = zoneOf(o);
        if (o.kind === 'ice') { iceCount++; if (!zn.includes(2)) iceOutside++; }
        if (o.kind === 'mine') { mineCount++; if (!zn.some((z) => z >= 1)) mineInForest++; }
        if (o.kind === 'paddle') { paddleCount++; if (!zn.some((z) => z >= 1)) paddleInForest++; }
        if (o.kind === 'lily' && !zn.includes(0)) lilyOutside++;
        if (o.kind === 'ramp') {
          rampCount++;
          // exactly 7 m before a wave (never the first one: z ≤ −63), inside the racing stretch
          if (!L.waves.some((w) => Math.abs(w.z + 7 - o.z) < 1e-6) || o.z > -63 || o.z < -1160) rampBad++;
        }
        if (o.kind === 'log' && o.dir !== 0) {
          crossCount++;
          const partner = L.obstacles.find((b) => b.kind === 'log' && b.dir === -o.dir && Math.abs(Math.abs(b.z - o.z) - 6) < 1e-6 && Math.abs(b.x - o.x) < 1e-6);
          if (!partner || partner.speed === o.speed || Math.sign(obstacleVX(o, 0)) === Math.sign(obstacleVX(partner, 0))) crossBad++;
        }
      }
      // mines / paddle bars never enter an advertised gap at any time
      for (const w of L.waves) {
        for (const g of w.gaps) {
          for (const o of L.obstacles) {
            if (o.kind === 'paddle' && o.z === w.z) {
              // the bar sweeps a disc of radius w/2 around the pivot; its x-extent must miss the gap
              if (o.x + o.w / 2 > g.x - g.w / 2 + 1e-9 && o.x - o.w / 2 < g.x + g.w / 2 - 1e-9) paddleSweep++;
            }
            if (o.kind === 'mine' && Math.abs(o.z - w.z) < 6) {
              for (let t = 0; t < 60; t += 0.91) {
                const x = obstacleX(o, t);
                if (Math.abs(x - g.x) < o.r + g.w / 2 - 1e-9) mineSweep++;
              }
            }
          }
        }
      }
    }
  }
  check('ice strips exist only in the glacier zone', iceCount > 0 && iceOutside === 0, `${iceCount} strips`);
  check('mines exist only from the desert onwards', mineCount > 0 && mineInForest === 0, `${mineCount} mines`);
  check('paddles exist only from the desert onwards', paddleCount > 0 && paddleInForest === 0, `${paddleCount} paddles`);
  check('lily pads exist only in the forest', lilyOutside === 0);
  check('ramps sit 7 m before a wave (never the first), inside the racing stretch', rampCount > 0 && rampBad === 0, `${rampCount} ramps`);
  check('mines never patrol into a clear gap', mineSweep === 0, `${mineSweep} violations`);
  check('paddle bars never sweep into a clear gap', paddleSweep === 0, `${paddleSweep} violations`);
  check('crossing log pairs: 6 m apart, same lane, opposite direction, different speeds', crossCount > 0 && crossBad === 0, `${crossCount / 2} pairs`);
}

// ---------- new hit tests ----------
{
  const L = generateLayout(11, 20, 1200);
  const mine = L.obstacles.find((o) => o.kind === 'mine' && o.moving);
  const mx = obstacleX(mine, 4.2);
  check('mine hit-test follows its patrol and uses its radius', hitsObstacle(mine, mx, mine.z, 4.2) && !hitsObstacle(mine, mx + mine.r + 0.5, mine.z, 4.2));
  const qMine = queryObstacles(L, mine.z, mx, 6, 4.2);
  check('queryObstacles reports mines in their own bucket', qMine.mines.some((o) => o.id === mine.id) && qMine.rocks.length === 0 && qMine.logs.length === 0);
  const pad = L.obstacles.find((o) => o.kind === 'paddle');
  const t0 = -pad.phase / (pad.speed * pad.dir); // bar along the x axis
  check('paddle bar hits along its length and misses beside the pivot', hitsObstacle(pad, pad.x + pad.w / 2 - 0.3, pad.z, t0) && !hitsObstacle(pad, pad.x, pad.z + 1.0, t0) && paddleDistance(pad, pad.x + pad.w / 2 + 2, pad.z, t0) > 1.5);
  const ice = L.obstacles.find((o) => o.kind === 'ice');
  check('ice strip hit-test (box)', hitsObstacle(ice, ice.x, ice.z) && !hitsObstacle(ice, ice.x, ice.z + ice.d / 2 + 1));
  const ramp = L.obstacles.find((o) => o.kind === 'ramp');
  check('ramp hit-test (box)', hitsObstacle(ramp, ramp.x, ramp.z) && !hitsObstacle(ramp, ramp.x + ramp.w / 2 + 1, ramp.z));
  const qRamp = queryObstacles(L, ramp.z, ramp.x, 6);
  check('queryObstacles reports ramps & ice in their own buckets', qRamp.ramps.some((o) => o.id === ramp.id) && qRamp.ices.length === 0);
  const qIce = queryObstacles(L, ice.z, ice.x, 6);
  check('queryObstacles reports ice strips', qIce.ices.some((o) => o.id === ice.id));
}

// ---------- environmental hazards: deterministic, zone-gated ----------
{
  const seed = 4242;
  check('wind is a pure function of (zone, t, seed)', JSON.stringify(windAt(1, 7.31, seed)) === JSON.stringify(windAt(1, 7.31, seed)) && windAt(1, 7.31, seed).dir === windAt(1, 7.31, seed).dir);
  check('no wind in the forest / caldera', [0, 3].every((z) => [0.5, 3.2, 7.7, 12.1, 19.9, 25, 33].every((t) => windAt(z, t, seed).kind === null && windAt(z, t, seed).push === 0)));
  let gustTime = 0, maxSand = 0, maxSnow = 0, badRamp = 0, dirs = new Set();
  for (let t = 0; t < 66; t += 0.05) {
    const w = windAt(1, t, seed); // desert
    const s = windAt(2, t, seed); // glacier
    if (w.kind !== 'sand' || s.kind !== 'snow') badRamp++;
    if (w.strength > 0) { gustTime += 0.05; dirs.add(w.dir); }
    maxSand = Math.max(maxSand, Math.abs(w.push));
    maxSnow = Math.max(maxSnow, Math.abs(s.push));
    // same schedule & direction in both zones, sandstorm pushes harder than the blizzard
    if (w.strength !== s.strength || w.dir !== s.dir || Math.sign(w.push) !== Math.sign(s.push)) badRamp++;
    if (w.strength > 1 + 1e-9 || w.strength < -1e-9) badRamp++;
  }
  check('desert = sandstorm, glacier = blizzard, same schedule & direction', badRamp === 0);
  check('gusts last 4 s of every 11 s (6 gusts in 66 s ≈ 24 s)', Math.abs(gustTime - 24) < 0.6, `${gustTime.toFixed(1)} s`);
  check('sandstorm pushes at 40 % / blizzard at 20 % of the steering speed', Math.abs(maxSand - SANDSTORM_PUSH) < 1e-6 && Math.abs(maxSnow - BLIZZARD_PUSH) < 1e-6, `${maxSand} / ${maxSnow} m/s (steer ${STEER_SPEED})`);
  check('gust direction alternates via the seeded hash (both directions occur)', dirs.has(1) && dirs.has(-1), [...dirs].join(','));
  check('WIND_GUST_MS is 4 s', WIND_GUST_MS === 4000);

  const sites = meteorSites(seed, 52.8, 1200);
  check('meteor sites are deterministic', JSON.stringify(sites) === JSON.stringify(meteorSites(seed, 52.8, 1200)) && sites.length > 10, `${sites.length} sites`);
  check('meteor sites lie in the caldera (75–100 %) and inside the river', sites.every((m) => m.z <= -900 + 1e-6 && m.z >= -1185 && Math.abs(m.x) <= 52.8 - 2.6 + 1e-6), `z ${sites[0].z} … ${sites[sites.length - 1].z}`);
  // Request #12: every site shares ONE period (sized so ≤ 4 sites are live at once), phases evenly spread, first impact ≥ 1.5 s
  check('#12 meteor schedule: one shared period = max(7 s, n × 2.8 s / 4), phases evenly spread (period / n apart), first impact after 1.5 s',
    sites.every((m) => m.period >= METEOR_PERIOD_MIN_S - 1e-6 && m.period === sites[0].period && m.phase >= 1.5) && Math.abs(sites[0].period - Math.max(METEOR_PERIOD_MIN_S, Math.ceil((sites.length * 2.8 / 4) * 10) / 10 + 0.1)) < 1e-6
    && new Set(sites.map((m) => Math.round(m.phase * 100))).size === sites.length && (() => {
      const ph = sites.map((m) => m.phase).sort((a, b) => a - b);
      const gap = sites[0].period / sites.length;
      return ph.every((v, i) => Math.abs(((i === ph.length - 1 ? ph[0] + sites[0].period : ph[i + 1]) - v) - gap) < 0.02);
    })(), `period ${sites[0].period} s × ${sites.length} sites (phases ${(sites[0].period / sites.length).toFixed(2)} s apart)`);
  {
    // brute-force the guarantee: ≤ METEOR_MAX_ACTIVE sites live (warning/fall/impact/splash) at ANY instant
    let maxLive = 0;
    for (const seed of SEEDS) for (const len of [1200, TRACK_LENGTH]) {
      const ss = meteorSites(seed, riverHalfWidth(9), len);
      for (let t = 0; t < 400; t += 0.05) {
        let live = 0;
        for (const s of ss) if (meteorPhaseAt(s, t).stage !== 'none') live++;
        if (live > maxLive) maxLive = live;
      }
    }
    const C12 = await import('../../shared/constants.ts');
    check('#12 meteor schedule guarantees ≤ 4 simultaneous live meteors (7 seeds × 2 track lengths × 400 s at 20 Hz)', maxLive <= C12.METEOR_MAX_ACTIVE && maxLive >= 2, `max ${maxLive} live`);
  }
  const site = sites[3];
  const at = (t) => meteorPhaseAt(site, t);
  const k = Math.floor(1000 / site.period); // a late cycle so t ≫ 0
  const T = site.phase + k * site.period;
  check('meteor timeline: warning 2 s → fall 0.7 s → impact → splash → none', at(T - 2.0).stage === 'warning' && at(T - 1.0).stage === 'warning' && at(T - 0.5).stage === 'fall' && at(T).stage === 'impact' && at(T + 0.2).stage === 'impact' && at(T + 0.5).stage === 'splash' && at(T + 1.5).stage === 'none', [T - 2, T - 1, T - 0.5, T, T + 0.2, T + 0.5, T + 1.5].map((t) => at(t).stage).join('>'));
  check('meteor hit: inside the circle at impact, not before / not after / not outside', meteorHits(site, site.x, site.z, T, METEOR_RADIUS) && meteorHits(site, site.x + METEOR_RADIUS - 0.2, site.z, T + 0.1, METEOR_RADIUS) && !meteorHits(site, site.x, site.z, T - 0.1, METEOR_RADIUS) && !meteorHits(site, site.x, site.z, T + 0.5, METEOR_RADIUS) && !meteorHits(site, site.x + METEOR_RADIUS + 0.5, site.z, T, METEOR_RADIUS));
  check('meteor timeline is periodic (same stage one period later)', at(T - 1.0).stage === at(T - 1.0 + site.period).stage && Math.abs(at(T - 1.0).k - at(T - 1.0 + site.period).k) < 1e-9);
}

// ---- cards & combat constants (Request #8) -----------------------------------
{
  const C = await import('../../shared/constants.ts');
  check('card pools hold 5 buffs / 5 debuffs', C.BUFF_CARDS.length === 5 && C.DEBUFF_CARDS.length === 5, `${C.BUFF_CARDS.join(',')} | ${C.DEBUFF_CARDS.join(',')}`);
  check('buff pool: Tăng Tốc, Cướp Tốc Độ, Tên Lửa Nước, Súng Sóng Âm, Khiên Lông Vàng', ['turbo', 'siphon', 'rocket', 'sonic', 'shield'].every((k) => C.BUFF_CARDS.includes(k)));
  check('debuff pool: Bị Xỉu, Giảm Tốc, Loạng Choạng, Rò Rỉ, Mù Đường', ['stun', 'slow', 'wobble', 'leak', 'mud'].every((k) => C.DEBUFF_CARDS.includes(k)));
  check('every EffectKind has a duration, a speed multiplier and card info', Object.keys(C.DURATIONS).length === Object.keys(C.SPEED_MULT).length && Object.keys(C.DURATIONS).length === Object.keys(C.EFFECT_INFO).length, `${Object.keys(C.DURATIONS).length} kinds`);
  check('combat durations: rocket stun 1.2 s + slow 2 s @ −20 %, sonic slow 2.5 s @ −30 %, egg stun 1.5 s', C.ROCKET_STUN_MS === 1200 && C.ROCKET_SLOW_MS === 2000 && C.ROCKET_SLOW_MULT === 0.8 && C.SONIC_SLOW_MS === 2500 && C.SONIC_SLOW_MULT === 0.7 && C.EGG_STUN_MS === 1500);
  // ---- Request #9 ----
  check('#9 weapons never expire: WEAPON_HOLD_MS is gone, DURATIONS.rocket/sonic are 0', C.WEAPON_HOLD_MS === undefined && C.DURATIONS.rocket === 0 && C.DURATIONS.sonic === 0);
  check('#9 rocket: 45 m forward cone + 50 m rear-lock range', C.ROCKET_RANGE_M === 45 && C.ROCKET_REAR_RANGE_M === 50 && C.ROCKET_REAR_RANGE_M > C.ROCKET_RANGE_M);
  check('#9 sonic: 10 m 360° radius (no half-angle), −30 % for 2.5 s, recoil +25 % for 1.2 s', C.SONIC_RANGE_M === 10 && C.SONIC_HALF_ANGLE === undefined && C.SONIC_SLOW_MS === 2500 && C.SONIC_RECOIL_MS === 1200 && C.SONIC_RECOIL_MULT === 1.25 && C.SPEED_MULT.recoil === 1.25 && C.DURATIONS.recoil === 1200 && C.EFFECT_INFO.recoil.kind === 'buff');
  check('#9 Mù Đường lasts 4 s, still pure visual', C.DURATIONS.mud === 4000 && C.SPEED_MULT.mud === 1);
  check('every EffectKind (incl. recoil) has a duration, a speed multiplier and card info', Object.keys(C.DURATIONS).length === Object.keys(C.SPEED_MULT).length && Object.keys(C.DURATIONS).length === Object.keys(C.EFFECT_INFO).length && Object.keys(C.DURATIONS).includes('recoil'), `${Object.keys(C.DURATIONS).length} kinds`);
  {
    const { readFileSync } = await import('node:fs');
    const rooms = readFileSync(new URL('../src/rooms.ts', import.meta.url), 'utf8');
    const hud = readFileSync(new URL('../../client/src/components/HUD.tsx', import.meta.url), 'utf8');
    const combat = readFileSync(new URL('../../client/src/three/Combat.tsx', import.meta.url), 'utf8');
    const sim = readFileSync(new URL('../../client/src/three/Sim.tsx', import.meta.url), 'utf8');
    check('#9 server: no weaponUntil / expiry left, rear-lock + 360° sonic + recoil implemented', !/weaponUntil/.test(rooms) && !/WEAPON_HOLD_MS/.test(rooms) && /ROCKET_REAR_RANGE_M/.test(rooms) && /rear: true/.test(rooms) && /Math\.hypot\(dxM, dzM\) > SONIC_RANGE_M/.test(rooms) && !/SONIC_HALF_ANGLE/.test(rooms) && /recoilUntil = Math\.max\(p\.recoilUntil, now \+ SONIC_RECOIL_MS\)/.test(rooms) && /kind: 'recoil', durationMs: SONIC_RECOIL_MS/.test(rooms));
    check('#9 client: HUD has no weapon timer, 10 hand-wipeable mud blobs at 0.94 opacity, full-ring sonic, rocket starts from the server heading', !/WEAPON_HOLD_MS|weaponUntil/.test(hud) && (hud.match(/\{ x: \d+, y: \d+, r: \d+, rot: -?\d+, drip: \d+, shape:/g) ?? []).length === 10 && /MUD_OPACITY = 0\.94/.test(hud) && /pointer-events-auto absolute cursor-pointer/.test(hud) && /data-mud=\{i\}/.test(hud) && /ringGeometry args=\{\[0\.9, 1, 72\]\}/.test(combat) && /pr\.heading \?\? 0/.test(combat) && !/weaponUntil/.test(combat));
    check('#9 client: recoil multiplies the local speed (Sim.tsx) and never touches the card fx slot', /sim\.recoilUntil > now\) targetSpeed \*= SONIC_RECOIL_MULT/.test(sim));
  }

  // ---- Request #10: 1800 m track, 7 s quiz interval, random teleport portals, explosive FX ----
  check('#10 TRACK_LENGTH is 1800 m (≈ 3 min at 10 m/s) and QUIZ_INTERVAL_MS is 7 s', TRACK_LENGTH === 1800 && QUIZ_INTERVAL_MS === 7000);
  {
    const L1800 = generateLayout(7, riverHalfWidth(9), TRACK_LENGTH);
    const L1200 = generateLayout(7, riverHalfWidth(9), 1200);
    check('#10 wave count scales with the track: 1800 m river has ~1.5× the waves of the 1200 m one', L1800.waves.length > L1200.waves.length * 1.35 && L1800.waves.length < L1200.waves.length * 1.65, `${L1200.waves.length} → ${L1800.waves.length} waves`);
    // biome boundaries stay at 25 / 50 / 75 % of the (longer) track — hazards per zone must follow
    const zoneCount = [0, 0, 0, 0];
    for (const w of L1800.waves) zoneCount[biomeIndexAt(-w.z / TRACK_LENGTH)]++;
    check('#10 all 4 biomes get waves on the 1800 m track (boundaries at 25 / 50 / 75 %)', zoneCount.every((n) => n > 5), zoneCount.join('/'));
    const sites = meteorSites(7, riverHalfWidth(9), TRACK_LENGTH);
    const sitesShort = meteorSites(7, riverHalfWidth(9), 1200);
    check('#10 meteor sites scale too (volcanic stretch is 25 % of 1800 m)', sites.length > sitesShort.length && sites.every((st) => st.z <= -TRACK_LENGTH * 0.765 + 1 && st.z >= -TRACK_LENGTH * 0.985 - 1), `${sitesShort.length} → ${sites.length} sites`);
  }
  {
    // ---- portals: deterministic sites, 2 s warning → 8 s active cycle, inside the river, never in the first 120 m / last 60 m
    const hw = riverHalfWidth(9);
    const sites = portalSites(42, hw, TRACK_LENGTH);
    check('#10 portal sites are deterministic', JSON.stringify(sites) === JSON.stringify(portalSites(42, hw, TRACK_LENGTH)) && sites.length > 10, `${sites.length} sites`);
    check('#10 portal sites sit inside the river and outside the start / finish stretches', sites.every((st) => Math.abs(st.x) <= hw - 3.2 + 1e-6 && st.z <= -120 && st.z >= -(TRACK_LENGTH - 60)), sites.map((st) => st.z).join(','));
    // cycle: each site alternates none → warning (2 s) → active (8 s) → none …
    let warnOk = true;
    let activeOk = true;
    for (const st of sites) {
      // find an instant where it's active, then walk around the opening instant
      let tActive = null;
      for (let t = 0; t < st.period + 1; t += 0.1) if (portalPhaseAt(st, t).stage === 'active') { tActive = t; break; }
      if (tActive === null) { activeOk = false; continue; }
      const open = portalPhaseAt(st, tActive).tOpen;
      if (portalPhaseAt(st, open - 1).stage !== 'warning') warnOk = false;
      if (portalPhaseAt(st, open - 1.95).stage !== 'warning') warnOk = false;
      if (portalPhaseAt(st, open - 2.05).stage !== 'none') warnOk = false;
      if (portalPhaseAt(st, open - 5).stage !== 'none') warnOk = false;
      if (portalPhaseAt(st, open + 4).stage !== 'active') activeOk = false;
      if (portalPhaseAt(st, open + 7.95).stage !== 'active') activeOk = false;
      if (portalPhaseAt(st, open + 8.05).stage === 'active') activeOk = false;
      if (portalPhaseAt(st, open - 0.05).stage === 'active') activeOk = false;
    }
    check('#10 every portal: 2.0 s warning telegraph precedes an 8.0 s active window', warnOk && activeOk);
    const st0 = sites[0];
    let tA = null;
    for (let t = 0; t < st0.period + 1; t += 0.1) if (portalPhaseAt(st0, t).stage === 'active') { tA = t; break; }
    check('#10 portalCatches only inside the radius while active', portalCatches(st0, st0.x, st0.z, tA) && portalCatches(st0, st0.x + 1.9, st0.z, tA) && !portalCatches(st0, st0.x + 3, st0.z, tA) && !portalCatches(st0, st0.x, st0.z, tA + 9));
    // ---- outcome bounds (shared roll): 50 / 30 / 20, forward 20–45, lateral 0–12 + new lane, back −15…−28
    const kinds = { forward: 0, lateral: 0, back: 0 };
    let boundsOk = true;
    let detOk = true;
    for (let n = 0; n < 600; n++) {
      const o = portalOutcome(42, 1 + (n % sites.length), 'p_test' + (n % 7), n, hw);
      kinds[o.kind]++;
      if (o.kind === 'forward' && !(o.dz >= 20 && o.dz <= 45)) boundsOk = false;
      if (o.kind === 'lateral' && !(o.dz >= 0 && o.dz <= 12 && o.x !== null && Math.abs(o.x) <= hw - 2.4)) boundsOk = false;
      if (o.kind === 'back' && !(o.dz <= -15 && o.dz >= -28)) boundsOk = false;
      if (JSON.stringify(portalOutcome(42, 1 + (n % sites.length), 'p_test' + (n % 7), n, hw)) !== JSON.stringify(o)) detOk = false;
    }
    const N = 600;
    check('#10 outcome odds ≈ 50 / 30 / 20 and the roll is deterministic', detOk && Math.abs(kinds.forward / N - 0.5) < 0.08 && Math.abs(kinds.lateral / N - 0.3) < 0.08 && Math.abs(kinds.back / N - 0.2) < 0.08, `${kinds.forward}/${kinds.lateral}/${kinds.back}`);
    check('#10 outcome ranges: forward +20…+45 m, lateral +0…+12 m + new lane inside the river, back −15…−28 m', boundsOk);
    // ---- fairness clamps: never closer than 50 m to the finish, never before the start
    const fwd = applyPortalOutcome({ kind: 'forward', dz: 45, x: null }, 0, 1 - 70 / TRACK_LENGTH, TRACK_LENGTH, hw);
    check('#10 forward warp is clamped 50 m before the finish line', fwd.progress <= 1 - 50 / TRACK_LENGTH + 1e-9 && fwd.clamped && Math.abs(fwd.dz - 20) < 0.11, `dz=${fwd.dz} → ${Math.round((1 - fwd.progress) * TRACK_LENGTH)} m to go`);
    const fwd3 = applyPortalOutcome({ kind: 'forward', dz: 45, x: null }, 0, 1 - 30 / TRACK_LENGTH, TRACK_LENGTH, hw);
    check('#10 ...and inside the last 50 m a forward warp does nothing (never past the clamp)', fwd3.clamped && fwd3.dz === 0 && Math.abs((1 - fwd3.progress) * TRACK_LENGTH - 30) < 0.05, `dz=${fwd3.dz}`);
    const fwd2 = applyPortalOutcome({ kind: 'forward', dz: 45, x: null }, 0, 1 - 110 / TRACK_LENGTH, TRACK_LENGTH, hw);
    check('#10 ...but a full +45 m when there is room', !fwd2.clamped && Math.abs(fwd2.dz - 45) < 0.11 && Math.abs((1 - fwd2.progress) * TRACK_LENGTH - 65) < 0.2, `dz=${fwd2.dz}`);
    const back = applyPortalOutcome({ kind: 'back', dz: -28, x: null }, 0, 10 / TRACK_LENGTH, TRACK_LENGTH, hw);
    check('#10 backward warp never goes before the start (clamped to progress 0)', back.progress === 0 && back.clamped && Math.abs(back.dz + 10) < 0.11, `dz=${back.dz}`);
    const back2 = applyPortalOutcome({ kind: 'back', dz: -28, x: null }, 0, 200 / TRACK_LENGTH, TRACK_LENGTH, hw);
    check('#10 ...and −28 m at most when there is room', !back2.clamped && back2.dz === -28 && Math.abs(back2.progress * TRACK_LENGTH - 172) < 0.2, `dz=${back2.dz}`);
    const lat = applyPortalOutcome({ kind: 'lateral', dz: 6, x: 999 }, 0, 0.5, TRACK_LENGTH, hw);
    check('#10 lateral scramble lands in a different lane clamped to the river', Math.abs(lat.x) <= hw - 2.4 + 1e-9 && lat.x !== 0 && lat.dz === 6);
    check('#10 toasts: "Dịch chuyển +32m!" / "Dịch chuyển ngang!" / "Dịch chuyển lùi -18m!"', portalToast({ kind: 'forward', dz: 32 }) === 'Dịch chuyển +32m!' && portalToast({ kind: 'lateral', dz: 5 }) === 'Dịch chuyển ngang!' && portalToast({ kind: 'back', dz: -18 }) === 'Dịch chuyển lùi -18m!');
    check('#10 portal tuning: 3.5 s personal cooldown, 1.2 s landing grace, 2.4 m radius', C.PORTAL_COOLDOWN_MS === 3500 && C.PORTAL_GRACE_MS === 1200 && C.PORTAL_RADIUS === 2.4 && C.PORTAL_WARNING_MS === 2000 && C.PORTAL_ACTIVE_MS === 8000);
  }
  {
    const { readFileSync } = await import('node:fs');
    const rooms = readFileSync(new URL('../src/rooms.ts', import.meta.url), 'utf8');
    const simSrc = readFileSync(new URL('../../client/src/three/Sim.tsx', import.meta.url), 'utf8');
    const simState = readFileSync(new URL('../../client/src/sim.ts', import.meta.url), 'utf8');
    const store = readFileSync(new URL('../../client/src/store.ts', import.meta.url), 'utf8');
    const combat = readFileSync(new URL('../../client/src/three/Combat.tsx', import.meta.url), 'utf8');
    const portalsTsx = readFileSync(new URL('../../client/src/three/Portals.tsx', import.meta.url), 'utf8');
    const hud = readFileSync(new URL('../../client/src/components/HUD.tsx', import.meta.url), 'utf8');
    const sfx = readFileSync(new URL('../../client/src/lib/sfx.ts', import.meta.url), 'utf8');
    const scene = readFileSync(new URL('../../client/src/three/RiverScene.tsx', import.meta.url), 'utf8');
    check('#10 server: portals generated per match, teleports authorised in handleState via the shared roll, 3.5 s cooldown enforced, backward jumps accepted',
      /portals: portalSites\(seed, halfWidth, TRACK_LENGTH\)/.test(rooms) && /st\.portal !== undefined/.test(rooms) && /this\.teleportThroughPortal\(p, Number\(st\.portal\)/.test(rooms) && /now < p\.portalCooldownUntil\) return null/.test(rooms) && /portalOutcome\(m\.seed, site\.id, p\.id, p\.portalCount, m\.halfWidth\)/.test(rooms) && /applyPortalOutcome\(o, p\.x, p\.progress, TRACK_LENGTH, m\.halfWidth\)/.test(rooms) && /p\.portalCooldownUntil = now \+ PORTAL_COOLDOWN_MS/.test(rooms) && /emit\('portal:teleport'/.test(rooms) && /airborne = brain\.jumpUntil > now \|\| p\.portalGraceUntil > now/.test(rooms));
    check('#10 client: Sim detects active gates, asks the server (player:state {portal}), gets 1.2 s hazard immunity, store applies portal:teleport',
      /portalPhaseAt\(site, tMatch\)\.stage !== 'active'/.test(simSrc) && /socket\.emit\('player:state', \{[^}]*portal: site\.id \}\)/.test(simSrc) && /airborne \|\| portalGrace \? NOTHING/.test(simSrc) && /portalGraceUntil/.test(simState) && /onPortalTeleport: \(p\) => \{/.test(store) && /sim\.portalGraceUntil = performance\.now\(\) \+ PORTAL_GRACE_MS/.test(store) && /sim\.flashWarpAt = performance\.now\(\)/.test(store) && /socket\.on\('portal:teleport'/.test(readFileSync(new URL('../../client/src/socket.ts', import.meta.url), 'utf8')));
    check('#10 FX (as slimmed by #12): bigger warhead + twin-spiral trail + muzzle flash, rocket blast + droplets + "BÙM!", 3 staggered sonic rings + spray, egg burst + fragments, HUD flashes',
      /FX_ROCKET_WARHEAD_R/.test(combat) && /new THREE\.CapsuleGeometry\(FX_ROCKET_WARHEAD_R, 0\.9, 4, 12\)/.test(combat) && /TRAIL_N \* 2/.test(combat) && /BÙM!/.test(combat) && C.FX_ROCKET_DROPLETS === C.FX_BURST_PARTICLES && C.FX_SONIC_RINGS === 3 && /FX_SONIC_RING_STAGGER_MS/.test(combat) && /FX_EGG_FRAGMENTS/.test(combat) && /rocketBlasts/.test(combat) && /eggBursts/.test(combat) && /sonicBlasts/.test(combat) && /launches/.test(combat) && /ScreenFlashes/.test(hud) && /animate-warp-flash/.test(hud) && /animate-rocket-flash/.test(hud));
    check('#10 FX: camera kick on launch (FOV), shake on impact, sub-bass + noise layers in sfx', /sim\.rocketLaunchAt = performance\.now\(\)/.test(store) && /FX_ROCKET_KICK/.test(store) && /FX_ROCKET_SHAKE_RADIUS/.test(store) && /FX_SONIC_SHAKE/.test(store) && /private sub\(/.test(sfx) && /private noise\(/.test(sfx) && /rocketBlast\(\) \{/.test(sfx) && /eggBurst\(\) \{/.test(sfx) && /warp\(/.test(sfx));
    check('#10 portals render: magic circle + beams + runes telegraph, purple/cyan vortex gate with suction, departure/arrival bursts, mounted in the scene',
      /CIRCLE_GEO = \(\(\) => \{/.test(portalsTsx) && /new THREE\.CylinderGeometry\(0\.07, 0\.16, 1, 6, 1, true\)/.test(portalsTsx) && /FRAME_GEO = new THREE\.TorusGeometry\(/.test(portalsTsx) && /#A855F7/.test(JSON.stringify(C.PORTAL_COLORS)) && /#06B6D4/.test(JSON.stringify(C.PORTAL_COLORS)) && /suction/.test(portalsTsx) && /portalWarps/.test(portalsTsx) && /<Portals sites=\{portals\} \/>/.test(scene));
  }
  check('bump: 0.8 s immunity, heavy impulse > normal impulse', C.BUMP_IMMUNITY_MS === 800 && C.BUMP_HEAVY_IMPULSE > C.BUMP_IMPULSE);
  check('rocket cone is 45°, speed faster than ducks', Math.abs(Math.acos(C.ROCKET_CONE_COS) * 180 / Math.PI - 45) < 1e-6 && C.ROCKET_SPEED > 10);
  check('Rò Rỉ is −20 %, Mù Đường 4 s (visual only)', C.SPEED_MULT.leak === 0.8 && C.DURATIONS.mud === 4000 && C.SPEED_MULT.mud === 1);

  // ---- Thủy Lôi Gai look: dark-red body that blinks (Request #8 §4) ----
  const hex = C.MINE_COLORS.body.replace('#', '');
  const mr = parseInt(hex.slice(0, 2), 16), mg = parseInt(hex.slice(2, 4), 16), mb = parseInt(hex.slice(4, 6), 16);
  check('mine body is dark red (red dominant, g/b low, lighter than #500000)', mr >= 0x50 && mr <= 0xa0 && mg <= 0x30 && mb <= 0x30, C.MINE_COLORS.body);
  check('mine blink cadence 0.8–1.5 s + emissive colour defined', C.MINE_BLINK_MS >= 800 && C.MINE_BLINK_MS <= 1500 && /^#[0-9A-Fa-f]{6}$/.test(C.MINE_COLORS.bodyEmissive), `${C.MINE_BLINK_MS} ms`);
  {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../../client/src/three/NewObstacles.tsx', import.meta.url), 'utf8');
    check('NewObstacles drives the body emissive from a blink curve (mineBlink → emissiveIntensity)', /const mineBlink = /.test(src) && /emissiveIntensity = 0\.15 \+ blink/.test(src) && /color=\{MINE_COLORS\.body\}/.test(src));
  }
}


  // ---- Request #11: non-obstructive self-indicators + FPS/lag budget ----
  {
    const C = await import('../../shared/constants.ts');
    const { readFileSync } = await import('node:fs');
    const rd = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
    const simTsx = rd('../../client/src/three/Sim.tsx');
    const simState = rd('../../client/src/sim.ts');
    const nameTag = rd('../../client/src/three/NameTag.tsx');
    const remote = rd('../../client/src/three/RemoteDuck.tsx');
    const combat = rd('../../client/src/three/Combat.tsx');
    const duck = rd('../../client/src/three/Duck.tsx');
    const effects = rd('../../client/src/three/Effects.tsx');
    const particles = rd('../../client/src/three/particles.tsx');
    const labels = rd('../../client/src/three/labels.ts');
    const windowSrc = rd('../../client/src/three/window.ts');
    const obstacles = rd('../../client/src/three/Obstacles.tsx');
    const newObstacles = rd('../../client/src/three/NewObstacles.tsx');
    const environment = rd('../../client/src/three/Environment.tsx');
    const buoys = rd('../../client/src/three/Buoys.tsx');
    const gates = rd('../../client/src/three/Gates.tsx');
    const followLight = rd('../../client/src/three/FollowLight.tsx');
    const portalsTsx = rd('../../client/src/three/Portals.tsx');
    const meteors = rd('../../client/src/three/Meteors.tsx');
    const game = rd('../../client/src/components/Game.tsx');
    const scene = rd('../../client/src/three/RiverScene.tsx');
    const rooms = rd('../src/rooms.ts');
    /** the body of a useFrame callback (between its opening line and the first `\n  });`) */
    const frameBody = (src, marker) => { const i = src.indexOf(marker); const j = src.indexOf('\n  });\n', i); return i < 0 || j < 0 ? src : src.slice(i, j); };

    check('#11 local duck: NO overhead <Html> nametag (isMe gone) — golden waterline halo ring + forward chevron + compact crown + warm rim instead',
      !/isMe/.test(nameTag) && !/from '@react-three\/drei'/.test(nameTag) && !/<NameTag/.test(simTsx) && /<SelfHalo \/>/.test(simTsx) && /<Duck [^>]*self \/>/.test(simTsx)
      && /SELF_MARKER\.halo/.test(effects) && /RingGeometry\(SELF_MARKER\.haloInner, SELF_MARKER\.halaOuter|RingGeometry\(SELF_MARKER\.haloInner, SELF_MARKER\.haloOuter/.test(effects) && /CHEVRON_GEO/.test(effects) && /position=\{\[0, 0\.03, 0\]\}/.test(effects)
      && C.SELF_MARKER.halo === '#FACC15' && /self && accessory !== 'crown' && <CrownHead/.test(duck) && /SELF_MARKER\.crownScale/.test(duck) && /BackSide/.test(duck) && C.SELF_MARKER.crownScale <= 0.75);
    check('#11 opponent nametags: THREE.Sprite billboards with cached canvas textures, only the closest 6 within 45 m AHEAD, centre-lane fade, hidden while the quiz/cards are up',
      !/from '@react-three\/drei'/.test(nameTag) && /export function makeNametagMaterial/.test(nameTag) && /nametagTexture/.test(nameTag) && /const tagCache = new Map/.test(labels) && /makeNametagMaterial\(player\.nickname/.test(remote)
      && /sim\.tagSet\.has\(player\.id\)/.test(remote) && /NAMETAG\.centerHalfWidth/.test(remote) && /NAMETAG\.centerFadeOpacity/.test(remote) && /overlayActive\(s\)/.test(remote)
      && C.NAMETAG.maxVisible === 6 && C.NAMETAG.range === 45 && /export function selectTags/.test(simState) && /NAMETAG\.maxVisible/.test(simState) && /NAMETAG\.range/.test(simState) && /selectTags\(s\.states/.test(simTsx));
    check('#11 "BUMP!" / "BUMP!!" / "BÙM!" are pooled THREE.Sprite billboards (textures drawn once) — no <Html> anywhere in the race scene',
      !/from '@react-three\/drei'/.test(combat) && /impactTexture\('BÙM!'/.test(combat) && /impactTexture\('BUMP!'\)/.test(combat) && /impactTexture\('BUMP!!'/.test(combat) && (combat.match(/<sprite/g) ?? []).length >= 2 && /const impactCache = new Map/.test(labels));
    check('#11 Canvas budget: dpr {[1, 1.5]}, no shadow maps, powerPreference high-performance, stencil off',
      /dpr=\{\[1, MAX_DPR\]\}/.test(game) && !/^\s*shadows\s*$/m.test(game) && /stencil: false/.test(game) && /powerPreference: 'high-performance'/.test(game) && C.MAX_DPR === 1.5);
    check('#11 no castShadow / receiveShadow left on ducks, obstacles, props, buoys, gates, portals, meteors or the sun — flat blob shadows under ducks / rocks / logs instead',
      [duck, obstacles, newObstacles, environment, buoys, gates, portalsTsx, meteors, followLight].every((src) => !/castShadow|receiveShadow/.test(src)) && /blobShadowTexture/.test(labels) && /GEO\.blob/.test(duck) && /rockBlobRef/.test(obstacles) && /logBlobRef/.test(obstacles));
    check('#11 active window −25 m … +130 m: instanced obstacles / props / buoys re-packed per frame, remote ducks / portals / meteors / signs hidden outside it',
      C.RENDER_WINDOW.behind === 25 && C.RENDER_WINDOW.ahead === 130 && /export function packWindow/.test(windowSrc) && /export function windowRange/.test(windowSrc) && /export function inWindow/.test(windowSrc)
      && /packWindow\(rockRef\.current/.test(obstacles) && /windowRange\(zKeys\.logs\)/.test(obstacles) && /packWindow\(hubRef\.current/.test(newObstacles) && /windowRange\(zKeys\.mines\)/.test(newObstacles)
      && /packWindow\(ref\.current, keys/.test(environment) && /windowRange\(buoyZ/.test(buoys) && /inWindow\(cur\.current\.z/.test(remote) && /inWindow\(site\.z/.test(portalsTsx) && /inWindow\(site\.z/.test(meteors) && /inWindow\(-signs\[i\]/.test(gates));
    check('#11 global particle cap (drop-oldest, analytic; 100 → 36 in #12), splash trails are low priority, ducks/props share geometries + Lambert materials',
      C.PARTICLE_CAP === 36 && /const N = PARTICLE_CAP/.test(particles) && /export function emitLow/.test(particles) && /export function emitParticle/.test(particles) && /emitLow\(/.test(effects) && /emitParticle\(/.test(combat) && /emitParticle\(/.test(portalsTsx) && /<ParticleRing \/>/.test(scene)
      && /const GEO = \{/.test(duck) && /const bodyMats = new Map/.test(duck) && /meshLambertMaterial/.test(obstacles) && /meshLambertMaterial/.test(newObstacles) && /MeshLambertMaterial/.test(environment));
    check('#11 zero-allocation frame loops: no new THREE.Vector3 / setState / Object.values / new Set() inside the Sim, Combat and Duck useFrame bodies',
      !/new THREE\./.test(frameBody(simTsx, 'useFrame((_, rawDt) => {')) && !/setState\(/.test(simTsx) && !/new THREE\./.test(frameBody(combat, 'const frameFn = (state: Parameters<Parameters<typeof useFrame>[0]>[0], rawDt: number) => {')) && !/setState\(/.test(combat) && !/Object\.values\(s\.projectiles\)/.test(combat) && !/new Set</.test(combat) && !/\.filter\(/.test(frameBody(combat, 'const frameFn = (state: Parameters<Parameters<typeof useFrame>[0]>[0], rawDt: number) => {')) && !/new THREE\./.test(frameBody(duck, 'useFrame(({ clock }) => {')));
    check('#11 network snapshots: players:states at 12–15 Hz, x / speed rounded to 2 decimals',
      C.SNAPSHOT_INTERVAL_MS >= 66 && C.SNAPSHOT_INTERVAL_MS <= 83 && /const r2 = \(v: number\) => Math\.round\(v \* 100\) \/ 100/.test(rooms) && /x: r2\(p\.x\)/.test(rooms) && /speed: r2\(p\.speed\)/.test(rooms) && /'players:states'/.test(rooms));
  }

  // ---- Request #11b: the countdown to the next question starts right after the card pick ----
  {
    const C = await import('../../shared/constants.ts');
    const { readFileSync } = await import('node:fs');
    const rooms = readFileSync(new URL('../src/rooms.ts', import.meta.url), 'utf8');
    const types = readFileSync(new URL('../../shared/types.ts', import.meta.url), 'utf8');
    const store = readFileSync(new URL('../../client/src/store.ts', import.meta.url), 'utf8');
    const hud = readFileSync(new URL('../../client/src/components/HUD.tsx', import.meta.url), 'utf8');
    check('#11b a question closes once every CONNECTED human has answered and resolved the card offer (maybeCloseQuiz: picks + fallback), never on a timer after the last answer',
      /private maybeCloseQuiz\(now: number\)/.test(rooms) && /!quiz\.answered\.has\(id\) \|\| p\.cardOffer !== null/.test(rooms) && /p\.isBot \|\| p\.finished \|\| !p\.connected\) return false/.test(rooms)
      && /this\.maybeCloseQuiz\(now\); \/\/ Request #11b: the countdown starts as soon as the last human has chosen a card/.test(rooms) && /this\.maybeCloseQuiz\(now\);\n  \}\n\n  \/\*\*\n   \* Request #11b/.test(rooms) && /QUIZ_EARLY_CLOSE_DELAY_MS/.test(rooms) === false && !('QUIZ_EARLY_CLOSE_DELAY_MS' in C));
    check('#11b the countdown is anchored to that close: nextQuizAt = close + QUIZ_INTERVAL_MS, and quiz:result already carries nextQuizAt (window bound + interval)',
      /m\.nextQuizAt = nextQuizAt;/.test(rooms) && /const nextQuizAt = now \+ QUIZ_EVERY_MS;/.test(rooms) && (rooms.match(/nextQuizAt,\n\s*\};\n\s*this\.io\.to\(p\.socketId\)\.emit\('quiz:result'/g) ?? []).length === 1
      && /nextQuizAt: quiz\.endsAt \+ QUIZ_EVERY_MS,/.test(rooms) && /nextQuizAt: number;\/\*\* Server time \(ms\) of the next question/.test(types) === false && /nextQuizAt: number;/.test(types));
    check('#11b bots still thinking when the question closes answer with their planned result instead of becoming timeouts',
      /bots still "thinking" when the question closes answer right away/.test(rooms) && /if \(!p \|\| !p\.isBot \|\| p\.finished \|\| !p\.bot \|\| quiz\.answered\.has\(id\)\) continue;/.test(rooms) && /this\.offerCards\(p, idx === quiz\.q\.correctIndex, now\);/.test(rooms));
    check('#11b client: quiz:result stores nextQuizAt, the HUD countdown shows only once the cards are gone (right after the pick) and never during the question',
      /nextQuizAt: typeof p\.nextQuizAt === 'number' \? toLocal\(p\.nextQuizAt\) : s\.nextQuizAt,/.test(store) && /nextQuizSec !== null && !quiz && !cards && racing && !result && !finished/.test(hud) && /const cards = useStore\(\(s\) => s\.cards\);/.test(hud));
  }

// ---- Request #12: ranking 100 % race order + no mid-race freezes (pools, caps, pre-warm) ----
{
  const { readFileSync } = await import('node:fs');
  const { compareRankings } = await import('../../shared/ranking.ts');
  const C = await import('../../shared/constants.ts');
  const rooms = readFileSync(new URL('../src/rooms.ts', import.meta.url), 'utf8');
  const hud = readFileSync(new URL('../../client/src/components/HUD.tsx', import.meta.url), 'utf8');
  const store = readFileSync(new URL('../../client/src/store.ts', import.meta.url), 'utf8');
  const combat = readFileSync(new URL('../../client/src/three/Combat.tsx', import.meta.url), 'utf8');
  const meteors = readFileSync(new URL('../../client/src/three/Meteors.tsx', import.meta.url), 'utf8');
  const biomes = readFileSync(new URL('../../client/src/three/Biomes3D.tsx', import.meta.url), 'utf8');
  const effects = readFileSync(new URL('../../client/src/three/Effects.tsx', import.meta.url), 'utf8');
  const portals = readFileSync(new URL('../../client/src/three/Portals.tsx', import.meta.url), 'utf8');
  const particles = readFileSync(new URL('../../client/src/three/particles.tsx', import.meta.url), 'utf8');
  const scene = readFileSync(new URL('../../client/src/three/RiverScene.tsx', import.meta.url), 'utf8');
  const simTsx = readFileSync(new URL('../../client/src/three/Sim.tsx', import.meta.url), 'utf8');
  const simTs = readFileSync(new URL('../../client/src/sim.ts', import.meta.url), 'utf8');
  const sfx = readFileSync(new URL('../../client/src/lib/sfx.ts', import.meta.url), 'utf8');
  const tailwind = readFileSync(new URL('../../client/tailwind.config.js', import.meta.url), 'utf8');
  const css = readFileSync(new URL('../../client/src/index.css', import.meta.url), 'utf8');

  // ---- ranking: pure race order, quiz score is display-only ----
  const early = { finished: true, finishMs: 61_000, progress: 1, correct: 1 }; // fewer correct answers
  const late = { finished: true, finishMs: 75_000, progress: 1, correct: 5 }; // more correct answers, slower
  check('#12 comparator: finished racers first; among finished strictly ascending finishMs — the correct-answer count never matters',
    compareRankings(early, late) < 0 && compareRankings(late, early) > 0 && compareRankings({ ...early, correct: 0 }, { ...late, correct: 99 }) < 0);
  check('#12 comparator: exact same finishMs → server crossing order breaks the tie; unfinished → strictly descending progress, below every finisher',
    compareRankings(early, { ...late, finishMs: 61_000 }, 1, 2) < 0 && compareRankings({ ...late, finishMs: 61_000 }, early, 2, 1) > 0
    && compareRankings({ finished: false, finishMs: 0, progress: 0.99, correct: 9 }, late) > 0 && compareRankings({ finished: false, finishMs: 0, progress: 0.9 }, { finished: false, finishMs: 0, progress: 0.95, correct: 0 }) > 0);
  check('#12 server: buildRankings sorts with the shared comparator (finishMs + crossing order), never by correct answers',
    /import \{ compareRankings \} from '\.\.\/\.\.\/shared\/ranking';/.test(rooms) && /list\.sort\(\(a, b\) => compareRankings\(a, b, finishOrder\.get\(a\.id\) \?\? 0, finishOrder\.get\(b\.id\) \?\? 0\)\);/.test(rooms)
    && /finishOrder\.set\(p\.id, p\.place\);/.test(rooms) && /finishMs: p\.finishMs,/.test(rooms) && !/return b\.correct - a\.correct/.test(rooms));
  check('#12 client: live "Hạng X/Y" standings use the SAME comparator via finishMsById (store records every finish time)',
    // (#14: the comparator moved into client/src/lib/standings.ts, shared by the HUD track / rank pill / leaderboard / spectator target)
    (() => { const standingsSrc = read('../../client/src/lib/standings.ts'); return     /import \{ compareRankings \} from '@shared\/ranking';/.test(standingsSrc) && /finishMs: finishMsById\[p\.id\] \?\? 0/.test(standingsSrc) && /const finishMsById = \{ \.\.\.s\.finishMsById, \[p\.playerId\]: p\.finishMs \};\s*if \(p\.playerId !== s\.myId\) \{/.test(store) && /finishedIds\.indexOf\(a\.id\),\s*finishedIds\.indexOf\(b\.id\)/.test(standingsSrc) && /computeStandings\(payload\.players, states, gone, finishedIds, finishMsById\)/.test(hud); })());

  // ---- FX budget: hard caps ----
  check('#12 caps: ≤ 36 live particles scene-wide, 6–8 per burst, pools of 4 rockets / 4 shockwave rings, ≤ 25 weather particles, ≤ 4 meteors, 80 ms sfx cooldown',
    C.PARTICLE_CAP <= 36 && C.FX_BURST_PARTICLES >= 6 && C.FX_BURST_PARTICLES <= 8 && C.FX_POOL_ROCKETS === 4 && C.FX_POOL_RINGS === 4 && C.WEATHER_PARTICLES <= 25 && C.METEOR_MAX_ACTIVE <= 4 && C.SFX_COOLDOWN_MS === 80
    && C.FX_ROCKET_DROPLETS === C.FX_BURST_PARTICLES && C.FX_SONIC_SPRAY === C.FX_BURST_PARTICLES && C.FX_EGG_FRAGMENTS === C.FX_BURST_PARTICLES,
    `cap ${C.PARTICLE_CAP} · burst ${C.FX_BURST_PARTICLES} · weather ${C.WEATHER_PARTICLES} · meteors ${C.METEOR_MAX_ACTIVE} · sfx ${C.SFX_COOLDOWN_MS} ms`);
  check('#12 every burst emitter uses FX_BURST_PARTICLES (rock chips, mine/meteor burst, portal warp, meteor embers, bump sparks) and the ring buffer is sized by PARTICLE_CAP',
    /const ROCK_CHIPS = FX_BURST_PARTICLES/.test(effects) && /const BURST_N = FX_BURST_PARTICLES/.test(effects) && /const WARP_N = FX_BURST_PARTICLES/.test(portals) && /const EMBER_N = FX_BURST_PARTICLES/.test(meteors)
    && /seeds\(FX_BURST_PARTICLES, 5, 1\.5, 4, 2, 5\)/.test(combat) && /const N = PARTICLE_CAP;/.test(particles));
  check('#12 explosion = 1 expanding shockwave ring + ≤ 8 particles: Combat blast pool is a flat ring on module-level shared geometry (no dome / inner core), rockets pool = 4, every pool pre-mounted hidden',
    /const BLAST_RING_GEO = \(\(\) => \{/.test(combat) && /geometry=\{BLAST_RING_GEO\}/.test(combat) && /material=\{BLAST_RING_MATS\[i\]\}/.test(combat) && !/blastDomes|blastInners|sphereGeometry args=\{\[1, 18, 12/.test(combat)
    && /const ROCKET_POOL = FX_POOL_ROCKETS/.test(combat) && /const BLAST_POOL = FX_POOL_RINGS/.test(combat) && (combat.match(/visible=\{false\}/g) ?? []).length >= 6 && !/\? \(\s*<group|\? <mesh/.test(combat));
  check('#12 meteors: fixed pool of METEOR_MAX_ACTIVE kits with module-level shared geometries, kits assigned to live sites in useFrame (no per-site mount)',
    /const POOL = METEOR_MAX_ACTIVE/.test(meteors) && /Array\.from\(\{ length: POOL \}/.test(meteors) && !/sites\.map/.test(meteors) && /const RING_GEO = \(\(\) => \{/.test(meteors) && /const ROCK_GEO = new THREE\.IcosahedronGeometry/.test(meteors) && /g\.visible = false;\s*kitSite\.current\[i\] = -1;/.test(meteors));
  check('#12 weather: ONE pre-mounted Points of WEATHER_PARTICLES with shared geometry + material (no per-kind 420/700/260 clouds, no React state), hidden outside the weather zones',
    /const N = WEATHER_PARTICLES/.test(biomes) && /geometry=\{WEATHER_GEO\} material=\{WEATHER_MAT\} visible=\{false\}/.test(biomes) && (biomes.match(/<points/g) ?? []).length === 1 && !/sand: 420|snow: 700|ember: 260|COUNTS/.test(biomes) && /pts\.visible = false;/.test(biomes));
  check('#12 no CSS filter / blur / hue-rotate flashes: warp-flash & rocket-flash are opacity-only, ScreenFlashes has no React interval, the sandstorm veil is static',
    !/filter:|hue-rotate|blur\(/.test(tailwind.slice(tailwind.indexOf("'rocket-flash'"), tailwind.indexOf("'impact-pop'"))) && /'warp-flash': \{ '0%': \{ opacity: '1' \}, '100%': \{ opacity: '0' \} \}/.test(tailwind)
    && !/setInterval|useState/.test(hud.slice(hud.indexOf('function ScreenFlashes'), hud.indexOf('const PORTAL_COLORS_FLASH'))) && /Request #12 — no React ticker/.test(hud) && !/animation: sand-drift|@keyframes sand-drift/.test(css));
  check('#12 sfx: one lazily created AudioContext + an 80 ms per-sound cooldown gate at the top of every public method',
    /private gate\(key: string\): boolean/.test(sfx) && /now - prev < SFX_COOLDOWN_MS/.test(sfx) && (sfx.match(/if \(!this\.gate\('[a-zA-Z]+'\)\) return;/g) ?? []).length >= 25 && (sfx.match(/new Ctor\(\)/g) ?? []).length === 1);
  check('#12 shaders pre-warmed once at load: gl.compile(scene, camera) in <Precompile /> mounted last in RiverScene, cost logged on sim.shadersCompiledMs',
    /gl\.compile\(scene, camera\);/.test(scene) && /function Precompile\(\)/.test(scene) && scene.indexOf('<Precompile />') > scene.indexOf('<CameraRig />') && /shadersCompiledMs: 0/.test(simTs));
  check('#12 camera: explosions give a small nudge, not a shake (rocket 0.5, mine 0.5 / 300 ms, meteor 0.6 / 400 ms)',
    C.FX_ROCKET_SHAKE === 0.5 && /sim\.shakeAmp = 0\.5; \/\/ Request #12/.test(simTsx) && /sim\.shakeUntil = now \+ 300;/.test(simTsx) && /sim\.shakeAmp = 0\.6; \/\/ Request #12/.test(simTsx) && /sim\.shakeUntil = now \+ 400;/.test(simTsx));
}

// ---- Request #13: zero-freeze rocket firing (no dynamic lights, static rocket assets, dt clamp, audio budget) ----
{
  const { readFileSync } = await import('node:fs');
  const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
  const combat = read('../../client/src/three/Combat.tsx');
  const simTsx = read('../../client/src/three/Sim.tsx');
  const sfx = read('../../client/src/lib/sfx.ts');
  const socketTs = read('../../client/src/socket.ts');
  const storeTs = read('../../client/src/store.ts');
  const riverScene = read('../../client/src/three/RiverScene.tsx');
  const raceFiles = ['Biomes3D', 'Buoys', 'CameraRig', 'Combat', 'Duck', 'Effects', 'Environment', 'FollowLight', 'Gates', 'Meteors', 'NameTag', 'NewObstacles', 'Obstacles', 'Portals', 'RemoteDuck', 'RiverScene', 'Sim', 'Water', 'particles'].map((n) => read(`../../client/src/three/${n}.tsx`));
  const fireBody = sfx.slice(sfx.indexOf('  fire() {'), sfx.indexOf('  rocketBlast() {'));
  check('#13 no dynamic lights in the race scene: no <pointLight>/<spotLight>/PointLight/SpotLight in any three/*.tsx (a light-count change recompiles every shader = multi-second stall)',
    raceFiles.every((src) => !/<pointLight|<spotLight|new THREE\.PointLight|new THREE\.SpotLight|new PointLight\(/.test(src)));
  check('#13 rocket assets are static module-level constants shared by the whole pool (capsule / cone / box / sphere + 4 materials + trail buffers), nothing is built on spawn or inside useFrame',
    /const ROCKET_CORE_GEO = new THREE\.CapsuleGeometry\(FX_ROCKET_WARHEAD_R, 0\.9, 4, 12\);/.test(combat) && /const ROCKET_NOSE_GEO = new THREE\.ConeGeometry\(FX_ROCKET_WARHEAD_R, 0\.6, 12\);/.test(combat) && /const ROCKET_FIN_GEO = new THREE\.BoxGeometry\(0\.08, 0\.4, 0\.42\);/.test(combat)
    && /const ROCKET_GLOW_GEO = new THREE\.SphereGeometry\(FX_ROCKET_WARHEAD_R \* 1\.9, 14, 12\);/.test(combat) && /const TRAIL_GEOS = Array\.from\(\{ length: FX_POOL_ROCKETS \}, \(\) => makePointsGeometry\(TRAIL_N \* 2\)\);/.test(combat) && /const TRAIL_MAT = new THREE\.PointsMaterial/.test(combat)
    && !/<capsuleGeometry|<coneGeometry args=\{\[FX_ROCKET|new THREE\.CanvasTexture|new THREE\.TubeGeometry/.test(combat) && (combat.match(/new THREE\.BufferGeometry\(\)/g) ?? []).length === 1 && combat.indexOf('function makePointsGeometry') < combat.indexOf('const TRAIL_GEOS'));
  check('#13 Combat frame loop: dt = min(rawDt, 0.05), bounded heading wrap (no while), performance.now() only (no Date.now()), body wrapped in try/catch so a throw never aborts the Sim / camera subscribers',
    /const dt = Math\.min\(rawDt, 0\.05\);/.test(combat) && !/while \(/.test(combat) && !/Date\.now\(/.test(combat) && /const diff = \(\(\(\(desired - heading \+ Math\.PI\) % TAU\) \+ TAU\) % TAU\) - Math\.PI;/.test(combat)
    && /useFrame\(\(state, rawDt\) => \{\s*try \{\s*frameFn\(state, rawDt\);\s*\} catch \(e\) \{\s*if \(!fxErrorLogged\)/.test(combat) && /const frameFn = \(state: Parameters<Parameters<typeof useFrame>\[0\]>\[0\], rawDt: number\) => \{/.test(combat) && !/setState\(/.test(combat));
  check('#13 every dt-integrating useFrame in the race scene clamps at 50 ms (no Math.min(rawDt, 0.1) left) and nothing in the race scene / sfx / store reads the wall clock (Date.now) — one monotonic clock (performance.now / clock.elapsedTime)',
    raceFiles.every((src) => !/Math\.min\(rawDt, 0\.1\)/.test(src)) && raceFiles.every((src) => !/Date\.now\(/.test(src)) && !/Date\.now\(/.test(sfx) && !/Date\.now\(/.test(storeTs));
  check('#13 shader first-use resolved at load (the real multi-second stall): <Precompile /> renders the whole graph once with every object visible + un-culled after gl.compile (gl.render + gl.clear, flags restored in finally) — three.js links programs lazily on first use, so the first blast ring / BÙM! sprite / stun stars otherwise paid the link on the main thread mid-race',
    /gl\.compile\(scene, camera\);/.test(riverScene) && /gl\.compile\(scene, camera\);\s*scene\.traverse\(\(o\) => \{\s*if \(!o\.visible\) \{\s*flippedVisible\.push\(o\);\s*o\.visible = true;\s*\}/.test(riverScene)
    && /r\.frustumCulled = false;/.test(riverScene) && /gl\.render\(scene, camera\);\s*gl\.clear\(true, true, true\);\s*\} finally \{\s*for \(const o of flippedCull\) o\.frustumCulled = true;\s*for \(const o of flippedVisible\) o\.visible = false;/.test(riverScene)
    && riverScene.indexOf('<Precompile />') > riverScene.indexOf('<CameraRig />'));
  check('#13 Sim: dt = min(rawDt, 0.05), fire is edge-triggered once per press and never awaited inside the frame loop',
    /const dt = Math\.min\(rawDt, 0\.05\);/.test(simTsx) && /if \(input\.fire\) \{\s*input\.fire = false;\s*if \(s\.weapon && !sim\.finished\) void fireWeapon\(\);/.test(simTsx) && /!e\.repeat\) input\.fire = true;/.test(read('../../client/src/hooks/useKeyboard.ts')));
  check('#13 launch path: fireWeapon clears the weapon, plays fire(), notes the launch (muzzle flash + kick) synchronously, then awaits the server ack; combat:spawn only sets store state (no Three work)',
    /s\.clearWeapon\(\);\s*sfx\.fire\(\);\s*if \(kind === 'rocket'\) s\.noteRocketLaunch\(\);[\s\S]*const res = await api\.fire\(kind\);/.test(socketTs) && /set\(\(s\) => \(\{ launches: \[\.\.\.s\.launches\.slice\(-5\),/.test(storeTs));
  check('#13 sfx: ONE pre-generated 1 s noise buffer (the only createBuffer call, made when the AudioContext is), fire() = 1 noise slice + ≤ 2 oscillators, rocketBlast() ≤ 1 oscillator, every node disconnects onended',
    /private noiseBuf: AudioBuffer \| null = null;/.test(sfx) && (sfx.match(/createBuffer\(/g) ?? []).length === 1 && /function makeNoiseBuffer\(ctx: AudioContext\): AudioBuffer/.test(sfx) && /this\.noiseBuf = makeNoiseBuffer\(this\.ctx\);/.test(sfx)
    && (fireBody.match(/this\.tone\(/g) ?? []).length <= 2 && (fireBody.match(/this\.noise\(/g) ?? []).length === 1 && /src\.start\(t0, offset, dur\);/.test(sfx) && (sfx.match(/onended = \(\) =>/g) ?? []).length === 2
    && (sfx.slice(sfx.indexOf('  rocketBlast() {'), sfx.indexOf('  bump(')).match(/this\.tone\(|this\.sub\(/g) ?? []).length <= 1);
}

// ---- Request #14: host / admin spectator mode, clickable live leaderboard, "Kết thúc sớm" ----
{
  const { readFileSync } = await import('node:fs');
  const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
  const types = read('../../shared/types.ts');
  const rooms = read('../src/rooms.ts');
  const handlers = read('../src/handlers.ts');
  const store = read('../../client/src/store.ts');
  const simTs = read('../../client/src/sim.ts');
  const simTsx = read('../../client/src/three/Sim.tsx');
  const river = read('../../client/src/three/RiverScene.tsx');
  const hud = read('../../client/src/components/HUD.tsx');
  const lobby = read('../../client/src/components/Lobby.tsx');
  const standings = read('../../client/src/lib/standings.ts');
  const socketTs = read('../../client/src/socket.ts');
  check('#14 protocol: PlayerInfo.isSpectator + PlayerState.offline in shared types, MatchEndReason gains forceEnd',
    /isSpectator: boolean;/.test(types) && /offline\?: boolean;/.test(types) && /'finish' \| 'timeout' \| 'forceEnd'/.test(types));
  check('#14 server: the room creator is a spectator (room:create → addHuman(…, true)); racers = activePlayers minus spectators → lanes / participants / MIN & MAX / addBot cap; spectators still join the match room so they get start, snapshots and end',
    /room\.addHuman\(socket\.id, p, true\)/.test(handlers) && /get racers\(\): Player\[\] \{\s*return this\.activePlayers\.filter\(\(p\) => !p\.isSpectator\);/.test(rooms) && /const players = this\.racers;/.test(rooms)
    && /if \(this\.racers\.length >= MAX_PLAYERS\) return null;/.test(rooms) && /participants: new Set\(players\.map\(\(p\) => p\.id\)\),/.test(rooms) && /for \(const p of this\.activePlayers\) if \(!p\.isBot && p\.socketId\) this\.io\.in\(p\.socketId\)\.socketsJoin\(this\.matchRoom\);/.test(rooms) && /isSpectator: p\.isSpectator,/.test(rooms));
  check('#14 server: quiz:question goes to racer sockets only (spectators never), snapshots flag disconnected humans (offline), a spectator resumes into the match room without a spot and without a quiz popup',
    /p\.connected && !p\.isSpectator\) this\.io\.to\(p\.socketId\)\.emit\('quiz:question', payload\);/.test(rooms) && /\.\.\.\(p\.isBot \|\| p\.connected \? \{\} : \{ offline: true \}\),/.test(rooms)
    && /if \(!isRacer && !p\.isSpectator\) return null;/.test(rooms) && /resume: isRacer \? \{ x: p\.x, progress: p\.progress \} : undefined,/.test(rooms) && /if \(quiz && !player\.isSpectator\) socket\.emit\('quiz:question', quiz\);/.test(handlers));
  check('#14 server: match:forceEnd is host-only + racing-only and ends with reason forceEnd through the shared race-order rankings; room:setSpectating is lobby-only and per-player',
    /if \(playerId !== this\.hostId\) return \{ ok: false, error: 'Chỉ chủ phòng mới có thể kết thúc trận đấu sớm\.' \};\s*this\.endMatch\('forceEnd'\);/.test(rooms) && /if \(this\.status !== 'racing' \|\| !this\.match\) return \{ ok: false, error: 'Không có trận đấu đang diễn ra\.' \};/.test(rooms)
    && /socket\.on\('match:forceEnd', \(cb: unknown\) => \{[\s\S]*room\.forceEnd\(p\.id\)/.test(handlers) && /if \(this\.status !== 'lobby'\) return \{ ok: false, error: 'Không thể đổi khi trận đấu đang diễn ra\.'/.test(rooms) && /socket\.on\('room:setSpectating', \(payload: unknown, cb: unknown\) => \{[\s\S]*room\.setSpectating\(p\.id, spectate\)/.test(handlers)
    && /compareRankings\(a, b, finishOrder\.get\(a\.id\) \?\? 0, finishOrder\.get\(b\.id\) \?\? 0\)/.test(rooms));
  check('#14 client store: setMatch enters spectator mode when this player has no duck (startSpectatorSim + leader target), snapshots / player:left move off an offline or gone target, every finisher is recorded (not only me), cycle / click / toggle actions exist',
    /startSpectatorSim\(payload\.halfWidth, payload\.trackLength, payload\.seed, countdownEndsAt\);/.test(store) && /isSpectator: !me,\s*spectatingId: me \? null : pickSpectateTarget\(payload\.players, \{\}, \[\], \[\], \{\}\),/.test(store)
    && /states\[s\.spectatingId\]\?\.offline/.test(store) && /if \(s\.isSpectator && s\.spectatingId === id && s\.match\) \{\s*return \{ gone, spectatingId: pickSpectateTarget\(/.test(store)
    && /const finishedIds = \[\.\.\.new Set\(\[\.\.\.s\.finishedIds, p\.playerId\]\)\];\s*const finishMsById = \{ \.\.\.s\.finishMsById, \[p\.playerId\]: p\.finishMs \};\s*if \(p\.playerId !== s\.myId\) \{/.test(store)
    && /setSpectating: \(id\) => \{[\s\S]*sim\.spectateSnap = true;/.test(store) && /cycleSpectate: \(dir\) =>/.test(store) && /toggleLeaderboard: \(\) =>/.test(store));
  check('#14 client frame loop: sim.spectator → spectatorFrame drives sim.x/z/progress/speed from the watched duck (culling, biomes, weather and camera all read sim), snaps on a switch or > 12 m gap, never setState inside useFrame; RiverScene renders no LocalDuck and every racer as a RemoteDuck for a spectator',
    /spectator: false,/.test(simTs) && /sim\.spectator = true;/.test(simTs) && /if \(sim\.spectator\) \{\s*spectatorFrame\(s, dt, now\);\s*return;\s*\}/.test(simTsx)
    && /const k = sim\.spectateSnap \|\| Math\.abs\(tz - sim\.z\) > 12 \? 1 : 1 - Math\.exp\(-dt \* 12\);/.test(simTsx) && /sim\.z = -sim\.progress \* L;/.test(simTsx) && /setTimeout\(\(\) => useStore\.getState\(\)\.setSpectating\(next\), 0\);/.test(simTsx) && !/setState\(/.test(simTsx)
    && /\{me && <LocalDuck player=\{me\} \/>\}/.test(river) && /\.filter\(\(p\) => \(me \? p\.id !== myId : true\) && !gone\.includes\(p\.id\)\)/.test(river) && /if \(!me && !isSpectator\) return null;/.test(river));
  check('#14 HUD: live leaderboard (collapsible, click-to-spectate, rank · colour · name · shield/stun/slow/weapon icons · % or "Đã về đích"), "Đang theo dõi … Hạng #N" banner with ◀ Trước / Tiếp ▶, host-only 2-step "Kết thúc sớm" (3 s), player-only overlays hidden for the spectator; one shared race-order standings helper feeds HUD + store',
    /function Leaderboard\(/.test(hud) && /function SpectatorBar\(/.test(hud) && /function ForceEndButton\(/.test(hud) && /Đang theo dõi:/.test(hud) && /◀ Trước/.test(hud) && /Tiếp ▶/.test(hud) && /Xác nhận kết thúc\?/.test(hud) && /setTimeout\(\(\) => setArmed\(false\), 3000\);/.test(hud)
    && /\{isHost && racing && !result && <ForceEndButton \/>\}/.test(hud) && /\{isSpectator && !result && \([\s\S]*<Leaderboard [\s\S]*<SpectatorBar /.test(hud) && /Đã về đích/.test(hud) && /st\?\.weapon === 'rocket' \? <span title="Tên Lửa Nước">🚀/.test(hud)
    && /\{!isSpectator && <CardPick \/>\}/.test(hud) && /\{!isSpectator && \([\s\S]*<StatusBadge badge=\{buffBadge/.test(hud) && /computeStandings\(payload\.players, states, gone, finishedIds, finishMsById\)/.test(hud)
    && /export function computeStandings\(/.test(standings) && /export function pickSpectateTarget\(/.test(standings) && /compareRankings\(a, b, finishedIds\.indexOf\(a\.id\), finishedIds\.indexOf\(b\.id\)\)/.test(standings));
  check('#14 lobby + api: host toggle "Chủ phòng tham gia đua" (TẮT = spectate by default → api.setSpectating), racer/spectator counts exclude spectators from the 30 cap and MIN_PLAYERS, 👁 Quan sát badge; socket api exposes setSpectating / forceEnd and drops quiz popups for a spectator',
    /🦆 Chủ phòng tham gia đua/.test(lobby) && /api\.setSpectating\(!iAmSpectator\)/.test(lobby) && /const racers = players\.filter\(\(p\) => !p\.isSpectator\);\s*const total = racers\.length;/.test(lobby) && /👁 Quan sát/.test(lobby)
    && /setSpectating: \(spectate: boolean\) => emitAck<boolean>\('room:setSpectating', \{ spectate \}\),/.test(socketTs) && /forceEnd: \(\) => emitAck\('match:forceEnd'\),/.test(socketTs) && /if \(S\(\)\.isSpectator\) return; \/\/ Request #14/.test(socketTs));
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} layout checks passed`);
process.exit(process.exitCode ?? 0);
