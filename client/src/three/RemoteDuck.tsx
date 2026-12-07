import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { Group, Sprite, SpriteMaterial } from 'three';
import { AdditiveBlending } from 'three';
import { BASE_SPEED, FX_SONIC_VICTIM_FLASH_MS, NAMETAG } from '@shared/constants';
import type { MatchPlayer } from '@shared/types';
import { useStore } from '../store';
import { clamp, sim } from '../sim';
import { inWindow } from './window';
import { Duck, type DuckAnim } from './Duck';
import { NameTag, NAMETAG_PX, makeNametagMaterial, overlayActive } from './NameTag';
import { SplashTrail } from './Effects';

/**
 * Other players' ducks: interpolate toward server snapshots with light dead-reckoning.
 * Ducks never collide with each other — they simply pass through one another — so a
 * 30-duck crowd can never push anyone into a hazard.
 *
 * Request #11:
 *  - ACTIVE-WINDOW CULLING: a duck outside [25 m behind, 130 m ahead] of the local duck is hidden and
 *    skips all per-frame decoration work (its position is still interpolated so it reappears in place).
 *  - NAMETAG DECLUTTERING: `sim.tagSet` (computed once per frame by Sim) holds the ≤ 6 closest opponents
 *    within 45 m AHEAD; everyone else's tag is hidden. Selected tags fade/shrink toward 45 m and fade
 *    further when they sit over the centre lane directly in front of the local duck.
 */
export function RemoteDuck({ player, trackLength }: { player: MatchPlayer; trackLength: number }) {
  const group = useRef<Group>(null);
  const tagSprite = useRef<Sprite>(null);
  const anim = useRef<DuckAnim>({ speedRatio: 1, fxKind: null, steer: 0, shield: false });
  const cur = useRef({ x: player.x0, z: 0, init: false });
  const tag = useRef({ opacity: 1, scale: 1, hidden: true });
  const badge = useRef<Group>(null);
  // Request #10: white flash shell around a duck that was just knocked back by Súng Sóng Âm / hit by a rocket
  const hitFlash = useRef<THREE.Mesh>(null);
  const hitFlashMat = useMemo(
    () => new THREE.MeshBasicMaterial({ color: '#FFFFFF', transparent: true, opacity: 0, depthWrite: false, toneMapped: false, blending: AdditiveBlending }),
    [],
  );
  // opponent nametag: one cached canvas texture + sprite material per duck (no DOM, no per-frame layout)
  const tagMat = useMemo(() => makeNametagMaterial(player.nickname, player.color), [player.nickname, player.color]);
  const tagAspect = useMemo(() => {
    const img = tagMat.map?.image as { width: number; height: number } | undefined;
    return img ? img.width / img.height : 4;
  }, [tagMat]);

  useFrame((state, rawDt) => {
    const g = group.current;
    if (!g) return;
    const dt = Math.min(rawDt, 0.05); // Request #13: 50 ms clamp in every useFrame
    const s = useStore.getState();
    const st = s.states[player.id];
    if (st) {
      const age = Math.min(0.5, (performance.now() - st.recvAt) / 1000);
      const prog = Math.min(1, st.progress + (st.speed * age) / trackLength);
      const tz = -prog * trackLength;
      if (!cur.current.init) {
        cur.current = { x: st.x, z: tz, init: true };
      } else {
        const k = 1 - Math.exp(-dt * 10);
        const desiredSteer = clamp((st.x - cur.current.x) * 1.2, -1, 1);
        anim.current.steer += (desiredSteer - anim.current.steer) * Math.min(1, dt * 6);
        cur.current.x += (st.x - cur.current.x) * k;
        cur.current.z += (tz - cur.current.z) * k;
      }
      anim.current.speedRatio = st.speed / BASE_SPEED;
      anim.current.fxKind = st.fx && st.fx.rem > 0 ? st.fx.kind : null;
      anim.current.shield = (st.shield ?? 0) > 0;
    }
    g.position.set(cur.current.x, 0, cur.current.z);

    // ---- active-window culling: nothing outside [−25 m, +130 m] is drawn or decorated ----
    const near = inWindow(cur.current.z, 6);
    g.visible = near;
    const sprite = tagSprite.current;
    if (!near) {
      if (sprite) sprite.visible = false;
      return;
    }
    if (st && badge.current) {
      // armed combat item → a small glowing marker above the duck (so rivals see the threat)
      badge.current.visible = st.weapon !== null && st.weapon !== undefined;
      if (st.weapon) {
        badge.current.position.y = 2.1 + Math.sin(performance.now() / 300) * 0.08;
        badge.current.rotation.y = performance.now() / 400;
      }
    }

    // ---- combat hit flash (sonic shove / rocket / egg) --------------------------------
    if (hitFlash.current) {
      const now = performance.now();
      let hitAt = -1;
      for (const h of s.combatHits) if (h.victimId === player.id && !h.blocked) hitAt = Math.max(hitAt, h.at);
      const age = now - hitAt;
      if (hitAt > 0 && age < FX_SONIC_VICTIM_FLASH_MS) {
        hitFlash.current.visible = true;
        hitFlash.current.scale.setScalar(1.6 + (age / FX_SONIC_VICTIM_FLASH_MS) * 0.9);
        hitFlashMat.opacity = (1 - age / FX_SONIC_VICTIM_FLASH_MS) * 0.85;
      } else {
        hitFlash.current.visible = false;
      }
    }

    // ---- nametag decluttering (sprite only, no React re-render) ---------------------
    if (sprite) {
      const selected = sim.tagSet.has(player.id);
      const dz = cur.current.z - sim.z; // < 0 → the opponent is AHEAD of the local duck
      const dist = -dz;
      let targetOpacity = 1;
      let targetScale = 1;
      if (dist > NAMETAG.fadeStart) {
        const f = clamp((dist - NAMETAG.fadeStart) / (NAMETAG.range - NAMETAG.fadeStart), 0, 1);
        targetOpacity = 1 - (1 - NAMETAG.minOpacity) * f;
        targetScale = 1 - (1 - NAMETAG.minScale) * f;
      }
      // over the centre lane right in front of me → fade so the sightline stays clean
      const dx = Math.abs(cur.current.x - sim.x);
      const kx = clamp((NAMETAG.centerHalfWidth - dx) / 1.2, 0, 1);
      const kz = clamp((dist - 4) / 4, 0, 1) * clamp((30 - dist) / 8, 0, 1);
      targetOpacity *= 1 - kx * kz * (1 - NAMETAG.centerFadeOpacity);
      const hide = !selected || overlayActive(s);
      const k = 1 - Math.exp(-dt * 6);
      const tg = tag.current;
      tg.opacity += (targetOpacity - tg.opacity) * k;
      tg.scale += (targetScale - tg.scale) * k;
      tg.hidden = hide;
      sprite.visible = !hide;
      tagMat.opacity = tg.opacity;
      // constant on-screen size (sizeAttenuation=false): scale is in "world units at depth 1"
      const cam = state.camera as THREE.PerspectiveCamera;
      const px = NAMETAG_PX * tg.scale;
      const sy = (px * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / (state.size.height / 2);
      sprite.scale.set(sy * tagAspect, sy, 1);
    }
  });

  return (
    <>
      <group ref={group}>
        <Duck color={player.color} accessory={player.accessory} animRef={anim} />
        <group ref={badge} visible={false} position={[0, 2.1, 0]}>
          <mesh>
            <sphereGeometry args={[0.32, 12, 10]} />
            <meshBasicMaterial color="#7DD3FC" transparent opacity={0.9} depthWrite={false} toneMapped={false} blending={AdditiveBlending} />
          </mesh>
          <mesh>
            <octahedronGeometry args={[0.18, 0]} />
            <meshBasicMaterial color="#FFFFFF" toneMapped={false} />
          </mesh>
        </group>
        <NameTag material={tagMat} spriteRef={tagSprite} />
        <mesh ref={hitFlash} position={[0, 0.7, 0]} material={hitFlashMat} visible={false}>
          <sphereGeometry args={[1, 14, 10]} />
        </mesh>
      </group>
      <SplashTrail targetRef={group} animRef={anim} />
    </>
  );
}
