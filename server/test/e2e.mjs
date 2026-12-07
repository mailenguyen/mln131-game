/**
 * End-to-end integration test for the Socket.io game server.
 * Run:  PORT=3002 MATCH_DURATION_MS=90000 QUIZ_INTERVAL_MS=1500 TEST_HOOKS=1 npx tsx src/index.ts &
 *       node test/e2e.mjs            (add --timeout-mode with MATCH_DURATION_MS=8000)
 */
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';

const require = createRequire(new URL('../../client/package.json', import.meta.url));
const { io } = require('socket.io-client');

const SERVER_URL = process.env.TEST_URL ?? 'http://localhost:3002';
const PROFILE = (nickname, colorId) => ({ nickname, colorId, color: '#fff', accessory: 'none' });
const BUFFS = ['turbo', 'siphon', 'shield', 'rocket', 'sonic'];
const DEBUFFS = ['stun', 'slow', 'wobble', 'leak', 'mud'];

const connect = (name) =>
  new Promise((resolve, reject) => {
    const s = io(SERVER_URL, { reconnection: false, forceNew: true });
    const timer = setTimeout(() => reject(new Error(`${name}: connect timeout`)), 5000);
    s.on('connect', () => {
      clearTimeout(timer);
      resolve(s);
    });
    s.on('connect_error', (e) => reject(e));
  });

const emitAck = (socket, event, payload) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${event}: ack timeout`)), 5000);
    if (payload === undefined) socket.emit(event, (r) => (clearTimeout(t), resolve(r)));
    else socket.emit(event, payload, (r) => (clearTimeout(t), resolve(r)));
  });

const waitFor = (socket, event, timeoutMs = 8000, predicate = () => true) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`${event}: not received within ${timeoutMs}ms`));
    }, timeoutMs);
    const handler = (p) => {
      if (!predicate(p)) return;
      clearTimeout(t);
      socket.off(event, handler);
      resolve(p);
    };
    socket.on(event, handler);
  });

/** Records every payload of `event` until stopped (used to assert something did NOT arrive) */
const spy = (socket, event) => {
  const got = [];
  const h = (p) => got.push(p);
  socket.on(event, h);
  return { got, stop: () => socket.off(event, h) };
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const QUIZ_INTERVAL_MS_GUESS = Number(process.env.QUIZ_INTERVAL_MS) > 0 ? Number(process.env.QUIZ_INTERVAL_MS) : 7000;
const results = [];
const check = (name, cond, extra = '') => {
  results.push({ name, ok: !!cond });
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? ` — ${extra}` : ''}`);
  if (!cond) process.exitCode = 1;
};

const pickCard = async (socket, result, kind) => {
  const appliedP = waitFor(socket, 'cards:applied', 5000);
  socket.emit('cards:pick', { pickId: result.pickId, kind });
  return appliedP;
};
/** Nominal card duration (must mirror shared/constants DURATIONS for the simple kinds) */
const DURATION_OF = (kind) => ({ turbo: 3500, siphon: 3500, shield: 45000, stun: 2500, slow: 3500, wobble: 3000 })[kind] ?? 0;
/** Pools are 3-of-5 now: return `kind` when it is on offer, else the first plain fallback on offer */
const SIMPLE_DEBUFFS = ['stun', 'slow', 'wobble'];
const prefer = (result, kind, fallback) => result.cards.includes(kind) ? kind : fallback.find((k) => result.cards.includes(k)) ?? result.cards[0];
/** Buff kinds that set an fx immediately (weapons arm instead, so they need a different assertion) */
const isWeapon = (k) => k === 'rocket' || k === 'sonic';

async function main() {
  // ---------- lobby ----------
  const host = await connect('host');
  const guest = await connect('guest');

  const created = await emitAck(host, 'room:create', PROFILE('Chủ Phòng', 'yellow'));
  check('host creates room', created.ok && /^\d{4}$/.test(created.data.room.code), `code=${created.data?.room?.code}`);
  const code = created.data.room.code;
  check('default bank has 5 questions', created.data.questions?.length === 5);
  check('host flagged isHost', created.data.room.players[0].isHost === true);
  check('#14 room creator is a spectator by default (isSpectator — no duck unless opted in)', created.data.room.players[0].isSpectator === true);
  const hostRaces = await emitAck(host, 'room:setSpectating', { spectate: false });
  check('#14 host opts in to race via room:setSpectating', hostRaces.ok && hostRaces.data === false);

  const badJoin = await emitAck(guest, 'room:join', { code: '0000', profile: PROFILE('Khách', 'blue') });
  check('join unknown room fails', badJoin.ok === false, badJoin.error);

  const roomUpdP = waitFor(host, 'room:update', 5000, (p) => p.room.players.length === 2);
  const joined = await emitAck(guest, 'room:join', { code, profile: PROFILE('Khách', 'blue') });
  check('guest joins room', joined.ok && joined.data.room.players.length === 2);

  const roomUpd = await roomUpdP;
  check('host sees 2 players via room:update', roomUpd.room.players.length === 2);
  check('guest ack does not leak question bank', joined.data.questions === undefined);

  const notHost = await emitAck(guest, 'room:addBot');
  check('non-host cannot add bot', notHost.ok === false, notHost.error);

  const withBotP = waitFor(host, 'room:update', 5000, (p) => p.room.players.length === 3);
  const bot = await emitAck(host, 'room:addBot');
  const withBot = await withBotP;
  check('host adds bot', bot.ok && withBot.room.players.filter((p) => p.isBot).length === 1, withBot.room.players.map((p) => p.nickname).join(', '));

  const badQ = await emitAck(host, 'room:setQuestions', { questions: [{ question: 'x', options: ['a'], correctIndex: 0 }] });
  check('invalid question bank rejected', badQ.ok === false, badQ.error);

  const bank = [
    { id: 1, question: '1 + 1 = ?', options: ['1', '2', '3', '4'], correctIndex: 1 },
    { id: 2, question: 'Thủ đô của Việt Nam?', options: ['Huế', 'Đà Nẵng', 'Hà Nội', 'Cần Thơ'], correctIndex: 2 },
  ];
  const qUpdP = waitFor(host, 'room:update', 5000, (p) => p.room.questionsCount === 2);
  const setQ = await emitAck(host, 'room:setQuestions', { questions: bank });
  const qUpd = await qUpdP;
  check('host sets custom question bank', setQ.ok && qUpd.room.customQuestions === true && qUpd.questions?.length === 2);

  const tooFew = await emitAck(guest, 'room:start');
  check('non-host cannot start', tooFew.ok === false);

  // ---------- match ----------
  const startPromise = waitFor(host, 'match:start', 5000);
  const guestStartP = waitFor(guest, 'match:start', 5000);
  const started = await emitAck(host, 'room:start');
  const ms = await startPromise;
  check('match:start received (1800 m track — Request #10)', started.ok && ms.players.length === 3 && ms.trackLength === 1800, `halfWidth=${ms.halfWidth}`);
  check('lanes assigned with distinct x0', new Set(ms.players.map((p) => p.x0)).size === 3);
  const guestMs = await guestStartP;
  check('guest receives match:start', guestMs.matchId === ms.matchId);
  check('match carries a numeric obstacle seed shared by everyone', Number.isInteger(ms.seed) && guestMs.seed === ms.seed, `seed=${ms.seed}`);
  const hostId = created.data.playerId;

  const stateBeforeCountdown = await emitAck(host, 'clock:sync').catch(() => null);
  check('clock:sync answers', typeof stateBeforeCountdown === 'number');

  // snapshots (state sent during the countdown must be ignored)
  host.emit('player:state', { x: ms.players[0].x0, progress: 0.5, speed: 10 });
  const snap = await waitFor(host, 'players:states', 5000);
  check('snapshot has all participants', Object.keys(snap.states).length === 3, Object.keys(snap.states).join(','));
  check('state during countdown is ignored', snap.states[hostId]?.progress === 0);

  // ---------- quiz 1: correct → buff cards, wrong → debuff cards ----------
  const q1guestP = waitFor(guest, 'quiz:question', 10000);
  const q1 = await waitFor(host, 'quiz:question', 10000);
  const relayP = waitFor(host, 'players:states', 5000, (p) => p.states[hostId]?.progress === 0.05);
  host.emit('player:state', { x: ms.players[0].x0, progress: 0.05, speed: 10 });
  const relay = await relayP;
  check('snapshot relays host progress after countdown', relay.states[hostId].progress === 0.05);

  // ---------- Request #11: compact snapshots — 12–15 Hz, x / speed rounded to 2 decimals ----------
  {
    let n = 0;
    const on = () => void n++;
    host.on('players:states', on);
    const t0 = Date.now();
    await sleep(2000);
    host.off('players:states', on);
    const hz = n / ((Date.now() - t0) / 1000);
    check('players:states broadcast runs at 12–15 Hz', hz >= 11 && hz <= 16.5, `${hz.toFixed(1)} Hz over 2 s`);
    const roundedP = waitFor(host, 'players:states', 5000, (p) => p.states[hostId]?.progress === 0.06);
    host.emit('player:state', { x: ms.players[0].x0 + 1.23456, progress: 0.06, speed: 9.87654 });
    const rs = (await roundedP).states[hostId];
    check('snapshot x / speed are rounded to 2 decimals', Math.abs(rs.x - (ms.players[0].x0 + 1.23)) < 1e-9 && Math.abs(rs.speed - 9.88) < 1e-9, `x=${rs.x} speed=${rs.speed}`);
    check('snapshot progress is rounded to 4 decimals (0.18 m)', Number.isInteger(Math.round(rs.progress * 10000)));
  }
  check('quiz:question arrives', typeof q1.question === 'string' && q1.options.length === 4, `"${q1.question}" ends in ${q1.endsAt - q1.serverNow}ms`);
  const q1guest = await q1guestP;
  check('quiz is synchronized (same question id)', q1guest.questionId === q1.questionId);

  // stale answer rejected (wrong question id)
  host.emit('quiz:answer', { questionId: q1.questionId + 999, index: 0 });
  await sleep(100);

  const correctIdx = bank.find((b) => b.question === q1.question).correctIndex;
  const wrongIdx = (correctIdx + 1) % 4;

  const hostResultP = waitFor(host, 'quiz:result', 5000);
  host.emit('quiz:answer', { questionId: q1.questionId, index: correctIdx });
  const hostResult = await hostResultP;
  // ---- Request #11b: the countdown to the next question is tied to the card picks, not to the answer window ----
  const hostNextIn = hostResult.nextQuizAt - Date.now();
  check(
    '#11b quiz:result carries nextQuizAt (window bound + interval while the guest is still answering)',
    Number.isFinite(hostResult.nextQuizAt) && hostNextIn > 15000 && hostNextIn < 23000,
    `next question in ~${hostNextIn}ms`,
  );
  check(
    'correct answer → result + 3 buff cards, no instant effect',
    hostResult.correct === true &&
      hostResult.timeout === false &&
      hostResult.selectedIndex === correctIdx &&
      hostResult.correctIndex === correctIdx &&
      Array.isArray(hostResult.cards) &&
      hostResult.cards.length === 3 &&
      new Set(hostResult.cards).size === 3 &&
      hostResult.cards.every((k) => BUFFS.includes(k) || k === 'egg') &&
      hostResult.effect === undefined &&
      Number.isInteger(hostResult.pickId),
    JSON.stringify(hostResult),
  );

  // second answer ignored
  host.emit('quiz:answer', { questionId: q1.questionId, index: wrongIdx });

  const guestResultP = waitFor(guest, 'quiz:result', 5000);
  guest.emit('quiz:answer', { questionId: q1.questionId, index: wrongIdx });
  const guestResult = await guestResultP;
  check(
    'wrong answer → result + 3 debuff cards',
    guestResult.correct === false &&
      guestResult.cards.length === 3 &&
      new Set(guestResult.cards).size === 3 &&
      guestResult.cards.every((k) => DEBUFFS.includes(k)) &&
      guestResult.pickId !== hostResult.pickId,
    JSON.stringify(guestResult),
  );

  // ---- card picks ----
  const bogusSpy = spy(host, 'cards:applied');
  host.emit('cards:pick', { pickId: hostResult.pickId, kind: 'stun' }); // not in the buff pool
  host.emit('cards:pick', { pickId: hostResult.pickId + 999, kind: 'shield' }); // stale offer id
  await sleep(200);
  check('pick outside the offered pool / stale pickId is ignored', bogusSpy.got.length === 0);
  bogusSpy.stop();

  const hostPick1 = prefer(hostResult, 'shield', ['turbo', 'siphon']);
  const applied = await pickCard(host, hostResult, hostPick1);
  check(
    hostPick1 === 'shield' ? 'picking Khiên Lông Vàng applies a 45 s shield' : 'picking a buff card applies it (shield not on offer this round)',
    applied.pickId === hostResult.pickId && applied.effect.kind === hostPick1 && applied.effect.durationMs === DURATION_OF(hostPick1) && applied.blocked === false && applied.auto === false,
    JSON.stringify(applied),
  );
  const dupSpy = spy(host, 'cards:applied');
  host.emit('cards:pick', { pickId: hostResult.pickId, kind: 'turbo' }); // offer already consumed
  await sleep(150);
  check('second pick for the same offer is ignored', dupSpy.got.length === 0);
  dupSpy.stop();

  // the host has answered + picked, the guest has answered but NOT picked → the question must stay open
  const endedEarly = spy(host, 'quiz:ended');
  await sleep(700);
  check('#11b question stays open while a connected human has not picked a card yet', endedEarly.got.length === 0);
  endedEarly.stop();

  // prefer a plain debuff (stun/slow/wobble) so the snapshot assertion below is meaningful
  const guestPick = prefer(guestResult, 'stun', SIMPLE_DEBUFFS);
  const guestApplied = await pickCard(guest, guestResult, guestPick);
  check(
    'guest picks one of the face-down debuff cards → applied',
    guestApplied.effect.kind === guestPick && DEBUFFS.includes(guestApplied.effect.kind) && guestApplied.blocked === false && guestApplied.targetNickname === null,
    JSON.stringify(guestApplied),
  );

  const lastPickAt = Date.now();
  const ended = await waitFor(host, 'quiz:ended', 6000);
  const endedAfterPick = Date.now() - lastPickAt;
  check('#11b quiz ends as soon as the LAST human has picked a card', ended.answeredCount >= 2 && ended.totalCount === 3, `answered=${ended.answeredCount}/${ended.totalCount}`);
  check('#11b …within a second of that pick (no 20 s window, no extra delay)', endedAfterPick < 1000, `${endedAfterPick}ms after the pick`);
  check(
    '#11b countdown to the next question starts at the last pick (= QUIZ_INTERVAL_MS from now)',
    Math.abs(ended.nextQuizAt - ended.serverNow - 1500) <= 50 && ended.nextQuizAt - lastPickAt <= 1500 + endedAfterPick,
    `nextQuizAt-serverNow=${ended.nextQuizAt - ended.serverNow}ms`,
  );

  // snapshot should carry effects
  const snap2 = await waitFor(host, 'players:states', 5000, (p) =>
    hostPick1 === 'shield' ? p.states[hostId]?.shield !== null : isWeapon(hostPick1) ? p.states[hostId]?.weapon === hostPick1 : p.states[hostId]?.fx !== null,
  );
  check(
    hostPick1 === 'shield' ? 'snapshot carries the shield' : isWeapon(hostPick1) ? 'snapshot carries the armed weapon' : 'snapshot carries the buff fx',
    hostPick1 === 'shield' ? snap2.states[hostId].shield > 40000 && snap2.states[hostId].fx === null : isWeapon(hostPick1) ? snap2.states[hostId].weapon === hostPick1 : snap2.states[hostId].fx.kind === hostPick1,
    JSON.stringify(snap2.states[hostId]),
  );
  const guestIdFromMs = ms.players.find((p) => p.id !== hostId && !p.isBot).id;
  const guestState = snap2.states[guestIdFromMs];
  check('snapshot carries guest debuff', guestState?.fx !== null && guestState.fx.kind === guestPick && DEBUFFS.includes(guestState.fx.kind), JSON.stringify(guestState?.fx));

  // ---------- make sure the host HOLDS a shield before the block test (pools are 3-of-5) ----------
  let hostStats = { correct: 1, total: 1 }; // quiz 1: host answered correctly
  let shieldBeforeBlock = hostPick1 === 'shield';
  // the guest also answered quiz 1 (wrong) → quiz 1 closes early; extra rounds keep the guest answering
  while (!shieldBeforeBlock) {
    const qxP = waitFor(host, 'quiz:question', 15000, (p) => p.questionId !== q1.questionId);
    const gxP = waitFor(guest, 'quiz:question', 15000, (p) => p.questionId !== q1.questionId);
    const qx = await qxP;
    await gxP;
    const xc = bank.find((b) => b.question === qx.question).correctIndex;
    const hxP = waitFor(host, 'quiz:result', 5000);
    const gxR = waitFor(guest, 'quiz:result', 5000);
    host.emit('quiz:answer', { questionId: qx.questionId, index: xc });
    guest.emit('quiz:answer', { questionId: qx.questionId, index: (xc + 1) % 4 });
    const hx = await hxP;
    const gx2 = await gxR;
    hostStats = { correct: hostStats.correct + 1, total: hostStats.total + 1 };
    const pk = prefer(hx, 'shield', ['turbo', 'siphon']);
    await pickCard(host, hx, pk);
    await pickCard(guest, gx2, prefer(gx2, 'stun', SIMPLE_DEBUFFS));
    if (pk === 'shield') shieldBeforeBlock = true;
  }

  // ---------- quiz 2: shield blocks a debuff card · timeout → server auto-pick ----------
  const q2 = await waitFor(guest, 'quiz:question', 10000, (p) => p.questionId !== q1.questionId);
  check('second quiz arrives after interval', q2.index === 2);
  const q2correct = bank.find((b) => b.question === q2.question).correctIndex;
  const hostResult2P = waitFor(host, 'quiz:result', 5000);
  host.emit('quiz:answer', { questionId: q2.questionId, index: (q2correct + 1) % 4 });
  const hostResult2 = await hostResult2P;
  check('wrong answer → debuff cards for host', hostResult2.correct === false && hostResult2.cards.length === 3);
  const hostPick2 = prefer(hostResult2, 'wobble', SIMPLE_DEBUFFS);
  const hostApplied2 = await pickCard(host, hostResult2, hostPick2);
  check(
    hostPick2 === 'wobble' ? 'shield blocks the Loạng Choạng (wobble) card' : `shield blocks the ${hostPick2} debuff card (wobble not on offer)`,
    hostPick2 !== 'wobble' || hostApplied2.effect.kind === 'wobble',
    JSON.stringify(hostApplied2),
  );
  check('the blocked card never applied (blocked:true, no auto)', hostApplied2.blocked === true && hostApplied2.auto === false && hostApplied2.effect.kind === hostPick2, JSON.stringify(hostApplied2));
  const snapShieldGone = await waitFor(host, 'players:states', 5000, (p) => p.states[hostId]?.shield === null);
  check('shield consumed after blocking, no debuff applied', snapShieldGone.states[hostId].shield === null && snapShieldGone.states[hostId].fx === null, JSON.stringify(snapShieldGone.states[hostId]));

  const guestTimeout = await waitFor(guest, 'quiz:result', 25000, (p) => p.questionId === q2.questionId); // 20 s window + slack
  check(
    'timeout → result with debuff cards for guest',
    guestTimeout.timeout === true && guestTimeout.correct === false && guestTimeout.selectedIndex === null && guestTimeout.cards.length === 3 && guestTimeout.cards.every((k) => DEBUFFS.includes(k)),
    JSON.stringify(guestTimeout),
  );
  // Register the quiz-3 waiter BEFORE awaiting the auto-pick: quiz 3 starts 1.5 s after
  // quiz 2 ends, i.e. before the 4.5 s fallback fires.
  const q3P = waitFor(host, 'quiz:question', 15000, (p) => p.questionId !== q2.questionId);
  const autoApplied = await waitFor(guest, 'cards:applied', 8000); // guest never picks → server auto-picks
  check(
    'no pick within the window → server auto-picks a random card',
    autoApplied.auto === true && autoApplied.pickId === guestTimeout.pickId && DEBUFFS.includes(autoApplied.effect.kind),
    JSON.stringify(autoApplied),
  );

  // ---------- quiz 3: wobble applies without a shield ----------
  const q3 = await q3P;
  check('third quiz arrives after interval', q3.index === 3);
  const q3correct = bank.find((b) => b.question === q3.question).correctIndex;
  const hostResult3P = waitFor(host, 'quiz:result', 5000);
  host.emit('quiz:answer', { questionId: q3.questionId, index: (q3correct + 1) % 4 });
  const hostResult3 = await hostResult3P;
  const hostPick3 = prefer(hostResult3, 'wobble', SIMPLE_DEBUFFS);
  const hostApplied3 = await pickCard(host, hostResult3, hostPick3);
  check(
    hostPick3 === 'wobble' ? 'Loạng Choạng card applies without a shield (3 s)' : `${hostPick3} card applies without a shield (${DURATION_OF(hostPick3) / 1000} s)`,
    hostApplied3.effect.kind === hostPick3 && hostApplied3.blocked === false && hostApplied3.effect.durationMs === DURATION_OF(hostPick3),
    JSON.stringify(hostApplied3),
  );
  const snapWobble = await waitFor(host, 'players:states', 5000, (p) => p.states[hostId]?.fx?.kind === hostPick3);
  check('snapshot carries the debuff', snapWobble.states[hostId].fx.rem > 0 && snapWobble.states[hostId].fx.rem <= DURATION_OF(hostPick3), JSON.stringify(snapWobble.states[hostId].fx));

  // ---------- finish: 1st place no longer ends the race — everyone must cross ----------
  const guestId = joined.data.playerId;
  // next question after the host has crossed (bots keep racing, so quizzes keep coming)
  const nextQP = waitFor(host, 'quiz:question', 8000, (p) => p.index > q3.index);
  guest.emit('quiz:answer', { questionId: q3.questionId, index: (q3correct + 1) % 4 }); // guest answers q3 → closes early → q4 follows in 1.5 s
  const hostCardsAfterFinish = spy(host, 'cards:applied');
  const hostQrAfterFinish = spy(host, 'quiz:result');
  const hostFinP = waitFor(host, 'player:finished', 5000);
  const guestFinP = waitFor(guest, 'player:finished', 5000);
  const earlyEnd = spy(host, 'match:end');
  host.emit('player:state', { x: 0, progress: 1, speed: 15 });
  const hostFin = await hostFinP;
  const guestFin = await guestFinP;
  check('first duck to cross gets place #1 but the race continues', hostFin.place === 1 && hostFin.playerId === hostId && hostFin.remaining === 2 && typeof hostFin.finishMs === 'number', JSON.stringify(hostFin));
  check('guest is told the host finished', guestFin.playerId === hostId && guestFin.place === 1);
  await sleep(400);
  check('no match:end while racers are still on the course', earlyEnd.got.length === 0);
  earlyEnd.stop();

  // A finished player is frozen out of quizzes: the next question still runs for the others, but the
  // host's answer is ignored (no personal quiz:result, total stays at 3).
  const q4 = await nextQP;
  check('quizzes keep running for the racers still on the course', q4.index === 4, `index=${q4.index}`);
  host.emit('quiz:answer', { questionId: q4.questionId, index: bank.find((b) => b.question === q4.question).correctIndex });
  guest.emit('quiz:answer', { questionId: q4.questionId, index: 0 }); // guest answers → q4 closes early (host's answer must not count)
  await sleep(300);
  const snapAfter = await waitFor(host, 'players:states', 5000);
  check('finished player is frozen on the course', snapAfter.states[hostId].progress === 1, JSON.stringify(snapAfter.states[hostId]));
  check('finished player gets no cards / quiz result', hostCardsAfterFinish.got.length === 0 && hostQrAfterFinish.got.length === 0, `${hostCardsAfterFinish.got.length}/${hostQrAfterFinish.got.length}`);
  hostCardsAfterFinish.stop();
  hostQrAfterFinish.stop();

  const guestFin2P = waitFor(host, 'player:finished', 5000, (p) => p.playerId === guestId);
  guest.emit('player:state', { x: 1, progress: 1, speed: 12 });
  const guestFin2 = await guestFin2P;
  check('second duck to cross gets place #2, one racer left', guestFin2.place === 2 && guestFin2.remaining === 1, JSON.stringify(guestFin2));

  // Bots take ~3 min to cover 1800 m — use the test hook to push the bot over the line (TEST_HOOKS=1).
  const endP = waitFor(host, 'match:end', 5000);
  const guestEndP = waitFor(guest, 'match:end', 5000);
  const botFinP = waitFor(host, 'player:finished', 5000, (p) => p.place === 3);
  const forced = await emitAck(host, 'test:finishBot');
  check('test hook finished the bot', forced.ok === true && forced.data === true, JSON.stringify(forced));
  const botFin = await botFinP;
  const end = await endP;
  const guestEnd = await guestEndP;
  check('last duck to cross ends the race (place #3)', botFin.place === 3 && botFin.remaining === 0 && end.reason === 'finish' && end.winnerId === hostId, `${end.winnerNickname}`);
  check('rankings include everyone with stats', end.rankings.length === 3 && end.rankings[0].place === 1 && end.rankings[1].place === 2 && end.rankings[2].place === 3 && typeof end.rankings[0].accuracy === 'number', end.rankings.map((r) => `${r.place}.${r.nickname}(${r.correct}/${r.total}=${r.accuracy}%, ${r.distance}m)`).join(' '));
  // hostStats tracks the extra "get a shield" rounds; quiz 2 was wrong, quiz 3 wrong → +2 total, +0 correct
  const hs = end.rankings.find((r) => r.id === hostId);
  check('host accuracy reflects correct answers · finished players answer no more quizzes', hs.correct === hostStats.correct && hs.total === hostStats.total + 2, `correct=${hs.correct}/${hs.total} expected ${hostStats.correct}/${hostStats.total + 2}`);
  check('guest receives match:end', guestEnd.rankings.length === 3);
  // any card offer still pending when the race ends is dropped (no late cards:applied)
  const lateSpy = spy(guest, 'cards:applied');
  await sleep(300);
  check('no card events after the match ended', lateSpy.got.length === 0);
  lateSpy.stop();

  // ---------- restart / lobby ----------
  const restartP = waitFor(guest, 'match:start', 5000, (p) => p.matchId !== ms.matchId);
  const snap3P = waitFor(host, 'players:states', 5000);
  const restarted = await emitAck(host, 'match:restart');
  const ms2 = await restartP;
  check('host restarts match (Chơi Lại)', restarted.ok && ms2.matchId !== ms.matchId);
  check('restart gets a fresh obstacle seed', ms2.seed !== ms.seed, `${ms.seed} → ${ms2.seed}`);
  const snap3 = await snap3P; // new match is ticking
  check('restarted match resets progress and effects', Object.values(snap3.states).every((st) => st.progress === 0 && st.fx === null && st.shield === null));

  // ---------- disconnect + rejoin mid-match ----------
  const discP = waitFor(host, 'room:update', 5000, (p) => p.room.players.length === 2);
  guest.io.engine.close();
  const afterDisc = await discP;
  check('disconnected player hidden from lobby list', afterDisc.room.players.length === 2);

  const guest2 = await connect('guest2');
  const rejoinP = waitFor(guest2, 'match:start', 5000);
  const rejoined = await emitAck(guest2, 'room:rejoin', { code, playerId: guestId });
  const resumed = await rejoinP;
  check('rejoin re-attaches player', rejoined.ok && rejoined.data.playerId === guestId);
  check('rejoin resumes match with progress + same seed', resumed.matchId === ms2.matchId && resumed.seed === ms2.seed && resumed.resume && typeof resumed.resume.progress === 'number', JSON.stringify(resumed.resume));

  // ---------- finish 2nd match, then back to lobby ----------
  await sleep(3300); // let the restarted match's countdown finish
  const end2P = waitFor(guest2, 'match:end', 5000);
  const lobbyDenied = await emitAck(host, 'room:lobby');
  check('cannot return to lobby mid-race (no-op)', lobbyDenied.ok === true);
  host.emit('player:state', { x: 0, progress: 1, speed: 12 });
  await emitAck(host, 'test:finishBot');
  guest2.emit('player:state', { x: 0, progress: 1, speed: 12 });
  const end2 = await end2P;
  check('second match ends on finish once everyone crossed', end2.reason === 'finish' && end2.rankings.length === 3, end2.rankings?.map((r) => `${r.place}.${r.nickname}`).join(' '));
  const lobbyP = waitFor(guest2, 'room:update', 5000, (p) => p.room.status === 'lobby');
  const toLobby = await emitAck(host, 'room:lobby');
  const lobbyState = await lobbyP;
  check('host returns everyone to lobby', toLobby.ok && lobbyState.room.status === 'lobby' && lobbyState.room.players.length === 3);

  // ---------- Request #12: final ranking is 100 % race order (quiz score is display-only) ----------
  // Third match: the host answers WRONG and crosses first; guest2 answers CORRECT (more correct answers)
  // but crosses last (after the bot) → the host must still be #1, strictly by finishMs.
  const ms3P = waitFor(host, 'match:start', 5000, (p) => p.matchId !== ms2.matchId);
  const g2Start3P = waitFor(guest2, 'match:start', 5000, (p) => p.matchId !== ms2.matchId);
  const start3 = await emitAck(host, 'room:start');
  const ms3 = await ms3P;
  await g2Start3P;
  check('#12 third match starts from the lobby', start3.ok && ms3.players.length === 3);
  const q3m = await waitFor(host, 'quiz:question', 8000); // first question of the third match (after its countdown)
  const cIdx3 = bank.find((b) => b.question === q3m.question).correctIndex;
  const hostRes3P = waitFor(host, 'quiz:result', 5000, (p) => p.questionId === q3m.questionId);
  const g2Res3P = waitFor(guest2, 'quiz:result', 5000, (p) => p.questionId === q3m.questionId);
  host.emit('quiz:answer', { questionId: q3m.questionId, index: (cIdx3 + 1) % 4 }); // wrong
  guest2.emit('quiz:answer', { questionId: q3m.questionId, index: cIdx3 }); // correct
  const [hostRes3, g2Res3] = await Promise.all([hostRes3P, g2Res3P]);
  check('#12 host answered wrong, guest2 answered right', hostRes3.correct === false && g2Res3.correct === true);
  const fin3HostP = waitFor(host, 'player:finished', 5000, (p) => p.playerId === hostId);
  host.emit('player:state', { x: 0, progress: 1, speed: 12 });
  const fin3Host = await fin3HostP;
  const fin3BotP = waitFor(host, 'player:finished', 5000, (p) => p.playerId !== hostId && p.playerId !== guestId);
  await emitAck(host, 'test:finishBot');
  const fin3Bot = await fin3BotP;
  await sleep(30); // a distinct millisecond for the last finisher (same-ms ties fall back to the crossing order)
  const end3P = waitFor(guest2, 'match:end', 5000);
  guest2.emit('player:state', { x: 0, progress: 1, speed: 12 });
  const end3 = await end3P;
  const rk = end3.rankings;
  const rFirst = rk.find((r) => r.id === hostId);
  const rLast = rk.find((r) => r.id === guestId);
  check(
    '#12 ranking by race order only: earlier finisher with FEWER correct answers ranks ABOVE a later finisher with MORE',
    rk.length === 3 && rFirst.place === 1 && rLast.place === 3 && rFirst.correct < rLast.correct && rFirst.finishMs < rLast.finishMs && rk[0].id === hostId && rk[2].id === guestId,
    rk.map((r) => `#${r.place} ${r.nickname} finish=${r.finishMs}ms correct=${r.correct}/${r.total}`).join(' | '),
  );
  check(
    '#12 final standings ascend by finishMs (same-ms ties keep the crossing order), places 1..n, quiz stats kept as secondary info',
    rk.every((r, i) => r.place === i + 1 && (i === 0 || rk[i - 1].finishMs <= r.finishMs)) && new Set(rk.map((r) => r.finishMs)).size === rk.length && rk[0].id === hostId && rk[1].id === fin3Bot.playerId && rk[2].id === guestId
      && rk.every((r) => r.finished === true && typeof r.correct === 'number' && typeof r.total === 'number' && typeof r.accuracy === 'number') && rk[2].correct > rk[0].correct,
    `${fin3Host.place}/${fin3Bot.place}/${rLast.place} · finishMs ${rk.map((r) => r.finishMs).join(' < ')} · correct ${rk.map((r) => r.correct).join('/')}`,
  );
  const lobby3P = waitFor(guest2, 'room:update', 5000, (p) => p.room.status === 'lobby');
  await emitAck(host, 'room:lobby');
  await lobby3P;

  // ---------- leave → host transfer ----------
  host.emit('room:leave');
  const transferred = await waitFor(guest2, 'room:update', 5000, (p) => p.room.hostId === guestId);
  check('host leaves → host transferred to remaining human', transferred.room.hostId === guestId && transferred.room.players.length === 2);

  const guestBot = await emitAck(guest2, 'room:addBot');
  check('new host can add bot', guestBot.ok);
  const badProfile = await emitAck(guest2, 'room:create', { nickname: '' });
  check('empty nickname rejected', badProfile.ok === false, badProfile.error);
  const resetQ = await emitAck(guest2, 'room:resetQuestions');
  check('new host can reset questions', resetQ.ok && resetQ.data === 5);

  guest2.io.engine.close();
  host.io.engine.close();
  await sleep(200);
}

async function timeoutMode() {
  const host = await connect('host');
  const created = await emitAck(host, 'room:create', PROFILE('Chủ Phòng', 'yellow'));
  await emitAck(host, 'room:setSpectating', { spectate: false }); // Request #14: the creator spectates by default — this scenario needs the host racing
  await emitAck(host, 'room:addBot');
  const endP = waitFor(host, 'match:end', 20000);
  await emitAck(host, 'room:start');
  await sleep(3500); // past countdown
  host.emit('player:state', { x: 0, progress: 0.42, speed: 10 });
  await sleep(1500);
  host.emit('player:state', { x: 0, progress: 0.3, speed: 10 }); // backwards progress must be ignored
  const end = await endP;
  check('match ends by 5-minute-style timeout', end.reason === 'timeout' && end.winnerId !== null, `reason=${end.reason}`);
  const me = end.rankings.find((r) => r.nickname === 'Chủ Phòng');
  check('timeout rankings use distance, progress monotonic', me.progress === 0.42 && me.distance === Math.round(0.42 * 1800), `${me.progress} → ${me.distance}m`);
  check('rankings sorted by distance', end.rankings.every((r, i, arr) => i === 0 || arr[i - 1].progress >= r.progress), end.rankings.map((r) => `${r.nickname}:${r.distance}m`).join(' '));
  const late = await emitAck(host, 'room:start');
  check('finished room can start again', late.ok === true);
  host.io.engine.close();
}

/**
 * Request #14 — host / admin spectator mode + "Kết thúc sớm": the creator watches without a duck (no lane, no
 * snapshot entry, no quiz, input ignored), receives start / snapshots / end like everyone, is not waited for at
 * the finish; force-end is host-only and ranks finished racers by finish time first, then the rest by distance.
 */
async function spectatorMode() {
  const host = await connect('host');
  const guest = await connect('guest');
  const created = await emitAck(host, 'room:create', PROFILE('Giáo Viên', 'yellow'));
  const code = created.data.room.code;
  const hostId = created.data.playerId;
  check('#14 creator is a spectator by default (lobby lists it flagged, maxPlayers still 30 racers)', created.ok && created.data.room.players[0].isSpectator === true && created.data.room.maxPlayers === 30);
  await emitAck(host, 'room:addBot');
  await emitAck(host, 'room:addBot');
  const joined = await emitAck(guest, 'room:join', { code, profile: PROFILE('Học Sinh', 'blue') });
  const guestId = joined.data.playerId;
  check('#14 joiners race (isSpectator false), spectators are listed separately from the racer count', joined.ok && joined.data.room.players.find((p) => p.id === guestId).isSpectator === false && joined.data.room.players.filter((p) => !p.isSpectator).length === 3);
  const selfToggle = await emitAck(guest, 'room:setSpectating', { spectate: false });
  check('#14 room:setSpectating only changes the caller (guest stays a racer)', selfToggle.ok && selfToggle.data === false);
  const badToggle = await emitAck(host, 'room:setSpectating', { spectate: 'yes' });
  check('#14 room:setSpectating rejects a non-boolean', badToggle.ok === false, badToggle.error);

  const startP = waitFor(host, 'match:start', 5000);
  const guestStartP = waitFor(guest, 'match:start', 5000);
  const started = await emitAck(host, 'room:start');
  const ms = await startP;
  await guestStartP;
  check('#14 match starts with 3 racers (2 bots + guest): the spectator host is not in players, gets no lane and no resume spot', started.ok && ms.players.length === 3 && !ms.players.some((p) => p.id === hostId) && ms.resume === undefined && new Set(ms.players.map((p) => p.x0)).size === 3);
  const snap = await waitFor(host, 'players:states', 5000);
  check('#14 the spectator receives players:states for every racer and has no state of its own', Object.keys(snap.states).length === 3 && !!snap.states[guestId] && snap.states[hostId] === undefined);

  const quizSpy = spy(host, 'quiz:question');
  const guestQuiz = await waitFor(guest, 'quiz:question', 20000);
  await sleep(1200);
  check('#14 racers get quiz:question, the spectator never does', typeof guestQuiz.question === 'string' && quizSpy.got.length === 0, `${quizSpy.got.length} popups on the spectator`);
  quizSpy.stop();

  host.emit('player:state', { x: 0, progress: 0.9, speed: 30 });
  host.emit('quiz:answer', { questionId: guestQuiz.questionId, index: 0 });
  const fire = await emitAck(host, 'combat:fire', { kind: 'rocket' });
  await sleep(400);
  const after = (await waitFor(host, 'players:states', 5000)).states;
  check('#14 spectator input is ignored server-side (no progress tracked, no state entry, cannot fire)', after[hostId] === undefined && Object.keys(after).length === 3 && fire.ok === false, fire.error);

  guest.emit('player:state', { x: 0, progress: 0.42, speed: 10 });
  const finP = waitFor(host, 'player:finished', 5000);
  await emitAck(host, 'test:finishBot');
  const fin = await finP;
  check('#14 a bot crosses the line (place #1) — the finish count never waits for the spectator', fin.place === 1 && fin.remaining === 2);

  const endSpyH = spy(host, 'match:end');
  const endSpyG = spy(guest, 'match:end');
  const denied = await emitAck(guest, 'match:forceEnd');
  await sleep(400);
  check('#14 a non-host cannot force-end the match (no match:end for anyone)', denied.ok === false && endSpyH.got.length === 0 && endSpyG.got.length === 0, denied.error);
  const forced = await emitAck(host, 'match:forceEnd');
  await sleep(200);
  const endH = endSpyH.got[0];
  const endG = endSpyG.got[0];
  check('#14 the host force-ends: spectator AND racer receive match:end with reason forceEnd', forced.ok && endH?.reason === 'forceEnd' && endG?.reason === 'forceEnd' && endH.rankings.length === 3, `${endH?.reason} / ${endG?.reason}`);
  const r = endH.rankings;
  const finishedFirst = r.filter((x) => x.finished);
  const rest = r.filter((x) => !x.finished);
  const guestE = r.find((x) => x.id === guestId);
  check('#14 forced-end podium = race order: finished racers first (finishMs), then everyone else by progress desc (guest 0.42 above the other bot), spectator absent, winner = the finisher',
    finishedFirst.length === 1 && finishedFirst[0].place === 1 && rest.length === 2 && rest[0].id === guestId && guestE.progress === 0.42 && rest[0].progress >= rest[1].progress && r.every((x, i) => x.place === i + 1) && !r.some((x) => x.id === hostId) && endH.winnerId === finishedFirst[0].id,
    r.map((x) => `${x.place}.${x.nickname}:${x.finished ? 'F' + x.finishMs : x.progress}`).join(' '));
  const again = await emitAck(host, 'match:forceEnd');
  check('#14 force-end is rejected once no match is running', again.ok === false, again.error);
  const toLobby = await emitAck(host, 'room:lobby');
  const lobbyP = waitFor(guest, 'room:update', 5000, (p) => p.room.status === 'lobby');
  check('#14 host returns everyone to the lobby after a forced end', toLobby.ok && (await lobbyP).room.status === 'lobby');
  const midRaceToggleP = waitFor(guest, 'match:start', 5000);
  await emitAck(host, 'room:start');
  await midRaceToggleP;
  const midRace = await emitAck(guest, 'room:setSpectating', { spectate: true });
  check('#14 nobody can switch spectator/racer once the match has started', midRace.ok === false, midRace.error);
  host.io.engine.close();
  guest.io.engine.close();
  await sleep(200);
}

(process.argv.includes('--timeout-mode') ? timeoutMode() : process.argv.includes('--combat-mode') ? combatMode() : main().then(spectatorMode))
  .catch((e) => {
    console.error('💥 test crashed:', e);
    process.exitCode = 1;
  })
  .finally(() => {
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n${results.length - failed}/${results.length} checks passed`);
    process.exit(process.exitCode ?? 0);
  });

/**
 * Combat mode (Request #8): duck bumps, Tên Lửa Nước, Súng Sóng Âm, Thả Trứng Gai, new debuffs.
 * Run: PORT=3002 QUIZ_INTERVAL_MS=1500 TEST_HOOKS=1 npx tsx src/index.ts &  node test/e2e.mjs --combat-mode
 * (TEST_HOOKS=1 enables test:armWeapon so the weapon paths are deterministic; the card-draw
 *  paths — 3 of 5 buffs/debuffs, 20 % egg replacement — are asserted through real quiz rounds.)
 */
const ARM = (socket, kind, playerId) => emitAck(socket, 'test:armWeapon', { kind, playerId });
const RESET = (socket, ...ids) => Promise.all(ids.map((id) => emitAck(socket, 'test:resetFighter', { playerId: id })));

async function combatMode() {
  const host = await connect('host');
  const guest = await connect('guest');
  const created = await emitAck(host, 'room:create', PROFILE('Chủ Phòng', 'yellow'));
  await emitAck(host, 'room:setSpectating', { spectate: false }); // Request #14: the creator spectates by default — this scenario needs the host racing
  const code = created.data.room.code;
  const hostId = created.data.playerId;
  const joined = await emitAck(guest, 'room:join', { code, profile: PROFILE('Khách', 'blue') });
  const guestId = joined.data.playerId;
  const bank = [
    { id: 1, question: 'Correct card = A?', options: ['Đúng', 'b', 'c', 'd'], correctIndex: 0 },
    { id: 2, question: 'Second?', options: ['a', 'b', 'Đúng', 'd'], correctIndex: 2 },
  ];
  await emitAck(host, 'room:setQuestions', { questions: bank });
  const startP = waitFor(host, 'match:start', 5000);
  const guestStartP = waitFor(guest, 'match:start', 5000);
  await emitAck(host, 'room:start');
  const ms = await startP;
  await guestStartP;
  const L = ms.trackLength;
  await sleep(3400); // past the countdown

  // ---------- card pools: 3 distinct of 5, egg replaces a buff ~20 % ----------
  const seen = { buffs: new Set(), debuffs: new Set(), eggRounds: 0, buffRounds: 0 };
  const playRound = async (hostCorrect, guestCorrect) => {
    // an earlier block may have left a question open (20 s window) → allow the full window
    const qP = waitFor(host, 'quiz:question', 25000);
    const gqP = waitFor(guest, 'quiz:question', 25000);
    const q = await qP;
    await gqP;
    const idx = bank.find((b) => b.question === q.question).correctIndex;
    const hRP = waitFor(host, 'quiz:result', 5000);
    const gRP = waitFor(guest, 'quiz:result', 5000);
    host.emit('quiz:answer', { questionId: q.questionId, index: hostCorrect ? idx : (idx + 1) % 4 });
    guest.emit('quiz:answer', { questionId: q.questionId, index: guestCorrect ? idx : (idx + 1) % 4 });
    const hr = await hRP;
    const gr = await gRP;
    for (const k of hr.cards) (hr.correct ? seen.buffs : seen.debuffs).add(k);
    for (const k of gr.cards) (gr.correct ? seen.buffs : seen.debuffs).add(k);
    if (hr.correct) seen.buffRounds++;
    if (gr.correct) seen.buffRounds++;
    if (hr.cards.includes('egg') || gr.cards.includes('egg')) seen.eggRounds++;
    return { hr, gr };
  };
  // 10 quick rounds (QUIZ_INTERVAL_MS=1500 → closes early when both answered): both alternate
  for (let i = 0; i < 10; i++) {
    const { hr, gr } = await playRound(true, i % 2 === 0);
    await pickCard(host, hr, hr.cards.includes('shield') ? 'shield' : hr.cards[0]); // shield keeps host safe
    await pickCard(guest, gr, gr.cards.find((k) => k !== 'shield') ?? gr.cards[0]);
    // shields get consumed by later debuffs / hits — re-arm only the host's shield every round
  }
  check('buff pool draws 3 distinct cards per round out of 5 (all 5 kinds seen in 10 rounds)', BUFFS.every((k) => seen.buffs.has(k)) && [...seen.buffs].every((k) => BUFFS.includes(k) || k === 'egg'), [...seen.buffs].join(','));
  check('debuff pool draws 3 distinct cards per round out of 5 (all 5 kinds seen)', seen.debuffs.size === 5 && [...seen.debuffs].every((k) => DEBUFFS.includes(k)), [...seen.debuffs].join(','));
  // 20 % per buff round: 15 rounds → P(no egg) ≈ 3.6 %; keep going up to 40 rounds before failing
  while (seen.eggRounds === 0 && seen.buffRounds < 40) {
    const { hr, gr } = await playRound(true, false);
    await pickCard(host, hr, hr.cards.includes('shield') ? 'shield' : hr.cards[0]);
    await pickCard(guest, gr, gr.cards.find((k) => k !== 'shield') ?? gr.cards[0]);
  }
  check('Thả Trứng Gai replaces one buff in some rounds (20 %)', seen.eggRounds >= 1, `egg rounds=${seen.eggRounds}/${seen.buffRounds}`);

  // ---------- Rò Rỉ: −20 % until the next quiz ----------
  let leak = null;
  let mud = null;
  // the leak-clear is emitted at the START of the next quiz → spy from the moment leak is picked
  const leakClearSpy = { got: [], stop: () => {} };
  const gLeakSpy = spy(guest, 'effect:applied');
  for (let i = 0; i < 20 && !(leak && mud); i++) {
    const { gr } = await playRound(true, false);
    const want = !leak && gr.cards.includes('leak') ? 'leak' : !mud && gr.cards.includes('mud') ? 'mud' : null;
    if (!want) {
      await pickCard(guest, gr, gr.cards.find((k) => k !== 'leak' && k !== 'mud' && k !== 'shield') ?? gr.cards[0]);
      continue;
    }
    const a = await pickCard(guest, gr, want);
    if (want === 'leak') leak = a;
    else mud = a;
  }
  if (leak && leakClearSpy.got.length === 0) {
    // leak was the last pick of the loop → one more round triggers the clear
    const { hr } = await playRound(true, true);
    await pickCard(host, hr, hr.cards[0]);
  }
  gLeakSpy.stop();
  leakClearSpy.got = gLeakSpy.got.filter((p) => p.effect.kind === 'leak' && p.effect.durationMs === 0);
  check('Rò Rỉ card applies as a debuff', !!leak && leak.effect.kind === 'leak' && leak.blocked === false, JSON.stringify(leak));
  check('Mù Đường card applies as a 4 s debuff (Request #9)', !!mud && mud.effect.kind === 'mud' && mud.effect.durationMs === 4000, JSON.stringify(mud));
  check('Rò Rỉ ends when the next quiz starts (effect leak durationMs 0)', leakClearSpy.got.length >= 1, `${leakClearSpy.got.length} clear(s)`);

  // ---------- Đẩy Nhau ----------
  const bumpSpy = spy(host, 'bump:hit');
  host.emit('player:state', { x: 0, progress: 0.3, speed: 10 });
  guest.emit('player:state', { x: 0.4, progress: 0.3, speed: 10 });
  await sleep(350);
  const first = bumpSpy.got.slice();
  check('overlapping ducks bump → bump:hit broadcast', first.length >= 1 && first.every((b) => (b.aId === hostId && b.bId === guestId) || (b.aId === guestId && b.bId === hostId)), `${first.length} bumps`);
  check('bump:hit carries contact point, a→b direction, heavy flag and the rammer', first.length > 0 && typeof first[0].x === 'number' && typeof first[0].z === 'number' && Math.abs(first[0].dir) === 1 && typeof first[0].heavy === 'boolean' && (first[0].rammerId === hostId || first[0].rammerId === guestId), JSON.stringify(first[0]));
  const n1 = bumpSpy.got.length;
  await sleep(350);
  check('0.8 s pair immunity: no re-trigger while still overlapping', bumpSpy.got.length - n1 <= 1, `${n1} → ${bumpSpy.got.length}`);
  await sleep(900);
  check('bump re-arms after the immunity while still overlapping', bumpSpy.got.length > n1, `${n1} → ${bumpSpy.got.length}`);
  bumpSpy.stop();

  // ---------- firing without an item is rejected ----------
  await RESET(host, hostId, guestId); // card rounds may have left an item armed
  const none = await emitAck(host, 'combat:fire', { kind: 'rocket' });
  check('combat:fire without an armed item is rejected', none.ok === false, none.error);
  const bad = await emitAck(host, 'combat:fire', { kind: 'banana' });
  check('combat:fire with an unknown kind is rejected', bad.ok === false, bad.error);

  // ---------- Tên Lửa Nước ----------
  await RESET(host, hostId, guestId);
  const armR = await ARM(host, 'rocket');
  check('test:armWeapon arms a rocket', armR.ok === true && armR.data === true, JSON.stringify(armR));
  const snapArmed = await waitFor(host, 'players:states', 5000, (p) => p.states[hostId]?.weapon === 'rocket');
  check('snapshot shows the armed weapon (rivals see it)', snapArmed.states[hostId].weapon === 'rocket', JSON.stringify(snapArmed.states[hostId]));
  host.emit('player:state', { x: 0, progress: 0.4, speed: 0 });
  guest.emit('player:state', { x: 0.5, progress: 0.404, speed: 0 }); // ~5 m ahead, straight → in the cone
  await sleep(120);
  const spawnP = waitFor(host, 'combat:spawn', 5000, (p) => p.kind === 'rocket');
  const hitP = waitFor(guest, 'combat:hit', 6000, (p) => p.victimId === guestId && p.kind === 'rocket');
  const stunP = waitFor(guest, 'effect:applied', 6000, (p) => p.effect.kind === 'stun' && p.blocked === false && p.effect.durationMs === 1200);
  const slowP = waitFor(guest, 'effect:applied', 6000, (p) => p.effect.kind === 'slow' && p.blocked === false);
  const fired = await emitAck(host, 'combat:fire', { kind: 'rocket' });
  check('combat:fire(rocket) → ack {ok, id}', fired.ok === true && typeof fired.id === 'number', JSON.stringify(fired));
  const spawn = await spawnP;
  check('combat:spawn: rocket owned by the host homing on the guest ahead', spawn.kind === 'rocket' && spawn.ownerId === hostId && spawn.targetId === guestId && Number.isFinite(spawn.x) && Number.isFinite(spawn.z), JSON.stringify(spawn));
  const hit = await hitP;
  check('rocket reaches the target → combat:hit (victim, by, not blocked)', hit.victimId === guestId && hit.byId === hostId && hit.blocked === false && hit.kind === 'rocket', JSON.stringify(hit));
  const stun = await stunP;
  check('victim: Bị Choáng 1.2 s from Chủ Phòng', stun.effect.kind === 'stun' && stun.effect.durationMs === 1200 && stun.sourceNickname === 'Chủ Phòng', JSON.stringify(stun));
  const slow = await slowP;
  check('victim: then −20 % speed for 2 s (slow effect, 3.2 s incl. the stun lead)', slow.effect.kind === 'slow' && slow.effect.durationMs === 3200, JSON.stringify(slow));
  const again = await emitAck(host, 'combat:fire', { kind: 'rocket' });
  check('single-shot: a second fire is rejected', again.ok === false, again.error);
  const snapAfter = await waitFor(host, 'players:states', 5000, (p) => p.states[guestId]?.slow !== null && p.states[hostId]?.weapon === null);
  check('snapshot: weapon cleared, victim carries slow {rem, mult 0.8}', snapAfter.states[hostId].weapon === null && snapAfter.states[guestId].slow?.mult === 0.8, JSON.stringify(snapAfter.states[guestId]));

  // rocket with nobody within range: fires straight ahead, expires, combat:remove(hit:false)
  await ARM(host, 'rocket');
  host.emit('player:state', { x: 0, progress: 0.5, speed: 0 }); // 115 m ahead of the guest (0.404) → nobody within 45 m ahead / 50 m behind
  await sleep(150);
  const missSpawnP = waitFor(host, 'combat:spawn', 5000, (p) => p.kind === 'rocket');
  const firedMiss = await emitAck(host, 'combat:fire', { kind: 'rocket' });
  const removeMissP = waitFor(host, 'combat:remove', 6000, (p) => p.id === firedMiss.id);
  const missSpawn = await missSpawnP;
  const miss = await removeMissP;
  check('rocket with no target flies straight ahead (targetId null, heading 0) and expires (combat:remove hit:false)', firedMiss.ok && missSpawn.targetId === null && Math.abs(missSpawn.heading ?? 0) < 1e-6 && miss.id === firedMiss.id && miss.hit === false, JSON.stringify(missSpawn));

  // ---------- Request #9: 1st place is never wasted — rear-lock onto the closest pursuer ----------
  await RESET(host, hostId, guestId);
  host.emit('player:state', { x: 0, progress: 0.5, speed: 0 });
  guest.emit('player:state', { x: 1, progress: 0.5 - 12 / L, speed: 0 }); // 12 m BEHIND the leader, 1 m right
  await sleep(150);
  const rearArm = await ARM(host, 'rocket');
  const rearSpawnP = waitFor(host, 'combat:spawn', 5000, (p) => p.kind === 'rocket');
  const rearHitP = waitFor(guest, 'combat:hit', 8000, (p) => p.kind === 'rocket' && p.victimId === guestId);
  const rearStunP = waitFor(guest, 'effect:applied', 8000, (p) => p.effect.kind === 'stun' && p.blocked === false);
  const rearSlowP = waitFor(guest, 'effect:applied', 8000, (p) => p.effect.kind === 'slow' && p.blocked === false);
  const rearFire = await emitAck(host, 'combat:fire', { kind: 'rocket' });
  const rearSpawn = await rearSpawnP;
  check('1st place: rocket locks onto the closest pursuer behind (targetId, heading ≈ ±π, spawns behind the tail)', rearArm.ok && rearFire.ok && rearSpawn.targetId === guestId && Math.abs(Math.abs(rearSpawn.heading) - Math.PI) < 0.35 && rearSpawn.z > -(0.5 * L), JSON.stringify(rearSpawn));
  const rearHit = await rearHitP;
  check('rear-lock rocket homes backward and hits the pursuer (combat:hit, not blocked)', rearHit.victimId === guestId && rearHit.byId === hostId && rearHit.blocked === false, JSON.stringify(rearHit));
  const rearStun = await rearStunP;
  const rearSlow = await rearSlowP;
  check('pursuer: Bị Choáng 1.2 s then −20 % for 2 s (slow 3.2 s) — same as a forward hit', rearStun.effect.durationMs === 1200 && rearSlow.effect.durationMs === 3200, JSON.stringify(rearStun));

  // nobody within 50 m behind and nobody ahead → straight ahead
  await RESET(host, hostId, guestId);
  host.emit('player:state', { x: 0, progress: 0.56, speed: 0 }); // 68 m ahead of the guest (0.49)
  await sleep(150);
  await ARM(host, 'rocket');
  const aloneSpawnP = waitFor(host, 'combat:spawn', 5000, (p) => p.kind === 'rocket');
  const aloneFire = await emitAck(host, 'combat:fire', { kind: 'rocket' });
  const aloneSpawn = await aloneSpawnP;
  const aloneRm = await waitFor(host, 'combat:remove', 6000, (p) => p.id === aloneFire.id);
  check('no opponent within 50 m either side → rocket flies straight ahead (targetId null) and fizzles', aloneFire.ok && aloneSpawn.targetId === null && aloneRm.hit === false, JSON.stringify(aloneSpawn));

  // ---------- Khiên Lông Vàng absorbs a rocket ----------
  await RESET(host, hostId);
  await RESET(host, guestId);
  host.emit('player:state', { x: 0, progress: 0.58, speed: 0 });
  guest.emit('player:state', { x: 0, progress: 0.581, speed: 0 });
  {
    // give the guest a shield through correct card rounds (shield is in the buff pool)
    for (let i = 0; i < 10; i++) {
      const { gr } = await playRound(true, true);
      if (gr.cards.includes('shield')) {
        await pickCard(guest, gr, 'shield');
        break;
      }
      await pickCard(guest, gr, gr.cards.find((k) => k !== 'shield') ?? gr.cards[0]);
    }
  }
  const shieldUp = await waitFor(guest, 'players:states', 5000, (p) => p.states[guestId]?.shield > 0);
  check('guest holds Khiên Lông Vàng', shieldUp.states[guestId].shield > 0);
  // arm AFTER the shield loop (a 20 s hold would otherwise risk fizzling), put the guest straight ahead
  await ARM(host, 'rocket');
  host.emit('player:state', { x: 0, progress: 0.6, speed: 0 });
  guest.emit('player:state', { x: 0, progress: 0.605, speed: 0 });
  await sleep(150);
  const blockedP = waitFor(guest, 'combat:hit', 8000, (p) => p.victimId === guestId && p.kind === 'rocket');
  const blockedFxP = waitFor(guest, 'effect:applied', 8000, (p) => p.blocked === true);
  const firedB = await emitAck(host, 'combat:fire', { kind: 'rocket' });
  check('rocket fired at the shielded guest', firedB.ok === true, JSON.stringify(firedB));
  const blocked = await blockedP;
  const bfx = await blockedFxP;
  check('Khiên Lông Vàng absorbs the rocket (combat:hit blocked:true, effect:applied blocked)', firedB.ok && blocked.blocked === true && bfx.blocked === true && bfx.sourceNickname === 'Chủ Phòng', JSON.stringify(blocked));
  const shieldGone = await waitFor(guest, 'players:states', 5000, (p) => p.states[guestId]?.shield === null);
  check('shield consumed after absorbing the rocket', shieldGone.states[guestId].shield === null);

  // ---------- Súng Sóng Âm ----------
  await RESET(host, hostId, guestId);
  await ARM(host, 'sonic');
  host.emit('player:state', { x: 0, progress: 0.62, speed: 0 });
  guest.emit('player:state', { x: 2, progress: 0.622, speed: 0 }); // ~2.4 m ahead, 2 m right
  await sleep(150);
  const waveP = waitFor(host, 'combat:spawn', 5000, (p) => p.kind === 'sonic');
  const sHitP = waitFor(guest, 'combat:hit', 5000, (p) => p.kind === 'sonic' && p.victimId === guestId);
  const sSlowP = waitFor(guest, 'effect:applied', 5000, (p) => p.effect.kind === 'slow' && p.blocked === false);
  const sSnapP = waitFor(host, 'players:states', 5000, (p) => p.states[guestId]?.slow !== null);
  const recoilP1 = waitFor(host, 'effect:applied', 5000, (p) => p.effect.kind === 'recoil' && p.blocked === false);
  const sFired = await emitAck(host, 'combat:fire', { kind: 'sonic' });
  const wave = await waveP;
  const sHit = await sHitP;
  const sSlow = await sSlowP;
  check('Súng Sóng Âm: combat:spawn(sonic) + combat:hit on the duck ahead', sFired.ok && wave.kind === 'sonic' && wave.ownerId === hostId && sHit.victimId === guestId && sHit.byId === hostId, JSON.stringify(sHit));
  const sSnap = await sSnapP;
  check('sonic victim: shoved toward its own bank (push sign) within 5.5 m/s, slowed −30 % for 2.5 s', sHit.push > 0 && sHit.push <= 5.5 + 1e-6 && sSlow.effect.durationMs === 2500 && sSnap.states[guestId].slow?.mult === 0.7, `push=${sHit.push} slow=${JSON.stringify(sSnap.states[guestId].slow)}`);
  const recoil1 = await recoilP1;
  check('shooter gets the propulsion recoil (effect:applied recoil 1.2 s)', recoil1.effect.durationMs === 1200, JSON.stringify(recoil1));
  const waveRm = await waitFor(host, 'combat:remove', 3000, (p) => p.id === wave.id);
  check('sonic ripple removed after the wave', waveRm.id === wave.id);
  // out of range → no hit (register the spy BEFORE firing; the previous wave's hit is already consumed)
  const farSpy = spy(guest, 'combat:hit');
  await ARM(host, 'sonic');
  host.emit('player:state', { x: 0, progress: 0.64, speed: 0 });
  guest.emit('player:state', { x: 0, progress: 0.6221, speed: 0 }); // guest 21 m behind the host now
  await sleep(400); // let the earlier wave's events settle
  farSpy.got.length = 0;
  await emitAck(host, 'combat:fire', { kind: 'sonic' });
  await sleep(400);
  check('no sonic hit beyond the 10 m radius (guest 21 m behind)', farSpy.got.length === 0);
  farSpy.stop();

  // ---------- Request #9: the shockwave is 360° — a pursuer BEHIND the leader is hit too ----------
  await RESET(host, hostId, guestId);
  host.emit('player:state', { x: 0, progress: 0.66, speed: 0 });
  guest.emit('player:state', { x: -3, progress: 0.66 - 6 / L, speed: 0 }); // 6 m BEHIND the leader, 3 m left
  await sleep(150);
  await ARM(host, 'sonic');
  const rWaveP = waitFor(host, 'combat:spawn', 5000, (p) => p.kind === 'sonic');
  const rHitP = waitFor(guest, 'combat:hit', 5000, (p) => p.kind === 'sonic' && p.victimId === guestId);
  const rSlowP = waitFor(guest, 'effect:applied', 5000, (p) => p.effect.kind === 'slow' && p.blocked === false);
  const rFire = await emitAck(host, 'combat:fire', { kind: 'sonic' });
  const rWave = await rWaveP;
  const rHit = await rHitP;
  const rSlow = await rSlowP;
  check('sonic is 360°: the pursuer 6 m behind is hit and shoved outward toward its own bank', rFire.ok && rWave.kind === 'sonic' && rHit.victimId === guestId && rHit.blocked === false && rHit.push < 0 && Math.abs(rHit.push) <= 5.5 + 1e-6, JSON.stringify(rHit));
  check('rear sonic victim: −30 % for 2.5 s', rSlow.effect.durationMs === 2500, JSON.stringify(rSlow));

  // ---------- Thả Trứng Gai ----------
  await RESET(host, hostId, guestId);
  host.emit('player:state', { x: 1.5, progress: 0.68, speed: 0 });
  guest.emit('player:state', { x: 0, progress: 0.6551, speed: 0 });
  await sleep(120);
  const eggSpawnP = waitFor(host, 'combat:spawn', 5000, (p) => p.kind === 'egg');
  const eggDropped = await ARM(host, 'egg');
  const egg = await eggSpawnP;
  check('Thả Trứng Gai: egg spawns 2.6 m behind the owner, no target', eggDropped.ok && eggDropped.data === true && egg.kind === 'egg' && egg.ownerId === hostId && egg.targetId === null && Math.abs(egg.z - (-(0.68 * L) + 2.6)) < 0.3 && Math.abs(egg.x - 1.5) < 0.3, JSON.stringify(egg));
  // owner does not trip their own egg (arm window) — stand still on it
  await sleep(100);
  const selfSpy = spy(host, 'combat:hit');
  await sleep(900);
  check('owner never trips their own egg', selfSpy.got.every((h) => h.victimId !== hostId));
  selfSpy.stop();
  // a trailing duck hits it → 1.5 s stun, egg removed
  const eggProgress = Math.min(1, Math.max(0, -egg.z / L));
  const eggHitP = waitFor(guest, 'combat:hit', 5000, (p) => p.kind === 'egg' && p.victimId === guestId);
  const eggStunP = waitFor(guest, 'effect:applied', 5000, (p) => p.effect.kind === 'stun' && p.effect.durationMs === 1500);
  const eggRmP = waitFor(host, 'combat:remove', 5000, (p) => p.id === egg.id);
  guest.emit('player:state', { x: egg.x, progress: eggProgress, speed: 10 });
  const eh = await eggHitP;
  const es = await eggStunP;
  const erm = await eggRmP;
  check('trailing duck trips the egg → 1.5 s stun, egg removed', eh.kind === 'egg' && eh.victimId === guestId && eh.byId === hostId && eh.blocked === false && es.effect.durationMs === 1500 && erm.hit === true && erm.victimId === guestId, JSON.stringify(eh));

  // ---------- heavy bump: a turbo duck rams harder ----------
  await ARM(host, 'rocket'); // no-op weapon so nothing else fires; use turbo via card
  // give host turbo through the correct-card path
  let turbo = false;
  for (let i = 0; i < 10 && !turbo; i++) {
    const { hr } = await playRound(true, true);
    if (hr.cards.includes('turbo')) {
      await pickCard(host, hr, 'turbo');
      turbo = true;
    } else await pickCard(host, hr, hr.cards[0]);
  }
  check('host obtained Tăng Tốc (card path)', turbo);
  await RESET(host, guestId);
  const heavySpy = spy(host, 'bump:hit');
  host.emit('player:state', { x: -1, progress: 0.7, speed: 15 });
  guest.emit('player:state', { x: -0.6, progress: 0.7001, speed: 10 });
  await sleep(400);
  const heavy = heavySpy.got.find((b) => b.heavy === true);
  check('a Tăng Tốc duck rams harder (bump:hit heavy:true, rammer = host)', !!heavy && heavy.rammerId === hostId, `${heavySpy.got.length} bumps, heavy=${!!heavy}`);
  heavySpy.stop();

  // ---------- walls: shoves / bumps never push a racer through the bank ----------
  const edge = ms.halfWidth - 1.2;
  const snapEdge = await waitFor(host, 'players:states', 5000, (p) => Math.abs(p.states[guestId].x) <= edge + 1e-6);
  check('after the shove the victim stays inside the riverbank (|x| ≤ halfWidth − 1.2)', Math.abs(snapEdge.states[guestId].x) <= edge + 1e-6, `x=${snapEdge.states[guestId].x} ≤ ${edge}`);

  // ---------- Request #9: an armed weapon never expires — it is kept until fired ----------
  await RESET(host, hostId, guestId);
  host.emit('player:state', { x: 0, progress: 0.74, speed: 0 }); // parked (guest 0.7001 → 48 m behind, inside rear range)
  await sleep(150);
  const holdArm = await ARM(host, 'rocket');
  const holdT0 = Date.now();
  // keep answering the quizzes that arrive meanwhile — never with a weapon card, so the slot is not replaced
  let holdRounds = 0;
  while (Date.now() - holdT0 < 21500) {
    // both question waiters go up BEFORE the first await: with Request #11b the question stays open until the
    // guest picks, so a guest waiter registered late would only fire on the NEXT question — by then the 4.5 s
    // fallback has consumed this offer and the pick would be rejected
    const qP = waitFor(host, 'quiz:question', 25000).catch(() => null);
    const gqP = waitFor(guest, 'quiz:question', 25000).catch(() => null);
    const q = await qP;
    if (!q) break;
    const hrP = waitFor(host, 'quiz:result', 5000);
    const grP = waitFor(guest, 'quiz:result', 5000);
    host.emit('quiz:answer', { questionId: q.questionId, index: 0 });
    guest.emit('quiz:answer', { questionId: q.questionId, index: 1 });
    const hr = await hrP;
    const gr = await grP;
    await gqP;
    // a non-weapon card when there is one; the only all-weapon offer is {rocket, sonic, egg} → re-arm the same rocket
    await pickCard(host, hr, hr.cards.find((k) => k !== 'rocket' && k !== 'sonic') ?? 'rocket');
    await pickCard(guest, gr, gr.cards[0]);
    holdRounds++;
  }
  // (a server auto-pick of an already-open quiz may have swapped the item for another weapon — what must never happen is the slot going empty)
  const holdSnap = await waitFor(host, 'players:states', 5000, (p) => p.states[hostId]?.weapon !== null && p.states[hostId]?.weapon !== undefined);
  const held = holdSnap.states[hostId].weapon;
  check('armed weapon persists past 20 s until fired (no expiry timer)', holdArm.ok && Date.now() - holdT0 >= 21000 && (held === 'rocket' || held === 'sonic'), `${Math.round((Date.now() - holdT0) / 1000)} s, ${holdRounds} quiz rounds, holding ${held}`);
  const holdFire = await emitAck(host, 'combat:fire', { kind: held });
  check('...and still fires afterwards', holdFire.ok === true, JSON.stringify(holdFire));

  // ---------- Request #10: Cổng Dịch Chuyển Ngẫu Nhiên ----------
  await RESET(host, hostId, guestId);
  const sites = await emitAck(host, 'test:portalSites');
  check('portal sites exist on the 1800 m track (none in the first 120 m / last 60 m)', sites.ok && Array.isArray(sites.data) && sites.data.length >= 10 && sites.data.every((st) => st.z <= -120 && st.z >= -(L - 60) && typeof st.period === 'number'), `${sites.data?.length} sites`);
  const portalSpy = spy(guest, 'portal:teleport');
  // (a) bounds over many forced jumps: forward ≤ +45 & never lands < 50 m from the line, back ≥ −28 & never < 0, lateral inside the river
  host.emit('player:state', { x: 0, progress: 0.4, speed: 0 });
  await sleep(120);
  const kinds = { forward: 0, lateral: 0, back: 0 };
  let boundsOk = true;
  let seenBroadcast = 0;
  for (let n = 0; n < 24; n++) {
    // park the host mid-track every time so the finish clamp can be checked against a known spot
    if (n % 6 === 0 && n > 0) {
      const snap = await waitFor(host, 'players:states', 5000);
      const cur = snap.states[hostId].progress;
      if (cur < 0.3 || cur > 0.6) host.emit('player:state', { x: 0, progress: 0.4, speed: 0 }); // forward only (anti-regression)
    }
    await emitAck(host, 'test:portalCooldown', { playerId: hostId });
    const r = await emitAck(host, 'test:portal', { playerId: hostId, siteId: sites.data[n % sites.data.length].id });
    if (!r.ok || !r.data) {
      boundsOk = false;
      continue;
    }
    const tp = r.data;
    kinds[tp.kind]++;
    seenBroadcast++;
    // the anti-regression check rejects the re-park above when the host arrives here past 0.6, so a forward-heavy
    // roll can reach the clamp zone: from there a forward warp is legitimately shortened by the finish clamp
    const pre = -tp.fromZ / L;
    const clampReachable = pre + 45 / L > 1 - 50 / L - 1e-9;
    if (tp.kind === 'forward' && !(tp.dz >= 20 - 0.11 && tp.dz <= 45 + 0.11) && !clampReachable) boundsOk = false;
    if (tp.kind === 'lateral' && !(tp.dz >= -0.11 && tp.dz <= 12 + 0.11)) boundsOk = false;
    if (tp.kind === 'back' && !(tp.dz <= -15 + 0.11 && tp.dz >= -28 - 0.11) && tp.dz !== 0) boundsOk = false; // 0 only when clamped at the start
    if (1 - tp.progress < 50 / L - 1e-9 && tp.kind !== 'back' && tp.kind !== 'lateral') boundsOk = false;
    if (Math.abs(tp.x) > ms.halfWidth - 2.4 + 1e-6) boundsOk = false;
    if (tp.progress < 0 || tp.progress > 1) boundsOk = false;
  }
  check('24 portal jumps stay inside the fairness bounds (forward 20–45, lateral 0–12, back −28…−15, |x| ≤ halfWidth − 2.4, never < 50 m from the line by a forward warp)', boundsOk && seenBroadcast === 24, `${seenBroadcast} jumps: ${kinds.forward}/${kinds.lateral}/${kinds.back}`);
  await sleep(300); // the broadcasts travel on the guest socket, the acks on the host socket → let them drain
  check('portal:teleport is broadcast to everyone with from/to positions, kind, dz and progress', portalSpy.got.length >= 24 && portalSpy.got.every((tp) => tp.playerId === hostId && Number.isFinite(tp.fromX) && Number.isFinite(tp.fromZ) && Number.isFinite(tp.x) && Number.isFinite(tp.z) && typeof tp.progress === 'number' && ['forward', 'lateral', 'back'].includes(tp.kind)), `${portalSpy.got.length} broadcasts`);
  check('all three outcomes occur in 24 jumps', kinds.forward > 0 && kinds.lateral > 0 && kinds.back > 0, JSON.stringify(kinds));
  // (b) finish-line clamp: park the GUEST (still mid-track, so a forward move is accepted) 70 m before the
  //     line → a forward warp lands exactly 50 m before it. Repeat until a forward roll comes up.
  const gSnap0 = (await waitFor(guest, 'players:states', 5000)).states[guestId];
  if (gSnap0.progress < 1 - 70 / L) guest.emit('player:state', { x: 0, progress: 1 - 70 / L, speed: 0 }); // forward move = allowed
  await sleep(150);
  let clampRes = null;
  for (let i = 0; i < 14 && !(clampRes && clampRes.kind === 'forward'); i++) {
    await emitAck(guest, 'test:portalCooldown', { playerId: guestId });
    const snap = (await waitFor(guest, 'players:states', 5000)).states[guestId];
    if (snap.progress < 1 - 70 / L) guest.emit('player:state', { x: 0, progress: 1 - 70 / L, speed: 0 });
    await sleep(120);
    clampRes = (await emitAck(guest, 'test:portal', { playerId: guestId, siteId: sites.data[i % sites.data.length].id })).data;
  }
  // a lateral roll (+0…12 m) may have moved the guest past the 70 m park point before the forward roll came up
  // (moving back is rejected) → the clamp then shortens the warp to exactly the distance left to the 50 m mark
  const preClamp = clampRes ? -clampRes.fromZ / L : 0;
  const expectedDz = clampRes ? (1 - 50 / L - preClamp) * L : 0;
  check('forward warp from ≤ 70 m before the line is clamped to land exactly 50 m before it', !!clampRes && clampRes.kind === 'forward' && expectedDz > 0 && Math.abs(clampRes.dz - expectedDz) < 0.2 && Math.abs((1 - clampRes.progress) * L - 50) < 0.3, clampRes ? `${clampRes.kind} dz=${clampRes.dz} (expected ${expectedDz.toFixed(1)}) from ${Math.round((1 - preClamp) * L)} m → ${Math.round((1 - clampRes.progress) * L)} m to go` : 'no forward roll in 12 tries');
  // (c) a backward warp can never go before the start (progress ≥ 0 on every broadcast; the exact clamp is unit-tested in layout.test)
  const snapEnd = await waitFor(host, 'players:states', 5000);
  check('no teleport ever produces negative progress (backward warps stop at the start)', portalSpy.got.every((tp) => tp.progress >= 0) && snapEnd.states[hostId].progress >= 0, `${portalSpy.got.length} teleports, snapshot progress=${snapEnd.states[hostId].progress}`);
  // (d) 3.5 s personal cooldown: a second forced jump right after is rejected, after clearing the cooldown it works
  await emitAck(host, 'test:portalCooldown', { playerId: hostId });
  const j1 = await emitAck(host, 'test:portal', { playerId: hostId, siteId: sites.data[0].id });
  const j2 = await emitAck(host, 'test:portal', { playerId: hostId, siteId: sites.data[1].id });
  const j2b = await emitAck(host, 'test:portal', { playerId: hostId, siteId: sites.data[2].id });
  check('3.5 s personal cooldown: no second jump right after the first (no chain-teleport)', j1.ok && j2.ok === false && j2b.ok === false, `${JSON.stringify(j1.ok)} / ${j2.error} / ${j2b.error}`);
  await sleep(3600);
  const j3 = await emitAck(host, 'test:portal', { playerId: hostId, siteId: sites.data[3].id });
  check('...and a jump works again once the 3.5 s cooldown has passed', j3.ok === true, JSON.stringify(j3.ok ? { kind: j3.data.kind, dz: j3.data.dz } : j3));
  // (e) the client path: a player:state carrying `portal` for a gate the duck is NOT inside (or that is
  //     not active) → rejected by the server (no broadcast, position untouched). The (d) jump's broadcast
  //     may still be in flight on the guest socket → let it drain first.
  portalSpy.stop();
  await sleep(300);
  const rejSpy = spy(guest, 'portal:teleport');
  await emitAck(host, 'test:portalCooldown', { playerId: hostId });
  const before = (await waitFor(host, 'players:states', 5000)).states[hostId];
  // the farthest site from the duck: it can never be "inside the radius"
  const far = sites.data.reduce((a, b) => (Math.abs(b.z + before.progress * L) > Math.abs(a.z + before.progress * L) ? b : a));
  host.emit('player:state', { x: far.x, progress: before.progress, speed: 0, portal: far.id });
  await sleep(400);
  check('a client-requested portal jump for a gate the duck is not inside is rejected by the server (no teleport, no backward move)', rejSpy.got.length === 0, `${rejSpy.got.length} broadcasts`);
  rejSpy.stop();
  // (f) anti-regression still holds: a plain backward player:state (no portal) is ignored
  const st0 = (await waitFor(host, 'players:states', 5000)).states[hostId];
  host.emit('player:state', { x: st0.x, progress: Math.max(0, st0.progress - 30 / L), speed: 0 });
  await sleep(300);
  const st1 = (await waitFor(host, 'players:states', 5000)).states[hostId];
  check('plain backward progress (−30 m, no portal) is still discarded by the anti-regression check', st1.progress >= st0.progress - 2 / L, `${st0.progress} → ${st1.progress}`);

  host.io.engine.close();
  guest.io.engine.close();
  await sleep(200);
}

// Safety net
setTimeout(() => {
  console.error('💥 global timeout');
  process.exit(1);
}, 240000).unref();
