import { useEffect, useState } from 'react';

/** Re-renders the calling component at `hz` frames per second (for countdown UIs). */
export function useTick(hz = 10) {
  const [, set] = useState(0);
  useEffect(() => {
    const id = setInterval(() => set((n) => (n + 1) % 1_000_000), 1000 / hz);
    return () => clearInterval(id);
  }, [hz]);
}

export function useIsTouch(): boolean {
  const [touch, setTouch] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(pointer: coarse)');
    const update = () => setTouch(mq.matches || window.innerWidth < 900);
    update();
    mq.addEventListener?.('change', update);
    window.addEventListener('resize', update);
    return () => {
      mq.removeEventListener?.('change', update);
      window.removeEventListener('resize', update);
    };
  }, []);
  return touch;
}
