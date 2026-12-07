import { useLayoutEffect, useMemo } from 'react';
import type { Object3D } from 'three';
import { useThree } from '@react-three/fiber';
import { useStore } from '../store';
import { sim } from '../sim';
import { generateLayout } from '@shared/obstacles';
import { Water } from './Water';
import { Environment } from './Environment';
import { Buoys } from './Buoys';
import { Gates } from './Gates';
import { Obstacles } from './Obstacles';
import { FollowLight } from './FollowLight';
import { Sim, LocalDuck } from './Sim';
import { RemoteDuck } from './RemoteDuck';
import { SiphonBeams } from './Effects';
import { Combat } from './Combat';
import { ParticleRing } from './particles';
import { CameraRig } from './CameraRig';
import { NewObstacles } from './NewObstacles';
import { Meteors } from './Meteors';
import { Portals } from './Portals';
import { Atmosphere, Weather } from './Biomes3D';
import { meteorSites } from '@shared/hazards';
import { portalSites } from '@shared/portals';

export function RiverScene() {
  const match = useStore((s) => s.match);
  const myId = useStore((s) => s.myId);
  const gone = useStore((s) => s.gone);
  const isSpectator = useStore((s) => s.isSpectator);
  const seed = match?.payload.seed ?? 0;
  const halfWidth = match?.payload.halfWidth ?? 10;
  const trackLength = match?.payload.trackLength ?? 1800;
  // Deterministic: every client derives the identical river from the match seed.
  const layout = useMemo(() => (match ? generateLayout(seed, halfWidth, trackLength) : null), [match, seed, halfWidth, trackLength]);
  const meteors = useMemo(() => (match ? meteorSites(seed, halfWidth, trackLength) : []), [match, seed, halfWidth, trackLength]);
  const portals = useMemo(() => (match ? portalSites(seed, halfWidth, trackLength) : []), [match, seed, halfWidth, trackLength]);

  if (!match || !myId || !layout) return null;
  const { players } = match.payload;
  const me = players.find((p) => p.id === myId);
  // Request #14: the host / admin has no duck — every racer is a RemoteDuck and `sim` (the culling + camera
  // anchor) trails the watched one, so the river renders around whoever is being watched
  if (!me && !isSpectator) return null;

  return (
    <>
      {/* atmosphere first: its useFrame sets the light colours the sun light reads every frame */}
      <Atmosphere />
      <FollowLight />
      <Weather />

      <Water halfWidth={halfWidth} length={trackLength + 500} centerZ={-trackLength / 2 - 100} trackLength={trackLength} />
      <Environment halfWidth={halfWidth} length={trackLength} />
      <Buoys halfWidth={halfWidth} length={trackLength} />
      <Obstacles layout={layout} />
      <NewObstacles layout={layout} />
      <Meteors sites={meteors} />
      <Portals sites={portals} />
      <Gates halfWidth={halfWidth} length={trackLength} />

      {/* order matters: sim first, then ducks, then camera */}
      <Sim />
      {me && <LocalDuck player={me} />}
      {players
        .filter((p) => (me ? p.id !== myId : true) && !gone.includes(p.id))
        .map((p) => (
          <RemoteDuck key={p.id} player={p} trackLength={trackLength} />
        ))}
      <SiphonBeams />
      <Combat />
      {/* Requests #11/#12: the single global burst-particle cloud (cap 36) */}
      <ParticleRing />
      <CameraRig />
      {/* last: compiles every program in the graph (hidden pools included) once, at load */}
      <Precompile />
    </>
  );
}

/**
 * Request #12/#13 — shader pre-warm. Two steps, once, after the full scene graph is committed (useLayoutEffect,
 * last child) and before the first rendered frame:
 *  1. `gl.compile(scene, camera)` walks the WHOLE scene graph (visible or not) and issues compile + link for
 *     every material program.
 *  2. Request #13: a warm-up RENDER of the whole graph with every object visible and un-culled. three.js only
 *     resolves a program lazily on first use (getProgramInfoLog / getShaderInfoLog / uniform lookup = a
 *     synchronous GPU-process round trip — three's own comment: "It may cause a stall when it's first used"),
 *     so step 1 alone still left the first rocket blast / stun stars / muzzle flash / meteor / portal paying a
 *     full shader link on the main thread MID-RACE. Forcing that first use here moves the whole cost into the
 *     countdown; the warm-up frame is cleared so it never reaches the screen. Cost → `sim.shadersCompiledMs`.
 */
function Precompile() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  useLayoutEffect(() => {
    const t0 = performance.now();
    const flippedVisible: Object3D[] = [];
    const flippedCull: Object3D[] = [];
    try {
      gl.compile(scene, camera);
      scene.traverse((o) => {
        if (!o.visible) {
          flippedVisible.push(o);
          o.visible = true;
        }
        const r = o as Object3D & { isMesh?: boolean; isPoints?: boolean; isLine?: boolean; isSprite?: boolean };
        if ((r.isMesh || r.isPoints || r.isLine || r.isSprite) && r.frustumCulled) {
          flippedCull.push(o);
          r.frustumCulled = false;
        }
      });
      gl.render(scene, camera);
      gl.clear(true, true, true);
    } finally {
      for (const o of flippedCull) o.frustumCulled = true;
      for (const o of flippedVisible) o.visible = false;
      sim.shadersCompiledMs = Math.round(performance.now() - t0);
    }
  }, [gl, scene, camera]);
  return null;
}
