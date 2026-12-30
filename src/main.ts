import './style.css';
import { Quaternion } from 'three';
import { createPhysics, fixedStep } from './physics';
import { createScene } from './scene';
import { createTileStream } from './terrain';

const viewport = document.querySelector<HTMLElement>('#viewport')!;
const loading = document.querySelector<HTMLElement>('#loading')!;
const telemetry = document.querySelector<HTMLElement>('#telemetry')!;
const speedLabel = document.querySelector<HTMLElement>('#speed')!;
const distanceLabel = document.querySelector<HTMLElement>('#distance')!;
const efficiencyLabel = document.querySelector<HTMLElement>('#efficiency')!;
const energyLabel = document.querySelector<HTMLElement>('#energy')!;
const resetButton = document.querySelector<HTMLButtonElement>('#reset')!;
const landingGuide = document.querySelector<HTMLElement>('#landing')!;
const landingAngleLabel = document.querySelector<HTMLElement>('#landing-angle')!;
const landingQualityLabel = document.querySelector<HTMLElement>('#landing-quality')!;
const landingMeter = document.querySelector<HTMLMeterElement>('#landing-meter')!;
const landingTrim = document.querySelector<HTMLElement>('#landing-trim')!;
const flareCharge = document.querySelector<HTMLElement>('#flare-charge')!;

async function start() {
  const physics = await createPhysics();
  let scene: ReturnType<typeof createScene>;
  try {
    scene = createScene(viewport);
  } catch (error) {
    physics.dispose();
    throw error;
  }

  const stream = createTileStream((tile, nearby) => {
    const removeMesh = scene.addTerrain(tile);
    let removeCollider = nearby ? physics.addTerrain(tile) : undefined;
    return {
      setNearby(active) {
        if (active && !removeCollider) removeCollider = physics.addTerrain(tile);
        if (!active && removeCollider) {
          removeCollider();
          removeCollider = undefined;
        }
      },
      remove() {
        removeCollider?.();
        removeMesh();
      },
    };
  });

  const rideKeys = new Set([
    'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
    'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyI', 'KeyJ', 'KeyK', 'KeyL', 'Space',
  ]);
  const fromRotation = new Quaternion();
  const toRotation = new Quaternion();
  const keyboard = new Set<string>();
  const pointers = new Map<number, string>();
  let hopQueued = false;
  let accumulator = 0;
  let previousTime = performance.now();
  let currentRide = physics.read();
  let previousRide = currentRide;

  function snapRide() {
    previousRide = currentRide;
    scene.snapCamera();
    stream(currentRide.position.x, currentRide.position.z);
  }

  function reset() {
    physics.reset();
    currentRide = physics.read();
    snapRide();
    accumulator = 0;
    hopQueued = false;
  }

  window.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.code === 'KeyR' && !event.repeat) reset();
    if (!rideKeys.has(event.code)) return;
    if (event.code === 'Space' && event.target instanceof HTMLButtonElement) return;
    event.preventDefault();
    if (event.code === 'Space' && !event.repeat) hopQueued = true;
    keyboard.add(event.code);
  });

  window.addEventListener('keyup', (event) => keyboard.delete(event.code));
  window.addEventListener('blur', () => {
    keyboard.clear();
    pointers.clear();
    hopQueued = false;
  });

  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-key]')) {
    button.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      button.setPointerCapture(event.pointerId);
      const key = button.dataset.key!;
      pointers.set(event.pointerId, key);
      if (key === 'Space') hopQueued = true;
    });
    button.addEventListener('lostpointercapture', (event) => pointers.delete(event.pointerId));
  }

  resetButton.addEventListener('click', (event) => {
    reset();
    if (event.detail > 0) resetButton.blur();
  });

  function frame(time: number) {
    // Limit catch-up work after a slow frame or a backgrounded tab.
    const dt = Math.min(Math.max(0, (time - previousTime) / 1000), 0.1);
    previousTime = time;
    accumulator += dt;
    const keys = new Set([...keyboard, ...pointers.values()]);
    const left = keys.has('ArrowLeft') || keys.has('KeyA');
    const right = keys.has('ArrowRight') || keys.has('KeyD');
    const steer = Number(right) - Number(left);
    const strafe = Number(keys.has('KeyE')) - Number(keys.has('KeyQ'));
    const pitch = Number(keys.has('KeyI')) - Number(keys.has('KeyK'));
    const roll = Number(keys.has('KeyL')) - Number(keys.has('KeyJ'));
    const throttle = keys.has('ArrowUp') || keys.has('KeyW');
    const brake = keys.has('ArrowDown') || keys.has('KeyS');

    while (accumulator >= fixedStep) {
      previousRide = currentRide;
      const respawned = physics.step({ steer, strafe, pitch, roll, throttle, brake, hop: hopQueued });
      currentRide = physics.read();
      if (respawned) snapRide();
      else stream(currentRide.position.x, currentRide.position.z);
      hopQueued = false;
      accumulator -= fixedStep;
    }

    // Display a pose between the last two physics steps at the screen's refresh rate.
    const alpha = accumulator / fixedStep;
    const lerp = (from: number, to: number) => from + (to - from) * alpha;
    const from = previousRide.rotation;
    const to = currentRide.rotation;
    fromRotation.set(from.x, from.y, from.z, from.w);
    toRotation.set(to.x, to.y, to.z, to.w);
    scene.render({
      ...currentRide,
      position: {
        x: lerp(previousRide.position.x, currentRide.position.x),
        y: lerp(previousRide.position.y, currentRide.position.y),
        z: lerp(previousRide.position.z, currentRide.position.z),
      },
      rotation: fromRotation.slerp(toRotation, alpha),
      speed: lerp(previousRide.speed, currentRide.speed),
      clearance: lerp(previousRide.clearance, currentRide.clearance),
    }, dt);

    const speed = Math.round(currentRide.speed * 3.6).toString();
    const distance = currentRide.distance >= 1000
      ? `${(currentRide.distance / 1000).toFixed(2)} km`
      : `${Math.floor(currentRide.distance)} m`;
    if (speedLabel.textContent !== speed) speedLabel.textContent = speed;
    if (distanceLabel.textContent !== distance) distanceLabel.textContent = distance;
    const efficiency = `${Math.round(currentRide.efficiency * 100)}% thrust`;
    const charge = `${(currentRide.boostEnergy / 1000).toFixed(1)} kJ`;
    const energy = currentRide.boosting ? `Boosting · ${charge}` : `Boost ready · ${charge}`;
    if (efficiencyLabel.textContent !== efficiency) efficiencyLabel.textContent = efficiency;
    if (energyLabel.textContent !== energy) energyLabel.textContent = energy;
    energyLabel.hidden = !currentRide.boosting && currentRide.boostEnergy === 0;

    const landing = currentRide.landing;
    landingGuide.hidden = !landing.airborne;
    if (landing.airborne) {
      const angle = `${Math.round(landing.angle)}° off slope`;
      const quality = `${Math.round(landing.quality * 100)}% recovery`;
      const flare = `Flare charge · ${(landing.flareBoostEnergy / 1000).toFixed(1)} kJ`;
      const pitch = Math.round(landing.pitchAdjustment);
      const roll = Math.round(landing.rollAdjustment);
      const trim = [
        Math.abs(pitch) >= 3 ? `Nose ${pitch > 0 ? 'up' : 'down'} ${Math.abs(pitch)}°` : '',
        Math.abs(roll) >= 3 ? `Roll ${roll > 0 ? 'right' : 'left'} ${Math.abs(roll)}°` : '',
      ].filter(Boolean).join(' · ');
      if (landingAngleLabel.textContent !== angle) landingAngleLabel.textContent = angle;
      if (landingQualityLabel.textContent !== quality) landingQualityLabel.textContent = quality;
      if (landingMeter.value !== landing.quality) landingMeter.value = landing.quality;
      if (flareCharge.textContent !== flare) flareCharge.textContent = flare;
      if (landingTrim.textContent !== trim) landingTrim.textContent = trim;
      landingTrim.hidden = trim === '';
    }
    requestAnimationFrame(frame);
  }

  snapRide();
  scene.render(currentRide, 0);
  previousTime = performance.now();
  loading.hidden = true;
  telemetry.hidden = false;
  resetButton.disabled = false;
  requestAnimationFrame(frame);
}

start().catch((error: unknown) => {
  loading.textContent = 'The ride could not start. Reload in a browser with WebGL 2 enabled.';
  console.error(error);
});
