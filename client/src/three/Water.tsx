import { useEffect, useMemo } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { BIOMES } from '@shared/biomes';

const vertexShader = /* glsl */ `
#include <fog_pars_vertex>
uniform float uTime;
uniform vec2 uOrigin;
varying vec3 vWorldPos;
varying float vWave;

float waveH(vec2 p, float t) {
  return sin(p.x * 0.9 + t * 1.6) * 0.05
       + sin(p.y * 0.45 - t * 1.9) * 0.07
       + sin((p.x * 0.7 + p.y) * 1.1 + t * 2.3) * 0.035
       + sin(p.y * 2.1 + p.x * 1.7 - t * 3.1) * 0.02;
}

void main() {
  vec2 wxz = position.xz + uOrigin;
  float h = waveH(wxz, uTime);
  vec3 p = position;
  p.y += h;
  vWave = h;
  vec4 wp = modelMatrix * vec4(p, 1.0);
  vWorldPos = wp.xyz;
  vec4 mvPosition = viewMatrix * wp;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}
`;

const fragmentShader = /* glsl */ `
#include <fog_pars_fragment>
uniform float uTime;
uniform float uHalfWidth;
uniform float uTrackLen;
// one palette per biome (forest · desert · glacier · caldera), blended by world z
uniform vec3 uDeep[4];
uniform vec3 uShallow[4];
uniform vec3 uFres[4];
uniform float uFresStr[4];
uniform vec3 uSun;
varying vec3 vWorldPos;
varying float vWave;

void main() {
  vec2 p = vWorldPos.xz;
  float t = uTime;
  float u = clamp(-vWorldPos.z / uTrackLen, 0.0, 1.0);
  float bw = 0.045; // blend half-width in track progress (~54 m)
  float m1 = smoothstep(0.25 - bw, 0.25 + bw, u);
  float m2 = smoothstep(0.50 - bw, 0.50 + bw, u);
  float m3 = smoothstep(0.75 - bw, 0.75 + bw, u);
  vec3 uDeepC = mix(mix(mix(uDeep[0], uDeep[1], m1), uDeep[2], m2), uDeep[3], m3);
  vec3 uShallowC = mix(mix(mix(uShallow[0], uShallow[1], m1), uShallow[2], m2), uShallow[3], m3);
  vec3 fres = mix(mix(mix(uFres[0], uFres[1], m1), uFres[2], m2), uFres[3], m3);
  float fresStr = mix(mix(mix(uFresStr[0], uFresStr[1], m1), uFresStr[2], m2), uFresStr[3], m3);
  // analytic derivatives of waveH() -> normal
  float dx = cos(p.x * 0.9 + t * 1.6) * 0.045
           + cos((p.x * 0.7 + p.y) * 1.1 + t * 2.3) * 0.02695
           + cos(p.y * 2.1 + p.x * 1.7 - t * 3.1) * 0.034;
  float dz = cos(p.y * 0.45 - t * 1.9) * 0.0315
           + cos((p.x * 0.7 + p.y) * 1.1 + t * 2.3) * 0.0385
           + cos(p.y * 2.1 + p.x * 1.7 - t * 3.1) * 0.042;
  float rx = cos(p.x * 3.3 + p.y * 1.9 + t * 3.0) * 0.02;
  float rz = cos(p.y * 3.7 - p.x * 1.3 + t * 2.6) * 0.02;
  vec3 n = normalize(vec3(-(dx + rx) * 6.0, 1.0, -(dz + rz) * 6.0));
  vec3 viewDir = normalize(cameraPosition - vWorldPos);

  float fresnel = pow(1.0 - max(dot(n, viewDir), 0.0), 3.0);
  vec3 base = mix(uDeepC, uShallowC, clamp(vWave * 7.0 + 0.45, 0.0, 1.0));

  // drifting foam streaks
  float streak = sin(p.y * 0.9 + t * 2.5 + sin(p.x * 1.8 + t * 0.7) * 1.6);
  float foam = smoothstep(0.86, 1.0, streak) * 0.12;
  // foam along the banks
  float edge = smoothstep(uHalfWidth - 1.6, uHalfWidth - 0.2, abs(p.x));
  float edgeFoam = edge * (0.35 + 0.25 * sin(p.y * 2.0 + t * 3.0));

  vec3 color = base;
  color = mix(color, fres, fresnel * fresStr);
  float foamScale = mix(mix(mix(1.0, 1.0, m1), 1.0, m2), 0.12, m3); // obsidian: hardly any white foam
  vec3 h = normalize(uSun + viewDir);
  float spec = pow(max(dot(n, h), 0.0), 90.0);
  color += spec * 0.9 * mix(vec3(1.0), fres, 0.5);
  color += (foam + edgeFoam) * foamScale;
  // caldera: obsidian water with pulsing fiery reflections — elongated streaks that follow the waves
  // (a uniform wash would just tint the dark water brown); concentrated toward the banks where the
  // magma cracks glow
  float bankGlow = smoothstep(0.35, 1.0, abs(p.x) / uHalfWidth);
  float emberWave = sin(p.y * 0.35 + t * 1.1 + sin(p.x * 0.6 + t * 0.8) * 2.0);
  float ember = m3 * bankGlow * smoothstep(0.55, 1.0, emberWave) * (0.35 + 0.65 * fresnel);
  color += vec3(1.0, 0.30, 0.06) * ember * 0.9;

  gl_FragColor = vec4(color, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}
`;

interface WaterProps {
  halfWidth: number;
  length: number;
  centerZ: number;
  /** racing length (start → finish) — the biome blend is keyed to it, not to the plane length */
  trackLength?: number;
}

/** Animated low-poly river: vertex waves + procedural normal, fresnel, foam, fog */
export function Water({ halfWidth, length, centerZ, trackLength }: WaterProps) {
  const track = trackLength ?? length;
  const geometry = useMemo(() => {
    const g = new THREE.PlaneGeometry(halfWidth * 2 + 6, length, Math.max(12, Math.round(halfWidth)), Math.min(480, Math.round(length / 4)));
    g.rotateX(-Math.PI / 2);
    return g;
  }, [halfWidth, length]);

  const material = useMemo(() => {
    const uniforms = THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        uTime: { value: 0 },
        uHalfWidth: { value: halfWidth },
        uOrigin: { value: new THREE.Vector2(0, centerZ) },
        uTrackLen: { value: 1200 },
        uDeep: { value: BIOMES.map((b) => new THREE.Color(b.water.deep)) },
        uShallow: { value: BIOMES.map((b) => new THREE.Color(b.water.shallow)) },
        uFres: { value: BIOMES.map((b) => new THREE.Vector3(...b.fresnel)) },
        uFresStr: { value: BIOMES.map((b) => b.fresnelStrength) },
        uSun: { value: new THREE.Vector3(0.42, 0.84, 0.3).normalize() },
      },
    ]);
    return new THREE.ShaderMaterial({ uniforms, vertexShader, fragmentShader, fog: true });
  }, [halfWidth, centerZ]);
  material.uniforms.uTrackLen.value = track;

  useEffect(
    () => () => {
      geometry.dispose();
      material.dispose();
    },
    [geometry, material],
  );

  useFrame(({ clock }) => {
    material.uniforms.uTime.value = clock.elapsedTime;
  });

  return <mesh geometry={geometry} material={material} position={[0, 0, centerZ]} />;
}
