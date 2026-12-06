import { useEffect } from 'react';
import { useStore } from './store';
import { useKeyboard } from './hooks/useKeyboard';
import { sfx } from './lib/sfx';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Home } from './components/Home';
import { Lobby } from './components/Lobby';
import { Game } from './components/Game';
import { Podium } from './components/Podium';

export default function App() {
  const screen = useStore((s) => s.screen);
  const connection = useStore((s) => s.connection);
  useKeyboard(screen === 'game');

  // Browsers only allow audio after a user gesture — unlock on the first one.
  useEffect(() => {
    const unlock = () => sfx.unlock();
    window.addEventListener('pointerdown', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, []);

  return (
    <ErrorBoundary>
      <div className="fixed inset-0 select-none overflow-hidden bg-[#0b2a3a] font-sans text-white">
        {screen === 'home' && <Home />}
        {screen === 'lobby' && <Lobby />}
        {screen === 'game' && (
          <ErrorBoundary title="Không thể dựng cảnh 3D 😵">
            <Game />
          </ErrorBoundary>
        )}
        {screen === 'podium' && (
          <ErrorBoundary title="Không thể dựng cảnh 3D 😵">
            <Podium />
          </ErrorBoundary>
        )}
        {connection !== 'connected' && (
          <div className="pointer-events-none absolute inset-x-0 top-0 z-[70] flex justify-center p-2">
            <div className="animate-slide-down rounded-full bg-slate-900/85 px-4 py-1.5 text-sm text-white/90 ring-1 ring-white/15">
              {connection === 'connecting' ? 'Đang kết nối máy chủ…' : 'Mất kết nối — đang thử kết nối lại…'}
            </div>
          </div>
        )}
      </div>
    </ErrorBoundary>
  );
}
