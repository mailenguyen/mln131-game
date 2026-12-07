import type { MouseEvent, PointerEvent } from 'react';
import { input } from '../input';
import { useIsTouch, useTick } from '../hooks/useTick';
import { useStore } from '../store';

/** On-screen steering buttons for phones / tablets (arrows swap while controls are inverted) */
export function TouchControls() {
  const touch = useIsTouch();
  useTick(4);
  const fx = useStore((s) => s.fx);
  const isSpectator = useStore((s) => s.isSpectator);
  if (!touch || isSpectator) return null; // Request #14: a spectator steers nothing
  const inverted = !!fx && fx.kind === 'wobble' && fx.until > performance.now();

  const bind = (dir: 'left' | 'right') => ({
    onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
      e.preventDefault();
      input[dir] = true;
    },
    onPointerUp: () => {
      input[dir] = false;
    },
    onPointerCancel: () => {
      input[dir] = false;
    },
    onPointerLeave: () => {
      input[dir] = false;
    },
    onContextMenu: (e: MouseEvent) => e.preventDefault(),
  });

  const cls = (extra: string) =>
    `absolute bottom-32 z-20 flex h-20 w-20 touch-none select-none items-center justify-center rounded-full text-3xl text-white ring-1 backdrop-blur transition active:scale-95 active:bg-duck-400/60 ${
      inverted ? 'bg-rose-900/55 ring-rose-300/60' : 'bg-slate-900/50 ring-white/25'
    } ${extra}`;

  // Under "Loạng Choạng" the button that sends `left` moves the duck right, so the glyphs swap too.
  return (
    <>
      <button aria-label="Rẽ trái" {...(inverted ? bind('right') : bind('left'))} className={cls('left-4')}>
        {inverted ? '▶' : '◀'}
      </button>
      <button aria-label="Rẽ phải" {...(inverted ? bind('left') : bind('right'))} className={cls('right-4')}>
        {inverted ? '◀' : '▶'}
      </button>
    </>
  );
}
