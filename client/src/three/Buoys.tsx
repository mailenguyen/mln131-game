import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { windowRange } from './window';

/** Red/white edge buoys bobbing on the waves — the only markers on the water (no lane dots).
 * Only the buoys inside the active window (−25 m … +130 m) are animated / drawn (Request #11). */
export function Buoys({ halfWidth, length }: { halfWidth: number; length: number }) {
  const bodyRef = useRef<THREE.InstancedMesh>(null);
  const bandRef = useRef<THREE.InstancedMesh>(null);
  const dummy = useMemo(() => new THREE.Object3D(), []);

  const buoys = useMemo(() => {
    const arr: { x: number; z: number; ph: number }[] = [];
    let i = 0;
    for (let z = 12; z > -(length + 30); z -= 12, i++) {
      arr.push({ x: -(halfWidth - 0.5), z, ph: i * 0.7 });
      arr.push({ x: halfWidth - 0.5, z, ph: i * 0.7 + 1.3 });
    }
    return arr;
  }, [halfWidth, length]);
  /** z per buoy, descending (two per row) → contiguous active-window range */
  const buoyZ = useMemo(() => Float64Array.from(buoys, (u) => u.z), [buoys]);

  useFrame(({ clock }) => {
    const t = clock.elapsedTime;
    const b = bodyRef.current;
    const band = bandRef.current;
    if (!b || !band) return;
    const [lo, hi] = windowRange(buoyZ, 4);
    const n = hi - lo;
    b.count = n;
    band.count = n;
    for (let i = lo; i < hi; i++) {
      const u = buoys[i];
      const slot = i - lo;
      const y = 0.2 + Math.sin(t * 1.8 + u.ph) * 0.12;
      dummy.position.set(u.x, y, u.z);
      dummy.rotation.set(Math.sin(t * 1.3 + u.ph) * 0.08, 0, Math.cos(t * 1.1 + u.ph) * 0.08);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      b.setMatrixAt(slot, dummy.matrix);
      dummy.position.y = y + 0.18;
      dummy.updateMatrix();
      band.setMatrixAt(slot, dummy.matrix);
    }
    if (n > 0) {
      b.instanceMatrix.needsUpdate = true;
      band.instanceMatrix.needsUpdate = true;
    }
  });

  return (
    <group>
      <instancedMesh ref={bodyRef} args={[undefined, undefined, Math.max(1, buoys.length)]} frustumCulled={false}>
        <cylinderGeometry args={[0.38, 0.5, 0.9, 12]} />
        <meshLambertMaterial color="#E63946" />
      </instancedMesh>
      <instancedMesh ref={bandRef} args={[undefined, undefined, Math.max(1, buoys.length)]} frustumCulled={false}>
        <cylinderGeometry args={[0.44, 0.46, 0.24, 12]} />
        <meshLambertMaterial color="#FFFFFF" />
      </instancedMesh>
    </group>
  );
}
