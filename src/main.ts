import './style.css';
import { Quaternion, Vector3 } from 'three';
import { clearHull, liftMounts } from './board';
import { selectMap } from './maps';
import { flightCapacity, createPhysics, fixedStep } from './physics';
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
const flightMeter = document.querySelector<HTMLElement>('#flight-meter')!;
const flightLevelLabel = document.querySelector<HTMLElement>('#flight-level')!;
const slopeLabel = document.querySelector<HTMLElement>('#slope')!;
const mapSelect = document.querySelector<HTMLSelectElement>('#map')!;
const landingGuide = document.querySelector<HTMLElement>('#landing')!;
const landingDetails = document.querySelector<HTMLElement>('#landing-details')!;
const landingProjection = document.querySelector<HTMLElement>('#landing-projection')!;
const landingAngleLabel = document.querySelector<HTMLElement>('#landing-angle')!;
const landingQualityLabel = document.querySelector<HTMLElement>('#landing-quality')!;
const landingMeter = document.querySelector<HTMLMeterElement>('#landing-meter')!;
const landingTrim = document.querySelector<HTMLElement>('#landing-trim')!;
const flareCharge = document.querySelector<HTMLElement>('#flare-charge')!;
const leanGuide = document.querySelector<HTMLElement>('#lean-guide')!;
const steerGuide = document.querySelector<HTMLElement>('#steer-guide')!;
const capacityKj = flightCapacity / 1000;
const heightFormat = new Intl.NumberFormat('en', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
flightMeter.setAttribute('aria-valuemax', String(capacityKj));

function formatCharge(joules: number) {
  return `${(joules / 1000).toFixed(1)} kJ`;
}

const capacityLabel = formatCharge(flightCapacity);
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
    'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'Space', 'ShiftLeft', 'ShiftRight',
  ]);
  const fromRotation = new Quaternion();
  const toRotation = new Quaternion();
  const gimbalAxis = new Vector3();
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
    keyboard.clear();
    pointers.clear();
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
    const yaw = Number(keys.has('KeyE')) - Number(keys.has('KeyQ'));
    const lean = Number(keys.has('ArrowUp') || keys.has('KeyW'))
      - Number(keys.has('ArrowDown') || keys.has('KeyS'));
    const lift = keys.has('Space');
    const boost = keys.has('ShiftLeft') || keys.has('ShiftRight');

    while (accumulator >= fixedStep) {
      previousRide = currentRide;
      physics.step({ lean, steer, yaw, lift, boost });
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
    const leanHint = landing.airborne ? 'Pitch' : 'Drive / brake / reverse';
    const steerHint = landing.airborne ? 'Bank' : 'Carve';
    if (leanGuide.textContent !== leanHint) leanGuide.textContent = leanHint;
    if (steerGuide.textContent !== steerHint) steerGuide.textContent = steerHint;
    const stored = currentRide.flightEnergy;
    const pending = landing.pendingEnergy;
    const totalKj = ((stored + pending) / 1000).toFixed(1);
    const energy = `Reserve · ${formatCharge(stored + pending)} / ${capacityLabel}`;
    const storedFill = `${(stored / flightCapacity * 100).toFixed(2)}%`;
    const pendingFill = `${(pending / flightCapacity * 100).toFixed(2)}%`;
    const pendingAmount = pending < 1000 ? `${Math.round(pending)} J` : formatCharge(pending);
    const pendingText = `${pendingAmount} pending`;
    const valueText = `${formatCharge(stored)} stored${pending > 0 ? `, ${pendingText}` : ''}`;
    const flightStatus = currentRide.boostLevel > 0 ? `Boost · ${Math.round(currentRide.boostLevel * 100)}%`
      : currentRide.flightLevel > 0 ? `Lift · ${Math.round(currentRide.flightLevel * 100)}%` : '';
    if (efficiencyLabel.textContent !== efficiency) efficiencyLabel.textContent = efficiency;
    if (showSlope) {
      const slope = `${Math.round(currentRide.slopeAngle)}° slope`;
      if (slopeLabel.textContent !== slope) slopeLabel.textContent = slope;
    }
    if (energyLabel.textContent !== energy) energyLabel.textContent = energy;
    if (flightMeter.style.getPropertyValue('--stored-fill') !== storedFill) flightMeter.style.setProperty('--stored-fill', storedFill);
    if (flightMeter.style.getPropertyValue('--pending-fill') !== pendingFill) flightMeter.style.setProperty('--pending-fill', pendingFill);
    if (flightMeter.getAttribute('aria-valuenow') !== totalKj) flightMeter.setAttribute('aria-valuenow', totalKj);
    if (flightMeter.getAttribute('aria-valuetext') !== valueText) flightMeter.setAttribute('aria-valuetext', valueText);
    if (flareCharge.textContent !== pendingText) flareCharge.textContent = pendingText;
    flareCharge.hidden = pending === 0;
    if (flightLevelLabel.textContent !== flightStatus) flightLevelLabel.textContent = flightStatus;
    flightLevelLabel.hidden = flightStatus === '';

    landingGuide.classList.toggle('in-flight', landing.airborne);
    landingDetails.hidden = !landing.airborne;
    if (landing.airborne) {
      const forecast = landing.forecast;
      const projection = forecast ? `Projected touchdown · ${Math.round(Math.hypot(
        forecast.x - currentRide.position.x, forecast.z - currentRide.position.z,
      ))} m ahead` : 'Slope below';
      const angle = `${Math.round(landing.angle)}° off slope`;
      const quality = `${Math.round(landing.quality * 100)}% recovery`;
      const pitch = Math.round(landing.pitchAdjustment);
      const roll = Math.round(landing.rollAdjustment);
      const trim = [
        Math.abs(pitch) >= 3 ? `Nose ${pitch > 0 ? 'up' : 'down'} ${Math.abs(pitch)}°` : '',
        Math.abs(roll) >= 3 ? `Roll ${roll > 0 ? 'right' : 'left'} ${Math.abs(roll)}°` : '',
      ].filter(Boolean).join(' · ');
      if (landingProjection.textContent !== projection) landingProjection.textContent = projection;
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
