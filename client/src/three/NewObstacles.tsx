import { useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { obstacleX, paddleAngle, type TrackLayout } from '@shared/types';
import { ICE_COLORS, MINE_BLINK_MS, MINE_COLORS, PADDLE_COLORS, RAMP_COLORS } from '@shared/constants';
import { sim } from '../sim';
import { packWindow, windowRange } from './window';

const dummy = new THREE.Object3D();
const UP = new THREE.Vector3(0, 1, 0);

function setInstance(m: THREE.InstancedMesh, i: number, x: number, y: number, z: number, sx = 1, sy = 1, sz = 1, rx = 0, ry = 0, rz = 0) {
  dummy.position.set(x, y, z);
  dummy.rotation.set(rx, ry, rz);
  dummy.scale.set(sx, sy, sz);
  dummy.updateMatrix();
  m.setMatrixAt(i, dummy.matrix);
}

/** Mine blink curve (shared by every mine): lit ≈ 35 % of the cycle, quick fade, then dark */
const mineBlink = (t: number) => {
  const k = ((t * 1000) % MINE_BLINK_MS) / MINE_BLINK_MS;
  if (k < 0.35) return 1;
  if (k < 0.55) return 1 - (k - 0.35) / 0.2;
  return 0;
};

/** Six spikes per mine, pointing along ±x / ±y / ±z */
const SPIKE_DIRS: { v: [number, number, number]; rot: [number, number, number] }[] = [
  { v: [0, 1, 0], rot: [0, 0, 0] },
  { v: [0, -1, 0], rot: [Math.PI, 0, 0] },
  { v: [1, 0, 0], rot: [0, 0, -Math.PI / 2] },
  { v: [-1, 0, 0], rot: [0, 0, Math.PI / 2] },
  { v: [0, 0, 1], rot: [Math.PI / 2, 0, 0] },
  { v: [0, 0, -1], rot: [-Math.PI / 2, 0, 0] },
];
const SPIKES_PER_MINE = SPIKE_DIRS.length;

/** Wedge: rises toward −z (direction of travel), extruded along x by `w`, 1 unit long/deep */
function makeRampGeometry(): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(-0.5, 0);
  s.lineTo(0.5, 0);
  s.lineTo(0.5, 0.3); // lip height factor (scaled by d → 4.2 m deep ≈ 1.25 m tall)
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: 1, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.03, bevelSegments: 1 });
  g.translate(0, 0, -0.5); // centre the extrusion
  g.rotateY(Math.PI / 2); // shape x → world −z (high end forward), extrusion → world x
  return g;
}

/**
 * Thủy Lôi Gai (spiked mines), Guồng Nước (rotating paddle bars), Vệt Băng Tăng Tốc (ice
 * strips) and Cầu Sóng Nhảy Vọt (wave ramps). Everything moves/rotates from the shared match
 * clock, so what you see is exactly what the server's bots collide with.
 */
export function NewObstacles({ layout }: { layout: TrackLayout }) {
  const mines = useMemo(() => layout.obstacles.filter((o) => o.kind === 'mine'), [layout]);
  const paddles = useMemo(() => layout.obstacles.filter((o) => o.kind === 'paddle'), [layout]);
  const ices = useMemo(() => layout.obstacles.filter((o) => o.kind === 'ice'), [layout]);
  const ramps = useMemo(() => layout.obstacles.filter((o) => o.kind === 'ramp'), [layout]);
  /** z keys (sorted descending like the layout) → the active window is a contiguous index range */
  const zKeys = useMemo(
    () => ({
      mines: Float64Array.from(mines, (o) => o.z),
      paddles: Float64Array.from(paddles, (o) => o.z),
      ices: Float64Array.from(ices, (o) => o.z),
      ramps: Float64Array.from(ramps, (o) => o.z),
    }),
    [mines, paddles, ices, ramps],
  );

  const bodyRef = useRef<THREE.InstancedMesh>(null);
  const spikeRef = useRef<THREE.InstancedMesh>(null);
  const lightRef = useRef<THREE.InstancedMesh>(null);
  const hubRef = useRef<THREE.InstancedMesh>(null);
  const barRef = useRef<THREE.InstancedMesh>(null);
  const bladeRef = useRef<THREE.InstancedMesh>(null);
  const sweepRef = useRef<THREE.InstancedMesh>(null);
  const iceRef = useRef<THREE.InstancedMesh>(null);
  const iceEdgeRef = useRef<THREE.InstancedMesh>(null);
  const rampRef = useRef<THREE.InstancedMesh>(null);
  const rampGlowRef = useRef<THREE.InstancedMesh>(null);

  const geos = useMemo(
    () => ({
      body: new THREE.IcosahedronGeometry(1, 0),
      spike: (() => {
        const g = new THREE.ConeGeometry(0.16, 0.55, 5);
        g.translate(0, 0.27, 0); // base at the body surface
        return g;
      })(),
      light: new THREE.SphereGeometry(0.16, 8, 6),
      hub: new THREE.CylinderGeometry(0.6, 0.7, 1.0, 10),
      bar: new THREE.BoxGeometry(1, 0.45, 0.5), // scaled to w along x
      blade: new THREE.BoxGeometry(1.5, 1.0, 0.28),
      sweep: (() => {
        const g = new THREE.RingGeometry(0.9, 1, 48);
        g.rotateX(-Math.PI / 2);
        return g;
      })(),
      sheet: new THREE.BoxGeometry(1, 0.1, 1),
      edge: new THREE.BoxGeometry(1, 0.05, 1),
      ramp: makeRampGeometry(),
      rampGlow: (() => {
        const g = new THREE.PlaneGeometry(1, 1);
        g.rotateX(-Math.PI / 2);
        return g;
      })(),
    }),
    [],
  );

  // static parts: hubs, sweep rings, ice sheets, ramps (set once for the whole track; packed per frame)
  useLayoutEffect(() => {
    hubRef.current?.instanceMatrix && paddles.forEach((o, i) => setInstance(hubRef.current!, i, o.x, 0.45, o.z));
    hubRef.current && (hubRef.current.instanceMatrix.needsUpdate = true);
    sweepRef.current && paddles.forEach((o, i) => setInstance(sweepRef.current!, i, o.x, 0.04, o.z, o.w / 2, 1, o.w / 2));
    sweepRef.current && (sweepRef.current.instanceMatrix.needsUpdate = true);
    iceRef.current && ices.forEach((o, i) => setInstance(iceRef.current!, i, o.x, 0.08, o.z, o.w, 1, o.d));
    iceRef.current && (iceRef.current.instanceMatrix.needsUpdate = true);
    iceEdgeRef.current && ices.forEach((o, i) => setInstance(iceEdgeRef.current!, i, o.x, 0.03, o.z, o.w + 0.22, 1, o.d + 0.22));
    iceEdgeRef.current && (iceEdgeRef.current.instanceMatrix.needsUpdate = true);
    rampRef.current && ramps.forEach((o, i) => setInstance(rampRef.current!, i, o.x, 0.02, o.z, o.w, o.d, o.d));
    rampRef.current && (rampRef.current.instanceMatrix.needsUpdate = true);
    rampGlowRef.current && ramps.forEach((o, i) => setInstance(rampGlowRef.current!, i, o.x, 0.05, o.z, o.w + 1.6, 1, o.d + 2.4));
    rampGlowRef.current && (rampGlowRef.current.instanceMatrix.needsUpdate = true);
  }, [mines, paddles, ices, ramps]);

  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    const shared = sim.matchTime(); // shared match clock → identical positions on every client & the server

    // static sets: pack the in-window slice
    if (hubRef.current) packWindow(hubRef.current, zKeys.paddles);
    if (sweepRef.current) packWindow(sweepRef.current, zKeys.paddles);
    if (iceRef.current) packWindow(iceRef.current, zKeys.ices);
    if (iceEdgeRef.current) packWindow(iceEdgeRef.current, zKeys.ices);
    if (rampRef.current) packWindow(rampRef.current, zKeys.ramps);
    if (rampGlowRef.current) packWindow(rampGlowRef.current, zKeys.ramps);

    // --- mines: bob, slow spin, pulsing light (in-window only) ---
    if (bodyRef.current) {
      const blink = mineBlink(t);
      const [lo, hi] = windowRange(zKeys.mines);
      const n = hi - lo;
      bodyRef.current.count = n;
      if (spikeRef.current) spikeRef.current.count = n * SPIKES_PER_MINE;
      if (lightRef.current) lightRef.current.count = n;
      for (let i = lo; i < hi; i++) {
        const o = mines[i];
        const slot = i - lo;
        const x = obstacleX(o, shared);
        const y = 0.08 + Math.sin(t * 2.1 + o.phase) * 0.07;
        setInstance(bodyRef.current!, slot, x, y, o.z, o.r, o.r, o.r, 0, t * 0.6 + o.phase, 0);
        for (let k = 0; k < SPIKES_PER_MINE; k++) {
          const d = SPIKE_DIRS[k];
          setInstance(spikeRef.current!, slot * SPIKES_PER_MINE + k, x + d.v[0] * o.r * 0.92, y + d.v[1] * o.r * 0.92, o.z + d.v[2] * o.r * 0.92, o.r / 0.55, o.r / 0.55, o.r / 0.55, d.rot[0], d.rot[1], d.rot[2]);
        }
        // blink: the whole mine flashes dark-red → bright-red on a shared cadence (MINE_BLINK_MS)
        const pulse = 0.55 + blink * 0.6;
        setInstance(lightRef.current!, slot, x, y + o.r * 0.35, o.z + o.r * 0.75, pulse, pulse, pulse);
      }
      if (n > 0) {
        bodyRef.current.instanceMatrix.needsUpdate = true;
        spikeRef.current && (spikeRef.current.instanceMatrix.needsUpdate = true);
        lightRef.current && (lightRef.current.instanceMatrix.needsUpdate = true);
      }
      const bodyMat = bodyRef.current.material as THREE.MeshLambertMaterial;
      bodyMat.emissiveIntensity = 0.15 + blink * 0.85;
      bodyMat.emissive.set(blink > 0.5 ? MINE_COLORS.bodyEmissive : '#3B0A0A');
      if (lightRef.current) (lightRef.current.material as THREE.MeshBasicMaterial).opacity = 0.35 + blink * 0.65;
    }
    // --- paddles: the bar + its two blades turn around the hub (in-window only) ---
    if (barRef.current) {
      const [lo, hi] = windowRange(zKeys.paddles);
      const n = hi - lo;
      barRef.current.count = n;
      if (bladeRef.current) bladeRef.current.count = n * 2;
      for (let i = lo; i < hi; i++) {
        const o = paddles[i];
        const slot = i - lo;
        const a = paddleAngle(o, shared);
        const ry = -a; // bar direction (cos a, 0, sin a) = local +x rotated by −a around y
        setInstance(barRef.current!, slot, o.x, 0.42, o.z, o.w, 1, 1, 0, ry, 0);
        const cx = Math.cos(a);
        const cz = Math.sin(a);
        const off = o.w / 2 - 0.75;
        setInstance(bladeRef.current!, slot * 2, o.x + cx * off, 0.45, o.z + cz * off, 1, 1, 1, 0, ry, 0);
        setInstance(bladeRef.current!, slot * 2 + 1, o.x - cx * off, 0.45, o.z - cz * off, 1, 1, 1, 0, ry, 0);
      }
      if (n > 0) {
        barRef.current.instanceMatrix.needsUpdate = true;
        bladeRef.current && (bladeRef.current.instanceMatrix.needsUpdate = true);
      }
    }
    // --- ice & ramps: gentle glow pulse ---
    if (iceRef.current) (iceRef.current.material as THREE.MeshLambertMaterial).emissiveIntensity = 0.3 + Math.sin(t * 2.4) * 0.15;
    if (rampRef.current) (rampRef.current.material as THREE.MeshLambertMaterial).emissiveIntensity = 0.55 + Math.sin(t * 3.2) * 0.2;
    if (rampGlowRef.current) (rampGlowRef.current.material as THREE.MeshBasicMaterial).opacity = 0.22 + Math.sin(t * 3.2) * 0.1;
  });

  const mesh = (count: number, geo: THREE.BufferGeometry, ref: RefObject<THREE.InstancedMesh>, material: ReactNode) =>
    count > 0 ? (
      <instancedMesh ref={ref} args={[geo, undefined, count]} frustumCulled={false}>
        {material}
      </instancedMesh>
    ) : null;

  return (
    <group>
      {/* Thủy Lôi Gai — black spiked spheres with a pulsing red light */}
      {mesh(mines.length, geos.body, bodyRef, <meshLambertMaterial color={MINE_COLORS.body} emissive={MINE_COLORS.bodyEmissive} emissiveIntensity={0.5} flatShading />)}
      {mesh(mines.length * SPIKES_PER_MINE, geos.spike, spikeRef, <meshLambertMaterial color={MINE_COLORS.spikes} flatShading />)}
      {mesh(mines.length, geos.light, lightRef, <meshBasicMaterial color={MINE_COLORS.light} transparent opacity={0.9} toneMapped={false} />)}

      {/* Guồng Nước — wooden hub + turning bar with two blades; faint ring marks the swept disc */}
      {mesh(paddles.length, geos.sweep, sweepRef, <meshBasicMaterial color="#FFFFFF" transparent opacity={0.22} depthWrite={false} toneMapped={false} side={THREE.DoubleSide} />)}
      {mesh(paddles.length, geos.hub, hubRef, <meshLambertMaterial color={PADDLE_COLORS.hub} />)}
      {mesh(paddles.length, geos.bar, barRef, <meshLambertMaterial color={PADDLE_COLORS.wood} />)}
      {mesh(paddles.length * 2, geos.blade, bladeRef, <meshLambertMaterial color={PADDLE_COLORS.blade} />)}

      {/* Vệt Băng Tăng Tốc — translucent cyan sheet with a bright edge */}
      {mesh(ices.length, geos.edge, iceEdgeRef, <meshBasicMaterial color={ICE_COLORS.edge} transparent opacity={0.7} depthWrite={false} toneMapped={false} />)}
      {mesh(ices.length, geos.sheet, iceRef, <meshLambertMaterial color={ICE_COLORS.sheet} emissive={ICE_COLORS.glow} emissiveIntensity={0.3} transparent opacity={0.78} depthWrite={false} />)}

      {/* Cầu Sóng Nhảy Vọt — glowing cyan wedge over a soft glow patch */}
      {mesh(ramps.length, geos.rampGlow, rampGlowRef, <meshBasicMaterial color={RAMP_COLORS.glow} transparent opacity={0.25} depthWrite={false} toneMapped={false} />)}
      {mesh(ramps.length, geos.ramp, rampRef, <meshLambertMaterial color={RAMP_COLORS.body} emissive={RAMP_COLORS.glow} emissiveIntensity={0.6} transparent opacity={0.9} flatShading />)}
    </group>
  );
}
