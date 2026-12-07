import { useMemo, useRef, type MutableRefObject, type RefObject } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { FX_BURST_PARTICLES, SELF_MARKER, TRACK_LENGTH } from '@shared/constants';
import { useStore } from '../store';
import type { DuckAnim } from './Duck';
import { sim } from '../sim';
import { emitLow, emitParticle } from './particles';

const UP = new THREE.Vector3(0, 1, 0);

/**
 * Water-splash trail behind a duck (bigger when boosted). Particles go into the single GLOBAL
 * particle ring (Request #11, cap 100) with low priority — a 30-duck crowd can never starve an
 * explosion. Positions are world-space; nothing is allocated per frame.
 */
export function SplashTrail({ targetRef, animRef }: { targetRef: RefObject<THREE.Group>; animRef: MutableRefObject<DuckAnim> }) {
  useFrame((_, rawDt) => {
    const target = targetRef.current;
    if (!target || !target.visible) return;
    const dt = Math.min(rawDt, 0.05);
    const ox = target.position.x;
    const oz = target.position.z;
    const a = animRef.current;
    const boost = a.fxKind === 'turbo' || a.fxKind === 'siphon' || a.fxKind === 'pad';
    const moving = a.fxKind !== 'stun' && a.speedRatio > 0.15;
    const spawn = (a.air ?? 0) > 0.05 ? 0 : boost ? 3 : moving ? 1 : 0; // no splash trail while airborne
    // spawn at most ~45 particles/s per duck (a 60 Hz frame loop would otherwise flood the budget)
    acc += dt * spawn;
    const n = Math.min(3, Math.floor(acc));
    acc -= n;
    for (let k = 0; k < n; k++) {
      const sp = boost ? 1.9 : 1;
      emitLow({
        x: ox + (Math.random() - 0.5) * 1.0,
        y: 0.05,
        z: oz + 0.5 + Math.random() * 0.5,
        vx: (Math.random() - 0.5) * 2.6 * sp,
        vy: (1.5 + Math.random() * 2.2) * sp,
        vz: (1.0 + Math.random() * 2.2) * sp,
        r: 0.85,
        g: 0.95,
        b: 1,
        size: 0.34,
        life: 0.5 + Math.random() * 0.3,
      });
    }
  });
  return null;
}
let acc = 0;

const BEAM_POOL = 4;

/** Glowing "speed siphon" beams between the thief and the drained duck */
export function SiphonBeams() {
  const beams = useRef<(THREE.Group | null)[]>([]);
  const v = useMemo(
    () => ({ a: new THREE.Vector3(), b: new THREE.Vector3(), dir: new THREE.Vector3(), mid: new THREE.Vector3() }),
    [],
  );

  useFrame(({ clock }) => {
    const s = useStore.getState();
    const L = s.match?.payload.trackLength ?? TRACK_LENGTH;
    const active: { from: string; to: string }[] = [];
    for (const id in s.states) {
      const st = s.states[id];
      if (st.fx && st.fx.kind === 'siphon' && st.fx.rem > 0 && st.fx.from && s.states[st.fx.from]) {
        active.push({ from: st.fx.from, to: id });
      }
    }
    const t = clock.elapsedTime;
    for (let i = 0; i < BEAM_POOL; i++) {
      const g = beams.current[i];
      if (!g) continue;
      const pair = active[i];
      if (!pair) {
        g.visible = false;
        continue;
      }
      const A = s.states[pair.from];
      const B = s.states[pair.to];
      v.a.set(A.x, 0.7, -A.progress * L);
      v.b.set(B.x, 0.7, -B.progress * L);
      v.dir.subVectors(v.b, v.a);
      const len = v.dir.length();
      if (len < 0.05) {
        g.visible = false;
        continue;
      }
      v.mid.addVectors(v.a, v.b).multiplyScalar(0.5);
      g.position.copy(v.mid);
      g.quaternion.setFromUnitVectors(UP, v.dir.normalize());
      g.visible = true;
      const beam = g.children[0] as THREE.Mesh;
      beam.scale.set(1, len, 1);
      const mat = beam.material as THREE.MeshBasicMaterial;
      mat.opacity = 0.55 + Math.sin(t * 14) * 0.25;
      for (let k = 1; k <= 4; k++) {
        const orb = g.children[k];
        if (!orb) continue;
        const ph = (t * 1.8 + (k - 1) / 4) % 1;
        orb.position.set(Math.sin(ph * 12.56 + k) * 0.15, -len / 2 + ph * len, Math.cos(ph * 12.56 + k) * 0.15);
      }
    }
  });

  return (
    <>
      {Array.from({ length: BEAM_POOL }, (_, i) => (
        <group
          key={i}
          ref={(el) => {
            beams.current[i] = el;
          }}
          visible={false}
        >
          <mesh>
            <cylinderGeometry args={[0.06, 0.06, 1, 8, 1, true]} />
            <meshBasicMaterial color="#C6FF4A" transparent opacity={0.7} blending={THREE.AdditiveBlending} depthWrite={false} side={THREE.DoubleSide} />
          </mesh>
          {[0, 1, 2, 3].map((k) => (
            <mesh key={k}>
              <sphereGeometry args={[0.17, 10, 8]} />
              <meshBasicMaterial color="#EAFF9A" transparent opacity={0.95} blending={THREE.AdditiveBlending} depthWrite={false} />
            </mesh>
          ))}
        </group>
      ))}
    </>
  );
}

const ROCK_CHIPS = FX_BURST_PARTICLES; // Request #12: 18 → 8
const ROCK_FX_MS = 700;
const CHIP_GREY = new THREE.Color('#9CA3AF');
const CHIP_WHITE = new THREE.Color('#FFFFFF');

/**
 * Rock impact burst: grey stone chips + white splash flying out from the duck for ~0.7 s after a
 * rock hit (purely cosmetic). Emits ONCE per hit into the global particle ring (Requests #11/#12).
 */
export function RockImpactFx() {
  const last = useRef(0);
  useFrame(() => {
    if (sim.rockHitAt === last.current) return;
    last.current = sim.rockHitAt;
    if (sim.rockHitAt === 0) return;
    for (let i = 0; i < ROCK_CHIPS; i++) {
      const a = (i / ROCK_CHIPS) * Math.PI * 2 + Math.random() * 0.6;
      const sp = 2.2 + Math.random() * 2.8;
      const c = i % 2 === 0 ? CHIP_GREY : CHIP_WHITE;
      emitParticle({ x: sim.x, y: 0.3, z: sim.z, vx: Math.cos(a) * sp, vy: 2.5 + Math.random() * 3.5, vz: Math.sin(a) * sp, r: c.r, g: c.g, b: c.b, size: 0.3, life: ROCK_FX_MS / 1000, gravity: 4.9, at: sim.rockHitAt });
    }
  });
  return null;
}

const BURST_N = FX_BURST_PARTICLES; // Request #12: 46 → 8 (mine / meteor burst = a handful of sparks)
const BURST_MS = 700;

/**
 * Explosion burst around the local duck (Thủy Lôi Gai / meteor impact): a handful of fire-coloured sparks
 * flying outward and up with gravity, fading over ~0.7 s. Emits ONCE per hit into the global particle ring
 * (Requests #11/#12: ≤ FX_BURST_PARTICLES sparks, no meshes mounted); replays whenever `sim[trigger]` changes.
 */
export function BurstFx({ trigger, colors }: { trigger: 'mineHitAt' | 'meteorHitAt'; colors: string[] }) {
  const palette = useMemo(() => colors.map((c) => new THREE.Color(c)), [colors]);
  const last = useRef(0);
  useFrame(() => {
    const hitAt = sim[trigger];
    if (hitAt === last.current) return;
    last.current = hitAt;
    if (hitAt === 0) return;
    for (let i = 0; i < BURST_N; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 2.5 + Math.random() * 5;
      const c = palette[i % palette.length];
      emitParticle({ x: sim.x, y: 0.3, z: sim.z, vx: Math.cos(a) * sp, vy: 3 + Math.random() * 6, vz: Math.sin(a) * sp, r: c.r, g: c.g, b: c.b, size: 0.55, life: BURST_MS / 1000, gravity: 9, at: hitAt });
    }
  });
  return null;
}

const HALO_GEO = (() => {
  const g = new THREE.RingGeometry(SELF_MARKER.haloInner, SELF_MARKER.haloOuter, 56);
  g.rotateX(-Math.PI / 2);
  return g;
})();
/**
 * forward-pointing chevron (shape +y → world −z after rotateX) sitting on the ring's front edge.
 * Wide enough that its arms show on both sides of the duck body from the chase camera.
 */
const CHEVRON_GEO = (() => {
  const s = new THREE.Shape();
  s.moveTo(-0.85, -0.1);
  s.lineTo(0, 0.62);
  s.lineTo(0.85, -0.1);
  s.lineTo(0.58, -0.1);
  s.lineTo(0, 0.3);
  s.lineTo(-0.58, -0.1);
  s.closePath();
  const g = new THREE.ShapeGeometry(s);
  g.rotateX(-Math.PI / 2);
  return g;
})();

/**
 * Request #11 — the LOCAL player's ground-level self-marker (replaces the overhead "… · Bạn" tag):
 * a crisp, gently pulsing golden ring flat on the water (y = 0.03) around the duck's waterline with
 * a small forward-pointing chevron notch. Nothing rises above the surface → zero sightline block.
 */
export function SelfHalo() {
  const ring = useRef<THREE.Mesh>(null);
  const chevron = useRef<THREE.Mesh>(null);
  const ringMat = useMemo(() => new THREE.MeshBasicMaterial({ color: SELF_MARKER.halo, transparent: true, opacity: 0.8, depthWrite: false, toneMapped: false, side: THREE.DoubleSide }), []);
  const chevronMat = useMemo(() => new THREE.MeshBasicMaterial({ color: '#FFF7CC', transparent: true, opacity: 0.95, depthWrite: false, toneMapped: false, side: THREE.DoubleSide }), []);
  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    const pulse = 0.5 + 0.5 * Math.sin(t * 2.6);
    ringMat.opacity = 0.6 + pulse * 0.3;
    if (ring.current) {
      const k = 1 + pulse * 0.035;
      ring.current.scale.set(k, 1, k);
    }
    if (chevron.current) chevron.current.position.z = -1.62 - pulse * 0.1;
    chevronMat.opacity = 0.7 + pulse * 0.3;
  });
  return (
    <group>
      <mesh ref={ring} geometry={HALO_GEO} material={ringMat} position={[0, 0.03, 0]} scale={[1, 1, 1.3]} renderOrder={2} />
      <mesh ref={chevron} geometry={CHEVRON_GEO} material={chevronMat} position={[0, 0.035, -1.62]} renderOrder={2} />
    </group>
  );
}
