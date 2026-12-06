import { useMemo } from 'react';
import { useStore } from '../store';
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
  if (!me) return null;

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
      <LocalDuck player={me} />
      {players
        .filter((p) => p.id !== myId && !gone.includes(p.id))
        .map((p) => (
          <RemoteDuck key={p.id} player={p} trackLength={trackLength} />
        ))}
      <SiphonBeams />
      <Combat />
      {/* Request #11: the single global burst-particle cloud (cap 100) */}
      <ParticleRing />
      <CameraRig />
    </>
  );
}
