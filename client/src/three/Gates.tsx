import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { inWindow } from './window';
import * as THREE from 'three';
import { makeBannerTexture, makeCheckerTexture, makeLabelTexture } from './textures';

// Arch geometry. The chase camera sits 7–9 m above the water, so the banner is kept above
// that (bottom edge ≈ 9.1 m): the player always starts the race looking *under* the arch.
const PILLAR_H = 14;
const BANNER_Y = 12.2;
const BANNER_H = 3.2;
// The start arch stands just *behind* the starting line: the chase camera (z ≈ +13…15)
// looks forward past it, so the banner is never between the camera and the duck.
const START_Z = 3;

function Gate({ z, width, tex, color }: { z: number; width: number; tex: THREE.Texture; color: string }) {
  const pillarX = width / 2;
  return (
    <group position={[0, 0, z]}>
      {[-1, 1].map((s) => (
        <group key={s} position={[s * pillarX, 0, 0]}>
          <mesh position={[0, PILLAR_H / 2, 0]}>
            <cylinderGeometry args={[0.5, 0.7, PILLAR_H, 14]} />
            <meshStandardMaterial color={color} roughness={0.5} />
          </mesh>
          <mesh position={[0, PILLAR_H + 0.7, 0]}>
            <sphereGeometry args={[0.8, 14, 10]} />
            <meshStandardMaterial color="#FFE14D" roughness={0.4} />
          </mesh>
        </group>
      ))}
      <mesh position={[0, BANNER_Y, 0]}>
        <planeGeometry args={[width, BANNER_H]} />
        <meshStandardMaterial map={tex} side={THREE.DoubleSide} roughness={0.8} />
      </mesh>
    </group>
  );
}

function Sign({ x, z, label, groupRef }: { x: number; z: number; label: string; groupRef: (g: THREE.Group | null) => void }) {
  const tex = useMemo(() => makeLabelTexture(label, '#FFD23F', '#1b1b1b'), [label]);
  return (
    <group ref={groupRef} position={[x, 0.3, z]}>
      <mesh position={[0, 1.3, 0]}>
        <cylinderGeometry args={[0.08, 0.1, 2.6, 8]} />
        <meshStandardMaterial color="#8B5A2B" roughness={0.9} />
      </mesh>
      <mesh position={[0, 2.5, 0]}>
        <planeGeometry args={[1.8, 0.9]} />
        <meshStandardMaterial map={tex} side={THREE.DoubleSide} roughness={0.8} />
      </mesh>
    </group>
  );
}

/** Start / finish arches with banners, checkered finish line on the water, distance signs */
export function Gates({ halfWidth, length }: { halfWidth: number; length: number }) {
  const finishTex = useMemo(() => makeBannerTexture('VỀ ĐÍCH', '#D7263D', '#FFFFFF', { checker: true }), []);
  const startTex = useMemo(() => makeBannerTexture('XUẤT PHÁT', '#1B9C5B', '#FFFFFF', { checker: true }), []);
  const checkerTex = useMemo(() => makeCheckerTexture(24, 2), []);
  const pillarX = halfWidth + 1.4;
  const width = pillarX * 2;
  // Wide rivers get a wide arch: tile the banner text instead of stretching one copy over 100 m.
  const tiles = Math.max(1, Math.round(width / 30));
  useEffect(() => {
    for (const tex of [finishTex, startTex]) {
      tex.wrapS = THREE.RepeatWrapping;
      tex.repeat.set(tiles, 1);
      tex.needsUpdate = true;
    }
  }, [finishTex, startTex, tiles]);
  const signs = useMemo(() => {
    const arr: number[] = [];
    for (let d = 200; d < length - 50; d += 200) arr.push(d);
    return arr;
  }, [length]);
  // Request #11: the distance signs are only drawn inside the active window
  const signRefs = useRef<(THREE.Group | null)[]>([]);
  useFrame(() => {
    for (let i = 0; i < signs.length; i++) {
      const g = signRefs.current[i];
      if (g) g.visible = inWindow(-signs[i], 20);
    }
  });

  return (
    <group>
      <Gate z={START_Z} width={width} tex={startTex} color="#1B9C5B" />
      <Gate z={-length} width={width} tex={finishTex} color="#D7263D" />

      {/* finish line painted on the water */}
      <mesh position={[0, 0.08, -length]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[halfWidth * 2, 3.2]} />
        <meshBasicMaterial map={checkerTex} />
      </mesh>
      {/* start line (under the arch) */}
      <mesh position={[0, 0.08, START_Z]} rotation={[-Math.PI / 2, 0, 0]}>
        <planeGeometry args={[halfWidth * 2, 0.5]} />
        <meshBasicMaterial color="#FFFFFF" transparent opacity={0.85} />
      </mesh>

      {signs.map((d, i) => (
        <Sign key={d} x={halfWidth + 2.4} z={-d} label={`${d}m`} groupRef={(el) => void (signRefs.current[i] = el)} />
      ))}
    </group>
  );
}
