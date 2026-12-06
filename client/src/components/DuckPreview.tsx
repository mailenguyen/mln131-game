import { useRef } from 'react';
import { Canvas, useFrame } from '@react-three/fiber';
import type { Group } from 'three';
import type { AccessoryId } from '@shared/types';
import { Duck } from '../three/Duck';

function SpinDuck({ color, accessory }: { color: string; accessory: AccessoryId }) {
  const ref = useRef<Group>(null);
  useFrame(({ clock }) => {
    if (ref.current) ref.current.rotation.y = 0.5 + Math.sin(clock.elapsedTime * 0.7) * 0.8;
  });
  return (
    <group ref={ref}>
      <Duck color={color} accessory={accessory} scale={1.15} />
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.12, 0]}>
        <circleGeometry args={[1.8, 40]} />
        <meshStandardMaterial color="#2BB3D6" roughness={0.35} />
      </mesh>
    </group>
  );
}

/** Small rotating 3D preview of the player's duck (lobby / home) */
export function DuckPreview({ color, accessory }: { color: string; accessory: AccessoryId }) {
  return (
    <div className="h-52 w-full">
      <Canvas dpr={[1, 2]} camera={{ fov: 32, position: [0, 1.7, 5.4] }} gl={{ antialias: true, alpha: true }}>
        <ambientLight intensity={0.8} />
        <directionalLight position={[3, 6, 3]} intensity={1.6} />
        <directionalLight position={[-4, 2, -2]} intensity={0.4} color="#9fdcff" />
        <SpinDuck color={color} accessory={accessory} />
      </Canvas>
    </div>
  );
}
