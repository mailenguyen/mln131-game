export function formatTime(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/** 3500 -> "3,5s" (Vietnamese decimal comma) */
export function formatSec(ms: number): string {
  return `${(ms / 1000).toFixed(1).replace('.', ',')}s`;
}

export function formatMeters(m: number): string {
  return `${Math.round(m).toLocaleString('vi-VN')} m`;
}

export function formatClock(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}.${String(Math.floor((s % 1) * 10))}`;
}
