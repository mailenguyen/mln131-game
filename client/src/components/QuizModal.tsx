import { useCallback, useEffect, useRef } from 'react';
import { useStore } from '../store';
import { api } from '../socket';
import { useTick } from '../hooks/useTick';
import { sfx } from '../lib/sfx';
import { releaseSteeringKeys } from '../hooks/useKeyboard';
import { Badge } from './ui';

const LETTERS = ['A', 'B', 'C', 'D'];

/**
 * Timed question modal. Closes the instant the player answers (green/red flash is
 * handled by the store + <FlashOverlay/>), never waits for other players.
 *
 * Steering stays active while it is open: the panel is compact and light-translucent
 * (bg-white/90 + backdrop-blur-sm) so the river, logs and whirlpools remain visible.
 * Answers: mouse/tap on an option or number keys 1–4 — the A/D and arrow keys are
 * reserved for steering and are preventDefault()-ed in useKeyboard.
 */
export function QuizModal() {
  useTick(10);
  // Request #14: the admin spectator has no duck and never answers (the server does not even send the popup)
  const quiz = useStore((s) => (s.finished || s.result || s.isSpectator ? null : s.quiz));
  const qid = quiz?.questionId ?? null;
  const endsAt = quiz?.endsAt ?? 0;
  const selected = quiz?.selected ?? null;

  const answer = useCallback((i: number) => {
    const s = useStore.getState();
    if (!s.quiz || s.quiz.selected !== null) return;
    s.selectAnswer(i);
    api.answer(s.quiz.questionId, i);
  }, []);

  // Keyboard 1–4 (Numpad1–4 too). Arrows/A/D never reach here: they are steering keys.
  useEffect(() => {
    if (qid === null) return;
    releaseSteeringKeys(); // modal transition: never inherit a stale held-key state
    const onKey = (e: KeyboardEvent) => {
      let n = 0;
      if (/^Numpad[1-4]$/.test(e.code)) n = Number(e.code.slice(6));
      else if (/^[1-4]$/.test(e.key) && e.code !== 'KeyA' && e.code !== 'KeyD') n = Number(e.key);
      if (n >= 1 && n <= 4) {
        e.preventDefault();
        answer(n - 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      releaseSteeringKeys();
    };
  }, [qid, answer]);

  // Local deadline: not answered → red flash + close. Answered → wait briefly for the
  // server result, then close anyway (fallback if the result packet is lost).
  useEffect(() => {
    if (qid === null) return;
    const remaining = Math.max(0, endsAt - performance.now());
    const delay = selected === null ? remaining : remaining + 3000;
    const t = setTimeout(() => useStore.getState().quizExpired(), delay);
    return () => clearTimeout(t);
  }, [qid, endsAt, selected]);

  // last-3-seconds tick sound
  const now = performance.now();
  const remaining = quiz ? Math.max(0, quiz.endsAt - now) : 0;
  const secLeft = Math.ceil(remaining / 1000);
  const lastSec = useRef(secLeft);
  useEffect(() => {
    if (quiz && quiz.selected === null && secLeft !== lastSec.current && secLeft <= 3 && secLeft > 0) sfx.tick();
    lastSec.current = secLeft;
  }, [secLeft, quiz]);

  if (!quiz) return null;
  const pct = remaining / quiz.durationMs;
  const answered = selected !== null;

  return (
    // Docked as a low-profile wide banner right under the progress bar: the whole
    // middle corridor — duck, lane, incoming rocks/logs/whirlpools — stays completely clear.
    // Pointer events only on the panel; touch steering buttons below remain usable.
    <div className="pointer-events-none absolute inset-x-0 top-[118px] z-30 flex justify-center px-2 sm:px-4">
      <div className="pointer-events-auto w-full max-w-3xl animate-pop-in rounded-xl bg-white/70 px-3 py-2 text-slate-900 shadow-lg ring-1 ring-slate-900/10 backdrop-blur-sm sm:px-4 sm:py-2.5">
        {/* header: question badge · timer · progress hairline */}
        <div className="flex items-center gap-2">
          <Badge tone="gold">❓ Câu hỏi #{quiz.index}</Badge>
          <div className={`tabular font-display text-sm font-bold ${remaining < 3000 ? 'text-rose-600' : 'text-slate-700'}`}>⏱ {secLeft}s</div>
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-900/10">
            <div
              className="h-full rounded-full bg-gradient-to-r from-emerald-400 to-emerald-600 transition-[width] duration-100 ease-linear"
              style={{ width: `${pct * 100}%` }}
            />
          </div>
        </div>

        <h2 className="mt-1.5 whitespace-normal break-words font-display text-sm font-bold leading-snug sm:text-base">{quiz.question}</h2>

        {/* answers: 2 × 2 grid, auto height, full text — never clamped or ellipsised */}
        <div className="mt-2 grid grid-cols-2 gap-2">
          {quiz.options.map((opt, i) => {
            const isSel = selected === i;
            const cls = isSel
              ? 'bg-emerald-500 text-white ring-2 ring-emerald-300'
              : answered
              ? 'bg-slate-900/5 opacity-50 ring-1 ring-slate-900/10'
              : 'bg-slate-900/5 hover:bg-slate-900/10 ring-1 ring-slate-900/10 active:scale-[0.98]';
            return (
              <button
                key={i}
                type="button"
                disabled={answered}
                onClick={() => answer(i)}
                className={`flex h-auto min-h-[42px] items-start gap-2 rounded-lg px-2.5 py-2 text-left transition ${cls}`}
              >
                <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-900/80 font-display text-[11px] font-bold text-white">
                  {LETTERS[i]}
                </span>
                <span className="min-w-0 whitespace-normal break-words text-xs font-medium leading-snug sm:text-sm">{opt}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}