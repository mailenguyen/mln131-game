import { io } from 'socket.io-client';
import type {
  Ack,
  BumpHitPayload,
  CardsAppliedPayload,
  CardsPickPayload,
  CombatFirePayload,
  CombatHitPayload,
  CombatRemovePayload,
  CombatSpawnPayload,
  EffectAppliedPayload,
  EffectKind,
  WeaponKind,
  JoinResult,
  MatchEndPayload,
  MatchStartPayload,
  PlayerFinishedPayload,
  PortalTeleportPayload,
  ProfilePayload,
  Question,
  QuizEndedPayload,
  QuizQuestionPayload,
  QuizResultPayload,
  RoomUpdatePayload,
  SnapshotPayload,
} from '@shared/types';
import { EFFECT_INFO } from '@shared/constants';
import { portalToast } from '@shared/portals';
import { useStore } from './store';
import { syncClock } from './clock';
import { stopSim } from './sim';
import { sfx } from './lib/sfx';
import { formatSec } from './lib/format';
import { clearSession, loadSession } from './socket-session';

/** Same-origin connection (Vite proxies /socket.io in dev; Express serves both in prod) */
export const socket = io({
  reconnection: true,
  reconnectionDelay: 400,
  reconnectionDelayMax: 3000,
  reconnectionAttempts: Infinity,
});

// ---------------------------------------------------------------- API helpers
function emitAck<T = unknown>(event: string, payload?: unknown, timeoutMs = 10_000): Promise<Ack<T>> {
  return new Promise((resolve) => {
    const done = (err: Error | null, response: Ack<T> | undefined) => {
      clearTimeout(timer);
      if (err) resolve({ ok: false, error: 'Máy chủ không phản hồi, vui lòng thử lại.' });
      else resolve(response ?? { ok: false, error: 'Phản hồi không hợp lệ từ máy chủ.' });
    };
    const timer = setTimeout(() => resolve({ ok: false, error: 'Hết thời gian chờ máy chủ.' }), timeoutMs + 500);
    if (payload === undefined) socket.timeout(timeoutMs).emit(event, done);
    else socket.timeout(timeoutMs).emit(event, payload, done);
  });
}

export const api = {
  createRoom: (profile: ProfilePayload) => emitAck<JoinResult>('room:create', profile),
  joinRoom: (code: string, profile: ProfilePayload) => emitAck<JoinResult>('room:join', { code, profile }),
  rejoin: (code: string, playerId: string) => emitAck<JoinResult>('room:rejoin', { code, playerId }),
  leave: () => socket.emit('room:leave'),
  addBot: () => emitAck('room:addBot'),
  removeBot: () => emitAck('room:removeBot'),
  setQuestions: (questions: Question[]) => emitAck<number>('room:setQuestions', { questions }),
  resetQuestions: () => emitAck<number>('room:resetQuestions'),
  startMatch: () => emitAck('room:start'),
  restart: () => emitAck('match:restart'),
  /** Request #14: lobby toggle — watch without a duck (host default) or race; ack data = new isSpectator flag */
  setSpectating: (spectate: boolean) => emitAck<boolean>('room:setSpectating', { spectate }),
  /** Request #14 — "Kết thúc sớm" (host only): end the active match at once, everyone goes to the podium */
  forceEnd: () => emitAck('match:forceEnd'),
  toLobby: () => emitAck('room:lobby'),
  answer: (questionId: number, index: number) => socket.emit('quiz:answer', { questionId, index }),
  pickCard: (pickId: number, kind: EffectKind) => socket.emit('cards:pick', { pickId, kind } satisfies CardsPickPayload),
  shieldConsumed: () => socket.emit('shield:consumed'),
  /** Space / touch fire button → the server launches the armed item; ack {ok, id} */
  fire: (kind: WeaponKind) => emitAck<number>('combat:fire', { kind } satisfies CombatFirePayload, 4000),
};

/** Fire the armed item (if any). Clears the local weapon immediately; the server confirms via combat:spawn. */
export async function fireWeapon() {
  const s = useStore.getState();
  if (!s.weapon || s.finished || s.screen !== 'game') return;
  const kind = s.weapon;
  s.clearWeapon();
  sfx.fire();
  if (kind === 'rocket') s.noteRocketLaunch(); // muzzle flash + camera kick fire instantly; combat:spawn confirms
  const res = await api.fire(kind);
  if (!res.ok) S().pushToast(res.error ?? 'Không bắn được', 'bad');
}

// ------------------------------------------------------------ server -> UI
const S = () => useStore.getState();

async function tryRejoin() {
  const session = loadSession();
  if (!session) return;
  const res = await api.rejoin(session.roomCode, session.playerId);
  if (res.ok && res.data) {
    S().enterRoom(res.data.playerId, res.data);
  } else {
    clearSession();
    if (S().screen !== 'home') S().resetToHome();
  }
}

let clockTimer: ReturnType<typeof setInterval> | null = null;

socket.on('connect', () => {
  S().setConnection('connected');
  [0, 300, 1000].forEach((d) => setTimeout(() => syncClock(socket), d));
  if (clockTimer) clearInterval(clockTimer);
  clockTimer = setInterval(() => syncClock(socket), 15_000);
  void tryRejoin();
});

socket.on('disconnect', () => S().setConnection('disconnected'));
socket.on('connect_error', () => S().setConnection('disconnected'));

socket.on('room:update', (p: RoomUpdatePayload) => S().setRoom(p));

socket.on('match:start', (p: MatchStartPayload) => {
  S().setMatch(p);
  sfx.unlock();
});

socket.on('players:states', (p: SnapshotPayload) => S().onSnapshot(p));

socket.on('quiz:question', (p: QuizQuestionPayload) => {
  if (S().isSpectator) return; // Request #14: the server never sends it to a spectator — belt and braces
  S().onQuizQuestion(p);
  sfx.question();
});

// Result = correct/wrong/timeout. The modal closes instantly (store does the flash),
// then the three mystery cards appear.
socket.on('quiz:result', (p: QuizResultPayload) => {
  S().onQuizResult(p);
  if (p.correct) sfx.correct();
  else sfx.wrong();
});

socket.on('quiz:ended', (p: QuizEndedPayload) => S().onQuizEnded(p));

socket.on('cards:applied', (p: CardsAppliedPayload) => {
  S().onCardsApplied(p);
  const info = EFFECT_INFO[p.effect.kind];
  const dur = formatSec(p.effect.durationMs);
  const prefix = p.auto ? '⏰ Hết giờ chọn — ' : '';
  if (p.blocked) {
    sfx.correct();
    S().pushToast(`🛡️ Khiên Lông Vàng đã chặn ${info.label}!`, 'good');
  } else if (info.kind === 'buff') {
    sfx.correct();
    if (p.effect.kind === 'turbo' || p.effect.kind === 'siphon') sfx.turbo();
    if (p.effect.kind === 'shield') sfx.shield();
    if (p.effect.kind === 'rocket' || p.effect.kind === 'sonic') S().armWeapon(p.effect.kind);
    if (p.effect.kind === 'egg') sfx.egg();
    const text =
      p.effect.kind === 'siphon' && p.targetNickname
        ? `${prefix}⚡ Cướp 25% tốc độ của ${p.targetNickname} (${dur})`
        : p.effect.kind === 'rocket' || p.effect.kind === 'sonic'
        ? `${prefix}${info.icon} ${info.label} · nhấn Space để bắn`
        : p.effect.kind === 'egg'
        ? `${prefix}${info.icon} ${info.label} · đã thả sau lưng`
        : `${prefix}${info.icon} ${info.label} (${dur})`;
    S().pushToast(text, 'good');
  } else {
    sfx.wrong();
    S().pushToast(`${prefix}${info.icon} ${info.label} (${dur})`, 'bad');
  }
});

socket.on('effect:applied', (p: EffectAppliedPayload) => {
  if (p.blocked) {
    sfx.correct();
    S().applyEffect(p.effect, true);
    S().pushToast('🛡️ Khiên Lông Vàng đã chặn đòn tấn công!', 'good');
    return;
  }
  if (p.effect.kind === 'stun' && p.effect.by) {
    // combat stun (rocket / egg) — the burst arrives with combat:hit; here only the timers
    S().applyEffect(p.effect, false);
    if (p.sourceNickname) S().pushToast(`💫 ${p.sourceNickname} đã choáng bạn! (${formatSec(p.effect.durationMs)})`, 'bad');
    return;
  }
  if (p.effect.kind === 'slow' && p.effect.by) {
    // combat slow: rocket −20 % (total 3.2 s incl. the 1.2 s stun lead) / sonic −30 % (2 s)
    const mult = p.effect.durationMs >= 3000 ? 0.8 : 0.7;
    S().setSlow(mult, p.effect.durationMs);
    return;
  }
  S().applyEffect(p.effect, false);
  if (p.effect.kind === 'siphoned') {
    sfx.wrong();
    S().pushToast(`⚡ ${p.sourceNickname ?? 'Một đối thủ'} đã cướp 25% tốc độ của bạn! (${formatSec(p.effect.durationMs)})`, 'bad');
  }
});

// ---- combat (Request #8): server-authoritative projectiles, hits and bumps ----------
socket.on('combat:spawn', (p: CombatSpawnPayload) => S().onCombatSpawn(p));
socket.on('combat:remove', (p: CombatRemovePayload) => S().onCombatRemove(p));
socket.on('combat:hit', (p: CombatHitPayload) => {
  S().onCombatHit(p);
  if (p.victimId === S().myId) {
    if (p.blocked) {
      sfx.shield();
      S().pushToast('🛡️ Khiên Lông Vàng đã chặn đòn tấn công!', 'good');
    } else if (p.kind === 'sonic') {
      sfx.sonic();
      S().pushToast('📣 Bị Súng Sóng Âm đánh! Tốc độ −30% trong 2,5s', 'bad');
    } else if (p.kind === 'egg') {
      sfx.eggBurst();
      S().pushToast('🥚 Đâm trúng Trứng Gai! Đứng yên 1,5s', 'bad');
    } else {
      sfx.rocketBlast();
      S().pushToast('🚀 Bị Tên Lửa Nước bắn trúng! Đứng yên 1,2s · −20% tốc độ', 'bad');
    }
  }
});
socket.on('bump:hit', (p: BumpHitPayload) => {
  S().onBump(p);
  if (p.aId === S().myId || p.bId === S().myId) sfx.bump(p.heavy);
});

// ---- Cổng Dịch Chuyển (Request #10): the server moved a duck through a gate ----
socket.on('portal:teleport', (p: PortalTeleportPayload) => {
  S().onPortalTeleport(p);
  if (p.playerId === S().myId) {
    sfx.warp();
    S().pushToast(portalToast(p), p.kind === 'back' ? 'bad' : 'good');
  } else {
    sfx.warp(0.35);
  }
});

socket.on('player:left', ({ playerId }: { playerId: string }) => S().onPlayerLeft(playerId));

socket.on('player:finished', (p: PlayerFinishedPayload) => {
  S().onPlayerFinished(p);
  if (p.playerId === S().myId) sfx.finish();
});

socket.on('match:end', (p: MatchEndPayload) => {
  stopSim();
  S().onMatchEnd(p);
  sfx.finish();
});
