import { useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { BIOMES } from '@shared/biomes';
import { BIOME_SEAM_INSET } from '@shared/constants';
import { sim } from '../sim';
import { packWindow } from './window';

interface Inst {
  x: number;
  y: number;
  z: number;
  s?: number;
  sx?: number;
  sy?: number;
  sz?: number;
  rx?: number;
  ry?: number;
  rz?: number;
  color?: THREE.Color;
}

/**
 * Instanced prop set. Request #11: the items are sorted by z once so the active window is a contiguous
 * slice; all matrices are written once, then every frame only the in-window slice is packed to the front
 * of the buffer (`packWindow`) and `count` is lowered — the GPU draws just the nearby props. No shadows.
 */
function Instanced({ items, geometry, material }: { items: Inst[]; geometry: THREE.BufferGeometry; material: THREE.Material }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const sorted = useMemo(() => [...items].sort((a, b) => b.z - a.z), [items]);
  const keys = useMemo(() => Float64Array.from(sorted, (it) => it.z), [sorted]);
  useLayoutEffect(() => {
    const m = ref.current;
    if (!m) return;
    const d = new THREE.Object3D();
    sorted.forEach((it, i) => {
      d.position.set(it.x, it.y, it.z);
      d.rotation.set(it.rx ?? 0, it.ry ?? 0, it.rz ?? 0);
      d.scale.set(it.sx ?? it.s ?? 1, it.sy ?? it.s ?? 1, it.sz ?? it.s ?? 1);
      d.updateMatrix();
      m.setMatrixAt(i, d.matrix);
      if (it.color) m.setColorAt(i, it.color);
    });
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }, [sorted, geometry, material]);
  useFrame(() => {
    if (ref.current) packWindow(ref.current, keys, 30); // big landforms get 30 m of slack so they never pop
  });
  return <instancedMesh ref={ref} args={[geometry, material, Math.max(1, sorted.length)]} frustumCulled={false} />;
}

/**
 * Riverside scenery, built per biome so the four stretches read as distinct worlds:
 *  0 Suối Rừng Xanh   — pines, oaks, bushes, reeds, wooden docks, green mountains
 *  1 Hẻm Núi Sa Mạc   — red sandstone cliffs, mesas, cacti, ancient ruins, dunes
 *  2 Sông Băng Tuyết  — snow banks, snowy pines, ice spikes, floating icebergs, white peaks
 *  3 Miệng Núi Lửa    — basalt cliffs with glowing magma cracks, lava pools, dead trees, volcano cones
 * Everything is procedural low-poly geometry (no assets); placement is seeded so it is identical
 * for every player and cheap (a few instanced meshes per type).
 */
export function Environment({ halfWidth, length }: { halfWidth: number; length: number }) {
  const mats = useMemo(
    () => ({
      // Request #11: one shared MeshLambertMaterial per prop family (no PBR cost, no shadow maps)
      foliage: new THREE.MeshLambertMaterial({ color: '#ffffff', flatShading: true }),
      trunk: new THREE.MeshLambertMaterial({ color: '#ffffff' }),
      rock: new THREE.MeshLambertMaterial({ color: '#ffffff', flatShading: true }),
      reed: new THREE.MeshLambertMaterial({ color: '#ffffff' }),
      mountain: new THREE.MeshLambertMaterial({ color: '#ffffff', flatShading: true }),
      snow: new THREE.MeshLambertMaterial({ color: '#ffffff', flatShading: true }),
      cloud: new THREE.MeshLambertMaterial({ color: '#ffffff', emissive: '#ffffff', emissiveIntensity: 0.55, flatShading: true }),
      wood: new THREE.MeshLambertMaterial({ color: '#ffffff' }),
      magma: new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false }),
      lava: new THREE.MeshLambertMaterial({ color: '#FF4D1A', emissive: '#FF6A1A', emissiveIntensity: 1.6 }),
    }),
    [],
  );
  /** one bank + shore material per biome (the ground itself changes colour with the stretch) */
  const bankMats = useMemo(
    () => BIOMES.map((b) => ({ bank: new THREE.MeshLambertMaterial({ color: b.bank }), shore: new THREE.MeshLambertMaterial({ color: b.shore }) })),
    [],
  );

  const geos = useMemo(() => {
    // --- forest ---
    const c1 = new THREE.ConeGeometry(1.3, 1.9, 7);
    c1.translate(0, 1.9, 0);
    const c2 = new THREE.ConeGeometry(1.0, 1.6, 7);
    c2.translate(0, 2.9, 0);
    const c3 = new THREE.ConeGeometry(0.65, 1.3, 7);
    c3.translate(0, 3.8, 0);
    const pine = mergeGeometries([c1, c2, c3]) ?? c1;
    const snowCap = new THREE.ConeGeometry(0.78, 1.0, 7);
    snowCap.translate(0, 4.05, 0);
    const pineTrunk = new THREE.CylinderGeometry(0.16, 0.24, 1.4, 7);
    pineTrunk.translate(0, 0.7, 0);
    const roundCanopy = new THREE.DodecahedronGeometry(1.3, 0);
    roundCanopy.translate(0, 2.7, 0);
    const roundTrunk = new THREE.CylinderGeometry(0.18, 0.26, 1.9, 7);
    roundTrunk.translate(0, 0.95, 0);
    const bush = new THREE.IcosahedronGeometry(0.6, 0);
    bush.translate(0, 0.45, 0);
    const rock = new THREE.DodecahedronGeometry(0.55, 0);
    const reed = new THREE.CylinderGeometry(0.03, 0.05, 1.3, 5);
    reed.translate(0, 0.65, 0);
    const mountain = new THREE.ConeGeometry(1, 1, 7);
    const puff = new THREE.SphereGeometry(1, 10, 8);
    const plank = new THREE.BoxGeometry(3.2, 0.25, 7);
    const post = new THREE.CylinderGeometry(0.14, 0.14, 1.4, 6);
    post.translate(0, -0.5, 0);
    // --- desert ---
    const trunk = new THREE.CylinderGeometry(0.35, 0.42, 2.6, 8);
    trunk.translate(0, 1.3, 0);
    const armL = new THREE.CylinderGeometry(0.22, 0.26, 1.2, 7);
    armL.translate(-0.75, 1.7, 0);
    const armL2 = new THREE.CylinderGeometry(0.2, 0.22, 0.9, 7);
    armL2.rotateZ(Math.PI / 2);
    armL2.translate(-0.45, 1.25, 0);
    const armR = new THREE.CylinderGeometry(0.22, 0.26, 1.0, 7);
    armR.translate(0.7, 2.0, 0);
    const armR2 = new THREE.CylinderGeometry(0.2, 0.22, 0.8, 7);
    armR2.rotateZ(Math.PI / 2);
    armR2.translate(0.45, 1.6, 0);
    const cactus = mergeGeometries([trunk, armL, armL2, armR, armR2]) ?? trunk;
    const cliff = new THREE.DodecahedronGeometry(1, 0);
    const mesa = new THREE.CylinderGeometry(0.8, 1, 1, 7);
    const column = new THREE.CylinderGeometry(0.5, 0.58, 5, 8);
    column.translate(0, 2.5, 0);
    const columnBroken = new THREE.CylinderGeometry(0.5, 0.58, 2.4, 8);
    columnBroken.translate(0, 1.2, 0);
    const lintel = new THREE.BoxGeometry(4.4, 0.7, 0.9);
    const dune = new THREE.SphereGeometry(1, 9, 6);
    // --- glacier ---
    const snowMound = new THREE.SphereGeometry(1, 9, 6);
    const spike = new THREE.ConeGeometry(0.5, 2.2, 5);
    spike.translate(0, 1.1, 0);
    const berg = new THREE.IcosahedronGeometry(1, 0);
    // --- volcano ---
    const deadTrunk = new THREE.CylinderGeometry(0.16, 0.3, 4, 6);
    deadTrunk.translate(0, 2, 0);
    const branchA = new THREE.CylinderGeometry(0.08, 0.12, 1.8, 5);
    branchA.rotateZ(0.9);
    branchA.translate(0.7, 3.4, 0);
    const branchB = new THREE.CylinderGeometry(0.07, 0.1, 1.5, 5);
    branchB.rotateZ(-0.8);
    branchB.translate(-0.6, 2.9, 0);
    const deadTree = mergeGeometries([deadTrunk, branchA, branchB]) ?? deadTrunk;
    const crack = new THREE.BoxGeometry(1, 0.12, 1);
    const cone = new THREE.ConeGeometry(1, 1, 8);
    const crater = new THREE.CylinderGeometry(0.22, 0.3, 0.3, 8);
    return {
      pine, snowCap, pineTrunk, roundCanopy, roundTrunk, bush, rock, reed, mountain, puff, plank, post,
      cactus, cliff, mesa, column, columnBroken, lintel, dune, snowMound, spike, berg, deadTree, crack, cone, crater,
    };
  }, []);

  /**
   * z range of zone k as [far end (more negative), near end]: [zLo, zHi]. The start apron (+80 m)
   * folds into the forest and the finish apron (−320 m) into the caldera; 12 m of overlap hides
   * the seam between two biome prop sets.
   */
  const zoneRange = (k: number): [number, number] => {
    const far = -((k + 1) / 4) * length;
    const near = -(k / 4) * length;
    return [k === 3 ? -(length + 320) : far - 12, k === 0 ? 80 : near + 12];
  };

  const data = useMemo(() => {
    const out: Record<string, Inst[]> = {};
    const add = (key: string, items: Inst[]) => {
      out[key] = [...(out[key] ?? []), ...items];
    };
    for (let zone = 0; zone < 4; zone++) {
      const rnd = (() => {
        // deterministic per zone (mulberry32 seeded by zone) — identical rivers for everyone
        let a = (0x9e3779b9 ^ (zone * 0x85ebca6b)) >>> 0;
        return () => {
          a = (a + 0x6d2b79f5) >>> 0;
          let t = a;
          t = Math.imul(t ^ (t >>> 15), t | 1);
          t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
          return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
        };
      })();
      const [zLo, zHi] = zoneRange(zone); // zLo = farther (more negative), zHi = nearer the start; span > 0
      const span = zHi - zLo;
      // biome seams (where two prop sets overlap by 12 m) — big landforms must stay clear of them
      const seamLo = zone > 0 ? zLo + BIOME_SEAM_INSET : zLo;
      const seamHi = zone < 3 ? zHi - BIOME_SEAM_INSET : zHi;
      const side = () => (rnd() < 0.5 ? -1 : 1);
      const zAt = () => zHi - rnd() * span;
      const zBig = () => seamHi - rnd() * (seamHi - seamLo);
      const far = () => 1.5 + Math.pow(rnd(), 1.6) * 42;
      const col = (hexes: string[]) => new THREE.Color(hexes[Math.floor(rnd() * hexes.length)]);
      const mk = (n: number, fn: () => Inst) => Array.from({ length: n }, fn);
      const density = span / 300; // props per zone scale with the stretch length

      if (zone === 0) {
        const PINE = ['#2E7D32', '#388E3C', '#1F6B2A', '#43A047', '#2F8F3E'];
        const ROUND = ['#5CB34A', '#6CC24A', '#4E9A3B', '#7BD35B'];
        const ROCK = ['#8D9199', '#9AA0A8', '#7C818A', '#A7ABB2'];
        const REED = ['#8BC34A', '#C0CA33', '#9CCC65', '#D4E157'];
        const MOUNT = ['#5F8F7F', '#6F9F8F', '#557F72', '#7FA89A'];
        const pines = mk(Math.round(150 * density), () => {
          const s = side();
          return { x: s * (halfWidth + 2 + far()), y: 0.35, z: zAt(), s: 0.8 + rnd() * 1.0, ry: rnd() * 6.283, color: col(PINE) };
        });
        add('pine', pines);
        add('pineTrunk', pines.map((p) => ({ x: p.x, y: p.y, z: p.z, s: p.s, ry: p.ry })));
        const rounds = mk(Math.round(70 * density), () => {
          const s = side();
          return { x: s * (halfWidth + 2.5 + far()), y: 0.35, z: zAt(), s: 0.8 + rnd() * 0.6, ry: rnd() * 6.283, color: col(ROUND) };
        });
        add('round', rounds);
        add('roundTrunk', rounds.map((p) => ({ x: p.x, y: p.y, z: p.z, s: p.s, ry: p.ry })));
        add('bush', mk(Math.round(130 * density), () => {
          const s = side();
          return { x: s * (halfWidth + 1.2 + rnd() * 7), y: 0.35, z: zAt(), s: 0.7 + rnd() * 0.9, ry: rnd() * 6.283, color: col(ROUND) };
        }));
        add('rock', mk(Math.round(80 * density), () => {
          const s = side();
          return { x: s * (halfWidth - 0.3 + rnd() * 1.6), y: 0.1, z: zAt(), s: 0.4 + rnd() * 0.9, rx: rnd() * 3, ry: rnd() * 3, rz: rnd() * 3, color: col(ROCK) };
        }));
        add('reed', mk(Math.round(260 * density), () => {
          const s = side();
          return { x: s * (halfWidth + 0.3 + rnd() * 1.2), y: 0.25, z: zAt(), s: 0.7 + rnd() * 0.7, rz: (rnd() - 0.5) * 0.3, color: col(REED) };
        }));
        add('mountain', mk(Math.round(18 * density), () => {
          const s = side();
          const h = 28 + rnd() * 46;
          const r = 26 + rnd() * 30;
          return { x: s * (halfWidth + 70 + rnd() * 100), y: h / 2 - 2, z: zBig(), sx: r, sy: h, sz: r, ry: rnd() * 6.283, color: col(MOUNT) };
        }));
        // wooden docks every ~90 m, alternating banks (plank reaching over the water + 4 posts)
        const dockWood = new THREE.Color('#A9743F');
        const dockWood2 = new THREE.Color('#8B5E34');
        for (let z = zHi - 40; z > zLo + 20; z -= 80 + rnd() * 30) {
          const s = side();
          add('plank', [{ x: s * (halfWidth - 1.2), y: 0.75, z, color: rnd() < 0.5 ? dockWood : dockWood2 }]);
          for (const [dx, dz] of [
            [-2.6, -2.8],
            [2.6, -2.8],
            [-2.6, 2.8],
            [2.6, 2.8],
          ]) {
            add('post', [{ x: s * (halfWidth - 1.2) + dx, y: 0.55, z: z + dz, color: dockWood2 }]);
          }
        }
      } else if (zone === 1) {
        const CLIFF = ['#C9623A', '#B5532E', '#D47A4A', '#A8482A', '#E08A5A'];
        const CACTUS = ['#3E8E41', '#4CA64F', '#357A38'];
        const SANDSTONE = ['#D9B98A', '#CBA876', '#E4C79B'];
        const DUNE = ['#E3BE7F', '#D9AE6B', '#EBC98F'];
        const DRY = ['#9C7A3C', '#B08A45', '#8A6A32'];
        // sandstone cliffs hug the river → a canyon
        add('cliff', mk(Math.round(70 * density), () => {
          const s = side();
          const h = 6 + rnd() * 16;
          return { x: s * (halfWidth + 4 + rnd() * 16), y: h * 0.35, z: zBig(), sx: 5 + rnd() * 9, sy: h, sz: 5 + rnd() * 9, ry: rnd() * 6.283, color: col(CLIFF) };
        }));
        // mesas on the horizon
        add('mesa', mk(Math.round(14 * density), () => {
          const s = side();
          const h = 22 + rnd() * 30;
          const r = 24 + rnd() * 26;
          return { x: s * (halfWidth + 80 + rnd() * 110), y: h / 2 - 2, z: zBig(), sx: r, sy: h, sz: r, ry: rnd() * 6.283, color: col(CLIFF) };
        }));
        add('cactus', mk(Math.round(90 * density), () => {
          const s = side();
          return { x: s * (halfWidth + 2 + far() * 0.6), y: 0.3, z: zAt(), s: 0.7 + rnd() * 0.9, ry: rnd() * 6.283, color: col(CACTUS) };
        }));
        add('rock', mk(Math.round(60 * density), () => {
          const s = side();
          return { x: s * (halfWidth - 0.3 + rnd() * 1.6), y: 0.1, z: zAt(), s: 0.4 + rnd() * 0.9, rx: rnd() * 3, ry: rnd() * 3, rz: rnd() * 3, color: col(CLIFF) };
        }));
        add('bush', mk(Math.round(60 * density), () => {
          const s = side();
          return { x: s * (halfWidth + 1.5 + rnd() * 10), y: 0.3, z: zAt(), s: 0.5 + rnd() * 0.6, ry: rnd() * 6.283, color: col(DRY) };
        }));
        add('dune', mk(Math.round(40 * density), () => {
          const s = side();
          return { x: s * (halfWidth + 6 + rnd() * 22), y: -0.4, z: zBig(), sx: 6 + rnd() * 12, sy: 1.2 + rnd() * 2.2, sz: 6 + rnd() * 12, color: col(DUNE) };
        }));
        // ancient ruins: pairs of (sometimes broken) columns with a lintel, every ~110 m
        for (let z = zHi - 50; z > zLo + 20; z -= 100 + rnd() * 40) {
          const s = side();
          const base = s * (halfWidth + 6 + rnd() * 6);
          const tint = col(SANDSTONE);
          const broken = rnd() < 0.4;
          add('column', [{ x: base - 1.9, y: 0.3, z, color: tint }, { x: base + 1.9, y: 0.3, z, color: tint }]);
          if (broken) add('columnBroken', [{ x: base - 4.6, y: 0.3, z: z + 2, color: tint }]);
          else add('lintel', [{ x: base, y: 5.6, z, color: tint }]);
        }
      } else if (zone === 2) {
        const SNOWPINE = ['#1F5F3A', '#2A7A4A', '#1B5A36'];
        const ICE = ['#BFE9FF', '#A7DDF7', '#D6F1FF'];
        const SNOW = ['#F4F8FB', '#FFFFFF', '#E9F2F7'];
        const PEAK = ['#DDEBF3', '#C9DCE8', '#EAF3F8'];
        // snow banks spill onto the shore
        add('snowMound', mk(Math.round(120 * density), () => {
          const s = side();
          return { x: s * (halfWidth + 0.4 + rnd() * 3), y: -0.25, z: zAt(), sx: 2.5 + rnd() * 4, sy: 0.7 + rnd() * 0.9, sz: 2.5 + rnd() * 4, color: col(SNOW) };
        }));
        const pines = mk(Math.round(110 * density), () => {
          const s = side();
          return { x: s * (halfWidth + 3 + far()), y: 0.35, z: zAt(), s: 0.8 + rnd() * 1.0, ry: rnd() * 6.283, color: col(SNOWPINE) };
        });
        add('pine', pines);
        add('snowCap', pines.map((p) => ({ x: p.x, y: p.y, z: p.z, s: p.s, ry: p.ry, color: new THREE.Color('#FFFFFF') })));
        add('pineTrunk', pines.map((p) => ({ x: p.x, y: p.y, z: p.z, s: p.s, ry: p.ry })));
        add('spike', mk(Math.round(70 * density), () => {
          const s = side();
          return { x: s * (halfWidth + 1 + rnd() * 6), y: 0.2, z: zAt(), s: 0.6 + rnd() * 1.4, rz: (rnd() - 0.5) * 0.3, color: col(ICE) };
        }));
        // floating icebergs straddle the bank line (decorative, outside the racing lanes)
        add('berg', mk(Math.round(45 * density), () => {
          const s = side();
          return { x: s * (halfWidth + 0.6 + rnd() * 1.2), y: -0.2, z: zAt(), s: 0.8 + rnd() * 1.6, rx: rnd() * 3, ry: rnd() * 3, color: col(ICE) };
        }));
        add('mountain', mk(Math.round(16 * density), () => {
          const s = side();
          const h = 34 + rnd() * 50;
          const r = 26 + rnd() * 30;
          return { x: s * (halfWidth + 70 + rnd() * 100), y: h / 2 - 2, z: zBig(), sx: r, sy: h, sz: r, ry: rnd() * 6.283, color: col(PEAK) };
        }));
      } else {
        const BASALT = ['#2B2226', '#3A2F35', '#221A1E', '#443740'];
        const OBSIDIAN = ['#15110F', '#1E1816', '#0F0C0B'];
        const LAVA = ['#FF4D1A', '#FF6A1A', '#FF8A2A'];
        add('cliff', mk(Math.round(90 * density), () => {
          const s = side();
          const h = 7 + rnd() * 20;
          return { x: s * (halfWidth + 3.5 + rnd() * 14), y: h * 0.35, z: zBig(), sx: 4 + rnd() * 8, sy: h, sz: 4 + rnd() * 8, ry: rnd() * 6.283, color: col(BASALT) };
        }));
        // glowing magma cracks running down the banks toward the water
        add('crack', mk(Math.round(70 * density), () => {
          const s = side();
          return { x: s * (halfWidth + 0.6 + rnd() * 7), y: 0.36, z: zAt(), sx: 0.35 + rnd() * 0.5, sy: 1, sz: 3 + rnd() * 9, ry: (rnd() - 0.5) * 0.6, color: col(LAVA) };
        }));
        add('rock', mk(Math.round(70 * density), () => {
          const s = side();
          return { x: s * (halfWidth - 0.3 + rnd() * 1.6), y: 0.1, z: zAt(), s: 0.4 + rnd() * 1.0, rx: rnd() * 3, ry: rnd() * 3, rz: rnd() * 3, color: col(OBSIDIAN) };
        }));
        add('deadTree', mk(Math.round(60 * density), () => {
          const s = side();
          return { x: s * (halfWidth + 2.5 + far() * 0.7), y: 0.3, z: zAt(), s: 0.8 + rnd() * 1.1, ry: rnd() * 6.283, color: col(['#3B2A2A', '#2E2020', '#4A3333']) };
        }));
        // lava pools on the banks (emissive, no per-instance colour needed)
        add('lavaPool', mk(Math.round(18 * density), () => {
          const s = side();
          return { x: s * (halfWidth + 4 + rnd() * 9), y: 0.3, z: zAt(), s: 1.6 + rnd() * 2.6, sy: 0.25, color: undefined };
        }));
        // volcano cones on the horizon with a glowing crater
        add('mountain', mk(Math.round(10 * density), () => {
          const s = side();
          const h = 50 + rnd() * 60;
          const r = 40 + rnd() * 40;
          return { x: s * (halfWidth + 90 + rnd() * 120), y: h / 2 - 2, z: zBig(), sx: r, sy: h, sz: r, ry: rnd() * 6.283, color: col(BASALT) };
        }));
        add('crater', mk(Math.round(10 * density), () => {
          const s = side();
          const h = 50 + rnd() * 60;
          const r = 40 + rnd() * 40;
          return { x: s * (halfWidth + 90 + rnd() * 120), y: h - 2, z: zBig(), sx: r * 0.25, sy: 1, sz: r * 0.25, color: undefined };
        }));
      }
    }
    return out;
  }, [halfWidth, length]);

  const zoneLen = (k: number) => {
    const [zLo, zHi] = zoneRange(k);
    return { center: (zLo + zHi) / 2, len: zHi - zLo };
  };

  return (
    <group>
      {/* banks — one pair per biome so the ground colour changes with the stretch */}
      {[-1, 1].map((s) => (
        <group key={s}>
          {[0, 1, 2, 3].map((k) => {
            const { center, len } = zoneLen(k);
            return (
              <group key={k}>
                <mesh position={[s * (halfWidth + 25), -0.3, center]} material={bankMats[k].bank}>
                  <boxGeometry args={[50, 1.3, len]} />
                </mesh>
                <mesh position={[s * (halfWidth + 0.9), -0.35, center]} material={bankMats[k].shore}>
                  <boxGeometry args={[1.8, 1.3, len]} />
                </mesh>
              </group>
            );
          })}
        </group>
      ))}

      {/* forest */}
      <Instanced items={data.pine ?? []} geometry={geos.pine} material={mats.foliage} />
      <Instanced items={data.snowCap ?? []} geometry={geos.snowCap} material={mats.snow} />
      <Instanced items={data.pineTrunk ?? []} geometry={geos.pineTrunk} material={mats.trunk} />
      <Instanced items={data.round ?? []} geometry={geos.roundCanopy} material={mats.foliage} />
      <Instanced items={data.roundTrunk ?? []} geometry={geos.roundTrunk} material={mats.trunk} />
      <Instanced items={data.bush ?? []} geometry={geos.bush} material={mats.foliage} />
      <Instanced items={data.rock ?? []} geometry={geos.rock} material={mats.rock} />
      <Instanced items={data.reed ?? []} geometry={geos.reed} material={mats.reed} />
      <Instanced items={data.plank ?? []} geometry={geos.plank} material={mats.wood} />
      <Instanced items={data.post ?? []} geometry={geos.post} material={mats.wood} />
      {/* desert */}
      <Instanced items={data.cliff ?? []} geometry={geos.cliff} material={mats.rock} />
      <Instanced items={data.mesa ?? []} geometry={geos.mesa} material={mats.mountain} />
      <Instanced items={data.cactus ?? []} geometry={geos.cactus} material={mats.foliage} />
      <Instanced items={data.dune ?? []} geometry={geos.dune} material={mats.mountain} />
      <Instanced items={data.column ?? []} geometry={geos.column} material={mats.rock} />
      <Instanced items={data.columnBroken ?? []} geometry={geos.columnBroken} material={mats.rock} />
      <Instanced items={data.lintel ?? []} geometry={geos.lintel} material={mats.rock} />
      {/* glacier */}
      <Instanced items={data.snowMound ?? []} geometry={geos.snowMound} material={mats.snow} />
      <Instanced items={data.spike ?? []} geometry={geos.spike} material={mats.snow} />
      <Instanced items={data.berg ?? []} geometry={geos.berg} material={mats.snow} />
      {/* volcano */}
      <Instanced items={data.crack ?? []} geometry={geos.crack} material={mats.magma} />
      <Instanced items={data.deadTree ?? []} geometry={geos.deadTree} material={mats.trunk} />
      <Instanced items={data.lavaPool ?? []} geometry={geos.dune} material={mats.lava} />
      <Instanced items={data.crater ?? []} geometry={geos.crater} material={mats.lava} />
      {/* mountains (all zones; per-instance colour) */}
      <Instanced items={data.mountain ?? []} geometry={geos.mountain} material={mats.mountain} />

      <Clouds material={mats.cloud} geometry={geos.puff} />
    </group>
  );
}

function Clouds({ material, geometry }: { material: THREE.Material; geometry: THREE.BufferGeometry }) {
  const ref = useRef<THREE.InstancedMesh>(null);
  const clouds = useMemo(
    () =>
      Array.from({ length: 9 }, (_, i) => ({
        x: (i / 9 - 0.5) * 280 + Math.sin(i * 7.3) * 20,
        y: 38 + Math.abs(Math.sin(i * 3.1)) * 26,
        dz: -60 - Math.abs(Math.cos(i * 5.7)) * 320,
        s: 1 + Math.abs(Math.sin(i * 2.3)) * 1.4,
        puffs: Array.from({ length: 4 + (i % 3) }, (_, k) => ({
          dx: (k - 2) * 3.4 + Math.sin(i + k) * 0.75,
          dy: Math.abs(Math.sin(i * 2 + k)) * 0.7,
          r: 2.6 + Math.abs(Math.cos(i + k * 1.7)) * 1.1,
        })),
      })),
    [],
  );
  const total = useMemo(() => clouds.reduce((n, c) => n + c.puffs.length, 0), [clouds]);
  const dummy = useMemo(() => new THREE.Object3D(), []);
  // Request #11: all cloud puffs in ONE instanced mesh (was ~45 separate meshes)
  useFrame(({ clock }) => {
    const m = ref.current;
    if (!m) return;
    const t = clock.elapsedTime;
    let i = 0;
    for (const c of clouds) {
      const cx = c.x + Math.sin(t * 0.05 + c.dz) * 8;
      for (const p of c.puffs) {
        dummy.position.set(cx + p.dx * c.s, c.y + p.dy * c.s, sim.z + c.dz);
        dummy.scale.setScalar(p.r * c.s);
        dummy.updateMatrix();
        m.setMatrixAt(i++, dummy.matrix);
      }
    }
    m.instanceMatrix.needsUpdate = true;
  });
  return <instancedMesh ref={ref} args={[geometry, material, Math.max(1, total)]} frustumCulled={false} />;
}
