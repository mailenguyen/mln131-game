import * as THREE from 'three';
import { RENDER_WINDOW } from '@shared/constants';
import { sim } from '../sim';

/**
 * Active-window culling (Request #11): only the stretch of river from `behind` metres behind the
 * local duck to `ahead` metres ahead of it is updated / drawn. World z runs from 0 (start) to
 * −TRACK_LENGTH (finish), so "ahead" means a SMALLER z. Obstacle / buoy / prop lists are sorted by
 * z descending, which makes the window a contiguous index range — found by binary search.
 */
export const WINDOW_BEHIND = RENDER_WINDOW.behind;
export const WINDOW_AHEAD = RENDER_WINDOW.ahead;

/** true while world-z `z` lies inside the window (± slack) */
export function inWindow(z: number, slack = 0): boolean {
  const dz = z - sim.z; // > 0 → behind the duck, < 0 → ahead
  return dz <= WINDOW_BEHIND + slack && dz >= -(WINDOW_AHEAD + slack);
}

/**
 * Index range [first, last) of `keys` (sorted DESCENDING, like layout.obstacles) whose entries lie
 * inside the window. Returns a reused tuple → no per-frame allocation.
 */
const range: [number, number] = [0, 0];
export function windowRange(keys: ArrayLike<number>, slack = 0): readonly [number, number] {
  const zMax = sim.z + WINDOW_BEHIND + slack; // nearest (behind-most) z still visible
  const zMin = sim.z - WINDOW_AHEAD - slack; // farthest z still visible
  const n = keys.length;
  // first index with key <= zMax
  let lo = 0;
  let hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (keys[mid] > zMax) lo = mid + 1;
    else hi = mid;
  }
  const first = lo;
  // first index with key < zMin
  lo = first;
  hi = n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (keys[mid] >= zMin) lo = mid + 1;
    else hi = mid;
  }
  range[0] = first;
  range[1] = lo;
  return range;
}

interface Packed {
  keys: Float64Array;
  mats: Float32Array;
  cols: Float32Array | null;
  first: number;
  last: number;
}
const packed = new WeakMap<THREE.InstancedMesh, Packed>();

/**
 * STATIC instanced meshes (biome props, rocks, lilies …): keep a pristine copy of every instance
 * matrix / colour once, then per frame memcpy the in-window slice to the front of the live buffer
 * and set `mesh.count` — the GPU only draws what is near the duck. No-op while the range is unchanged.
 * Returns the number of drawn instances.
 */
export function packWindow(mesh: THREE.InstancedMesh, keys: ArrayLike<number>, slack = 0): number {
  let p = packed.get(mesh);
  if (!p) {
    const n = mesh.instanceMatrix.count;
    p = {
      keys: Float64Array.from(keys),
      mats: (mesh.instanceMatrix.array as Float32Array).slice(),
      cols: mesh.instanceColor ? (mesh.instanceColor.array as Float32Array).slice() : null,
      first: -1,
      last: -1,
    };
    if (p.keys.length !== n) p.keys = p.keys.slice(0, n);
    packed.set(mesh, p);
    mesh.count = n;
  }
  const [first, last] = windowRange(p.keys, slack);
  if (first === p.first && last === p.last) return last - first;
  p.first = first;
  p.last = last;
  (mesh.instanceMatrix.array as Float32Array).set(p.mats.subarray(first * 16, last * 16));
  mesh.instanceMatrix.needsUpdate = true;
  if (p.cols && mesh.instanceColor) {
    (mesh.instanceColor.array as Float32Array).set(p.cols.subarray(first * 3, last * 3));
    mesh.instanceColor.needsUpdate = true;
  }
  mesh.count = last - first;
  return mesh.count;
}
