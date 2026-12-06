import { useCallback, useEffect } from 'react';
import { useStore } from '../store';
import { api } from '../socket';
import { useTick } from '../hooks/useTick';
import { CARD_PICK_MS, CARD_REVEAL_MS, EFFECT_INFO } from '@shared/constants';
import { sfx } from '../lib/sfx';

/**
 * "Chọn Lá Bài Bí Ẩn" — three face-down cards shown right after the quiz modal closes.
 * Compact top-centre overlay (track stays visible), keys 1–3, 3 s auto-pick,
 * 0.8 s flip reveal. Buff pool after a correct answer, debuff pool otherwise.
 */
export function CardPick() {
  useTick(10);
  const cards = useStore((s) => (s.finished || s.result ? null : s.cards));

  const pick = useCallback((i: number) => {
    const s = useStore.getState();
    if (!s.cards || s.cards.chosen !== null) return;
    const kind = s.cards.pool[i];
    if (!kind) return;
    s.selectCard(i);
    api.pickCard(s.cards.pickId, kind);
    sfx.flip();
  }, []);

  // Keyboard 1–3 (steering keys keep working meanwhile)
  const open = cards !== null;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const n = Number(e.key);
      if (n >= 1 && n <= 3) pick(n - 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, pick]);

  // Auto-pick at the deadline; hide shortly after a pick/reveal
  const pickId = cards?.pickId ?? null;
  const chosen = cards?.chosen ?? null;
  const deadline = cards?.deadline ?? 0;
  useEffect(() => {
    if (pickId === null) return;
    if (chosen !== null) {
      const t = setTimeout(() => useStore.getState().closeCards(), CARD_REVEAL_MS);
      return () => clearTimeout(t);
    }
    const t = setTimeout(() => pick(Math.floor(Math.random() * (useStore.getState().cards?.pool.length ?? 3))), Math.max(0, deadline - performance.now()));
    return () => clearTimeout(t);
  }, [pickId, chosen, deadline, pick]);

  if (!cards) return null;
  const now = performance.now();
  const pct = cards.chosen !== null ? 1 : Math.max(0, Math.min(1, (cards.deadline - now) / CARD_PICK_MS));
  const title =
    cards.chosen === null ? '🃏 Chọn 1 lá bài!' : cards.reveal?.blocked ? '🛡️ Khiên đã chặn!' : cards.correct ? 'Nhận buff!' : 'Nhận debuff…';

  return (
    <div className="pointer-events-auto flex animate-slide-down flex-col items-center gap-1.5 [perspective:700px]">
      <div className="rounded-full bg-slate-900/70 px-3 py-1 text-xs font-bold text-white ring-1 ring-white/15 backdrop-blur-sm">{title}</div>
      <div className="flex gap-2 sm:gap-3">
        {cards.pool.map((kind, i) => {
          const info = EFFECT_INFO[kind];
          const isChosen = cards.chosen === i;
          const dim = cards.chosen !== null && !isChosen;
          const faceBase = 'absolute inset-0 flex flex-col items-center justify-center rounded-xl [backface-visibility:hidden]';
          return (
            <button
              key={i}
              type="button"
              onClick={() => pick(i)}
              disabled={cards.chosen !== null}
              className={`relative h-[96px] w-[72px] transition-all duration-300 [transform-style:preserve-3d] sm:h-[112px] sm:w-[88px] ${
                isChosen ? '[transform:rotateY(180deg)]' : 'hover:-translate-y-1'
              } ${dim ? 'opacity-25' : ''}`}
              aria-label={`Lá bài ${i + 1}`}
            >
              {/* front */}
              <div
                className={`${faceBase} bg-slate-900/95 ring-2 backdrop-blur-md ${
                  cards.correct ? 'ring-duck-300/80' : 'ring-rose-400/70'
                }`}
              >
                <span className="font-display text-3xl font-extrabold text-white/90">?</span>
                <span className="absolute left-1.5 top-1 rounded-md bg-white/15 px-1.5 text-[10px] font-bold text-white/80">{i + 1}</span>
              </div>
              {/* back */}
              <div
                className={`${faceBase} px-1 text-center ring-2 [transform:rotateY(180deg)] ${
                  info.kind === 'buff' ? 'bg-emerald-950/95 ring-emerald-300' : 'bg-rose-950/95 ring-rose-300'
                }`}
              >
                <span
                  className={`flex h-11 w-11 items-center justify-center rounded-full text-xl ${
                    info.kind === 'buff' ? 'bg-emerald-500' : 'bg-rose-500'
                  }`}
                >
                  {cards.reveal?.blocked ? '🛡️' : info.icon}
                </span>
                <span className="mt-1 px-0.5 text-[10px] font-bold leading-tight text-white sm:text-[11px]">
                  {cards.reveal?.blocked ? 'Bị chặn' : info.label}
                </span>
              </div>
            </button>
          );
        })}
      </div>
      <div className="h-1.5 w-44 overflow-hidden rounded-full bg-black/40 ring-1 ring-white/10">
        <div
          className={`h-full rounded-full transition-[width] duration-100 ease-linear ${cards.correct ? 'bg-emerald-400' : 'bg-rose-400'}`}
          style={{ width: `${pct * 100}%` }}
        />
      </div>
    </div>
  );
}
