import { create } from 'zustand';
import type {
  AccessoryId,
  AppliedEffect,
  BumpHitPayload,
  CardsAppliedPayload,
  CombatHitPayload,
  CombatRemovePayload,
  CombatSpawnPayload,
  EffectKind,
  WeaponKind,
  MatchEndPayload,
  MatchStartPayload,
  PlayerFinishedPayload,
  PortalTeleportPayload,
  PlayerState,
  Question,
  QuizEndedPayload,
  QuizQuestionPayload,
  QuizResultPayload,
  RoomState,
  RoomUpdatePayload,
  SnapshotPayload,
} from '@shared/types';
import {
  ACCESSORIES,
  CARD_PICK_MS,
  DUCK_COLORS,
  NICKNAME_MAX_LENGTH,
  PORTAL_COOLDOWN_MS,
  PORTAL_GRACE_MS,
  TRACK_LENGTH,
  FX_EGG_SHAKE,
  FX_ROCKET_KICK,
  FX_ROCKET_SHAKE,
  FX_ROCKET_SHAKE_RADIUS,
  FX_SHAKE_DECAY_MS,
  FX_SONIC_SHAKE,
} from '@shared/constants';
import { toLocal } from './clock';
import { randomNickname } from './lib/random';
import { resetSim, sim, startSpectatorSim, stopSim } from './sim';
import { computeStandings, pickSpectateTarget } from './lib/standings';
import { saveSession, clearSession } from './socket-session';

export type Screen = 'home' | 'lobby' | 'game' | 'podium';
export type Connection = 'connecting' | 'connected' | 'disconnected';

export interface Profile {
  nickname: string;
  colorId: string;
  accessory: AccessoryId;
}

export interface LocalFx {
  kind: EffectKind;
  until: number; // performance.now() deadline
  duration: number;
  from: string | null;
  by: string | null;
}

export interface RemoteState extends PlayerState {
  recvAt: number;
}

export interface QuizState {
  questionId: number;
  index: number;
  question: string;
  options: string[];
  endsAt: number; // performance.now() deadline
  durationMs: number;
  selected: number | null;
}

/** The three face-down mystery cards offered right after the quiz modal closes */
export interface CardOffer {
  pickId: number;
  pool: EffectKind[];
  correct: boolean;
  deadline: number; // performance.now()
  chosen: number | null;
  reveal: { blocked: boolean; targetNickname: string | null } | null;
}

export interface Flash {
  id: number;
  tone: 'good' | 'bad';
}

export interface Toast {
  id: number;
  text: string;
  tone: 'good' | 'bad' | 'info';
}

/** A live rocket / thorny egg, as spawned by the server (rendered by three/Combat.tsx) */
export interface Projectile {
  id: number;
  kind: WeaponKind | 'egg';
  ownerId: string;
  x: number;
  z: number;
  targetId: string | null;
  /** rocket: initial heading from the server (0 = ahead, ±π = rear-lock) */
  heading?: number;
  t: number;
}

/** Server times converted to local performance.now() deadlines */
export interface MatchInfo {
  payload: MatchStartPayload;
  countdownEndsAt: number;
  endsAt: number;
  firstQuizAt: number;
}

const PROFILE_KEY = 'duck-race:profile';
const MUTE_KEY = 'duck-race:muted';

export function colorHex(colorId: string): string {
  return (DUCK_COLORS.find((c) => c.id === colorId) ?? DUCK_COLORS[0]).hex;
}

function loadProfile(): Profile {
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<Profile>;
      const colorId = DUCK_COLORS.find((c) => c.id === p.colorId)?.id ?? DUCK_COLORS[0].id;
      const accessory = ACCESSORIES.find((a) => a.id === p.accessory)?.id ?? 'none';
      const nickname =
        typeof p.nickname === 'string' && p.nickname.trim() ? p.nickname.trim().slice(0, NICKNAME_MAX_LENGTH) : randomNickname();
      return { nickname, colorId, accessory };
    }
  } catch {
    /* ignore */
  }
  return { nickname: randomNickname(), colorId: DUCK_COLORS[0].id, accessory: 'none' };
}

function saveProfile(p: Profile) {
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(p));
  } catch {
    /* ignore */
  }
}

function loadMuted(): boolean {
  try {
    return localStorage.getItem(MUTE_KEY) === '1';
  } catch {
    return false;
  }
}

let seq = 0;
const nextFlash = (tone: Flash['tone']): Flash => ({ id: ++seq, tone });

interface GameState {
  screen: Screen;
  connection: Connection;
  profile: Profile;
  myId: string | null;
  room: RoomState | null;
  questions: Question[] | null;
  match: MatchInfo | null;
  states: Record<string, RemoteState>;
  gone: string[];
  fx: LocalFx | null;
  shieldUntil: number | null;
  quiz: QuizState | null;
  cards: CardOffer | null;
  flash: Flash | null;
  nextQuizAt: number | null;
  toasts: Toast[];
  result: MatchEndPayload | null;
  /** Local player crossed the finish line (waiting for the rest of the field) */
  finished: { place: number; finishMs: number; remaining: number } | null;
  /** ids of everyone who has crossed the line this match (live, so the "Còn N vịt" counter stays fresh) */
  finishedIds: string[];
  /** finish time (ms) of every racer that crossed the line — feeds the shared race-order comparator (Request #12) */
  finishMsById: Record<string, number>;
  /** Finished players may switch to a spectator camera following the leading unfinished racer */
  spectator: boolean;
  /** Request #14 — admin spectator (host / admin with no duck in this match): the camera trails `spectatingId` */
  isSpectator: boolean;
  spectatingId: string | null;
  leaderboardOpen: boolean;
  muted: boolean;
  // ---- combat (Request #8) ----
  /** armed, unfired Tên Lửa Nước / Súng Sóng Âm (null once fired / fizzled) */
  /** armed Tên Lửa Nước / Súng Sóng Âm — kept until fired (Space), no expiry */
  weapon: WeaponKind | null;
  /** live projectiles (rockets home on the client too, mirroring the server) */
  projectiles: Record<number, Projectile>;
  /** increments on every Mù Đường application (resets the hand-wiped blobs) */
  mudSeq: number;
  /** recent removals → splash bursts at (x, z) */
  combatBursts: { id: number; x: number; z: number; kind: WeaponKind | 'egg'; at: number; hit: boolean }[];
  /** expanding Súng Sóng Âm ripples */
  sonics: { id: number; ownerId: string; x: number; z: number; at: number }[];
  /** combat hits on OTHER ducks (burst at the victim) */
  combatHits: { id: number; x: number; z: number; kind: WeaponKind | 'egg'; at: number; victimId: string; blocked: boolean }[];
  /** bumps (both ducks render sparks + the BUMP! label) */
  bumps: { id: number; x: number; z: number; dir: number; heavy: boolean; at: number; aId: string; bId: string }[];
  // ---- explosive weapon FX (Request #10) ----
  /** Tên Lửa Nước launches (muzzle flash at the shooter) */
  launches: { id: number; ownerId: string; x: number; z: number; heading: number; at: number }[];
  /** rocket impacts: water shockwave dome + 34 radial droplets + "BÙM!" label */
  rocketBlasts: { id: number; x: number; z: number; at: number; mine: boolean }[];
  /** Súng Sóng Âm blasts: 3 staggered rings + rising spray (owner = the shooter) */
  sonicBlasts: { id: number; ownerId: string; x: number; z: number; at: number }[];
  /** Thả Trứng Gai bursts: fiery crimson / amber burst + flying spiky shell fragments */
  eggBursts: { id: number; x: number; z: number; at: number; mine: boolean }[];
  /** combat hits on the local duck (white victim flash on a sonic shove, etc.) */
  lastHitAt: number;
  lastHitKind: WeaponKind | 'egg' | null;
  /** Cổng Dịch Chuyển: departure / arrival vortex bursts for every duck that teleports */
  portalWarps: { id: number; x: number; z: number; at: number; arrive: boolean; playerId: string }[];
  /** last fire request result (for the HUD button pulse) */
  onCombatSpawn(p: CombatSpawnPayload): void;
  onCombatRemove(p: CombatRemovePayload): void;
  onCombatHit(p: CombatHitPayload): void;
  onBump(p: BumpHitPayload): void;
  onPortalTeleport(p: PortalTeleportPayload): void;
  noteRocketLaunch(): void;
  armWeapon(kind: WeaponKind): void;
  clearWeapon(): void;
  setSlow(mult: number, durationMs: number): void;

  setConnection(c: Connection): void;
  setProfile(p: Partial<Profile>): void;
  enterRoom(myId: string, payload: RoomUpdatePayload): void;
  setRoom(payload: RoomUpdatePayload): void;
  setMatch(payload: MatchStartPayload): void;
  onSnapshot(p: SnapshotPayload): void;
  onQuizQuestion(p: QuizQuestionPayload): void;
  selectAnswer(i: number): void;
  quizExpired(): void;
  onQuizResult(p: QuizResultPayload): void;
  onQuizEnded(p: QuizEndedPayload): void;
  closeQuiz(): void;
  selectCard(i: number): void;
  closeCards(): void;
  onCardsApplied(p: CardsAppliedPayload): void;
  applyEffect(effect: AppliedEffect | null, blocked: boolean): void;
  consumeShield(): void;
  clearFlash(): void;
  onPlayerLeft(id: string): void;
  onMatchEnd(p: MatchEndPayload): void;
  onPlayerFinished(p: PlayerFinishedPayload): void;
  toggleSpectator(): void;
  /** Request #14: click a leaderboard row / cycle ◀ ▶ / auto-switch when the watched duck leaves */
  setSpectating(id: string | null): void;
  cycleSpectate(dir: 1 | -1): void;
  toggleLeaderboard(): void;
  showPodium(): void;
  pushToast(text: string, tone: Toast['tone']): void;
  toggleMuted(): void;
  resetToHome(): void;
}

export const useStore = create<GameState>((set, get) => ({
  screen: 'home',
  connection: 'connecting',
  profile: loadProfile(),
  myId: null,
  room: null,
  questions: null,
  match: null,
  states: {},
  gone: [],
  fx: null,
  shieldUntil: null,
  quiz: null,
  cards: null,
  flash: null,
  nextQuizAt: null,
  toasts: [],
  result: null,
  finished: null,
  finishedIds: [],
  finishMsById: {},
  spectator: false,
  isSpectator: false,
  spectatingId: null,
  leaderboardOpen: true,
  muted: loadMuted(),
  weapon: null,
  projectiles: {},
  mudSeq: 0,
  combatBursts: [],
  sonics: [],
  combatHits: [],
  bumps: [],
  launches: [],
  rocketBlasts: [],
  sonicBlasts: [],
  eggBursts: [],
  lastHitAt: 0,
  lastHitKind: null,
  portalWarps: [],

  setConnection: (connection) => set({ connection }),

  setProfile: (p) => {
    const profile = { ...get().profile, ...p };
    saveProfile(profile);
    set({ profile });
  },

  enterRoom: (myId, payload) => {
    const isHost = payload.room.hostId === myId;
    saveSession(payload.room.code, myId);
    set({
      myId,
      room: payload.room,
      questions: payload.questions ?? (isHost ? get().questions : null),
      screen: 'lobby',
      match: null,
      quiz: null,
      cards: null,
      flash: null,
      finished: null,
      finishedIds: [],
      finishMsById: {},
      spectator: false,
      isSpectator: false,
      spectatingId: null,
      leaderboardOpen: true,
      fx: null,
      shieldUntil: null,
      states: {},
      gone: [],
      result: null,
      nextQuizAt: null,
    });
  },

  setRoom: (payload) => {
    const s = get();
    const isHost = payload.room.hostId === s.myId;
    const patch: Partial<GameState> = { room: payload.room };
    if (payload.questions) patch.questions = payload.questions;
    else if (!isHost) patch.questions = null;
    if (s.screen === 'podium' && payload.room.status === 'lobby') {
      patch.screen = 'lobby';
      patch.result = null;
      patch.match = null;
    }
    set(patch);
  },

  setMatch: (payload) => {
    const myId = get().myId;
    const me = payload.players.find((p) => p.id === myId);
    const countdownEndsAt = toLocal(payload.countdownEndsAt);
    if (me) {
      resetSim(me, payload.halfWidth, payload.trackLength, payload.seed, { ...(payload.resume ?? null), countdownEndsAt });
    } else {
      // Request #14: no duck for me in this match → host / admin spectator. `sim` becomes the camera anchor
      // that trails the leader (pickSpectateTarget), so culling / biomes / camera all centre on the watched duck.
      startSpectatorSim(payload.halfWidth, payload.trackLength, payload.seed, countdownEndsAt);
    }
    set({
      match: {
        payload,
        countdownEndsAt,
        endsAt: toLocal(payload.endsAt),
        firstQuizAt: toLocal(payload.firstQuizAt),
      },
      screen: 'game',
      quiz: null,
      cards: null,
      flash: null,
      finished: null,
      finishedIds: [],
      finishMsById: {},
      spectator: false,
      isSpectator: !me,
      spectatingId: me ? null : pickSpectateTarget(payload.players, {}, [], [], {}),
      leaderboardOpen: true,
      fx: null,
      shieldUntil: null,
      states: {},
      gone: [],
      result: null,
      nextQuizAt: toLocal(payload.firstQuizAt),
      toasts: [],
      launches: [],
      rocketBlasts: [],
      sonicBlasts: [],
      eggBursts: [],
      lastHitAt: 0,
      lastHitKind: null,
      portalWarps: [],
    });
  },

  onSnapshot: (p) => {
    const recvAt = performance.now();
    const states: Record<string, RemoteState> = {};
    for (const id in p.states) states[id] = { ...p.states[id], recvAt };
    const s = get();
    // Request #14: the watched duck's human disconnected → move on to the next live racer right away
    if (s.isSpectator && s.spectatingId && states[s.spectatingId]?.offline && s.match) {
      set({ states, spectatingId: pickSpectateTarget(s.match.payload.players, states, s.gone, s.finishedIds, s.finishMsById, s.spectatingId) });
      return;
    }
    set({ states });
  },

  onQuizQuestion: (p) =>
    set((s) => ({
      // a new question cancels any card offer still on screen
      cards: null,
      quiz: {
        questionId: p.questionId,
        index: p.index,
        question: p.question,
        options: p.options,
        endsAt: toLocal(p.endsAt),
        durationMs: p.durationMs,
        selected: null,
      },
      nextQuizAt: null,
    })),

  selectAnswer: (i) => set((s) => (s.quiz && s.quiz.selected === null ? { quiz: { ...s.quiz, selected: i } } : {})),

  // Local 10s deadline passed without an answer → red flash, close (server result follows)
  quizExpired: () => set((s) => (s.quiz ? { quiz: null, flash: nextFlash('bad') } : {})),

  // Result received (answer or timeout): flash + close immediately, then offer the cards.
  onQuizResult: (p) => {
    const s = get();
    const modalOpen = !!s.quiz;
    set({
      quiz: null,
      // Request #11b: the countdown is known from the result on (window bound now, tightened by quiz:ended once
      // everyone has picked); the HUD only shows it once the cards are gone, i.e. right after the pick
      nextQuizAt: typeof p.nextQuizAt === 'number' ? toLocal(p.nextQuizAt) : s.nextQuizAt,
      flash: modalOpen ? nextFlash(p.correct ? 'good' : 'bad') : s.flash,
      cards:
        p.cards && p.cards.length > 0
          ? {
              pickId: p.pickId,
              pool: p.cards,
              correct: p.correct,
              deadline: performance.now() + CARD_PICK_MS,
              chosen: null,
              reveal: null,
            }
          : null,
    });
  },

  onQuizEnded: (p) =>
    set((s) => ({
      nextQuizAt: toLocal(p.nextQuizAt),
      quiz: null,
      flash: s.quiz ? nextFlash('bad') : s.flash,
    })),

  closeQuiz: () => set({ quiz: null }),

  selectCard: (i) => set((s) => (s.cards && s.cards.chosen === null ? { cards: { ...s.cards, chosen: i } } : {})),
  closeCards: () => set({ cards: null }),

  onCardsApplied: (p) => {
    get().applyEffect(p.effect, p.blocked);
    set((s) => {
      if (!s.cards || s.cards.pickId !== p.pickId) return {};
      const idx = s.cards.pool.indexOf(p.effect.kind);
      return {
        cards: {
          ...s.cards,
          chosen: s.cards.chosen ?? (idx >= 0 ? idx : 0),
          reveal: { blocked: p.blocked, targetNickname: p.targetNickname },
        },
      };
    });
  },

  applyEffect: (effect, blocked) => {
    if (!effect) return;
    if (blocked) {
      set({ shieldUntil: null });
      return;
    }
    const until = performance.now() + effect.durationMs;
    if (effect.kind === 'shield') {
      set({ shieldUntil: until });
      return;
    }
    if (effect.kind === 'rocket' || effect.kind === 'sonic') {
      get().armWeapon(effect.kind); // kept until fired — no expiry timer
      return;
    }
    if (effect.kind === 'recoil') {
      // Súng Sóng Âm propulsion recoil: a sim-local +25 % burst (never touches the card `fx` slot)
      sim.recoilUntil = Math.max(sim.recoilUntil, until);
      return;
    }
    if (effect.kind === 'egg') return; // the egg itself arrives as combat:spawn
    if (effect.kind === 'leak') {
      // durationMs 0 = the next quiz started → Rò Rỉ ends
      if (effect.durationMs <= 0) {
        sim.leak = false;
        set((s) => (s.fx?.kind === 'leak' ? { fx: null } : {}));
      } else {
        sim.leak = true;
        set({
          fx: { kind: 'leak', until, duration: effect.durationMs, from: effect.from ?? null, by: effect.by ?? null },
        });
      }
      return;
    }
    if (effect.kind === 'mud') {
      sim.mudUntil = until;
      set((s) => ({
        fx: { kind: 'mud', until, duration: effect.durationMs, from: effect.from ?? null, by: effect.by ?? null },
        mudSeq: s.mudSeq + 1, // a fresh splash → every wiped blob comes back
      }));
      return;
    }
    set({
      fx: {
        kind: effect.kind,
        until,
        duration: effect.durationMs,
        from: effect.from ?? null,
        by: effect.by ?? null,
      },
    });
  },

  consumeShield: () => set({ shieldUntil: null }),
  clearFlash: () => set({ flash: null }),

  // ---- combat ----
  onCombatSpawn: (p) => {
    const me = get().myId;
    if (p.kind === 'sonic') {
      set((s) => ({ sonics: [...s.sonics.slice(-5), { id: p.id, ownerId: p.ownerId, x: p.x, z: p.z, at: performance.now() }], sonicBlasts: [...s.sonicBlasts.slice(-5), { id: p.id, ownerId: p.ownerId, x: p.x, z: p.z, at: performance.now() }] }));
      if (p.ownerId === me) {
        // punchy recoil shake on the shooter (the +25 % boost itself arrives via effect:applied)
        sim.shakeUntil = performance.now() + FX_SHAKE_DECAY_MS;
        sim.shakeAmp = Math.max(sim.shakeAmp, FX_SONIC_SHAKE);
      }
      return;
    }
    if (p.kind === 'rocket') {
      set((s) => ({ launches: [...s.launches.slice(-5), { id: p.id, ownerId: p.ownerId, x: p.x, z: p.z, heading: p.heading ?? 0, at: performance.now() }] }));
      if (p.ownerId === me) {
        sim.rocketLaunchAt = performance.now(); // muzzle flash at the beak
        sim.shakeUntil = performance.now() + FX_SHAKE_DECAY_MS;
        sim.shakeAmp = Math.max(sim.shakeAmp, FX_ROCKET_KICK); // brief camera kick on launch
      }
    }
    set((s) => ({ projectiles: { ...s.projectiles, [p.id]: { id: p.id, kind: p.kind, ownerId: p.ownerId, x: p.x, z: p.z, targetId: p.targetId, heading: p.heading, t: p.t } } }));
  },
  onCombatRemove: (p) => {
    set((s) => {
      const { [p.id]: removed, ...rest } = s.projectiles;
      const kind = removed?.kind ?? 'rocket';
      const at = performance.now();
      const me = get().myId;
      const patch: Partial<GameState> = {
        projectiles: rest,
        combatBursts: [...s.combatBursts.slice(-7), { id: p.id, x: p.x, z: p.z, kind, at, hit: p.hit }],
      };
      if (p.hit && kind === 'rocket') {
        // massive impact: dome + droplets + "BÙM!" label (+ cyan screen flash + strong shake when close / own)
        patch.rocketBlasts = [...s.rocketBlasts.slice(-5), { id: p.id, x: p.x, z: p.z, at, mine: removed?.ownerId === me }];
        const dist = Math.hypot(p.x - sim.x, p.z - sim.z);
        if (dist <= FX_ROCKET_SHAKE_RADIUS) {
          const k = 1 - (dist / FX_ROCKET_SHAKE_RADIUS) * 0.6;
          sim.shakeUntil = at + FX_SHAKE_DECAY_MS;
          sim.shakeAmp = Math.max(sim.shakeAmp, FX_ROCKET_SHAKE * k);
        }
        if (dist <= FX_ROCKET_SHAKE_RADIUS || p.victimId === me) sim.flashCyanAt = at;
      }
      if (p.hit && kind === 'egg') {
        patch.eggBursts = [...s.eggBursts.slice(-5), { id: p.id, x: p.x, z: p.z, at, mine: p.victimId === me }];
        const dist = Math.hypot(p.x - sim.x, p.z - sim.z);
        if (dist <= 10) {
          sim.shakeUntil = at + FX_SHAKE_DECAY_MS;
          sim.shakeAmp = Math.max(sim.shakeAmp, FX_EGG_SHAKE * (p.victimId === me ? 1 : 0.5));
        }
      }
      return patch;
    });
  },
  onCombatHit: (p) => {
    const me = get().myId;
    const at = performance.now();
    if (p.victimId === me) {
      sim.combatHitAt = at;
      sim.combatHitKind = p.kind;
      sim.shakeUntil = at + FX_SHAKE_DECAY_MS;
      sim.shakeAmp = Math.max(sim.shakeAmp, p.kind === 'sonic' ? 0.6 : p.kind === 'egg' ? FX_EGG_SHAKE : FX_ROCKET_SHAKE);
      if (p.kind === 'sonic') sim.flashWhiteAt = at; // white flash on the knocked-back duck
      if (p.push !== 0) sim.bumpVX += p.push;
      set({ lastHitAt: at, lastHitKind: p.kind });
      return;
    }
    set((s) => ({ combatHits: [...s.combatHits.slice(-7), { id: p.victimId.length + s.combatHits.length, x: p.x, z: p.z, kind: p.kind, at, victimId: p.victimId, blocked: p.blocked }] }));
  },
  // ---- Cổng Dịch Chuyển (Request #10): the server moved this duck → apply the new spot ----
  onPortalTeleport: (p) => {
    const me = get().myId;
    const at = performance.now();
    // everyone sees the departure + arrival bursts
    set((s) => ({
      portalWarps: [
        ...s.portalWarps.slice(-7),
        { id: s.portalWarps.length + 1, x: p.fromX, z: p.fromZ, at, arrive: false, playerId: p.playerId },
        { id: s.portalWarps.length + 2, x: p.x, z: p.z, at, arrive: true, playerId: p.playerId },
      ],
    }));
    if (p.playerId !== me) return;
    const L = get().match?.payload.trackLength ?? TRACK_LENGTH;
    sim.progress = Math.min(1, Math.max(0, p.progress));
    sim.z = -sim.progress * L;
    sim.x = p.x;
    sim.portalPending = null;
    sim.portalCooldownUntil = performance.now() + PORTAL_COOLDOWN_MS;
    sim.portalGraceUntil = performance.now() + PORTAL_GRACE_MS;
    sim.portalAt = performance.now();
    sim.portalKind = p.kind;
    sim.flashWarpAt = performance.now(); // purple/cyan screen-edge warp flash + FOV punch (HUD / CameraRig)
    sim.hitCooldown = {}; // nothing can hit us for the next 1.2 s anyway
    sim.lastSent = 0; // report the new position right away so the server's view stays in sync
    // tell the server where we are now (it already knows — this closes the loop for its snapshot)
    void p.dz;
  },
  noteRocketLaunch: () => {
    sim.rocketLaunchAt = performance.now();
  },
  onBump: (p) => {
    const me = get().myId;
    sim.bumpAt = performance.now();
    sim.bumpHeavy = p.heavy;
    if (p.aId === me || p.bId === me) {
      // the rammer gets a small recoil, the other duck the knock; both stay inside the banks
      const rammer = p.rammerId === me;
      const sign = p.aId === me ? 1 : -1; // dir points a → b
      const impulse = p.heavy && !rammer ? 5.2 : p.heavy ? 1.2 : 2.4;
      sim.bumpVX += sign * p.dir * impulse;
    }
    set((s) => ({ bumps: [...s.bumps.slice(-5), { id: s.bumps.length + s.toasts.length + 1, x: p.x, z: p.z, dir: p.dir, heavy: p.heavy, at: performance.now(), aId: p.aId, bId: p.bId }] }));
  },
  armWeapon: (kind) => set({ weapon: kind }),
  clearWeapon: () => set({ weapon: null }),
  setSlow: (mult, durationMs) => {
    sim.slowUntil = performance.now() + durationMs;
    sim.slowMult = mult;
  },

  onPlayerLeft: (id) =>
    set((s) => {
      if (s.gone.includes(id)) return {};
      const gone = [...s.gone, id];
      // Request #14: never keep watching a duck that left
      if (s.isSpectator && s.spectatingId === id && s.match) {
        return { gone, spectatingId: pickSpectateTarget(s.match.payload.players, s.states, gone, s.finishedIds, s.finishMsById, id) };
      }
      return { gone };
    }),
  onPlayerFinished: (p) => {
    const s = get();
    // Request #14: EVERY finisher is recorded (not only me) → the live leaderboard shows "Đã về đích" and
    // sorts by real finish times for everyone; the spectator banner reads the live rank from the same data
    const finishedIds = [...new Set([...s.finishedIds, p.playerId])];
    const finishMsById = { ...s.finishMsById, [p.playerId]: p.finishMs };
    if (p.playerId !== s.myId) {
      set({ finishedIds, finishMsById });
      s.pushToast(`🏁 ${p.nickname} đã về đích · Hạng #${p.place}`, 'info');
      return;
    }
    sim.finished = true;
    sim.finishPlace = p.place;
    sim.finishMs = p.finishMs;
    set({
      finished: { place: p.place, finishMs: p.finishMs, remaining: p.remaining },
      finishedIds,
      finishMsById,
      quiz: null,
      cards: null,
      flash: null,
    });
  },
  toggleSpectator: () => set((s) => ({ spectator: !s.spectator })),
  // ---- Request #14: admin spectator target ------------------------------------------------------------
  setSpectating: (id) => {
    if (id !== get().spectatingId) sim.spectateSnap = true; // camera hard-cuts to the new subject
    set({ spectatingId: id });
  },
  cycleSpectate: (dir) =>
    set((s) => {
      if (!s.match) return {};
      const standings = computeStandings(s.match.payload.players, s.states, s.gone, s.finishedIds, s.finishMsById);
      if (!standings.length) return {};
      const i = standings.findIndex((r) => r.id === s.spectatingId);
      const next = standings[(i + dir + standings.length) % standings.length].id;
      if (next !== s.spectatingId) sim.spectateSnap = true;
      return { spectatingId: next };
    }),
  toggleLeaderboard: () => set((s) => ({ leaderboardOpen: !s.leaderboardOpen })),
  onMatchEnd: (p) => {
    stopSim();
    set({ result: p, quiz: null, cards: null });
  },
  showPodium: () => set({ screen: 'podium' }),

  pushToast: (text, tone) => {
    const id = ++seq;
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id, text, tone }] }));
    setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), 3400);
  },

  toggleMuted: () => {
    const muted = !get().muted;
    try {
      localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
    } catch {
      /* ignore */
    }
    set({ muted });
  },

  resetToHome: () => {
    stopSim();
    clearSession();
    set({
      screen: 'home',
      myId: null,
      room: null,
      questions: null,
      match: null,
      quiz: null,
      cards: null,
      flash: null,
      finished: null,
      finishedIds: [],
      finishMsById: {},
      spectator: false,
      isSpectator: false,
      spectatingId: null,
      leaderboardOpen: true,
      fx: null,
      shieldUntil: null,
      states: {},
      gone: [],
      result: null,
      nextQuizAt: null,
      toasts: [],
    });
  },
}));
