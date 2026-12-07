import { useLayoutEffect, useMemo } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { BASE_SPEED, CAMERA } from '@shared/constants';
import { sim } from '../sim';
import { useStore } from '../store';

/**
 * Smooth third-person chase camera behind & above the local duck. Raised / pulled back /
 * wider than a classic chase cam so the (2.2× wider) river and its incoming waves read well;
 * grows a little more with the river width and kicks the FOV on turbo.
 */
export function CameraRig() {
  const { camera } = useThree();
  const look = useMemo(() => new THREE.Vector3(0, 1, -CAMERA.lookAhead), []);
  const v = useMemo(() => ({ desired: new THREE.Vector3(), target: new THREE.Vector3() }), []);

  // wider rivers → a touch more height & distance
  const extra = Math.min(1, Math.max(0, (sim.halfWidth - 17) / 36)); // 0 at 35 m river → 1 at 105 m
  const back0 = CAMERA.back + extra * 3;
  const height0 = CAMERA.height + extra * 1.6;

  useLayoutEffect(() => {
    v.desired.set(sim.x, height0, sim.z + back0);
    camera.position.copy(v.desired);
    look.set(sim.x, 0.8, sim.z - CAMERA.lookAhead);
    camera.lookAt(look);
    const pc = camera as THREE.PerspectiveCamera;
    if (pc.isPerspectiveCamera) {
      pc.fov = CAMERA.fov;
      pc.updateProjectionMatrix();
    }
  }, [camera, look, v, back0, height0]);

  useFrame(({ clock }, rawDt) => {
    const dt = Math.min(rawDt, 0.05); // Request #13: 50 ms clamp in every useFrame
    const k = 1 - Math.exp(-dt * 5);
    const t = clock.elapsedTime;
    const st = useStore.getState();
    // Spectator mode (finished racers who chose "Xem trận đấu"): follow the leading racer who
    // hasn't finished yet. Falls back to the own (coasting) duck otherwise.
    let tx = sim.x;
    let tz = sim.z;
    let tSpeed = sim.speed;
    let tSteer = sim.steer;
    if (sim.finished && st.spectator && st.match) {
      let best: { x: number; progress: number; speed: number } | null = null;
      for (const id in st.states) {
        if (id === st.myId) continue;
        const r = st.states[id];
        if (r.progress >= 1) continue;
        if (!best || r.progress > best.progress) best = r;
      }
      if (best) {
        tx = best.x;
        tz = -best.progress * st.match.payload.trackLength;
        tSpeed = best.speed;
        tSteer = 0;
      }
    }
    const back = back0 + Math.min(2.5, Math.max(0, tSpeed - BASE_SPEED) * 0.35);
    // Bias the framing slightly toward the river centre so edge lanes don't stare at a bank.
    v.desired.set(tx * 0.9 + tSteer * 0.6, height0 + (back - back0) * 0.3, tz + back);
    v.target.set(tx * 0.75, 0.8, tz - CAMERA.lookAhead);
    // Hard cut instead of a swoop when the subject is far away (spectator switch, rejoin/resume,
    // teleport) — normal racing keeps the smooth chase lerp.
    if (v.desired.distanceTo(camera.position) > 40) {
      camera.position.copy(v.desired);
      look.copy(v.target);
    } else {
      camera.position.lerp(v.desired, k);
      look.lerp(v.target, 1 - Math.exp(-dt * 6));
    }
    camera.lookAt(look);

    // Dizzy sway while controls are inverted, shudder on a log hit, sharp shake on a rock hit
    const now = performance.now();
    const fx = st.fx;
    let roll = 0;
    let shakeX = 0;
    let shakeY = 0;
    const sinceRock = now - sim.rockHitAt;
    if (sinceRock >= 0 && sinceRock < 450) {
      const k = 1 - sinceRock / 450; // decays over 0.45 s
      roll = Math.sin(t * 55) * 0.06 * k;
      shakeX = Math.sin(t * 70) * 0.35 * k;
      shakeY = Math.cos(t * 63) * 0.25 * k;
    } else if (fx && fx.until > now && fx.kind === 'wobble') roll = Math.sin(t * 6) * 0.035;
    else if (sim.stumbleUntil > now) roll = Math.sin(t * 24) * 0.02;
    // generic explosion shake (mine / meteor impacts — also nearby ones that didn't hit us)
    if (sim.shakeUntil > now) {
      const k = ((sim.shakeUntil - now) / 600) * sim.shakeAmp;
      roll += Math.sin(t * 48) * 0.05 * k;
      shakeX += Math.sin(t * 62) * 0.55 * k;
      shakeY += Math.cos(t * 57) * 0.4 * k;
    }
    if (shakeX || shakeY) {
      camera.position.x += shakeX;
      camera.position.y += shakeY;
    }
    if (roll !== 0) camera.rotateZ(roll);

    const pc = camera as THREE.PerspectiveCamera;
    if (pc.isPerspectiveCamera) {
      const ratio = sim.speed / BASE_SPEED;
      let targetFov = CAMERA.fov + Math.max(0, ratio - 1) * CAMERA.turboFovKick;
      // Cổng Dịch Chuyển (Request #10): a short FOV punch (zoom-out "whoosh") right after a warp
      const sinceWarp = now - sim.portalAt;
      if (sinceWarp >= 0 && sinceWarp < 650) targetFov += 16 * (1 - sinceWarp / 650);
      // Tên Lửa Nước launch: a brief FOV kick together with the camera shake (muzzle "kick back")
      const sinceLaunch = now - sim.rocketLaunchAt;
      if (sinceLaunch >= 0 && sinceLaunch < 240) targetFov -= 5 * (1 - sinceLaunch / 240);
      if (Math.abs(pc.fov - targetFov) > 0.05) {
        pc.fov += (targetFov - pc.fov) * Math.min(1, dt * 6);
        pc.updateProjectionMatrix();
      }
    }
  });

  return null;
}
