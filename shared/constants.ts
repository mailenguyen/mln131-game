import type { AccessoryId, EffectKind } from './types';

// ---- Match timing -----------------------------------------------------------
export const MATCH_DURATION_MS = 300_000; // hard 5-minute limit
export const COUNTDOWN_MS = 3_000; // 3-2-1 before racing starts
export const QUIZ_INTERVAL_MS = 7_000; // every 7s of ACTIVE racing a question pops (Request #10)
export const QUIZ_WINDOW_MS = 20_000; // 20s to answer (hard bound while someone is still reading)
// Request #11b: the question closes as soon as every connected human has picked a card → the countdown starts
// right after the last pick (was: 1.5 s after the last answer, whichever came first with the window above)
export const QUIZ_FLASH_MS = 350; // green/red flash when the modal closes
export const RECONNECT_GRACE_MS = 15_000;

// ---- Track & movement -------------------------------------------------------
export const TRACK_LENGTH = 1800; // meters from start to finish line (≈ 3 min at BASE_SPEED — Request #10)
export const BASE_SPEED = 10; // m/s steady swimming speed
export const STEER_SPEED = 8; // m/s lateral steering speed
export const MAX_PLAYERS = 30;
export const MIN_PLAYERS = 2;
export const MAX_QUESTIONS = 300;

/**
 * River width. The base formula (2.2 m per lane + margins, clamped 16–48 m) is multiplied by
 * RIVER_WIDTH_SCALE so even small rooms get a wide river (≥ 35 m, ~10–12 ducks side by side)
 * and 20–30 player rooms get a 105 m river with comfortable 3.5 m lanes.
 * Ducks never collide with each other — the width is for readability, not for blocking.
 */
export const RIVER_WIDTH_SCALE = 2.2;
export const riverHalfWidth = (lanes: number): number => {
  const base = Math.max(8, Math.min(24, 2.2 * lanes + 2));
  return Math.round(base * RIVER_WIDTH_SCALE * 100) / 100;
};

// ---- Chase camera (slightly higher / further back / wider so the whole river reads) ----
export const CAMERA = {
  fov: 70,
  back: 13, // metres behind the duck (grows a little with the river width)
  height: 7, // metres above the water
  lookAhead: 20, // metres in front of the duck the camera looks at
  turboFovKick: 22, // extra FOV degrees at +100% speed
} as const;

// ---- Self indicators & nametag decluttering (Request #11) -------------------
// The LOCAL duck has no overhead nametag at all: a golden waterline halo ring + a mini crown mark it.
export const SELF_MARKER = {
  halo: '#FACC15', // golden waterline ring (y = 0.03) with a forward chevron notch
  haloInner: 1.05,
  haloOuter: 1.32,
  crown: '#FACC15',
  crownScale: 0.72, // compact crown on top of the head — stays under the forward sightline
  rim: '#FACC15', // warm rim highlight on the local duck
} as const;
export const NAMETAG = {
  maxVisible: 6, // only the closest N opponents …
  range: 45, // … within this many metres AHEAD of the local duck get a tag (distant / behind = hidden)
  fadeStart: 12, // full strength up to here, then fade/shrink toward `range`
  minOpacity: 0.35,
  minScale: 0.75,
  centerHalfWidth: 2.6, // |Δx| below which an ahead-duck's tag sits over the centre lane …
  centerFadeOpacity: 0.18, // … and fades to this so the sightline stays clean
  leaders: 3, // top-N by progress win ties when more than `maxVisible` ducks are in range
} as const;

// ---- Rendering budget (Request #11) ------------------------------------------
/** Canvas device-pixel-ratio clamp: dpr={[1, MAX_DPR]} */
export const MAX_DPR = 1.5;
/**
 * Active window around the local duck (metres; behind = toward the camera, ahead = down the river).
 * Scenery, obstacles, portals, meteors, buoys and remote ducks outside it are neither updated nor drawn.
 */
export const RENDER_WINDOW = { behind: 25, ahead: 130 } as const;
/**
 * Strict global cap on simultaneously alive burst particles (explosions, sonic spray, meteors, portals, splashes).
 * Request #12: 100 → 36 (every burst emits ≤ FX_BURST_PARTICLES, so four simultaneous explosions fit).
 */
export const PARTICLE_CAP = 36;
/** Request #12: lightweight particles per explosion / burst (rocket, mine, meteor, sonic spray, egg, bump, portal) */
export const FX_BURST_PARTICLES = 8;
/** Request #12: pooled meshes — rockets in flight, rocket/mine shockwave rings, meteor kits, weather particles */
export const FX_POOL_ROCKETS = 4;
export const FX_POOL_RINGS = 4;
export const METEOR_MAX_ACTIVE = 4; // ≤ 4 meteors live anywhere on the track at the same instant (server + render agree)
export const WEATHER_PARTICLES = 25; // sand / snow / ember streaks around the duck, one pooled Points
/** Request #12: per-sound cooldown so simultaneous mine / rocket / bump events never stack audio node creation */
export const SFX_COOLDOWN_MS = 80;

// ---- Network tick rates -----------------------------------------------------
export const TICK_INTERVAL_MS = 50; // server simulation step
export const SNAPSHOT_INTERVAL_MS = 66; // ~15Hz state broadcast
export const STATE_INTERVAL_MS = 80; // client sends its own state ~12Hz

// ---- Effects ----------------------------------------------------------------
// ---- Combat items (Request #8 / #9) ----------------------------------------
// An armed Tên Lửa Nước / Súng Sóng Âm is kept until fired (no expiry) — picking another weapon card replaces it.
/** Tên Lửa Nước */
export const ROCKET_SPEED = 26; // m/s forward (fast — ducks swim 10)
export const ROCKET_TURN_RATE = 3.2; // rad/s homing
export const ROCKET_RANGE_M = 45; // targets the nearest duck this far ahead (inside the cone)
export const ROCKET_REAR_RANGE_M = 50; // nobody ahead → lock onto the closest pursuer this far behind
export const ROCKET_CONE_COS = Math.cos((45 * Math.PI) / 180); // 45° half-angle forward cone
export const ROCKET_HIT_RADIUS = 1.4;
export const ROCKET_STUN_MS = 1_200; // Bị Choáng
export const ROCKET_SLOW_MS = 2_000; // then −20 %
export const ROCKET_SLOW_MULT = 0.8;
/** Súng Sóng Âm */
export const SONIC_RANGE_M = 10; // full 360° radial shockwave (Request #9)
export const SONIC_PUSH = 5.5; // m/s shove outward from the shooter (toward the nearer bank), never through it
export const SONIC_SLOW_MS = 2_500;
export const SONIC_SLOW_MULT = 0.7; // −30 %
export const SONIC_WAVE_MS = 600; // visual: ripple expands over this long
/** propulsion recoil: the shooter gets a short forward burst, so the gun is never wasted while leading */
export const SONIC_RECOIL_MS = 1_200;
export const SONIC_RECOIL_MULT = 1.25; // +25 %
/** Thả Trứng Gai */
export const EGG_LIFETIME_MS = 25_000;
export const EGG_DROP_BACK_M = 2.6; // dropped this far behind the duck
export const EGG_RADIUS = 1.0;
export const EGG_STUN_MS = 1_500;
export const EGG_ARM_MS = 600; // the owner cannot trip on their own egg during this window
// ---- Đẩy Nhau: duck-to-duck bumping ------------------------------------------
export const BUMP_RADIUS = 1.5; // ducks: centre distance ≤ 2 × this → bump
export const BUMP_SEPARATION = 0.9; // m/s lateral separation while overlapping
export const BUMP_IMPULSE = 2.4; // m/s lateral recoil on a normal bump
export const BUMP_HEAVY_IMPULSE = 5.2; // m/s when the rammer has Tăng Tốc / Cước Tốc Độ
export const BUMP_IMMUNITY_MS = 800; // per pair: no re-trigger (anti ping-pong)
export const BUMP_DECAY = 6; // 1/s exponential decay of the recoil
export const BUMP_FX_MS = 700;
// ---- Explosive weapon FX (Request #10) — purely cosmetic tuning -----------------
/** Tên Lửa Nước: bigger glowing warhead, twin-spiral water-jet trail, muzzle flash + camera kick */
export const FX_ROCKET_WARHEAD_R = 0.42; // warhead radius (was a 0.22 capsule)
export const FX_ROCKET_TRAIL_N = 16; // droplets per spiral (×2 spirals) — Request #12: 44 → 16 (buffer rewritten per frame)
export const FX_ROCKET_TRAIL_LEN = 2.6; // metres of trail behind the rocket
export const FX_ROCKET_MUZZLE_MS = 220;
export const FX_ROCKET_KICK = 0.55; // camera kick amplitude (camera shake units)
/** Tên Lửa Nước impact (Request #12: one expanding shockwave ring + a handful of particles, no dome) */
export const FX_ROCKET_BLAST_MS = 700;
export const FX_ROCKET_BLAST_R = 5.2; // shockwave ring radius at the end of the blast
export const FX_ROCKET_DROPLETS = FX_BURST_PARTICLES; // radial water / spark droplets
export const FX_ROCKET_SHAKE = 0.5; // brief subtle camera nudge on the victim / nearby ducks (was a 1.6 shake)
export const FX_ROCKET_SHAKE_RADIUS = 12; // metres: everyone this close feels the blast
export const FX_ROCKET_FLASH_MS = 420; // cyan screen-edge flash
export const FX_IMPACT_LABEL_MS = 1100; // "BÙM!" popup lifetime
/** Súng Sóng Âm: 3 staggered concentric rings + rising spray, recoil shake, white victim flash */
export const FX_SONIC_RINGS = 3;
export const FX_SONIC_RING_STAGGER_MS = 140; // ring n starts n × stagger after the blast
export const FX_SONIC_RING_MS = 520; // each ring expands over this long (the wave itself is SONIC_WAVE_MS)
export const FX_SONIC_SPRAY = FX_BURST_PARTICLES; // rising water-spray particles
export const FX_SONIC_SHAKE = 0.9; // punchy recoil shake on the shooter
export const FX_SONIC_VICTIM_FLASH_MS = 380; // white flash on knocked-back ducks
/** Thả Trứng Gai: fiery crimson / amber burst with flying spiky shell fragments */
export const FX_EGG_BURST_MS = 800;
export const FX_EGG_FRAGMENTS = FX_BURST_PARTICLES; // spiky shell fragments
export const FX_EGG_SHAKE = 1.2;
export const FX_EGG_COLORS = { fire: '#D7263D', amber: '#FFB347', core: '#FFE8B0', shell: '#F3E7C9', spike: '#2B2B2B' } as const;
/** Camera "kick" (launch) vs "shake" (impact): both feed sim.shakeUntil / sim.shakeAmp */
export const FX_SHAKE_DECAY_MS = 600;

export const DURATIONS = {
  turbo: 3_500,
  siphon: 3_500,
  siphoned: 3_500,
  // The shield persists until it absorbs a debuff card or a log hit.
  // It has to outlive a full quiz cycle (7s racing + up to 10s reading + 3s card pick).
  shield: 45_000,
  stun: 2_500,
  slow: 3_500,
  wobble: 3_000,
  // ---- combat items & new debuffs (Request #8 / #9) ----
  rocket: 0, // armed until fired — no expiry (Request #9)
  sonic: 0,
  egg: EGG_LIFETIME_MS, // how long the dropped thorny egg floats
  leak: 60_000, // Rò Rỉ: nominal, cleared when the next quiz starts
  mud: 4_000, // Mù Đường: opaque mud splatters over the sightline (blobs can be wiped by hand)
  recoil: SONIC_RECOIL_MS, // Súng Sóng Âm recoil boost
} as const satisfies Record<EffectKind, number>;

export const SPEED_MULT = {
  turbo: 1.5, // +50%
  siphon: 1.25, // +25% stolen
  siphoned: 0.75, // -25% (the victim)
  shield: 1,
  stun: 0, // full stop
  slow: 0.6, // -40%
  wobble: 1, // controls inverted, speed unchanged
  rocket: 1, // armed item: no speed change
  sonic: 1,
  egg: 1,
  leak: 0.8, // Rò Rỉ: −20 % until the next quiz
  mud: 1, // visual only
  recoil: SONIC_RECOIL_MULT, // Súng Sóng Âm recoil: +25 % for 1.2 s
} as const satisfies Record<EffectKind, number>;

/** Legacy random pools (used by bots' instant picks) */
export const BUFFS: EffectKind[] = ['turbo', 'siphon', 'shield'];
export const DEBUFFS: EffectKind[] = ['stun', 'slow', 'wobble'];

/**
 * The face-down mystery cards offered after each question: 3 of these 5 are drawn per pool.
 * rocket / sonic arm a one-shot item (fire with Space); egg is dropped behind immediately.
 */
export const BUFF_CARDS: EffectKind[] = ['turbo', 'siphon', 'shield', 'rocket', 'sonic'];
export const DEBUFF_CARDS: EffectKind[] = ['stun', 'slow', 'wobble', 'leak', 'mud'];
/** Full pool of the rare "rear hazard" card — offered in place of one buff 20 % of the time */
export const EGG_CARD: EffectKind = 'egg';

export const CARD_PICK_MS = 3_000; // time to pick a card (then auto-pick)
export const CARD_REVEAL_MS = 800; // how long the flipped card stays visible
export const CARD_FALLBACK_MS = 4_500; // server-side auto-pick if the client never chooses

export const EFFECT_INFO: Record<
  EffectKind,
  { label: string; sub: string; kind: 'buff' | 'debuff'; icon: string }
> = {
  turbo: { label: 'Tăng Tốc', sub: 'Turbo Quack · tốc độ +50%', kind: 'buff', icon: '🚀' },
  siphon: { label: 'Cướp Tốc Độ', sub: 'Speed Siphon · tốc độ +25%', kind: 'buff', icon: '⚡' },
  shield: { label: 'Khiên Lông Vàng', sub: 'Chặn debuff hoặc va chạm kế tiếp', kind: 'buff', icon: '🛡️' },
  siphoned: { label: 'Bị Cướp Tốc Độ', sub: 'Tốc độ −25%', kind: 'debuff', icon: '🩸' },
  stun: { label: 'Bị Xỉu', sub: 'Dizzy Stun · đứng yên 2,5 giây', kind: 'debuff', icon: '💫' },
  slow: { label: 'Giảm Tốc', sub: 'Seaweed Slow · tốc độ −40%', kind: 'debuff', icon: '🌿' },
  wobble: { label: 'Loạng Choạng', sub: 'Điều khiển trái/phải bị đảo ngược', kind: 'debuff', icon: '🔄' },
  rocket: { label: 'Tên Lửa Nước', sub: 'Nhấn Space để bắn · tự tìm mục tiêu', kind: 'buff', icon: '🚀' },
  sonic: { label: 'Súng Sóng Âm', sub: 'Nhấn Space · sóng tròn 360°', kind: 'buff', icon: '📣' },
  recoil: { label: 'Giật Lùi Tăng Tốc', sub: 'Súng Sóng Âm · tốc độ +25%', kind: 'buff', icon: '💥' },
  egg: { label: 'Thả Trứng Gai', sub: 'Thả sau lưng · đâm trúng bị choáng', kind: 'buff', icon: '🥚' },
  leak: { label: 'Rò Rỉ', sub: 'Tốc độ −20% đến câu hỏi kế tiếp', kind: 'debuff', icon: '💧' },
  mud: { label: 'Mù Đường', sub: 'Bị bắn bùn · tầm nhìn bị che', kind: 'debuff', icon: '🟤' },
};

// ---- River obstacles & boost pads -------------------------------------------
export const LOG_STUMBLE_MS = 1_200; // stumble after hitting a floating log
export const LOG_SPEED_MULT = 0.65; // −35% while stumbling
export const LOG_KNOCKBACK_M = 0.8; // metres knocked back
export const ZONE_SPEED_MULT = 0.7; // −30% inside lily pads (soft slow zone)
// ---- Đá Ngầm: solid rocks = hard stun ("Đụng Đá Bị Choáng") -------------------------
export const ROCK_STUN_MS = 1_500; // speed 0 + steering locked
export const ROCK_KNOCKBACK_M = 1.5; // metres knocked back along the track on impact
export const ROCK_GRACE_MS = 1_000; // post-stun grace so the duck can never get stuck inside the rock
/** Per-rock re-hit cooldown = stun + grace (shared by client & bots) */
export const ROCK_HIT_COOLDOWN_MS = ROCK_STUN_MS + ROCK_GRACE_MS;
export const PAD_DURATION_MS = 1_500; // boost chevron burst
export const PAD_SPEED_MULT = 1.25; // +25%
// ---- Xoáy Nước: magnetic suction -------------------------------------------------
/** Pull zone radius = WHIRL_PULL_RADIUS_MULT × the visible ring radius (r) */
export const WHIRL_PULL_RADIUS_MULT = 2.5;
/** Lateral suction at the core = WHIRL_PULL_RATIO × STEER_SPEED (so steering can beat it) */
export const WHIRL_PULL_RATIO = 0.8;
export const WHIRL_PUSH = STEER_SPEED * WHIRL_PULL_RATIO; // m/s lateral pull at the core (6.4)
export const WHIRL_SPEED_MULT = 0.9; // −10 % while anywhere inside the pull zone
/** Pulled into the inner core → spun 360°, shoved off-centre and slowed for WHIRL_CORE_SLOW_MS */
export const WHIRL_CORE_SLOW_MULT = 0.55; // −45 %
export const WHIRL_CORE_SLOW_MS = 1_500;
export const WHIRL_CORE_SHOVE_M = 2.6; // metres pushed out of the core
export const WHIRL_SPIN_MS = 650; // duration of the 360° spin animation
export const OBSTACLE_COOLDOWN_MS = 2_500; // one hit per obstacle per cooldown

// ---- Khúc Gỗ Trôi Di Chuyển: moving logs -----------------------------------------
/** Share of logs that patrol horizontally (rest stay anchored) */
export const MOVING_LOG_SHARE = 0.5;
export const MOVING_LOG_SPEED_MIN = 0.35; // rad/s → a full back-and-forth takes 9–18 s
export const MOVING_LOG_SPEED_MAX = 0.7;
/** Max lateral speed of a moving log (m/s) — moderate, so the trajectory is readable */
export const MOVING_LOG_MAX_VX = 2.2;

// ---- Biomes & environmental hazards (deterministic from the match seed + match clock) ----
export const BIOME_COUNT = 4;
/** Gust length of the sandstorm / blizzard crosswinds */
export const WIND_GUST_MS = 4_000;
/** One gust every WIND_PERIOD_MS of match time (zone-gated: desert = sandstorm, glacier = blizzard) */
export const WIND_PERIOD_MS = 11_000;
/** 0→full strength ramp at the start/end of a gust */
export const WIND_RAMP_MS = 600;
/** Lateral push at full strength: sandstorm 40 % / blizzard 20 % of the steering speed */
export const SANDSTORM_PUSH = STEER_SPEED * 0.4; // 3.2 m/s
export const BLIZZARD_PUSH = STEER_SPEED * 0.2; // 1.6 m/s
/** Blizzard "drift": steering response & grip multiplier while the gust is up (lower = slipperier) */
export const BLIZZARD_GRIP = 0.35;
/** Meteors: warning ring → impact → splash, impact radius, stun */
export const METEOR_WARNING_MS = 2_000;
export const METEOR_FALL_MS = 700; // visible descent at the end of the warning
export const METEOR_HIT_WINDOW_MS = 350; // the splash stays lethal this long
export const METEOR_RADIUS = 2.2; // metres
export const METEOR_STUN_MS = 1_500;
export const METEOR_KNOCKBACK_M = 1.5;
export const METEOR_SHAKE_RADIUS = 14; // camera shake when an impact lands this close
export const METEOR_SITE_SPACING = 12; // one impact site every ~12 m of the volcanic stretch
export const BIOME_SEAM_INSET = 45; // big landforms stay this far inside their own biome (m)
export const METEOR_PERIOD_MIN_S = 7;
export const METEOR_PERIOD_MAX_S = 13;
// ---- Cổng Dịch Chuyển Ngẫu Nhiên (Request #10): random teleport portals ---------------
/**
 * Deterministic sites along the river (like the meteor sites): each cycles
 *   none → warning (2 s telegraph: violet/cyan magic circle, light beams, rune particles)
 *        → active (8 s rotating vortex gate, radius PORTAL_RADIUS)
 *        → none …
 * A duck that swims into an ACTIVE portal is teleported (server-authoritative outcome):
 *   50 % forward +20…+45 m (never closer than 50 m to the finish line)
 *   30 % lateral scramble: +0…+12 m ahead and a completely different lane
 *   20 % backward −15…−28 m (never before z = 0)
 * followed by PORTAL_GRACE_MS of obstacle/hazard immunity and a PORTAL_COOLDOWN_MS personal cooldown.
 */
export const PORTAL_WARNING_MS = 2_000;
export const PORTAL_ACTIVE_MS = 8_000;
export const PORTAL_PERIOD_MIN_S = 16; // full cycle (warning + active + idle)
export const PORTAL_PERIOD_MAX_S = 26;
export const PORTAL_RADIUS = 2.4; // metres (duck centre inside → teleport)
export const PORTAL_SPACING = 95; // one portal site every ~95 m (never in the first 120 m / last 60 m)
export const PORTAL_FIRST_Z = 120; // no portal before this (give the pack time to spread)
export const PORTAL_LAST_GAP_M = 60; // and none in the final stretch
export const PORTAL_COOLDOWN_MS = 3_500; // personal: a duck can never chain-teleport
export const PORTAL_GRACE_MS = 1_200; // obstacle / hazard immunity right after a teleport
export const PORTAL_FORWARD_MIN_M = 20;
export const PORTAL_FORWARD_MAX_M = 45;
export const PORTAL_LATERAL_MAX_M = 12;
export const PORTAL_BACK_MIN_M = 15;
export const PORTAL_BACK_MAX_M = 28;
export const PORTAL_FINISH_CLAMP_M = 50; // a forward warp never lands closer than this to the line
/** odds of each outcome (forward / lateral / backward) */
export const PORTAL_ODDS = { forward: 0.5, lateral: 0.3, back: 0.2 } as const;
export const PORTAL_COLORS = { purple: '#A855F7', cyan: '#06B6D4', rune: '#E9D5FF', flash: '168,85,247' } as const;
// ---- Thủy Lôi Gai: spiked mines -----------------------------------------------
export const MINE_RADIUS = 0.55;
export const MINE_STUN_MS = 1_500;
export const MINE_KNOCKBACK_M = 1.5;
export const MINE_MAX_VX = 1.4; // patrolling mines are slow
// ---- Guồng Nước: rotating paddle bars -----------------------------------------
export const PADDLE_SPEED_MIN = 0.55; // rad/s → one turn every 6.7–11 s
export const PADDLE_SPEED_MAX = 0.9;
export const PADDLE_THICKNESS = 0.3; // half-thickness of the wooden bar
// ---- Vệt Băng Tăng Tốc: ice boost strips --------------------------------------
export const ICE_DURATION_MS = 1_500;
export const ICE_SPEED_MULT = 1.45; // +45 %
export const ICE_GRIP = 0.45; // horizontal turn grip while the boost lasts
// ---- Cầu Sóng Nhảy Vọt: wave jump ramps ----------------------------------------
export const JUMP_MS = 1_200;
export const JUMP_HEIGHT = 2.4; // metres at the apex
// ---- Khúc Gỗ Trôi Chéo: crossing log pairs move a little faster than single logs ----
export const MOVING_LOG_MAX_VX_CROSS = 3.0;

/** Whirlpool & boost-pad palette — high contrast against the bright cyan water */
export const WHIRL_COLORS = { core: '#1E1B4B', mid: '#312E81', arm: '#581C87', foam: '#FFFFFF', particle: '#EDE9FE' } as const;
export const PAD_COLORS = { base: '#16A34A', pulse: '#ECFDF5', border: '#FACC15', borderPulse: '#FEF3C7', sparkle: '#FDE68A' } as const;
/** Thủy Lôi Gai: dark-red body that blinks (emissive pulses), red spikes, warning light */
export const MINE_COLORS = { body: '#7A1414', bodyEmissive: '#E23A3A', spikes: '#D7263D', light: '#FF3B3B', glow: '#FF6B3D' } as const;
/** mine blink cadence (ms per full cycle) */
export const MINE_BLINK_MS = 1100;
export const PADDLE_COLORS = { wood: '#8B5A2B', woodLight: '#B07A3F', hub: '#5C3A1A', blade: '#C98B4A' } as const;
export const ICE_COLORS = { sheet: '#9BE8FF', edge: '#FFFFFF', glow: '#38BDF8' } as const;
export const RAMP_COLORS = { body: '#67E8F9', glow: '#22D3EE', foam: '#FFFFFF' } as const;
export const METEOR_COLORS = { warning: '#FF2D2D', rock: '#3B1F1A', fire: '#FF7A1A', glow: '#FFB347', smoke: '#5A3A3A' } as const;

// ---- Cosmetics --------------------------------------------------------------
export const DUCK_COLORS = [
  { id: 'yellow', hex: '#FFD23F', label: 'Vàng' },
  { id: 'white', hex: '#F4F1EA', label: 'Trắng' },
  { id: 'green', hex: '#5BE37D', label: 'Xanh lá' },
  { id: 'pink', hex: '#FF7EB6', label: 'Hồng' },
  { id: 'blue', hex: '#4FA9FF', label: 'Xanh dương' },
  { id: 'orange', hex: '#FF8C42', label: 'Cam' },
  { id: 'purple', hex: '#B47CFF', label: 'Tím' },
  { id: 'red', hex: '#FF5C5C', label: 'Đỏ' },
  { id: 'teal', hex: '#2DD4BF', label: 'Xanh ngọc' },
  { id: 'lime', hex: '#A3E635', label: 'Xanh chuối' },
  { id: 'navy', hex: '#5B7CFA', label: 'Xanh chàm' },
  { id: 'brown', hex: '#C69C6D', label: 'Nâu' },
] as const;

export const ACCESSORIES: { id: AccessoryId; label: string; icon: string }[] = [
  { id: 'none', label: 'Không', icon: '🦆' },
  { id: 'cap', label: 'Mũ lưỡi trai', icon: '🧢' },
  { id: 'glasses', label: 'Kính râm', icon: '🕶️' },
  { id: 'crown', label: 'Vương miện', icon: '👑' },
];

export const BOT_NAMES = [
  'Vịt Vui Vẻ',
  'Vịt Bơi Nhanh',
  'Vịt Siêu Tốc',
  'Vịt Ngơ Ngác',
  'Vịt Cưng',
  'Vịt Chúa',
  'Vịt Bầu',
  'Vịt Xiên',
  'Vịt Cỏ',
  'Vịt Trời',
  'Vịt Mối',
  'Vịt Đại Bàng',
  'Vịt Lặn',
  'Vịt Bạo Chúa',
  'Vịt Thần Tốc',
  'Vịt Hoàng Gia',
  'Vịt Đục',
  'Vịt Kẹo',
  'Vịt Bông',
  'Vịt Sấm',
  'Vịt Bống',
  'Vịt Cối Xay',
  'Vịt Xoàn Xoạn',
  'Vịt Mận',
  'Vịt Ịch À',
  'Vịt Lốc Xoáy',
  'Vịt Sáo',
  'Vịt Sen',
  'Vịt Me',
  'Vịt Dừa',
  'Vịt Chuối',
  'Vịt Kì Cừ',
];

export const NICKNAME_MAX_LENGTH = 16;
