import { useEffect } from 'react';
import { input } from '../input';

/** Clear every steering flag (used on blur / tab hide / modal transitions). */
export function releaseSteeringKeys() {
  input.left = false;
  input.right = false;
}

/**
 * A / D or ← / → steer (also while the quiz modal is open). Arrow keys are preventDefault()-ed
 * so the page never scrolls; quiz answers are only ever number keys 1–4 or mouse clicks
 * (see QuizModal), so steering can never trigger an accidental answer.
 * Stuck-key safety: all steering flags are cleared on window blur and when the tab is hidden.
 */
export function useKeyboard(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const setKey = (e: KeyboardEvent, down: boolean) => {
      switch (e.code) {
        case 'KeyA':
        case 'ArrowLeft':
          input.left = down;
          break;
        case 'KeyD':
        case 'ArrowRight':
          input.right = down;
          break;
        case 'Space':
          // fire the armed Tên Lửa Nước / Súng Sóng Âm (edge-triggered, never auto-repeat)
          if (down && !e.repeat) input.fire = true;
          break;
        case 'ArrowUp':
        case 'ArrowDown':
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    const kd = (e: KeyboardEvent) => {
      // ignore held-key auto-repeats for the "down" edge (harmless, but keeps state exact)
      if (e.repeat) {
        setKey(e, true);
        return;
      }
      setKey(e, true);
    };
    const ku = (e: KeyboardEvent) => setKey(e, false);
    const blur = () => releaseSteeringKeys();
    const visibility = () => {
      if (document.visibilityState !== 'visible') releaseSteeringKeys();
    };
    window.addEventListener('keydown', kd);
    window.addEventListener('keyup', ku);
    window.addEventListener('blur', blur);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('keydown', kd);
      window.removeEventListener('keyup', ku);
      window.removeEventListener('blur', blur);
      document.removeEventListener('visibilitychange', visibility);
      releaseSteeringKeys();
    };
  }, [enabled]);
}
