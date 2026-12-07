import { useState } from 'react';
import { useStore } from '../store';
import { api } from '../socket';
import { ACCESSORIES } from '@shared/constants';
import { formatMeters, formatTime } from '../lib/format';
import { Button, Spinner } from './ui';
import { PodiumScene } from '../three/PodiumScene';
import type { RankingEntry } from '@shared/types';

/** Finished racers show their locked finish time; everyone else shows how far they got. */
function finishLine(r: RankingEntry): string {
  return r.finished ? `Về đích sau ${formatTime(r.finishMs)}` : `Chưa về đích · ${formatMeters(r.distance)}`;
}

const MEDALS = ['🥇', '🥈', '🥉'];

export function Podium() {
  const result = useStore((s) => s.result);
  const room = useStore((s) => s.room);
  const myId = useStore((s) => s.myId);
  const pushToast = useStore((s) => s.pushToast);
  const resetToHome = useStore((s) => s.resetToHome);
  const [busy, setBusy] = useState<string | null>(null);

  if (!result) return null;
  const isHost = room?.hostId === myId;
  const rankings = result.rankings;
  const me = rankings.find((r) => r.id === myId);

  const again = async () => {
    setBusy('again');
    const res = await api.restart();
    setBusy(null);
    if (!res.ok) pushToast(res.error ?? 'Không thể bắt đầu lại.', 'bad');
  };
  const lobby = async () => {
    setBusy('lobby');
    const res = await api.toLobby();
    setBusy(null);
    if (!res.ok) pushToast(res.error ?? 'Có lỗi xảy ra.', 'bad');
  };
  const leave = () => {
    api.leave();
    resetToHome();
  };

  return (
    <div className="absolute inset-0 flex flex-col bg-[#0b2a3a] md:flex-row">
      <div className="relative min-h-[40vh] flex-1 md:min-h-0">
        <PodiumScene rankings={rankings} />
      </div>

      <div className="scroll-thin w-full shrink-0 overflow-y-auto bg-slate-900/85 p-4 ring-1 ring-white/10 backdrop-blur-md sm:p-5 md:w-[400px]">
        <div className="text-xs uppercase tracking-widest text-white/50">{result.reason === 'finish' ? 'Tất cả vịt đã về đích!' : result.reason === 'forceEnd' ? 'Chủ phòng đã kết thúc trận đấu sớm' : 'Hết giờ!'}</div>
        <h2 className="font-display text-3xl font-extrabold">Bảng xếp hạng</h2>

        {me && (
          <div className="mt-4 rounded-2xl bg-gradient-to-br from-duck-400/25 to-transparent p-4 ring-1 ring-duck-300/40">
            <div className="text-xs uppercase tracking-widest text-white/60">Kết quả của bạn</div>
            <div className="mt-1 flex items-center gap-3">
              <span className="text-4xl">{MEDALS[me.place - 1] ?? `#${me.place}`}</span>
              <div>
                <div className="font-display text-xl font-bold">
                  Hạng {me.place} / {rankings.length}
                </div>
                <div className="text-sm text-white/75">
                  {finishLine(me)} · {me.accuracy}% trả lời đúng
                </div>
              </div>
            </div>
          </div>
        )}

        <ol className="mt-4 space-y-2">
          {rankings.map((r) => (
            <li
              key={r.id}
              className={`flex items-center gap-3 rounded-2xl p-2.5 ring-1 ${
                r.id === myId ? 'bg-duck-400/15 ring-duck-300/50' : 'bg-white/5 ring-white/10'
              }`}
            >
              <span className="w-7 text-center font-display text-lg font-bold">{MEDALS[r.place - 1] ?? `#${r.place}`}</span>
              <span
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-lg ring-2 ring-white/30"
                style={{ background: r.color }}
              >
                {ACCESSORIES.find((a) => a.id === r.accessory)?.icon ?? '🦆'}
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold">
                  {r.nickname}
                  {r.id === myId && <span className="ml-1 text-duck-300">(Bạn)</span>}
                  {r.isBot && <span className="ml-1 text-[10px] text-white/50">Bot</span>}
                </div>
                <div className="text-[11px] text-white/60">
                  {finishLine(r)} · {r.correct}/{r.total} đúng ({r.accuracy}% trả lời đúng)
                </div>
              </div>
            </li>
          ))}
        </ol>

        <div className="mt-5 flex flex-col gap-2">
          {isHost ? (
            <>
              <Button size="lg" disabled={busy !== null} onClick={() => void again()}>
                {busy === 'again' ? (
                  <>
                    <Spinner /> Đang bắt đầu…
                  </>
                ) : (
                  <>🔁 Chơi Lại</>
                )}
              </Button>
              <Button variant="secondary" disabled={busy !== null} onClick={() => void lobby()}>
                {busy === 'lobby' ? <Spinner /> : '🛋️ Về Sảnh'}
              </Button>
            </>
          ) : (
            <div className="flex items-center justify-center gap-2 rounded-2xl bg-white/5 py-3 text-sm text-white/75 ring-1 ring-white/10">
              <Spinner /> Chủ phòng sẽ bắt đầu ván mới…
            </div>
          )}
          <Button variant="ghost" onClick={leave}>
            Rời phòng
          </Button>
        </div>
      </div>
    </div>
  );
}
