import { useEffect, useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { PARTICLE_CAP } from '@shared/constants';
import { softDotTexture } from './labels';

/**
 * GLOBAL PARTICLE BUDGET (Request #11) — one ring buffer of `PARTICLE_CAP` (100) particles shared by
 * every burst in the game: rocket explosions, sonic spray, egg fragments, bump sparks, rock chips,
 * mine / meteor bursts, portal warp bursts and the ducks' water-splash trails. One draw call.
 *
 *  - Particles are ANALYTIC: a slot stores (origin, velocity, gravity, birth, life, colour, size) and
 *    its position is a pure function of the current time — no integration state, nothing allocated in
 *    the frame loop, and a frozen timestamp (probes) freezes the particles with it.
 *  - "Drop oldest when full": a new particle always takes the cursor slot, replacing the oldest one.
 *  - Priority: bursts always emit. Splash trails (`emitLow`) only take free or splash-owned slots, so a
 *    crowd of ducks can never starve an explosion.
 */
const N = PARTICLE_CAP;

const ox = new Float32Array(N);
const oy = new Float32Array(N);
const oz = new Float32Array(N);
const vx = new Float32Array(N);
const vy = new Float32Array(N);
const vz = new Float32Array(N);
const grav = new Float32Array(N);
const birth = new Float64Array(N);
const life = new Float32Array(N); // seconds
const size0 = new Float32Array(N); // world units at birth
const col = new Float32Array(N * 3);
/** 0 = dead, 1 = burst particle, 2 = low-priority splash particle */
const kind = new Uint8Array(N);
let cursor = 0;
let alive = 0;

export interface ParticleSpec {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  r: number;
  g: number;
  b: number;
  size: number;
  life: number; // seconds
  gravity?: number; // m/s² (default 9.8)
  at?: number; // performance.now() of birth (default: now)
}

function write(i: number, p: ParticleSpec, k: 1 | 2) {
  ox[i] = p.x;
  oy[i] = p.y;
  oz[i] = p.z;
  vx[i] = p.vx;
  vy[i] = p.vy;
  vz[i] = p.vz;
  grav[i] = p.gravity ?? 9.8;
  birth[i] = p.at ?? performance.now();
  life[i] = p.life;
  size0[i] = p.size;
  col[i * 3] = p.r;
  col[i * 3 + 1] = p.g;
  col[i * 3 + 2] = p.b;
  kind[i] = k;
}

/** Emit a burst particle (explosions, spray, sparks, meteors, portals) — always succeeds, evicts the oldest slot. */
export function emitParticle(p: ParticleSpec): void {
  write(cursor, p, 1);
  cursor = (cursor + 1) % N;
}

/**
 * Emit a low-priority water-splash particle: only into a dead or splash-owned slot (never over a live
 * burst particle). Drops the request when the budget is full of bursts.
 */
export function emitLow(p: ParticleSpec): void {
  let i = cursor;
  for (let tries = 0; tries < 8; tries++) {
    const age = (performance.now() - birth[i]) / 1000;
    if (kind[i] === 0 || age > life[i] || kind[i] === 2) {
      write(i, p, 2);
      cursor = (i + 1) % N;
      return;
    }
    i = (i + 1) % N;
  }
}

/** number of particles currently alive (for HUD-free diagnostics / probes) */
export function particleStats(): { cap: number; alive: number; bursts: number; splashes: number } {
  return { cap: N, alive, bursts: burstAlive, splashes: alive - burstAlive };
}
let burstAlive = 0;

const vertexShader = /* glsl */ `
attribute float aSize;
attribute float aAlpha;
varying vec3 vColor;
varying float vAlpha;
uniform float uScale;
void main() {
  vColor = color;
  vAlpha = aAlpha;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * (uScale / max(0.1, -mv.z));
  gl_Position = projectionMatrix * mv;
}
`;
const fragmentShader = /* glsl */ `
uniform sampler2D uMap;
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec4 t = texture2D(uMap, gl_PointCoord);
  gl_FragColor = vec4(vColor * t.rgb, t.a * vAlpha);
}
`;

/** The single shared point cloud. Mount once (RiverScene). */
export function ParticleRing() {
  const geometry = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(N * 3), 3));
    g.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(N), 1));
    g.setAttribute('aAlpha', new THREE.BufferAttribute(new Float32Array(N), 1));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1e6);
    return g;
  }, []);
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        uniforms: { uMap: { value: softDotTexture() }, uScale: { value: 300 } },
        vertexShader,
        fragmentShader,
        vertexColors: true,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        toneMapped: false,
      }),
    [],
  );
  useEffect(
    () => () => {
      geometry.dispose();
      material.dispose();
    },
    [geometry, material],
  );

  useFrame((state) => {
    material.uniforms.uScale.value = state.viewport.dpr * state.size.height * 0.5; // three.js point-size convention
    const pos = geometry.attributes.position as THREE.BufferAttribute;
    const alpha = geometry.attributes.aAlpha as THREE.BufferAttribute;
    const size = geometry.attributes.aSize as THREE.BufferAttribute;
    const colAttr = geometry.attributes.color as THREE.BufferAttribute;
    const now = performance.now();
    const pa = pos.array as Float32Array;
    const aa = alpha.array as Float32Array;
    const sa = size.array as Float32Array;
    const ca = colAttr.array as Float32Array;
    let live = 0;
    let bursts = 0;
    for (let i = 0; i < N; i++) {
      if (kind[i] === 0) {
        aa[i] = 0;
        sa[i] = 0;
        continue;
      }
      const t = (now - birth[i]) / 1000;
      if (t >= life[i] || t < 0) {
        kind[i] = 0;
        aa[i] = 0;
        sa[i] = 0;
        continue;
      }
      live++;
      if (kind[i] === 1) bursts++;
      const k = t / life[i];
      const i3 = i * 3;
      const g = grav[i] * 0.5 * t * t;
      pa[i3] = ox[i] + vx[i] * t;
      pa[i3 + 1] = Math.max(0, oy[i] + vy[i] * t - g);
      pa[i3 + 2] = oz[i] + vz[i] * t;
      ca[i3] = col[i3];
      ca[i3 + 1] = col[i3 + 1];
      ca[i3 + 2] = col[i3 + 2];
      // fade out over the last 45 % of the life, shrink slightly
      aa[i] = k < 0.55 ? 1 : 1 - (k - 0.55) / 0.45;
      sa[i] = size0[i] * (1 - k * 0.35);
    }
    alive = live;
    burstAlive = bursts;
    pos.needsUpdate = true;
    alpha.needsUpdate = true;
    size.needsUpdate = true;
    colAttr.needsUpdate = true;
  });

  // frustumCulled=false: the cloud spans the whole window around the duck
  return <points geometry={geometry} material={material} frustumCulled={false} renderOrder={5} />;
}
