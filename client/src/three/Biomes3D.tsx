import { useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { Sky } from '@react-three/drei';
import type { Sky as SkyImpl } from 'three-stdlib';
import { BIOMES, biomeWeights, type Biome } from '@shared/biomes';
import { sim } from '../sim';

/** Sun colour/intensity the chase light reads (updated every frame by <Atmosphere/>) */
export const atmo = { sunColor: new THREE.Color('#FFF4D6'), sunIntensity: 2.6 };

const mixColor = (out: THREE.Color, w: number[], pick: (b: Biome) => string) => {
  out.setRGB(0, 0, 0);
  const tmp = new THREE.Color();
  for (let i = 0; i < BIOMES.length; i++) {
    if (w[i] <= 0) continue;
    tmp.set(pick(BIOMES[i]));
    out.r += tmp.r * w[i];
    out.g += tmp.g * w[i];
    out.b += tmp.b * w[i];
  }
  return out;
};
const mixNum = (w: number[], pick: (b: Biome) => number) => w.reduce((acc, wi, i) => acc + wi * pick(BIOMES[i]), 0);

/**
 * Biome atmosphere: fog, ambient/hemisphere/sun light, physical-sky parameters and a tint
 * dome are all blended from the local duck's track progress (±30 m around each boundary).
 * Gusts thicken the fog slightly so the desert / glacier really feel like weather.
 */
export function Atmosphere() {
  const scene = useThree((s) => s.scene);
  const ambient = useRef<THREE.AmbientLight>(null);
  const hemi = useRef<THREE.HemisphereLight>(null);
  const sky = useRef<SkyImpl>(null);
  const skyGroup = useRef<THREE.Group>(null);
  const dome = useRef<THREE.Mesh>(null);
  const fog = useMemo(() => new THREE.Fog('#cfeef7', 70, 340), []);

  useLayoutEffect(() => {
    scene.fog = fog;
    return () => {
      scene.fog = null;
    };
  }, [scene, fog]);

  const c = useMemo(() => ({ a: new THREE.Color(), fog: new THREE.Color(), hemiSky: new THREE.Color(), hemiGround: new THREE.Color(), tint: new THREE.Color(), sunPos: new THREE.Vector3() }), []);
  const sunTarget = useMemo(() => new THREE.Vector3(), []);

  useFrame((_, rawDt) => {
    const dt = Math.min(rawDt, 0.1);
    const w = biomeWeights(sim.progress);
    const gust = sim.env.windStrength; // 0..1

    mixColor(c.fog, w, (b) => b.fog.color);
    fog.color.copy(c.fog);
    const near = mixNum(w, (b) => b.fog.near) * (1 - 0.3 * gust);
    const far = mixNum(w, (b) => b.fog.far) * (1 - 0.3 * gust);
    fog.near += (near - fog.near) * Math.min(1, dt * 3);
    fog.far += (far - fog.far) * Math.min(1, dt * 3);

    if (ambient.current) {
      mixColor(c.a, w, (b) => b.ambient.color);
      ambient.current.color.copy(c.a);
      ambient.current.intensity = mixNum(w, (b) => b.ambient.intensity);
    }
    if (hemi.current) {
      mixColor(c.hemiSky, w, (b) => b.hemi.sky);
      mixColor(c.hemiGround, w, (b) => b.hemi.ground);
      hemi.current.color.copy(c.hemiSky);
      hemi.current.groundColor.copy(c.hemiGround);
      hemi.current.intensity = mixNum(w, (b) => b.hemi.intensity);
    }
    mixColor(atmo.sunColor, w, (b) => b.sun.color);
    atmo.sunIntensity = mixNum(w, (b) => b.sun.intensity);

    // physical sky: lerp sun position & scattering parameters (crimson twilight in the caldera)
    if (sky.current) {
      const u = (sky.current.material as THREE.ShaderMaterial).uniforms;
      sunTarget.set(0, 0, 0);
      for (let i = 0; i < BIOMES.length; i++) {
        if (w[i] <= 0) continue;
        const sp = BIOMES[i].sky.sun;
        sunTarget.x += sp[0] * w[i];
        sunTarget.y += sp[1] * w[i];
        sunTarget.z += sp[2] * w[i];
      }
      const sp = u.sunPosition.value as THREE.Vector3;
      sp.lerp(sunTarget, Math.min(1, dt * 2.5));
      u.turbidity.value = mixNum(w, (b) => b.sky.turbidity);
      u.rayleigh.value = mixNum(w, (b) => b.sky.rayleigh);
      u.mieCoefficient.value = mixNum(w, (b) => b.sky.mie);
    }
    if (skyGroup.current) skyGroup.current.position.z = sim.z; // dome travels with the duck
    if (dome.current) {
      mixColor(c.tint, w, (b) => b.skyTint.color);
      const m = dome.current.material as THREE.MeshBasicMaterial;
      m.color.copy(c.tint);
      m.opacity += (mixNum(w, (b) => b.skyTint.opacity) - m.opacity) * Math.min(1, dt * 3);
    }
  });

  return (
    <>
      <ambientLight ref={ambient} intensity={0.55} color="#dfefff" />
      <hemisphereLight ref={hemi} args={['#bfe8ff', '#3f7a3a', 0.75]} />
      <group ref={skyGroup}>
        <Sky ref={sky} distance={1500} sunPosition={[42, 84, 30]} turbidity={5} rayleigh={1.4} mieCoefficient={0.004} mieDirectionalG={0.85} />
        {/* tint dome just inside the sky: warm amber haze / crimson twilight without touching the sky shader */}
        <mesh ref={dome} frustumCulled={false} renderOrder={-1}>
          <sphereGeometry args={[1400, 24, 16]} />
          <meshBasicMaterial color="#ffffff" transparent opacity={0} side={THREE.BackSide} depthWrite={false} fog={false} toneMapped={false} />
        </mesh>
      </group>
    </>
  );
}

// ------------------------------------------------------------------ weather ----

type Kind = 'sand' | 'snow' | 'ember';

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

const COUNTS: Record<Kind, number> = { sand: 420, snow: 700, ember: 260 };
const BOX: Record<Kind, [number, number, number]> = { sand: [70, 14, 90], snow: [60, 26, 80], ember: [60, 22, 80] };

/**
 * Zone weather around the local duck: sand streaks (desert, only during a Bão Cát gust,
 * blown sideways with the wind), light falling snow (glacier, always; sideways + denser
 * during a Gió Tuyết gust) and rising embers (caldera, always). Purely cosmetic.
 */
export function Weather() {
  const tex = useMemo(() => makeDotTexture(), []);
  const refs = useRef<Record<Kind, THREE.Points | null>>({ sand: null, snow: null, ember: null });
  const data = useMemo(() => {
    const out = {} as Record<Kind, { pos: Float32Array; vel: Float32Array; box: [number, number, number] }>;
    (['sand', 'snow', 'ember'] as Kind[]).forEach((k) => {
      const n = COUNTS[k];
      const pos = new Float32Array(n * 3);
      const vel = new Float32Array(n * 3);
      const [bx, by, bz] = BOX[k];
      for (let i = 0; i < n; i++) {
        pos[i * 3] = (Math.random() - 0.5) * bx;
        pos[i * 3 + 1] = Math.random() * by;
        pos[i * 3 + 2] = (Math.random() - 0.5) * bz;
        vel[i * 3] = (Math.random() - 0.5) * 0.6;
        vel[i * 3 + 1] = k === 'ember' ? 1.2 + Math.random() * 2.2 : k === 'snow' ? -(1.4 + Math.random() * 1.6) : 0;
        vel[i * 3 + 2] = (Math.random() - 0.5) * 0.6;
      }
      out[k] = { pos, vel, box: [bx, by, bz] };
    });
    return out;
  }, []);
  const geos = useMemo(() => {
    const out = {} as Record<Kind, THREE.BufferGeometry>;
    (['sand', 'snow', 'ember'] as Kind[]).forEach((k) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(data[k].pos, 3));
      out[k] = g;
    });
    return out;
  }, [data]);

  useFrame((_, rawDt) => {
    const dt = Math.min(rawDt, 0.1);
    const t = performance.now() / 1000;
    const zone = Math.min(3, Math.max(0, Math.floor(sim.progress * 4)));
    const wind = sim.env;
    (['sand', 'snow', 'ember'] as Kind[]).forEach((k) => {
      const pts = refs.current[k];
      if (!pts) return;
      const active = k === 'sand' ? zone === 1 : k === 'snow' ? zone === 2 : zone === 3;
      pts.visible = active;
      if (!active) return;
      const m = pts.material as THREE.PointsMaterial;
      const d = data[k];
      const [bx, by, bz] = d.box;
      // gust → sand streaks race sideways with the wind, snow drifts and thickens
      const gust = wind.windStrength * (wind.wind === (k === 'sand' ? 'sand' : 'snow') ? 1 : 0);
      const windVx = k === 'ember' ? 0 : wind.windDir * (k === 'sand' ? 14 + 16 * gust : 2.5 + 4 * gust) * (gust > 0 ? 1 : k === 'snow' ? 0.25 : 0);
      if (k === 'sand') m.opacity = 0.25 + 0.6 * gust;
      else if (k === 'snow') m.opacity = 0.75;
      else m.opacity = 0.85;
      const scale = k === 'sand' ? 0.12 + 0.22 * gust : 1;
      m.size = (k === 'sand' ? 0.22 : k === 'snow' ? 0.16 : 0.14) * scale;
      for (let i = 0; i < COUNTS[k]; i++) {
        let x = d.pos[i * 3] + (d.vel[i * 3] + windVx) * dt;
        let y = d.pos[i * 3 + 1] + d.vel[i * 3 + 1] * dt + (k === 'ember' ? Math.sin(t * 2 + i) * 0.4 * dt : 0);
        let z = d.pos[i * 3 + 2] + d.vel[i * 3 + 2] * dt;
        if (x > bx / 2) x -= bx;
        else if (x < -bx / 2) x += bx;
        if (y > by) y -= by;
        else if (y < 0) y += by;
        if (z > bz / 2) z -= bz;
        else if (z < -bz / 2) z += bz;
        d.pos[i * 3] = x;
        d.pos[i * 3 + 1] = y;
        d.pos[i * 3 + 2] = z;
      }
      (geos[k].attributes.position as THREE.BufferAttribute).needsUpdate = true;
    });
  });

  const pts = (k: Kind, color: string, opacity: number) => (
    <points
      key={k}
      ref={(el) => void (refs.current[k] = el)}
      geometry={geos[k]}
      visible={false}
      frustumCulled={false}
    >
      <pointsMaterial map={tex} color={color} size={0.16} transparent opacity={opacity} depthWrite={false} sizeAttenuation toneMapped={false} />
    </points>
  );

  return (
    <WeatherFollow>
      {pts('sand', '#F4D9A6', 0.4)}
      {pts('snow', '#FFFFFF', 0.8)}
      {pts('ember', '#FF8A3D', 0.9)}
    </WeatherFollow>
  );
}

/** Keeps the particle boxes centred on the duck (the particles themselves live in local space) */
function WeatherFollow({ children }: { children: ReactNode }) {
  const g = useRef<THREE.Group>(null);
  useFrame(() => {
    if (g.current) g.current.position.set(sim.x, 0, sim.z);
  });
  return <group ref={g}>{children}</group>;
}
