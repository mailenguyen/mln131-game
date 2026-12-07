// Shared protocol types used by BOTH the Socket.io server and the React client.

export type EffectKind =
  | 'turbo'
  | 'siphon'
  | 'shield'
  | 'stun'
  | 'slow'
  | 'wobble'
  | 'siphoned'
  // ---- combat items (Request #8) ----
  | 'rocket' // Tên Lửa Nước: one shot, Space fires a homing rocket (stun 1.2 s + slow)
  | 'sonic' // Súng Sóng Âm: one shot, Space blasts a forward shockwave (push + slow)
  | 'egg' // Thả Trứng Gai: dropped behind on pick, stuns the first duck that touches it
  | 'leak' // Rò Rỉ: −20 % until the next quiz
  | 'mud' // Mù Đường: muddy splatters over the screen for 4 s (visual only, blobs can be wiped by hand)
  | 'recoil'; // Súng Sóng Âm recoil: the shooter gets +25 % for 1.2 s (never a card)
export type WeaponKind = 'rocket' | 'sonic';
export type AccessoryId = 'none' | 'cap' | 'glasses' | 'crown';
export type RoomStatus = 'lobby' | 'racing' | 'finished';
export type MatchEndReason = 'finish' | 'timeout' | 'forceEnd'; // 'finish' = every racer crossed the line; 'forceEnd' = host ended it early (Request #14)

/** Question bank schema — see shared/questions.json */
export interface Question {
  id: number;
  question: string;
  options: string[];
  correctIndex: number;
}

/** Per-player effect as broadcast in snapshots (rem = milliseconds remaining) */
export interface FxState {
  kind: EffectKind;
  rem: number;
  from?: string | null;
  by?: string | null;
}

export interface PlayerState {
  x: number;
  progress: number; // 0..1 along the track
  speed: number; // m/s
  fx: FxState | null;
  shield: number | null; // ms remaining of shield
  /** armed, unfired combat item (shown as a small badge on the remote duck) */
  weapon: WeaponKind | null;
  /** combat slow (rocket / sonic) that may run alongside a stun */
  slow: { rem: number; mult: number } | null;
  /** Request #14: the human behind this duck is disconnected (within the reconnect grace) — spectators skip it */
  offline?: boolean;
}

export interface PlayerInfo {
  id: string;
  nickname: string;
  colorId: string;
  color: string;
  accessory: AccessoryId;
  isBot: boolean;
  isHost: boolean;
  /** Request #14: watches the match without a duck (the room creator is a spectator by default) */
  isSpectator: boolean;
}

export interface RoomState {
  code: string;
  hostId: string;
  status: RoomStatus;
  players: PlayerInfo[];
  questionsCount: number;
  customQuestions: boolean;
  maxPlayers: number;
  minPlayers: number;
}

export interface RoomUpdatePayload {
  room: RoomState;
  /** Only sent to the host */
  questions?: Question[];
}

export interface ProfilePayload {
  nickname: string;
  colorId: string;
  color: string;
  accessory: AccessoryId;
}

/** Environmental hazard state around the local duck (derived every frame from the shared clock + seed) */
export interface EnvState {
  /** 'sand' = Bão Cát (desert crosswind), 'snow' = Gió Tuyết (blizzard drift), null = calm */
  wind: 'sand' | 'snow' | null;
  /** +1 pushes right, −1 pushes left */
  windDir: 1 | -1 | 0;
  /** 0..1 gust strength (ramps in/out) */
  windStrength: number;
  /** a meteor is warning/impacting within range ahead of the duck */
  meteor: boolean;
}

// ---- Track layout (deterministic, generated from the room/match seed) -------
export type ObstacleKind = 'log' | 'rock' | 'lily' | 'whirl' | 'pad' | 'mine' | 'paddle' | 'ice' | 'ramp';

export interface Obstacle {
  id: number;
  kind: ObstacleKind;
  x: number;
  z: number;
  /** box half-extents are w/2 (x) and d/2 (z) for logs & pads */
  w: number;
  d: number;
  /** circle radius for rocks, lily pads and whirlpools */
  r: number;
  /** whirlpool spin direction (-1 | 1) */
  dir: number;
  phase: number;
  /**
   * Moving logs ("Khúc Gỗ Trôi Di Chuyển"): the log patrols horizontally around `x` with
   * `x(t) = x + sin(matchElapsedSeconds * speed + phase) * range`. Pure function of the
   * shared match clock + seed, so every client and the server agree without network sync.
   */
  moving?: boolean;
  speed?: number; // rad/s
  range?: number; // metres
  /**
   * 'mine' (Thủy Lôi Gai): circle (r) that may patrol like a moving log (moving/speed/range).
   * 'paddle' (Guồng Nước): a wooden bar of total length `w` rotating around the pivot (x, z) in the
   *   water plane; angle(t) = t · speed · dir + phase (see paddleAngle). Never leaves x ± w/2.
   * 'ice' (Vệt Băng Tăng Tốc) / 'ramp' (Cầu Sóng Nhảy Vọt): boxes like pads (w × d), boosts not hazards.
   * `dir` on a log marks a crossing pair (Khúc Gỗ Trôi Chéo) for styling; the motion itself is pure math.
   */
}

/** Horizontal centre of an obstacle at match-elapsed time `t` (seconds since the countdown ended) */
export function obstacleX(o: Obstacle, t: number): number {
  if (!o.moving) return o.x;
  return o.x + Math.sin(t * (o.speed ?? 0) + o.phase) * (o.range ?? 0);
}

/** Lateral velocity (m/s, sign = direction) of a moving log at match-elapsed time `t` */
export function obstacleVX(o: Obstacle, t: number): number {
  if (!o.moving) return 0;
  return Math.cos(t * (o.speed ?? 0) + o.phase) * (o.speed ?? 0) * (o.range ?? 0);
}

/** Angle (radians, in the xz water plane) of a rotating paddle bar at match-elapsed time `t` */
export function paddleAngle(o: Obstacle, t: number): number {
  return t * (o.speed ?? 0) * (o.dir === 0 ? 1 : o.dir) + o.phase;
}

/** Seconds of racing elapsed at local time `nowMs` (performance.now()-based countdownEndsAt) */
export function matchElapsedSeconds(nowMs: number, countdownEndsAt: number): number {
  return Math.max(0, (nowMs - countdownEndsAt) / 1000);
}

/** A free lane through a wave — always ≥ 3.4 m wide */
export interface Gap {
  x: number; // centre
  w: number; // width
}

/** One obstacle "wave" — wide rivers get several gaps so there are always multiple clear lanes */
export interface Wave {
  z: number;
  gaps: Gap[]; // sorted by x
}

export interface TrackLayout {
  seed: number;
  halfWidth: number;
  length: number;
  obstacles: Obstacle[]; // sorted by z descending (start → finish)
  waves: Wave[];
}

export interface MatchPlayer {
  id: string;
  nickname: string;
  colorId: string;
  color: string;
  accessory: AccessoryId;
  isBot: boolean;
  lane: number;
  x0: number;
}

export interface MatchStartPayload {
  matchId: string;
  serverNow: number;
  countdownEndsAt: number;
  endsAt: number;
  firstQuizAt: number;
  trackLength: number;
  halfWidth: number;
  /** seed for shared/obstacles.generateLayout — identical layout for everyone */
  seed: number;
  players: MatchPlayer[];
  /** Only present when a player reconnects mid-match */
  resume?: { x: number; progress: number } | null;
}

export interface SnapshotPayload {
  t: number;
  states: Record<string, PlayerState>;
}

export interface ClientStatePayload {
  x: number;
  progress: number;
  speed: number;
  /**
   * Request #10: the local duck just swam into an active Cổng Dịch Chuyển (site id) — the server
   * re-evaluates the shared outcome roll, authorises the (possibly backward) jump and everyone
   * receives `portal:teleport`. The position in THIS packet is the pre-teleport position.
   */
  portal?: number;
}

export type PortalOutcomeKind = 'forward' | 'lateral' | 'back';

/** Server → all: a duck went through a portal and now sits at (x, z) */
export interface PortalTeleportPayload {
  playerId: string;
  nickname: string;
  siteId: number;
  kind: PortalOutcomeKind;
  /** metres the duck was moved along the track (> 0 forward, < 0 backward), after the fairness clamps */
  dz: number;
  x: number;
  z: number;
  /** 0..1 destination progress */
  progress: number;
  fromX: number;
  fromZ: number;
  /** match-elapsed seconds */
  t: number;
}

export interface QuizQuestionPayload {
  questionId: number;
  index: number; // 1-based quiz number within the match
  question: string;
  options: string[];
  endsAt: number; // server time (ms)
  durationMs: number;
  serverNow: number;
}

export interface AppliedEffect {
  kind: EffectKind;
  durationMs: number;
  from?: string | null; // for "siphon": the duck we drain from
  by?: string | null; // for "siphoned": the duck that drained us
}

/** Sent to a player as soon as they answer (or when the window expires for them).
 *  The modal closes immediately; `cards` is the shuffled pool to pick from. */
export interface QuizResultPayload {
  questionId: number;
  correct: boolean;
  correctIndex: number;
  selectedIndex: number | null;
  timeout: boolean;
  cards: EffectKind[]; // 3 face-down cards (buffs if correct, debuffs otherwise)
  pickId: number;
  /** Server time (ms) of the next question — Request #11b: the countdown to it starts once the last card is picked */
  nextQuizAt: number;
}

export interface CardsPickPayload {
  pickId: number;
  kind: EffectKind;
}

/** Server confirmation after a card is picked (or auto-picked on timeout) */
export interface CardsAppliedPayload {
  pickId: number;
  effect: AppliedEffect;
  blocked: boolean; // shield absorbed a debuff
  targetNickname: string | null; // siphon victim
  auto: boolean; // server picked because the client never did
}

export interface QuizEndedPayload {
  questionId: number;
  correctIndex: number;
  answeredCount: number;
  totalCount: number;
  nextQuizAt: number; // server time
  serverNow: number;
}

export interface EffectAppliedPayload {
  effect: AppliedEffect;
  blocked: boolean;
  sourceNickname: string | null;
}

// ---- Combat (Request #8): server-authoritative projectiles & duck bumps ----------
/** Client → server: fire the armed item (Space / touch button). Ack {ok, id} or {ok:false,error}. */
export interface CombatFirePayload {
  kind: WeaponKind;
}

/** Server → all: a projectile / dropped egg now exists at (x, z) */
export interface CombatSpawnPayload {
  id: number;
  kind: WeaponKind | 'egg';
  ownerId: string;
  x: number;
  z: number;
  /** rocket only: the duck it homes on (ahead in the cone, or the closest pursuer behind when nobody is ahead) */
  targetId: string | null;
  /** rocket only: initial heading in the xz plane, 0 = straight ahead (−z), ±π = backward */
  heading?: number;
  /** match-elapsed seconds at spawn (lets every client animate deterministically) */
  t: number;
}

/** Server → all: the projectile left the scene (hit something or expired) */
export interface CombatRemovePayload {
  id: number;
  /** where it ended (hit position / expiry position) — used for the splash burst */
  x: number;
  z: number;
  hit: boolean;
  victimId: string | null;
}

/** Server → victim (+ all, for FX): a duck was hit by a rocket / sonic wave / thorny egg */
export interface CombatHitPayload {
  kind: WeaponKind | 'egg';
  victimId: string;
  byId: string | null;
  x: number;
  z: number;
  blocked: boolean; // Khiên Lông Vàng absorbed it
  /** sonic only: lateral shove (m/s, sign = toward that bank) applied to the victim */
  push: number;
}

/** Server → all: two ducks bumped (both clients render sparks + the BUMP! label) */
export interface BumpHitPayload {
  aId: string;
  bId: string;
  x: number;
  z: number;
  /** +1 → a pushed b toward +x, −1 → toward −x */
  dir: number;
  /** a duck under Tăng Tốc / Cướp Tốc Độ rammed the other one → stronger knock */
  heavy: boolean;
  /** which duck was the faster one (gets a slight recoil, the other the knock) */
  rammerId: string | null;
}

/** Server → the local player: Rò Rỉ ends when the next quiz starts (also sent via effect) */
export interface QuizQuestionPayloadExtra {
  leakCleared: boolean;
}

export interface PlayerFinishedPayload {
  playerId: string;
  nickname: string;
  place: number;
  /** racing time at the crossing, ms since the countdown ended */
  finishMs: number;
  /** how many racers (players + bots) still have to cross */
  remaining: number;
}

export interface RankingEntry {
  id: string;
  nickname: string;
  colorId: string;
  color: string;
  accessory: AccessoryId;
  isBot: boolean;
  place: number;
  progress: number;
  distance: number; // meters
  correct: number;
  total: number;
  accuracy: number; // percent
  finished: boolean;
  finishMs: number;
}

export interface MatchEndPayload {
  reason: MatchEndReason;
  rankings: RankingEntry[];
  winnerId: string | null;
  winnerNickname: string | null;
}

export interface Ack<T = unknown> {
  ok: boolean;
  error?: string;
  data?: T;
}

export type JoinResult = RoomUpdatePayload & { playerId: string };
