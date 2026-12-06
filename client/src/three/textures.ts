import * as THREE from 'three';

const FONT = '"Baloo 2", "Be Vietnam Pro", "Segoe UI", Roboto, Arial, sans-serif';

function canvasTexture(canvas: HTMLCanvasElement): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/** Wide banner with (optionally) checkered borders — used on the start / finish gates */
export function makeBannerTexture(text: string, bg: string, fg: string, opts: { checker?: boolean; w?: number; h?: number } = {}): THREE.CanvasTexture {
  const w = opts.w ?? 1024;
  const h = opts.h ?? 256;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  if (opts.checker) {
    const s = h / 4;
    for (let x = 0; x < Math.ceil(w / s); x++) {
      for (let y = 0; y < 2; y++) {
        ctx.fillStyle = (x + y) % 2 === 0 ? '#FFFFFF' : '#15151A';
        ctx.fillRect(x * s, y * s, s, s);
        ctx.fillRect(x * s, h - (2 - y) * s, s, s);
      }
    }
  }
  ctx.fillStyle = fg;
  ctx.font = `800 ${Math.floor(h * 0.46)}px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(0,0,0,0.3)';
  ctx.shadowBlur = 10;
  ctx.fillText(text, w / 2, h / 2 + h * 0.03);
  return canvasTexture(c);
}

/** Checker pattern painted on the water at the finish line */
export function makeCheckerTexture(cols = 24, rows = 2, size = 32): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = cols * size;
  c.height = rows * size;
  const ctx = c.getContext('2d')!;
  for (let x = 0; x < cols; x++) {
    for (let y = 0; y < rows; y++) {
      ctx.fillStyle = (x + y) % 2 === 0 ? '#FFFFFF' : '#15151A';
      ctx.fillRect(x * size, y * size, size, size);
    }
  }
  return canvasTexture(c);
}

/** Small label board (distance markers, podium numbers) */
export function makeLabelTexture(text: string, bg: string, fg: string, w = 256, h = 128): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = bg;
  roundRect(ctx, 0, 0, w, h, 24);
  ctx.fill();
  ctx.lineWidth = 10;
  ctx.strokeStyle = 'rgba(0,0,0,0.35)';
  roundRect(ctx, 5, 5, w - 10, h - 10, 20);
  ctx.stroke();
  ctx.fillStyle = fg;
  ctx.font = `800 ${Math.floor(h * 0.55)}px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, h / 2 + 4);
  return canvasTexture(c);
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}
