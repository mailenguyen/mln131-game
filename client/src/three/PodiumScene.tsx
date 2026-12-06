import { useLayoutEffect, useMemo, useRef } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Html, Sky } from '@react-three/drei';
import * as THREE from 'three';
import type { RankingEntry } from '@shared/types';
import { Water } from './Water';
import { Duck, type DuckAnim } from './Duck';
import { nametagTexture } from './labels';

/** Podium-only nametag (3 labels, static scene — the race scene itself uses no <Html>, see NameTag.tsx) */
function PodiumTag({ nickname, color, y }: { nickname: string; color: string; y: number }) {
  const material = useMemo(() => new THREE.SpriteMaterial({ map: nametagTexture(nickname, color), transparent: true, depthTest: false, toneMapped: false }), [nickname, color]);
  const tex = material.map!;
  return <sprite material={material} position={[0, y, 0]} scale={[1.9 * (tex.image.width / tex.image.height) * 0.5, 0.95, 1]} renderOrder={10} />;
}

const COLUMNS = [
  { place: 1, x: 0, h: 2.2, color: '#FFD23F' },
  { place: 2, x: -3.5, h: 1.5, color: '#D9DEE5' },
  { place: 3, x: 3.5, h: 1.0, color: '#D98A5B' },
];

function PodiumLight() {
  const ref = useRef<THREE.DirectionalLight>(null);
  useLayoutEffect(() => {
    const l = ref.current;
    if (!l) return;
    l.shadow.mapSize.set(1024, 1024);
    const c = l.shadow.camera;
    c.left = -12;
    c.right = 12;
    c.top = 12;
    c.bottom = -12;
    c.near = 1;
    c.far = 50;
    c.updateProjectionMatrix();
  }, []);
  return <directionalLight ref={ref} position={[6, 12, 8]} intensity={2.2} color="#FFF4D6" castShadow />;
}

function PodiumDuck({ entry }: { entry: RankingEntry }) {
  const anim = useRef<DuckAnim>({ speedRatio: 0.25, fxKind: null, steer: 0, shield: false });
  return (
    <Duck
      color={entry.color}
      accessory={entry.place === 1 && entry.accessory === 'none' ? 'crown' : entry.accessory}
      animRef={anim}
      scale={1.1}
    />
  );
}

function Confetti() {
  const N = 160;
  const ref = useRef<THREE.InstancedMesh>(null);
  const parts = useMemo(
    () =>
      Array.from({ length: N }, () => ({
        x: (Math.random() - 0.5) * 14,
        y: Math.random() * 12 + 2,
        z: (Math.random() - 0.5) * 8 + 2,
        vy: 1.2 + Math.random() * 1.6,
        rx: Math.random() * 6.28,
        rz: Math.random() * 6.28,
        vr: (Math.random() - 0.5) * 4,
        s: 0.12 + Math.random() * 0.12,
      })),
    [],
  );
  const colors = useMemo(() => ['#FFD23F', '#FF5C5C', '#5BE37D', '#4FA9FF', '#FF7EB6', '#B47CFF'].map((c) => new THREE.Color(c)), []);
  const dummy = useMemo(() => new THREE.Object3D(), []);

  useLayoutEffect(() => {
    const m = ref.current;
    if (!m) return;
    parts.forEach((_, i) => m.setColorAt(i, colors[i % colors.length]));
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }, [parts, colors]);

  useFrame((_, rawDt) => {
    const m = ref.current;
    if (!m) return;
    const dt = Math.min(rawDt, 0.05);
    parts.forEach((p, i) => {
      p.y -= p.vy * dt;
      p.rx += p.vr * dt;
      p.rz += p.vr * 0.7 * dt;
      p.x += Math.sin(p.y * 2 + i) * 0.3 * dt;
      if (p.y < -0.5) {
        p.y = 11 + Math.random() * 3;
        p.x = (Math.random() - 0.5) * 14;
      }
      dummy.position.set(p.x, p.y, p.z);
      dummy.rotation.set(p.rx, 0, p.rz);
      dummy.scale.setScalar(p.s);
      dummy.updateMatrix();
      m.setMatrixAt(i, dummy.matrix);
    });
    m.instanceMatrix.needsUpdate = true;
  });

  return (
    <instancedMesh ref={ref} args={[undefined, undefined, N]} frustumCulled={false}>
      <planeGeometry args={[1, 0.6]} />
      <meshBasicMaterial side={THREE.DoubleSide} />
    </instancedMesh>
  );
}

function OrbitCamera() {
  const { camera } = useThree();
  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    camera.position.x = Math.sin(t * 0.22) * 2.2;
    camera.position.y = 4.2 + Math.sin(t * 0.31) * 0.3;
    camera.position.z = 13;
    camera.lookAt(0, 1.7, 0);
  });
  return null;
}

/** Top-3 ducks on a podium rising from the water, slowly orbiting camera, confetti */
export function PodiumScene({ rankings }: { rankings: RankingEntry[] }) {
  const top3 = rankings.slice(0, 3);
  return (
    <Canvas
      shadows
      dpr={[1, 2]}
      camera={{ fov: 42, position: [0, 4.2, 13] }}
      gl={{ antialias: true }}
      onCreated={({ gl }) => {
        gl.toneMappingExposure = 1.1;
      }}
    >
      <Sky distance={1500} sunPosition={[42, 84, 30]} turbidity={5} rayleigh={1.4} mieCoefficient={0.004} mieDirectionalG={0.85} />
      <fog attach="fog" args={['#cfeef7', 40, 180]} />
      <ambientLight intensity={0.6} />
      <hemisphereLight args={['#bfe8ff', '#2f6f5a', 0.6]} />
      <PodiumLight />
      <Water halfWidth={30} length={160} centerZ={-10} />

      {COLUMNS.map((col) => {
        const entry = top3.find((r) => r.place === col.place);
        return (
          <group key={col.place} position={[col.x, 0, 0]}>
            <mesh position={[0, col.h / 2 - 0.3, 0]} castShadow receiveShadow>
              <cylinderGeometry args={[1.5, 1.75, col.h + 0.6, 36]} />
              <meshStandardMaterial color="#3B6E8F" roughness={0.55} />
            </mesh>
            <mesh position={[0, col.h + 0.03, 0]}>
              <cylinderGeometry args={[1.58, 1.58, 0.12, 36]} />
              <meshStandardMaterial color={col.color} metalness={0.55} roughness={0.3} />
            </mesh>
            <Html position={[0, col.h - 0.35, 1.65]} center zIndexRange={[5, 0]} style={{ pointerEvents: 'none' }}>
              <div className="rounded-full bg-slate-900/70 px-3 py-0.5 font-display text-lg font-extrabold text-white">{col.place}</div>
            </Html>
            {entry && (
              <group position={[0, col.h + 0.1, 0]} rotation={[0, Math.PI, 0]}>
                <PodiumDuck entry={entry} />
                <PodiumTag nickname={entry.nickname} color={entry.color} y={2.2} />
              </group>
            )}
          </group>
        );
      })}

      <Confetti />
      <OrbitCamera />
    </Canvas>
  );
}
