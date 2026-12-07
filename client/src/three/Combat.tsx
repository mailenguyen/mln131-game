import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { Sprite, SpriteMaterial } from 'three';
import {
  BUMP_FX_MS,
  EGG_RADIUS,
  FX_EGG_BURST_MS,
  FX_EGG_COLORS,
  FX_EGG_FRAGMENTS,
  FX_IMPACT_LABEL_MS,
  FX_ROCKET_BLAST_MS,
  FX_ROCKET_BLAST_R,
  FX_BURST_PARTICLES,
  FX_POOL_RINGS,
  FX_POOL_ROCKETS,
  FX_ROCKET_DROPLETS,
  FX_ROCKET_MUZZLE_MS,
  FX_ROCKET_TRAIL_LEN,
  FX_ROCKET_TRAIL_N,
  FX_ROCKET_WARHEAD_R,
  FX_SONIC_RING_MS,
  FX_SONIC_RING_STAGGER_MS,
  FX_SONIC_RINGS,
  FX_SONIC_SPRAY,
  ROCKET_SPEED,
  ROCKET_TURN_RATE,
  SONIC_RANGE_M,
} from '@shared/constants';
import { useStore } from '../store';
import { sim } from '../sim';
import { inWindow } from './window';
import { impactTexture } from './labels';
import { emitParticle } from './particles';

/**
 * Combat visuals — everything here mirrors the server-authoritative state (purely cosmetic):
 *  - Tên Lửa Nước (Request #8 / #10): bigger glowing warhead, dense twin-spiral cyan/white water-jet
 *    trail, muzzle flash on launch; on impact a multi-layered explosion: expanding translucent water
 *    shockwave dome, radial droplets, a bold floating "BÙM!" billboard (+ HUD cyan flash and camera
 *    shake, driven from the store).
 *  - Súng Sóng Âm (#9 / #10): 3 staggered high-contrast concentric rings + rising water spray across
 *    the full 10 m radius; the shooter gets a recoil shake, victims a white flash (store).
 *  - Thả Trứng Gai: spiky eggs float where the server dropped them; a fiery crimson/amber burst with
 *    flying spiky shell fragments when an opponent trips one.
 *  - Đẩy Nhau: sparks + splash + a transient "BUMP!" billboard at the contact point.
 *
 * Request #11 performance rules honoured here:
 *  - NO `<Html>`: "BUMP!" / "BUMP!!" / "BÙM!" are pooled `THREE.Sprite` billboards with canvas textures
 *    that are drawn once and cached (labels.ts).
 *  - All burst particles (droplets, spray, fragments, sparks) are emitted ONCE per event into the single
 *    global particle ring (`particles.tsx`, cap 100, drop-oldest) — no per-pool point clouds.
 *  - The frame loop allocates nothing: no `filter`/`slice`/`Object.values`/`new Set`, only ref mutation.
 */

const ROCKET_POOL = FX_POOL_ROCKETS; // Request #12: fixed pre-mounted pool (4)
const EGG_POOL = 8;
const BUMP_POOL = 4;
const BLAST_POOL = FX_POOL_RINGS; // Request #12: rocket explosions = 1 expanding shockwave ring + label
const SONIC_POOL = 3; // sonic blasts (3 rings each)
const EGG_BURST_POOL = 4;
const LAUNCH_POOL = 3; // muzzle flashes
const RINGS_PER_SONIC = FX_SONIC_RINGS;
const LABEL_ASPECT = 512 / 192; // impactTexture canvas
const TAU = Math.PI * 2;

/** deterministic per-particle seeds so an explosion looks the same for every observer */
function seeds(n: number, salt: number, speedMin: number, speedMax: number, upMin: number, upMax: number) {
  const out: { vx: number; vy: number; vz: number; c: number }[] = [];
  let h = (salt * 2654435761) >>> 0;
  const rnd = () => {
    h ^= h << 13; h >>>= 0; h ^= h >>> 17; h ^= h << 5; h >>>= 0;
    return h / 4294967296;
  };
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + rnd() * 0.7;
    const sp = speedMin + rnd() * (speedMax - speedMin);
    out.push({ vx: Math.cos(a) * sp, vy: upMin + rnd() * (upMax - upMin), vz: Math.sin(a) * sp, c: i % 3 });
  }
  return out;
}

function makePointsGeometry(n: number) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  return g;
}

/** droplet palette per slot (cyan / white / pale-blue) */
const ROCKET_DROP_COLS = [new THREE.Color('#7DF9FF'), new THREE.Color('#FFFFFF'), new THREE.Color('#BFEFFF')];
const EGG_FRAG_COLS = [new THREE.Color(FX_EGG_COLORS.fire), new THREE.Color(FX_EGG_COLORS.amber), new THREE.Color(FX_EGG_COLORS.shell)];
const SPRAY_COLS = [new THREE.Color('#FFFFFF'), new THREE.Color('#BAE6FD'), new THREE.Color('#67E8F9')];
const BUMP_COL = new THREE.Color('#FFF4C2');
/** Request #12: the rocket/mine shockwave ring — one shared flat ring geometry, one material per pooled ring */
const BLAST_RING_GEO = (() => {
  const g = new THREE.RingGeometry(0.8, 1, 56);
  g.rotateX(-Math.PI / 2);
  return g;
})();
const BLAST_RING_MATS = Array.from({ length: FX_POOL_RINGS }, () =>
  new THREE.MeshBasicMaterial({ color: '#7DD3FC', transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }),
);
/**
 * Request #13 — the rocket model is built from STATIC module-level geometries + ONE shared material per part,
 * created once at load and shared by the whole pool (never on spawn, never inside useFrame). No light of any
 * kind is attached to a projectile or an explosion: adding / toggling a PointLight mid-race changes the scene's
 * light count and forces Three.js to recompile every material program (a multi-second WebGL stall), so the
 * glow is a bright emissive core + an additive MeshBasicMaterial halo instead.
 */
const ROCKET_CORE_GEO = new THREE.CapsuleGeometry(FX_ROCKET_WARHEAD_R, 0.9, 4, 12);
const ROCKET_NOSE_GEO = new THREE.ConeGeometry(FX_ROCKET_WARHEAD_R, 0.6, 12);
const ROCKET_FIN_GEO = new THREE.BoxGeometry(0.08, 0.4, 0.42);
const ROCKET_GLOW_GEO = new THREE.SphereGeometry(FX_ROCKET_WARHEAD_R * 1.9, 14, 12);
const ROCKET_CORE_MAT = new THREE.MeshStandardMaterial({ color: '#E8F6FF', emissive: '#4FC3FF', emissiveIntensity: 1.1, roughness: 0.25 });
const ROCKET_NOSE_MAT = new THREE.MeshStandardMaterial({ color: '#FFFFFF', emissive: '#9BE8FF', emissiveIntensity: 1.4 });
const ROCKET_FIN_MAT = new THREE.MeshStandardMaterial({ color: '#2DD4BF', emissive: '#22D3EE', emissiveIntensity: 0.7 });
const ROCKET_GLOW_MAT = new THREE.MeshBasicMaterial({ color: '#7DD3FC', transparent: true, opacity: 0.35, depthWrite: false, toneMapped: false, blending: THREE.AdditiveBlending });
/** twin-spiral trail: one pre-allocated position/color buffer per pooled rocket (module level, colored once) */
const TRAIL_N = FX_ROCKET_TRAIL_N;
const TRAIL_GEOS = Array.from({ length: FX_POOL_ROCKETS }, () => makePointsGeometry(TRAIL_N * 2));
const TRAIL_MAT = new THREE.PointsMaterial({ size: 0.3, vertexColors: true, transparent: true, opacity: 0.95, depthWrite: false, sizeAttenuation: true, toneMapped: false, blending: THREE.AdditiveBlending });
for (const tg of TRAIL_GEOS) {
  const col = tg.attributes.color as THREE.BufferAttribute;
  for (let i = 0; i < TRAIL_N * 2; i++) {
    const c = i < TRAIL_N ? ROCKET_DROP_COLS[0] : ROCKET_DROP_COLS[1]; // spiral 0 = cyan, spiral 1 = white
    col.setXYZ(i, c.r, c.g, c.b);
  }
  col.needsUpdate = true;
}
/** Request #13: an FX frame error is logged once and swallowed — it must never abort the other useFrame subscribers */
let fxErrorLogged = false;

/** emit-once bookkeeping for a store burst array (entries are appended with performance.now() stamps) */
interface Seen {
  at: number;
}
function forEachNew<T extends { at: number }>(arr: T[], seen: Seen, fn: (e: T) => void) {
  let maxAt = seen.at;
  for (let i = 0; i < arr.length; i++) if (arr[i].at > maxAt) maxAt = arr[i].at;
  if (maxAt === seen.at) return;
  for (let i = 0; i < arr.length; i++) if (arr[i].at > seen.at) fn(arr[i]);
  seen.at = maxAt;
}

export function Combat() {
  const rocketRefs = useRef<(THREE.Group | null)[]>([]);
  const eggRefs = useRef<(THREE.Group | null)[]>([]);
  /** parent group of each bump (sparks + label) — positioned at the contact point */
  const bumpGroups = useRef<(THREE.Group | null)[]>([]);
  const bumpLabels = useRef<(Sprite | null)[]>([]);
  const headings = useRef<Map<number, number>>(new Map());
  const rocketSeen = useRef<Map<number, number>>(new Map()); // projectile id → frame stamp (purge stale headings)
  /**
   * Request #12 bug fix — rocket parts (core / glow / trail) resolved ONCE per pooled slot by NAME.
   * The old child-index lookup (children[0] / [3] / [4]) predated the <RocketModel /> extraction and hit
   * the model GROUP, so `core.material` was undefined → a TypeError thrown inside useFrame on EVERY frame a
   * rocket was in flight, aborting the remaining frame subscribers (Sim, camera, …) = a visible stutter.
   */
  const rocketParts = useRef<({ trail?: THREE.Points } | undefined)[]>([]);
  // rocket explosions
  const blastGroups = useRef<(THREE.Group | null)[]>([]);
  const blastRings = useRef<(THREE.Mesh | null)[]>([]);
  const blastLabels = useRef<(Sprite | null)[]>([]);
  // sonic blasts: rings[blast][ring]
  const sonicGroups = useRef<(THREE.Group | null)[]>([]);
  const sonicRings = useRef<(THREE.Mesh | null)[][]>([]);
  // egg bursts
  const eggBurstGroups = useRef<(THREE.Group | null)[]>([]);
  const eggBurstCores = useRef<(THREE.Mesh | null)[]>([]);
  // muzzle flashes
  const launchGroups = useRef<(THREE.Group | null)[]>([]);
  // emit-once stamps
  const seenBlasts = useRef<Seen>({ at: 0 });
  const seenSonics = useRef<Seen>({ at: 0 });
  const seenEggs = useRef<Seen>({ at: 0 });
  const seenBumps = useRef<Seen>({ at: 0 });
  const frame = useRef(0);

  const blastSeeds = useMemo(() => seeds(FX_ROCKET_DROPLETS, 7, 5.5, 11, 3, 9), []);
  const spraySeeds = useMemo(() => seeds(FX_SONIC_SPRAY, 11, 1.2, 3.2, 4, 8.5), []);
  const fragSeeds = useMemo(() => seeds(FX_EGG_FRAGMENTS, 23, 3, 6.5, 3, 7), []);
  const bumpSeeds = useMemo(() => seeds(FX_BURST_PARTICLES, 5, 1.5, 4, 2, 5), []); // Request #12: 26 → 8 sparks

  // ---- cached label textures / materials (pooled sprites, no DOM) ----
  const labelMats = useMemo(
    () => ({
      bum: Array.from({ length: BLAST_POOL }, () => new THREE.SpriteMaterial({ map: impactTexture('BÙM!', 'rgba(125,211,252,0.9)'), transparent: true, depthTest: false, depthWrite: false, sizeAttenuation: false, toneMapped: false, opacity: 0 })),
      bump: Array.from({ length: BUMP_POOL }, () => new THREE.SpriteMaterial({ map: impactTexture('BUMP!'), transparent: true, depthTest: false, depthWrite: false, sizeAttenuation: false, toneMapped: false, opacity: 0 })),
      bumpHeavy: impactTexture('BUMP!!', 'rgba(253,230,138,0.9)'),
      bumpNormal: impactTexture('BUMP!'),
    }),
    [],
  );

  // twin-spiral rocket trail buffers / material live at module level (Request #13: nothing allocated at spawn)
  const trailGeos = TRAIL_GEOS;
  const trailMat = TRAIL_MAT;

  const frameFn = (state: Parameters<Parameters<typeof useFrame>[0]>[0], rawDt: number) => {
    // Request #13: hard 50 ms clamp — one long frame (tab stall, GC, shader compile) can never fling a rocket,
    // spin its homing or stretch the trail; every timestamp below is the monotonic performance.now() clock
    // (never the wall-clock epoch, which can jump with the system time)
    const dt = Math.min(rawDt, 0.05);
    const now = performance.now();
    const s = useStore.getState();
    const L = s.match?.payload.trackLength ?? 1800;
    frame.current++;
    const stamp = frame.current;
    // constant-screen-size sprite scales (sizeAttenuation = false → scale in "world units at depth 1")
    const cam = state.camera as THREE.PerspectiveCamera;
    const pxUnit = Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2) / (state.size.height / 2);

    // ---- rockets: bigger warhead, twin-spiral trail, homing ----
    let ri = 0;
    for (const id in s.projectiles) {
      const pr = s.projectiles[id];
      if (pr.kind !== 'rocket') continue;
      const g = rocketRefs.current[ri];
      const trailGeo = trailGeos[ri];
      ri++;
      rocketSeen.current.set(pr.id, stamp);
      if (!g) continue;
      let parts = rocketParts.current[ri - 1];
      if (!parts) {
        parts = rocketParts.current[ri - 1] = { trail: g.getObjectByName('rocket-trail') as THREE.Points | undefined };
      }
      const trail = parts.trail;
      let heading = headings.current.get(pr.id) ?? (pr.heading ?? 0);
      const target = pr.targetId ? s.states[pr.targetId] : undefined;
      if (target) {
        const tx = target.x;
        const tz = -target.progress * L;
        const desired = Math.atan2(tx - pr.x, -(tz - pr.z));
        // Request #13: bounded wrap into [-π, π] (no while-loop can ever spin here)
        const diff = ((((desired - heading + Math.PI) % TAU) + TAU) % TAU) - Math.PI;
        heading += Math.max(-ROCKET_TURN_RATE * dt, Math.min(ROCKET_TURN_RATE * dt, diff));
      }
      // Request #13: the frame loop OWNS rocket positions — pr.x / pr.z are mutated directly, so the server
      // snapshot handler never has to overwrite a rocket in flight and the trail never jumps back a frame
      headings.current.set(pr.id, heading);
      pr.x += Math.sin(heading) * ROCKET_SPEED * dt;
      pr.z -= Math.cos(heading) * ROCKET_SPEED * dt;
      g.position.set(pr.x, 0.45 + Math.sin(now / 60) * 0.05, pr.z);
      g.rotation.y = heading;
      g.visible = inWindow(pr.z, 40);
      // Request #13: the pooled rockets share ONE material per part → pulse the shared materials once per frame
      if (ri === 1) {
        ROCKET_GLOW_MAT.opacity = 0.32 + Math.sin(now / 40) * 0.14;
        ROCKET_CORE_MAT.emissiveIntensity = 1.1 + Math.sin(now / 30) * 0.3;
      }
      // twin-spiral water-jet trail: two counter-phase helices that fade toward the tail
      if (trail && trailGeo && g.visible) {
        const pos = trailGeo.attributes.position as THREE.BufferAttribute;
        const sx = Math.sin(heading);
        const cz = Math.cos(heading);
        for (let i = 0; i < TRAIL_N * 2; i++) {
          const k = i < TRAIL_N ? 0 : 1;
          const f = (i % TRAIL_N) / (TRAIL_N - 1); // 0 head → 1 tail
          const back = 0.6 + f * FX_ROCKET_TRAIL_LEN;
          const ang = f * Math.PI * 5 + now / 35 + k * Math.PI;
          const rad = 0.12 + f * 0.42;
          // local frame: forward = (sin h, −cos h); right = (cos h, sin h)
          pos.setXYZ(i, pr.x - sx * back + cz * Math.cos(ang) * rad, 0.45 + Math.sin(ang) * rad * 0.6 + f * 0.15, pr.z + cz * back + sx * Math.cos(ang) * rad);
        }
        pos.needsUpdate = true;
        trail.visible = true;
      } else if (trail) {
        trail.visible = false;
      }
    }
    for (let i = ri; i < ROCKET_POOL; i++) {
      const g = rocketRefs.current[i];
      if (g) g.visible = false;
    }
    // purge headings of rockets that are gone (no allocation: iterate the map)
    if (headings.current.size > ri) {
      for (const [id, st] of headings.current) {
        if (rocketSeen.current.get(id) !== stamp) {
          headings.current.delete(id);
          rocketSeen.current.delete(id);
        }
      }
    }

    // ---- eggs ----
    let ei = 0;
    for (const id in s.projectiles) {
      const pr = s.projectiles[id];
      if (pr.kind !== 'egg') continue;
      const g = eggRefs.current[ei++];
      if (!g) continue;
      g.position.set(pr.x, 0.25 + Math.sin(now / 350 + pr.id) * 0.08, pr.z);
      g.rotation.y = now / 900 + pr.id;
      g.visible = inWindow(pr.z, 10);
    }
    for (let i = ei; i < EGG_POOL; i++) {
      const g = eggRefs.current[i];
      if (g) g.visible = false;
    }

    // ---- muzzle flashes (rocket launches) ----
    const launches = s.launches;
    let li = 0;
    for (let i = Math.max(0, launches.length - LAUNCH_POOL); i < launches.length; i++) {
      const l = launches[i];
      if (now - l.at >= FX_ROCKET_MUZZLE_MS) continue;
      const g = launchGroups.current[li++];
      if (!g) continue;
      const k = (now - l.at) / FX_ROCKET_MUZZLE_MS;
      g.visible = inWindow(l.z, 10);
      g.position.set(l.x, 0.5, l.z);
      g.rotation.y = l.heading;
      g.scale.setScalar(0.7 + k * 1.6);
      const m = (g.children[0] as THREE.Mesh | undefined)?.material as THREE.MeshBasicMaterial | undefined;
      if (m) m.opacity = (1 - k) * 0.95; // guarded: a missing part must never throw inside useFrame
    }
    for (let i = li; i < LAUNCH_POOL; i++) {
      const g = launchGroups.current[i];
      if (g) g.visible = false;
    }

    // ---- rocket explosions: emit the droplets once, then animate the shockwave ring + "BÙM!" ----
    forEachNew(s.rocketBlasts, seenBlasts.current, (b) => {
      if (!inWindow(b.z, 60)) return;
      for (let i = 0; i < FX_ROCKET_DROPLETS; i++) {
        const sd = blastSeeds[i];
        const c = ROCKET_DROP_COLS[sd.c];
        emitParticle({ x: b.x, y: 0.3, z: b.z, vx: sd.vx, vy: sd.vy, vz: sd.vz, r: c.r, g: c.g, b: c.b, size: 0.5, life: FX_ROCKET_BLAST_MS / 1000, at: b.at });
      }
    });
    const blasts = s.rocketBlasts;
    let bi = 0;
    for (let i = Math.max(0, blasts.length - BLAST_POOL); i < blasts.length; i++) {
      const b = blasts[i];
      if (now - b.at >= FX_ROCKET_BLAST_MS) continue;
      const grp = blastGroups.current[bi];
      const ring = blastRings.current[bi];
      const label = blastLabels.current[bi];
      bi++;
      if (!grp) continue;
      const age = now - b.at;
      const k = Math.min(1, age / FX_ROCKET_BLAST_MS);
      const near = inWindow(b.z, 40);
      grp.position.set(b.x, 0, b.z);
      grp.visible = near;
      // Request #12: ONE flat shockwave ring expanding along the water (ease-out), fading as it grows
      if (ring) {
        const e = 1 - Math.pow(1 - k, 3);
        ring.scale.setScalar(FX_ROCKET_BLAST_R * (0.12 + e * 0.88));
        (ring.material as THREE.MeshBasicMaterial).opacity = (1 - k) * 0.9;
      }
      if (label) {
        // the popup outlives the dome a little (FX_IMPACT_LABEL_MS), rising and fading
        const kl = Math.min(1, age / FX_IMPACT_LABEL_MS);
        const m = label.material as SpriteMaterial;
        label.visible = kl < 1 && inWindow(b.z, 40);
        m.opacity = Math.max(0, 1 - kl * kl);
        const px = 72 * (1.6 - kl * 0.6);
        const sy = px * pxUnit;
        label.scale.set(sy * LABEL_ASPECT, sy, 1);
        label.position.y = 3.2 + kl * 2.2;
      }
    }
    for (let i = bi; i < BLAST_POOL; i++) {
      const g = blastGroups.current[i];
      if (g) g.visible = false;
      const lb = blastLabels.current[i];
      if (lb) lb.visible = false;
    }

    // ---- Súng Sóng Âm: emit the spray once, animate the 3 staggered concentric rings ----
    forEachNew(s.sonicBlasts, seenSonics.current, (w) => {
      if (!inWindow(w.z, 60)) return;
      for (let i = 0; i < FX_SONIC_SPRAY; i++) {
        const sd = spraySeeds[i];
        const c = SPRAY_COLS[sd.c];
        // droplets start on a ring at ~40 % radius and rise while spreading outward
        emitParticle({ x: w.x + sd.vx * 0.35, y: 0.2, z: w.z + sd.vz * 0.35, vx: sd.vx * 0.6, vy: sd.vy, vz: sd.vz * 0.6, r: c.r, g: c.g, b: c.b, size: 0.55, life: (FX_SONIC_RING_MS + 300) / 1000, at: w.at });
      }
    });
    const sonics = s.sonicBlasts;
    const sonicLife = FX_SONIC_RING_MS + FX_SONIC_RING_STAGGER_MS * RINGS_PER_SONIC;
    let si = 0;
    for (let i = Math.max(0, sonics.length - SONIC_POOL); i < sonics.length; i++) {
      const w = sonics[i];
      if (now - w.at >= sonicLife) continue;
      const grp = sonicGroups.current[si];
      si++;
      if (!grp) continue;
      grp.position.set(w.x, 0, w.z);
      grp.visible = inWindow(w.z, 40);
      for (let r = 0; r < RINGS_PER_SONIC; r++) {
        const ring = sonicRings.current[si - 1]?.[r];
        if (!ring) continue;
        const start = r * FX_SONIC_RING_STAGGER_MS;
        const kk = (now - w.at - start) / FX_SONIC_RING_MS;
        ring.visible = kk >= 0 && kk <= 1;
        if (!ring.visible) continue;
        const e = 1 - Math.pow(1 - kk, 2.2);
        ring.scale.setScalar(0.4 + e * SONIC_RANGE_M * 1.05);
        const mat = ring.material as THREE.MeshBasicMaterial;
        mat.opacity = (1 - kk) * 0.95;
        // alternate high-contrast cyan / white per ring
        mat.color.set(r % 2 === 0 ? '#67E8F9' : '#FFFFFF');
      }
    }
    for (let i = si; i < SONIC_POOL; i++) {
      const g = sonicGroups.current[i];
      if (g) g.visible = false;
    }

    // ---- Thả Trứng Gai bursts: emit shell fragments once, animate the fiery core ----
    forEachNew(s.eggBursts, seenEggs.current, (b) => {
      if (!inWindow(b.z, 60)) return;
      for (let i = 0; i < FX_EGG_FRAGMENTS; i++) {
        const sd = fragSeeds[i];
        const c = EGG_FRAG_COLS[sd.c];
        emitParticle({ x: b.x, y: 0.3, z: b.z, vx: sd.vx, vy: sd.vy, vz: sd.vz, r: c.r, g: c.g, b: c.b, size: 0.42, life: FX_EGG_BURST_MS / 1000, at: b.at });
      }
    });
    const eggs = s.eggBursts;
    let gi = 0;
    for (let i = Math.max(0, eggs.length - EGG_BURST_POOL); i < eggs.length; i++) {
      const b = eggs[i];
      if (now - b.at >= FX_EGG_BURST_MS) continue;
      const grp = eggBurstGroups.current[gi];
      const core = eggBurstCores.current[gi];
      gi++;
      if (!grp) continue;
      const age = now - b.at;
      const k = Math.min(1, age / FX_EGG_BURST_MS);
      grp.position.set(b.x, 0.3, b.z);
      grp.visible = inWindow(b.z, 40);
      if (core) {
        core.scale.setScalar(0.6 + k * 2.4);
        const mat = core.material as THREE.MeshBasicMaterial;
        mat.opacity = Math.max(0, 0.95 - k * 1.6);
        mat.color.set(k < 0.3 ? FX_EGG_COLORS.core : k < 0.6 ? FX_EGG_COLORS.amber : FX_EGG_COLORS.fire);
      }
    }
    for (let i = gi; i < EGG_BURST_POOL; i++) {
      const g = eggBurstGroups.current[i];
      if (g) g.visible = false;
    }

    // ---- bumps: emit the sparks once, animate the "BUMP!" billboard ----
    forEachNew(s.bumps, seenBumps.current, (b) => {
      if (!inWindow(b.z, 60)) return;
      const n = bumpSeeds.length;
      for (let i = 0; i < n; i++) {
        const sd = bumpSeeds[i];
        emitParticle({ x: b.x, y: 0.2, z: b.z, vx: sd.vx, vy: sd.vy, vz: sd.vz, r: BUMP_COL.r, g: BUMP_COL.g, b: BUMP_COL.b, size: b.heavy ? 0.4 : 0.28, life: BUMP_FX_MS / 1000, gravity: 9, at: b.at });
      }
    });
    const bumps = s.bumps;
    let pi = 0;
    for (let i = Math.max(0, bumps.length - BUMP_POOL); i < bumps.length; i++) {
      const b = bumps[i];
      if (now - b.at >= BUMP_FX_MS) continue;
      const grp = bumpGroups.current[pi];
      const label = bumpLabels.current[pi];
      pi++;
      if (grp) grp.position.set(b.x, 0, b.z);
      const age = now - b.at;
      const k = age / BUMP_FX_MS;
      if (label) {
        const m = label.material as SpriteMaterial;
        m.map = b.heavy ? labelMats.bumpHeavy : labelMats.bumpNormal;
        m.opacity = Math.max(0, 1 - k);
        const px = (b.heavy ? 58 : 44) * (b.heavy ? 1.35 : 1);
        const sy = px * pxUnit;
        label.scale.set(sy * LABEL_ASPECT, sy, 1);
        label.position.y = 2.9 + k * 2.4;
        label.visible = inWindow(b.z, 40);
      }
    }
    for (let i = pi; i < BUMP_POOL; i++) {
      const label = bumpLabels.current[i];
      if (label) label.visible = false;
    }
    void sim;
  };
  /** Request #13: a throw inside a useFrame subscriber aborts every subscriber registered after it (Sim,
   *  camera, particles…) for that frame — the exact "freeze while a rocket flies" symptom. Keep the loop alive. */
  useFrame((state, rawDt) => {
    try {
      frameFn(state, rawDt);
    } catch (e) {
      if (!fxErrorLogged) {
        fxErrorLogged = true;
        console.error('[Combat] FX frame error (frame loop kept alive)', e);
      }
    }
  });

  return (
    <>
      {/* rockets: warhead body + glow + twin-spiral trail */}
      {Array.from({ length: ROCKET_POOL }, (_, i) => (
        <group
          key={`r${i}`}
          ref={(el) => {
            rocketRefs.current[i] = el;
          }}
          visible={false}
        >
          <RocketModel />
          <points name="rocket-trail" geometry={trailGeos[i]} material={trailMat} frustumCulled={false} visible={false} />
        </group>
      ))}
      {/* thorny eggs */}
      {Array.from({ length: EGG_POOL }, (_, i) => (
        <group
          key={`e${i}`}
          ref={(el) => {
            eggRefs.current[i] = el;
          }}
          visible={false}
        >
          <EggModel />
        </group>
      ))}
      {/* muzzle flashes */}
      {Array.from({ length: LAUNCH_POOL }, (_, i) => (
        <group
          key={`m${i}`}
          ref={(el) => {
            launchGroups.current[i] = el;
          }}
          visible={false}
        >
          <mesh position={[0, 0, -1.2]}>
            <sphereGeometry args={[0.55, 12, 10]} />
            <meshBasicMaterial color="#BFEFFF" transparent opacity={0.9} depthWrite={false} toneMapped={false} blending={THREE.AdditiveBlending} />
          </mesh>
          <mesh position={[0, 0, -1.2]}>
            <coneGeometry args={[0.5, 2.2, 12, 1, true]} />
            <meshBasicMaterial color="#7DF9FF" transparent opacity={0.7} depthWrite={false} toneMapped={false} blending={THREE.AdditiveBlending} side={THREE.DoubleSide} />
          </mesh>
        </group>
      ))}
      {/* Request #12 rocket explosions: ONE expanding shockwave ring (module-level shared geometry, one material
          per pooled ring so each fades on its own) + "BÙM!" sprite; the droplets live in the global particle ring */}
      {Array.from({ length: BLAST_POOL }, (_, i) => (
        <group
          key={`x${i}`}
          ref={(el) => {
            blastGroups.current[i] = el;
          }}
          visible={false}
        >
          <mesh
            ref={(el) => {
              blastRings.current[i] = el;
            }}
            geometry={BLAST_RING_GEO}
            material={BLAST_RING_MATS[i]}
            position={[0, 0.12, 0]}
            frustumCulled={false}
          />
          <sprite
            ref={(el) => {
              blastLabels.current[i] = el;
            }}
            material={labelMats.bum[i]}
            position={[0, 3.2, 0]}
            visible={false}
            renderOrder={20}
          />
        </group>
      ))}
      {/* sonic blasts: 3 staggered rings (spray lives in the global particle ring) */}
      {Array.from({ length: SONIC_POOL }, (_, i) => (
        <group
          key={`s${i}`}
          ref={(el) => {
            sonicGroups.current[i] = el;
          }}
          visible={false}
        >
          {Array.from({ length: RINGS_PER_SONIC }, (_, r) => (
            <mesh
              key={r}
              ref={(el) => {
                (sonicRings.current[i] ??= [])[r] = el;
              }}
              rotation={[-Math.PI / 2, 0, 0]}
              position={[0, 0.08 + r * 0.03, 0]}
              frustumCulled={false}
              visible={false}
            >
              <ringGeometry args={[0.9, 1, 72]} />
              <meshBasicMaterial color="#67E8F9" transparent opacity={0.9} depthWrite={false} toneMapped={false} blending={THREE.AdditiveBlending} side={THREE.DoubleSide} />
            </mesh>
          ))}
        </group>
      ))}
      {/* egg bursts: fiery core (fragments live in the global particle ring) */}
      {Array.from({ length: EGG_BURST_POOL }, (_, i) => (
        <group
          key={`g${i}`}
          ref={(el) => {
            eggBurstGroups.current[i] = el;
          }}
          visible={false}
        >
          <mesh
            ref={(el) => {
              eggBurstCores.current[i] = el;
            }}
            frustumCulled={false}
          >
            <sphereGeometry args={[1, 14, 10]} />
            <meshBasicMaterial color={FX_EGG_COLORS.core} transparent opacity={0.9} depthWrite={false} toneMapped={false} blending={THREE.AdditiveBlending} />
          </mesh>
        </group>
      ))}
      {/* bump "BUMP!" billboards (sparks live in the global particle ring) */}
      {Array.from({ length: BUMP_POOL }, (_, i) => (
        <group
          key={`p${i}`}
          ref={(el) => {
            bumpGroups.current[i] = el;
          }}
        >
          <sprite
            ref={(el) => {
              bumpLabels.current[i] = el;
            }}
            material={labelMats.bump[i]}
            position={[0, 2.9, 0]}
            visible={false}
            renderOrder={20}
          />
        </group>
      ))}
    </>
  );
}

/**
 * Rocket mesh: a fat glowing warhead (FX_ROCKET_WARHEAD_R) with a bright core, stabiliser fins and a
 * pulsing additive halo. Child order matters: 0 = body, 1 = nose, 2 = fins group, 3 = glow halo, 4 = trail.
 */
function RocketModel() {
  // Request #13: every geometry / material below is a module-level constant shared by the whole pool — R3F only
  // wires them to the 4 pooled groups at scene load (shaders pre-compiled by <Precompile />), nothing is built on spawn
  return (
    <group>
      <mesh geometry={ROCKET_CORE_GEO} material={ROCKET_CORE_MAT} rotation={[Math.PI / 2, 0, 0]} />
      <mesh geometry={ROCKET_NOSE_GEO} material={ROCKET_NOSE_MAT} rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, -0.75]} />
      <group>
        {[0, 1, 2, 3].map((k) => {
          const a = (k / 4) * Math.PI * 2;
          return <mesh key={k} geometry={ROCKET_FIN_GEO} material={ROCKET_FIN_MAT} position={[Math.cos(a) * 0.46, Math.sin(a) * 0.46, 0.5]} rotation={[0, 0, a]} />;
        })}
      </group>
      <mesh geometry={ROCKET_GLOW_GEO} material={ROCKET_GLOW_MAT} />
    </group>
  );
}

function EggModel() {
  return (
    <group>
      <mesh scale={[1, 1.25, 1]}>
        <sphereGeometry args={[EGG_RADIUS * 0.7, 12, 10]} />
        <meshStandardMaterial color="#F3E7C9" roughness={0.55} flatShading />
      </mesh>
      {Array.from({ length: 10 }, (_, i) => {
        const a = (i / 10) * Math.PI * 2;
        const y = (i % 2) * 0.35 - 0.15;
        const sx = Math.cos(a);
        const sz = Math.sin(a);
        return (
          <group key={i} position={[sx * 0.72, y, sz * 0.72]}>
            <mesh rotation={[0, -a, Math.PI / 2]}>
              <coneGeometry args={[0.12, 0.45, 5]} />
              <meshStandardMaterial color="#2B2B2B" roughness={0.5} flatShading />
            </mesh>
            <mesh position={[sx * 0.23, y * 0.1, sz * 0.23]}>
              <sphereGeometry args={[0.06, 6, 5]} />
              <meshStandardMaterial color="#D7263D" emissive="#D7263D" emissiveIntensity={0.5} />
            </mesh>
          </group>
        );
      })}
    </group>
  );
}
