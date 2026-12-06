import { useState } from 'react';
import { useStore, colorHex } from '../store';
import { api } from '../socket';
import { ACCESSORIES, DUCK_COLORS, NICKNAME_MAX_LENGTH } from '@shared/constants';
import { Button, Card, Input, SectionTitle, Spinner } from './ui';
import { DuckPreview } from './DuckPreview';

export function Home() {
  const profile = useStore((s) => s.profile);
  const setProfile = useStore((s) => s.setProfile);
  const enterRoom = useStore((s) => s.enterRoom);
  const connection = useStore((s) => s.connection);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState<'create' | 'join' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const offline = connection !== 'connected';

  const payload = () => ({
    nickname: profile.nickname.trim() || 'Vịt Vô Danh',
    colorId: profile.colorId,
    color: colorHex(profile.colorId),
    accessory: profile.accessory,
  });

  const run = async (kind: 'create' | 'join') => {
    if (offline || busy) return;
    setBusy(kind);
    setError(null);
    const res = kind === 'create' ? await api.createRoom(payload()) : await api.joinRoom(code.trim(), payload());
    setBusy(null);
    if (!res.ok || !res.data) {
      setError(res.error ?? 'Có lỗi xảy ra, vui lòng thử lại.');
      return;
    }
    enterRoom(res.data.playerId, res.data);
  };

  return (
    <div className="scroll-thin absolute inset-0 overflow-y-auto bg-gradient-to-b from-[#5ec8ee] via-[#2ba3cf] to-[#0e5e7f]">
      <div className="pointer-events-none absolute -top-16 right-[10%] h-64 w-64 rounded-full bg-yellow-200/40 blur-3xl" />
      <svg
        className="pointer-events-none absolute bottom-0 left-0 h-40 w-full opacity-25"
        viewBox="0 0 1440 220"
        preserveAspectRatio="none"
      >
        <path fill="#ffffff" d="M0,120 C240,180 480,60 720,120 C960,180 1200,60 1440,120 L1440,220 L0,220 Z" />
      </svg>

      <div className="relative mx-auto flex min-h-full w-full max-w-6xl flex-col items-center justify-center gap-6 px-4 py-8 sm:px-8">
        <header className="animate-fade-in text-center">
          <div className="animate-float text-6xl sm:text-7xl">🦆</div>
          <h1 className="text-shadow-lg mt-2 font-display text-4xl font-extrabold text-white sm:text-6xl">Đua Vịt Ôn Tập</h1>
          <p className="mt-2 text-sm text-white/85 sm:text-base">
            Đua vịt 3D nhiều người chơi · trả lời câu hỏi để nhận buff · 5 phút mỗi trận
          </p>
        </header>

        <div className="grid w-full gap-5 lg:grid-cols-[1.15fr_1fr]">
          {/* Profile */}
          <Card className="animate-pop-in p-5 sm:p-6">
            <SectionTitle hint="Đây là vịt của bạn 🦆">Hồ sơ vịt</SectionTitle>
            <label className="mb-1.5 block text-sm text-white/70">Biệt danh</label>
            <Input
              value={profile.nickname}
              maxLength={NICKNAME_MAX_LENGTH}
              onChange={(e) => setProfile({ nickname: e.target.value })}
              placeholder="Nhập biệt danh…"
            />

            <div className="mt-4">
              <label className="mb-1.5 block text-sm text-white/70">Màu lông</label>
              <div className="flex flex-wrap gap-2">
                {DUCK_COLORS.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    title={c.label}
                    aria-label={c.label}
                    onClick={() => setProfile({ colorId: c.id })}
                    className={`h-10 w-10 rounded-full ring-2 ring-offset-2 ring-offset-[#0b1f2a] transition hover:scale-110 ${
                      profile.colorId === c.id ? 'scale-110 ring-white' : 'ring-transparent'
                    }`}
                    style={{ background: c.hex }}
                  />
                ))}
              </div>
            </div>

            <div className="mt-4">
              <label className="mb-1.5 block text-sm text-white/70">Phụ kiện</label>
              <div className="flex flex-wrap gap-2">
                {ACCESSORIES.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => setProfile({ accessory: a.id })}
                    className={`flex h-10 items-center gap-1.5 rounded-full px-3.5 text-sm font-semibold ring-1 transition ${
                      profile.accessory === a.id
                        ? 'bg-duck-400 text-slate-900 ring-duck-300'
                        : 'bg-white/10 text-white ring-white/15 hover:bg-white/20'
                    }`}
                  >
                    <span>{a.icon}</span>
                    {a.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-4 overflow-hidden rounded-2xl bg-gradient-to-b from-sky-300/30 to-sky-700/30 ring-1 ring-white/10">
              <DuckPreview color={colorHex(profile.colorId)} accessory={profile.accessory} />
            </div>
          </Card>

          <div className="flex flex-col gap-5">
            {/* Room */}
            <Card className="animate-pop-in p-5 sm:p-6">
              <SectionTitle>Chơi cùng bạn bè</SectionTitle>
              <Button size="lg" className="w-full" disabled={offline || !!busy} onClick={() => void run('create')}>
                {busy === 'create' ? (
                  <>
                    <Spinner /> Đang tạo phòng…
                  </>
                ) : (
                  <>➕ Tạo Phòng</>
                )}
              </Button>
              <div className="my-4 flex items-center gap-3 text-xs uppercase tracking-widest text-white/40">
                <div className="h-px flex-1 bg-white/15" />
                hoặc
                <div className="h-px flex-1 bg-white/15" />
              </div>
              <div className="flex gap-2">
                <Input
                  inputMode="numeric"
                  maxLength={4}
                  placeholder="••••"
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && code.length === 4) void run('join');
                  }}
                  className="text-center text-xl font-bold tracking-[0.4em]"
                />
                <Button
                  variant="secondary"
                  className="shrink-0"
                  disabled={offline || !!busy || code.length !== 4}
                  onClick={() => void run('join')}
                >
                  {busy === 'join' ? <Spinner /> : <>🚪 Vào Phòng</>}
                </Button>
              </div>
              {error && <p className="mt-3 animate-fade-in text-sm text-rose-300">⚠️ {error}</p>}
              {offline && <p className="mt-3 text-sm text-white/60">Đang kết nối máy chủ…</p>}
            </Card>

          </div>
        </div>
      </div>
    </div>
  );
}
