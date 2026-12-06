/**
 * The four track biomes ("Đa Dạng Cảnh Quan Theo Chặng Đua").
 *
 * The river is split into four equal stretches (0–25 %, 25–50 %, 50–75 %, 75–100 % of the
 * track). Every client derives the biome from the local duck's progress — no network traffic —
 * and blends the palettes across ±BIOME_BLEND so the transition is seamless.
 *
 * The server only needs the DISCRETE zone (environmental hazards are zone-gated); the colour
 * tables are client-only but live here so the two can never drift apart.
 */
import { BIOME_COUNT } from './constants';

export interface Biome {
  id: 'forest' | 'desert' | 'glacier' | 'volcano';
  name: string;
  /** river palette (matches the Water shader uniforms) */
  water: { deep: string; shallow: string };
  /** fresnel / sky-reflection tint of the water (rgb 0..1) */
  fresnel: [number, number, number];
  /** how strongly the fresnel tint is applied (obsidian = faint glints, not a warm wash) */
  fresnelStrength: number;
  fog: { color: string; near: number; far: number };
  /** transparent dome tint layered over the physical sky (crimson twilight etc.) */
  skyTint: { color: string; opacity: number };
  /** drei <Sky/> parameters, lerped per frame */
  sky: { sun: [number, number, number]; turbidity: number; rayleigh: number; mie: number };
  ambient: { color: string; intensity: number };
  hemi: { sky: string; ground: string; intensity: number };
  sun: { color: string; intensity: number };
  bank: string;
  shore: string;
}

export const BIOMES: readonly Biome[] = [
  {
    id: 'forest',
    name: 'Suối Rừng Xanh',
    water: { deep: '#1379A8', shallow: '#49CDE8' },
    fresnel: [0.75, 0.95, 1.0],
    fresnelStrength: 0.45,
    fog: { color: '#cfeef7', near: 70, far: 340 },
    skyTint: { color: '#ffffff', opacity: 0 },
    sky: { sun: [42, 84, 30], turbidity: 5, rayleigh: 1.4, mie: 0.004 },
    ambient: { color: '#dfefff', intensity: 0.55 },
    hemi: { sky: '#bfe8ff', ground: '#3f7a3a', intensity: 0.75 },
    sun: { color: '#FFF4D6', intensity: 2.6 },
    bank: '#58B34A',
    shore: '#E9D8A6',
  },
  {
    id: 'desert',
    name: 'Hẻm Núi Sa Mạc',
    water: { deep: '#9C5A14', shallow: '#E8A840' },
    fresnel: [1.0, 0.86, 0.58],
    fresnelStrength: 0.38,
    fog: { color: '#F1C79A', near: 60, far: 320 },
    skyTint: { color: '#FFB060', opacity: 0.14 },
    sky: { sun: [60, 38, 30], turbidity: 8, rayleigh: 2.2, mie: 0.006 },
    ambient: { color: '#FFE3B8', intensity: 0.6 },
    hemi: { sky: '#FFD9A6', ground: '#9A6B3A', intensity: 0.7 },
    sun: { color: '#FFC46B', intensity: 3.0 },
    bank: '#D9A05B',
    shore: '#EDD3A2',
  },
  {
    id: 'glacier',
    name: 'Sông Băng Tuyết Phủ',
    water: { deep: '#1B6FA6', shallow: '#A6E3F7' },
    fresnel: [0.92, 0.98, 1.0],
    fresnelStrength: 0.42,
    fog: { color: '#EAF4FB', near: 55, far: 300 },
    skyTint: { color: '#CFE8FF', opacity: 0.1 },
    sky: { sun: [30, 70, 40], turbidity: 2, rayleigh: 1.0, mie: 0.002 },
    ambient: { color: '#EAF4FF', intensity: 0.7 },
    hemi: { sky: '#DDEEFF', ground: '#A9C2D1', intensity: 0.8 },
    sun: { color: '#FFFFFF', intensity: 2.9 },
    bank: '#F3F7FA',
    shore: '#D9E6EE',
  },
  {
    id: 'volcano',
    name: 'Miệng Núi Lửa Thiên Thạch',
    water: { deep: '#0B0A12', shallow: '#241420' },
    fresnel: [1.0, 0.42, 0.16],
    fresnelStrength: 0.08,
    fog: { color: '#4A1C20', near: 50, far: 280 },
    skyTint: { color: '#7A1E1E', opacity: 0.42 },
    sky: { sun: [-30, 10, 60], turbidity: 14, rayleigh: 3.5, mie: 0.02 },
    ambient: { color: '#6A3034', intensity: 0.5 },
    hemi: { sky: '#8A3030', ground: '#1A0A0A', intensity: 0.55 },
    sun: { color: '#FF6A3D', intensity: 1.6 },
    bank: '#2B2226',
    shore: '#3E3035',
  },
] as const;

/** Half-width of the blend band around each biome boundary, in track progress (0.025 = 30 m of 1200) */
export const BIOME_BLEND = 0.025;

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/** Discrete zone index 0..3 for a track progress (0..1) — used by gameplay (hazards, bots) */
export function biomeIndexAt(progress: number): number {
  return Math.min(BIOME_COUNT - 1, Math.max(0, Math.floor(clamp01(progress) * BIOME_COUNT)));
}

/** Discrete zone index for a world z (track runs from 0 to −length) */
export function biomeIndexAtZ(z: number, length: number): number {
  return biomeIndexAt(-z / length);
}

/**
 * Blended biome weights (sum = 1) for a track progress. Inside a stretch the weight is 1 for
 * that biome; across ±BIOME_BLEND around a boundary it eases linearly into the next one.
 */
export function biomeWeights(progress: number): number[] {
  const u = clamp01(progress);
  const w = new Array<number>(BIOME_COUNT).fill(0);
  // nearest boundary
  const scaled = u * BIOME_COUNT;
  const zone = Math.min(BIOME_COUNT - 1, Math.floor(scaled));
  const centre = zone + 0.5;
  // distance to the boundary in the direction of the nearest edge, in progress units
  const half = BIOME_BLEND;
  if (scaled < centre) {
    if (zone > 0 && scaled - zone < half * BIOME_COUNT) {
      const k = clamp01((scaled - zone) / (half * BIOME_COUNT)); // 0 at the boundary → 1 inside
      w[zone] = 0.5 + 0.5 * k;
      w[zone - 1] = 0.5 - 0.5 * k;
    } else w[zone] = 1;
  } else {
    if (zone < BIOME_COUNT - 1 && zone + 1 - scaled < half * BIOME_COUNT) {
      const k = clamp01((zone + 1 - scaled) / (half * BIOME_COUNT));
      w[zone] = 0.5 + 0.5 * k;
      w[zone + 1] = 0.5 - 0.5 * k;
    } else w[zone] = 1;
  }
  return w;
}

/** Linear blend of a numeric tuple across the biomes */
export function blendTuple<T extends number>(weights: number[], pick: (b: Biome) => T): number {
  let v = 0;
  for (let i = 0; i < BIOME_COUNT; i++) v += weights[i] * pick(BIOMES[i]);
  return v;
}
