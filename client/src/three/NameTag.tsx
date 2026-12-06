import { useMemo, type RefObject } from 'react';
import * as THREE from 'three';
import { nametagTexture } from './labels';

/**
 * True while a question banner or the mystery-card bar is on screen — every opponent nametag is hidden
 * then so no tag can ever sit on top of the answer buttons or the card row.
 */
export function overlayActive(s: { quiz: unknown; cards: unknown }): boolean {
  return s.quiz !== null || s.cards !== null;
}

/**
 * Opponent nametag — a `THREE.Sprite` billboard with a canvas texture that is drawn ONCE per
 * nickname/colour pair and cached (Request #11: no `<Html>` DOM overlays in the race scene).
 * Constant on-screen size (`sizeAttenuation: false`), drawn on top of the 3D scene like the old DOM
 * pill was. The owner (RemoteDuck) tunes `material.opacity` / the sprite scale every frame —
 * no React re-render, no layout thrash.
 *
 * The LOCAL duck gets no nametag at all — see `SelfHalo` / the mini crown in Sim.tsx.
 */
export const NAMETAG_PX = 26; // on-screen height of an opponent tag (CSS px)

/**
 * The owner creates the (cached-texture) material and keeps a ref to it so it can tune `opacity`
 * every frame; the sprite ref is used for visibility + the constant on-screen scale.
 */
export function NameTag({ material, spriteRef }: { material: THREE.SpriteMaterial; spriteRef: RefObject<THREE.Sprite> }) {
  return <sprite ref={spriteRef} material={material} position={[0, -1.05, 0]} renderOrder={10} scale={[0.1, 0.03, 1]} visible={false} />;
}

/** Cached sprite material for an opponent tag (one texture per nickname/colour pair) */
export function makeNametagMaterial(nickname: string, color: string): THREE.SpriteMaterial {
  return new THREE.SpriteMaterial({
    map: nametagTexture(nickname, color),
    transparent: true,
    depthTest: false,
    depthWrite: false,
    sizeAttenuation: false,
    toneMapped: false,
  });
}
