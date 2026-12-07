/**
 * Room = lobby + match state machine. The server is authoritative for:
 *  - room membership (humans + AI bots), host rights, question banks
 *  - match timing (countdown, 5-minute limit, synchronized quiz windows)
 *  - answer evaluation, the 3-card offers, card picks, buff/debuff application,
 *    shield blocking, the seeded obstacle layout and bot simulation
 *  - combat (Request #8): duck-to-duck bumps, Tên Lửa Nước rockets, Súng Sóng Âm
 *    shockwaves and Thả Trứng Gai eggs — all resolved here so every client agrees
 *  - finish detection and final rankings
 *
 * Clients simulate their own duck (including obstacle collisions) and report
 * position at ~12Hz; the server relays compact snapshots at ~15Hz.
 */
import type { Server } from 'socket.io';
import type {
  AccessoryId,
  AppliedEffect,
  BumpHitPayload,
  CardsAppliedPayload,
  ClientStatePayload,
  CombatHitPayload,
  CombatRemovePayload,
  CombatSpawnPayload,
  EffectKind,
  MatchEndReason,
  MatchPlayer,
  MatchStartPayload,
  PlayerInfo,
  PlayerState,
  ProfilePayload,
  Question,
  QuizQuestionPayload,
  QuizResultPayload,
  RankingEntry,
  RoomState,
  RoomStatus,
  PortalTeleportPayload,
  SnapshotPayload,
  TrackLayout,
  WeaponKind,
} from '../../shared/types';
import {
  ACCESSORIES,
  BASE_SPEED,
  BOT_NAMES,
  BUFF_CARDS,
  CARD_FALLBACK_MS,
  COUNTDOWN_MS,
  DEBUFF_CARDS,
  DUCK_COLORS,
  DURATIONS,
  LOG_KNOCKBACK_M,
  LOG_SPEED_MULT,
  LOG_STUMBLE_MS,
  MATCH_DURATION_MS,
  MAX_PLAYERS,
  MIN_PLAYERS,
  OBSTACLE_COOLDOWN_MS,
  PAD_DURATION_MS,
  PAD_SPEED_MULT,
  riverHalfWidth,
  QUIZ_INTERVAL_MS,
  QUIZ_WINDOW_MS,
  RECONNECT_GRACE_MS,
  SNAPSHOT_INTERVAL_MS,
  SPEED_MULT,
  STEER_SPEED,
  TICK_INTERVAL_MS,
  TRACK_LENGTH,
  WHIRL_PUSH,
  WHIRL_SPEED_MULT,
  WHIRL_CORE_SHOVE_M,
  WHIRL_CORE_SLOW_MS,
  WHIRL_CORE_SLOW_MULT,
  ROCK_HIT_COOLDOWN_MS,
  ROCK_KNOCKBACK_M,
  ROCK_STUN_MS,
  ZONE_SPEED_MULT,
  BLIZZARD_GRIP,
  ICE_DURATION_MS,
  ICE_SPEED_MULT,
  JUMP_MS,
  METEOR_KNOCKBACK_M,
  METEOR_RADIUS,
  METEOR_STUN_MS,
  MINE_KNOCKBACK_M,
  MINE_STUN_MS,
  SONIC_WAVE_MS,
  BUMP_HEAVY_IMPULSE,
  BUMP_IMMUNITY_MS,
  BUMP_IMPULSE,
  BUMP_RADIUS,
  BUMP_SEPARATION,
  EGG_ARM_MS,
  EGG_CARD,
  EGG_DROP_BACK_M,
  EGG_LIFETIME_MS,
  EGG_RADIUS,
  EGG_STUN_MS,
  ROCKET_CONE_COS,
  ROCKET_HIT_RADIUS,
  ROCKET_RANGE_M,
  ROCKET_REAR_RANGE_M,
  ROCKET_SLOW_MS,
  ROCKET_SLOW_MULT,
  ROCKET_SPEED,
  ROCKET_STUN_MS,
  ROCKET_TURN_RATE,
  SONIC_PUSH,
  SONIC_RANGE_M,
  SONIC_RECOIL_MS,
  SONIC_RECOIL_MULT,
  SONIC_SLOW_MS,
  SONIC_SLOW_MULT,
  PORTAL_ACTIVE_MS,
  PORTAL_COOLDOWN_MS,
  PORTAL_GRACE_MS,
  PORTAL_RADIUS,
} from '../../shared/constants';
import { generateLayout, hashSeed, nearestGap, nextWave, queryObstacles, queryWhirlPulls, whirlPull } from '../../shared/obstacles';
import { biomeIndexAtZ } from '../../shared/biomes';
import { meteorHits, meteorSites, windAt, type MeteorSite } from '../../shared/hazards';
import { compareRankings } from '../../shared/ranking';
import { applyPortalOutcome, portalOutcome, portalPhaseAt, portalSites, type PortalSite } from '../../shared/portals';

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const rand = (a: number, b: number) => a + Math.random() * (b - a);
const pick = <T>(arr: readonly T[]): T => arr[Math.floor(Math.random() * arr.length)];
const randomId = () => Math.random().toString(36).slice(2, 10);
const r2 = (v: number) => Math.round(v * 100) / 100;
const r4 = (v: number) => Math.round(v * 10000) / 10000;

// Optional overrides (mainly for automated tests): MATCH_DURATION_MS, QUIZ_INTERVAL_MS
const MATCH_MS = Number(process.env.MATCH_DURATION_MS) > 0 ? Number(process.env.MATCH_DURATION_MS) : MATCH_DURATION_MS;
const QUIZ_EVERY_MS = Number(process.env.QUIZ_INTERVAL_MS) > 0 ? Number(process.env.QUIZ_INTERVAL_MS) : QUIZ_INTERVAL_MS;

export function shuffle<T>(arr: T[]): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

export interface ActiveFx {
  kind: EffectKind;
  until: number;
  from?: string | null;
  by?: string | null;
}

/** Live projectile (rocket) or dropped egg — server-authoritative */
interface Projectile {
  id: number;
  kind: 'rocket' | 'egg';
  ownerId: string;
  x: number;
  z: number;
  /** rocket: heading (radians, in the xz plane) + homing target */
  heading: number;
  targetId: string | null;
  /** egg: owner is immune until this time */
  armedAt: number;
  createdAt: number;
  expiresAt: number;
}

export interface BotBrain {
  accuracy: number;
  targetX: number;
  nextWanderAt: number;
  answerAt: number;
  willBeCorrect: boolean;
  /** combat: bots fire an armed item once a target is in range (or shortly after arming) */
  fireAt: number;
  // obstacle state (mirrors what clients compute for their own duck)
  stumbleUntil: number;
  padUntil: number;
  whirlSlowUntil: number;
  rockStunUntil: number;
  hitRock: Record<number, number>;
  hitLog: Record<number, number>;
  hitPad: Record<number, number>;
  hitWhirl: Record<number, number>;
  hitMine: Record<number, number>;
  hitMeteor: Record<number, number>;
  iceUntil: number; // Vệt Băng Tăng Tốc boost
  jumpUntil: number; // Cầu Sóng Nhảy Vọt: airborne → no obstacle hits
  waveZ: number;
  gapX: number; // the gap (of the current wave) the bot is aiming for
  bias: number;
}

export interface CardOffer {
  pickId: number;
  pool: EffectKind[];
  correct: boolean;
}

export interface Player {
  id: string;
  nickname: string;
  colorId: string;
  color: string;
  accessory: AccessoryId;
  isBot: boolean;
  /** Request #14: watches the match without a duck — no lane, no progress, no quiz / cards / combat / ranking */
  isSpectator: boolean;
  socketId: string | null;
  connected: boolean;
  removedAt: number | null;
  // live state
  x: number;
  progress: number;
  speed: number;
  stateAt: number;
  fx: ActiveFx | null;
  shieldUntil: number | null;
  /** armed, unfired Tên Lửa Nước / Súng Sóng Âm (one shot, kept until fired — no expiry) */
  weapon: WeaponKind | null;
  /** Súng Sóng Âm propulsion recoil: +25 % until this instant (independent of the card `fx`) */
  recoilUntil: number;
  /** Rò Rỉ (−20 % until the next quiz) is tracked separately so a later fx cannot cancel it */
  leak: boolean;
  /** combat slow (rocket / sonic) — independent of the card `fx` so it can follow a stun */
  slowUntil: number;
  slowMult: number;
  /** lateral velocity of the last second (from client x deltas) — used for bump direction */
  vx: number;
  lastX: number | null;
  lastVxAt: number;
  /** per-pair bump immunity (anti ping-pong) */
  bumpImmuneUntil: Map<string, number>;
  // ---- Cổng Dịch Chuyển (Request #10) ----
  /** how many times this duck has teleported (feeds the shared outcome roll) */
  portalCount: number;
  /** no portal may catch this duck before this instant (3.5 s personal cooldown) */
  portalCooldownUntil: number;
  /** obstacle / hazard immunity until this instant (bots; humans mirror it on the client) */
  portalGraceUntil: number;
  stats: { correct: number; total: number };
  finished: boolean;
  place: number;
  finishMs: number;
  lane: number;
  x0: number;
  bot: BotBrain | null;
  // pending mystery-card offer (humans only)
  cardOffer: CardOffer | null;
  offerTimer: ReturnType<typeof setTimeout> | null;
}

interface ActiveQuiz {
  q: Question;
  number: number;
  endsAt: number;
  answered: Map<string, number>;
}

export interface MatchState {
  id: string;
  seed: number;
  layout: TrackLayout;
  order: number[];
  orderPos: number;
  lastIndex: number | null;
  quizCount: number;
  quiz: ActiveQuiz | null;
  nextQuizAt: number;
  countdownEndsAt: number;
  endsAt: number;
  racingStartedAt: number;
  finishCount: number;
  participants: Set<string>;
  halfWidth: number;
  /** deterministic Mưa Thiên Thạch impact sites (caldera) — shared with every client */
  meteors: MeteorSite[];
  /** deterministic Cổng Dịch Chuyển sites — shared with every client (Request #10) */
  portals: PortalSite[];
  /** live rockets & thorny eggs */
  projectiles: Map<number, Projectile>;
  projectileSeq: number;
}

type PlayerBase = Pick<Player, 'id' | 'nickname' | 'colorId' | 'color' | 'accessory' | 'isBot' | 'isSpectator' | 'socketId' | 'connected' | 'removedAt'>;

export class Room {
  status: RoomStatus = 'lobby';
  hostId = '';
  players = new Map<string, Player>();
  customQuestions = false;
  match: MatchState | null = null;
  private pickSeq = 0;

  private tickTimer: ReturnType<typeof setInterval> | null = null;
  private snapTimer: ReturnType<typeof setInterval> | null = null;
  private lastTick = 0;

  constructor(
    private readonly io: Server,
    readonly code: string,
    public questions: Question[],
    private readonly onEmpty: (room: Room) => void,
  ) {}

  // ------------------------------------------------------------------ helpers
  get matchRoom() {
    return `${this.code}:match`;
  }
  get humans(): Player[] {
    return [...this.players.values()].filter((p) => !p.isBot);
  }
  get connectedHumans(): Player[] {
    return this.humans.filter((p) => p.connected);
  }
  /** Players that take part in the lobby / next match (bots + connected humans) */
  get activePlayers(): Player[] {
    return [...this.players.values()].filter((p) => p.isBot || p.connected);
  }
  /** Request #14: the ducks that actually race — spectators are not counted against MAX_PLAYERS, get no lane, never finish */
  get racers(): Player[] {
    return this.activePlayers.filter((p) => !p.isSpectator);
  }
  get spectators(): Player[] {
    return this.activePlayers.filter((p) => p.isSpectator);
  }

  private makePlayer(base: PlayerBase): Player {
    return {
      ...base,
      x: 0,
      progress: 0,
      speed: 0,
      stateAt: 0,
      fx: null,
      shieldUntil: null,
      weapon: null,
      recoilUntil: 0,
      leak: false,
      slowUntil: 0,
      slowMult: 1,
      vx: 0,
      lastX: null,
      lastVxAt: 0,
      bumpImmuneUntil: new Map(),
      portalCount: 0,
      portalCooldownUntil: 0,
      portalGraceUntil: 0,
      stats: { correct: 0, total: 0 },
      finished: false,
      place: 0,
      finishMs: 0,
      lane: 0,
      x0: 0,
      bot: null,
      cardOffer: null,
      offerTimer: null,
    };
  }

  toInfo(p: Player): PlayerInfo {
    return {
      id: p.id,
      nickname: p.nickname,
      colorId: p.colorId,
      color: p.color,
      accessory: p.accessory,
      isBot: p.isBot,
      isHost: p.id === this.hostId,
      isSpectator: p.isSpectator,
    };
  }

  private toMatchPlayer(p: Player): MatchPlayer {
    return {
      id: p.id,
      nickname: p.nickname,
      colorId: p.colorId,
      color: p.color,
      accessory: p.accessory,
      isBot: p.isBot,
      lane: p.lane,
      x0: p.x0,
    };
  }

  // ------------------------------------------------------------- membership
  addHuman(socketId: string, profile: ProfilePayload, spectator = false): Player {
    const p = this.makePlayer({
      id: `p_${randomId()}`,
      nickname: profile.nickname,
      colorId: profile.colorId,
      color: profile.color,
      accessory: profile.accessory,
      isBot: false,
      // Request #14: whoever CREATES a room is the host / admin and watches by default; joiners race
      isSpectator: spectator,
      socketId,
      connected: true,
      removedAt: null,
    });
    this.players.set(p.id, p);
    if (!this.hostId) this.hostId = p.id;
    return p;
  }

  addBot(): Player | null {
    const active = this.activePlayers;
    if (this.racers.length >= MAX_PLAYERS) return null; // Request #14: the 30-duck cap counts racers only
    const usedNames = new Set(active.map((p) => p.nickname));
    const nickname = BOT_NAMES.find((n) => !usedNames.has(n)) ?? `Vịt Bot ${active.length + 1}`;
    const usedColors = new Set(active.map((p) => p.colorId));
    const color = DUCK_COLORS.find((c) => !usedColors.has(c.id)) ?? pick(DUCK_COLORS);
    const p = this.makePlayer({
      id: `b_${randomId()}`,
      nickname,
      colorId: color.id,
      color: color.hex,
      accessory: pick(ACCESSORIES).id,
      isBot: true,
      isSpectator: false,
      socketId: null,
      connected: true,
      removedAt: null,
    });
    p.bot = this.makeBrain();
    this.players.set(p.id, p);
    return p;
  }

  private makeBrain(): BotBrain {
    return {
      accuracy: rand(0.5, 0.8),
      targetX: 0,
      nextWanderAt: 0,
      answerAt: 0,
      willBeCorrect: false,
      fireAt: 0,
      stumbleUntil: 0,
      padUntil: 0,
      whirlSlowUntil: 0,
      rockStunUntil: 0,
      hitRock: {},
      hitLog: {},
      hitPad: {},
      hitWhirl: {},
      hitMine: {},
      hitMeteor: {},
      iceUntil: 0,
      jumpUntil: 0,
      waveZ: 0,
      gapX: 0,
      bias: 0,
    };
  }

  removeLastBot(): boolean {
    const bots = [...this.players.values()].filter((p) => p.isBot);
    const last = bots[bots.length - 1];
    if (!last) return false;
    this.players.delete(last.id);
    this.match?.participants.delete(last.id);
    return true;
  }

  reattach(playerId: string, socketId: string): Player | null {
    const p = this.players.get(playerId);
    if (!p || p.isBot) return null;
    p.socketId = socketId;
    p.connected = true;
    p.removedAt = null;
    return p;
  }

  removePlayer(id: string) {
    const p = this.players.get(id);
    if (!p) return;
    this.clearOfferTimer(p);
    this.players.delete(id);
    const inMatch = this.match?.participants.delete(id) ?? false;
    if (inMatch && this.status === 'racing') {
      this.io.to(this.matchRoom).emit('player:left', { playerId: id });
    }
    if (this.hostId === id) this.electHost();
    if (this.humans.length === 0) {
      this.onEmpty(this);
      return;
    }
    this.broadcastRoom();
  }

  markDisconnected(socketId: string) {
    const p = this.humans.find((h) => h.socketId === socketId);
    if (!p) return;
    p.connected = false;
    p.socketId = null;
    p.speed = 0;
    p.removedAt = Date.now() + RECONNECT_GRACE_MS;
    this.broadcastRoom();
    setTimeout(() => this.checkRemovals(), RECONNECT_GRACE_MS + 100).unref?.();
  }

  checkRemovals() {
    if (!this.players.size) return;
    const now = Date.now();
    let changed = false;
    for (const p of [...this.players.values()]) {
      if (!p.isBot && !p.connected && p.removedAt !== null && now >= p.removedAt) {
        this.clearOfferTimer(p);
        this.players.delete(p.id);
        if (this.match?.participants.delete(p.id) && this.status === 'racing') {
          this.io.to(this.matchRoom).emit('player:left', { playerId: p.id });
        }
        changed = true;
      }
    }
    if (!changed) return;
    if (this.humans.length === 0) {
      this.onEmpty(this);
      return;
    }
    const host = this.players.get(this.hostId);
    if (!host || !host.connected) this.electHost();
    this.broadcastRoom();
  }

  private electHost() {
    const candidates = this.connectedHumans;
    if (candidates.length === 0) return;
    if (candidates.some((p) => p.id === this.hostId)) return;
    this.hostId = candidates[0].id;
  }

  /**
   * Request #14: a lobby member switches between watching (no duck) and racing. Lobby only — once the
   * match has started the racer list is frozen. Anyone may toggle THEMSELVES; the UI offers it to the host.
   */
  setSpectating(playerId: string, spectate: boolean): { ok: boolean; error?: string; isSpectator: boolean } {
    const p = this.players.get(playerId);
    if (!p || p.isBot) return { ok: false, error: 'Không tìm thấy người chơi.', isSpectator: false };
    if (this.status !== 'lobby') return { ok: false, error: 'Không thể đổi khi trận đấu đang diễn ra.', isSpectator: p.isSpectator };
    p.isSpectator = spectate;
    this.broadcastRoom();
    return { ok: true, isSpectator: p.isSpectator };
  }

  /**
   * Request #14 — "Kết thúc sớm": the room host ends an active match at once. Final rankings follow the
   * exact race order (shared `compareRankings`): everyone who crossed the line first by finish time, then
   * every other racer (disconnected ones included) by distance covered. Racers + spectators all receive
   * `match:end` (reason `forceEnd`) and land on the podium together.
   */
  forceEnd(playerId: string): { ok: boolean; error?: string } {
    if (this.status !== 'racing' || !this.match) return { ok: false, error: 'Không có trận đấu đang diễn ra.' };
    if (playerId !== this.hostId) return { ok: false, error: 'Chỉ chủ phòng mới có thể kết thúc trận đấu sớm.' };
    this.endMatch('forceEnd');
    return { ok: true };
  }

  // ------------------------------------------------------------------ public
  publicState(): RoomState {
    return {
      code: this.code,
      hostId: this.hostId,
      status: this.status,
      players: this.activePlayers.map((p) => this.toInfo(p)),
      questionsCount: this.questions.length,
      customQuestions: this.customQuestions,
      maxPlayers: MAX_PLAYERS,
      minPlayers: MIN_PLAYERS,
    };
  }

  broadcastRoom(): RoomState {
    const state = this.publicState();
    const host = this.players.get(this.hostId);
    if (host && host.socketId && host.connected) {
      this.io.to(host.socketId).emit('room:update', { room: state, questions: this.questions });
      this.io.to(this.code).except(host.socketId).emit('room:update', { room: state });
    } else {
      this.io.to(this.code).emit('room:update', { room: state });
    }
    return state;
  }

  setQuestions(qs: Question[]) {
    this.questions = qs;
    this.customQuestions = true;
    this.broadcastRoom();
  }

  resetQuestions(defaults: Question[]) {
    this.questions = defaults;
    this.customQuestions = false;
    this.broadcastRoom();
  }

  // ------------------------------------------------------------------- match
  startMatch(): { ok: true; payload: MatchStartPayload } | { ok: false; error: string } {
    if (this.status === 'racing') return { ok: false, error: 'Trận đấu đã bắt đầu rồi.' };
    // Request #14: only racers get a duck; spectators (host / admin) watch from the match room
    const players = this.racers;
    if (players.length < MIN_PLAYERS) {
      return { ok: false, error: `Cần ít nhất ${MIN_PLAYERS} vịt đua — thêm Bot hoặc bật "Chủ phòng tham gia đua".` };
    }
    if (players.length > MAX_PLAYERS) {
      return { ok: false, error: `Tối đa ${MAX_PLAYERS} vịt đua mỗi phòng.` };
    }

    const now = Date.now();
    const lanes = players.length;
    // 2.2× the classic width: ≥ 35 m for small rooms, 105 m for 20–30 players (3.5 m lanes)
    const halfWidth = riverHalfWidth(lanes);
    const laneW = (2 * halfWidth) / lanes;

    players.forEach((p, i) => {
      p.lane = i;
      p.x0 = r2(-halfWidth + (i + 0.5) * laneW);
      p.x = p.x0;
      p.progress = 0;
      p.speed = 0;
      p.stateAt = now;
      p.fx = null;
      p.shieldUntil = null;
      p.weapon = null;
      p.recoilUntil = 0;
      p.leak = false;
      p.slowUntil = 0;
      p.slowMult = 1;
      p.vx = 0;
      p.lastX = null;
      p.lastVxAt = 0;
      p.bumpImmuneUntil = new Map();
      p.portalCount = 0;
      p.portalCooldownUntil = 0;
      p.portalGraceUntil = 0;
      p.stats = { correct: 0, total: 0 };
      p.finished = false;
      p.place = 0;
      p.finishMs = 0;
      this.clearOfferTimer(p);
      p.cardOffer = null;
      if (p.bot) {
        p.bot = this.makeBrain();
        p.bot.targetX = p.x0;
        p.bot.nextWanderAt = now + COUNTDOWN_MS + rand(3000, 9000);
      }
    });

    const matchId = `m_${randomId()}`;
    const seed = hashSeed(`${this.code}:${matchId}`);
    const layout = generateLayout(seed, halfWidth, TRACK_LENGTH);
    const countdownEndsAt = now + COUNTDOWN_MS;
    this.match = {
      id: matchId,
      seed,
      layout,
      order: shuffle(this.questions.map((_, i) => i)),
      orderPos: 0,
      lastIndex: null,
      quizCount: 0,
      quiz: null,
      nextQuizAt: countdownEndsAt + QUIZ_EVERY_MS,
      countdownEndsAt,
      endsAt: countdownEndsAt + MATCH_MS,
      racingStartedAt: countdownEndsAt,
      finishCount: 0,
      participants: new Set(players.map((p) => p.id)),
      halfWidth,
      meteors: meteorSites(seed, halfWidth, TRACK_LENGTH),
      portals: portalSites(seed, halfWidth, TRACK_LENGTH),
      projectiles: new Map(),
      projectileSeq: 0,
    };
    this.status = 'racing';

    // every connected human — racers AND spectators — listens to the match (start, snapshots, events, end)
    for (const p of this.activePlayers) if (!p.isBot && p.socketId) this.io.in(p.socketId).socketsJoin(this.matchRoom);

    const payload: MatchStartPayload = {
      matchId,
      serverNow: now,
      countdownEndsAt,
      endsAt: this.match.endsAt,
      firstQuizAt: this.match.nextQuizAt,
      trackLength: TRACK_LENGTH,
      halfWidth,
      seed,
      players: players.map((p) => this.toMatchPlayer(p)),
    };
    this.io.to(this.matchRoom).emit('match:start', payload);

    this.stopTimers();
    this.lastTick = now;
    this.tickTimer = setInterval(() => this.tick(), TICK_INTERVAL_MS);
    this.snapTimer = setInterval(() => this.broadcastSnapshot(), SNAPSHOT_INTERVAL_MS);
    this.broadcastRoom();
    return { ok: true, payload };
  }

  /** Sent to a player who reconnects in the middle of a match */
  resumePayload(p: Player): MatchStartPayload | null {
    const m = this.match;
    if (!m || this.status !== 'racing') return null;
    const isRacer = m.participants.has(p.id);
    if (!isRacer && !p.isSpectator) return null; // Request #14: a spectator re-joins the match room too (no resume spot)
    return {
      matchId: m.id,
      serverNow: Date.now(),
      countdownEndsAt: m.countdownEndsAt,
      endsAt: m.endsAt,
      firstQuizAt: m.quiz ? m.quiz.endsAt + QUIZ_EVERY_MS : m.nextQuizAt,
      trackLength: TRACK_LENGTH,
      halfWidth: m.halfWidth,
      seed: m.seed,
      players: [...m.participants]
        .map((id) => this.players.get(id))
        .filter((x): x is Player => !!x)
        .map((x) => this.toMatchPlayer(x)),
      // only a racer resumes at its spot; the client of a spectator derives "no duck for me" from the player list
      resume: isRacer ? { x: p.x, progress: p.progress } : undefined,
    };
  }

  currentQuizPayload(serverNow = Date.now()): QuizQuestionPayload | null {
    const m = this.match;
    if (!m || !m.quiz) return null;
    return {
      questionId: m.quiz.q.id,
      index: m.quiz.number,
      question: m.quiz.q.question,
      options: m.quiz.q.options,
      endsAt: m.quiz.endsAt,
      durationMs: QUIZ_WINDOW_MS,
      serverNow,
    };
  }

  backToLobby() {
    this.stopTimers();
    this.status = 'lobby';
    this.match = null;
    for (const p of this.players.values()) {
      this.clearOfferTimer(p);
      p.cardOffer = null;
    }
    this.io.socketsLeave(this.matchRoom);
    this.broadcastRoom();
  }

  teardown() {
    this.stopTimers();
    for (const p of this.players.values()) this.clearOfferTimer(p);
  }

  // ---------------------------------------------------- client -> server input
  handleState(playerId: string, st: Partial<ClientStatePayload> | null | undefined) {
    const m = this.match;
    const p = this.players.get(playerId);
    if (!m || !p || !st || this.status !== 'racing' || !m.participants.has(playerId) || p.finished) return;
    const now = Date.now();
    if (now < m.countdownEndsAt) return;
    const x = Number(st.x);
    const progress = Number(st.progress);
    const speed = Number(st.speed);
    if (!Number.isFinite(progress)) return;
    // ---- Cổng Dịch Chuyển (Request #10): the client swam into an active gate → authorise here ----
    if (st.portal !== undefined && Number.isFinite(Number(st.portal))) {
      // the duck's PRE-jump position is what the server already knows (the packet carries the new one)
      this.teleportThroughPortal(p, Number(st.portal), now, { x: Number.isFinite(x) ? x : p.x, progress, speed });
      return;
    }
    if (Number.isFinite(x)) {
      const nx = clamp(x, -m.halfWidth, m.halfWidth);
      if (p.lastX !== null && now > p.lastVxAt) {
        const dtS = Math.min(0.5, (now - p.lastVxAt) / 1000);
        const inst = (nx - p.lastX) / Math.max(0.016, dtS);
        p.vx = p.vx * 0.5 + clamp(inst, -30, 30) * 0.5; // smoothed lateral velocity (m/s)
      }
      p.lastX = nx;
      p.lastVxAt = now;
      p.x = nx;
    }
    // Progress is monotonic — except small knock-backs from obstacle hits (≤ 2 m), which
    // are accepted as-is. Anything further backwards is a stale/replayed packet: ignore it.
    // (A portal's backward warp arrives through the `portal` branch above, which the server
    //  computes itself — so a client can never fake a rewind.)
    if (progress < p.progress - 2 / TRACK_LENGTH) return;
    p.progress = clamp(progress, 0, 1);
    if (Number.isFinite(speed)) p.speed = clamp(speed, 0, 60);
    p.stateAt = now;
    if (p.progress >= 1) {
      this.markFinished(p, now);
      if (this.allFinished()) this.endMatch('finish');
    }
  }

  /**
   * Cổng Dịch Chuyển: `p` touched the portal site `siteId`. The server checks the gate is active
   * at the duck's position, enforces the 3.5 s personal cooldown, rolls the outcome with the SHARED
   * deterministic function (so the client's eager roll and this one always agree), applies the
   * fairness clamps (never closer than 50 m to the finish, never before the start) and broadcasts
   * `portal:teleport`. Backward jumps are therefore server-authoritative, not client claims.
   * `clientPos` is only used to sanity-check the duck was actually near the gate.
   */
  teleportThroughPortal(
    p: Player,
    siteId: number,
    now: number,
    clientPos: { x: number; progress: number; speed: number },
    opts: { force?: boolean } = {},
  ): PortalTeleportPayload | null {
    const m = this.match;
    if (!m || this.status !== 'racing' || p.finished || !m.participants.has(p.id)) return null;
    const site = m.portals.find((q) => q.id === siteId);
    if (!site) return null;
    if (now < p.portalCooldownUntil) return null; // no chain-teleports (also for forced test jumps: clear via test:portalCooldown)
    const tSec = Math.max(0, (now - m.countdownEndsAt) / 1000);
    const zP = -p.progress * TRACK_LENGTH;
    if (!opts.force) {
      const ph = portalPhaseAt(site, tSec);
      if (ph.stage !== 'active') return null;
      // the duck must be near the gate: either where the server last saw it or where the client says
      const near = Math.hypot(p.x - site.x, zP - site.z) <= PORTAL_RADIUS + 1.5 || Math.hypot(clientPos.x - site.x, -clientPos.progress * TRACK_LENGTH - site.z) <= PORTAL_RADIUS + 1.5;
      if (!near) return null;
    }
    const o = portalOutcome(m.seed, site.id, p.id, p.portalCount, m.halfWidth);
    const fromX = p.x;
    const fromZ = zP;
    const dest = applyPortalOutcome(o, p.x, p.progress, TRACK_LENGTH, m.halfWidth);
    p.x = dest.x;
    p.progress = dest.progress;
    p.lastX = dest.x;
    p.lastVxAt = now;
    if (Number.isFinite(clientPos.speed)) p.speed = clamp(clientPos.speed, 0, 60);
    p.stateAt = now;
    p.portalCount += 1;
    p.portalCooldownUntil = now + PORTAL_COOLDOWN_MS;
    p.portalGraceUntil = now + PORTAL_GRACE_MS;
    const payload: PortalTeleportPayload = {
      playerId: p.id,
      nickname: p.nickname,
      siteId: site.id,
      kind: o.kind,
      dz: dest.dz,
      x: dest.x,
      z: -dest.progress * TRACK_LENGTH,
      progress: dest.progress,
      fromX,
      fromZ,
      t: tSec,
    };
    this.io.to(this.matchRoom).emit('portal:teleport', payload);
    return payload;
  }

  /** Test hook (TEST_HOOKS=1 only): force a portal jump for a player from its current position (bounds still apply). */
  debugPortal(playerId: string, siteId = 1, now = Date.now()): PortalTeleportPayload | null {
    const p = this.players.get(playerId);
    if (!p || this.status !== 'racing') return null;
    return this.teleportThroughPortal(p, siteId, now, { x: p.x, progress: p.progress, speed: p.speed }, { force: true });
  }

  /** Test hook (TEST_HOOKS=1 only): clear the portal cooldown so a second jump can be requested at once. */
  debugPortalCooldown(playerId: string): boolean {
    const p = this.players.get(playerId);
    if (!p || this.status !== 'racing') return false;
    p.portalCooldownUntil = 0;
    return true;
  }

  /** True once every racer still in the match (players + bots) has crossed the finish line */
  private allFinished(): boolean {
    const m = this.match;
    if (!m) return false;
    for (const id of m.participants) {
      const p = this.players.get(id);
      if (p && !p.finished) return false;
    }
    return m.participants.size > 0;
  }

  handleAnswer(playerId: string, questionId: unknown, index: unknown) {
    const m = this.match;
    const p = this.players.get(playerId);
    if (!m || !p || this.status !== 'racing' || !m.quiz || !m.participants.has(playerId) || p.finished) return;
    if (typeof questionId !== 'number') return;
    const quiz = m.quiz;
    if (quiz.q.id !== questionId || quiz.answered.has(playerId)) return;
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= quiz.q.options.length) return;
    this.resolveAnswer(p, index, Date.now());
  }

  /** Player picked one of the three face-down cards */
  handleCardPick(playerId: string, pickId: unknown, kind: unknown): boolean {
    const p = this.players.get(playerId);
    const offer = p?.cardOffer;
    if (!p || !offer || this.status !== 'racing') return false;
    if (typeof pickId !== 'number' || offer.pickId !== pickId) return false;
    if (typeof kind !== 'string' || !offer.pool.includes(kind as EffectKind)) return false;
    this.clearOfferTimer(p);
    p.cardOffer = null;
    const now = Date.now();
    this.applyCard(p, kind as EffectKind, pickId, now, false);
    this.maybeCloseQuiz(now); // Request #11b: the countdown starts as soon as the last human has chosen a card
    return true;
  }

  /** z coordinate (metres along the track, negative) of a racer */
  private zOf(p: Player): number {
    return -p.progress * TRACK_LENGTH;
  }

  /** Client pressed Space: fire the armed Tên Lửa Nước / Súng Sóng Âm. Returns an ack payload. */
  handleFire(playerId: string, kind: unknown): { ok: boolean; error?: string; id?: number } {
    const m = this.match;
    const p = this.players.get(playerId);
    if (!m || !p || this.status !== 'racing' || p.finished || !m.participants.has(playerId)) {
      return { ok: false, error: 'Không thể bắn bây giờ.' };
    }
    const now = Date.now();
    if (now < m.countdownEndsAt) return { ok: false, error: 'Chưa bắt đầu.' };
    if (kind !== 'rocket' && kind !== 'sonic') return { ok: false, error: 'Vũ khí không hợp lệ.' };
    if (p.weapon !== kind) {
      p.weapon = null;
      return { ok: false, error: 'Chưa có vũ khí này.' };
    }
    p.weapon = null;
    const id = kind === 'rocket' ? this.launchRocket(p, now) : this.fireSonic(p, now);
    return { ok: true, id };
  }

  // ------------------------------------------------------------ combat helpers
  private emitCombatSpawn(pr: Projectile) {
    const m = this.match!;
    this.io.to(this.matchRoom).emit('combat:spawn', {
      id: pr.id,
      kind: pr.kind,
      ownerId: pr.ownerId,
      x: pr.x,
      z: pr.z,
      targetId: pr.targetId,
      heading: pr.heading,
      t: Math.max(0, (pr.createdAt - m.countdownEndsAt) / 1000),
    } satisfies CombatSpawnPayload);
  }

  private emitCombatRemove(id: number, x: number, z: number, hit: boolean, victimId: string | null) {
    this.io.to(this.matchRoom).emit('combat:remove', { id, x, z, hit, victimId } satisfies CombatRemovePayload);
  }

  /** Nearest unfinished opponent ahead within ROCKET_RANGE_M inside a 45° forward cone;
   *  the race leader if they are within range even when off-cone. */
  private pickRocketTarget(p: Player): { o: Player; rear: boolean } | null {
    const m = this.match!;
    let best: Player | null = null;
    let bestDist = Infinity;
    let leader: Player | null = null;
    let rear: Player | null = null;
    let rearDist = Infinity;
    for (const id of m.participants) {
      const o = this.players.get(id);
      if (!o || o.id === p.id || o.finished) continue;
      const dzM = (o.progress - p.progress) * TRACK_LENGTH; // > 0 → ahead of the shooter
      const dxM = o.x - p.x;
      if (dzM > 0.5) {
        if (dzM > ROCKET_RANGE_M) continue;
        const dist = Math.hypot(dxM, dzM);
        if (!leader || o.progress > leader.progress) leader = o;
        // inside the 45° cone (straight-ahead = 0°) — the leader is exempt when very close
        if (dist > 3 && dzM / dist < ROCKET_CONE_COS) continue;
        if (dist < bestDist) {
          best = o;
          bestDist = dist;
        }
      } else if (dzM < -0.5) {
        // 1st-place / rear-lock fallback: the closest pursuer behind (any lateral offset)
        const dist = Math.hypot(dxM, dzM);
        if (dist > ROCKET_REAR_RANGE_M) continue;
        if (dist < rearDist) {
          rear = o;
          rearDist = dist;
        }
      }
    }
    if (best) return { o: best, rear: false };
    if (leader) return { o: leader, rear: false };
    if (rear) return { o: rear, rear: true };
    return null;
  }

  /**
   * Tên Lửa Nước: a homing rocket that stuns the first duck it touches (1.2 s) then slows it (−20 %, 2 s).
   * Launches toward the locked target — ahead (cone) or backward (rear-lock) — or straight ahead when nobody is near.
   */
  private launchRocket(p: Player, now: number): number {
    const m = this.match!;
    const pick = this.pickRocketTarget(p);
    const target = pick?.o ?? null;
    const rear = pick?.rear ?? false;
    const zP = this.zOf(p);
    const dz = target ? this.zOf(target) - zP : -8; // > 0 → target is behind (z grows backward)
    const dx = target ? target.x - p.x : 0;
    const dist = Math.hypot(dx, dz);
    const pr: Projectile = {
      id: ++m.projectileSeq,
      kind: 'rocket',
      ownerId: p.id,
      x: p.x,
      z: zP + (rear ? 1.2 : -1.2), // spawn just off the beak / tail
      heading: Math.atan2(dx, -dz), // heading in the xz plane; 0 = straight ahead (−z), ±π = backward
      targetId: target?.id ?? null,
      armedAt: now,
      createdAt: now,
      // enough flight time to reach the target with margin, capped so stray rockets do not linger
      expiresAt: now + clamp(((dist + 14) / ROCKET_SPEED) * 1000, 1500, 4500),
    };
    m.projectiles.set(pr.id, pr);
    this.emitCombatSpawn(pr);
    return pr.id;
  }

  /**
   * Súng Sóng Âm: instant 360° radial shockwave (SONIC_RANGE_M) — everyone nearby is shoved outward toward the
   * nearer bank and slowed −30 % for 2.5 s; the shooter gets a +25 % propulsion recoil for 1.2 s.
   */
  private fireSonic(p: Player, now: number): number {
    const m = this.match!;
    const id = ++m.projectileSeq;
    const zP = this.zOf(p);
    this.io.to(this.matchRoom).emit('combat:spawn', {
      id,
      kind: 'sonic',
      ownerId: p.id,
      x: p.x,
      z: zP,
      targetId: null,
      t: Math.max(0, (now - m.countdownEndsAt) / 1000),
    } satisfies CombatSpawnPayload);
    const lim = m.halfWidth - 1.2;
    for (const oid of m.participants) {
      const o = this.players.get(oid);
      if (!o || o.id === p.id || o.finished) continue;
      const dxM = o.x - p.x;
      const dzM = this.zOf(o) - zP;
      if (Math.hypot(dxM, dzM) > SONIC_RANGE_M) continue; // radial: ahead, beside or behind
      // shove outward from the shooter toward the nearer bank, never through it
      const dir = Math.abs(dxM) < 0.3 ? (o.x >= 0 ? 1 : -1) : dxM > 0 ? 1 : -1;
      const room = Math.max(0, lim - Math.abs(o.x));
      const push = Math.min(SONIC_PUSH, room * 1.6);
      const blocked = !this.applyCombatDebuff(o, 'sonic', now, p);
      if (o.bot && !blocked) o.x = clamp(o.x + dir * Math.min(push * 0.45, room), -lim, lim);
      this.io.to(this.matchRoom).emit('combat:hit', {
        kind: 'sonic',
        victimId: o.id,
        byId: p.id,
        x: o.x,
        z: this.zOf(o),
        blocked,
        push: blocked ? 0 : dir * push,
      } satisfies CombatHitPayload);
    }
    // propulsion recoil on the shooter (+25 %, 1.2 s) — independent of any card fx
    p.recoilUntil = Math.max(p.recoilUntil, now + SONIC_RECOIL_MS);
    if (!p.isBot && p.socketId) {
      this.io.to(p.socketId).emit('effect:applied', {
        effect: { kind: 'recoil', durationMs: SONIC_RECOIL_MS, by: p.id },
        blocked: false,
      });
    }
    const mp = m;
    setTimeout(() => {
      if (this.match === mp) this.emitCombatRemove(id, p.x, zP, true, null);
    }, SONIC_WAVE_MS).unref?.();
    return id;
  }

  /** Thả Trứng Gai (card pick): a spiky egg floats behind the duck for EGG_LIFETIME_MS */
  private dropEgg(p: Player, now: number) {
    const m = this.match!;
    const pr: Projectile = {
      id: ++m.projectileSeq,
      kind: 'egg',
      ownerId: p.id,
      x: p.x,
      z: this.zOf(p) + EGG_DROP_BACK_M,
      heading: 0,
      targetId: null,
      armedAt: now + EGG_ARM_MS,
      createdAt: now,
      expiresAt: now + EGG_LIFETIME_MS,
    };
    m.projectiles.set(pr.id, pr);
    this.emitCombatSpawn(pr);
  }

  /**
   * Applies a combat hit to `o`: the shield absorbs it (returns false → caller skips the shove),
   * otherwise stun (rocket 1.2 s / egg 1.5 s) and a follow-up slow (rocket −20 % / sonic −30 %, 2 s)
   * that outlives the stun. Humans get effect:applied for both parts; bots just get the timers.
   */
  private applyCombatDebuff(o: Player, kind: 'rocket' | 'sonic' | 'egg', now: number, by: Player): boolean {
    if (o.shieldUntil !== null && o.shieldUntil > now) {
      o.shieldUntil = null;
      if (!o.isBot && o.socketId) {
        this.io.to(o.socketId).emit('effect:applied', {
          effect: { kind: 'stun', durationMs: 0, by: by.id },
          blocked: true,
          sourceNickname: by.nickname,
        });
      }
      return false;
    }
    const stunMs = kind === 'rocket' ? ROCKET_STUN_MS : kind === 'egg' ? EGG_STUN_MS : 0;
    if (stunMs > 0) {
      // applyFx only notifies on *block* → tell the human victim explicitly
      this.applyFx(o, 'stun', stunMs, now, { by: by.id, notify: false });
      if (!o.isBot && o.socketId) {
        this.io.to(o.socketId).emit('effect:applied', {
          effect: { kind: 'stun', durationMs: stunMs, by: by.id },
          blocked: false,
          sourceNickname: by.nickname,
        });
      }
      if (o.bot && o.bot) o.bot.rockStunUntil = Math.max(o.bot.rockStunUntil, now + stunMs);
    }
    if (kind !== 'egg') {
      const slowMs = kind === 'sonic' ? SONIC_SLOW_MS : ROCKET_SLOW_MS;
      const mult = kind === 'sonic' ? SONIC_SLOW_MULT : ROCKET_SLOW_MULT;
      o.slowUntil = Math.max(o.slowUntil, now + stunMs + slowMs);
      o.slowMult = Math.min(o.slowMult === 1 ? mult : o.slowMult, mult);
      if (!o.isBot && o.socketId) {
        this.io.to(o.socketId).emit('effect:applied', {
          effect: { kind: 'slow', durationMs: stunMs + slowMs, by: by.id },
          blocked: false,
          sourceNickname: by.nickname,
        });
      }
    }
    return true;
  }

  /** Client-side shield consumption (a log hit was absorbed locally) */
  consumeShield(playerId: string) {
    const p = this.players.get(playerId);
    if (p && this.status === 'racing') p.shieldUntil = null;
  }

  // ------------------------------------------------------------- simulation
  private stopTimers() {
    if (this.tickTimer) clearInterval(this.tickTimer);
    if (this.snapTimer) clearInterval(this.snapTimer);
    this.tickTimer = null;
    this.snapTimer = null;
    this.match?.projectiles.clear();
  }

  private clearOfferTimer(p: Player) {
    if (p.offerTimer) {
      clearTimeout(p.offerTimer);
      p.offerTimer = null;
    }
  }

  private currentMult(p: Player, now: number): number {
    let mult = p.fx && p.fx.until > now ? SPEED_MULT[p.fx.kind] : 1;
    if (p.recoilUntil > now) mult *= SONIC_RECOIL_MULT;
    if (p.slowUntil > now) mult *= p.slowMult;
    if (p.leak) mult *= SPEED_MULT.leak;
    return mult;
  }

  private tick() {
    const m = this.match;
    if (!m || this.status !== 'racing') return;
    const now = Date.now();
    const dt = clamp((now - this.lastTick) / 1000, 0, 0.25);
    this.lastTick = now;

    if (now >= m.endsAt) {
      this.endMatch('timeout');
      return;
    }
    if (now < m.countdownEndsAt) return;

    if (m.quiz) {
      if (now >= m.quiz.endsAt) this.endQuiz(now);
    } else if (now >= m.nextQuizAt && this.questions.length > 0) {
      this.startQuiz(now);
    }
    if (this.status !== 'racing') return;

    const lim = m.halfWidth - 1.2;
    for (const id of m.participants) {
      const p = this.players.get(id);
      if (!p || !p.isBot || p.finished || !p.bot) continue;
      this.updateBot(p, now, dt, lim);
      if (p.progress >= 1) {
        this.markFinished(p, now);
        if (this.allFinished()) {
          this.endMatch('finish');
          return;
        }
      }
    }
    this.updateCombat(now, dt, lim);
  }

  // ---------------------------------------------------------------- combat
  private liveRacers(): Player[] {
    const m = this.match!;
    const out: Player[] = [];
    for (const id of m.participants) {
      const p = this.players.get(id);
      if (p && !p.finished && (p.isBot || p.connected)) out.push(p);
    }
    return out;
  }

  /** Rockets home in, eggs wait, ducks bump — all server-side so every client sees the same thing */
  private updateCombat(now: number, dt: number, lim: number) {
    const m = this.match!;
    const racers = this.liveRacers();

    // (armed items never expire — Request #9: they are kept until fired)

    // ---- projectiles ----
    for (const pr of m.projectiles.values()) {
      if (pr.kind === 'rocket') {
        const target = pr.targetId ? this.players.get(pr.targetId) : undefined;
        if (target && target.finished) pr.targetId = null;
        if (pr.targetId && target) {
          const tz = this.zOf(target);
          const desired = Math.atan2(target.x - pr.x, -(tz - pr.z));
          let diff = desired - pr.heading;
          while (diff > Math.PI) diff -= Math.PI * 2;
          while (diff < -Math.PI) diff += Math.PI * 2;
          const maxTurn = ROCKET_TURN_RATE * dt;
          pr.heading += clamp(diff, -maxTurn, maxTurn);
        }
        pr.x += Math.sin(pr.heading) * ROCKET_SPEED * dt;
        pr.z -= Math.cos(pr.heading) * ROCKET_SPEED * dt;
        pr.x = clamp(pr.x, -m.halfWidth, m.halfWidth);
      }
      if (now >= pr.expiresAt) {
        m.projectiles.delete(pr.id);
        this.emitCombatRemove(pr.id, pr.x, pr.z, false, null);
        continue;
      }
      // collision with a duck (not the owner; eggs arm after EGG_ARM_MS so the owner never trips)
      for (const o of racers) {
        if (o.id === pr.ownerId && (pr.kind === 'rocket' || now < pr.armedAt)) continue;
        const oz = this.zOf(o);
        const r = pr.kind === 'rocket' ? ROCKET_HIT_RADIUS : EGG_RADIUS;
        if (Math.abs(oz - pr.z) > r || Math.abs(o.x - pr.x) > r) continue;
        if (Math.hypot(o.x - pr.x, oz - pr.z) > r) continue;
        const by = this.players.get(pr.ownerId);
        const blocked = by ? !this.applyCombatDebuff(o, pr.kind, now, by) : false; // applyCombatDebuff → true = applied
        if (pr.kind === 'egg' && blocked) {
          // the shield pops the egg but the egg is gone either way
        }
        m.projectiles.delete(pr.id);
        this.emitCombatRemove(pr.id, pr.x, pr.z, true, o.id);
        this.io.to(this.matchRoom).emit('combat:hit', {
          kind: pr.kind,
          victimId: o.id,
          byId: pr.ownerId,
          x: pr.x,
          z: pr.z,
          blocked,
          push: 0,
        } satisfies CombatHitPayload);
        break;
      }
    }

    // ---- Đẩy Nhau: pairwise duck bumps (n ≤ 30 → ≤ 435 pairs per tick) ----
    for (let i = 0; i < racers.length; i++) {
      const a = racers[i];
      for (let j = i + 1; j < racers.length; j++) {
        const b = racers[j];
        const az = this.zOf(a);
        const bz = this.zOf(b);
        const dz = az - bz;
        const dx = b.x - a.x; // > 0 → b is to the right of a
        if (Math.abs(dz) > BUMP_RADIUS * 1.1 || Math.abs(dx) > BUMP_RADIUS * 2) continue;
        const dist = Math.hypot(dx, dz);
        if (dist > BUMP_RADIUS * 2) continue;
        // separate: push both apart a little (bots directly, humans via bump:hit impulses)
        const dir = dx >= 0 ? 1 : -1; // a → b direction
        const overlap = BUMP_RADIUS * 2 - dist;
        const sep = Math.min(BUMP_SEPARATION * dt + overlap * 0.5, 0.6);
        const key = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
        const immuneUntil = Math.max(a.bumpImmuneUntil.get(key) ?? 0, b.bumpImmuneUntil.get(key) ?? 0);
        if (immuneUntil > now) continue;
        a.bumpImmuneUntil.set(key, now + BUMP_IMMUNITY_MS);
        b.bumpImmuneUntil.set(key, now + BUMP_IMMUNITY_MS);
        if (a.bot) a.x = clamp(a.x - dir * sep, -lim, lim);
        if (b.bot) b.x = clamp(b.x + dir * sep, -lim, lim);
        // who rams whom: the faster (and boosted) duck is the rammer
        const aBoost = a.fx !== null && a.fx.until > now && (a.fx.kind === 'turbo' || a.fx.kind === 'siphon');
        const bBoost = b.fx !== null && b.fx.until > now && (b.fx.kind === 'turbo' || b.fx.kind === 'siphon');
        const rammer = aBoost && !bBoost ? a : bBoost && !aBoost ? b : a.speed >= b.speed ? a : b;
        const heavy = rammer === a ? aBoost : bBoost;
        this.io.to(this.matchRoom).emit('bump:hit', {
          aId: a.id,
          bId: b.id,
          x: (a.x + b.x) / 2,
          z: (az + bz) / 2,
          dir,
          heavy,
          rammerId: rammer.id,
        } satisfies BumpHitPayload);
      }
    }
  }

  /** Test hook (TEST_HOOKS=1 only): arm a combat item / drop an egg for a player, bypassing the card draw. */
  debugArm(playerId: string, kind: 'rocket' | 'sonic' | 'egg', now: number = Date.now()): boolean {
    const m = this.match;
    const p = this.players.get(playerId);
    if (!m || !p || this.status !== 'racing' || p.finished) return false;
    if (kind === 'egg') {
      this.dropEgg(p, now);
      return true;
    }
    p.weapon = kind;
    if (p.bot && p.bot) p.bot.fireAt = now + rand(1500, 6000);
    if (!p.isBot && p.socketId) {
      // same client path as a weapon card: effect:applied → store.applyEffect → armWeapon
      this.io.to(p.socketId).emit('effect:applied', { effect: { kind, durationMs: DURATIONS[kind] }, blocked: false });
    }
    return true;
  }

  /** Test hook (TEST_HOOKS=1 only): strip shield / weapon / fx / slow so combat checks are deterministic. */
  debugResetFighter(playerId: string): boolean {
    const p = this.players.get(playerId);
    if (!p || this.status !== 'racing') return false;
    p.shieldUntil = null;
    p.weapon = null;
    p.recoilUntil = 0;
    p.fx = null;
    p.slowUntil = 0;
    p.slowMult = 1;
    p.leak = false;
    if (p.bot) p.bot.rockStunUntil = 0;
    return true;
  }

  /** Test hook (TEST_HOOKS=1 only): push the first live bot over the line through the normal finish flow. */
  debugFinishBot(now: number = Date.now()): boolean {
    const m = this.match;
    if (!m || this.status !== 'racing') return false;
    const p = [...m.participants].map((id) => this.players.get(id)).find((q) => q && q.isBot && !q.finished);
    if (!p) return false;
    p.progress = 1;
    this.markFinished(p, now);
    if (this.allFinished()) this.endMatch('finish');
    return true;
  }

  private updateBot(p: Player, now: number, dt: number, lim: number) {
    const m = this.match!;
    const brain = p.bot!;
    const zPos = -p.progress * TRACK_LENGTH;

    // Steering: aim for the nearest gap of the next wave when one is close, otherwise wander.
    const wave = nextWave(m.layout, zPos, 34);
    if (wave) {
      if (brain.waveZ !== wave.z) {
        brain.waveZ = wave.z;
        const gap = nearestGap(wave, p.x);
        brain.gapX = gap.x;
        brain.bias = rand(-1, 1) * Math.max(0.2, gap.w / 2 - 1.1);
      }
      brain.targetX = brain.gapX + brain.bias;
    } else if (now >= brain.nextWanderAt) {
      brain.targetX = rand(-lim, lim);
      brain.nextWanderAt = now + rand(2500, 6000);
    }
    const tMatch = Math.max(0, (now - m.countdownEndsAt) / 1000);
    const zone = biomeIndexAtZ(zPos, TRACK_LENGTH);
    // Gió Tuyết (glacier gusts) makes the steering slippery for bots too
    const wind = windAt(zone, tMatch, m.seed);
    const dx = brain.targetX - p.x;
    const step = STEER_SPEED * 0.6 * dt * (wind.kind === 'snow' ? BLIZZARD_GRIP : 1);
    p.x = Math.abs(dx) <= step ? brain.targetX : p.x + Math.sign(dx) * step;

    // Hazards — always active (humans keep steering during quizzes, bots keep dodging too).
    // Moving logs are evaluated at the shared match-elapsed time so bots collide with the
    // exact same log positions the clients render. Airborne (ramp jump) ducks ignore them all.
    let mult = this.currentMult(p, now);
    // Cổng Dịch Chuyển grace: a duck that just warped ignores every obstacle / hazard for 1.2 s
    // (same as a ramp jump), so nobody ever lands on a rock / mine / meteor impact.
    const airborne = brain.jumpUntil > now || p.portalGraceUntil > now;
    const near = airborne ? { logs: [], zones: [], rocks: [], whirls: [], pads: [], mines: [], paddles: [], ices: [], ramps: [] } : queryObstacles(m.layout, zPos, p.x, 6, tMatch);

    // ---- Cổng Dịch Chuyển: bots take the gates like everyone else (no dodging AI) ----
    if (p.portalGraceUntil <= now && now >= p.portalCooldownUntil) {
      for (const site of m.portals) {
        if (site.z - zPos > 30 || site.z - zPos < -30) continue;
        if (portalPhaseAt(site, tMatch).stage !== 'active') continue;
        if (Math.hypot(p.x - site.x, zPos - site.z) > PORTAL_RADIUS) continue;
        this.teleportThroughPortal(p, site.id, now, { x: p.x, progress: p.progress, speed: p.speed });
        return; // position changed under us — resume next tick from the new spot
      }
    }
    let shielded = p.shieldUntil !== null && p.shieldUntil > now;
    // Thủy Lôi Gai — spiked mines: explosion, 1.5 s stun + knockback (shield absorbs)
    for (const mine of near.mines) {
      if (now - (brain.hitMine[mine.id] ?? -1e9) < ROCK_HIT_COOLDOWN_MS) continue;
      brain.hitMine[mine.id] = now;
      if (shielded) {
        p.shieldUntil = null;
        shielded = false;
        continue;
      }
      brain.rockStunUntil = now + MINE_STUN_MS;
      p.progress = Math.max(0, p.progress - MINE_KNOCKBACK_M / TRACK_LENGTH);
    }
    for (const log of near.logs) {
      if (now - (brain.hitLog[log.id] ?? -1e9) < OBSTACLE_COOLDOWN_MS) continue;
      brain.hitLog[log.id] = now;
      if (shielded) {
        p.shieldUntil = null;
        shielded = false;
        continue;
      }
      brain.stumbleUntil = now + LOG_STUMBLE_MS;
      p.progress = Math.max(0, p.progress - LOG_KNOCKBACK_M / TRACK_LENGTH);
    }
    if (brain.stumbleUntil > now) mult *= LOG_SPEED_MULT;
    // Bèo Tây = soft −30 % zone; solid rocks = hard 1.5 s stun "Bị Choáng" (shield absorbs it)
    if (near.zones.some((o) => o.kind === 'lily') && !shielded) mult *= ZONE_SPEED_MULT;
    // Guồng Nước — rotating paddle bars hit like logs (stumble + knockback, shield absorbs)
    for (const bar of near.paddles) {
      if (now - (brain.hitLog[bar.id] ?? -1e9) < OBSTACLE_COOLDOWN_MS) continue;
      brain.hitLog[bar.id] = now;
      if (shielded) {
        p.shieldUntil = null;
        shielded = false;
        continue;
      }
      brain.stumbleUntil = now + LOG_STUMBLE_MS;
      p.progress = Math.max(0, p.progress - LOG_KNOCKBACK_M / TRACK_LENGTH);
    }
    for (const rock of near.rocks) {
      if (now - (brain.hitRock[rock.id] ?? -1e9) < ROCK_HIT_COOLDOWN_MS) continue;
      brain.hitRock[rock.id] = now;
      if (shielded) {
        p.shieldUntil = null;
        shielded = false;
        continue;
      }
      brain.rockStunUntil = now + ROCK_STUN_MS;
      p.progress = Math.max(0, p.progress - ROCK_KNOCKBACK_M / TRACK_LENGTH);
    }
    if (brain.rockStunUntil > now) mult = 0;
    // Mưa Thiên Thạch (caldera): deterministic impact sites — lethal only inside the circle at impact
    for (const site of m.meteors) {
      if (Math.abs(site.z - zPos) > 6) continue;
      if (now - (brain.hitMeteor[site.id] ?? -1e9) < OBSTACLE_COOLDOWN_MS) continue;
      if (!meteorHits(site, p.x, zPos, tMatch, METEOR_RADIUS)) continue;
      brain.hitMeteor[site.id] = now;
      if (shielded) {
        p.shieldUntil = null;
        shielded = false;
        continue;
      }
      brain.rockStunUntil = now + METEOR_STUN_MS;
      p.progress = Math.max(0, p.progress - METEOR_KNOCKBACK_M / TRACK_LENGTH);
    }
    // Xoáy Nước — suction zone 2.5 × r, up to 80 % of the steering speed at the core.
    let pulled = wind.push; // Bão Cát / Gió Tuyết: steady lateral crosswind during a gust
    for (const w of queryWhirlPulls(m.layout, zPos, p.x)) {
      pulled += whirlPull(w, p.x, zPos, WHIRL_PUSH);
      mult *= WHIRL_SPEED_MULT;
      const dist = Math.hypot(p.x - w.x, zPos - w.z);
      if (dist < w.r && now - (brain.hitWhirl[w.id] ?? -1e9) >= OBSTACLE_COOLDOWN_MS) {
        brain.hitWhirl[w.id] = now;
        if (shielded) {
          p.shieldUntil = null;
          shielded = false;
        } else {
          // spun around, shoved off-centre and slowed
          const away = p.x >= w.x ? 1 : -1;
          p.x += away * WHIRL_CORE_SHOVE_M * 0.6 + w.dir * WHIRL_CORE_SHOVE_M * 0.4;
          brain.whirlSlowUntil = now + WHIRL_CORE_SLOW_MS;
        }
      }
    }
    p.x += pulled * dt;
    if (brain.whirlSlowUntil > now) mult *= WHIRL_CORE_SLOW_MULT;
    for (const pad of near.pads) {
      if (now - (brain.hitPad[pad.id] ?? -1e9) < OBSTACLE_COOLDOWN_MS) continue;
      brain.hitPad[pad.id] = now;
      brain.padUntil = now + PAD_DURATION_MS;
    }
    if (brain.padUntil > now) mult *= PAD_SPEED_MULT;
    // Vệt Băng Tăng Tốc (glacier): +45 % for 1.5 s
    for (const ice of near.ices) {
      if (now - (brain.hitPad[ice.id] ?? -1e9) < OBSTACLE_COOLDOWN_MS) continue;
      brain.hitPad[ice.id] = now;
      brain.iceUntil = now + ICE_DURATION_MS;
    }
    if (brain.iceUntil > now) mult *= ICE_SPEED_MULT;
    // Cầu Sóng Nhảy Vọt: launch — the next 1.2 s skip every obstacle below
    for (const ramp of near.ramps) {
      if (now - (brain.hitPad[ramp.id] ?? -1e9) < OBSTACLE_COOLDOWN_MS) continue;
      brain.hitPad[ramp.id] = now;
      brain.jumpUntil = now + JUMP_MS;
    }
    p.x = clamp(p.x, -lim, lim);

    p.speed = BASE_SPEED * mult;
    p.progress = Math.min(1, p.progress + (p.speed * dt) / TRACK_LENGTH);

    // bots fire an armed Tên Lửa Nước / Súng Sóng Âm once someone is in range (or after a while)
    if (p.weapon && now >= brain.fireAt) {
      if (p.weapon === 'rocket') {
        const target = this.pickRocketTarget(p);
        if (target) this.handleFire(p.id, 'rocket');
        else if (now - brain.fireAt > 6000) this.handleFire(p.id, 'rocket'); // fire anyway
      } else {
        const someone = this.liveRacers().some((o) => {
          if (o.id === p.id) return false;
          const dzM = this.zOf(p) - this.zOf(o);
          return dzM > 0 && dzM <= SONIC_RANGE_M;
        });
        if (someone || now - brain.fireAt > 6000) this.handleFire(p.id, 'sonic');
      }
    }

    if (m.quiz && brain.answerAt && now >= brain.answerAt && !m.quiz.answered.has(p.id)) {
      const q = m.quiz.q;
      const wrong = q.options.map((_, i) => i).filter((i) => i !== q.correctIndex);
      const idx = brain.willBeCorrect ? q.correctIndex : pick(wrong);
      this.resolveAnswer(p, idx, now);
    }
  }

  // ------------------------------------------------------------------- quiz
  private nextQuestion(m: MatchState): Question {
    if (m.orderPos >= m.order.length) {
      m.order = shuffle(this.questions.map((_, i) => i));
      m.orderPos = 0;
      if (this.questions.length > 1 && m.order[0] === m.lastIndex) {
        [m.order[0], m.order[1]] = [m.order[1], m.order[0]];
      }
    }
    const idx = m.order[m.orderPos++];
    m.lastIndex = idx;
    return this.questions[idx];
  }

  private startQuiz(now: number) {
    const m = this.match!;
    // Rò Rỉ lasts "until the next quiz" — it ends now (the client clears its own timer on quiz:question)
    for (const id of m.participants) {
      const p = this.players.get(id);
      if (p && p.leak) {
        p.leak = false;
        if (!p.isBot && p.socketId) {
          this.io.to(p.socketId).emit('effect:applied', {
            effect: { kind: 'leak', durationMs: 0 },
            blocked: false,
            sourceNickname: null,
          });
        }
      }
    }
    const q = this.nextQuestion(m);
    m.quizCount += 1;
    m.quiz = { q, number: m.quizCount, endsAt: now + QUIZ_WINDOW_MS, answered: new Map() };
    for (const id of m.participants) {
      const p = this.players.get(id);
      if (!p || p.finished) continue; // finished racers are spectators: no quiz
      if (p.bot) {
        p.bot.answerAt = now + rand(1200, 7500);
        p.bot.willBeCorrect = Math.random() < p.bot.accuracy;
      }
    }
    // Request #14: delivered to the racers' sockets only — spectators in the match room never see a popup
    // (finished humans are still excluded via the client, which ignores quiz:question once finished)
    const payload = this.currentQuizPayload(now);
    for (const id of m.participants) {
      const p = this.players.get(id);
      if (p && !p.isBot && p.socketId && p.connected && !p.isSpectator) this.io.to(p.socketId).emit('quiz:question', payload);
    }
  }

  private endQuiz(now: number) {
    const m = this.match!;
    const quiz = m.quiz!;
    const nextQuizAt = now + QUIZ_EVERY_MS;
    // bots still "thinking" when the question closes answer right away with their planned result (the earlier
    // close of Request #11b must not turn them into timeouts)
    for (const id of m.participants) {
      const p = this.players.get(id);
      if (!p || !p.isBot || p.finished || !p.bot || quiz.answered.has(id)) continue;
      const idx = p.bot.willBeCorrect ? quiz.q.correctIndex : pick(quiz.q.options.map((_, i) => i).filter((i) => i !== quiz.q.correctIndex));
      quiz.answered.set(id, idx);
      p.stats.total += 1;
      if (idx === quiz.q.correctIndex) p.stats.correct += 1;
      this.offerCards(p, idx === quiz.q.correctIndex, now);
    }
    m.quiz = null;
    for (const id of m.participants) {
      const p = this.players.get(id);
      if (!p || p.finished || quiz.answered.has(p.id)) continue;
      p.stats.total += 1;
      const pickId = this.offerCards(p, false, now);
      if (!p.isBot && p.socketId) {
        const result: QuizResultPayload = {
          questionId: quiz.q.id,
          correct: false,
          correctIndex: quiz.q.correctIndex,
          selectedIndex: null,
          timeout: true,
          cards: p.cardOffer?.pool ?? [],
          pickId,
          nextQuizAt,
        };
        this.io.to(p.socketId).emit('quiz:result', result);
      }
    }
    m.nextQuizAt = nextQuizAt;
    this.io.to(this.matchRoom).emit('quiz:ended', {
      questionId: quiz.q.id,
      correctIndex: quiz.q.correctIndex,
      answeredCount: quiz.answered.size,
      totalCount: m.participants.size,
      nextQuizAt: m.nextQuizAt,
      serverNow: now,
    });
  }

  private resolveAnswer(p: Player, index: number, now: number) {
    const m = this.match!;
    const quiz = m.quiz!;
    quiz.answered.set(p.id, index);
    const correct = index === quiz.q.correctIndex;
    p.stats.total += 1;
    if (correct) p.stats.correct += 1;

    const pickId = this.offerCards(p, correct, now);
    if (!p.isBot && p.socketId) {
      const result: QuizResultPayload = {
        questionId: quiz.q.id,
        correct,
        correctIndex: quiz.q.correctIndex,
        selectedIndex: index,
        timeout: false,
        cards: p.cardOffer?.pool ?? [],
        pickId,
        // earliest-latest estimate: the window bound shrinks to "last card picked + interval" once everyone is done
        nextQuizAt: quiz.endsAt + QUIZ_EVERY_MS,
      };
      this.io.to(p.socketId).emit('quiz:result', result);
    }

    // Request #11b: close as soon as every connected human has answered and picked a card (see maybeCloseQuiz).
    this.maybeCloseQuiz(now);
  }

  // ------------------------------------------------------- mystery cards
  /** Offers the 3 face-down cards. Bots pick instantly; humans get a pending offer. */
  private offerCards(p: Player, correct: boolean, now: number): number {
    const pickId = ++this.pickSeq;
    const pool = this.drawCards(correct);
    if (p.isBot) {
      const kind = pick(pool);
      this.applyCard(p, kind, pickId, now, false);
      // bots fire an armed item a moment later (see updateBot) — nothing else to do here
      return pickId;
    }
    this.clearOfferTimer(p);
    p.cardOffer = { pickId, pool, correct };
    const timer = setTimeout(() => this.resolveOfferFallback(p.id, pickId), CARD_FALLBACK_MS);
    timer.unref?.();
    p.offerTimer = timer;
    return pickId;
  }

  /** 3 face-down cards out of the 5-card pool; Thả Trứng Gai replaces one buff 20 % of the time */
  private drawCards(correct: boolean): EffectKind[] {
    const base = correct ? [...BUFF_CARDS] : [...DEBUFF_CARDS];
    if (correct && Math.random() < 0.2) {
      // swap a random non-shield buff for the egg so the shield stays reachable
      const idx = base.findIndex((k) => k !== 'shield');
      base[idx] = EGG_CARD;
    }
    return shuffle(base).slice(0, 3);
  }

  /** Client never picked (disconnect / stalled tab) → apply a random card */
  private resolveOfferFallback(playerId: string, pickId: number) {
    const p = this.players.get(playerId);
    const offer = p?.cardOffer;
    if (!p || !offer || offer.pickId !== pickId) return;
    p.cardOffer = null;
    p.offerTimer = null;
    if (this.status !== 'racing' || !this.match) return;
    const now = Date.now();
    this.applyCard(p, pick(offer.pool), pickId, now, true);
    this.maybeCloseQuiz(now);
  }

  /**
   * Request #11b — the question closes (and the QUIZ_INTERVAL_MS countdown to the next one starts) as soon as
   * every CONNECTED human still racing has answered AND resolved the card offer (picked, auto-picked after
   * CARD_PICK_MS, or the server fallback) — i.e. right after the last card is chosen, never gated by a
   * buff/debuff duration. Disconnected humans and finished racers don't hold it open; the QUIZ_WINDOW_MS answer
   * window stays the hard bound for anyone still reading.
   */
  private maybeCloseQuiz(now: number) {
    const m = this.match;
    const quiz = m?.quiz;
    if (!m || !quiz) return;
    const waiting = [...m.participants].some((id) => {
      const p = this.players.get(id);
      if (!p || p.isBot || p.finished || !p.connected) return false;
      return !quiz.answered.has(id) || p.cardOffer !== null;
    });
    if (!waiting) quiz.endsAt = Math.min(quiz.endsAt, now);
  }

  private applyCard(p: Player, kind: EffectKind, pickId: number, now: number, auto: boolean) {
    let targetNickname: string | null = null;
    let effect: AppliedEffect;
    if (kind === 'siphon') {
      const target = this.pickSiphonTarget(p);
      if (target) {
        targetNickname = target.nickname;
        this.applyFx(target, 'siphoned', DURATIONS.siphoned, now, { by: p.id });
        if (!target.isBot && target.socketId) {
          this.io.to(target.socketId).emit('effect:applied', {
            effect: { kind: 'siphoned', durationMs: DURATIONS.siphoned, by: p.id },
            blocked: false,
            sourceNickname: p.nickname,
          });
        }
      }
      effect = { kind: 'siphon', durationMs: DURATIONS.siphon, from: target?.id ?? null };
    } else if (kind === 'rocket' || kind === 'sonic') {
      // arm the item (one shot, fired with Space, kept until fired); a previously armed item is replaced
      p.weapon = kind;
      effect = { kind, durationMs: 0 };
      if (p.bot && p.bot) p.bot.fireAt = now + rand(1500, 6000);
      if (!p.isBot && p.socketId) {
        this.io.to(p.socketId).emit('cards:applied', { pickId, effect, blocked: false, targetNickname: null, auto });
      }
      return;
    } else if (kind === 'egg') {
      this.dropEgg(p, now);
      effect = { kind, durationMs: EGG_LIFETIME_MS };
      if (!p.isBot && p.socketId) {
        this.io.to(p.socketId).emit('cards:applied', { pickId, effect, blocked: false, targetNickname: null, auto });
      }
      return;
    } else if (kind === 'leak') {
      // Rò Rỉ: tracked separately (until the next quiz), the fx payload only drives the HUD badge
      p.leak = true;
      effect = { kind, durationMs: DURATIONS.leak };
      if (!p.isBot && p.socketId) {
        this.io.to(p.socketId).emit('cards:applied', { pickId, effect, blocked: false, targetNickname: null, auto });
      }
      return;
    } else {
      effect = { kind, durationMs: DURATIONS[kind] };
    }
    const blocked = !this.applyFx(p, effect.kind, effect.durationMs, now, {
      from: effect.from ?? null,
      by: effect.by ?? null,
      notify: false,
    });
    if (!p.isBot && p.socketId) {
      const payload: CardsAppliedPayload = { pickId, effect, blocked, targetNickname, auto };
      this.io.to(p.socketId).emit('cards:applied', payload);
    }
  }

  /** "Steals 25% speed from the current 1st-place duck (or nearest duck ahead)" */
  private pickSiphonTarget(p: Player): Player | null {
    const m = this.match!;
    let best: Player | null = null;
    for (const id of m.participants) {
      const o = this.players.get(id);
      if (!o || o.id === p.id || o.finished) continue;
      if (o.progress <= p.progress) continue;
      if (!best || o.progress > best.progress) best = o;
    }
    return best;
  }

  /** Returns false when a shield absorbed the debuff */
  private applyFx(
    p: Player,
    kind: EffectKind,
    durationMs: number,
    now: number,
    extra: { from?: string | null; by?: string | null; notify?: boolean } = {},
  ): boolean {
    const isDebuff = kind === 'stun' || kind === 'slow' || kind === 'wobble' || kind === 'siphoned' || kind === 'leak' || kind === 'mud';
    if (isDebuff && p.shieldUntil !== null && p.shieldUntil > now) {
      p.shieldUntil = null;
      if (extra.notify !== false && !p.isBot && p.socketId) {
        const sourceNickname = extra.by ? this.players.get(extra.by)?.nickname ?? null : null;
        this.io.to(p.socketId).emit('effect:applied', {
          effect: { kind, durationMs, by: extra.by ?? null },
          blocked: true,
          sourceNickname,
        });
      }
      return false;
    }
    if (kind === 'shield') {
      p.shieldUntil = now + durationMs;
      return true;
    }
    p.fx = { kind, until: now + durationMs, from: extra.from ?? null, by: extra.by ?? null };
    return true;
  }

  // ----------------------------------------------------------------- results
  private markFinished(p: Player, now: number) {
    const m = this.match!;
    p.finished = true;
    p.progress = 1;
    m.finishCount += 1;
    p.place = m.finishCount; // locked in immediately — later finishers can never overtake it
    p.finishMs = Math.max(0, now - m.racingStartedAt);
    // a finished racer gets no more cards / quizzes / collisions: drop any pending offer
    this.clearOfferTimer(p);
    p.cardOffer = null;
    let remaining = 0;
    for (const id of m.participants) {
      const q = this.players.get(id);
      if (q && !q.finished) remaining++;
    }
    this.io.to(this.matchRoom).emit('player:finished', {
      playerId: p.id,
      nickname: p.nickname,
      place: p.place,
      finishMs: p.finishMs,
      remaining,
    });
  }

  /** Final standings — Request #12: pure race order via the shared `compareRankings` (quiz score is display-only). */
  private buildRankings(): RankingEntry[] {
    const m = this.match!;
    const list: RankingEntry[] = [];
    const finishOrder = new Map<string, number>(); // id → crossing order (same-millisecond tie-break only)
    for (const id of m.participants) {
      const p = this.players.get(id);
      if (!p) continue;
      finishOrder.set(p.id, p.place);
      list.push({
        id: p.id,
        nickname: p.nickname,
        colorId: p.colorId,
        color: p.color,
        accessory: p.accessory,
        isBot: p.isBot,
        place: 0,
        progress: p.progress,
        distance: Math.round(p.progress * TRACK_LENGTH),
        correct: p.stats.correct,
        total: p.stats.total,
        accuracy: p.stats.total ? Math.round((p.stats.correct / p.stats.total) * 100) : 0,
        finished: p.finished,
        finishMs: p.finishMs,
      });
    }
    list.sort((a, b) => compareRankings(a, b, finishOrder.get(a.id) ?? 0, finishOrder.get(b.id) ?? 0));
    list.forEach((e, i) => (e.place = i + 1));
    return list;
  }

  private endMatch(reason: MatchEndReason) {
    if (this.status !== 'racing' || !this.match) return;
    this.status = 'finished';
    this.stopTimers();
    this.match.quiz = null;
    for (const p of this.players.values()) {
      this.clearOfferTimer(p);
      p.cardOffer = null;
    }
    const rankings = this.buildRankings();
    this.io.to(this.matchRoom).emit('match:end', {
      reason,
      rankings,
      winnerId: rankings[0]?.id ?? null,
      winnerNickname: rankings[0]?.nickname ?? null,
    });
    this.broadcastRoom();
  }

  private broadcastSnapshot() {
    const m = this.match;
    if (!m || this.status !== 'racing') return;
    const now = Date.now();
    const states: Record<string, PlayerState> = {};
    for (const id of m.participants) {
      const p = this.players.get(id);
      if (!p) continue;
      let fx: PlayerState['fx'] = null;
      if (p.fx) {
        if (p.fx.until > now) {
          fx = { kind: p.fx.kind, rem: Math.max(0, p.fx.until - now), from: p.fx.from ?? null, by: p.fx.by ?? null };
        } else {
          p.fx = null;
        }
      }
      let shield: number | null = null;
      if (p.shieldUntil !== null) {
        if (p.shieldUntil > now) shield = Math.max(0, p.shieldUntil - now);
        else p.shieldUntil = null;
      }
      states[id] = {
        x: r2(p.x),
        progress: r4(p.progress),
        speed: r2(p.speed),
        fx,
        shield,
        weapon: p.weapon,
        slow: p.slowUntil > now ? { rem: p.slowUntil - now, mult: p.slowMult } : null,
        // Request #14: a disconnected human keeps its last spot; spectators use the flag to move on
        ...(p.isBot || p.connected ? {} : { offline: true }),
      };
    }
    const payload: SnapshotPayload = { t: now, states };
    this.io.to(this.matchRoom).emit('players:states', payload);
  }
}

// ------------------------------------------------------------------- manager
export class RoomManager {
  rooms = new Map<string, Room>();
  private socketRooms = new Map<string, string>();

  constructor(
    private readonly io: Server,
    public readonly defaultQuestions: Question[],
  ) {}

  create(): Room {
    let code = '';
    do {
      code = String(1000 + Math.floor(Math.random() * 9000));
    } while (this.rooms.has(code));
    const room = new Room(this.io, code, this.defaultQuestions, (r) => this.destroy(r));
    this.rooms.set(code, room);
    return room;
  }

  get(code: string): Room | undefined {
    return this.rooms.get(String(code ?? '').trim());
  }

  bind(socketId: string, room: Room) {
    this.socketRooms.set(socketId, room.code);
  }

  unbind(socketId: string) {
    this.socketRooms.delete(socketId);
  }

  handleDisconnect(socketId: string) {
    const code = this.socketRooms.get(socketId);
    if (!code) return;
    this.socketRooms.delete(socketId);
    this.rooms.get(code)?.markDisconnected(socketId);
  }

  destroy(room: Room) {
    room.teardown();
    this.rooms.delete(room.code);
    this.io.socketsLeave(room.code);
    this.io.socketsLeave(room.matchRoom);
  }

  destroyAll() {
    for (const room of this.rooms.values()) room.teardown();
    this.rooms.clear();
  }
}
