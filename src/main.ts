import './style.css';
import { Quaternion, Vector3 } from 'three';
import { createRideAudio } from './audio';
import { clearHull, liftMounts } from './board';
import { selectMap } from './maps';
import { flightCapacity, createPhysics, fixedStep } from './physics';
import { createScene } from './scene';
import { createTerrain, createTileStream } from './terrain';

const viewport = document.querySelector<HTMLElement>('#viewport')!;
const loading = document.querySelector<HTMLElement>('#loading')!;
const loadStatus = document.querySelector<HTMLElement>('#load-status')!;
const retry = document.querySelector<HTMLButtonElement>('#retry')!;
const controls = document.querySelector<HTMLElement>('.controls')!;
const telemetry = document.querySelector<HTMLElement>('#telemetry')!;
const speedGauge = document.querySelector<HTMLElement>('.speed')!;
const speedLabel = document.querySelector<HTMLElement>('#speed')!;
const verticalSpeedLabel = document.querySelector<HTMLElement>('#vertical-speed')!;
const distanceLabel = document.querySelector<HTMLElement>('#distance')!;
const heightLabel = document.querySelector<HTMLElement>('#height')!;
const highestLabel = document.querySelector<HTMLElement>('#height-high')!;
const lowestLabel = document.querySelector<HTMLElement>('#height-low')!;
const efficiencyLabel = document.querySelector<HTMLElement>('#efficiency')!;
const energyLabel = document.querySelector<HTMLElement>('#energy')!;
const flightMeter = document.querySelector<HTMLElement>('#flight-meter')!;
const reservePercent = document.querySelector<HTMLElement>('#reserve-percent')!;
const flightLevelLabel = document.querySelector<HTMLElement>('#flight-level')!;
const rideEvents = document.querySelector<HTMLElement>('#ride-events')!;
const stuntCombo = document.querySelector<HTMLElement>('#stunt-combo')!;
const stuntReward = document.querySelector<HTMLElement>('#stunt-reward')!;
const slopeLabel = document.querySelector<HTMLElement>('#slope')!;
const slopeTitle = document.querySelector<HTMLElement>('#slope-title')!;
const soundToggle = document.querySelector<HTMLButtonElement>('#sound')!;
const resetButton = document.querySelector<HTMLButtonElement>('#reset')!;
const guideButton = document.querySelector<HTMLButtonElement>('#guide')!;
const guideDialog = document.querySelector<HTMLDialogElement>('#ride-guide')!;
const rideHint = document.querySelector<HTMLElement>('#ride-hint')!;
const landingGuide = document.querySelector<HTMLElement>('#landing')!;
const landingQualityLabel = document.querySelector<HTMLElement>('#landing-quality')!;
const landingMeter = document.querySelector<HTMLMeterElement>('#landing-meter')!;
const landingTrim = document.querySelector<HTMLElement>('#landing-trim')!;
const capacityKj = flightCapacity / 1000;
const heightFormat = new Intl.NumberFormat('en', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
flightMeter.setAttribute('aria-valuemax', String(capacityKj));

function formatCharge(joules: number) {
  return `${(joules / 1000).toFixed(1)} kJ`;
}

const capacityLabel = formatCharge(flightCapacity);
const map = selectMap(import.meta.env.DEV ? new URLSearchParams(window.location.search).get('map') : null);
document.documentElement.dataset.map = map.id;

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
    'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'Space', 'ShiftLeft', 'ShiftRight',
  ]);
  const fromRotation = new Quaternion();
  const toRotation = new Quaternion();
  const gimbalAxis = new Vector3();
  const keyboard = new Set<string>();
  const pointers = new Map<number, string>();
  const audio = createRideAudio();
  let muted = false;
  try {
    muted = localStorage.getItem('undulation.muted') === 'true';
  } catch {
    // Sound still works when persistent storage is unavailable.
  }
  function updateSoundToggle() {
    audio.setMuted(muted);
    soundToggle.setAttribute('aria-pressed', String(!muted));
    soundToggle.title = muted ? 'Unmute sound' : 'Mute sound';
  }
  updateSoundToggle();
  soundToggle.disabled = false;
  soundToggle.addEventListener('click', () => {
    muted = !muted;
    updateSoundToggle();
    if (!muted) audio.unlock();
    try {
      localStorage.setItem('undulation.muted', String(muted));
    } catch {
      // The toggle remains available for this ride.
    }
  });
  let accumulator = 0;
  let previousTime = performance.now();
  let currentRide = physics.read();
  let previousRide = currentRide;
  let lowestHeight = 0;
  let highestHeight = 0;
  let lastStunt = currentRide.landedStunt;
  let stuntUntil = 0;
  let meterPulse: Animation | undefined;
  let boostWarmup = 0;
  let boostPeak = 0;
  let boostQuiet = 0;

  function updateBoostCue(level: number) {
    boostQuiet = level < 0.018 ? boostQuiet + fixedStep : 0;
    if (boostQuiet >= 0.12) boostWarmup = boostPeak = 0;
    if (boostWarmup < 0 || (level < 0.06 && boostWarmup === 0)) return;

    // Sample the first three steps of delivered thrust so light and sound match the spool-up.
    boostPeak = Math.max(boostPeak, level);
    boostWarmup += fixedStep;
    if (boostWarmup >= 3 * fixedStep) {
      const strength = Math.sqrt(boostPeak);
      scene.igniteBoost(strength);
      audio.playBoost(strength);
      boostWarmup = -1;
    }
  }

  function snapRide() {
    previousRide = currentRide;
    lowestHeight = Math.max(0, currentRide.clearance);
    highestHeight = lowestHeight;
    scene.snapCamera();
    stream(currentRide.position.x, currentRide.position.z);
  }

  function reset() {
    keyboard.clear();
    pointers.clear();
    physics.reset();
    audio.reset();
    meterPulse?.cancel();
    currentRide = physics.read();
    lastStunt = undefined;
    stuntCombo.hidden = true;
    stuntReward.textContent = '';
    stuntUntil = 0;
    boostWarmup = boostPeak = boostQuiet = 0;
    snapRide();
    accumulator = 0;
  }

  resetButton.addEventListener('click', reset);
  resetButton.disabled = false;
  guideButton.disabled = false;
  guideButton.addEventListener('click', () => {
    keyboard.clear();
    pointers.clear();
    accumulator = 0;
    guideDialog.showModal();
    audio.setMuted(true);
  });
  guideDialog.addEventListener('close', () => audio.setMuted(muted));

  window.addEventListener('keydown', (event) => {
    if (guideDialog.open || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.code === 'KeyR') {
      event.preventDefault();
      if (!event.repeat) reset();
      return;
    }
    if (!rideKeys.has(event.code)) return;
    if (event.code === 'Space' && event.target instanceof HTMLButtonElement) return;
    event.preventDefault();
    if (!event.repeat && !muted) audio.unlock();
    rideHint.hidden = true;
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
      if (!muted) audio.unlock();
      button.setPointerCapture(event.pointerId);
      const key = button.dataset.key!;
      pointers.set(event.pointerId, key);
    });
    button.addEventListener('lostpointercapture', (event) => pointers.delete(event.pointerId));
  }

  function frame(time: number) {
    if (guideDialog.open) {
      previousTime = time;
      requestAnimationFrame(frame);
      return;
    }
    // Limit catch-up work after a slow frame or a backgrounded tab.
    const dt = Math.min(Math.max(0, (time - previousTime) / 1000), 0.1);
    previousTime = time;
    accumulator += dt;
    const keys = new Set([...keyboard, ...pointers.values()]);
    const left = keys.has('ArrowLeft') || keys.has('KeyA');
    const right = keys.has('ArrowRight') || keys.has('KeyD');
    const steer = Number(right) - Number(left);
    const yaw = Number(keys.has('KeyE')) - Number(keys.has('KeyQ'));
    const lean = Number(keys.has('ArrowUp') || keys.has('KeyW'))
      - Number(keys.has('ArrowDown') || keys.has('KeyS'));
    const lift = keys.has('Space');
    const boost = keys.has('ShiftLeft') || keys.has('ShiftRight');

    while (accumulator >= fixedStep) {
      previousRide = currentRide;
      physics.step({ lean, steer, yaw, lift, boost });
      currentRide = physics.read();
      updateBoostCue(currentRide.boostLevel);
      const stunt = currentRide.landedStunt;
      if (stunt && stunt !== lastStunt) {
        lastStunt = stunt;
        stuntUntil = time + 2800;
        const count = stunt.turns > 1 ? ` · ${stunt.turns} turns` : '';
        const reward = stunt.energy > 0 ? `+${formatCharge(stunt.energy)}` : 'Reserve full';
        stuntReward.textContent = `${stunt.name} landed${count} · ${reward}`;
        if (stunt.energy > 0) {
          const strength = Math.sqrt(Math.min(1, stunt.energy / 120_000));
          scene.landCombo(currentRide, strength);
          audio.playStunt(strength);
          meterPulse?.cancel();
          const idle = 'brightness(1) drop-shadow(0 0 0 transparent)';
          meterPulse = flightMeter.animate([
            { filter: idle },
            { filter: `brightness(${1 + strength}) drop-shadow(0 0 ${3 + strength * 10}px #8effdd)`, offset: 0.12 },
            { filter: idle },
          ], { duration: 280 + 200 * strength, easing: 'ease-out' });
        }
      }
      const height = Math.max(0, currentRide.clearance);
      lowestHeight = Math.min(lowestHeight, height);
      highestHeight = Math.max(highestHeight, height);
      stream(currentRide.position.x, currentRide.position.z);
      accumulator -= fixedStep;
    }

    if (time >= stuntUntil && stuntReward.textContent) {
      stuntReward.textContent = '';
    }

    // Display a pose between the last two physics steps at the screen's refresh rate.
    const alpha = accumulator / fixedStep;
    const lerp = (from: number, to: number) => from + (to - from) * alpha;
    const clearance = lerp(previousRide.clearance, currentRide.clearance);
    const from = previousRide.rotation;
    const to = currentRide.rotation;
    fromRotation.set(from.x, from.y, from.z, from.w);
    toRotation.set(to.x, to.y, to.z, to.w);
    const renderedRide = {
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
      verticalSpeed: lerp(previousRide.verticalSpeed, currentRide.verticalSpeed),
      acceleration: lerp(previousRide.acceleration, currentRide.acceleration),
      forwardAcceleration: lerp(previousRide.forwardAcceleration, currentRide.forwardAcceleration),
      flightLevel: lerp(previousRide.flightLevel, currentRide.flightLevel),
      boostLevel: lerp(previousRide.boostLevel, currentRide.boostLevel),
      controls: {
        steer: lerp(previousRide.controls.steer, currentRide.controls.steer),
        brake: lerp(previousRide.controls.brake, currentRide.controls.brake),
      },
      clearance,
      liftJets: currentRide.liftJets.map((jet, index) => {
        const previous = previousRide.liftJets[index];
        gimbalAxis.set(lerp(previous.x, jet.x), lerp(previous.y, jet.y), lerp(previous.z, jet.z)).normalize();
        clearHull(gimbalAxis, Math.sign(liftMounts[index][0]));
        return {
          x: gimbalAxis.x, y: gimbalAxis.y, z: gimbalAxis.z,
          power: lerp(previous.power, jet.power),
        };
      }),
    };
    scene.render(renderedRide, dt);
    audio.update(renderedRide, dt, scene.readEmitters);

    const speed = Math.round(currentRide.speed * 3.6).toString();
    const distance = currentRide.distance >= 1000
      ? `${(currentRide.distance / 1000).toFixed(2)} km`
      : `${Math.floor(currentRide.distance)} m`;
    if (speedLabel.textContent !== speed) {
      speedLabel.textContent = speed;
      speedGauge.style.setProperty('--arc', `${Math.min(270, Number(speed) * 1.35)}deg`);
    }
    const verticalSpeed = Math.round(currentRide.verticalSpeed * 3.6);
    const verticalText = verticalSpeed === 0
      ? '0 km/h'
      : `${verticalSpeed > 0 ? '+' : '−'}${Math.abs(verticalSpeed)} km/h`;
    if (verticalSpeedLabel.textContent !== verticalText) verticalSpeedLabel.textContent = verticalText;
    if (distanceLabel.textContent !== distance) distanceLabel.textContent = distance;
    const height = `${heightFormat.format(Math.max(0, clearance))} m`;
    if (heightLabel.textContent !== height) heightLabel.textContent = height;
    const high = `${heightFormat.format(highestHeight)} m`;
    const low = `${heightFormat.format(lowestHeight)} m`;
    if (highestLabel.textContent !== high) highestLabel.textContent = high;
    if (lowestLabel.textContent !== low) lowestLabel.textContent = low;
    const efficiency = `${Math.round(currentRide.efficiency * 100)}%`;
    const landing = currentRide.landing;
    const stored = currentRide.flightEnergy;
    const pending = landing.pendingEnergy;
    const totalKj = ((stored + pending) / 1000).toFixed(1);
    const energy = `${formatCharge(stored)} / ${capacityLabel}`;
    const percent = `${Math.round(stored / flightCapacity * 100)}%`;
    const storedFill = `${(stored / flightCapacity * 100).toFixed(2)}%`;
    const pendingFill = `${(pending / flightCapacity * 100).toFixed(2)}%`;
    const pendingAmount = pending < 1000 ? `${Math.round(pending)} J` : formatCharge(pending);
    const pendingText = `${pendingAmount} pending`;
    const valueText = `${formatCharge(stored)} stored${pending > 0 ? `, ${pendingText}` : ''}`;
    const flightStatus = currentRide.boostLevel > 0 ? 'Boosting'
      : currentRide.flightLevel > 0 ? 'Lifting' : pending > 0 ? 'Recovering charge' : '';
    if (reservePercent.textContent !== percent) reservePercent.textContent = percent;
    telemetry.classList.toggle('boosting', flightStatus === 'Boosting');
    if (efficiencyLabel.textContent !== efficiency) efficiencyLabel.textContent = efficiency;
    if (showSlope) {
      const slope = `${Math.round(currentRide.slopeAngle)}°`;
      if (slopeLabel.textContent !== slope) slopeLabel.textContent = slope;
    }
    if (energyLabel.textContent !== energy) energyLabel.textContent = energy;
    if (flightMeter.style.getPropertyValue('--stored-fill') !== storedFill) flightMeter.style.setProperty('--stored-fill', storedFill);
    if (flightMeter.style.getPropertyValue('--pending-fill') !== pendingFill) flightMeter.style.setProperty('--pending-fill', pendingFill);
    if (flightMeter.getAttribute('aria-valuenow') !== totalKj) flightMeter.setAttribute('aria-valuenow', totalKj);
    if (flightMeter.getAttribute('aria-valuetext') !== valueText) flightMeter.setAttribute('aria-valuetext', valueText);
    if (flightLevelLabel.textContent !== flightStatus) flightLevelLabel.textContent = flightStatus;

    const combo = currentRide.stuntCombo;
    const count = combo && combo.turns > 1 ? ` · ${combo.turns} turns` : '';
    const comboText = combo ? `${combo.name}${count} · ${formatCharge(combo.energy)} on landing` : '';
    if (stuntCombo.textContent !== comboText) stuntCombo.textContent = comboText;
    stuntCombo.hidden = !combo;

    landingGuide.hidden = !landing.airborne;
    if (landing.airborne) {
      const quality = `${Math.round(landing.quality * 100)}%`;
      const pitch = Math.round(landing.pitchAdjustment);
      const roll = Math.round(landing.rollAdjustment);
      const trim = [
        Math.abs(pitch) >= 3 ? `Nose ${pitch > 0 ? 'up' : 'down'} ${Math.abs(pitch)}°` : '',
        Math.abs(roll) >= 3 ? `Roll ${roll > 0 ? 'right' : 'left'} ${Math.abs(roll)}°` : '',
      ].filter(Boolean).join(' · ') || 'Aligned';
      if (landingQualityLabel.textContent !== quality) landingQualityLabel.textContent = quality;
      if (landingMeter.value !== landing.quality) landingMeter.value = landing.quality;
      if (landingTrim.textContent !== trim) landingTrim.textContent = trim;
    }
    requestAnimationFrame(frame);
  }

  snapRide();
  scene.render(currentRide, 0);
  previousTime = performance.now();
  loading.hidden = true;
  controls.hidden = false;
  telemetry.hidden = false;
  rideEvents.hidden = false;
  slopeLabel.hidden = !showSlope;
  slopeTitle.hidden = !showSlope;
  requestAnimationFrame(frame);
}

start().catch((error: unknown) => {
  loadStatus.textContent = 'The ride could not start.';
  retry.hidden = false;
  retry.addEventListener('click', () => window.location.reload(), { once: true });
  console.error(error);
});
