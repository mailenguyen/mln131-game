import { useEffect } from 'react';
import { Canvas } from '@react-three/fiber';
import { CAMERA, MAX_DPR, QUIZ_FLASH_MS } from '@shared/constants';
import { useStore } from '../store';
import { RiverScene } from '../three/RiverScene';
import { HUD } from './HUD';
import { QuizModal } from './QuizModal';
import { TouchControls } from './TouchControls';
import { sim } from '../sim';
import { input } from '../input';
import { fireWeapon, socket } from '../socket';
import { particleStats } from '../three/particles';

/** 0.35 s green/red border flash when the quiz modal closes */
function FlashOverlay() {
  const flash = useStore((s) => s.flash);
  const clearFlash = useStore((s) => s.clearFlash);
  useEffect(() => {
    if (!flash) return;
    // the CSS `flash` animation runs QUIZ_FLASH_MS; unmount shortly after it has faded
    const t = setTimeout(clearFlash, QUIZ_FLASH_MS + 100);
    return () => clearTimeout(t);
  }, [flash, clearFlash]);
  if (!flash) return null;
  const color = flash.tone === 'good' ? '#34d399' : '#fb7185';
  return (
    <div
      key={flash.id}
      className="pointer-events-none absolute inset-0 z-[45] animate-flash"
      style={{ boxShadow: `inset 0 0 0 8px ${color}, inset 0 0 90px ${color}66` }}
    />
  );
}

function FinishSplash() {
  const result = useStore((s) => s.result)!;
  const myId = useStore((s) => s.myId);
  const iWon = result.winnerId === myId;
  const isSpectator = useStore((s) => s.isSpectator);
  const myPlace = result.rankings.find((r) => r.id === myId)?.place;
  const title =
    result.reason === 'timeout' ? 'HẾT GIỜ! ⏰' : result.reason === 'forceEnd' ? 'KẾT THÚC SỚM! 🏁' : iWon ? 'VỀ ĐÍCH! 🏆' : 'KẾT THÚC! 🏁';
  const sub = isSpectator
    ? `Chủ phòng đã kết thúc trận đấu · ${result.winnerNickname ?? '—'} về nhất · đang tổng kết…`
    : iWon
    ? 'Bạn là vịt nhanh nhất dòng sông!'
    : `Bạn xếp hạng ${myPlace ?? '?'} · đang tổng kết…`;
  return (
    <div className="pointer-events-none absolute inset-0 z-40 flex animate-fade-in flex-col items-center justify-center bg-slate-900/40">
      <div className="text-shadow-lg animate-count-pop font-display text-5xl font-extrabold text-white sm:text-7xl">{title}</div>
      <div className="mt-3 rounded-full bg-slate-900/75 px-5 py-2 text-base font-semibold text-duck-300 sm:text-lg">{sub}</div>
    </div>
  );
}

export function Game() {
  const result = useStore((s) => s.result);
  const showPodium = useStore((s) => s.showPodium);

  // `?debug=1` exposes the live sim state for automated probes (inert otherwise).
  useEffect(() => {
    if (!new URLSearchParams(location.search).has('debug')) return;
    (window as unknown as { __duckSim?: unknown }).__duckSim = sim;
    (window as unknown as { __duckInput?: unknown }).__duckInput = input;
    (window as unknown as { __duckStore?: unknown }).__duckStore = useStore;
    (window as unknown as { __duckSocket?: unknown }).__duckSocket = socket;
    (window as unknown as { __duckFire?: unknown }).__duckFire = fireWeapon;
    (window as unknown as { __duckParticles?: unknown }).__duckParticles = particleStats;
    return () => {
      delete (window as unknown as { __duckSim?: unknown }).__duckSim;
      delete (window as unknown as { __duckInput?: unknown }).__duckInput;
      delete (window as unknown as { __duckStore?: unknown }).__duckStore;
      delete (window as unknown as { __duckSocket?: unknown }).__duckSocket;
      delete (window as unknown as { __duckFire?: unknown }).__duckFire;
      delete (window as unknown as { __duckParticles?: unknown }).__duckParticles;
    };
  }, []);

  useEffect(() => {
    if (!result) return;
    const t = setTimeout(showPodium, 2400);
    return () => clearTimeout(t);
  }, [result, showPodium]);

  return (
    <div className="absolute inset-0 bg-[#8fd3ea]">
      {/* Request #11: no shadow maps (flat blob shadows instead), DPR clamped to 1.5, no stencil buffer */}
      <Canvas
        dpr={[1, MAX_DPR]}
        camera={{ fov: CAMERA.fov, near: 0.1, far: 2000, position: [0, CAMERA.height, CAMERA.back] }}
        gl={{ antialias: true, powerPreference: 'high-performance', stencil: false }}
        onCreated={({ gl, scene, camera }) => {
          gl.toneMappingExposure = 1.1;
          // `?debug=1` only: let automated probes inspect materials / project sprites (e.g. the mine blink, BUMP! labels)
          if (new URLSearchParams(location.search).has('debug')) {
            (window as unknown as { __duckScene?: unknown }).__duckScene = scene;
            (window as unknown as { __duckCamera?: unknown }).__duckCamera = camera;
            (window as unknown as { __duckGl?: unknown }).__duckGl = gl;
          }
        }}
      >
        <RiverScene />
      </Canvas>
      <HUD />
      <QuizModal />
      <TouchControls />
      <FlashOverlay />
      {result && <FinishSplash />}
    </div>
  );
}
