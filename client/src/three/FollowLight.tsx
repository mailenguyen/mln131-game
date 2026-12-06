import { useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { sim } from '../sim';
import { atmo } from './Biomes3D';

/**
 * Sun light that follows the local duck down the track. Request #11: it casts NO shadow maps — the
 * scene uses flat blob shadows under the ducks / rocks instead (a 2048² shadow pass over a 140 m
 * frustum full of instanced obstacles was the single most expensive draw of the frame).
 */
export function FollowLight() {
  const light = useRef<THREE.DirectionalLight>(null);
  const target = useMemo(() => new THREE.Object3D(), []);

  useLayoutEffect(() => {
    const l = light.current;
    if (!l) return;
    l.target = target;
  }, [target]);

  useFrame(() => {
    const l = light.current;
    if (!l) return;
    l.position.set(sim.x + 35, 70, sim.z + 25);
    target.position.set(sim.x, 0, sim.z - 15);
    target.updateMatrixWorld();
    l.color.copy(atmo.sunColor); // biome-blended sun (warm amber / arctic white / crimson)
    l.intensity = atmo.sunIntensity;
  });

  return (
    <>
      <primitive object={target} />
      <directionalLight ref={light} intensity={2.6} color="#FFF4D6" />
    </>
  );
}
