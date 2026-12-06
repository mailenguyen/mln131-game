import { useMemo, useRef, type MutableRefObject } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { AccessoryId, EffectKind } from '@shared/types';
import { SELF_MARKER } from '@shared/constants';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { blobShadowTexture } from './labels';

/** Visual state kinds: server effects + local obstacle reactions */
export type AnimFx = EffectKind | 'stumble' | 'pad';

/** Per-frame animation inputs, written by the owner of the duck (local sim / remote interpolation) */
export interface DuckAnim {
  speedRatio: number; // current speed / base speed
  fxKind: AnimFx | null;
  steer: number; // -1..1
  shield: boolean;
  /** 0..1 = progress of the whirlpool 360° spin (eased); undefined / <0 = not spinning */
  spin?: number;
  /** ramp jump: vertical velocity (m/s) → nose up while rising, down while falling */
  vy?: number;
  /** ramp jump: current height above the water (0 = swimming) */
  air?: number;
}

export const IDLE_ANIM: DuckAnim = { speedRatio: 1, fxKind: null, steer: 0, shield: false };

const ORANGE = '#FF8C1A';

// ---- shared geometries (one BufferGeometry per part, reused by all 30 ducks — Request #11) ----
function makeStarGeometry(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  const outer = 0.17;
  const inner = 0.075;
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = (i / 10) * Math.PI * 2 - Math.PI / 2;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.06, bevelEnabled: false });
  geo.center();
  return geo;
}
/** place a clone of `g` by position / euler rotation / scale and bake it into the geometry */
function placed(g: THREE.BufferGeometry, pos: [number, number, number], rot: [number, number, number] = [0, 0, 0], scl: [number, number, number] = [1, 1, 1]): THREE.BufferGeometry {
  const c = g.clone();
  const m = new THREE.Matrix4().compose(new THREE.Vector3(...pos), new THREE.Quaternion().setFromEuler(new THREE.Euler(...rot)), new THREE.Vector3(...scl));
  c.applyMatrix4(m);
  return c;
}
const BODY = new THREE.SphereGeometry(0.55, 24, 18);
const HEAD = new THREE.SphereGeometry(0.36, 24, 18);
const TAIL = new THREE.ConeGeometry(0.17, 0.42, 12);
const NECK = new THREE.CylinderGeometry(0.2, 0.27, 0.45, 16);
const EYE = new THREE.SphereGeometry(0.065, 10, 8);
const CROWN_BAND = new THREE.CylinderGeometry(0.22, 0.19, 0.18, 16, 1, true);
const CROWN_SPIKE = new THREE.ConeGeometry(0.045, 0.12, 6);
/** merge same-material parts into one draw call (falls back to the first part if the merge fails) */
const merge = (parts: THREE.BufferGeometry[]): THREE.BufferGeometry => (mergeGeometries(parts) as THREE.BufferGeometry | null) ?? parts[0];
const GEO = {
  // merged static parts (same material → one draw call each): body + tail, head + neck, both eyes, crown band + spikes
  bodyTail: merge([placed(BODY, [0, 0.28, 0], [0, 0, 0], [1, 0.78, 1.35]), placed(TAIL, [0, 0.5, 0.68], [0.95, 0, 0])]),
  headNeck: merge([HEAD, placed(NECK, [0, -0.25, 0.14], [0.5, 0, 0])]),
  eyes: merge([placed(EYE, [-0.21, 0.08, -0.27]), placed(EYE, [0.21, 0.08, -0.27])]),
  crown: (() => {
    const parts: THREE.BufferGeometry[] = [CROWN_BAND];
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      parts.push(placed(CROWN_SPIKE, [Math.cos(a) * 0.2, 0.14, Math.sin(a) * 0.2]));
    }
    return merge(parts);
  })(),
  // bare spheres reused by the warm rim shells of the local duck
  body: BODY,
  head: HEAD,
  wing: new THREE.SphereGeometry(0.4, 16, 12),
  foot: new THREE.SphereGeometry(0.16, 12, 8),
  beak: new THREE.ConeGeometry(0.15, 0.4, 14),
  cap: new THREE.CylinderGeometry(0.27, 0.3, 0.16, 20),
  capBrim: new THREE.BoxGeometry(0.34, 0.04, 0.3),
  glassLens: new THREE.BoxGeometry(0.2, 0.13, 0.06),
  glassBridge: new THREE.BoxGeometry(0.14, 0.03, 0.04),
  shieldSphere: new THREE.SphereGeometry(1.25, 24, 16),
  shieldWire: new THREE.IcosahedronGeometry(1.35, 1),
  seaweed: new THREE.SphereGeometry(0.22, 8, 6),
  seaweedRing: new THREE.RingGeometry(0.7, 0.95, 32),
  foam: new THREE.RingGeometry(0.75, 1.05, 32),
  star: makeStarGeometry(),
  blob: (() => {
    const g = new THREE.PlaneGeometry(1, 1);
    g.rotateX(-Math.PI / 2);
    return g;
  })(),
};

// ---- shared materials (cached per body colour; the fixed-colour parts are singletons) ----
const MAT = {
  orange: new THREE.MeshStandardMaterial({ color: ORANGE, roughness: 0.5 }),
  beak: new THREE.MeshStandardMaterial({ color: ORANGE, roughness: 0.45 }),
  eye: new THREE.MeshStandardMaterial({ color: '#1b1b1b', roughness: 0.3 }),
  cap: new THREE.MeshStandardMaterial({ color: '#E63946', roughness: 0.6 }),
  glasses: new THREE.MeshStandardMaterial({ color: '#111111', roughness: 0.25 }),
  crown: new THREE.MeshStandardMaterial({ color: '#FFC300', metalness: 0.6, roughness: 0.3, side: THREE.DoubleSide }),
  crownSelf: new THREE.MeshStandardMaterial({ color: SELF_MARKER.crown, emissive: SELF_MARKER.crown, emissiveIntensity: 0.35, metalness: 0.5, roughness: 0.3, side: THREE.DoubleSide }),
  star: new THREE.MeshBasicMaterial({ color: '#FFE14D' }),
  shieldA: new THREE.MeshBasicMaterial({ color: '#7CFFE9', transparent: true, opacity: 0.16, depthWrite: false }),
  shieldB: new THREE.MeshBasicMaterial({ color: '#FFE98A', wireframe: true, transparent: true, opacity: 0.35 }),
  seaweed: new THREE.MeshStandardMaterial({ color: '#3E9B4F', roughness: 0.8 }),
  seaweedRing: new THREE.MeshBasicMaterial({ color: '#5BD36B', transparent: true, opacity: 0.5, depthWrite: false }),
  /** warm rim highlight shells around the LOCAL duck's body / head (back faces → a thin golden edge) */
  rim: new THREE.MeshBasicMaterial({ color: SELF_MARKER.rim, transparent: true, opacity: 0.55, side: THREE.BackSide, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }),
  blob: new THREE.MeshBasicMaterial({ map: blobShadowTexture(), transparent: true, depthWrite: false, toneMapped: false }),
};
const bodyMats = new Map<string, { body: THREE.MeshStandardMaterial; wing: THREE.MeshStandardMaterial }>();
function bodyMaterials(color: string) {
  let m = bodyMats.get(color);
  if (!m) {
    const wingColor = new THREE.Color(color).multiplyScalar(0.82);
    m = {
      body: new THREE.MeshStandardMaterial({ color, roughness: 0.55 }),
      wing: new THREE.MeshStandardMaterial({ color: wingColor, roughness: 0.6 }),
    };
    bodyMats.set(color, m);
  }
  return m;
}

interface DuckProps {
  color: string;
  accessory?: AccessoryId;
  animRef?: MutableRefObject<DuckAnim>;
  scale?: number;
  /**
   * LOCAL duck (Request #11): a compact golden crown on top of the head + a warm golden rim on the
   * body — the self-markers that replaced the view-blocking overhead nametag.
   */
  self?: boolean;
}

/**
 * Procedural low-poly duck (faces -Z). Purely visual — the owner drives animation
 * through `animRef`. Includes buff/debuff/obstacle visuals: turbo wing-flap & bow-lift,
 * spinning stars (stun), seaweed (slow), dizzy sway (Loạng Choạng), log stumble,
 * boost-pad surge and the glowing shield aura.
 * Performance (Request #11): every geometry / material is shared between ducks, no shadow casting —
 * a flat dark blob under the body stands in for the shadow.
 */
export function Duck({ color, accessory = 'none', animRef, scale = 1, self = false }: DuckProps) {
  const root = useRef<THREE.Group>(null);
  const head = useRef<THREE.Group>(null);
  const wingL = useRef<THREE.Group>(null);
  const wingR = useRef<THREE.Group>(null);
  const footL = useRef<THREE.Mesh>(null);
  const footR = useRef<THREE.Mesh>(null);
  const stars = useRef<THREE.Group>(null);
  const shield = useRef<THREE.Group>(null);
  const seaweed = useRef<THREE.Group>(null);
  const ring = useRef<THREE.Mesh>(null);
  const fallback = useRef<DuckAnim>(IDLE_ANIM);
  const anim = animRef ?? fallback;

  const shared = bodyMaterials(color);
  // the local duck's body gets a faint warm emissive so it reads as "me" even at a glance
  const mats = useMemo(() => {
    if (!self) return shared;
    return {
      body: new THREE.MeshStandardMaterial({ color, roughness: 0.55, emissive: SELF_MARKER.rim, emissiveIntensity: 0.1 }),
      wing: shared.wing,
    };
  }, [color, self, shared]);
  /** the waterline foam ring is the only per-duck material whose opacity animates */
  const ringMat = useMemo(() => new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.3, depthWrite: false }), []);
  const ringScale = useMemo(() => new THREE.Vector3(1, 1.3, 1), []);

  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    const a = anim.current;
    const fx = a.fxKind;
    const stunned = fx === 'stun';
    const slowed = fx === 'slow' || fx === 'siphoned';
    const wobbling = fx === 'wobble';
    const stumbled = fx === 'stumble';
    const turbo = fx === 'turbo' || fx === 'siphon' || fx === 'pad';
    const moving = !stunned && a.speedRatio > 0.05;
    const paddle = moving ? t * (5 + a.speedRatio * 4) : t * 1.2;

    if (root.current) {
      root.current.position.y = Math.sin(t * 2.4) * 0.05 + (turbo ? 0.1 : 0);
      let roll = -a.steer * 0.3;
      if (slowed) roll += Math.sin(t * 9) * 0.12;
      if (stunned) roll += Math.sin(t * 3) * 0.08;
      if (wobbling) roll += Math.sin(t * 7) * 0.22;
      if (stumbled) roll += Math.sin(t * 22) * 0.16;
      root.current.rotation.z = THREE.MathUtils.lerp(root.current.rotation.z, roll, 0.25);
      const jumpPitch = THREE.MathUtils.clamp((a.vy ?? 0) * 0.12, -0.3, 0.35);
      const pitch = (stumbled ? 0.32 : turbo ? -0.2 : slowed ? 0.12 : 0) + jumpPitch;
      root.current.rotation.x = THREE.MathUtils.lerp(root.current.rotation.x, pitch, (a.air ?? 0) > 0.02 ? 0.4 : 0.15);
      // whirlpool core: one full eased 360° turn around the vertical axis
      const spinP = a.spin ?? -1;
      const spinning = spinP >= 0 && spinP < 1;
      const spinAngle = spinning ? (1 - Math.pow(1 - spinP, 3)) * Math.PI * 2 : 0;
      root.current.rotation.y = spinning
        ? spinAngle
        : stunned
        ? Math.sin(t * 4) * 0.25
        : wobbling
        ? Math.sin(t * 7) * 0.35
        : stumbled
        ? Math.sin(t * 18) * 0.12
        : -a.steer * 0.25;
      if (spinning) {
        root.current.rotation.z = Math.sin(spinP * Math.PI) * 0.35; // lean into the spin
        root.current.position.y -= Math.sin(spinP * Math.PI) * 0.25; // sucked down a little
      }
    }
    if (head.current) {
      head.current.rotation.z = stunned ? Math.sin(t * 6) * 0.22 : wobbling ? Math.sin(t * 9) * 0.25 : 0;
      head.current.rotation.x = turbo ? -0.15 : stumbled ? 0.3 : Math.sin(t * 2.4 + 1) * 0.04;
    }
    if (wingL.current && wingR.current) {
      const flap = stunned || stumbled ? 0 : (a.air ?? 0) > 0.02 ? Math.sin(t * 30) * 0.8 + 0.45 : turbo ? Math.sin(t * 26) * 0.7 + 0.35 : Math.sin(paddle) * 0.08;
      wingL.current.rotation.z = -(0.2 + flap);
      wingR.current.rotation.z = 0.2 + flap;
    }
    if (footL.current && footR.current) {
      const k = moving ? Math.sin(paddle) * 0.16 : 0;
      footL.current.position.z = 0.2 + k;
      footR.current.position.z = 0.2 - k;
    }
    if (stars.current) {
      stars.current.visible = stunned || wobbling;
      stars.current.rotation.y = t * (wobbling ? 6 : 4);
      stars.current.position.y = 1.6 + Math.sin(t * 5) * 0.05;
      stars.current.scale.setScalar(wobbling ? 0.7 : 1);
    }
    if (shield.current) {
      shield.current.visible = a.shield;
      shield.current.scale.setScalar(1 + Math.sin(t * 4) * 0.05);
      shield.current.rotation.y = t * 0.8;
      shield.current.rotation.x = Math.sin(t * 0.7) * 0.2;
    }
    if (seaweed.current) {
      seaweed.current.visible = fx === 'slow';
      seaweed.current.rotation.y = t * 0.5;
    }
    if (ring.current) {
      ringMat.opacity = 0.22 + Math.sin(t * 3) * 0.06 + (moving ? a.speedRatio * 0.06 : 0) + (fx === 'pad' ? 0.25 : 0);
    }
  });

  return (
    <group ref={root} scale={scale}>
      {/* flat dark blob "shadow" on the water (no shadow maps — Request #11) */}
      <mesh geometry={GEO.blob} material={MAT.blob} position={[0, 0.025, 0]} scale={[2.1, 1, 2.6]} />

      {/* body + tail (merged) */}
      <mesh geometry={GEO.bodyTail} material={mats.body} />
      {/* wings (pivot at the shoulder) */}
      <group ref={wingL} position={[-0.45, 0.48, 0.05]}>
        <mesh geometry={GEO.wing} material={mats.wing} position={[-0.08, -0.12, 0.1]} scale={[0.35, 0.55, 1]} />
      </group>
      <group ref={wingR} position={[0.45, 0.48, 0.05]}>
        <mesh geometry={GEO.wing} material={mats.wing} position={[0.08, -0.12, 0.1]} scale={[0.35, 0.55, 1]} />
      </group>
      {/* paddling feet */}
      <mesh ref={footL} geometry={GEO.foot} material={MAT.orange} position={[-0.22, -0.05, 0.2]} scale={[1, 0.35, 1.5]} />
      <mesh ref={footR} geometry={GEO.foot} material={MAT.orange} position={[0.22, -0.05, 0.2]} scale={[1, 0.35, 1.5]} />

      {/* head */}
      <group ref={head} position={[0, 0.92, -0.5]}>
        <mesh geometry={GEO.headNeck} material={mats.body} />
        <mesh geometry={GEO.beak} material={MAT.beak} position={[0, -0.06, -0.4]} rotation={[-Math.PI / 2, 0, 0]} scale={[1, 1, 0.55]} />
        <mesh geometry={GEO.eyes} material={MAT.eye} />

        {accessory === 'cap' && (
          <group position={[0, 0.26, 0]}>
            <mesh geometry={GEO.cap} material={MAT.cap} />
            <mesh geometry={GEO.capBrim} material={MAT.cap} position={[0, -0.04, -0.32]} rotation={[0.15, 0, 0]} />
          </group>
        )}
        {accessory === 'glasses' && (
          <group position={[0, 0.08, -0.31]}>
            <mesh geometry={GEO.glassLens} material={MAT.glasses} position={[-0.17, 0, 0]} />
            <mesh geometry={GEO.glassLens} material={MAT.glasses} position={[0.17, 0, 0]} />
            <mesh geometry={GEO.glassBridge} material={MAT.glasses} />
          </group>
        )}
        {accessory === 'crown' && <CrownHead material={MAT.crown} scale={1} />}
        {/* Request #11: compact golden crown on the LOCAL duck — sits on the head, below the forward sightline */}
        {self && accessory !== 'crown' && <CrownHead material={MAT.crownSelf} scale={SELF_MARKER.crownScale} />}
      </group>

      {/* Request #11: warm rim shells (back faces only → a thin golden edge around the silhouette) */}
      {self && (
        <>
          <mesh geometry={GEO.body} material={MAT.rim} position={[0, 0.28, 0]} scale={[1.06, 0.78 * 1.06, 1.35 * 1.04]} />
          <mesh geometry={GEO.head} material={MAT.rim} position={[0, 0.92, -0.5]} scale={1.07} />
        </>
      )}

      {/* dizzy / wobble stars */}
      <group ref={stars} visible={false}>
        {[0, 1, 2].map((i) => {
          const a = (i / 3) * Math.PI * 2;
          return <mesh key={i} geometry={GEO.star} material={MAT.star} position={[Math.cos(a) * 0.45, 0, Math.sin(a) * 0.45]} rotation={[0.4, -a, 0]} />;
        })}
      </group>

      {/* golden shield aura */}
      <group ref={shield} visible={false} position={[0, 0.55, 0]}>
        <mesh geometry={GEO.shieldSphere} material={MAT.shieldA} />
        <mesh geometry={GEO.shieldWire} material={MAT.shieldB} />
      </group>

      {/* seaweed (slow) */}
      <group ref={seaweed} visible={false} position={[0, 0.05, 0]}>
        {[0, 1, 2, 3, 4].map((i) => {
          const a = (i / 5) * Math.PI * 2;
          return (
            <mesh key={i} geometry={GEO.seaweed} material={MAT.seaweed} position={[Math.cos(a) * 0.55, 0.12, Math.sin(a) * 0.72]} rotation={[0.3, a, 0.2]} scale={[0.5, 1.2, 0.5]} />
          );
        })}
        <mesh geometry={GEO.seaweedRing} material={MAT.seaweedRing} rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.02, 0]} scale={ringScale} />
      </group>

      {/* foam ring at the waterline */}
      <mesh ref={ring} geometry={GEO.foam} material={ringMat} position={[0, 0.02, 0]} rotation={[-Math.PI / 2, 0, 0]} scale={ringScale} />
    </group>
  );
}

/** Low-poly golden crown (band + five spikes merged into one mesh); `scale` keeps the self-marker version compact */
function CrownHead({ material, scale }: { material: THREE.Material; scale: number }) {
  return (
    <group position={[0, 0.3, 0]} scale={scale}>
      <mesh geometry={GEO.crown} material={material} />
    </group>
  );
}
