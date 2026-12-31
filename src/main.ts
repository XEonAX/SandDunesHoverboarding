import './style.css';
import { Quaternion } from 'three';
import { selectMap } from './maps';
import { boostCapacity, createPhysics, fixedStep } from './physics';
import { createScene } from './scene';
import { createTerrain, createTileStream } from './terrain';

const viewport = document.querySelector<HTMLElement>('#viewport')!;
const loading = document.querySelector<HTMLElement>('#loading')!;
const telemetry = document.querySelector<HTMLElement>('#telemetry')!;
const speedLabel = document.querySelector<HTMLElement>('#speed')!;
const verticalSpeedLabel = document.querySelector<HTMLElement>('#vertical-speed')!;
const distanceLabel = document.querySelector<HTMLElement>('#distance')!;
const heightLabel = document.querySelector<HTMLElement>('#height')!;
const heightRangeLabel = document.querySelector<HTMLElement>('#height-range')!;
const efficiencyLabel = document.querySelector<HTMLElement>('#efficiency')!;
const energyLabel = document.querySelector<HTMLElement>('#energy')!;
const boostMeter = document.querySelector<HTMLElement>('#boost-meter')!;
const boostLevelLabel = document.querySelector<HTMLElement>('#boost-level')!;
const boostButton = document.querySelector<HTMLButtonElement>('#boost-button')!;
const slopeLabel = document.querySelector<HTMLElement>('#slope')!;
const autoTrimButton = document.querySelector<HTMLButtonElement>('#auto-trim')!;
const autoTrimStatus = autoTrimButton.querySelector('span')!;
const mapSelect = document.querySelector<HTMLSelectElement>('#map')!;
const landingGuide = document.querySelector<HTMLElement>('#landing')!;
const landingDetails = document.querySelector<HTMLElement>('#landing-details')!;
const landingAngleLabel = document.querySelector<HTMLElement>('#landing-angle')!;
const landingQualityLabel = document.querySelector<HTMLElement>('#landing-quality')!;
const landingMeter = document.querySelector<HTMLMeterElement>('#landing-meter')!;
const landingTrim = document.querySelector<HTMLElement>('#landing-trim')!;
const flareCharge = document.querySelector<HTMLElement>('#flare-charge')!;
const capacityKj = boostCapacity / 1000;
const heightFormat = new Intl.NumberFormat('en', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
boostMeter.setAttribute('aria-valuemax', String(capacityKj));

const autoTrimKey = 'undulation.auto-trim';
let autoTrim = true;
try {
  autoTrim = window.localStorage.getItem(autoTrimKey) !== 'off';
} catch {
  // The switch still works for this page when browser storage is unavailable.
}

function showAutoTrim() {
  autoTrimButton.setAttribute('aria-pressed', String(autoTrim));
  autoTrimStatus.textContent = autoTrim ? 'On' : 'Off';
}

showAutoTrim();
autoTrimButton.addEventListener('click', (event) => {
  autoTrim = !autoTrim;
  showAutoTrim();
  try {
    window.localStorage.setItem(autoTrimKey, autoTrim ? 'on' : 'off');
  } catch {
    // Keep the active setting even if saving it fails.
  }
  if (event.detail > 0) autoTrimButton.blur();
});

function formatBoostCharge(joules: number) {
  if (joules >= 1_000_000) return `${Number((joules / 1_000_000).toFixed(2))} MJ`;
  return `${(joules / 1000).toFixed(1)} kJ`;
}

const capacityLabel = formatBoostCharge(boostCapacity);
const mapUrl = new URL(window.location.href);
const map = selectMap(mapUrl.searchParams.get('map'));
document.documentElement.dataset.map = map.id;
mapSelect.value = map.id;
mapSelect.addEventListener('change', () => {
  if (mapSelect.value === 'dunes') mapUrl.searchParams.delete('map');
  else mapUrl.searchParams.set('map', mapSelect.value);
  window.location.assign(mapUrl);
});

async function start() {
  const terrain = createTerrain(map);
  const showSlope = map.id === 'slopes';
  const physics = await createPhysics(terrain);
  let scene: Awaited<ReturnType<typeof createScene>>;
  try {
    scene = await createScene(viewport, terrain);
  } catch (error) {
    physics.dispose();
    throw error;
  }

  const stream = createTileStream(terrain, (tile, nearby) => {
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
    'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyX', 'KeyQ', 'KeyE', 'KeyI', 'KeyJ', 'KeyK', 'KeyL', 'Space',
    'ShiftLeft', 'ShiftRight',
  ]);
  const fromRotation = new Quaternion();
  const toRotation = new Quaternion();
  const keyboard = new Set<string>();
  const pointers = new Map<number, string>();
  let accumulator = 0;
  let previousTime = performance.now();
  let currentRide = physics.read();
  let previousRide = currentRide;
  let lowestHeight = 0;
  let highestHeight = 0;

  function snapRide() {
    previousRide = currentRide;
    lowestHeight = Math.max(0, currentRide.clearance);
    highestHeight = lowestHeight;
    scene.snapCamera();
    stream(currentRide.position.x, currentRide.position.z);
  }

  function reset() {
    physics.reset();
    currentRide = physics.read();
    snapRide();
    accumulator = 0;
  }

  window.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.code === 'KeyR') {
      event.preventDefault();
      if (!event.repeat) reset();
      return;
    }
    if (event.target instanceof HTMLSelectElement) return;
    if (!rideKeys.has(event.code)) return;
    if (event.code === 'Space' && event.target instanceof HTMLButtonElement) return;
    event.preventDefault();
    keyboard.add(event.code);
  });

  window.addEventListener('keyup', (event) => keyboard.delete(event.code));
  window.addEventListener('blur', () => {
    keyboard.clear();
    pointers.clear();
  });

  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-key]')) {
    button.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      button.setPointerCapture(event.pointerId);
      const key = button.dataset.key!;
      pointers.set(event.pointerId, key);
    });
    button.addEventListener('lostpointercapture', (event) => pointers.delete(event.pointerId));
  }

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
    const pitch = Number(keys.has('KeyK')) - Number(keys.has('KeyI'));
    const roll = Number(keys.has('KeyL')) - Number(keys.has('KeyJ'));
    const throttle = keys.has('ArrowUp') || keys.has('KeyW');
    const reverse = keys.has('ArrowDown') || keys.has('KeyS');
    const brake = keys.has('KeyX');
    const boost = keys.has('ShiftLeft') || keys.has('ShiftRight');
    const hop = keys.has('Space');

    while (accumulator >= fixedStep) {
      previousRide = currentRide;
      physics.step({ steer, strafe, pitch, roll, throttle, reverse, brake, hop, boost, autoTrim });
      currentRide = physics.read();
      const height = Math.max(0, currentRide.clearance);
      lowestHeight = Math.min(lowestHeight, height);
      highestHeight = Math.max(highestHeight, height);
      stream(currentRide.position.x, currentRide.position.z);
      accumulator -= fixedStep;
    }

    // Display a pose between the last two physics steps at the screen's refresh rate.
    const alpha = accumulator / fixedStep;
    const lerp = (from: number, to: number) => from + (to - from) * alpha;
    const clearance = lerp(previousRide.clearance, currentRide.clearance);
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
      horizontalVelocity: {
        x: lerp(previousRide.horizontalVelocity.x, currentRide.horizontalVelocity.x),
        z: lerp(previousRide.horizontalVelocity.z, currentRide.horizontalVelocity.z),
      },
      speed: lerp(previousRide.speed, currentRide.speed),
      acceleration: lerp(previousRide.acceleration, currentRide.acceleration),
      forwardAcceleration: lerp(previousRide.forwardAcceleration, currentRide.forwardAcceleration),
      boostLevel: lerp(previousRide.boostLevel, currentRide.boostLevel),
      controls: {
        steer: lerp(previousRide.controls.steer, currentRide.controls.steer),
        strafe: lerp(previousRide.controls.strafe, currentRide.controls.strafe),
        brake: lerp(previousRide.controls.brake, currentRide.controls.brake),
      },
      clearance,
      liftPower: currentRide.liftPower.map((power, index) => lerp(previousRide.liftPower[index], power)),
    }, dt);

    const speed = Math.round(currentRide.speed * 3.6).toString();
    const distance = currentRide.distance >= 1000
      ? `${(currentRide.distance / 1000).toFixed(2)} km`
      : `${Math.floor(currentRide.distance)} m`;
    if (speedLabel.textContent !== speed) speedLabel.textContent = speed;
    const verticalSpeed = Math.round(currentRide.verticalSpeed * 3.6);
    const verticalText = verticalSpeed === 0
      ? '0 km/h vertical'
      : `${verticalSpeed > 0 ? 'Climbing' : 'Falling'} · ${Math.abs(verticalSpeed)} km/h`;
    if (verticalSpeedLabel.textContent !== verticalText) verticalSpeedLabel.textContent = verticalText;
    if (distanceLabel.textContent !== distance) distanceLabel.textContent = distance;
    const height = `${heightFormat.format(Math.max(0, clearance))} m above ground`;
    if (heightLabel.textContent !== height) heightLabel.textContent = height;
    const heightRange = `High ${heightFormat.format(highestHeight)} m · Low ${heightFormat.format(lowestHeight)} m`;
    if (heightRangeLabel.textContent !== heightRange) heightRangeLabel.textContent = heightRange;
    const efficiency = `${Math.round(currentRide.efficiency * 100)}% thrust`;
    const landing = currentRide.landing;
    const stored = currentRide.boostEnergy;
    const pending = landing.flareBoostEnergy;
    const totalKj = ((stored + pending) / 1000).toFixed(1);
    const energy = `Boost · ${formatBoostCharge(stored + pending)} / ${capacityLabel}`;
    const storedFill = `${(stored / boostCapacity * 100).toFixed(2)}%`;
    const pendingFill = `${(pending / boostCapacity * 100).toFixed(2)}%`;
    const pendingAmount = pending < 1000 ? `${Math.round(pending)} J` : formatBoostCharge(pending);
    const pendingText = `${pendingAmount} pending`;
    const valueText = `${formatBoostCharge(stored)} stored${pending > 0 ? `, ${pendingText}` : ''}`;
    const boostLevel = `Boosting · ${Math.round(currentRide.boostLevel * 100)}%`;
    const burstActive = currentRide.boostLevel > 0;
    if (efficiencyLabel.textContent !== efficiency) efficiencyLabel.textContent = efficiency;
    if (showSlope) {
      const slope = `${Math.round(currentRide.slopeAngle)}° slope`;
      if (slopeLabel.textContent !== slope) slopeLabel.textContent = slope;
    }
    if (energyLabel.textContent !== energy) energyLabel.textContent = energy;
    if (boostMeter.style.getPropertyValue('--stored-fill') !== storedFill) boostMeter.style.setProperty('--stored-fill', storedFill);
    if (boostMeter.style.getPropertyValue('--pending-fill') !== pendingFill) boostMeter.style.setProperty('--pending-fill', pendingFill);
    if (boostMeter.getAttribute('aria-valuenow') !== totalKj) boostMeter.setAttribute('aria-valuenow', totalKj);
    if (boostMeter.getAttribute('aria-valuetext') !== valueText) boostMeter.setAttribute('aria-valuetext', valueText);
    if (flareCharge.textContent !== pendingText) flareCharge.textContent = pendingText;
    flareCharge.hidden = pending === 0;
    if (boostLevelLabel.textContent !== boostLevel) boostLevelLabel.textContent = boostLevel;
    boostLevelLabel.hidden = !burstActive;
    boostButton.disabled = currentRide.boostEnergy === 0;

    landingGuide.classList.toggle('in-flight', landing.airborne);
    landingDetails.hidden = !landing.airborne;
    if (landing.airborne) {
      const angle = `${Math.round(landing.angle)}° off slope`;
      const quality = `${Math.round(landing.quality * 100)}% recovery`;
      const pitch = Math.round(landing.pitchAdjustment);
      const roll = Math.round(landing.rollAdjustment);
      const trim = [
        Math.abs(pitch) >= 3 ? `Nose ${pitch > 0 ? 'up' : 'down'} ${Math.abs(pitch)}°` : '',
        Math.abs(roll) >= 3 ? `Roll ${roll > 0 ? 'right' : 'left'} ${Math.abs(roll)}°` : '',
      ].filter(Boolean).join(' · ');
      if (landingAngleLabel.textContent !== angle) landingAngleLabel.textContent = angle;
      if (landingQualityLabel.textContent !== quality) landingQualityLabel.textContent = quality;
      if (landingMeter.value !== landing.quality) landingMeter.value = landing.quality;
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
  landingGuide.hidden = false;
  slopeLabel.hidden = !showSlope;
  requestAnimationFrame(frame);
}

start().catch((error: unknown) => {
  loading.textContent = 'The ride could not start. Reload to try again.';
  console.error(error);
});
