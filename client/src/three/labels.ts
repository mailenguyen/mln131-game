import * as THREE from 'three';

/**
 * Cached canvas textures for lightweight `THREE.Sprite` billboards (Request #11).
 * Every texture is drawn ONCE and then reused by all pooled sprites / all frames — nothing here
 * runs inside a frame loop. Replaces the per-frame DOM layout thrash of drei `<Html>` overlays.
 */
const FONT_DISPLAY = '"Baloo 2", "Be Vietnam Pro", "Segoe UI", Roboto, Arial, sans-serif';
const FONT_SANS = '"Be Vietnam Pro", "Segoe UI", Roboto, Arial, sans-serif';

function finish(c: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

/** Big italic impact label ("BUMP!", "BUMP!!", "BÙM!") — white fill, dark stroke, soft glow */
const impactCache = new Map<string, THREE.CanvasTexture>();
export function impactTexture(text: string, glow = 'rgba(0,0,0,0.45)'): THREE.CanvasTexture {
  const key = `${text}|${glow}`;
  const hit = impactCache.get(key);
  if (hit) return hit;
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 192;
  const ctx = c.getContext('2d')!;
  ctx.font = `italic 900 128px ${FONT_DISPLAY}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 18;
  ctx.strokeStyle = 'rgba(8,60,90,0.85)';
  ctx.strokeText(text, 256, 100);
  ctx.shadowColor = glow;
  ctx.shadowBlur = 26;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillText(text, 256, 100);
  const tex = finish(c);
  tex.userData.text = text;
  impactCache.set(key, tex);
  return tex;
}

/** Compact opponent nametag pill: colour dot + nickname (one texture per nickname/colour pair) */
const tagCache = new Map<string, THREE.CanvasTexture>();
export function nametagTexture(nickname: string, color: string): THREE.CanvasTexture {
  const key = `${nickname}|${color}`;
  const hit = tagCache.get(key);
  if (hit) return hit;
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d')!;
  ctx.font = `700 30px ${FONT_SANS}`;
  const text = nickname.length > 16 ? nickname.slice(0, 15) + '…' : nickname;
  const tw = Math.ceil(ctx.measureText(text).width);
  const w = Math.min(640, tw + 76);
  const h = 56;
  c.width = w;
  c.height = h;
  // re-set after resizing the canvas (a resize resets the context state)
  ctx.font = `700 30px ${FONT_SANS}`;
  ctx.textBaseline = 'middle';
  // pill
  const r = h / 2;
  ctx.fillStyle = 'rgba(15,23,42,0.82)';
  ctx.beginPath();
  ctx.moveTo(r, 0);
  ctx.lineTo(w - r, 0);
  ctx.arc(w - r, r, r, -Math.PI / 2, Math.PI / 2);
  ctx.lineTo(r, h);
  ctx.arc(r, r, r, Math.PI / 2, -Math.PI / 2);
  ctx.closePath();
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.stroke();
  // colour dot
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(r + 2, r, 9, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.7)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  // nickname
  ctx.fillStyle = '#FFFFFF';
  ctx.textAlign = 'left';
  ctx.fillText(text, r + 20, r + 1);
  const tex = finish(c);
  tagCache.set(key, tex);
  return tex;
}

/** Soft round dot so point particles don't render as hard squares */
let softDot: THREE.CanvasTexture | null = null;
export function softDotTexture(): THREE.CanvasTexture {
  if (softDot) return softDot;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.4, 'rgba(255,255,255,0.85)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  softDot = finish(c);
  return softDot;
}

/** Dark soft blob used as the cheap "shadow" under ducks / rocks / logs (no shadow maps) */
let blob: THREE.CanvasTexture | null = null;
export function blobShadowTexture(): THREE.CanvasTexture {
  if (blob) return blob;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 6, 64, 64, 62);
  g.addColorStop(0, 'rgba(10,20,30,0.55)');
  g.addColorStop(0.55, 'rgba(10,20,30,0.32)');
  g.addColorStop(1, 'rgba(10,20,30,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  blob = finish(c);
  return blob;
}
