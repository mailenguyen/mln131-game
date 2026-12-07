import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { FX_BURST_PARTICLES, METEOR_COLORS, METEOR_FALL_MS, METEOR_MAX_ACTIVE, METEOR_RADIUS } from '@shared/constants';
import { meteorPhaseAt, type MeteorSite } from '@shared/hazards';
import { sim } from '../sim';
import { inWindow } from './window';
import { emitParticle } from './particles';

const FALL_S = METEOR_FALL_MS / 1000;
/** Requests #11/#12: embers per impact, emitted ONCE into the GLOBAL particle ring (cap 36, drop-oldest) */
const EMBER_N = FX_BURST_PARTICLES;
const EMBER_LIFE = 0.9; // s
const EMBERS = [METEOR_COLORS.fire, METEOR_COLORS.glow, '#FFD9A0'].map((c) => new THREE.Color(c));

/**
 * Request #12 — a FIXED pool of METEOR_MAX_ACTIVE (4) meteor kits, pre-mounted with the scene and hidden
 * with `visible = false`. Every frame each live site inside the render window is assigned to one kit
 * (position / scale driven in useFrame); nothing is ever mounted or unmounted at runtime, and the shared
 * schedule in `meteorSites` guarantees ≤ 4 sites are live at once, so the pool never runs short.
 * Geometries are module-level and shared by every kit; each kit owns one material set (opacities are
 * animated per kit).
 */
const POOL = METEOR_MAX_ACTIVE;
const RING_GEO = (() => {
  const g = new THREE.RingGeometry(0.82, 1, 48);
  g.rotateX(-Math.PI / 2);
  return g;
})();
const DISC_GEO = (() => {
  const g = new THREE.CircleGeometry(1, 40);
  g.rotateX(-Math.PI / 2);
  return g;
})();
const ROCK_GEO = new THREE.IcosahedronGeometry(0.75, 0);
const GLOW_GEO = new THREE.SphereGeometry(0.75, 10, 8);
const SPLASH_GEO = new THREE.SphereGeometry(1, 14, 10);
const KIT_MATS = Array.from({ length: POOL }, () => ({
  ring: new THREE.MeshBasicMaterial({ color: METEOR_COLORS.warning, transparent: true, opacity: 0.8, depthWrite: false, toneMapped: false, side: THREE.DoubleSide }),
  disc: new THREE.MeshBasicMaterial({ color: METEOR_COLORS.warning, transparent: true, opacity: 0.2, depthWrite: false, toneMapped: false }),
  rock: new THREE.MeshStandardMaterial({ color: METEOR_COLORS.rock, emissive: METEOR_COLORS.fire, emissiveIntensity: 1.6, roughness: 0.6, flatShading: true }),
  glow: new THREE.MeshBasicMaterial({ color: METEOR_COLORS.glow, transparent: true, opacity: 0.55, depthWrite: false, toneMapped: false }),
  splash: new THREE.MeshBasicMaterial({ color: METEOR_COLORS.glow, transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false }),
}));

/** scratch (no allocation in the frame loop): the live sites this frame, in track order */
const liveScratch: MeteorSite[] = [];

/**
 * Mưa Thiên Thạch — every impact site of the caldera gets a telegraph ring (2 s), a flaming
 * meteor falling in from the sky during the last 0.7 s, and a fiery splash on impact.
 * All timing comes from the shared match clock, so every player sees the same sky.
 */
export function Meteors({ sites }: { sites: MeteorSite[] }) {
  const groups = useRef<(THREE.Group | null)[]>([]);
  const rings = useRef<(THREE.Mesh | null)[]>([]);
  const discs = useRef<(THREE.Mesh | null)[]>([]);
  const rocks = useRef<(THREE.Group | null)[]>([]);
  const splashes = useRef<(THREE.Mesh | null)[]>([]);
  // per kit: which site / which impact instant already had its embers emitted
  const kitSite = useRef<Int32Array>(new Int32Array(POOL).fill(-1));
  const kitImpact = useRef<Float64Array>(new Float64Array(POOL).fill(NaN));
  const mats = useMemo(() => KIT_MATS, []);

  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    const tMatch = sim.matchTime();
    const now = performance.now();
    // 1) collect the live sites (warning / fall / impact / splash) inside the render window
    let n = 0;
    for (let i = 0; i < sites.length && n < POOL; i++) {
      const site = sites[i];
      if (!inWindow(site.z, 40)) continue;
      if (meteorPhaseAt(site, tMatch).stage === 'none') continue;
      liveScratch[n++] = site;
    }
    // 2) drive the kits
    for (let i = 0; i < POOL; i++) {
      const g = groups.current[i];
      if (!g) continue;
      if (i >= n) {
        g.visible = false;
        kitSite.current[i] = -1;
        continue;
      }
      const site = liveScratch[i];
      const ph = meteorPhaseAt(site, tMatch);
      const m = mats[i];
      const ring = rings.current[i];
      const disc = discs.current[i];
      const rockG = rocks.current[i];
      const splash = splashes.current[i];
      g.visible = true;
      g.position.set(site.x, 0, site.z);

      // telegraph: a pulsing red circle that tightens as the impact nears
      const warning = ph.stage === 'warning' || ph.stage === 'fall';
      if (ring) {
        ring.visible = warning || ph.stage === 'impact' || ph.stage === 'splash';
        const tight = warning ? 1.55 - 0.55 * ph.k : 1;
        ring.scale.setScalar(METEOR_RADIUS * tight);
        m.ring.opacity = warning ? 0.55 + Math.sin(t * (6 + ph.k * 18)) * 0.3 : Math.max(0, 0.8 * (1 - ph.k));
      }
      if (disc) {
        disc.visible = ring?.visible ?? false;
        disc.scale.setScalar(METEOR_RADIUS * (warning ? 1 : 1 + ph.k * 0.4));
        m.disc.opacity = warning ? 0.12 + ph.k * 0.25 : Math.max(0, 0.35 * (1 - ph.k));
      }

      // the meteor itself: visible only during the fall, coming in diagonally from high up
      if (rockG) {
        rockG.visible = ph.stage === 'fall';
        if (rockG.visible) {
          const k = 1 - Math.min(1, Math.max(0, -ph.since) / FALL_S); // 0 → 1 during the fall
          const e = k * k;
          rockG.position.set(9 * (1 - e), 48 * (1 - e) + 0.4, 14 * (1 - e));
          rockG.rotation.set(t * 3.1, t * 2.3, 0);
          rockG.scale.setScalar(0.8 + 0.5 * e);
        }
      }

      // splash: a ballooning fire-water dome that fades over 0.8 s
      if (splash) {
        const after = ph.stage === 'impact' || ph.stage === 'splash';
        splash.visible = after;
        if (after) {
          const k = ph.k;
          splash.scale.set(1.2 + k * 3.2, 0.6 + Math.sin(k * Math.PI) * 2.6, 1.2 + k * 3.2);
          m.splash.opacity = Math.max(0, 0.95 * (1 - k));
          m.splash.color.set(k < 0.25 ? METEOR_COLORS.glow : '#FFD9A0');
          // embers: emitted once per impact, born analytically at the impact instant (so a site scrolled into
          // view mid-splash does not replay a burst older than 0.3 s)
          if (kitSite.current[i] !== site.id || kitImpact.current[i] !== ph.tImpact) {
            kitSite.current[i] = site.id;
            kitImpact.current[i] = ph.tImpact;
            if (ph.since < 0.3) {
              for (let e = 0; e < EMBER_N; e++) {
                const a = (e / EMBER_N) * Math.PI * 2 + Math.random() * 0.6;
                const sp = 2.5 + Math.random() * 4.5;
                const c = EMBERS[e % EMBERS.length];
                emitParticle({ x: site.x, y: 0.3, z: site.z, vx: Math.cos(a) * sp, vy: 3.5 + Math.random() * 5, vz: Math.sin(a) * sp, r: c.r, g: c.g, b: c.b, size: 0.5, life: EMBER_LIFE, gravity: 9.8, at: now - ph.since * 1000 });
              }
            }
          }
        }
      }
    }
  });

  return (
    <group>
      {Array.from({ length: POOL }, (_, i) => (
        <group key={`m${i}`} ref={(el) => void (groups.current[i] = el)} visible={false}>
          <mesh ref={(el) => void (discs.current[i] = el)} geometry={DISC_GEO} material={mats[i].disc} position={[0, 0.05, 0]} />
          <mesh ref={(el) => void (rings.current[i] = el)} geometry={RING_GEO} material={mats[i].ring} position={[0, 0.07, 0]} />
          <group ref={(el) => void (rocks.current[i] = el)} visible={false}>
            <mesh geometry={ROCK_GEO} material={mats[i].rock} />
            <mesh geometry={GLOW_GEO} material={mats[i].glow} scale={1.9} />
          </group>
          <mesh ref={(el) => void (splashes.current[i] = el)} geometry={SPLASH_GEO} material={mats[i].splash} position={[0, 0.2, 0]} visible={false} />
        </group>
      ))}
    </group>
  );
}
