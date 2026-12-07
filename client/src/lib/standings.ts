import { compareRankings } from '@shared/ranking';
import type { MatchPlayer, PlayerState } from '@shared/types';

/** One row of the live leaderboard / progress track (Request #14): a racer plus what we know about it right now */
export interface Standing {
  id: string;
  nickname: string;
  color: string;
  isBot: boolean;
  progress: number;
  x: number;
  finished: boolean;
  finishMs: number;
  /** the human behind this duck is disconnected (snapshot `offline`) — spectators skip it */
  offline: boolean;
  state: PlayerState | null;
}

/**
 * Request #12/#14 — the SAME race-order comparator as the final podium (shared/ranking.ts): finished racers
 * first by finish time, everyone else by distance covered; quiz accuracy never plays a part. Pure, no allocation
 * beyond the output array — called from the 10 Hz HUD and from the spectator target picker.
 */
export function computeStandings(
  players: MatchPlayer[],
  states: Record<string, PlayerState | undefined>,
  gone: string[],
  finishedIds: string[],
  finishMsById: Record<string, number>,
): Standing[] {
  const out: Standing[] = [];
  for (const p of players) {
    if (gone.includes(p.id)) continue;
    const st = states[p.id];
    out.push({
      id: p.id,
      nickname: p.nickname,
      color: p.color,
      isBot: p.isBot,
      progress: st?.progress ?? 0,
      x: st?.x ?? p.x0,
      finished: finishedIds.includes(p.id),
      finishMs: finishMsById[p.id] ?? 0,
      offline: !!st?.offline,
      state: st ?? null,
    });
  }
  out.sort((a, b) => compareRankings(a, b, finishedIds.indexOf(a.id), finishedIds.indexOf(b.id)));
  return out;
}

/**
 * Request #14 — which duck the spectator camera should watch: the leading racer that is still on the course
 * (offline ducks skipped); when everyone has crossed the line, the winner. `exclude` drops the current target
 * (disconnected / cycled past). Returns null only when there is nobody to watch.
 */
export function pickSpectateTarget(
  players: MatchPlayer[],
  states: Record<string, PlayerState | undefined>,
  gone: string[],
  finishedIds: string[],
  finishMsById: Record<string, number>,
  exclude: string | null = null,
): string | null {
  const standings = computeStandings(players, states, gone, finishedIds, finishMsById);
  const live = standings.filter((s) => s.id !== exclude && !s.offline);
  if (!live.length) return standings.find((s) => s.id !== exclude)?.id ?? standings[0]?.id ?? null;
  return (live.find((s) => !s.finished) ?? live[0]).id;
}
