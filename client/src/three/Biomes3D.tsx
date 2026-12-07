import { useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { Sky } from '@react-three/drei';
import type { Sky as SkyImpl } from 'three-stdlib';
import { BIOMES, biomeWeights, type Biome } from '@shared/biomes';
import { WEATHER_PARTICLES } from '@shared/constants';
import { sim } from '../sim';

/**
 * Shared atmosphere state written by <Atmosphere/> every frame and read by <FollowLight/> (and anything
 * else that needs the current biome's sun colour / intensity) — plain mutable object, no React state.
 * (Request #11: the sun casts NO shadow maps — flat blob shadows are used instead.)
 */
export const atmo = { sunColor: new THREE.Color('#FFF4D6'), sunIntensity: 2.6 };

const scratch = new THREE.Color();
/** blend(out, weights, pick): out = Σ weights[i] · pick(BIOMES[i]) (colours) */
function blend(out: THREE.Color, weights: number[], pick: (b: Biome) => string): THREE.Color {
  out.setRGB(0, 0, 0);
  for (let i = 0; i < BIOMES.length; i++) {
    if (weights[i] <= 0) continue;
    scratch.set(pick(BIOMES[i]));
    out.r += scratch.r * weights[i];
    out.g += scratch.g * weights[i];
    out.b += scratch.b * weights[i];
  }
  return out;
}
/** Σ weights[i] · pick(BIOMES[i]) (numbers) */
function weightedSum(weights: number[], pick: (b: Biome) => number): number {
  return BIOMES.reduce((sum, b, i) => sum + weights[i] * pick(b), 0);
}

/**
 * Sky, fog and lights that follow the biome under the duck: every colour is the weighted blend of the
 * neighbouring biomes (`biomeWeights(progress)`), eased every frame so crossing a seam never snaps.
 * Gusts (Bão Cát / Gió Tuyết) pull the fog 30 % closer. Mounted first in the scene so its useFrame
 * runs before the one in <FollowLight/> that reads `atmosphere`.
 */
export function Atmosphere() {
  const scene = useThree((s) => s.scene);
  const ambient = useRef<THREE.AmbientLight | null>(null);
  const hemi = useRef<THREE.HemisphereLight | null>(null);
  const sky = useRef<SkyImpl | null>(null);
  const skyGroup = useRef<THREE.Group | null>(null);
  const tint = useRef<THREE.Mesh | null>(null);
  const fog = useMemo(() => new THREE.Fog('#cfeef7', 70, 340), []);
  useLayoutEffect(() => {
    scene.fog = fog;
    return () => {
      scene.fog = null;
    };
  }, [scene, fog]);
  const pal = useMemo(() => ({ a: new THREE.Color(), fog: new THREE.Color(), hemiSky: new THREE.Color(), hemiGround: new THREE.Color(), tint: new THREE.Color(), sunPos: new THREE.Vector3() }), []);
  const sunTarget = useMemo(() => new THREE.Vector3(), []);
  useFrame((_, rawDt) => {
    const dt = Math.min(rawDt, 0.05); // Request #13: 50 ms clamp in every useFrame
    const w = biomeWeights(sim.progress);
    const gust = sim.env.windStrength;
    blend(pal.fog, w, (b) => b.fog.color);
    fog.color.copy(pal.fog);
    const near = weightedSum(w, (b) => b.fog.near) * (1 - 0.3 * gust);
    const far = weightedSum(w, (b) => b.fog.far) * (1 - 0.3 * gust);
    fog.near += (near - fog.near) * Math.min(1, dt * 3);
    fog.far += (far - fog.far) * Math.min(1, dt * 3);
    if (ambient.current) {
      blend(pal.a, w, (b) => b.ambient.color);
      ambient.current.color.copy(pal.a);
      ambient.current.intensity = weightedSum(w, (b) => b.ambient.intensity);
    }
    if (hemi.current) {
      blend(pal.hemiSky, w, (b) => b.hemi.sky);
      blend(pal.hemiGround, w, (b) => b.hemi.ground);
      hemi.current.color.copy(pal.hemiSky);
      hemi.current.groundColor.copy(pal.hemiGround);
      hemi.current.intensity = weightedSum(w, (b) => b.hemi.intensity);
    }
    blend(atmo.sunColor, w, (b) => b.sun.color);
    atmo.sunIntensity = weightedSum(w, (b) => b.sun.intensity);
    if (sky.current) {
      const u = sky.current.material.uniforms;
      sunTarget.set(0, 0, 0);
      for (let i = 0; i < BIOMES.length; i++) {
        if (w[i] <= 0) continue;
        const sun = BIOMES[i].sky.sun;
        sunTarget.x += sun[0] * w[i];
        sunTarget.y += sun[1] * w[i];
        sunTarget.z += sun[2] * w[i];
      }
      u.sunPosition.value.lerp(sunTarget, Math.min(1, dt * 2.5));
      u.turbidity.value = weightedSum(w, (b) => b.sky.turbidity);
      u.rayleigh.value = weightedSum(w, (b) => b.sky.rayleigh);
      u.mieCoefficient.value = weightedSum(w, (b) => b.sky.mie);
    }
    if (skyGroup.current) skyGroup.current.position.z = sim.z;
    if (tint.current) {
      blend(pal.tint, w, (b) => b.skyTint.color);
      const m = tint.current.material as THREE.MeshBasicMaterial;
      m.color.copy(pal.tint);
      m.opacity += (weightedSum(w, (b) => b.skyTint.opacity) - m.opacity) * Math.min(1, dt * 3);
    }
  });
  return (
    <>
      <ambientLight ref={ambient} intensity={0.55} color="#dfefff" />
      <hemisphereLight ref={hemi} args={['#bfe8ff', '#3f7a3a', 0.75]} />
      <group ref={skyGroup}>
        <Sky ref={sky} distance={1500} sunPosition={[42, 84, 30]} turbidity={5} rayleigh={1.4} mieCoefficient={0.004} mieDirectionalG={0.85} />
        {/* sky tint dome (inside of a big sphere, drawn behind everything) */}
        <mesh ref={tint} frustumCulled={false} renderOrder={-1}>
          <sphereGeometry args={[1400, 24, 16]} />
          <meshBasicMaterial color="#ffffff" transparent opacity={0} side={THREE.BackSide} depthWrite={false} fog={false} toneMapped={false} />
        </mesh>
      </group>
    </>
  );
}

type Kind = 'sand' | 'snow' | 'ember';

/** 8×8 soft white dot used by the weather points */
function makeDotTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = 8;
  c.height = 8;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, 8, 8);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** Request #12 — ONE pooled weather cloud: WEATHER_PARTICLES (25) streaks shared by the three zones. */
const N = WEATHER_PARTICLES;
/** cloud box around the duck (metres): [width, height, depth] */
const BOX: [number, number, number] = [60, 20, 80];
const WEATHER_GEO = (() => {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(N * 3), 3));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 10, 0), 200);
  return g;
})();
const WEATHER_MAT = new THREE.PointsMaterial({ size: 0.2, transparent: true, opacity: 0.7, depthWrite: false, sizeAttenuation: true, toneMapped: false });
/** per-particle constant random drift (seeded once at module load, never reallocated) */
const DRIFT = (() => {
  const d = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    d[i * 3] = (Math.random() - 0.5) * 0.6;
    d[i * 3 + 1] = Math.random();
    d[i * 3 + 2] = (Math.random() - 0.5) * 0.6;
  }
  return d;
})();
const WEATHER_LOOK: Record<Kind, { color: THREE.Color; opacity: number; size: number; vy: number }> = {
  sand: { color: new THREE.Color('#F4D9A6'), opacity: 0.4, size: 0.22, vy: 0 },
  snow: { color: new THREE.Color('#FFFFFF'), opacity: 0.8, size: 0.16, vy: -1.4 },
  ember: { color: new THREE.Color('#FF8A3D'), opacity: 0.9, size: 0.14, vy: 1.2 },
};

/**
 * Zone weather around the local duck — Request #12 budget: a single pre-mounted `Points` of
 * WEATHER_PARTICLES (25) streaks, one shared geometry / material, hidden with `visible = false` outside
 * the weather zones and switched between looks (sand / snow / ember) by setting material props — no React
 * state, no mesh mounts, no per-frame attribute re-creation (25 × 3 floats rewritten per frame).
 * Sand streaks (desert) blow sideways with a Bão Cát gust, snow (glacier) always falls and drifts harder
 * during a Gió Tuyết gust, embers (caldera) always rise. Purely cosmetic.
 */
export function Weather() {
  const tex = useMemo(() => makeDotTexture(), []);
  const ref = useRef<THREE.Points | null>(null);
  // bind the sprite texture BEFORE the first frame / shader compile (a later map change would need a new program)
  useLayoutEffect(() => {
    WEATHER_MAT.map = tex;
    WEATHER_MAT.needsUpdate = true;
  }, [tex]);
  const pos = useMemo(() => {
    const a = WEATHER_GEO.attributes.position as THREE.BufferAttribute;
    const arr = a.array as Float32Array;
    for (let i = 0; i < N; i++) {
      arr[i * 3] = (Math.random() - 0.5) * BOX[0];
      arr[i * 3 + 1] = Math.random() * BOX[1];
      arr[i * 3 + 2] = (Math.random() - 0.5) * BOX[2];
    }
    a.needsUpdate = true;
    return arr;
  }, []);

  useFrame((_, rawDt) => {
    const pts = ref.current;
    if (!pts) return;
    const zone = Math.min(3, Math.max(0, Math.floor(sim.progress * 4)));
    const kind: Kind | null = zone === 1 ? 'sand' : zone === 2 ? 'snow' : zone === 3 ? 'ember' : null;
    if (kind === null) {
      pts.visible = false;
      return;
    }
    pts.visible = true;
    const dt = Math.min(rawDt, 0.05); // Request #13: 50 ms clamp in every useFrame
    const t = performance.now() / 1000;
    const wind = sim.env;
    const look = WEATHER_LOOK[kind];
    // gust → sand streaks race sideways with the wind, snow drifts and thickens
    const gust = wind.windStrength * (wind.wind === kind ? 1 : 0);
    const windVx = kind === 'ember' ? 0 : wind.windDir * (kind === 'sand' ? 14 + 16 * gust : 2.5 + 4 * gust) * (gust > 0 ? 1 : kind === 'snow' ? 0.25 : 0);
    const m = pts.material as THREE.PointsMaterial;
    m.color.copy(look.color);
    m.opacity = kind === 'sand' ? 0.25 + 0.6 * gust : look.opacity;
    m.size = kind === 'sand' ? look.size * (0.55 + gust) : look.size;
    const [bx, by, bz] = BOX;
    for (let i = 0; i < N; i++) {
      let x = pos[i * 3] + (DRIFT[i * 3] + windVx) * dt;
      let y = pos[i * 3 + 1] + (look.vy * (0.6 + DRIFT[i * 3 + 1]) + (kind === 'ember' ? Math.sin(t * 2 + i) * 0.4 : 0)) * dt;
      let z = pos[i * 3 + 2] + DRIFT[i * 3 + 2] * dt;
      if (x > bx / 2) x -= bx;
      else if (x < -bx / 2) x += bx;
      if (y > by) y -= by;
      else if (y < 0) y += by;
      if (z > bz / 2) z -= bz;
      else if (z < -bz / 2) z += bz;
      pos[i * 3] = x;
      pos[i * 3 + 1] = y;
      pos[i * 3 + 2] = z;
    }
    (WEATHER_GEO.attributes.position as THREE.BufferAttribute).needsUpdate = true;
  });

  return (
    <WeatherFollow>
      <points ref={ref} geometry={WEATHER_GEO} material={WEATHER_MAT} visible={false} frustumCulled={false} />
    </WeatherFollow>
  );
}

/** Keeps the particle box centred on the duck (the particles themselves live in local space) */
function WeatherFollow({ children }: { children: ReactNode }) {
  const g = useRef<THREE.Group>(null);
  useFrame(() => {
    if (g.current) g.current.position.set(sim.x, 0, sim.z);
  });
  return <group ref={g}>{children}</group>;
}
