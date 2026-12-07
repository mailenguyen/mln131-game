# 🦆 Đua Vịt Ôn Tập — Multiplayer 3D Duck Racing Quiz

A lightweight, real-time multiplayer 3D web game that combines third-person duck racing with
synchronized timed trivia. Built with **React + Vite + Tailwind + Three.js (`@react-three/fiber`, `@react-three/drei`)**
on the client and **Node.js + Socket.io** on the server. All player-facing UI is in **Vietnamese**.
Every 3D asset is procedural low-poly geometry — no `.glb`/texture downloads, it renders out of the box.

| | | |
|---|---|---|
| ![Home](screenshots/01-home.png) | ![Race — wide river, whirlpool & boost pad ahead, shield](screenshots/03-race.png) | ![Podium](screenshots/05-podium.png) |
| ![Quiz banner docked under the progress bar — river stays clear](screenshots/30-quiz-compact.png) | ![Quiz closes → flash + 3 mystery cards](screenshots/13-quiz-flash.png) | ![Card picked → reveal](screenshots/12-card-revealed.png) |
| ![Rock hit → "Bị Choáng!" stun badge](screenshots/41-rock-stun.png) | ![Whirlpool core hit — 360° spin, −45 %](screenshots/33-whirl-core-spin.png) | ![Moving log with bow-wave wake](screenshots/35-moving-log-b.png) |
| ![Boost pad close-up — emerald chevrons, gold border, lime glow](screenshots/25-boost-pad-closeup.png) | ![Whirlpool close-up — indigo vortex, white foam ring](screenshots/24-whirlpool-closeup.png) | ![30-player race — nametag decluttering](screenshots/22-crowd-race.png) |
| ![Shield badge](screenshots/17-shield-badge.png) | ![Mobile: cards (no nametags)](screenshots/14-mobile-cards.png) | ![Mobile: quiz banner](screenshots/16-mobile-quiz.png) |
| ![Finished — locked place, live "still racing" counter, camera toggle](screenshots/42-finished-badge.png) | ![Spectator camera on the leading racer still on the course](screenshots/43-finished-spectator.png) | ![Last duck crosses → shared podium with locked finish times](screenshots/05-podium.png) |

---

## ✨ Features

**Racing**
- Smooth third-person chase camera behind/above your duck, looking down a **1.8 km river (≈ 3 minutes of racing)** with **red/white border buoys
  only** (no decorative dots in the water, so nothing is mistaken for a collectible), raised start/finish arches with
  banners, a checkered finish line, distance signs, trees, rocks, reeds, mountains, clouds and an animated water shader
  (fog-aware, fresnel, foam).
- `A / D` or `← / →` to steer (on-screen ◀ ▶ buttons on phones), `Space` (or the on-screen **🔫 Bắn** button) to fire
  the armed weapon — an armed rocket/sonic gun **stays armed until you fire it** (no timer; picking another weapon card
  simply replaces it). Ducks swim forward automatically and **bump each other apart** (*Đẩy Nhau*, see Combat below) —
  the server keeps every shove inside the riverbanks and grants 0.8 s of bump immunity, so a 30-duck pack jostles but
  never becomes a pinball trap.
- Hard **5-minute** limit (`05:00 → 00:00`). **The race does not stop at 1st place:** it keeps running until *every*
  player and bot has crossed the finish line, or the clock hits `00:00` — unfinished racers are then ranked by
  distance travelled. Everyone is sent to the podium together at that moment.
- **Xếp hạng 100 % theo thứ tự về đích (Update #12).** Live `Hạng X/Y` and the final podium / ranking table use
  **one shared race-order comparator** (`shared/ranking.ts`): finished ducks always rank ahead of unfinished ones,
  among finished ducks strictly ascending finish time (`finishMs`; the server's crossing order only separates two
  ducks that finished in the *same millisecond*), among unfinished ducks (clock ran out) strictly descending
  distance. **The quiz score never affects the rank** — `X/Y đúng` stays as secondary info only. Earlier finisher
  with 0 correct answers ranks above a later finisher with 10.
- **Không giật giữa đường (Update #12).** Every rocket / shockwave ring / meteor kit / weather streak is a **fixed
  pool pre-mounted with the scene** (4 rockets, 4 shockwave rings, 4 meteor kits, 25 weather streaks) and hidden
  with `visible = false`; all shader programs are compiled **and resolved** once at load (`gl.compile` + the
  Update #13 warm-up render), so the first explosion or the first sandstorm no longer links shaders mid-race. An explosion is
  **one expanding ring + 8 light particles**, the whole scene never holds more than **36 particles**, weather is
  **one 25-point cloud**, at most **4 meteors** are live at any instant, screen flashes are **opacity-only CSS**
  (no `filter` / `hue-rotate` / blur, no React ticker), the sandstorm veil is static, explosions give a small
  camera nudge instead of a shake, and every sound effect has an **80 ms cooldown** on one shared `AudioContext`.
- **Bắn Tên Lửa Nước không đứng máy (Update #13).** The multi-second freeze on `Space` / 🔥 was a **lazy shader
  link**: three.js resolves a material program only on its *first use* (`getProgramInfoLog` / uniform lookup = one
  synchronous GPU round trip), and the first rocket **impact** brought the blast ring, the "BÙM!" sprite and the
  victim's stun stars on screen for the very first time — so three programs were linked on the main thread
  mid-race (0.7–3.5 s per program in headless SwiftShader, tens to hundreds of ms per program on a real GPU).
  `<Precompile />` now **renders the whole scene graph once with every object visible and un-culled** right after
  `gl.compile` (frame cleared, flags restored), so every program is linked and every pooled texture uploaded
  during the countdown. The launch path is allocation-free on top: the 4 pooled rockets share **module-level
  geometries / materials / trail buffers**, **no light is ever attached to a projectile or explosion**, every
  `useFrame` clamps `dt = min(rawDt, 0.05)` on `performance.now()`, the homing wrap is bounded (no `while`), the
  FX frame loop can no longer abort the Sim / camera subscribers, and `fire()` is **1 noise slice + 2 oscillators**
  from a **1 s noise buffer generated once**. Verified by `rocket-raf.probe.mjs` (Tests): main-thread gap ≤ 29 ms
  and `gl.render` ≤ 18 ms across fire → impact → stun with two rockets in the air, 0 long tasks — the same probe
  records a 715 ms stall on the #12 build.
- **Chủ phòng = khán giả, Bảng Xếp Hạng sống (Update #14).** The room creator is a **spectator by default**
  (`isSpectator: true`): the lobby shows the 👁 Quan sát badge and the toggle **🦆 Chủ phòng tham gia đua**
  (TẮT by default; the host may also opt in to race, and any player may switch while still in the lobby). A
  spectator has **no duck, no lane, no `progress`** on the server — it is outside the **30-duck racer cap**
  (30 racers + 1 host spectator), `MIN_PLAYERS`, bumps, weapon targeting, quiz popups, mystery cards and the
  podium standings — but receives the **full `players:states` feed** (positions, buffs / debuffs, shields,
  weapons) plus every combat / portal event. In game, the spectator HUD hides the local duck, crown, halo,
  steering, fire button, quiz, cards, mud splatter and the finished panel; a bottom banner **👀 Đang theo dõi:
  Tên · Hạng #N** with **◀ Trước / Tiếp ▶** follows one racer (the leader at the start; auto-switches when the
  watched duck disconnects or leaves), a **third-person chase camera** sits behind that duck, and the
  **left-side semi-transparent scrollable Bảng Xếp Hạng** (collapsible) lists every racer strictly in race
  order — rank badge, colour, nickname, progress % or **Đã về đích**, status icons 🛡️ 💫 🐌 🚀 📣 💤 — and
  **clicking a row switches the camera to that duck** (row highlighted). **Culling (−25 m … +130 m), biomes,
  weather and the camera all anchor on the watched duck's `z`**, never on the start line. The host alone sees
  the top-HUD **🏁 Kết thúc sớm** button during a race: 2-step confirm (first click → **Xác nhận kết thúc?**
  for 3 s, second click fires) → `match:forceEnd` → everyone (racers + host) lands on the podium together with
  the race-order ranking: finished ducks by finish time, then the unfinished (incl. disconnected) by distance.
- **Đã về đích · Hạng #N.** The instant you cross the line your placement and finish time are locked and the
  server broadcasts `player:finished` (`{place, finishMs, remaining}`). From then on you are a spectator of your
  own coasting duck: the speed glides to zero over ~4 s past the line, **no more quiz questions, mystery cards or
  obstacle hits** (the server drops your answers and the client never renders the banner/cards), and the HUD shows a
  clean badge with a live counter (`Còn 3 vịt chưa về đích`). **📷 Xem trận đấu** switches the chase camera to the
  leading racer still on the course (hard cut, follows until they finish, then the next one); **🦆 Vịt của tôi**
  switches back. Quizzes keep running only for the racers still on the course.
- **Smart nametags** — your own tag (`Vịt Chủ Phòng · Bạn`) is always bright and prominent above your duck; opponents'
  tags hang below their ducks and shrink/fade with distance. Only the Top-3 leaders and ducks within close range keep
  full size, and ducks behind you hide their tag, so 30 tags never pile up on screen.
- Mini-map style progress bar with every duck's position, live rank, and a countdown to the next question.
- **Procedural river hazards & boost pads** — generated deterministically from the match seed, so every player
  races the *same* river. Waves every 30–44 m, each leaving **several** guaranteed free gaps (3.4–5.2 m wide,
  one per player at small counts, 5 at 30 players) that are always reachable, so a 30-duck field always has
  multiple clear lanes.
  - 🪵 **Khúc Gỗ Trôi** — floating logs spanning part of the river. Hitting one knocks you back 0.8 m and makes you
    *stumble* for 1.2 s (−35 % speed, shaking duck). A shield absorbs the hit instead.
  - 🪵➡️ **Khúc Gỗ Trôi Di Chuyển** — ~50 % of the logs are *moving logs* (pale drift-wood tint) that patrol
    smoothly back and forth across their lane with a **white bow-wave ripple** on the leading side, so their
    trajectory is readable and you can weave through. Their position is a pure function of the shared match clock
    and the seed — `x(t) = x + sin(t · speed + phase) · range` — so all 30 players (and the bots) see them in the
    exact same spot with **zero extra network traffic**. Patrol bands never cross a clear gap, and peak speed is
    capped (≤ 2.2 m/s) to stay fair.
  - 🪨 **Đá Ngầm → Đụng Đá Bị Choáng** — solid rocks (white foam collar; decorative shore rocks have none) are a
    *hard* hit: **1.5 s stun** (`Bị Choáng!` badge with countdown bar) — speed 0, steering locked, spinning stars,
    camera shake, stone-chip burst and a crack sound — plus a **1.5 m knock-back** and a 1 s post-stun grace on that
    rock so you can never get stuck inside it. **Khiên Lông Vàng absorbs the hit** (flash, shield consumed, no stun).
  - 🌿 **Bèo Tây** (lily pads) stay a *soft* **−30 %** slow zone — no stun, just bơi ra ngoài.
  - 🌪️ **Xoáy Nước** — deep indigo/violet vortex with a thick **bright-white spinning foam ring**, swirling water
    particles and a faint dashed ring marking its **suction zone (2.5 × the core radius)**. Inside the zone the
    water yanks you sideways — up to **80 % of your steering speed** at the core (linear falloff), so you must
    actively hold the opposite key to escape — and slows you 10 %. Pulled into the inner core without a shield?
    Your duck is **spun 360°**, shoved off-centre and slowed **−45 % for 1.5 s**. *Khiên Lông Vàng* absorbs it.
  - 🌊 **Dòng Chảy Tăng Tốc** — emerald/lime pad with a glowing gold border and raised 3D `>>>` chevrons that pulse
    forward with rising sparkles, placed on the riskier edge of each gap: +25 % for 1.5 s.
  - 🌵 **Khúc Gỗ Trôi Chéo** — waves of 2–3 logs moving in opposite directions at different speeds, forcing S-curve
    chicanes (tan-tinted so they read differently from the straight drifters).
  - 💣 **Thủy Lôi Gai** — **dark-red spiked spheres that blink** (the whole body flashes dark-red → bright-red on a
    shared 1.1 s cadence, `MINE_BLINK_MS`, with a pulsing warning light), bobbing on the water, either patrolling a
    short lateral path or clustered in 2–3. Hit → explosion burst, knockback and **1.5 s stun** (shield absorbs).
  - 🌀 **Guồng Nước** — wide wooden paddle-wheels spinning with `sin(matchElapsed · speed + phase)`; time the gap
    between the blades (hit = log-style bump).
  - 🧊 **Vệt Băng Tăng Tốc** *(glacier only)* — translucent cyan ice sheet: **+45 % speed for 1.5 s** but turn grip
    drops to 35 % for the duration, so boost in a straight line.
  - 🌉 **Cầu Sóng Nhảy Vọt** — glowing water ramp placed before a rock/log line: launches the duck into a **1.2 s
    mid-air arc** that clears logs, mines and rocks below (meteors still hit — they come from above).
  - Hazards are active at all times (also during a question — you keep full steering). Bots dodge with the same rules.
  - Every wave is generated with a seeded PRNG and **guarantees at least one clear line**; formations are identical
    for all players in a room (`roomSeed`), no extra network traffic.

**Four biomes along the 1 800 m track** (`shared/biomes.ts`; the wave / hazard / meteor / portal counts all scale with `TRACK_LENGTH`) — seamless blends at 25 / 50 / 75 % of water colour,
fog colour/distance, ambient + hemi + sun light, sky-dome tint, drei `Sky` (sun position, turbidity, rayleigh, mie),
bank/shore materials and prop sets (each biome's big landforms are inset 45 m from the seam so they never poke into
the neighbour):
- 🌲 **Suối Rừng Xanh** — bright daylight, turquoise water, pines/oaks/bushes/reeds, grey rocks, wooden docks every
  ~80–110 m, green mountains.
- 🏜️ **Hẻm Núi Sa Mạc** — golden-orange light, amber water, red sandstone cliffs and mesas, cacti, dry bushes, dunes,
  ancient ruins (columns, lintels, broken stumps).
- ❄️ **Sông Băng Tuyết Phủ** — arctic blue/white light, snow-covered pines with caps, snow mounds, ice spikes,
  floating icebergs, white peaks, constant light snowfall.
- 🌋 **Miệng Núi Lửa Thiên Thạch** — crimson twilight, dark basalt cliffs with glowing magma cracks, obsidian rocks,
  dead trees, lava pools, volcano cones with glowing craters, rising embers, **dark obsidian water with fiery
  reflections** along the banks.

**Dynamic environmental hazards** (`shared/hazards.ts`) — all derived from `roomSeed + matchElapsedTime` on every
client, so they are identical for all 20–30 players and cost zero extra bandwidth. The HUD shows a short badge in
the top bar (no tutorial text) and a full-screen veil whose opacity follows the gust strength; visibility stays clear.
- 🌪️ **Bão Cát!** *(desert)* — every ~9–14 s a 4 s crosswind gust: a steady lateral wind force (3.2 m/s at full
  strength, ramped in/out) you have to counter-steer, drifting diagonal sand streaks, thickened fog. Badge shows
  `Bão Cát! → / ←` with the wind direction.
- ❄️ **Gió Tuyết!** *(glacier)* — 4 s icy gusts: a softer lateral push (1.6 m/s) plus **steering inertia /
  slipperiness** (grip drops to 35 %, so the duck keeps drifting after you release), denser sideways snow.
- ☄️ **Mưa Thiên Thạch!** *(volcanic)* — impact sites every ~12 m sharing one clock with evenly spread phases, so
  **never more than 4 meteors are live at once** (Update #12): a **red warning
  ring + disc on the water tightens for 2.0 s**, then a flaming low-poly meteor falls for 0.7 s and crashes with a
  fiery splash dome, camera shake (also on near misses) and a boom. Inside the 2.2 m circle during the 0.35 s
  lethal window → **1.5 s stun + 1.5 m knockback** (`☄️ Thiên thạch rơi trúng!`), blocked by *Khiên Lông Vàng*.
- 🛡️ *Khiên Lông Vàng* absorbs any single hit from rocks, logs, mines, paddles, meteor impacts **and combat hits**
  (water rocket, sonic gun, thorny egg — the attacker sees `blocked`), then expires.

**Synchronized quiz loop**
- Every **7 s of active racing** (`QUIZ_INTERVAL_MS`, the clock pauses while a question is open) a multiple-choice question pops up
  for all players simultaneously, with a **20 s** answer window (`QUIZ_WINDOW_MS`, server-authoritative — the
  countdown and the hairline progress bar both count `20s → 0s`). Answer with **`1–4`** (also the numeric keypad)
  or click/tap an option — arrows and `A / D` are reserved for steering and can never trigger an answer.
- **Đếm ngược bắt đầu ngay sau khi chọn bài (Update #11b).** The question closes the moment every connected player has
  answered **and picked a card** (auto-pick at 3 s / server fallback 4.5 s), so the `❓ Câu hỏi tiếp theo sau Ns`
  countdown starts right after the last card is chosen — it is never tied to the buff/debuff duration. In a solo
  room that is *your* pick: next question = pick + 7 s. Disconnected tabs and finished racers never hold a question
  open; while slower players are still reading, the badge shows the honest window-bound time (≤ 20 s + 7 s) and
  tightens to 7 s as soon as they pick.
- **Không che đường khi hiện câu hỏi.** The question is a compact, low-profile **wide banner docked directly under
  the progress bar** (`top-[118px]`, `max-w-3xl`, `bg-white/70 + backdrop-blur-sm`) — the whole middle corridor
  (your duck → lane → incoming rocks, logs, whirlpools) stays completely clear.
- **Full answer text, zero truncation.** The four options sit in a **2 × 2 grid** (`grid-cols-2 gap-2`,
  `h-auto min-h-[42px]`, `whitespace-normal break-words`); nothing is clamped, ellipsised or single-lined, so a
  multi-line answer renders 100 % (the banner grows in height, never over the lane).
- **No helper captions.** Quiz footer hints, control tips, badge sub-texts, lobby/schema instructions and the
  "how to play" card are gone — only natural game labels remain (titles, button names, timers, effect names, stats). `A / D`, `← / →` and
  the touch buttons keep working the whole time. Lateral velocity is exactly `steer · speed + whirl suction`: no key
  held → zero drift (no phantom auto-cruise pull), and stuck keys are cleared on window blur / tab hide / modal
  transitions. **All 3D nametags are hidden while the quiz banner or the card bar is up** (and their z-index sits
  below the HUD), so a tag can never cover an answer button.
- **Instant dismissal:** the moment *you* answer (or your 20 s run out) the modal unmounts — a 0.35 s green/red
  border flash is the only feedback, the track is fully visible again and you never wait for slower players.
- **🃏 Chọn Lá Bài Bí Ẩn** — right after the modal closes, three face-down cards slide in at the top-centre
  (middle of the screen stays clear). Pick with `1 / 2 / 3` or click/tap while still steering; a 3 s bar
  auto-flips a random card if you don't. The chosen card flips to reveal its icon & name, is applied immediately
  and the overlay fades after 0.8 s.
  - **Correct answer → buff pool:** 🚀 *Tăng Tốc* (+50 %, 3.5 s, wing-flap, splash trail, FOV kick) ·
    ⚡ *Cướp Tốc Độ* (steals 25 % from the leader / nearest duck ahead for 3.5 s — glowing siphon beam with
    travelling orbs) · 🛡️ *Khiên Lông Vàng* (**45 s**, glowing aura that absorbs the next debuff card **or any hit**) ·
    🚀 *Tên Lửa Nước* (arms a homing rocket — fire with `Space`) · 📣 *Súng Sóng Âm* (arms a 360° sonic shockwave — `Space`).
  - **Wrong / timeout → debuff pool:** 💫 *Bị Xỉu* (0 speed for 2.5 s, spinning stars) ·
    🌿 *Giảm Tốc* (−40 % for 3.5 s, seaweed) · 🔄 *Loạng Choạng* (**left/right steering inverted for 3 s** —
    dizzy sway, camera roll, swapped ◀ ▶ glyphs and a red HUD warning) · 💧 *Rò Rỉ* (**−20 % until the next quiz
    starts**, leak badge) · 🟤 *Mù Đường* (**10 thick, near-opaque mud splatters with drip trails cover the centre and
    upper-centre of the screen for 4 s** — each splat can be wiped off early by clicking/tapping it; pure visual, no text).
  - Each pool holds **5 cards; 3 random ones are dealt face-down** (so a given card is on offer in ~60 % of rounds,
    and *Thả Trứng Gai* replaces a buff in ~20 % of correct rounds).
- Buff/debuff badges with remaining-duration bars, Vietnamese toasts, WebAudio sound effects (no audio files).

**💥 Đẩy Nhau & combat (Updates #8–#9)**
- **Đẩy Nhau** — server-authoritative elastic duck–duck collisions (2-D circle bounds): on contact both ducks are
  pushed apart with a small recoil impulse, comic sparks, a water splash and a transient **`BUMP!`** label above the
  pair (`BUMP!!` in gold when heavy). A duck under *Tăng Tốc* that rams someone **shoves them much further sideways**
  (heavy bump). After a heavy bump the pair is immune for **0.8 s**; no shove ever pushes a duck through the bank.
  Finished racers are excluded from bumping and combat entirely.
- 🚀 **Tên Lửa Nước** (buff card) — target priority: ① nearest opponent **directly ahead inside a 45° cone (≤ 45 m)**
  → ② the race leader → ③ **rear-lock: the closest pursuer behind you (≤ 50 m)** → ④ nobody in range: flies straight
  ahead. `Space` / the HUD fire button launches a fast glowing blue-white rocket (from your tail when rear-locking,
  mesh + trail turn to face its target) that homes in on that duck; on hit: big splash burst, victim **Bị Choáng 1.2 s**
  (spins, speed 0) **then −20 % for 2 s**, unless *Khiên Lông Vàng* absorbs it. One shot per card; a rocket that hits
  nothing fizzles out after ~45 m. **The weapon stays armed until fired — it never expires** (Update #9).
- 📣 **Súng Sóng Âm** (buff card) — `Space` fires an expanding **360° shockwave (radius 10 m)** around you: every
  opponent caught in it is **shoved outward away from you** (≤ 5.5 m/s, clamped to the river) and **−30 % for 2.5 s**.
  The recoil propels **you +25 % for 1.2 s** (`💥 Giật Lùi Tăng Tốc` badge, pad-boost animation) — so the gun is just
  as useful in 1st place as it is in the pack.
- 🥚 **Thả Trứng Gai** (buff card) — drops a spiky floating egg 2.6 m behind you (Mario-Kart banana): the first
  trailing duck that touches it **stands still 1.5 s** (egg pops). The owner can never trip their own egg; eggs
  expire after 25 s.
- Everything is resolved on the server (`combat:*` / `bump:hit` events, see protocol) and rendered by every client
  from the same payloads — rockets, eggs, ripples, bursts, sparks and labels live in `client/src/three/Combat.tsx`.
- **💥 Explosive FX (Update #10)** — *Tên Lửa Nước*: fat glowing warhead, dense **twin-spiral cyan/white water-jet
  trail**, muzzle flash + camera kick on launch; on impact a **multi-layered explosion** — expanding translucent
  water shockwave dome, **34 high-velocity radial droplets**, screen-edge cyan flash, strong camera shake and a bold
  floating **`BÙM!`** popup. *Súng Sóng Âm*: **3 staggered high-contrast concentric rings** + rising spray across the
  full 10 m, punchy recoil shake on the shooter, white flash on every knocked-back duck. *Thả Trứng Gai*: fiery
  **crimson/amber burst** with flying spiky shell fragments. Web Audio layers added: sub-bass booms, noise-based
  splash / whoosh / crackle (still no audio files).

**✨ Cổng Dịch Chuyển Ngẫu Nhiên (Update #10)**
- Deterministic portal sites along the whole river (seeded like the meteor sites, one every ~95 m, none in the first
  120 m / last 60 m). Each cycles: **2 s telegraph** (pulsing violet `#A855F7` / cyan `#06B6D4` magic circle, vertical
  rising light beams, swirling rune particles) → **8 s active** (tall rotating 3D vortex gate — purple torus frame,
  cyan core, spinning halo rings, inward particle suction) → closed.
- **Server-authoritative outcome** (`rooms.ts → teleportThroughPortal`): the client reports `player:state {portal: siteId}`
  when it swims into an active gate; the server checks the gate is active and the duck inside it, enforces the
  **3.5 s personal cooldown**, rolls the outcome with the *shared deterministic* function `portalOutcome(seed, site,
  player, n)` (so the client's eager roll and the server's always agree and nobody can pick a warp), applies the
  clamps (**forward never lands < 50 m before the finish**, **backward never before the start**) and broadcasts
  `portal:teleport`. Backward jumps are therefore accepted by the anti-regression check because the server moved the
  duck itself — a plain backward `player:state` is still discarded.
- Odds: **50 % forward +20…+45 m · 30 % lateral scramble (+0…+12 m, a completely different lane) · 20 % backward
  −15…−28 m**. Every landing grants **1.2 s of obstacle/hazard immunity** (rocks, mines, meteors, logs …) so nobody
  warps onto a hazard. Bots take the gates too.
- Feedback: departure + arrival vortex particle bursts, a violet/cyan screen-edge **warp flash**, an FOV punch, the
  toast `Dịch chuyển +32m!` / `Dịch chuyển ngang!` / `Dịch chuyển lùi -18m!` and a small `✨ Cổng hồi` cooldown badge.

**⚡ Mượt 60 FPS & nhận diện vịt của bạn (Update #11)**
- **Your own duck has no overhead name pill any more.** It is marked by a flat golden **waterline halo** (`#FACC15`,
  gently pulsing) with a small forward-pointing **chevron notch** at its base, a compact low-poly **golden crown** on
  its head and a subtle warm rim highlight — all of it below the chase camera's sightline.
- **Opponent tags decluttered**: compact sprite tags for the **closest 6 opponents within 45 m ahead** only (distant
  and behind ducks get none, the top-3 by progress win ties when more than 6 are in range); tags shrink / fade toward
  45 m and fade further when they sit over the centre lane right in front of you, so nothing blocks the river.
- **Rendering budget**: no `<Html>` DOM labels — opponent tags and the `BUMP!` / `BÙM!` popups are pooled
  `THREE.Sprite` canvas billboards with cached textures (never redrawn per frame); `dpr` capped at 1.5, no stencil,
  **no real-time shadow maps** (flat blob shadows under ducks, rocks and logs); obstacles, biome props, buoys, gates,
  meteor sites and portals are packed / rendered only inside the **active window −25 m … +130 m** around you; shared
  `BufferGeometry` + `MeshLambertMaterial` everywhere (the duck is 5 merged meshes, the clouds one `InstancedMesh`);
  **one global ring of 100 particles** shared by rocket blasts, sonic spray, egg fragments, bump sparks, meteor
  embers, portal warps and water splashes (drop-oldest; splash trails never evict a burst); every `useFrame` mutates
  refs only — no `setState`, no `new THREE.Vector3` in the loop.
- **Network**: `players:states` snapshots every 66 ms (≈ 15 Hz) with x / speed rounded to 2 decimals.

**Rooms**
- Nickname + duck colour + accessory (cap / sunglasses / crown) with a live 3D preview.
- **Tạo Phòng** → 4-digit code (copy button). **Vào Phòng** with the code. **2–30 players**, live player list,
  host badge, host migration when the host leaves, 15 s reconnect grace (page refresh / hiccup resumes the match).
- Host-only: paste or **upload a custom JSON question bank** (validated against the schema, instant feedback),
  restore the default bank, add/remove **AI bots** for solo testing.
- **Bắt Đầu** → 3-2-1 countdown → race → everyone finishes (or `00:00`) → finish splash → **podium**: top-3 ducks
  on a water podium with confetti, plus a full ranking table (locked finish time `Về đích sau mm:ss` or
  `Chưa về đích · distance`, `% trả lời đúng`), **Chơi Lại** / **Về Sảnh** / **Rời phòng**.

---

## 🚀 Quick start

```bash
npm run setup        # installs client/ and server/ dependencies
npm run dev          # Vite dev server (:5173, proxies /socket.io) + Socket.io server (:3001)
```

Production (single port — the Express server serves the built client and Socket.io):

```bash
npm run build        # vite build → client/dist
npm start            # http://localhost:3001   (PORT env overrides the port)
```

Other scripts: `npm run typecheck` (client + server), `npm run dev:client`, `npm run dev:server`.

---

## 🎮 How to play

1. Enter a nickname, pick a colour/accessory → **Tạo Phòng** (or **Vào Phòng** with a friend's code).
2. In the lobby the host can **Thêm Bot**, edit the question bank and press **Bắt Đầu**.
3. Steer with `A / D` / `← / →` (or ◀ ▶). When a question appears, answer with `1–4` or click — the modal
   vanishes instantly. Then pick one of the three mystery cards with `1 / 2 / 3` (or click) while keeping steering.
4. Aim for the gaps between logs, rocks and lily pads, ride the emerald chevron pads, dodge the indigo whirlpools,
   and use the shield to soak up a hit. Ducks **bump each other** when they touch (a *Tăng Tốc* duck shoves harder).
5. When a card arms **Tên Lửa Nước** / **Súng Sóng Âm**, press `Space` (or **🔫 Bắn**) — the rocket homes on the duck
   ahead, the leader, or rear-locks onto a pursuer behind you; the sonic wave shoves everyone within 10 m in every
   direction and boosts you. An armed weapon waits until you fire it. *Thả Trứng Gai* drops a spiky egg behind you for
   the chasers. When **Mù Đường** blinds you, click/tap the splats to wipe them off early.
6. **Cổng Dịch Chuyển Ngẫu Nhiên**: a violet/cyan magic circle with rising light beams warns you **2 s** before a
   portal opens; the gate then spins for **8 s**. Swim into it for a random warp — **+20…+45 m forward** (50 %),
   **a sideways scramble to another lane +0…+12 m** (30 %) or **back −15…−28 m** (20 %) — never into the last 50 m,
   never before the start, with 1.2 s of hazard immunity on landing and a 3.5 s cooldown. Steer in or dodge around.
6. Cross the finish flag — your place is locked (`Đã về đích · Hạng #N`) while the others keep racing; watch them
   with **📷 Xem trận đấu**. When the last duck crosses (or the clock hits `00:00`) everyone lands on the podium;
   unfinished racers are ranked by distance.

---

## 📁 Project structure

```
shared/                 Code shared by client & server
  types.ts              Protocol types (events, payloads, obstacles, track layout)
  constants.ts          All tunables: timing, speeds, effect durations, cards, obstacles, colours, accessories
  obstacles.ts          ★ Seeded river generator (waves, hazards, boost pads) + collision queries
  questions.ts          Question-bank schema validation (Vietnamese error messages)
  questions.json        ★ Default question bank — replace this file with your own
client/                 React + Vite + Tailwind + R3F
  src/components/       Home, Lobby, Game, HUD, QuizModal, CardPick (mystery cards), TouchControls, Podium, ui primitives
  src/three/            Duck (procedural), Water shader, Environment, Buoys, Gates, Obstacles (instanced hazards),
                        NewObstacles (mines/paddles/ice/ramps), Meteors, Biomes3D, Effects, Combat (rockets with
                        twin-spiral trails, rocket explosions + BÙM!, sonic rings, egg bursts, bump sparks + BUMP!
                        labels), Portals (telegraph, vortex gate, warp bursts), CameraRig, FollowLight, Sim (local
                        physics + obstacle collisions + portal detection + fire trigger), RemoteDuck (sprite tags +
                        active-window culling), NameTag / labels (cached canvas textures), window (−25/+130 m culling),
                        particles (global 36-cap ring), RiverScene, PodiumScene
  src/store.ts          zustand store (room / match / quiz / card offer / effects / toasts / combat projectiles, ripples, bumps; #14 spectator state: isSpectator, spectatingId, leaderboardOpen)
  src/lib/standings.ts  #14 one race-order standings helper (computeStandings / pickSpectateTarget) for the HUD track, rank pill, live leaderboard and the spectate target
  src/socket.ts         Socket.io client + event → store wiring + ack helpers
  src/sim.ts            Mutable per-frame state of the local duck incl. the seeded layout (no React re-renders)
server/                 Node + Socket.io (authoritative)
  src/index.ts          Express static + Socket.io bootstrap
  src/rooms.ts          Room / match state machine, quiz scheduler, card offers, bots, obstacle sim, duck bumps + projectiles, portal teleports, rankings
  src/handlers.ts       Socket event handlers & permissions (host-only actions)
  test/e2e.mjs          End-to-end protocol test (95 checks incl. #12 race-order ranking + #14 host spectator / forceEnd + --timeout-mode + --combat-mode 55; TEST_HOOKS=1 enables test:finishBot / test:armWeapon / test:resetFighter / test:portal / test:portalCooldown / test:portalSites)
  test/layout.test.mjs  River generator + constants + portals + render-budget + quiz-pacing + #12 ranking/FX-budget + #13 zero-freeze rocket-fire + #14 spectator / leaderboard / forceEnd source-scan unit test (143 checks: determinism, clear gaps, bounds, hit tests, biome zones, mines/paddles/ice/ramps, meteors & wind, card pools, combat constants, mine look, portal phases / outcome bounds / clamps)
  test/probes/          Playwright browser probes (combat incl. #11 markers / tags / #12 36-particle cap, quiz pacing #11b, rocket frame-time #13, spectator mode + leaderboard + Kết thúc sớm #14, mine look, #10 FX screenshots)
scripts/dev.mjs         Runs server + client together for development
```

---

## ❓ Question bank schema

`shared/questions.json` is loaded by the server at start-up and is the single source of truth
(the client never bundles it; the host receives it in the lobby editor).

```json
[
  {
    "id": 1,
    "question": "Nội dung câu hỏi sẽ hiển thị ở đây?",
    "options": ["Đáp án A", "Đáp án B", "Đáp án C", "Đáp án D"],
    "correctIndex": 0
  }
]
```

Rules enforced by `validateQuestions()` (server + client): a non-empty array (≤ 300 items), each item with a
non-empty `question`, exactly **4** non-empty `options`, and an integer `correctIndex` in `0–3`. `id` is optional
(ids are re-assigned sequentially). Questions are shuffled per match and reshuffled when exhausted.

Two ways to use your own bank:
1. Replace `shared/questions.json` and restart the server, **or**
2. As the host in the lobby: paste JSON / **Tải tệp .json** → **Áp dụng** (per-room, no restart).

---

## 🔌 Multiplayer protocol (summary)

| Direction | Event | Purpose |
|---|---|---|
| → | `room:create` / `room:join` / `room:rejoin` / `room:leave` | membership (acks with Vietnamese errors) |
| → | `room:addBot` / `room:removeBot` / `room:setQuestions` / `room:resetQuestions` / `room:start` / `match:restart` / `room:lobby` / `match:forceEnd` | host-only actions (`match:forceEnd` = **Kết thúc sớm**: racing only, ack; ends the match with `reason: forceEnd`, #14) |
| → | `room:setSpectating` `{spectate: boolean}` (ack) | any human, **lobby only**, on themselves: race or watch (#14). The creator starts as a spectator (`isSpectator: true`); non-hosts default to racing |
| → | `player:state` `{x, progress, speed, portal?}` ~12 Hz | local duck position; `portal: siteId` = "I just swam into active gate #siteId" → the server authorises the teleport (below) |
| → | `quiz:answer` `{questionId, index}` | answer |
| → | `cards:pick` `{pickId, kind}` | pick one of the three offered mystery cards (`kind` must be in the offer) |
| → | `shield:consumed` | the local shield absorbed a log hit (client-side collision) → server clears it |
| → | `combat:fire` `{kind}` (ack `{ok, id}`) | launch the armed *Tên Lửa Nước* / *Súng Sóng Âm* (rejected without an armed item, one shot each; armed items never expire) |
| → | `clock:sync` (ack) | clock offset for countdown accuracy |
| ← | `room:update` | lobby state (question bank only to the host; `isSpectator` per player, #14) |
| ← | `match:start` | lanes, track size, countdown/end timestamps, **`seed`** for the shared river layout (`resume` on reconnect) |
| ← | `players:states` ~15 Hz | snapshot incl. active effects & shield — the **same full feed goes to spectators**; `offline: true` marks a disconnected human (#14) |
| ← | `quiz:question` / `quiz:ended` | synchronized quiz lifecycle |
| ← | `quiz:result` | sent to *you* on answer/timeout: `correct`, `correctIndex`, **`cards[3]`** (buff or debuff pool), `pickId`, `nextQuizAt` (#11b) — no instant effect anymore |
| ← | `cards:applied` | confirmation after a pick (or the server's 4.5 s auto-pick): `effect`, `blocked`, `targetNickname`, `auto` |
| ← | `effect:applied` | siphon victim / shield block / combat stun (`stun`, `by`) & combat slow (`slow`, `durationMs` 3200 = rocket, 2500 = sonic) / weapon armed (`durationMs 0`) / sonic recoil (`recoil`, `durationMs 1200`, `by` = shooter) |
| ← | `combat:spawn` `{id, kind: rocket\|sonic\|egg, ownerId, x, z, targetId, heading?, t}` (`heading` = rocket launch direction, 0 = forward, ±π = rear-lock) · `combat:remove` `{id, x, z, hit, victimId}` · `combat:hit` `{kind, victimId, byId, x, z, blocked, push}` | server-side projectiles & hits → rockets/eggs/ripples/bursts on every client |
| ← | `bump:hit` `{aId, bId, x, z, dir, heavy, rammerId}` | duck–duck bump (sparks + `BUMP!` label + recoil) |
| ← | `portal:teleport` `{playerId, nickname, siteId, kind: forward\|lateral\|back, dz, x, z, progress, fromX, fromZ, t}` | a duck went through a Cổng Dịch Chuyển — everyone renders departure/arrival bursts; the moved duck also snaps its local position, gets the 1.2 s grace, 3.5 s cooldown, warp flash + toast |
| ← | `player:finished` / `player:left` / `match:end` | results & rankings (`match:end.reason`: `finish` \| `timeout` \| `forceEnd`, #14) |

The server is authoritative for timing, answers, card offers, effects, **bumps and projectiles**, bots, finish detection
and rankings; each client simulates only its own duck (including obstacle collisions against the seeded layout) and
interpolates the others (with light dead-reckoning). With `TEST_HOOKS=1` the server also accepts `test:finishBot`,
`test:armWeapon {kind, playerId?}` and `test:resetFighter {playerId?}` for the automated combat tests.

---

## 🎛️ Tuning

Everything lives in `shared/constants.ts`: `MATCH_DURATION_MS` (5 min hard limit), `QUIZ_INTERVAL_MS` (7 s), `QUIZ_WINDOW_MS`, `QUIZ_FLASH_MS`,
`TRACK_LENGTH` (1 800 m ≈ 3 min of racing), `BASE_SPEED`, `STEER_SPEED`, `MAX_PLAYERS` (30), `RIVER_WIDTH_SCALE` (2.2), the whirlpool suction
(`WHIRL_PULL_RADIUS_MULT` 2.5, `WHIRL_PULL_RATIO` 0.8, `WHIRL_SPEED_MULT`, `WHIRL_CORE_SLOW_MULT` / `_MS`, `WHIRL_CORE_SHOVE_M`,
`WHIRL_SPIN_MS`), rocks (`ROCK_STUN_MS` 1.5 s, `ROCK_KNOCKBACK_M` 1.5, `ROCK_GRACE_MS` 1 s, `ROCK_HIT_COOLDOWN_MS`),
moving logs (`MOVING_LOG_SHARE`, `MOVING_LOG_SPEED_MIN` / `_MAX`, `MOVING_LOG_MAX_VX`), the `CAMERA` rig
(fov 70, back 13 m, height 7 m, look-ahead 20 m, +22° turbo FOV kick — all widened further on wide rivers),
the `NAMETAG` decluttering thresholds, effect `DURATIONS` / `SPEED_MULT`, the card pools
`BUFF_CARDS` / `DEBUFF_CARDS` and `CARD_PICK_MS` / `CARD_REVEAL_MS` / `CARD_FALLBACK_MS`, the obstacle tunables
(`LOG_STUMBLE_MS`, `LOG_SPEED_MULT`, `LOG_KNOCKBACK_M`, `ZONE_SPEED_MULT`, `PAD_DURATION_MS`, `PAD_SPEED_MULT`,
`WHIRL_PUSH`, `WHIRL_SPEED_MULT`, `OBSTACLE_COOLDOWN_MS`), colours, bot names. The river *shape* rules
(wave spacing, gap width, hazard mix) live in `shared/obstacles.ts`.

Server env overrides (handy for testing): `PORT`, `MATCH_DURATION_MS`, `QUIZ_INTERVAL_MS`.

Design notes:
- *Every 7 s of active racing* (Update #10, was 10 s): the question scheduler only counts time while no question is open, so
  buffs actually matter. **Update #11b**: the window closes as soon as every *connected* human has answered **and
  resolved the card offer** (`maybeCloseQuiz`), i.e. the countdown starts at the last pick — not 1.5 s after the last
  answer and never after a buff/debuff duration; bots still thinking at that point answer with their planned result
  instead of timing out, and the client already gets a `nextQuizAt` estimate with `quiz:result` so the badge can
  show the (window-bound) wait while slower players read.
- *Cards instead of instant effects*: the result only tells you right/wrong; the actual buff/debuff comes from the
  card you pick, so a correct answer is never wasted and a wrong one still lets you see what hit you. The client
  auto-picks at 3 s, the server falls back to a random card at 4.5 s (stalled tab / disconnect).
- *Shield*: with 10 s between questions a short shield never blocked anything, so it lasts **45 s** and is consumed
  by the first debuff card **or** the first log hit (the client reports `shield:consumed` for the latter).
- *Same river for everyone*: the layout is a pure function of `seed = hash(roomCode:matchId)`, so clients render and
  collide locally without the server streaming obstacles; bots run the identical collision code server-side.
- *Deterministic moving logs*: every client derives the log positions from `matchElapsed = now − countdownEndsAt`
  (clock-synced) and the seed via `obstacleX()` in `shared/types.ts`; the bots use the identical function, so no
  positions are ever sent over the wire and all 30 players see the same river.
- *Whirlpool fairness*: suction is capped at 80 % of the steering speed so a attentive player can always power out
  of the outer ring; the core hit (spin + −45 %) is on the same per-obstacle cooldown as a log hit and is blocked
  by the shield.
- *Quizzes while racing*: collisions stay active during a question because steering stays active; the quiz banner
  is translucent and docked under the progress bar for exactly that reason, and nametags hide during it.
- *Rock vs lily*: `queryObstacles()` returns `zones` (anything that slows) *and* `rocks` (solid only). Clients and
  bots apply the stun/knock-back/grace from the same constants, so a 30-player field stays consistent.
- *Monotonic progress*: the server rejects backwards position reports, except the ≤ 2 m knock-back from a log.
- **Track scales with the field**: river width = 2.2 × (2.2 × players + 2 m), clamped to 35–106 m (≈ 3.5 m per lane,
  10–12 ducks side by side at 20–30 players). Wave counts scale with it — more gaps, more hazards, more pads — while
  the per-wave guarantees (gap width ≥ 3.4 m, ≥ 2 m between gaps, predecessor within 9 m) stay fixed.
- **Camera**: a slightly higher / further-back rig with a 70° FOV, widened again with river width so the full river
  and the next wave are visible early. Start/finish arches are 14 m tall so the banner never crosses the view.
- **Duck-to-duck bumping** (server, 50 Hz): `BUMP_RADIUS 1.5 m`, separation 0.9 m, impulse 2.4 m/s (5.2 m/s heavy),
  `BUMP_IMMUNITY_MS 800`, recoil decays at 6 /s, fx 0.7 s. **Combat**: rocket speed 26 m/s, turn rate 3.2 rad/s, range
  45 m ahead (`ROCKET_RANGE_M`) / 50 m behind (`ROCKET_REAR_RANGE_M`), hit radius 1.4 m, stun 1.2 s + slow ×0.8 for
  2 s; sonic radius 10 m (`SONIC_RANGE_M`, 360°), push 5.5 m/s, slow ×0.7 for 2.5 s, wave 0.6 s, shooter recoil
  ×1.25 for 1.2 s (`SONIC_RECOIL_MULT` / `SONIC_RECOIL_MS`); egg 2.6 m behind, radius 1 m, stun 1.5 s, arms after
  0.6 s, lives 25 s; **armed items never expire** (`DURATIONS.rocket/sonic = 0`). Mù Đường lasts 4 s
  (`DURATIONS.mud 4000`, 10 splats at opacity 0.94, hand-wipeable). Mines blink every `MINE_BLINK_MS 1100`.
  **Explosive FX (Update #10, slimmed in #12)** are cosmetic-only: warhead `FX_ROCKET_WARHEAD_R 0.42`, twin-spiral trail
  `FX_ROCKET_TRAIL_N 16 × 2`, one expanding shockwave **ring** to `FX_ROCKET_BLAST_R 5.2` over `FX_ROCKET_BLAST_MS 700`
  with `FX_ROCKET_DROPLETS 8` (= `FX_BURST_PARTICLES`), camera nudge `FX_ROCKET_SHAKE 0.5` within `FX_ROCKET_SHAKE_RADIUS 12`, cyan flash
  `FX_ROCKET_FLASH_MS 420`, `BÙM!` popup `FX_IMPACT_LABEL_MS 1100`, launch kick `FX_ROCKET_KICK 0.55`;
  sonic `FX_SONIC_RINGS 3` staggered `FX_SONIC_RING_STAGGER_MS 140`, spray `FX_SONIC_SPRAY 8`, recoil
  shake `FX_SONIC_SHAKE 0.9`, victim flash `FX_SONIC_VICTIM_FLASH_MS 380`; egg `FX_EGG_FRAGMENTS 8`,
  `FX_EGG_BURST_MS 800`, `FX_EGG_SHAKE 1.2`. **Portals (Update #10)**: `PORTAL_WARNING_MS 2000`,
  `PORTAL_ACTIVE_MS 8000`, period 16–26 s, `PORTAL_RADIUS 2.4`, `PORTAL_SPACING 95` (first at 120 m, none in
  the last 60 m), `PORTAL_COOLDOWN_MS 3500`, `PORTAL_GRACE_MS 1200`, forward `20–45 m` / lateral `0–12 m` /
  back `15–28 m` with `PORTAL_ODDS` 50/30/20 and `PORTAL_FINISH_CLAMP_M 50`; the site list + outcome roll are
  pure functions in `shared/portals.ts` (same seed → same gates and same warps on the server and every client).
  **Rendering budget (Update #11, tightened in #12)**: `MAX_DPR 1.5`, `RENDER_WINDOW { behind 25, ahead 130 }`, `PARTICLE_CAP 36`
  (drop-oldest; was 100), `FX_BURST_PARTICLES 8`, `FX_POOL_ROCKETS 4`, `FX_POOL_RINGS 4`, `WEATHER_PARTICLES 25`,
  `METEOR_MAX_ACTIVE 4`, `SFX_COOLDOWN_MS 80`, `SNAPSHOT_INTERVAL_MS 66`, `NAMETAG { maxVisible 6, range 45, fadeStart 12, minOpacity 0.35,
  minScale 0.75, centerHalfWidth 2.6, centerFadeOpacity 0.18, leaders 3 }`, `SELF_MARKER` (halo `#FACC15` ring
  1.05–1.32 at y 0.03 + chevron, crown scale 0.72, warm rim) — all in `shared/constants.ts`.
  **Zero-freeze rocket fire (Update #13)**: every dt-integrating `useFrame` uses `dt = Math.min(rawDt, 0.05)` on
  the monotonic `performance.now()` clock; no dynamic lights in the race scene; the rocket model is built from
  module-level constants (`ROCKET_*_GEO/MAT`, `TRAIL_GEOS/MAT` in `Combat.tsx`) shared by the pool; `sfx`
  pre-generates one 1 s noise buffer (`makeNoiseBuffer`) and `fire()` uses 1 noise slice + ≤ 2 oscillators;
  `<Precompile />` = `gl.compile` + one warm-up render of the whole graph (cost on `sim.shadersCompiledMs`).

---

## ✅ Tests

```bash
cd server
node --import tsx test/layout.test.mjs                              # river generator: determinism, multi-gap waves, scaling 2→30 players, bounds, hit tests, #12 ranking comparator + meteor ≤ 4 guarantee + FX caps, moving/crossing logs, mines, paddles, ice strips, ramps, biome zone rules, wind/meteor determinism, card pools & combat constants, mine look, #9 weapon persistence / rear-lock / 360, #13 no dynamic lights / static rocket assets / 0.05 s dt clamp / sfx budget / warm-up render° sonic / mud overlay wiring, #10 1800 m scaling (waves ×1.5, 4 biomes, meteors) + portals (deterministic sites, 2 s warning → 8 s active cycle, catch radius, 50/30/20 odds, outcome ranges, finish/start clamps, toasts) + FX wiring + #11 render budget (no <Html> labels, sprite pools, dpr ≤ 1.5, no shadow maps, window culling, shared geometry, particle cap, snapshot cadence / rounding) + #11b quiz pacing (close on the last card pick, `nextQuizAt` in `quiz:result`, badge only after the cards) (113 checks)

PORT=3002 MATCH_DURATION_MS=90000 QUIZ_INTERVAL_MS=1500 TEST_HOOKS=1 node --import tsx src/index.ts &
TEST_URL=http://localhost:3002 node test/e2e.mjs                 # lobby, quiz → cards, shield block, auto-pick, wobble, obstacles seed, 1st place ≠ end, finished players frozen out of quizzes, all-finished → podium, restart, rejoin, host migration + #14 spectator mode (creator = spectator, no lane / no quiz / no input, 30-cap on racers only, non-host forceEnd rejected, host forceEnd → podium on both pages) (95 checks)
node /tmp/pw/probe17.mjs                                           # in-browser probe (Playwright, TEST_HOOKS server): 4 biome screenshots, sandstorm/blizzard gust physics + HUD badge, no gust outside desert/glacier, mine/paddle/ice/crossing-log/ramp screenshots, ice boost (+45 %, low grip), ramp arc (y > 0), meteor warning → fall → impact, meteor stun toast
# (restart the server with MATCH_DURATION_MS=8000 first)
TEST_URL=http://localhost:3002 node test/e2e.mjs --timeout-mode  # 5-minute-limit path (shortened): unfinished racers ranked by distance
TEST_URL=http://localhost:3002 node test/e2e.mjs --combat-mode   # Requests #8–#9: duck bumps + 0.8 s immunity + heavy ram, rocket (cone targeting, 1.2 s stun + −20 % slow, single-shot, miss expiry, shield absorb, **rear-lock when you lead**, straight shot when alone), sonic (shove + −30 % slow for 2.5 s, out-of-range, **360° hits a duck behind**, **shooter recoil effect**), thorny egg (drop, owner-safe, trip → 1.5 s stun), 5-card pools + 20 % egg, Rò Rỉ / **Mù Đường 4 s**, **armed weapon persists ≥ 20 s across quiz rounds until fired**, #10 **portals** (17 sites on the 1 800 m track, 24 forced jumps inside every bound, `portal:teleport` broadcast shape, all three outcomes occur, forward warp 70 m before the line lands exactly 50 m before it, no negative progress, 3.5 s cooldown blocks a second jump then re-arms, a client-requested jump through a gate it is not inside is rejected, plain backward progress still discarded) (55 checks) — run it against a DEFAULT 5-minute server, not the shortened one
PW_DIR=/tmp/pw node test/probes/combat.probe.mjs                  # in-browser combat probe (Playwright; see header) (2 pages = host + guest): bump + BUMP! sprite label in view (no DOM) + 0.8 s immunity, Space → rocket armed/homed/hit (stun + slow toasts, single-shot), 360° sonic shove + slow + recoil timer, egg drop → trip, Mù Đường (10 splats, opacity ≥ 0.93, ≥ 55 % sightline coverage, hand-wipe), Rò Rỉ −20 %, rear-lock rocket stuns a pursuer 12 m behind, remote weapon badge, #10 rocket FX (muzzle flash + camera kick on launch, blast + cyan flash + shake + BÙM! on impact), sonic FX (≥ 2 rings visible, recoil shake, victim white flash), egg burst, portal (telegraph ring + vortex torus render, forced warp moves the local duck, grace + cooldown + warp flash + toast + departure/arrival bursts), #11 self-markers (no `· Bạn` DOM pill, halo + chevron + crown + rim under the sightline), opponent tags (shown 10 m ahead · hidden 60 m ahead · hidden behind · faded over the centre lane), strict 36-particle cap (#12), rocket impact = ring + nudge (19 steps)
PW_DIR=/tmp/pw node test/probes/fx-shots.probe.mjs                 # #10 FX screenshots (82–89): freezes each burst mid-animation so the 1–2 fps headless renderer lands inside it
PW_DIR=/tmp/pw node test/probes/rocket-raf.probe.mjs                # #13 frame-time probe (Playwright, TEST_HOOKS server, 480×300 → ≥ 2 fps headless): Space → spawn → impact → stun, 3 rockets incl. two in the air at once; rAF deltas + main-thread heartbeat gaps + gl.render cost + long tasks per window vs the page's own pre-fire baseline (715 ms stall on the #12 build, ≤ 29 ms on #13); PW_VIEWPORT / PW_WARMUP_MS override the defaults
# CLIENT_DIST=/path/to/candidate/build lets a :3002 test server serve another build than client/dist (keep :3001 on the verified one)
# #14: restart the :3002 server with QUIZ_INTERVAL_MS=1500 (the quiz step needs a question within the probe's window)
PW_DIR=/tmp/pw node test/probes/spectator.probe.mjs                # #14 spectator mode (Playwright, TEST_HOOKS server, host + guest + 2 bots): lobby badge / toggle / counts, spectator enters the game without a duck, leaderboard + banner + Trước / Tiếp, culling anchor on the watched duck, no quiz for the spectator, click-to-spectate + cycle + collapse, 2-step Kết thúc sớm → podium on both pages, no console errors (screenshots 97–98)
PW_DIR=/tmp/pw node test/probes/quiz-pacing.probe.mjs               # #11b quiz pacing (default 7 s server): no badge while the cards are up, quiz:ended ≤ 1 s after the pick, badge 3–7 s right after the cards, next question ≈ 7 s after the pick (2 rounds, screenshot 93)
node test/probes/mine-look.probe.mjs                              # mine look: body emissive blinks 0.15 ↔ 1.0 on a 1.1 s cadence, lit/dark screenshots
# #12 in e2e.mjs (main mode): a third match where the host answers WRONG and crosses first while guest2 answers RIGHT and
# crosses last → rankings[0] = host with fewer correct answers; standings ascend strictly by finishMs (places 1..n)
PW_DIR=/tmp/pw node test/probes/combat.probe.mjs                  # also writes screenshots 90 (self-markers) and 91 (opponent tag)
```

---

## 📝 Changelog

- **Update #14** — **Host / admin spectator mode, clickable live leaderboard, "Kết thúc sớm".**
  *Spectator = a real role, not a hidden duck:* `Player.isSpectator` (server) / `PlayerInfo.isSpectator`
  (lobby) — `room:create` adds the creator with `addHuman(…, spectator = true)`; `Room.racers` =
  active humans + bots minus spectators feeds **everything a racer does**: lanes, `participants`,
  `MIN_PLAYERS` / `MAX_PLAYERS` (30 racers + 1 host spectator), the `addBot` cap, `liveRacers()`,
  bumps, weapon targeting, `allFinished()`, `buildRankings()` and the per-socket `quiz:question`
  (`startQuiz` skips spectator sockets; a reconnecting spectator gets no question either). Spectators
  still `socketsJoin(matchRoom)` so they receive `match:start` (`resume: undefined`), the full
  `players:states` (~15 Hz, now with `offline: true` for disconnected humans), `combat:*`, `bump:hit`,
  `portal:teleport`, `player:finished` and `match:end`. `room:setSpectating {spectate}` (any human,
  lobby only, on themselves; non-boolean → "Tham số không hợp lệ.", mid-race → "Không thể đổi khi
  trận đấu đang diễn ra.") backs the lobby toggle **🦆 Chủ phòng tham gia đua** (TẮT = watch, the
  default for the host). *Client:* `store.setMatch` derives `isSpectator` from "my id is not in
  `match.payload.players`" and calls `startSpectatorSim()`; `sim.spectator` makes `Sim.tsx`'s frame
  loop run `spectatorFrame` (drives `sim.x / z / progress / speed` from the watched snapshot with the
  same dead-reckoning as `RemoteDuck`, eases at 12/s, **snaps on a target switch or a > 12 m gap**,
  never `setState` in `useFrame` — the rare auto-switch is deferred with `setTimeout(…, 0)`), so the
  **camera, the −25 / +130 m culling window, biomes and weather all anchor on the watched duck**.
  `RiverScene` renders no `LocalDuck` for a spectator and every racer as a `RemoteDuck`.
  `lib/standings.ts` is the single race-order standings source (`computeStandings` on the shared
  `compareRankings`, `pickSpectateTarget` = current #1 still racing, else next); it feeds the HUD
  track, the rank pill (👁 Quan sát for a spectator), the **Bảng Xếp Hạng** panel (left, semi-transparent,
  collapsible, scrollable; rank badge · colour · nickname · % or Đã về đích · 🛡️ 💫 🐌 🚀 📣 💤; **click
  a row → `setSpectating(id)`**, highlighted) and the **👀 Đang theo dõi: Tên · Hạng #N** banner with
  ◀ Trước / Tiếp ▶ (`cycleSpectate`, rank order, wraps around). Hidden for spectators: fire button,
  cards, quiz modal, touch steering, buff badges, environment / portal chips, the finished panel.
  `onSnapshot` / `onPlayerLeft` move off an offline or gone target. *"Kết thúc sớm":* `match:forceEnd`
  (ack) → `Room.forceEnd` (non-host → "Chỉ chủ phòng mới có thể kết thúc trận đấu sớm.", no race →
  "Không có trận đấu đang diễn ra.") → `endMatch('forceEnd')` → the shared race-order ranking
  (finished by `finishTimeMs`, then unfinished incl. disconnected by `progress`) → podium on every
  page ("Chủ phòng đã kết thúc trận đấu sớm", `KẾT THÚC SỚM! 🏁`). The HUD button is host-only and
  racing-only, 2-step (`Xác nhận kết thúc?` for 3 s, `onPointerDown` prevented so the click never
  reaches the canvas). *Tests:* layout **143** (+8 source-scan checks), e2e main **95** (+17: creator
  spectator, joiners race, 3 racers / no lane / no resume for the host, snapshots without the host,
  no quiz to the spectator, spectator input / fire ignored, non-host forceEnd rejected, host forceEnd →
  both pages `reason = forceEnd`, podium `1. Finisher · 2. guest 42 % · 3. bot`, re-forceEnd rejected,
  lobby return, mid-race toggle rejected), new `spectator.probe.mjs` **8 / 8**, combat 19 / 19,
  pacing 11 / 11, rocket-raf 6 / 6 — all green on the shipped build.
- **Update #13** — **No multi-second freeze when firing the Water Rocket (`Space` / 🔥).**
  *Root cause (measured):* the launch path is cheap (store `set` + `sfx.fire()` + ack; no geometry / texture /
  light work), but the first rocket **impact** showed three materials for the very first time — the blast ring
  (`MeshBasicMaterial`, double-sided), the "BÙM!" sprite and the victim's stun stars — and three.js links a
  program **lazily on first use** (`WebGLProgram.onFirstUse` → `getProgramInfoLog` / `getShaderInfoLog` /
  uniform lookup = a synchronous GPU-process round trip; three's own comment: "It may cause a stall when it's
  first used"). `gl.compile()` alone does not prevent it. A GL-call hook in headless Chromium measured the stall
  inside `gl.render`: 0.7–3.5 s per new program on SwiftShader; a real GPU driver pays the same link, faster
  (tens to hundreds of ms × 3 programs) — the freeze you saw when the rocket hit. *Fix:* `<Precompile />` now
  follows `gl.compile` with **one warm-up render of the whole scene graph, every object visible and un-culled**
  (flags restored in `finally`, frame cleared so it never shows) — the first use of every program and every
  pooled texture upload happens during the countdown (cost on `sim.shadersCompiledMs`). The GL hook then records
  no call above 5 ms after the fire. *Hardening on the launch path:* (1) the 4 pooled rockets share module-level
  geometries / materials / trail buffers (`ROCKET_*_GEO/MAT`, `TRAIL_GEOS/MAT`) — nothing is created on spawn or
  in `useFrame`; (2) no `<pointLight>` / `<spotLight>` anywhere in `three/*.tsx` (a light-count change
  recompiles every material); (3) `dt = Math.min(rawDt, 0.05)` in every dt-integrating `useFrame` (Combat, Sim,
  CameraRig, RemoteDuck, Biomes3D, Effects, Podium), `performance.now()` only (no `Date.now()`), bounded homing
  wrap instead of `while`, FX frame loop wrapped in `try/catch` so an FX throw can never abort the Sim / camera
  subscribers; (4) `sfx`: one 1 s white-noise buffer generated once in `ensure()`, `noise()` plays a random
  slice of it, `fire()` = 1 noise slice + 2 oscillators, every node disconnected `onended`; the 80 ms cooldown
  stays. *Known trade-off:* below 20 fps the clamped `dt` lets the visual rocket trail the server-side impact
  point by a few metres (the blast still appears at the server position). *Tests:* layout 135 (+8), e2e main 78,
  combat 55, timeout 4, combat probe 19, pacing probe 11, **rocket-raf probe 6/6** (new: 3 rockets, two in the
  air at once; fails on the #12 build with a 715 ms main-thread stall at the first impact).
- **Update #12** — **Ranking 100 % by race order + no mid-race freezes.**
  *Ranking:* `buildRankings` used to push every entry with `place: 0` and sort finished ducks by participant
  insertion order (then `correct` as a tie-break), so the podium could list a later finisher above an earlier one.
  Now one pure comparator (`shared/ranking.ts`, used by the server's final rankings **and** the live HUD
  `Hạng X/Y`): finished first → ascending `finishMs` (crossing order only for same-millisecond ties) → unfinished by
  descending progress. Quiz accuracy is display-only (`X/Y đúng`). Verified in `layout.test.mjs` (comparator unit
  checks + server/client wiring) and in `e2e.mjs` (a third match: the host answers wrong and wins the race, guest2
  answers right and crosses last → host #1 with `correct 0 < 1`, standings strictly ascending by `finishMs`).
  *Freezes:* (1) a real bug — `Combat.tsx` still addressed the pooled rocket's core / glow / trail by child index
  (`children[0|3|4]`) from before `<RocketModel />` was extracted, so `core.material` was `undefined` and **a
  `TypeError` was thrown inside `useFrame` on every frame a rocket was in flight**, aborting the remaining frame
  subscribers (Sim, camera, …) = the stutter you saw whenever a rocket flew; parts are now resolved once by name.
  (2) Shader pre-warm: `<Precompile />` runs `gl.compile(scene, camera)` once after the scene graph is committed
  (≈ 0.2 s, logged on `sim.shadersCompiledMs`), so the first visible explosion / weather switch no longer compiles
  programs mid-race. (3) Budgets: `PARTICLE_CAP` 100 → **36**, every burst (rocket droplets, sonic spray, egg
  fragments, bump sparks, rock chips, mine/meteor burst, portal warp, meteor embers) emits **8**; the rocket blast
  dome + inner core became **one flat expanding shockwave ring** (`FX_POOL_RINGS 4`, module-level shared geometry);
  rocket pool 6 → **4** (`FX_POOL_ROCKETS`), trail 44 → 16 per spiral; meteors are a **fixed pool of 4 kits**
  (`METEOR_MAX_ACTIVE`) assigned to the live sites each frame, and the shared meteor schedule now guarantees
  **≤ 4 simultaneous meteors** (one period sized `n × 2.8 s / 4`, phases evenly spread); weather is **one pooled
  25-point cloud** (`WEATHER_PARTICLES`, was 420 + 700 + 260 points rewritten per frame) switched by material props;
  portal runes 26 → 10, suction 36 → 12, warp 30 → 8. (4) HUD: `ScreenFlashes` no longer runs a 40 ms React
  interval (CSS opacity keyframes only, 10 Hz HUD re-render decides mounting), `warp-flash` lost its
  `hue-rotate()` filter, `.sandstorm` no longer animates `background-position`; explosion shakes became nudges
  (rocket 1.6 → 0.5, mine 1 → 0.5 / 300 ms, meteor 1.4 → 0.6 / 400 ms). (5) `sfx`: one lazily created
  `AudioContext` (unchanged) + an **80 ms per-sound cooldown** (`SFX_COOLDOWN_MS`) on every public method.
  *Tests:* layout 127, e2e main 78 (+4), combat 55, timeout 4, combat probe 19 (portal wait = one full portal
  cycle; opponent-tag step auto-dismisses the quiz overlay that hides tags by design; leak check starts from the
  base speed because headless frames ease the speed too slowly), pacing probe 11.
- **Update #11b** — **The countdown to the next question starts right after the card pick.** The question now closes
  as soon as every *connected* player has answered and resolved the card offer (`maybeCloseQuiz`), so
  `nextQuizAt = last pick + 7 s` instead of "last answer + 1.5 s + 7 s" or the 20 s window; disconnected tabs and
  finished racers no longer hold a question open; bots still thinking at the close answer instead of timing out;
  `quiz:result` carries a `nextQuizAt` estimate and the HUD badge shows only once the cards are gone (never during
  the pick, never over the question). Buff/debuff durations never affected the schedule — the old badge simply
  appeared late, after the buff had run out, which looked like it. Also: two pre-existing flaky portal checks in
  `--combat-mode` (re-park rejected by the anti-regression rule / a lateral roll before the clamp test) and a
  late-registered guest waiter in the weapon-persistence loop made deterministic.
- **Update #11** — **60 FPS budget + self-markers**: the local duck's floating `… · Bạn` pill is gone — a flat golden
  waterline halo with a forward chevron, a compact golden crown and a warm rim highlight mark *you* (all under the
  sightline); opponent tags are pooled sprites for the closest 6 ducks within 45 m ahead only, fading over the centre
  lane. `BUMP!` / `BÙM!` are sprites too (zero `<Html>` nodes in the scene); dpr ≤ 1.5, no stencil, no real-time
  shadow maps (blob shadows); −25 / +130 m active-window culling for every track object; shared geometries /
  Lambert materials, merged duck meshes, instanced clouds; one global 100-particle ring (drop-oldest) for every burst
  incl. meteor embers and portal warps; ref-only frame loops; `players:states` at ≈ 15 Hz rounded to 2 decimals.
  Headless draw calls at 30 players: **437 → 335**.
- **Update #10** — **Explosive weapon FX** (bigger glowing warhead + twin-spiral water-jet trail + muzzle flash & camera
  kick; rocket impact = water shockwave dome + 34 radial droplets + cyan screen flash + strong shake + floating
  `BÙM!`; sonic = 3 staggered concentric rings + rising spray + recoil shake + white flash on knocked-back ducks;
  egg = fiery crimson/amber burst with flying spiky shell fragments; deeper sub-bass / splash / whoosh Web Audio
  layers). **Track 1 200 → 1 800 m** (≈ 3 min; waves, hazards, meteors and portals scale automatically, biomes stay
  at 25/50/75 %) and **quiz every 7 s** (was 10 s). **Cổng Dịch Chuyển Ngẫu Nhiên**: seeded portal sites with a 2 s
  violet/cyan magic-circle + light-beam telegraph, an 8 s rotating vortex gate, server-authoritative warps
  (50 % +20…+45 m · 30 % lateral scramble · 20 % −15…−28 m; never into the last 50 m, never before the start),
  1.2 s landing immunity, 3.5 s cooldown, departure/arrival bursts + warp flash + toast.
- **Update #9** — Mù Đường is a real blind now (4 s, 10 thick near-opaque splatters with drip trails over the centre /
  upper-centre of the view, each one hand-wipeable by click/tap; keyboard-only players stay blind the full 4 s); armed
  weapons **no longer expire** (the 20 s timer and its HUD bar are gone — a rocket/sonic gun waits until fired, picking
  another weapon card replaces it); weapons work from **1st place**: Tên Lửa Nước **rear-locks onto the closest pursuer
  ≤ 50 m behind** (leader → pursuer → straight ahead), Súng Sóng Âm is a **360° 10 m shockwave** (−30 % for 2.5 s) whose
  recoil gives the shooter **+25 % for 1.2 s**.
- **Update #8** — elastic Đẩy Nhau with BUMP! labels, heavy ram + 0.8 s pair immunity, Tên Lửa Nước homing rocket,
  Súng Sóng Âm, Thả Trứng Gai, 5-cards-per-pool / 3 dealt, Rò Rỉ, Mù Đường, dark-red blinking mines.
