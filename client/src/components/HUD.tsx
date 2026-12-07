import { useEffect, useRef, useState } from 'react';
import { useStore, type LocalFx } from '../store';
import { useTick, useIsTouch } from '../hooks/useTick';
import { DURATIONS, EFFECT_INFO, LOG_SPEED_MULT, LOG_STUMBLE_MS, PAD_DURATION_MS, ZONE_SPEED_MULT,
  ROCK_STUN_MS, SONIC_RECOIL_MS, FX_ROCKET_FLASH_MS, FX_SONIC_VICTIM_FLASH_MS, PORTAL_COLORS,
} from '@shared/constants';
import { formatTime } from '../lib/format';
import { sfx } from '../lib/sfx';
import { sim } from '../sim';
import { input } from '../input';
import { CardPick } from './CardPick';
import { api } from '../socket';
import { computeStandings, type Standing } from '../lib/standings';

/**
 * Request #14 — "Kết thúc sớm" (host only, racing only). Two-step: the first click arms the button for 3 s
 * ("Xác nhận kết thúc?"), the second click sends match:forceEnd. `onPointerDown` preventDefault keeps the
 * keyboard focus away so a later Space (fire) can never re-trigger a focused button by accident.
 */
function ForceEndButton() {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const pushToast = useStore((s) => s.pushToast);
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(t);
  }, [armed]);
  const click = async () => {
    if (busy) return;
    if (!armed) {
      setArmed(true);
      return;
    }
    setArmed(false);
    setBusy(true);
    const res = await api.forceEnd();
    setBusy(false);
    if (!res.ok) pushToast(res.error ?? 'Không thể kết thúc trận đấu.', 'bad');
  };
  return (
    <button
      type="button"
      onPointerDown={(e) => e.preventDefault()}
      onClick={() => void click()}
      aria-label="Kết thúc sớm"
      title="Kết thúc trận đấu ngay — mọi người chuyển sang bảng tổng kết"
      className={`pointer-events-auto rounded-full px-3 py-1 text-xs font-bold text-white shadow-lg ring-1 transition ${
        armed ? 'animate-pulse bg-rose-600 ring-rose-300' : 'bg-rose-500/90 ring-rose-300/60 hover:bg-rose-500'
      }`}
    >
      {busy ? 'Đang kết thúc…' : armed ? 'Xác nhận kết thúc?' : '⏹ Kết thúc sớm'}
    </button>
  );
}

/** Request #14 — the duck currently watched (bottom-centre banner) + ◀ Trước / Tiếp ▶ cycling in rank order */
function SpectatorBar({ standings, spectatingId, onCycle }: { standings: Standing[]; spectatingId: string | null; onCycle: (dir: 1 | -1) => void }) {
  const idx = standings.findIndex((r) => r.id === spectatingId);
  const cur = idx >= 0 ? standings[idx] : null;
  return (
    <div className="pointer-events-auto absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full bg-slate-900/75 px-2 py-1.5 text-xs font-semibold text-white shadow-lg ring-1 ring-white/15 backdrop-blur-sm sm:bottom-6 sm:text-sm">
      <button
        type="button"
        onPointerDown={(e) => e.preventDefault()}
        onClick={() => onCycle(-1)}
        aria-label="Trước"
        className="rounded-full bg-white/10 px-3 py-1 transition hover:bg-white/25"
      >
        ◀ Trước
      </button>
      <span className="whitespace-nowrap">
        👀 Đang theo dõi:{' '}
        <b style={{ color: cur?.color ?? '#fff', textShadow: '0 1px 2px rgba(0,0,0,.6)' }}>{cur?.nickname ?? '—'}</b> · Hạng #{idx + 1}
      </span>
      <button
        type="button"
        onPointerDown={(e) => e.preventDefault()}
        onClick={() => onCycle(1)}
        aria-label="Tiếp"
        className="rounded-full bg-white/10 px-3 py-1 transition hover:bg-white/25"
      >
        Tiếp ▶
      </button>
    </div>
  );
}

/** Request #14 — live leaderboard (left panel, collapsible, scrollable): rank · colour · name · status icons · progress / "Đã về đích" */
function Leaderboard({ standings, myId, spectatingId, onPick, open, onToggle }: { standings: Standing[]; myId: string | null; spectatingId: string | null; onPick: (id: string) => void; open: boolean; onToggle: () => void }) {
  return (
    <div className="pointer-events-auto absolute left-3 top-[150px] w-[min(72vw,280px)] rounded-2xl bg-slate-900/55 shadow-lg ring-1 ring-white/15 backdrop-blur-sm sm:left-4 sm:top-[160px]">
      <button
        type="button"
        onPointerDown={(e) => e.preventDefault()}
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center justify-between px-3 py-2 text-xs font-bold text-white/90"
      >
        <span>📊 Bảng Xếp Hạng</span>
        <span className="text-white/70">{open ? '▾' : `▸ ${standings.length}`}</span>
      </button>
      {open && (
        <ol className="scroll-thin max-h-[52vh] overflow-y-auto px-1.5 pb-1.5">
          {standings.map((r, i) => {
            const st = r.state;
            const active = r.id === spectatingId;
            return (
              <li key={r.id}>
                <button
                  type="button"
                  onPointerDown={(e) => e.preventDefault()}
                  onClick={() => onPick(r.id)}
                  aria-label={`Theo dõi ${r.nickname}`}
                  className={`flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left text-xs text-white transition hover:bg-white/15 ${
                    active ? 'bg-duck-300/25 ring-1 ring-duck-300/70' : ''
                  }`}
                >
                  <span className={`w-6 shrink-0 text-center font-display text-sm font-extrabold ${i === 0 ? 'text-yellow-300' : i < 3 ? 'text-white' : 'text-white/65'}`}>#{i + 1}</span>
                  <span className="h-3 w-3 shrink-0 rounded-full ring-2 ring-white/60" style={{ background: r.color }} />
                  <span className="min-w-0 flex-1 truncate font-semibold">
                    {r.nickname}
                    {r.id === myId && <span className="ml-1 text-duck-300">(Bạn)</span>}
                  </span>
                  <span className="flex shrink-0 items-center gap-0.5 text-[11px] leading-none" aria-hidden>
                    {st?.shield ? <span title="Khiên">🛡️</span> : null}
                    {st?.fx?.kind === 'stun' ? <span title="Choáng">💫</span> : null}
                    {st?.slow ? <span title="Chậm">🐌</span> : null}
                    {st?.weapon === 'rocket' ? <span title="Tên Lửa Nước">🚀</span> : null}
                    {st?.weapon === 'sonic' ? <span title="Súng Sóng Âm">📣</span> : null}
                    {r.offline ? <span title="Mất kết nối">💤</span> : null}
                  </span>
                  <span className="w-[58px] shrink-0 text-right tabular text-white/85">{r.finished ? <span className="text-duck-300">Đã về đích</span> : `${Math.floor(Math.min(1, r.progress) * 100)}%`}</span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

function ProgressTrack({ players, myId, halfWidth }: { players: Standing[]; myId: string; halfWidth: number }) {
  return (
    <div className="relative h-9 w-[min(92vw,760px)] rounded-full bg-slate-900/55 shadow-lg ring-1 ring-white/15 backdrop-blur-sm">
      <div className="absolute inset-y-[11px] left-7 right-7 rounded-full bg-white/10" />
      <span className="absolute left-2 top-1/2 -translate-y-1/2 text-sm">🚩</span>
      <span className="absolute right-2 top-1/2 -translate-y-1/2 text-base">🏁</span>
      {players.map((p) => {
        const left = `calc(28px + (100% - 56px) * ${Math.min(1, p.progress)})`;
        const top = `${50 + Math.max(-1, Math.min(1, p.x / halfWidth)) * 34}%`;
        const me = p.id === myId;
        return (
          <div key={p.id} className="absolute -translate-x-1/2 -translate-y-1/2" style={{ left, top }}>
            <div
              className={`rounded-full border-2 shadow transition-transform ${me ? 'h-4 w-4 scale-110 border-duck-300' : 'h-3 w-3 border-white/80'}`}
              style={{ background: p.color }}
            />
          </div>
        );
      })}
    </div>
  );
}

interface BadgeInfo {
  icon: string;
  label: string;
  sub: string;
  pct: number;
  tone: 'emerald' | 'rose' | 'yellow' | 'cyan';
}

const PANEL: Record<BadgeInfo['tone'], string> = {
  emerald: 'bg-emerald-500/25 ring-emerald-300/50',
  rose: 'bg-rose-500/25 ring-rose-300/50',
  yellow: 'bg-yellow-400/25 ring-yellow-300/50',
  cyan: 'bg-cyan-500/25 ring-cyan-300/50',
};
const BAR: Record<BadgeInfo['tone'], string> = {
  emerald: 'bg-emerald-400',
  rose: 'bg-rose-400',
  yellow: 'bg-yellow-300',
  cyan: 'bg-cyan-300',
};

function StatusBadge({ badge }: { badge: BadgeInfo | null }) {
  if (!badge) return null;
  const pct = Math.max(0, Math.min(1, badge.pct));
  return (
    <div className={`w-52 animate-pop-in rounded-2xl p-3 shadow-lg ring-1 backdrop-blur-md ${PANEL[badge.tone]}`}>
      <div className="flex items-center gap-2">
        <span className="text-2xl">{badge.icon}</span>
        <div className="font-display text-base font-bold leading-tight">{badge.label}</div>
      </div>
      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-black/30">
        <div className={`h-full rounded-full ${BAR[badge.tone]}`} style={{ width: `${pct * 100}%` }} />
      </div>
    </div>
  );
}

/** Buff slot: server buff → shield → boost-pad burst */
function buffBadge(fx: LocalFx | null, shieldUntil: number | null, now: number): BadgeInfo | null {
  if (fx && EFFECT_INFO[fx.kind].kind === 'buff') {
    const info = EFFECT_INFO[fx.kind];
    return { icon: info.icon, label: info.label, sub: info.sub, pct: (fx.until - now) / fx.duration, tone: 'emerald' };
  }
  if (shieldUntil !== null) {
    return { icon: '🛡️', label: 'Khiên Lông Vàng', sub: 'Chặn debuff hoặc va chạm kế tiếp', pct: (shieldUntil - now) / DURATIONS.shield, tone: 'yellow' };
  }
  if (sim.recoilUntil > now) {
    return { icon: '💥', label: 'Giật Lùi Tăng Tốc', sub: 'Súng Sóng Âm · tốc độ +25%', pct: (sim.recoilUntil - now) / SONIC_RECOIL_MS, tone: 'cyan' };
  }
  if (sim.padUntil > now) {
    return { icon: '🌊', label: 'Dòng Chảy Tăng Tốc', sub: 'Tốc độ +25%', pct: (sim.padUntil - now) / PAD_DURATION_MS, tone: 'cyan' };
  }
  return null;
}

/** Debuff slot: server debuff → rock stun → log stumble → lily-pad slow zone */
function debuffBadge(fx: LocalFx | null, now: number): BadgeInfo | null {
  if (fx && EFFECT_INFO[fx.kind].kind === 'debuff') {
    const info = EFFECT_INFO[fx.kind];
    return { icon: info.icon, label: info.label, sub: info.sub, pct: (fx.until - now) / fx.duration, tone: 'rose' };
  }
  if (sim.rockStunUntil > now) {
    return {
      icon: '💫',
      label: 'Bị Choáng!',
      sub: 'Đụng Đá Ngầm · đứng yên 1,5s',
      pct: (sim.rockStunUntil - now) / ROCK_STUN_MS,
      tone: 'rose',
    };
  }
  if (sim.stumbleUntil > now) {
    return {
      icon: '🪵',
      label: 'Vấp Khúc Gỗ Trôi',
      sub: `Tốc độ ${Math.round((1 - LOG_SPEED_MULT) * 100)}% · choáng`,
      pct: (sim.stumbleUntil - now) / LOG_STUMBLE_MS,
      tone: 'rose',
    };
  }
  if (sim.zoneSlow) {
    return { icon: '🌿', label: 'Bèo Tây', sub: `Tốc độ ${Math.round((1 - ZONE_SPEED_MULT) * 100)}% — bơi ra ngoài!`, pct: 1, tone: 'rose' };
  }
  return null;
}

/**
 * Mù Đường (Request #9): 10 thick, near-opaque dark-brown splatters with drip trails, packed over the centre and
 * upper-centre of the view (the forward sightline where incoming obstacles appear). Each blob can be wiped by hand
 * (click / tap) — keyboard-only players stay blinded for the whole duration. Positions are fixed so nothing jitters.
 */
const MUD_SPOTS = [
  { x: 30, y: 10, r: 30, rot: 12, drip: 11, shape: '46% 54% 61% 39% / 58% 44% 56% 42%' },
  { x: 52, y: 6, r: 26, rot: -25, drip: 8, shape: '58% 42% 47% 53% / 41% 59% 45% 55%' },
  { x: 66, y: 16, r: 32, rot: 40, drip: 13, shape: '52% 48% 63% 37% / 62% 40% 60% 38%' },
  { x: 40, y: 32, r: 36, rot: -8, drip: 10, shape: '44% 56% 52% 48% / 55% 45% 58% 42%' },
  { x: 60, y: 36, r: 30, rot: 66, drip: 15, shape: '60% 40% 45% 55% / 43% 57% 47% 53%' },
  { x: 20, y: 40, r: 24, rot: 30, drip: 9, shape: '49% 51% 62% 38% / 60% 42% 55% 45%' },
  { x: 76, y: 42, r: 22, rot: -48, drip: 7, shape: '56% 44% 41% 59% / 46% 54% 60% 40%' },
  { x: 47, y: 54, r: 34, rot: 18, drip: 12, shape: '47% 53% 58% 42% / 61% 39% 52% 48%' },
  { x: 31, y: 60, r: 26, rot: -32, drip: 9, shape: '53% 47% 44% 56% / 42% 58% 49% 51%' },
  { x: 63, y: 62, r: 28, rot: 52, drip: 10, shape: '42% 58% 54% 46% / 57% 43% 61% 39%' },
];
const MUD_RGB = '58,34,14';
const MUD_OPACITY = 0.94;

function MudOverlay({ fade }: { fade: number }) {
  const mudSeq = useStore((s) => s.mudSeq);
  const [wiped, setWiped] = useState<number[]>([]);
  useEffect(() => {
    setWiped([]); // a fresh splash brings every blob back
  }, [mudSeq]);
  const wipe = (i: number) => {
    if (wiped.includes(i)) return;
    sfx.bump(false);
    setWiped((w) => [...w, i]);
  };
  return (
    <div className="absolute inset-0" style={{ opacity: fade }}>
      {MUD_SPOTS.map((m, i) =>
        wiped.includes(i) ? null : (
          <div
            key={i}
            data-mud={i}
            onPointerDown={(e) => {
              e.stopPropagation();
              e.preventDefault();
              wipe(i);
            }}
            className="pointer-events-auto absolute cursor-pointer select-none"
            style={{ left: `${m.x}%`, top: `${m.y}%`, width: `${m.r}vmin`, height: `${m.r * 0.9}vmin` }}
          >
            {/* main splatter */}
            <div
              className="absolute inset-0"
              style={{
                borderRadius: m.shape,
                transform: `rotate(${m.rot}deg)`,
                background: `radial-gradient(ellipse at 44% 46%, rgba(${MUD_RGB},${MUD_OPACITY + 0.03}) 0%, rgba(${MUD_RGB},${MUD_OPACITY}) 58%, rgba(${MUD_RGB},${MUD_OPACITY - 0.06}) 82%, rgba(${MUD_RGB},0.5) 95%, rgba(${MUD_RGB},0) 100%)`,
                filter: 'blur(0.4px)',
              }}
            />
            {/* satellite droplets */}
            <div className="absolute rounded-full" style={{ left: '-8%', top: '62%', width: '18%', height: '15%', background: `rgba(${MUD_RGB},${MUD_OPACITY})` }} />
            <div className="absolute rounded-full" style={{ left: '88%', top: '22%', width: '14%', height: '12%', background: `rgba(${MUD_RGB},${MUD_OPACITY})` }} />
            {/* drip trail */}
            <div className="absolute" style={{ left: '42%', top: '82%', width: '5%', height: `${m.drip}vmin`, borderRadius: '0 0 999px 999px', background: `rgba(${MUD_RGB},${MUD_OPACITY})` }} />
            <div className="absolute rounded-full" style={{ left: '39%', top: `calc(82% + ${m.drip}vmin - 1vmin)`, width: '11%', height: '1.6vmin', background: `rgba(${MUD_RGB},${MUD_OPACITY})` }} />
          </div>
        ),
      )}
    </div>
  );
}

/**
 * Request #10 — screen-edge flashes (all pure CSS radial gradients, pointer-events none):
 *  - cyan: a Tên Lửa Nước exploded nearby / on you
 *  - white: you were knocked back by Súng Sóng Âm
 *  - violet/cyan "warp": you just went through a Cổng Dịch Chuyển (paired with the FOV punch)
 *
 * Request #12 — no React ticker and no CSS filter / blur: the fade is a plain opacity keyframe animation
 * (tailwind `rocket-flash` / `victim-flash` / `warp-flash`) that plays on its own; this component only
 * decides on the HUD's regular 10 Hz re-render whether a layer is still inside its lifetime, so a burst
 * of explosions costs at most one mounted <div> per flash and zero extra React work.
 */
const WARP_MS = 700;
function ScreenFlashes() {
  // the timestamps live on the mutable sim (written from the socket handlers, no React re-render)
  const now = performance.now();
  const layers: { key: string; cls: string; bg: string }[] = [];
  if (now - sim.flashCyanAt < FX_ROCKET_FLASH_MS) layers.push({ key: `cy-${sim.flashCyanAt}`, cls: 'animate-rocket-flash', bg: 'radial-gradient(ellipse at center, rgba(125,211,252,0) 40%, rgba(125,211,252,0.85) 100%)' });
  if (now - sim.flashWhiteAt < FX_SONIC_VICTIM_FLASH_MS) layers.push({ key: `wh-${sim.flashWhiteAt}`, cls: 'animate-victim-flash', bg: 'radial-gradient(ellipse at center, rgba(255,255,255,0.15) 30%, rgba(255,255,255,0.9) 100%)' });
  if (now - sim.flashWarpAt < WARP_MS) {
    layers.push({ key: `wp1-${sim.flashWarpAt}`, cls: 'animate-warp-flash', bg: `radial-gradient(ellipse at center, ${PORTAL_COLORS_FLASH}0) 35%, ${PORTAL_COLORS_FLASH}0.8) 100%)` });
    layers.push({ key: `wp2-${sim.flashWarpAt}`, cls: 'animate-warp-flash', bg: `radial-gradient(ellipse at center, rgba(6,182,212,0) 55%, rgba(6,182,212,0.6) 100%)` });
  }
  if (layers.length === 0) return null;
  return (
    <>
      {layers.map((l) => (
        <div key={l.key} className={`pointer-events-none absolute inset-0 ${l.cls}`} style={{ background: l.bg }} />
      ))}
    </>
  );
}
const PORTAL_COLORS_FLASH = 'rgba(168,85,247,';

function CountdownOverlay({ ms }: { ms: number }) {
  const n = Math.ceil(ms / 1000);
  const lastN = useRef<number | null>(null);
  useEffect(() => {
    if (n === lastN.current) return;
    lastN.current = n;
    if (n > 0) sfx.countdown();
    else if (n === 0) sfx.go();
  }, [n]);
  if (ms > 0) {
    return (
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <div key={n} className="text-shadow-lg animate-count-pop font-display text-[120px] font-extrabold leading-none text-white sm:text-[160px]">
          {n}
        </div>
        <div className="rounded-full bg-slate-900/70 px-5 py-2 font-semibold text-duck-300">Sẵn sàng…</div>
      </div>
    );
  }
  if (ms > -900) {
    return (
      <div className="absolute inset-0 flex items-center justify-center">
        <div className="text-shadow-lg animate-count-pop font-display text-7xl font-extrabold text-duck-300 sm:text-9xl">BẮT ĐẦU!</div>
      </div>
    );
  }
  return null;
}

export function HUD() {
  useTick(10); // 10 Hz re-render keeps the flash layers / cooldown badge in sync with `sim`
  const match = useStore((s) => s.match);
  const myId = useStore((s) => s.myId);
  const states = useStore((s) => s.states);
  const gone = useStore((s) => s.gone);
  const fx = useStore((s) => s.fx);
  const shieldUntil = useStore((s) => s.shieldUntil);
  const quiz = useStore((s) => s.quiz);
  const cards = useStore((s) => s.cards);
  const nextQuizAt = useStore((s) => s.nextQuizAt);
  const toasts = useStore((s) => s.toasts);
  const room = useStore((s) => s.room);
  const muted = useStore((s) => s.muted);
  const toggleMuted = useStore((s) => s.toggleMuted);
  const result = useStore((s) => s.result);
  const finished = useStore((s) => s.finished);
  const finishedIds = useStore((s) => s.finishedIds);
  const finishMsById = useStore((s) => s.finishMsById);
  const spectator = useStore((s) => s.spectator);
  const toggleSpectator = useStore((s) => s.toggleSpectator);
  const isSpectator = useStore((s) => s.isSpectator);
  const spectatingId = useStore((s) => s.spectatingId);
  const setSpectating = useStore((s) => s.setSpectating);
  const cycleSpectate = useStore((s) => s.cycleSpectate);
  const leaderboardOpen = useStore((s) => s.leaderboardOpen);
  const toggleLeaderboard = useStore((s) => s.toggleLeaderboard);
  const weapon = useStore((s) => s.weapon);
  const touch = useIsTouch();

  const now = performance.now();
  if (!match || !myId) return null;
  const { payload } = match;
  const remaining = match.endsAt - now;
  const countdownMs = match.countdownEndsAt - now;
  const racing = countdownMs < 0;

  // Request #12/#14 — ONE shared race-order computation (the podium comparator in shared/ranking.ts): finished
  // racers first by finish time, everyone else by distance covered; quiz accuracy never plays a part.
  // Feeds the progress track, the rank pill, the live leaderboard and the spectator banner.
  const standings: Standing[] = computeStandings(payload.players, states, gone, finishedIds, finishMsById);
  const myRank = standings.findIndex((s) => s.id === myId) + 1;
  const isHost = room?.hostId === myId;
  // live count of racers still on the course (used by the finished badge)
  const stillRacing = payload.players.filter((p) => !gone.includes(p.id) && !finishedIds.includes(p.id)).length;
  const nextQuizSec = nextQuizAt ? Math.max(0, Math.ceil((nextQuizAt - now) / 1000)) : null;
  const activeFx = fx && fx.until > now ? fx : null;
  const shieldActive = shieldUntil !== null && shieldUntil > now;
  const boosting = (!!activeFx && (activeFx.kind === 'turbo' || activeFx.kind === 'siphon')) || sim.recoilUntil > now;
  const inverted = !!activeFx && activeFx.kind === 'wobble';
  // environmental hazards around the local duck (shared deterministic gusts / meteors, see sim.env)
  const env = racing && !finished && !result && !isSpectator ? sim.env : null;
  const envBadge = !env
    ? null
    : env.meteor
    ? { icon: '☄️', text: 'Mưa Thiên Thạch!', cls: 'bg-rose-600/90 text-white ring-rose-300/60' }
    : env.wind === 'sand'
    ? { icon: '🌪️', text: `Bão Cát! ${env.windDir > 0 ? '→' : '←'}`, cls: 'bg-amber-500/90 text-slate-900 ring-amber-200/70' }
    : env.wind === 'snow'
    ? { icon: '❄️', text: `Gió Tuyết! ${env.windDir > 0 ? '→' : '←'}`, cls: 'bg-sky-300/90 text-slate-900 ring-white/70' }
    : null;
  const sandVeil = env?.wind === 'sand' ? env.windStrength : 0;
  const snowVeil = env?.wind === 'snow' ? env.windStrength : 0;
  // Mù Đường (mud splash): opaque splatters over the sightline for 4 s (hand-wipeable), fading over the last 0.6 s
  const mudLeft = sim.mudUntil - now;
  const mudK = mudLeft > 0 ? Math.min(1, mudLeft / 600) : 0;
  // armed combat item — kept until fired, no expiry
  const armed = weapon && racing && !finished && !result && !isSpectator ? weapon : null;
  const fire = () => {
    if (!armed) return;
    input.fire = true;
  };

  return (
    <div className="pointer-events-none absolute inset-0 z-[26] font-sans">
      {boosting && <div className="speed-vignette absolute inset-0 animate-speed-lines" />}
      {inverted && <div className="absolute inset-0 bg-rose-500/10" />}
      {/* Bão Cát / Gió Tuyết — drifting sand streaks & white-out veil while the gust is up */}
      {sandVeil > 0 && (
        <div
          className="sandstorm absolute inset-0"
          style={{ opacity: Math.min(1, sandVeil) }}
        />
      )}
      {snowVeil > 0 && <div className="absolute inset-0 bg-white/10" style={{ opacity: snowVeil }} />}
      {mudK > 0 && <MudOverlay fade={mudK} />}
      {/* Request #10: rocket cyan flash / sonic white flash / portal violet-cyan warp flash */}
      <ScreenFlashes />
      {/* Portal cooldown: a gate cannot catch you again for 3.5 s (hidden while the 1.2 s grace runs) */}
      {sim.portalCooldownUntil > now && sim.portalGraceUntil <= now && racing && !finished && !isSpectator && (
        <div className="animate-pop-in absolute left-1/2 top-[196px] -translate-x-1/2 rounded-full bg-purple-500/80 px-3 py-1 text-xs font-bold text-white shadow ring-1 ring-purple-300/60">
          {'✨ Cổng hồi · '}{Math.ceil((sim.portalCooldownUntil - now) / 100) / 10}s
        </div>
      )}

      {/* Top bar */}
      <div className="absolute inset-x-0 top-0 flex flex-col items-center gap-2 p-3 sm:p-4">
        <div className="flex items-center gap-2 sm:gap-3">
          <div className="glass hidden rounded-full px-3 py-1 text-xs font-semibold text-white/80 sm:block">
            Phòng <span className="tracking-widest text-white">{room?.code}</span>
          </div>
          <div
            className={`glass tabular rounded-full px-5 py-1.5 font-display text-2xl font-extrabold sm:text-3xl ${
              remaining < 30000 ? 'text-rose-300' : 'text-white'
            }`}
          >
            ⏱ {formatTime(remaining)}
          </div>
          <div className="glass rounded-full px-3 py-1 text-xs font-semibold text-white/85">
            {isSpectator ? '👁 Quan sát' : myRank > 0 ? `Hạng ${myRank}/${standings.length}` : ''}
          </div>
          {envBadge && (
            <div className={`animate-pop-in rounded-full px-3 py-1 text-xs font-bold shadow-lg ring-1 ${envBadge.cls}`}>
              {envBadge.icon} {envBadge.text}
            </div>
          )}
          {isHost && racing && !result && <ForceEndButton />}
          <button
            onClick={toggleMuted}
            className="glass pointer-events-auto rounded-full px-2.5 py-1 text-sm transition hover:bg-white/20"
            title={muted ? 'Bật âm thanh' : 'Tắt âm thanh'}
          >
            {muted ? '🔇' : '🔊'}
          </button>
        </div>
        <ProgressTrack players={standings} myId={myId} halfWidth={payload.halfWidth} />
        {/* Request #11b: shown once the cards are gone — the countdown to the next question starts right after the pick */}
        {nextQuizSec !== null && !quiz && !cards && racing && !result && !finished && !isSpectator && (
          <div className="rounded-full bg-slate-900/60 px-3 py-1 text-xs font-semibold text-white/85 ring-1 ring-white/10">
            ❓ Câu hỏi tiếp theo sau <span className="tabular text-duck-300">{nextQuizSec}s</span>
          </div>
        )}
      </div>

      {/* Request #14 — admin spectator: live leaderboard (left) + "Đang theo dõi" banner (bottom); no duck, no
          steering / fire / quiz / cards / mud — those are all keyed to the local player and stay hidden */}
      {isSpectator && !result && (
        <>
          <Leaderboard standings={standings} myId={myId} spectatingId={spectatingId} onPick={setSpectating} open={leaderboardOpen} onToggle={toggleLeaderboard} />
          <SpectatorBar standings={standings} spectatingId={spectatingId} onCycle={cycleSpectate} />
        </>
      )}

      {/* Finished: locked placement + waiting state (quiz/cards never show from here on) */}
      {finished && !result && !isSpectator && (
        <div className="absolute inset-x-0 top-[128px] flex flex-col items-center gap-2 px-3 sm:top-[140px]">
          <div className="animate-pop-in rounded-full bg-duck-400 px-5 py-2 font-display text-base font-extrabold text-slate-900 shadow-lg ring-2 ring-white/80">
            🏁 Đã về đích · Hạng #{finished.place}
          </div>
          <div className="rounded-full bg-slate-900/70 px-3 py-1 text-xs font-semibold text-white/85 ring-1 ring-white/10">
            {stillRacing > 0 ? `Còn ${stillRacing} vịt chưa về đích` : 'Đang tổng kết…'}
          </div>
          <button
            type="button"
            onClick={toggleSpectator}
            className="glass pointer-events-auto rounded-full px-3 py-1 text-xs font-semibold text-white transition hover:bg-white/20"
          >
            {spectator ? '🦆 Vịt của tôi' : '📷 Xem trận đấu'}
          </button>
        </div>
      )}

      {/* Mystery cards + toasts (top-centre, track stays visible) */}
      {!finished && (
      <div className="absolute inset-x-0 top-[128px] flex flex-col items-center gap-2 px-3 sm:top-[140px]">
        {!isSpectator && <CardPick />}
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`animate-toast-in rounded-full px-4 py-2 text-center text-sm font-semibold shadow-lg ring-1 ${
              t.tone === 'good'
                ? 'bg-emerald-500/90 text-white ring-emerald-300/50'
                : t.tone === 'bad'
                ? 'bg-rose-500/90 text-white ring-rose-300/50'
                : 'bg-slate-900/85 text-white ring-white/20'
            }`}
          >
            {t.text}
          </div>
        ))}
      </div>
      )}

      {/* Armed combat item: 🚀 Tên Lửa Nước / 📣 Súng Sóng Âm — Space or the touch button fires it */}
      {armed && (
        <div className="absolute bottom-4 left-1/2 -translate-x-1/2 sm:bottom-6">
          <button
            type="button"
            onPointerDown={(e) => {
              e.preventDefault();
              fire();
            }}
            onClick={() => fire()}
            className="pointer-events-auto flex animate-pop-in items-center gap-2 rounded-full bg-sky-500/90 px-4 py-2 font-display text-sm font-extrabold text-white shadow-lg ring-2 ring-white/80 transition hover:bg-sky-400 active:scale-95"
            aria-label={`Bắn ${EFFECT_INFO[armed].label}`}
          >
            <span className="text-xl">{EFFECT_INFO[armed].icon}</span>
            <span>{EFFECT_INFO[armed].label}</span>
            <span className="rounded-md bg-white/25 px-1.5 py-0.5 text-[10px] font-bold tracking-wide">{touch ? 'CHẠM' : 'SPACE'}</span>
          </button>
        </div>
      )}

      {/* Buff / debuff badges */}
      {!isSpectator && (
        <>
          <div className="absolute bottom-4 left-4 sm:bottom-6 sm:left-6">
            <StatusBadge badge={buffBadge(activeFx, shieldActive ? shieldUntil : null, now)} />
          </div>
          <div className="absolute bottom-4 right-4 sm:bottom-6 sm:right-6">
            <StatusBadge badge={debuffBadge(activeFx, now)} />
          </div>
        </>
      )}

      <CountdownOverlay ms={countdownMs} />
    </div>
  );
}
