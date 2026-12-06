import { useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { obstacleX, obstacleVX, type TrackLayout } from '@shared/types';
import { PAD_COLORS, WHIRL_COLORS, WHIRL_PULL_RADIUS_MULT } from '@shared/constants';
import { sim } from '../sim';
import { packWindow, windowRange } from './window';
import { blobShadowTexture } from './labels';

const dummy = new THREE.Object3D();
const tmpColor = new THREE.Color();
const PAD_BASE = new THREE.Color(PAD_COLORS.base);
const PAD_PULSE = new THREE.Color(PAD_COLORS.pulse);
const BORDER_BASE = new THREE.Color(PAD_COLORS.border);
const BORDER_PULSE = new THREE.Color(PAD_COLORS.borderPulse);

const PARTICLES_PER_WHIRL = 8;
const SPARKS_PER_PAD = 8;

function setInstance(
  m: THREE.InstancedMesh,
  i: number,
  x: number,
  y: number,
  z: number,
  sx: number,
  sy: number,
  sz: number,
  rx = 0,
  ry = 0,
  rz = 0,
) {
  dummy.position.set(x, y, z);
  dummy.rotation.set(rx, ry, rz);
  dummy.scale.set(sx, sy, sz);
  dummy.updateMatrix();
  m.setMatrixAt(i, dummy.matrix);
}

/** Flat "V" pointing toward -Z (direction of travel), extruded 0.1 upward → a real 3D arrow */
function makeChevronGeometry(): THREE.BufferGeometry {
  const s = new THREE.Shape();
  s.moveTo(-1, 0);
  s.lineTo(0, 0.6);
  s.lineTo(1, 0);
  s.lineTo(1, -0.4);
  s.lineTo(0, 0.2);
  s.lineTo(-1, -0.4);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.14, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.03, bevelSegments: 1 });
  g.rotateX(-Math.PI / 2); // lie flat, thickness upward
  g.translate(0, 0.02, 0);
  return g;
}

/** Dark indigo/purple vortex core with lighter spiral arms and a soft alpha edge */
function makeSpiralTexture(): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const h = size / 2;
  const grad = g.createRadialGradient(h, h, 0, h, h, h);
  grad.addColorStop(0, WHIRL_COLORS.arm);
  grad.addColorStop(0.45, WHIRL_COLORS.mid);
  grad.addColorStop(1, WHIRL_COLORS.core);
  g.fillStyle = grad;
  g.beginPath();
  g.arc(h, h, h, 0, Math.PI * 2);
  g.fill();
  // spiral arms
  g.lineCap = 'round';
  for (let arm = 0; arm < 3; arm++) {
    g.strokeStyle = 'rgba(196,181,253,0.55)';
    g.lineWidth = 7;
    g.beginPath();
    const turns = 1.6;
    const aMax = Math.PI * 2 * turns;
    for (let a = 0; a <= aMax; a += 0.08) {
      const r = 6 + (a / aMax) * (h - 10);
      const ang = a + (arm * Math.PI * 2) / 3;
      const x = h + Math.cos(ang) * r;
      const y = h + Math.sin(ang) * r;
      if (a === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.stroke();
  }
  g.fillStyle = '#DDD6FE';
  g.beginPath();
  g.arc(h, h, 5, 0, Math.PI * 2);
  g.fill();
  // soft alpha edge so the disc blends into the water
  g.globalCompositeOperation = 'destination-in';
  const mask = g.createRadialGradient(h, h, h * 0.8, h, h, h);
  mask.addColorStop(0, 'rgba(0,0,0,1)');
  mask.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = mask;
  g.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Broken white arcs → spinning foam streaks when the ring rotates */
function makeFoamTexture(): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  const h = size / 2;
  g.lineCap = 'round';
  for (let i = 0; i < 120; i++) {
    const rr = h * (0.5 + Math.random() * 0.48);
    const a0 = Math.random() * Math.PI * 2;
    const len = 0.12 + Math.random() * 0.6;
    g.strokeStyle = `rgba(255,255,255,${(0.45 + Math.random() * 0.55).toFixed(2)})`;
    g.lineWidth = 2 + Math.random() * 5;
    g.beginPath();
    g.arc(h, h, rr, a0, a0 + len);
    g.stroke();
  }
  // keep only the outer band (used by rings with inner radius ≥ 0.42 of the outer one)
  g.globalCompositeOperation = 'destination-in';
  const mask = g.createRadialGradient(h, h, 0, h, h, h);
  mask.addColorStop(0, 'rgba(0,0,0,0)');
  mask.addColorStop(0.5, 'rgba(0,0,0,0)');
  mask.addColorStop(0.6, 'rgba(0,0,0,1)');
  mask.addColorStop(0.97, 'rgba(0,0,0,1)');
  mask.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = mask;
  g.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Wake in front of a moving log. The plane is thin along x (across the log's leading face)
 * and long along z (the log's length): u runs across the thin axis, v along the log.
 *  - u: bright at the log side (u≈0), fading outwards (u→1) — the bow wave
 *  - v: fades out at both ends of the log so it hugs it like a real wake
 */
function makeWakeTexture(): THREE.CanvasTexture {
  const w = 64; // across (thin axis)
  const h = 128; // along the log
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  const grad = g.createLinearGradient(0, 0, w, 0);
  grad.addColorStop(0, 'rgba(255,255,255,0.95)');
  grad.addColorStop(0.35, 'rgba(255,255,255,0.7)');
  grad.addColorStop(0.75, 'rgba(255,255,255,0.25)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, w, h);
  g.globalCompositeOperation = 'destination-in';
  const ends = g.createLinearGradient(0, 0, 0, h);
  ends.addColorStop(0, 'rgba(0,0,0,0)');
  ends.addColorStop(0.15, 'rgba(0,0,0,1)');
  ends.addColorStop(0.85, 'rgba(0,0,0,1)');
  ends.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = ends;
  g.fillRect(0, 0, w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Instanced rendering of the seeded obstacle layout:
 *  - Khúc Gỗ Trôi (bobbing logs; ~50 % patrol sideways on the shared match clock, with a
 *    white wake ripple on their leading side)
 *  - Đá Ngầm (rocks + foam collar)   - Bèo Tây (lily pads)
 *  - Xoáy Nước (dark vortex core, raised counter-spinning foam rings, rising swirl particles,
 *    faint dashed ring marking the 2.5×r suction zone)
 *  - Dòng Chảy Tăng Tốc (raised 3D emerald chevrons with a gold border, forward glow pulse, sparkles)
 */
export function Obstacles({ layout }: { layout: TrackLayout }) {
  const logs = useMemo(() => layout.obstacles.filter((o) => o.kind === 'log'), [layout]);
  const movingLogs = useMemo(() => logs.filter((o) => o.moving), [logs]);
  const rocks = useMemo(() => layout.obstacles.filter((o) => o.kind === 'rock'), [layout]);
  const lilies = useMemo(() => layout.obstacles.filter((o) => o.kind === 'lily'), [layout]);
  const whirls = useMemo(() => layout.obstacles.filter((o) => o.kind === 'whirl'), [layout]);
  const pads = useMemo(() => layout.obstacles.filter((o) => o.kind === 'pad'), [layout]);
  /** z keys (sorted descending like the layout) → the active window is a contiguous index range */
  const zKeys = useMemo(
    () => ({
      logs: Float64Array.from(logs, (o) => o.z),
      moving: Float64Array.from(movingLogs, (o) => o.z),
      rocks: Float64Array.from(rocks, (o) => o.z),
      lilies: Float64Array.from(lilies, (o) => o.z),
      whirls: Float64Array.from(whirls, (o) => o.z),
      pads: Float64Array.from(pads, (o) => o.z),
    }),
    [logs, movingLogs, rocks, lilies, whirls, pads],
  );
  /** per-log instance colour (anchored walnut / moving drift-wood / crossing) — copied with the packed instances */
  const logCols = useMemo(() => {
    const c = new Float32Array(logs.length * 3);
    const col = new THREE.Color();
    logs.forEach((o, i) => {
      col.set(o.dir !== 0 ? '#C98B5A' : o.moving ? '#D2B07C' : '#8B5A2B');
      c[i * 3] = col.r;
      c[i * 3 + 1] = col.g;
      c[i * 3 + 2] = col.b;
    });
    return c;
  }, [logs]);

  const logRef = useRef<THREE.InstancedMesh>(null);
  const wakeRef = useRef<THREE.InstancedMesh>(null);
  const wake2Ref = useRef<THREE.InstancedMesh>(null);
  const whirlZoneRef = useRef<THREE.InstancedMesh>(null);
  const rockRef = useRef<THREE.InstancedMesh>(null);
  const foamRef = useRef<THREE.InstancedMesh>(null);
  const lilyRef = useRef<THREE.InstancedMesh>(null);
  const lilyTopRef = useRef<THREE.InstancedMesh>(null);
  const whirlDiscRef = useRef<THREE.InstancedMesh>(null);
  const whirlRingInRef = useRef<THREE.InstancedMesh>(null);
  const whirlRingOutRef = useRef<THREE.InstancedMesh>(null);
  const whirlRimRef = useRef<THREE.InstancedMesh>(null);
  const whirlParticleRef = useRef<THREE.InstancedMesh>(null);
  const padGlowRef = useRef<THREE.InstancedMesh>(null);
  const padBorderRef = useRef<THREE.InstancedMesh>(null);
  const padRef = useRef<THREE.InstancedMesh>(null);
  const padSparkRef = useRef<THREE.InstancedMesh>(null);
  const rockBlobRef = useRef<THREE.InstancedMesh>(null);
  const logBlobRef = useRef<THREE.InstancedMesh>(null);

  const geos = useMemo(
    () => ({
      log: (() => {
        const g = new THREE.CylinderGeometry(0.45, 0.45, 1, 9);
        g.rotateZ(Math.PI / 2);
        return g;
      })(),
      rock: new THREE.DodecahedronGeometry(1, 0),
      lily: new THREE.CylinderGeometry(1, 1, 0.1, 14),
      ring: (() => {
        const g = new THREE.RingGeometry(0.72, 1, 40);
        g.rotateX(-Math.PI / 2);
        return g;
      })(),
      disc: (() => {
        const g = new THREE.CircleGeometry(1, 40);
        g.rotateX(-Math.PI / 2);
        return g;
      })(),
      // whirlpool rings (UVs span the outer radius → the foam texture band lands inside)
      whirlRingIn: (() => {
        const g = new THREE.RingGeometry(0.42, 0.68, 48);
        g.rotateX(-Math.PI / 2);
        return g;
      })(),
      whirlRingOut: (() => {
        const g = new THREE.RingGeometry(0.74, 1, 48);
        g.rotateX(-Math.PI / 2);
        return g;
      })(),
      rim: (() => {
        const g = new THREE.TorusGeometry(1, 0.07, 8, 48);
        g.rotateX(Math.PI / 2);
        return g;
      })(),
      particle: new THREE.SphereGeometry(0.09, 8, 6),
      chevron: makeChevronGeometry(),
      spark: new THREE.SphereGeometry(0.1, 8, 6),
      glow: (() => {
        const g = new THREE.CircleGeometry(1, 32);
        g.rotateX(-Math.PI / 2);
        return g;
      })(),
      // wake ripple: a soft white bar hugging the log's leading side (scaled by log width)
      wake: (() => {
        const g = new THREE.PlaneGeometry(1, 1);
        g.rotateX(-Math.PI / 2);
        return g;
      })(),
      // suction zone marker: thin ring at the outer radius (UV band = foam texture)
      whirlZone: (() => {
        const g = new THREE.RingGeometry(0.93, 1, 56);
        g.rotateX(-Math.PI / 2);
        return g;
      })(),
      // flat blob "shadow" under rocks / logs (no shadow maps — Request #11)
      blob: (() => {
        const g = new THREE.PlaneGeometry(1, 1);
        g.rotateX(-Math.PI / 2);
        return g;
      })(),
    }),
    [],
  );
  const textures = useMemo(() => ({ spiral: makeSpiralTexture(), foam: makeFoamTexture(), wake: makeWakeTexture() }), []);
  const blobMat = useMemo(() => new THREE.MeshBasicMaterial({ map: blobShadowTexture(), transparent: true, depthWrite: false, toneMapped: false }), []);

  const setPadColors = (t: number, lo: number, hi: number) => {
    const pad = padRef.current;
    const border = padBorderRef.current;
    const glow = padGlowRef.current;
    if (!pad || !border) return;
    const n = hi - lo;
    pad.count = n * 3;
    border.count = n * 3;
    if (glow) glow.count = n;
    if (n === 0) return;
    for (let i = lo; i < hi; i++) {
      const o = pads[i];
      const slot = i - lo;
      for (let k = 0; k < 3; k++) {
        // glow pulse travelling forward (k = 0 is the rearmost chevron)
        const p = Math.max(0, Math.sin(t * 4 - k * 1.1 + o.phase));
        const pulse = p * p;
        pad.setColorAt(slot * 3 + k, tmpColor.copy(PAD_BASE).lerp(PAD_PULSE, pulse));
        border.setColorAt(slot * 3 + k, tmpColor.copy(BORDER_BASE).lerp(BORDER_PULSE, pulse * 0.7));
        const lift = 0.06 + pulse * 0.05;
        setInstance(pad, slot * 3 + k, o.x, lift, o.z + (1 - k) * 0.95, 1 + pulse * 0.08, 1, 1 + pulse * 0.08);
        setInstance(border, slot * 3 + k, o.x, 0.045 + pulse * 0.03, o.z + (1 - k) * 0.95, 1.32, 0.7, 1.32);
      }
      if (glow) {
        const k = 2.3 + Math.sin(t * 3 + o.phase) * 0.18;
        setInstance(glow, slot, o.x, 0.035, o.z, k, 1, k * 1.25);
      }
    }
    pad.instanceMatrix.needsUpdate = true;
    border.instanceMatrix.needsUpdate = true;
    if (pad.instanceColor) pad.instanceColor.needsUpdate = true;
    if (border.instanceColor) border.instanceColor.needsUpdate = true;
    if (glow) glow.instanceMatrix.needsUpdate = true;
  };

  // static parts (set once for the whole track; the frame loop then packs the in-window slice)
  useLayoutEffect(() => {
    const rock = rockRef.current;
    if (rock) {
      rocks.forEach((o, i) => {
        setInstance(rock, i, o.x, o.r * 0.25, o.z, o.r, o.r * 0.8, o.r, o.phase * 0.3, o.phase, 0);
        if (rockBlobRef.current) setInstance(rockBlobRef.current, i, o.x, 0.03, o.z, o.r * 2.3, 1, o.r * 2.3);
      });
      rock.instanceMatrix.needsUpdate = true;
      if (rockBlobRef.current) rockBlobRef.current.instanceMatrix.needsUpdate = true;
    }
    const foam = foamRef.current;
    if (foam) {
      rocks.forEach((o, i) => setInstance(foam, i, o.x, 0.05, o.z, o.r * 1.18, 1, o.r * 1.18));
      foam.instanceMatrix.needsUpdate = true;
    }
    const lily = lilyRef.current;
    const lilyTop = lilyTopRef.current;
    if (lily && lilyTop) {
      lilies.forEach((o, i) => {
        setInstance(lily, i, o.x, 0.04, o.z, o.r, 1, o.r, 0, o.phase, 0);
        setInstance(lilyTop, i, o.x, 0.1, o.z, o.r * 0.62, 1, o.r * 0.62, 0, o.phase + 1, 0);
      });
      lily.instanceMatrix.needsUpdate = true;
      lilyTop.instanceMatrix.needsUpdate = true;
    }
    const rim = whirlRimRef.current;
    if (rim) {
      whirls.forEach((o, i) => setInstance(rim, i, o.x, 0.08, o.z, o.r, o.r, o.r));
      rim.instanceMatrix.needsUpdate = true;
    }
    // create the per-instance colour attributes up front (they are re-packed with the matrices)
    if (logRef.current) {
      logs.forEach((_, i) => logRef.current!.setColorAt(i, tmpColor.set('#8B5A2B')));
      if (logRef.current.instanceColor) logRef.current.instanceColor.needsUpdate = true;
    }
    setPadColors(0, 0, pads.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [logs, rocks, lilies, whirls, pads, geos]);

  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    // Shared match clock (seconds since the countdown ended) → identical moving-log
    // positions on every client and on the server, with zero network traffic.
    const tMatch = sim.matchTime();

    // ---- static instanced sets: pack the in-window slice to the front of the buffer ----
    if (rockRef.current) packWindow(rockRef.current, zKeys.rocks);
    if (rockBlobRef.current) packWindow(rockBlobRef.current, zKeys.rocks);
    if (foamRef.current) packWindow(foamRef.current, zKeys.rocks);
    if (lilyRef.current) packWindow(lilyRef.current, zKeys.lilies);
    if (lilyTopRef.current) packWindow(lilyTopRef.current, zKeys.lilies);
    if (whirlRimRef.current) packWindow(whirlRimRef.current, zKeys.whirls);

    // ---- logs (animated): only the in-window range is written, into slots 0..n-1 ----
    const log = logRef.current;
    const wake = wakeRef.current;
    const wake2 = wake2Ref.current;
    const logBlob = logBlobRef.current;
    const [llo, lhi] = windowRange(zKeys.logs);
    const ln = lhi - llo;
    if (log) {
      log.count = ln;
      const cols = log.instanceColor ? (log.instanceColor.array as Float32Array) : null;
      for (let i = llo; i < lhi; i++) {
        const o = logs[i];
        const slot = i - llo;
        const x = obstacleX(o, tMatch);
        setInstance(
          log,
          slot,
          x,
          0.1 + Math.sin(t * 1.7 + o.phase) * 0.06,
          o.z,
          o.w,
          1,
          1,
          Math.sin(t * 1.1 + o.phase) * 0.05,
          0,
          Math.cos(t * 1.3 + o.phase) * 0.04,
        );
        if (cols) {
          cols[slot * 3] = logCols[i * 3];
          cols[slot * 3 + 1] = logCols[i * 3 + 1];
          cols[slot * 3 + 2] = logCols[i * 3 + 2];
        }
        if (logBlob) setInstance(logBlob, slot, x, 0.03, o.z, o.w * 1.1, 1, 1.9);
      }
      if (ln > 0) {
        log.instanceMatrix.needsUpdate = true;
        if (log.instanceColor) log.instanceColor.needsUpdate = true;
        if (logBlob) {
          logBlob.count = ln;
          logBlob.instanceMatrix.needsUpdate = true;
        }
      }
    }
    // wake ripple on the leading side (sign of lateral velocity); shrinks and fades at
    // the turning points where the log slows down and reverses
    const [mlo, mhi] = windowRange(zKeys.moving);
    if (wake && wake2) {
      let wi = 0;
      let w2 = 0;
      for (let i = mlo; i < mhi; i++) {
        const o = movingLogs[i];
        const x = obstacleX(o, tMatch);
        const vx = obstacleVX(o, tMatch);
        const k = Math.min(1, Math.abs(vx) / 1.2); // 0 at the ends of the patrol, 1 at full speed
        const side = vx >= 0 ? 1 : -1;
        // bow wave: crisp white bar hugging the leading face, breathing slightly
        const breathe = 1 + Math.sin(t * 6 + o.phase) * 0.08;
        // sx is negative for side = -1 so the bright (u=0) edge always faces the log
        setInstance(wake, wi, x + side * (o.w / 2 + 0.5), 0.07, o.z, side * (0.9 + k * 0.7) * breathe, 1, o.d * (1.6 + k * 1.6), 0, 0, 0);
        wake.setColorAt(wi, tmpColor.setRGB(1, 1, 1).multiplyScalar(0.55 + 0.45 * k));
        wi++;
        // second, softer wash a bit further ahead of the leading face (reads from afar)
        setInstance(wake2, w2, x + side * (o.w / 2 + 1.6), 0.05, o.z, side * (1.4 + k * 0.8), 1, o.d * (2.2 + k * 1.6), 0, 0, 0);
        w2++;
      }
      wake.count = wi;
      wake2.count = w2;
      wake.instanceMatrix.needsUpdate = true;
      wake2.instanceMatrix.needsUpdate = true;
      if (wake.instanceColor) wake.instanceColor.needsUpdate = true;
    }

    // ---- whirlpools: spinning core, counter-rotating raised foam rings, rising particles ----
    const disc = whirlDiscRef.current;
    const rin = whirlRingInRef.current;
    const rout = whirlRingOutRef.current;
    const parts = whirlParticleRef.current;
    const zone = whirlZoneRef.current;
    const [wlo, whi] = windowRange(zKeys.whirls);
    const wn = whi - wlo;
    if (zone) {
      zone.count = wn;
      for (let i = wlo; i < whi; i++) {
        const o = whirls[i];
        const breathe = 1 + Math.sin(t * 1.6 + o.phase) * 0.025;
        setInstance(zone, i - wlo, o.x, 0.025, o.z, o.r * WHIRL_PULL_RADIUS_MULT * breathe, 1, o.r * WHIRL_PULL_RADIUS_MULT * breathe, 0, t * 0.6 * o.dir + o.phase, 0);
      }
      if (wn > 0) zone.instanceMatrix.needsUpdate = true;
    }
    if (disc && rin && rout) {
      disc.count = wn;
      rin.count = wn;
      rout.count = wn;
      for (let i = wlo; i < whi; i++) {
        const o = whirls[i];
        const slot = i - wlo;
        const breathe = 1 + Math.sin(t * 2 + o.phase) * 0.03;
        setInstance(disc, slot, o.x, 0.03, o.z, o.r * 1.02 * breathe, 1, o.r * 1.02 * breathe, 0, t * 2.4 * o.dir + o.phase, 0);
        setInstance(rin, slot, o.x, 0.08, o.z, o.r, 1, o.r, 0, t * 3.2 * o.dir + o.phase, 0);
        setInstance(rout, slot, o.x, 0.08, o.z, o.r * (1 + Math.sin(t * 2 + o.phase) * 0.04), 1, o.r * (1 + Math.sin(t * 2 + o.phase) * 0.04), 0, -t * 2.0 * o.dir + o.phase, 0);
      }
      if (wn > 0) {
        disc.instanceMatrix.needsUpdate = true;
        rin.instanceMatrix.needsUpdate = true;
        rout.instanceMatrix.needsUpdate = true;
      }
    }
    if (parts) {
      parts.count = wn * PARTICLES_PER_WHIRL;
      for (let i = wlo; i < whi; i++) {
        const o = whirls[i];
        const base = (i - wlo) * PARTICLES_PER_WHIRL;
        for (let k = 0; k < PARTICLES_PER_WHIRL; k++) {
          const ang = t * 2.2 * o.dir + (k / PARTICLES_PER_WHIRL) * Math.PI * 2;
          const rad = o.r * (0.35 + 0.5 * ((k % 4) / 4));
          const life = (t * 0.55 + k * 0.13 + o.phase * 0.05) % 1;
          const s = (0.5 + 0.5 * (1 - life)) * (0.6 + 0.4 * Math.min(1, o.r / 2));
          setInstance(parts, base + k, o.x + Math.cos(ang) * rad, 0.12 + life * 0.9, o.z + Math.sin(ang) * rad, s, s, s);
        }
      }
      if (wn > 0) parts.instanceMatrix.needsUpdate = true;
    }

    // ---- boost pads: forward glow pulse + rising sparkles (in-window only) ----
    const [plo, phi] = windowRange(zKeys.pads);
    setPadColors(t, plo, phi);
    const sparks = padSparkRef.current;
    if (sparks) {
      const n = phi - plo;
      sparks.count = n * SPARKS_PER_PAD;
      for (let i = plo; i < phi; i++) {
        const o = pads[i];
        const base = (i - plo) * SPARKS_PER_PAD;
        for (let k = 0; k < SPARKS_PER_PAD; k++) {
          const r1 = Math.sin(k * 12.9898 + o.id * 78.233) * 0.5;
          const r2 = Math.sin(k * 39.425 + o.id * 11.135) * 0.5;
          const life = (t * 0.9 + k * 0.37 + o.phase * 0.1) % 1;
          const s = Math.max(0.001, 1 - life) * 1.1;
          setInstance(sparks, base + k, o.x + r1 * 1.7, 0.15 + life * 1.6, o.z + r2 * 2.4, s, s, s);
        }
      }
      if (n > 0) sparks.instanceMatrix.needsUpdate = true;
    }
  });

  // Each category is only mounted when it has entries (an empty InstancedMesh would
  // otherwise draw a phantom instance at the origin).
  const mesh = (
    count: number,
    geo: THREE.BufferGeometry,
    material: ReactNode,
    ref: RefObject<THREE.InstancedMesh>,
  ) =>
    count > 0 ? (
      <instancedMesh ref={ref} args={[geo, undefined, count]} frustumCulled={false}>
        {material}
      </instancedMesh>
    ) : null;

  return (
    <group>
      {/* Khúc Gỗ Trôi — anchored + moving (the moving ones carry a white wake on their leading side) */}
      {mesh(movingLogs.length, geos.wake, <meshBasicMaterial map={textures.wake} transparent opacity={0.95} depthWrite={false} toneMapped={false} side={THREE.DoubleSide} />, wakeRef)}
      {/* second, softer wash a bit further ahead of the leading face (reads from afar) */}
      {mesh(movingLogs.length, geos.wake, <meshBasicMaterial map={textures.wake} transparent opacity={0.45} depthWrite={false} toneMapped={false} side={THREE.DoubleSide} />, wake2Ref)}
      {/* moving logs carry a pale drift-wood tint (per-instance colour) so they read differently */}
      {mesh(logs.length, geos.log, <meshLambertMaterial color="#ffffff" flatShading />, logRef)}
      {/* flat blob "shadows" under the logs (Request #11: no shadow maps) */}
      {mesh(logs.length, geos.blob, <primitive object={blobMat} attach="material" />, logBlobRef)}
      {/* Đá Ngầm */}
      {mesh(rocks.length, geos.rock, <meshLambertMaterial color="#5F6E7C" flatShading />, rockRef)}
      {mesh(rocks.length, geos.blob, <primitive object={blobMat} attach="material" />, rockBlobRef)}
      {/* foam collar — distinguishes hazard rocks from the decorative shore rocks */}
      {mesh(rocks.length, geos.ring, <meshBasicMaterial color="#ffffff" transparent opacity={0.7} depthWrite={false} side={THREE.DoubleSide} />, foamRef)}
      {/* Bèo Tây */}
      {mesh(lilies.length, geos.lily, <meshLambertMaterial color="#2F8F3E" />, lilyRef)}
      {mesh(lilies.length, geos.lily, <meshLambertMaterial color="#6CC24A" />, lilyTopRef)}

      {/* Xoáy Nước — dark vortex core + raised white spinning foam rings + swirl particles */}
      {mesh(
        whirls.length,
        geos.disc,
        <meshBasicMaterial map={textures.spiral} transparent depthWrite={false} toneMapped={false} side={THREE.DoubleSide} />,
        whirlDiscRef,
      )}
      {/* faint dashed ring at 2.5 × r — telegraphs the suction zone */}
      {mesh(whirls.length, geos.whirlZone, <meshBasicMaterial map={textures.foam} transparent opacity={0.28} depthWrite={false} toneMapped={false} side={THREE.DoubleSide} />, whirlZoneRef)}
      {mesh(whirls.length, geos.rim, <meshLambertMaterial color="#FFFFFF" emissive="#FFFFFF" emissiveIntensity={0.45} />, whirlRimRef)}
      {mesh(
        whirls.length,
        geos.whirlRingOut,
        <meshBasicMaterial map={textures.foam} transparent depthWrite={false} toneMapped={false} side={THREE.DoubleSide} />,
        whirlRingOutRef,
      )}
      {mesh(
        whirls.length,
        geos.whirlRingIn,
        <meshBasicMaterial map={textures.foam} transparent depthWrite={false} toneMapped={false} side={THREE.DoubleSide} />,
        whirlRingInRef,
      )}
      {mesh(whirls.length * PARTICLES_PER_WHIRL, geos.particle, <meshBasicMaterial color={WHIRL_COLORS.particle} toneMapped={false} />, whirlParticleRef)}

      {/* Dòng Chảy Tăng Tốc — raised emerald 3D chevrons over a glowing gold border + sparkles */}
      {mesh(pads.length, geos.glow, <meshBasicMaterial color="#84CC16" transparent opacity={0.32} depthWrite={false} toneMapped={false} />, padGlowRef)}
      {mesh(pads.length * 3, geos.chevron, <meshBasicMaterial color="#ffffff" toneMapped={false} />, padBorderRef)}
      {mesh(pads.length * 3, geos.chevron, <meshBasicMaterial color="#ffffff" toneMapped={false} />, padRef)}
      {mesh(
        pads.length * SPARKS_PER_PAD,
        geos.spark,
        <meshBasicMaterial color={PAD_COLORS.sparkle} transparent opacity={0.95} toneMapped={false} />,
        padSparkRef,
      )}
    </group>
  );
}
