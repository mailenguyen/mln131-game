import type { Socket } from 'socket.io-client';

/**
 * Rough clock offset between the browser and the server (good to ~½ RTT).
 * All server timestamps (quiz deadlines, match end…) are converted to
 * performance.now()-based local deadlines via toLocal().
 */
const clock = { offset: 0, bestRtt: Infinity };

export function syncClock(socket: Socket) {
  const sentAt = performance.now();
  const sentWall = Date.now();
  socket.emit('clock:sync', (serverTime: number) => {
    const rtt = performance.now() - sentAt;
    if (typeof serverTime === 'number' && rtt < clock.bestRtt) {
      clock.bestRtt = rtt;
      clock.offset = serverTime + rtt / 2 - sentWall;
    }
  });
}

/** Current server time expressed on the browser's wall clock */
export function serverNow(): number {
  return Date.now() + clock.offset;
}

/** Convert a server wall-clock timestamp into a performance.now()-based deadline */
export function toLocal(serverTime: number): number {
  return performance.now() + (serverTime - serverNow());
}
