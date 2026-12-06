/** Per-tab session so a page refresh / reconnect can re-join the same room. */
const SESSION_KEY = 'duck-race:session';

export interface Session {
  roomCode: string;
  playerId: string;
}

export function saveSession(roomCode: string, playerId: string) {
  try {
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ roomCode, playerId }));
  } catch {
    /* ignore */
  }
}

export function loadSession(): Session | null {
  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<Session>;
    if (typeof parsed.roomCode === 'string' && typeof parsed.playerId === 'string') {
      return { roomCode: parsed.roomCode, playerId: parsed.playerId };
    }
  } catch {
    /* ignore */
  }
  return null;
}

export function clearSession() {
  try {
    sessionStorage.removeItem(SESSION_KEY);
  } catch {
    /* ignore */
  }
}
