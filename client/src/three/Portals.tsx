import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { FX_BURST_PARTICLES, PORTAL_ACTIVE_MS, PORTAL_COLORS, PORTAL_RADIUS, PORTAL_WARNING_MS } from '@shared/constants';
import { portalPhaseAt, type PortalSite } from '@shared/portals';
import { useStore } from '../store';
import { sim } from '../sim';
import { inWindow } from './window';
import { emitParticle } from './particles';

const WARN_S = PORTAL_WARNING_MS / 1000;
const ACTIVE_S = PORTAL_ACTIVE_MS / 1000;
const WARP_MS = 900; // departure / arrival vortex burst lifetime
const RUNES = 10; // swirling rune particles per site (telegraph) — Request #12: 26 → 10
const SUCTION = 12; // inward-suction particles per active gate — Request #12: 36 → 12
const WARP_N = FX_BURST_PARTICLES; // particles per departure / arrival burst (GLOBAL particle ring, Requests #11/#12)
const WARP_POOL = 4;
const BEAMS = 6;

const PURPLE = new THREE.Color(PORTAL_COLORS.purple);
const CYAN = new THREE.Color(PORTAL_COLORS.cyan);
const RUNE = new THREE.Color(PORTAL_COLORS.rune);

/** deterministic particle directions (same look for every observer) */
function ring(n: number, salt: number): { a: number; sp: number; up: number }[] {
  let h = (salt * 40503) >>> 0;
  const rnd = () => {
    h ^= h << 13; h >>>= 0; h ^= h >>> 17; h ^= h << 5; h >>>= 0;
    return h / 4294967296;
  };
  return Array.from({ length: n }, (_, i) => ({ a: (i / n) * Math.PI * 2 + rnd() * 0.4, sp: 0.7 + rnd() * 0.6, up: 0.5 + rnd() * 0.8 }));
}
const RUNE_SEEDS = ring(RUNES, 3);
const SUCTION_SEEDS = ring(SUCTION, 5);
const warpSeeds = ring(WARP_N, 9);

function makeGeo(n: number) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  for (let i = 0; i < n; i++) {
    const c = i % 3 === 0 ? CYAN : PURPLE;
    (g.attributes.color as THREE.BufferAttribute).setXYZ(i, c.r, c.g, c.b);
  }
  return g;
}

// ---- shared geometries (every site reuses them — Request #11) ----
const CIRCLE_GEO = (() => {
  const g = new THREE.RingGeometry(0.78, 1, 64);
  g.rotateX(-Math.PI / 2);
  return g;
})();
const INNER_GEO = (() => {
  const g = new THREE.RingGeometry(0.55, 0.9, 48);
  g.rotateX(-Math.PI / 2);
  return g;
})();
const BEAM_GEO = new THREE.CylinderGeometry(0.07, 0.16, 1, 6, 1, true);
const FRAME_GEO = new THREE.TorusGeometry(1.9, 0.17, 12, 48);
const HALO_GEO = new THREE.TorusGeometry(2.25, 0.05, 8, 56);
const CORE_GEO = new THREE.SphereGeometry(1.55, 18, 12);
const WARP_RING_GEO = (() => {
  const g = new THREE.RingGeometry(0.8, 1, 48);
  g.rotateX(-Math.PI / 2);
  return g;
})();

/**
 * Cổng Dịch Chuyển Ngẫu Nhiên (Request #10) — rendered from the shared deterministic site list:
 *  - 2.0 s telegraph: a pulsing violet/cyan magic circle on the water, vertical rising light beams
 *    and swirling rune particles so everyone sees where a gate is about to open.
 *  - 8.0 s active: a tall rotating 3D glowing vortex gate (#A855F7 frame, #06B6D4 core) with inward
 *    particle suction.
 *  - departure / arrival vortex bursts for every duck that goes through one (`portal:teleport`) —
 *    their particles go into the global particle ring (Request #11).
 * Purely cosmetic — the teleport itself is decided on the server. Only sites inside the active
 * window (−25 m … +130 m) are animated / drawn.
 */
export function Portals({ sites }: { sites: PortalSite[] }) {
  const groups = useRef<(THREE.Group | null)[]>([]);
  const circles = useRef<(THREE.Mesh | null)[]>([]);
  const innerCircles = useRef<(THREE.Mesh | null)[]>([]);
  const beams = useRef<(THREE.Group | null)[]>([]);
  const runes = useRef<(THREE.Points | null)[]>([]);
  const gates = useRef<(THREE.Group | null)[]>([]);
  const cores = useRef<(THREE.Mesh | null)[]>([]);
  const ringsT = useRef<(THREE.Mesh | null)[][]>([]);
  const suctions = useRef<(THREE.Points | null)[]>([]);
  // warp bursts (pool)
  const warpGroups = useRef<(THREE.Group | null)[]>([]);
  const warpRings = useRef<(THREE.Mesh | null)[]>([]);
  const warpSeen = useRef({ at: 0 });

  const runeGeos = useMemo(() => sites.map((_, i) => makeGeo(RUNES)), [sites]);
  const suctionGeos = useMemo(() => sites.map(() => makeGeo(SUCTION)), [sites]);
  const runeMats = useMemo(
    () => sites.map(() => new THREE.PointsMaterial({ size: 0.26, vertexColors: true, transparent: true, opacity: 0.9, depthWrite: false, sizeAttenuation: true, toneMapped: false, blending: THREE.AdditiveBlending })),
    [sites],
  );
  const suctionMats = useMemo(
    () => sites.map(() => new THREE.PointsMaterial({ size: 0.3, vertexColors: true, transparent: true, opacity: 0.85, depthWrite: false, sizeAttenuation: true, toneMapped: false, blending: THREE.AdditiveBlending })),
    [sites],
  );
  const mats = useMemo(
    () =>
      sites.map(() => ({
        circle: new THREE.MeshBasicMaterial({ color: PORTAL_COLORS.purple, transparent: true, opacity: 0.7, depthWrite: false, toneMapped: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }),
        inner: new THREE.MeshBasicMaterial({ color: PORTAL_COLORS.cyan, transparent: true, opacity: 0.5, depthWrite: false, toneMapped: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }),
        beam: new THREE.MeshBasicMaterial({ color: PORTAL_COLORS.cyan, transparent: true, opacity: 0.35, depthWrite: false, toneMapped: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }),
        frame: new THREE.MeshStandardMaterial({ color: PORTAL_COLORS.purple, emissive: PORTAL_COLORS.purple, emissiveIntensity: 1.4, roughness: 0.35, transparent: true, opacity: 0.95 }),
        core: new THREE.MeshBasicMaterial({ color: PORTAL_COLORS.cyan, transparent: true, opacity: 0.55, depthWrite: false, toneMapped: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }),
        ringA: new THREE.MeshBasicMaterial({ color: PORTAL_COLORS.cyan, transparent: true, opacity: 0.8, depthWrite: false, toneMapped: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }),
        ringB: new THREE.MeshBasicMaterial({ color: PORTAL_COLORS.rune, transparent: true, opacity: 0.7, depthWrite: false, toneMapped: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }),
      })),
    [sites],
  );
  const warpRingMat = useMemo(() => new THREE.MeshBasicMaterial({ color: PORTAL_COLORS.purple, transparent: true, opacity: 0.9, depthWrite: false, toneMapped: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }), []);

  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    const tMatch = sim.matchTime();
    const now = performance.now();
    for (let i = 0; i < sites.length; i++) {
      const g = groups.current[i];
      if (!g) continue;
      const site = sites[i];
      if (!inWindow(site.z, 15)) {
        g.visible = false;
        continue;
      }
      g.visible = true;
      const ph = portalPhaseAt(site, tMatch);
      const m = mats[i];
      const circle = circles.current[i];
      const inner = innerCircles.current[i];
      const beam = beams.current[i];
      const runePts = runes.current[i];
      const gate = gates.current[i];
      const core = cores.current[i];
      const rings = ringsT.current[i];
      const suction = suctions.current[i];

      // ---- telegraph (2 s): pulsing violet / cyan magic circle that fills as the gate nears ----
      const warning = ph.stage === 'warning';
      if (circle) {
        circle.visible = warning;
        if (warning) {
          const pulse = 0.85 + Math.sin(t * (8 + ph.k * 14)) * 0.15;
          circle.scale.setScalar(PORTAL_RADIUS * 1.15 * pulse);
          m.circle.opacity = 0.45 + ph.k * 0.4;
          circle.rotation.z = t * 0.8;
        }
      }
      if (inner) {
        inner.visible = warning;
        if (warning) {
          inner.scale.setScalar(PORTAL_RADIUS * (0.3 + ph.k * 0.75));
          m.inner.opacity = 0.25 + ph.k * 0.5;
          inner.rotation.z = -t * 1.6;
        }
      }
      // vertical rising light beams (6 thin cylinders, brighter as the gate opens)
      if (beam) {
        beam.visible = warning;
        if (warning) {
          const k = ph.k;
          beam.scale.set(1, 0.4 + k * 1.6, 1);
          beam.rotation.y = t * 1.2;
          m.beam.opacity = 0.15 + k * 0.45 + Math.sin(t * 18) * 0.08;
        }
      }
      // swirling rune particles rising around the circle
      if (runePts) {
        const geo = runeGeos[i];
        runePts.visible = warning;
        if (warning) {
          const pos = geo.attributes.position as THREE.BufferAttribute;
          for (let k = 0; k < RUNES; k++) {
            const sd = RUNE_SEEDS[k];
            const ang = sd.a + t * (1.4 + sd.sp);
            const rr = PORTAL_RADIUS * (0.55 + 0.45 * sd.sp);
            pos.setXYZ(k, Math.cos(ang) * rr, ((t * sd.up * 1.6 + k * 0.37) % 4.2) * (0.4 + ph.k * 0.6), Math.sin(ang) * rr);
          }
          pos.needsUpdate = true;
          runeMats[i].opacity = 0.5 + ph.k * 0.5;
          runeMats[i].size = 0.18 + ph.k * 0.2;
        }
      }

      // ---- active (8 s): tall rotating vortex gate with inward suction ----
      const active = ph.stage === 'active';
      const openK = active ? Math.min(1, ph.k * 6) : 0; // snap-open over ~130 ms
      const closeK = active ? Math.min(1, (1 - ph.k) * 8) : 0; // fade-out over the last second
      const gateK = Math.min(openK, closeK);
      if (gate) {
        gate.visible = active;
        if (active) {
          gate.rotation.y = t * 2.2;
          gate.scale.set(1, 1 + Math.sin(t * 3) * 0.03, 1);
          gate.position.y = 2.9 * gateK;
          (m.frame as THREE.MeshStandardMaterial).opacity = 0.95 * gateK;
        }
      }
      if (core) {
        core.visible = active;
        if (active) {
          core.scale.set(gateK * (1 + Math.sin(t * 5) * 0.05), gateK * (1 + Math.sin(t * 5) * 0.05), gateK * 0.45);
          m.core.opacity = (0.4 + Math.sin(t * 7) * 0.15) * gateK;
          core.rotation.y = -t * 3.1;
        }
      }
      if (rings) {
        for (let r = 0; r < 2; r++) {
          const ringM = rings[r];
          if (!ringM) continue;
          ringM.visible = active;
          if (active) {
            const spin = (t * (r === 0 ? 1.6 : -1.1) + r * 0.9) % 1;
            ringM.rotation.set(Math.sin(spin * Math.PI * 2) * 0.5, t * (r === 0 ? 1.3 : -0.9), spin * Math.PI * 2 * (r === 0 ? 1 : -1));
            ringM.scale.setScalar(gateK * (0.85 + Math.sin(t * 4 + r) * 0.06));
            (ringM.material as THREE.MeshBasicMaterial).opacity = (r === 0 ? 0.8 : 0.65) * gateK;
          }
        }
      }
      if (suction) {
        const geo = suctionGeos[i];
        suction.visible = active;
        if (active) {
          const pos = geo.attributes.position as THREE.BufferAttribute;
          for (let k = 0; k < SUCTION; k++) {
            const sd = SUCTION_SEEDS[k];
            const ph2 = (t * 0.8 * sd.sp + k * 0.173) % 1; // 0 = far edge, 1 = swallowed
            const rr = 3.4 * (1 - ph2) + 0.25;
            const ang = sd.a + ph2 * 5.5 * (k % 2 === 0 ? 1 : -1);
            const yy = 0.3 + (1 - ph2) * 3.2 * sd.up + ph2 * 2.4;
            pos.setXYZ(k, Math.cos(ang) * rr, yy, Math.sin(ang) * rr);
          }
          pos.needsUpdate = true;
          suctionMats[i].opacity = 0.85 * gateK;
        }
      }
    }

    // ---- departure / arrival vortex bursts for every teleport (store keeps the last few) ----
    // Request #11: the particles are emitted ONCE per burst into the global particle ring (cap 100);
    // only the contracting / expanding ring mesh is animated here.
    const warps = useStore.getState().portalWarps;
    let maxAt = warpSeen.current.at;
    for (let i = 0; i < warps.length; i++) if (warps[i].at > maxAt) maxAt = warps[i].at;
    if (maxAt > warpSeen.current.at) {
      for (let i = 0; i < warps.length; i++) {
        const w = warps[i];
        if (w.at <= warpSeen.current.at || !inWindow(w.z, 60)) continue;
        for (let k = 0; k < WARP_N; k++) {
          const sd = warpSeeds[k];
          const c = k % 3 === 0 ? CYAN : PURPLE;
          if (w.arrive) {
            // arrival: shards spiral IN from a ring above the duck and drop onto it
            const rr = 2.6 * sd.sp;
            emitParticle({ x: w.x + Math.cos(sd.a) * rr, y: 2.8 * sd.up, z: w.z + Math.sin(sd.a) * rr, vx: -Math.cos(sd.a) * rr * 1.3, vy: -2.2 * sd.up, vz: -Math.sin(sd.a) * rr * 1.3, r: c.r, g: c.g, b: c.b, size: 0.45, life: WARP_MS / 1000, gravity: 0, at: w.at });
          } else {
            // departure: a violet/cyan spray bursting outward and upward from the gate
            const sp = 2.6 * sd.sp;
            emitParticle({ x: w.x, y: 0.3, z: w.z, vx: Math.cos(sd.a) * sp, vy: 2.6 * sd.up, vz: Math.sin(sd.a) * sp, r: c.r, g: c.g, b: c.b, size: 0.45, life: WARP_MS / 1000, gravity: 1.5, at: w.at });
          }
        }
      }
      warpSeen.current.at = maxAt;
    }
    let wi = 0;
    for (let i = Math.max(0, warps.length - WARP_POOL); i < warps.length; i++) {
      const w = warps[i];
      if (now - w.at >= WARP_MS) continue;
      const grp = warpGroups.current[wi];
      const ringM = warpRings.current[wi];
      wi++;
      if (!grp) continue;
      const age = now - w.at;
      const k = Math.min(1, age / WARP_MS);
      grp.visible = inWindow(w.z, 40);
      grp.position.set(w.x, 0.2, w.z);
      if (ringM) {
        const grow = w.arrive ? 1 - k : 0.2 + k * 1.4; // arrival: contracts onto the duck; departure: expands
        ringM.scale.setScalar(Math.max(0.05, grow) * 2.4);
        ringM.rotation.z = t * 4;
        warpRingMat.opacity = (1 - k) * 0.9;
      }
    }
    for (let i = wi; i < WARP_POOL; i++) {
      const g = warpGroups.current[i];
      if (g) g.visible = false;
    }
  });

  return (
    <group>
      {sites.map((site, i) => (
        <group key={site.id} ref={(el) => void (groups.current[i] = el)} position={[site.x, 0, site.z]} visible={false}>
          {/* telegraph: magic circle (outer violet + inner cyan) + rising beams + rune particles */}
          <mesh ref={(el) => void (circles.current[i] = el)} geometry={CIRCLE_GEO} material={mats[i].circle} position={[0, 0.06, 0]} visible={false} />
          <mesh ref={(el) => void (innerCircles.current[i] = el)} geometry={INNER_GEO} material={mats[i].inner} position={[0, 0.07, 0]} visible={false} />
          <group ref={(el) => void (beams.current[i] = el)} visible={false}>
            {Array.from({ length: BEAMS }, (_, b) => {
              const a = (b / BEAMS) * Math.PI * 2;
              return (
                <mesh key={b} geometry={BEAM_GEO} material={mats[i].beam} position={[Math.cos(a) * PORTAL_RADIUS * 0.85, 2.2, Math.sin(a) * PORTAL_RADIUS * 0.85]} />
              );
            })}
          </group>
          <points ref={(el) => void (runes.current[i] = el)} geometry={runeGeos[i]} material={runeMats[i]} frustumCulled={false} visible={false} />
          {/* active: rotating vortex gate — purple torus frame, cyan core, two spinning halo rings */}
          <group ref={(el) => void (gates.current[i] = el)} position={[0, 2.9, 0]} visible={false}>
            <mesh geometry={FRAME_GEO} material={mats[i].frame} />
            <mesh ref={(el) => void ((ringsT.current[i] ??= [])[0] = el)} geometry={HALO_GEO} material={mats[i].ringA} rotation={[0.4, 0, 0]} />
            <mesh ref={(el) => void ((ringsT.current[i] ??= [])[1] = el)} geometry={HALO_GEO} material={mats[i].ringB} rotation={[-0.4, 0, 0.3]} />
          </group>
          <mesh ref={(el) => void (cores.current[i] = el)} geometry={CORE_GEO} material={mats[i].core} position={[0, 2.9, 0]} visible={false} />
          <points ref={(el) => void (suctions.current[i] = el)} geometry={suctionGeos[i]} material={suctionMats[i]} frustumCulled={false} visible={false} />
        </group>
      ))}

      {/* departure / arrival vortex burst rings (pooled; particles live in the global ring) */}
      {Array.from({ length: WARP_POOL }, (_, i) => (
        <group
          key={`w${i}`}
          ref={(el) => {
            warpGroups.current[i] = el;
          }}
          visible={false}
        >
          <mesh ref={(el) => void (warpRings.current[i] = el)} geometry={WARP_RING_GEO} material={warpRingMat} position={[0, 0.1, 0]} />
        </group>
      ))}
    </group>
  );
}
