import type { RankingEntry } from './types';

/**
 * Pure race-order comparator for the standings (Request #12) — quiz accuracy is display-only:
 *   1. finished racers always rank ahead of unfinished ones,
 *   2. among finished racers: strictly ascending finish time (`finishMs`); `finishOrder` (the crossing order
 *      recorded by the server) only breaks exact same-millisecond ties — the correct-answer count never does,
 *   3. among unfinished racers (match timeout): strictly descending progress (distance covered).
 * Used by the server's final rankings, the live HUD standings and the unit tests.
 */
export function compareRankings(
  a: Pick<RankingEntry, 'finished' | 'finishMs' | 'progress'>,
  b: Pick<RankingEntry, 'finished' | 'finishMs' | 'progress'>,
  finishOrderA = 0,
  finishOrderB = 0,
): number {
  if (a.finished !== b.finished) return a.finished ? -1 : 1;
  if (a.finished && b.finished) {
    if (a.finishMs !== b.finishMs) return a.finishMs - b.finishMs;
    return finishOrderA - finishOrderB;
  }
  return b.progress - a.progress;
}
