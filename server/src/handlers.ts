import type { Server, Socket } from 'socket.io';
import type {
  Ack,
  ClientStatePayload,
  JoinResult,
  MatchStartPayload,
  ProfilePayload,
  QuizQuestionPayload,
} from '../../shared/types';
import { ACCESSORIES, DUCK_COLORS, MAX_PLAYERS, NICKNAME_MAX_LENGTH } from '../../shared/constants';
import { validateQuestions } from '../../shared/questions';
import type { Room, RoomManager } from './rooms';

type Cb = (ack: Ack<unknown>) => void;
const ok = <T>(cb: Cb, data: T) => cb({ ok: true, data });
const fail = (cb: Cb, error: string) => cb({ ok: false, error });
const isCb = (v: unknown): v is Cb => typeof v === 'function';

export function sanitizeProfile(input: unknown): ProfilePayload | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as Record<string, unknown>;
  const nickname =
    typeof raw.nickname === 'string'
      ? raw.nickname.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, NICKNAME_MAX_LENGTH)
      : '';
  if (nickname.length < 1) return null;
  const color = DUCK_COLORS.find((c) => c.id === raw.colorId) ?? DUCK_COLORS[0];
  const accessory = ACCESSORIES.find((a) => a.id === raw.accessory)?.id ?? 'none';
  return { nickname, colorId: color.id, color: color.hex, accessory };
}

export function registerHandlers(io: Server, manager: RoomManager, socket: Socket) {
  const data = socket.data as { roomCode?: string; playerId?: string };

  const roomOf = (): Room | undefined => (data.roomCode ? manager.get(data.roomCode) : undefined);
  const playerOf = () => {
    const room = roomOf();
    const id = data.playerId;
    return room && id ? room.players.get(id) : undefined;
  };
  const isHost = () => {
    const room = roomOf();
    return !!room && data.playerId === room.hostId;
  };

  // ---- clock synchronisation (lets clients convert server timestamps) ------
  socket.on('clock:sync', (cb: unknown) => {
    if (typeof cb === 'function') cb(Date.now());
  });

  const attach = (room: Room, playerId: string) => {
    data.roomCode = room.code;
    data.playerId = playerId;
    manager.bind(socket.id, room);
    socket.join(room.code);
  };

  const leave = () => {
    const room = roomOf();
    if (!room) return;
    const pid = data.playerId;
    data.roomCode = undefined;
    data.playerId = undefined;
    manager.unbind(socket.id);
    socket.leave(room.code);
    socket.leave(room.matchRoom);
    if (pid) room.removePlayer(pid);
  };

  // ---- lobby ----------------------------------------------------------------
  socket.on('room:create', (profile: unknown, cb: unknown) => {
    if (!isCb(cb)) return;
    const p = sanitizeProfile(profile);
    if (!p) return fail(cb, 'Biệt danh không hợp lệ (1–16 ký tự).');
    const room = manager.create();
    // Request #14: the creator is the host / admin → spectator by default (lobby toggle "Chủ phòng tham gia đua" opts in)
    const player = room.addHuman(socket.id, p, true);
    // Only leave the previous room once the new one is guaranteed.
    if (data.roomCode) leave();
    attach(room, player.id);
    const state = room.broadcastRoom();
    ok<JoinResult>(cb, { room: state, questions: room.questions, playerId: player.id });
  });

  socket.on('room:join', (payload: unknown, cb: unknown) => {
    if (!isCb(cb)) return;
    const { code, profile } = (payload ?? {}) as { code?: unknown; profile?: unknown };
    const room = manager.get(String(code ?? ''));
    if (!room) return fail(cb, `Không tìm thấy phòng "${String(code ?? '').trim()}".`);
    if (room.activePlayers.length >= MAX_PLAYERS) {
      return fail(cb, `Phòng đã đầy (tối đa ${MAX_PLAYERS} người chơi).`);
    }
    const p = sanitizeProfile(profile);
    if (!p) return fail(cb, 'Biệt danh không hợp lệ (1–16 ký tự).');
    const player = room.addHuman(socket.id, p);
    if (data.roomCode) leave();
    attach(room, player.id);
    const state = room.broadcastRoom();
    ok<JoinResult>(cb, { room: state, playerId: player.id });
  });

  socket.on('room:rejoin', (payload: unknown, cb: unknown) => {
    if (!isCb(cb)) return;
    const { code, playerId } = (payload ?? {}) as { code?: unknown; playerId?: unknown };
    const room = manager.get(String(code ?? ''));
    if (!room) return fail(cb, 'Phòng không còn tồn tại.');
    const player = room.reattach(String(playerId ?? ''), socket.id);
    if (!player) return fail(cb, 'Không thể tham gia lại phòng.');
    attach(room, player.id);
    const inMatch = !!room.resumePayload(player);
    if (inMatch) socket.join(room.matchRoom);
    const state = room.broadcastRoom();
    ok<JoinResult>(cb, {
      room: state,
      questions: player.id === room.hostId ? room.questions : undefined,
      playerId: player.id,
    });
    if (inMatch) {
      const resume: MatchStartPayload | null = room.resumePayload(player);
      if (resume) socket.emit('match:start', resume);
      const quiz: QuizQuestionPayload | null = room.currentQuizPayload();
      if (quiz && !player.isSpectator) socket.emit('quiz:question', quiz); // Request #14: spectators get no popups
    }
  });

  socket.on('room:leave', () => leave());

  // Request #14: switch between watching (no duck) and racing — lobby only, for oneself
  socket.on('room:setSpectating', (payload: unknown, cb: unknown) => {
    if (!isCb(cb)) return;
    const room = roomOf();
    const p = playerOf();
    if (!room || !p) return fail(cb, 'Không tìm thấy phòng.');
    const spectate = (payload as { spectate?: unknown } | null)?.spectate;
    if (typeof spectate !== 'boolean') return fail(cb, 'Tham số không hợp lệ.');
    const res = room.setSpectating(p.id, spectate);
    if (!res.ok) return fail(cb, res.error ?? 'Không thể đổi.');
    ok(cb, res.isSpectator);
  });

  // Request #14 — "Kết thúc sớm": host only, racing only; everyone lands on the podium with race-order rankings
  socket.on('match:forceEnd', (cb: unknown) => {
    if (!isCb(cb)) return;
    const room = roomOf();
    const p = playerOf();
    if (!room || !p) return fail(cb, 'Không tìm thấy phòng.');
    const res = room.forceEnd(p.id);
    if (!res.ok) return fail(cb, res.error ?? 'Không thể kết thúc trận đấu.');
    ok(cb, true);
  });

  socket.on('room:addBot', (cb: unknown) => {
    if (!isCb(cb)) return;
    const room = roomOf();
    if (!room || !isHost()) return fail(cb, 'Chỉ chủ phòng mới có thể thêm Bot.');
    if (room.status === 'racing') return fail(cb, 'Không thể thêm Bot khi trận đấu đang diễn ra.');
    if (!room.addBot()) return fail(cb, `Phòng đã đầy (tối đa ${MAX_PLAYERS} người chơi).`);
    room.broadcastRoom();
    ok(cb, true);
  });

  // Automated-tests only (never registered unless the server runs with TEST_HOOKS=1).
  if (process.env.TEST_HOOKS === '1') {
    socket.on('test:finishBot', (cb: unknown) => {
      if (!isCb(cb)) return;
      const room = roomOf();
      ok(cb, room ? room.debugFinishBot() : false);
    });
    // arm a combat item / drop an egg for a player without waiting for a lucky card draw
    socket.on('test:armWeapon', (payload: unknown, cb: unknown) => {
      const room = roomOf();
      const p = playerOf();
      const { kind, playerId } = (payload ?? {}) as { kind?: unknown; playerId?: unknown };
      if (!isCb(cb)) return;
      if (!room || !p || typeof kind !== 'string' || !['rocket', 'sonic', 'egg'].includes(kind)) {
        fail(cb, 'invalid');
        return;
      }
      const targetId = typeof playerId === 'string' && room.players.has(playerId) ? playerId : p.id;
      ok(cb, room.debugArm(targetId, kind as 'rocket' | 'sonic' | 'egg'));
    });
    socket.on('test:resetFighter', (payload: unknown, cb: unknown) => {
      const room = roomOf();
      const p = playerOf();
      const { playerId } = (payload ?? {}) as { playerId?: unknown };
      if (!isCb(cb)) return;
      if (!room || !p) {
        fail(cb, 'no room');
        return;
      }
      const targetId = typeof playerId === 'string' && room.players.has(playerId) ? playerId : p.id;
      ok(cb, room.debugResetFighter(targetId));
    });
    // Request #10: force a portal jump (bounds + clamps still apply) / read the portal site list
    socket.on('test:portal', (payload: unknown, cb: unknown) => {
      const room = roomOf();
      const p = playerOf();
      const { playerId, siteId } = (payload ?? {}) as { playerId?: unknown; siteId?: unknown };
      if (!isCb(cb)) return;
      if (!room || !p) {
        fail(cb, 'no room');
        return;
      }
      const targetId = typeof playerId === 'string' && room.players.has(playerId) ? playerId : p.id;
      const tp = room.players.get(targetId);
      const site = typeof siteId === 'number' ? siteId : tp && tp.portalCount === 0 ? 1 : (tp?.portalCount ?? 0) + 1;
      const res = room.debugPortal(targetId, site);
      if (!res) {
        fail(cb, 'portal rejected');
        return;
      }
      ok(cb, res);
    });
    socket.on('test:portalCooldown', (payload: unknown, cb: unknown) => {
      const room = roomOf();
      const p = playerOf();
      const { playerId } = (payload ?? {}) as { playerId?: unknown };
      if (!isCb(cb)) return;
      if (!room || !p) {
        fail(cb, 'no room');
        return;
      }
      const targetId = typeof playerId === 'string' && room.players.has(playerId) ? playerId : p.id;
      ok(cb, room.debugPortalCooldown(targetId));
    });
    socket.on('test:portalSites', (cb: unknown) => {
      if (!isCb(cb)) return;
      const room = roomOf();
      ok(cb, room?.match ? room.match.portals : []);
    });
  }

  socket.on('room:removeBot', (cb: unknown) => {
    if (!isCb(cb)) return;
    const room = roomOf();
    if (!room || !isHost()) return fail(cb, 'Chỉ chủ phòng mới có thể bỏ Bot.');
    if (!room.removeLastBot()) return fail(cb, 'Không có Bot nào để bỏ.');
    room.broadcastRoom();
    ok(cb, true);
  });

  socket.on('room:setQuestions', (payload: unknown, cb: unknown) => {
    if (!isCb(cb)) return;
    const room = roomOf();
    if (!room || !isHost()) return fail(cb, 'Chỉ chủ phòng mới có thể sửa ngân hàng câu hỏi.');
    if (room.status !== 'lobby') return fail(cb, 'Không thể sửa câu hỏi khi trận đấu đang diễn ra.');
    const raw = (payload as { questions?: unknown } | null)?.questions;
    const v = validateQuestions(raw);
    if (!v.ok) return fail(cb, v.error);
    room.setQuestions(v.questions);
    ok(cb, v.questions.length);
  });

  socket.on('room:resetQuestions', (cb: unknown) => {
    if (!isCb(cb)) return;
    const room = roomOf();
    if (!room || !isHost()) return fail(cb, 'Chỉ chủ phòng mới có thể khôi phục câu hỏi.');
    if (room.status !== 'lobby') return fail(cb, 'Không thể sửa câu hỏi khi trận đấu đang diễn ra.');
    room.resetQuestions(manager.defaultQuestions);
    ok(cb, manager.defaultQuestions.length);
  });

  socket.on('room:start', (cb: unknown) => {
    if (!isCb(cb)) return;
    const room = roomOf();
    if (!room || !isHost()) return fail(cb, 'Chỉ chủ phòng mới có thể bắt đầu trận đấu.');
    const res = room.startMatch();
    if (!res.ok) return fail(cb, res.error);
    ok(cb, true);
  });

  socket.on('match:restart', (cb: unknown) => {
    if (!isCb(cb)) return;
    const room = roomOf();
    if (!room || !isHost()) return fail(cb, 'Chỉ chủ phòng mới có thể bắt đầu trận đấu.');
    const res = room.startMatch();
    if (!res.ok) return fail(cb, res.error);
    ok(cb, true);
  });

  socket.on('room:lobby', (cb: unknown) => {
    if (!isCb(cb)) return;
    const room = roomOf();
    if (!room || !isHost()) return fail(cb, 'Chỉ chủ phòng mới có thể quay về sảnh.');
    if (room.status === 'finished') room.backToLobby();
    ok(cb, true);
  });

  // ---- in-match -------------------------------------------------------------
  socket.on('player:state', (st: unknown) => {
    const room = roomOf();
    const p = playerOf();
    if (!room || !p) return;
    room.handleState(p.id, st as Partial<ClientStatePayload> | null | undefined);
  });

  socket.on('quiz:answer', (payload: unknown) => {
    const room = roomOf();
    const p = playerOf();
    if (!room || !p) return;
    const { questionId, index } = (payload ?? {}) as { questionId?: unknown; index?: unknown };
    room.handleAnswer(p.id, questionId, index);
  });

  // ---- mystery cards --------------------------------------------------------
  socket.on('cards:pick', (payload: unknown) => {
    const room = roomOf();
    const p = playerOf();
    if (!room || !p) return;
    const { pickId, kind } = (payload ?? {}) as { pickId?: unknown; kind?: unknown };
    room.handleCardPick(p.id, pickId, kind);
  });

  // Space / touch fire button: launch the armed Tên Lửa Nước or Súng Sóng Âm
  socket.on('combat:fire', (payload: unknown, cb: unknown) => {
    const room = roomOf();
    const p = playerOf();
    if (!room || !p) return;
    const { kind } = (payload ?? {}) as { kind?: unknown };
    const res = room.handleFire(p.id, kind);
    if (typeof cb === 'function') cb(res);
  });

  // Client absorbed a log hit with its shield → keep the server in sync
  socket.on('shield:consumed', () => {
    const room = roomOf();
    const p = playerOf();
    if (room && p) room.consumeShield(p.id);
  });

  socket.on('disconnect', () => manager.handleDisconnect(socket.id));
}
