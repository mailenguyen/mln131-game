import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { useStore } from '../store';
import { api } from '../socket';
import { validateQuestions } from '@shared/questions';
import { ACCESSORIES, MAX_PLAYERS, MIN_PLAYERS } from '@shared/constants';
import { Badge, Button, Card, SectionTitle, Spinner, Textarea } from './ui';

type QStatus = { kind: 'ok' | 'err'; msg: string } | null;

export function Lobby() {
  const room = useStore((s) => s.room);
  const myId = useStore((s) => s.myId);
  const questions = useStore((s) => s.questions);
  const resetToHome = useStore((s) => s.resetToHome);
  const pushToast = useStore((s) => s.pushToast);

  const [text, setText] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [qStatus, setQStatus] = useState<QStatus>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  // Keep the editor in sync with the server's bank unless the host is mid-edit.
  useEffect(() => {
    if (!dirty) setText(null);
  }, [questions, dirty]);

  if (!room) return null;

  const isHost = room.hostId === myId;
  const players = room.players;
  const bots = players.filter((p) => p.isBot);
  // Request #14: spectators (host / admin by default) watch without a duck — they count against neither the
  // 30-duck cap nor MIN_PLAYERS and never appear in rankings
  const spectators = players.filter((p) => p.isSpectator);
  const racers = players.filter((p) => !p.isSpectator);
  const total = racers.length;
  const iAmSpectator = players.find((p) => p.id === myId)?.isSpectator ?? false;
  const jsonText = text ?? JSON.stringify(questions ?? [], null, 2);

  const act = async (key: string, fn: () => Promise<{ ok: boolean; error?: string }>) => {
    setBusy(key);
    const res = await fn();
    setBusy(null);
    if (!res.ok) pushToast(res.error ?? 'Thao tác thất bại.', 'bad');
  };

  const applyQuestions = async () => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch (e) {
      setQStatus({ kind: 'err', msg: `JSON không hợp lệ: ${(e as Error).message}` });
      return;
    }
    const v = validateQuestions(parsed);
    if (!v.ok) {
      setQStatus({ kind: 'err', msg: v.error });
      return;
    }
    setBusy('q');
    const res = await api.setQuestions(v.questions);
    setBusy(null);
    if (!res.ok) setQStatus({ kind: 'err', msg: res.error ?? 'Không thể áp dụng câu hỏi.' });
    else {
      setQStatus({ kind: 'ok', msg: `✓ Đã áp dụng ${v.questions.length} câu hỏi.` });
      setDirty(false);
    }
  };

  const onFile = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    const reader = new FileReader();
    reader.onload = () => {
      setText(String(reader.result ?? ''));
      setDirty(true);
      setQStatus({ kind: 'ok', msg: `Đã tải tệp "${f.name}" — nhấn Áp dụng để dùng.` });
    };
    reader.onerror = () => setQStatus({ kind: 'err', msg: 'Không đọc được tệp.' });
    reader.readAsText(f);
  };

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(room.code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      pushToast(`Mã phòng: ${room.code}`, 'info');
    }
  };

  const leave = async () => {
    setLeaving(true);
    api.leave();
    resetToHome();
  };

  const statusBanner =
    room.status === 'racing' ? (
      <div className="rounded-2xl bg-amber-400/20 px-4 py-2.5 text-sm text-amber-100 ring-1 ring-amber-300/40">
        🏁 Trận đấu đang diễn ra — bạn sẽ được tham gia vòng sau.
      </div>
    ) : room.status === 'finished' ? (
      <div className="rounded-2xl bg-white/10 px-4 py-2.5 text-sm text-white/80 ring-1 ring-white/15">
        ⏳ Trận đấu vừa kết thúc — đang chờ chủ phòng…
      </div>
    ) : null;

  return (
    <div className="scroll-thin absolute inset-0 overflow-y-auto bg-gradient-to-b from-[#3fb4dc] via-[#1e7fad] to-[#0b3b55]">
      <div className="mx-auto flex min-h-full w-full max-w-6xl flex-col gap-5 px-4 py-6 sm:px-8">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="ghost" size="sm" onClick={() => void leave()} disabled={leaving}>
              ← Rời phòng
            </Button>
            <div>
              <div className="text-xs uppercase tracking-widest text-white/60">Mã phòng</div>
              <div className="text-shadow font-display text-3xl font-extrabold tracking-[0.3em] text-white">{room.code}</div>
            </div>
            <button
              onClick={() => void copyCode()}
              className="rounded-full bg-white/15 px-3 py-1.5 text-sm font-semibold text-white ring-1 ring-white/15 transition hover:bg-white/25"
            >
              {copied ? '✓ Đã chép' : '📋 Sao chép'}
            </button>
          </div>
          <div className="text-right text-sm text-white/80">
            <div>
              <b>{total}</b> / {room.maxPlayers} vịt đua
            </div>
            {spectators.length > 0 && <div className="text-white/65">{spectators.length} quan sát</div>}
          </div>
        </header>

        {statusBanner}

        <div className="grid gap-5 lg:grid-cols-[1fr_1.1fr]">
          {/* Players */}
          <Card className="p-5">
            <SectionTitle hint={`${total}/${room.maxPlayers}`}>Người chơi trong phòng</SectionTitle>
            <ul className="grid gap-2 sm:grid-cols-2">
              {players.map((p) => (
                <li key={p.id} className="flex items-center gap-3 rounded-2xl bg-white/10 p-2.5 ring-1 ring-white/10">
                  <span
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-xl ring-2 ring-white/40"
                    style={{ background: p.color }}
                  >
                    {ACCESSORIES.find((a) => a.id === p.accessory)?.icon ?? '🦆'}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold">
                      {p.nickname}
                      {p.id === myId && <span className="ml-1 text-duck-300">(Bạn)</span>}
                    </div>
                    <div className="mt-0.5 flex flex-wrap gap-1">
                      {p.isHost && <Badge tone="gold">👑 Chủ phòng</Badge>}
                      {p.isSpectator && <Badge tone="good">👁 Quan sát</Badge>}
                      {p.isBot && <Badge>🤖 Bot</Badge>}
                    </div>
                  </div>
                </li>
              ))}
            </ul>

            {isHost && room.status === 'lobby' && (
              <div className="mt-4 flex flex-wrap gap-2">
                <Button variant="secondary" size="sm" disabled={total >= MAX_PLAYERS || busy === 'bot'} onClick={() => void act('bot', api.addBot)}>
                  🤖 Thêm Bot
                </Button>
                <Button variant="secondary" size="sm" disabled={bots.length === 0 || busy === 'bot'} onClick={() => void act('bot', api.removeBot)}>
                  Bỏ Bot
                </Button>
              </div>
            )}
          </Card>

          <div className="flex flex-col gap-5">
            {/* Questions */}
            <Card className="p-5">
              <SectionTitle hint={room.customQuestions ? 'Tùy chỉnh' : 'Mặc định'}>
                Ngân hàng câu hỏi · {room.questionsCount} câu
              </SectionTitle>
              {isHost && room.status === 'lobby' ? (
                <>
                  <Textarea
                    rows={9}
                    value={jsonText}
                    onChange={(e) => {
                      setText(e.target.value);
                      setDirty(true);
                      setQStatus(null);
                    }}
                  />
                  <div className="mt-3 flex flex-wrap gap-2">
                    <input ref={fileRef} type="file" accept="application/json,.json" className="hidden" onChange={onFile} />
                    <Button variant="secondary" size="sm" onClick={() => fileRef.current?.click()}>
                      📄 Tải tệp .json
                    </Button>
                    <Button size="sm" disabled={busy === 'q'} onClick={() => void applyQuestions()}>
                      {busy === 'q' ? <Spinner /> : '✓ Áp dụng'}
                    </Button>
                    <Button variant="ghost" size="sm" disabled={busy === 'q' || !room.customQuestions} onClick={() => void act('q', api.resetQuestions)}>
                      Khôi phục mặc định
                    </Button>
                  </div>
                  {qStatus && (
                    <p className={`mt-2 text-sm ${qStatus.kind === 'ok' ? 'text-emerald-300' : 'text-rose-300'}`}>{qStatus.msg}</p>
                  )}
                </>
              ) : (
                <p className="text-sm text-white/75">
                  {room.customQuestions ? 'Ngân hàng câu hỏi tùy chỉnh' : 'Ngân hàng câu hỏi mặc định'}
                </p>
              )}
            </Card>

            {/* Start */}
            <Card className="p-5">
              <SectionTitle>Bắt đầu</SectionTitle>
              {isHost ? (
                <>
                  {/* Request #14: the host watches by default — opt in to race here (lobby only) */}
                  {room.status === 'lobby' && (
                    <div className="mb-3">
                      <button
                        type="button"
                        aria-pressed={!iAmSpectator}
                        disabled={busy === 'spec'}
                        onClick={() => void act('spec', () => api.setSpectating(!iAmSpectator))}
                        className={`flex w-full items-center justify-between rounded-2xl px-4 py-2.5 text-left text-sm font-semibold ring-1 transition ${
                          iAmSpectator ? 'bg-white/10 text-white/85 ring-white/15 hover:bg-white/15' : 'bg-duck-300/20 text-white ring-duck-300/60 hover:bg-duck-300/25'
                        }`}
                      >
                        <span>🦆 Chủ phòng tham gia đua</span>
                        <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${iAmSpectator ? 'bg-white/15 text-white/80' : 'bg-duck-300 text-slate-900'}`}>
                          {iAmSpectator ? 'TẮT' : 'BẬT'}
                        </span>
                      </button>
                      <p className="mt-1.5 text-xs text-white/65">
                        {iAmSpectator
                          ? '👁 Bạn chỉ quan sát: không có vịt, không nhận câu hỏi, không bị xếp hạng — có nút "Kết thúc sớm" và bảng xếp hạng trực tiếp.'
                          : 'Bạn sẽ có một vịt đua như mọi người.'}
                      </p>
                    </div>
                  )}
                  <Button size="lg" className="w-full" disabled={room.status !== 'lobby' || total < MIN_PLAYERS || busy === 'start'} onClick={() => void act('start', api.startMatch)}>
                    {busy === 'start' ? (
                      <>
                        <Spinner /> Đang bắt đầu…
                      </>
                    ) : (
                      <>🏁 Bắt Đầu</>
                    )}
                  </Button>
                  {room.status === 'lobby' && total < MIN_PLAYERS && (
                    <p className="mt-2 text-center text-sm text-white/70">
                      Cần {MIN_PLAYERS} vịt đua — thêm Bot hoặc bật "Chủ phòng tham gia đua"
                    </p>
                  )}
                </>
              ) : (
                <div className="flex items-center justify-center gap-2 py-3 text-sm text-white/80">
                  <Spinner /> Đang chờ chủ phòng bắt đầu…
                </div>
              )}
            </Card>
          </div>
        </div>
      </div>
    </div>
  );
}
