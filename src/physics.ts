import RAPIER from '@dimforge/rapier3d-compat';
import { MathUtils, Quaternion, Vector3, type Vector3Like } from 'three';
import { clearHull, inwardExhaustLimit, liftMounts } from './board';
import type { Terrain, TerrainTile } from './terrain';

export const fixedStep = 1 / 60;
export const flightCapacity = 5_120_000;
const gravity = 9.81;
const horizontalDrag = 0.11;
const verticalDrag = 0.08;
const hoverHeight = 1.8;
const landingClearance = 2.0;
const liftClearance = hoverHeight + liftMounts[0][1];
const flightAcceleration = 29;
const boostAcceleration = 54;
const driveAcceleration = 16;
const driveCutoff = 56;
const flightIdlePower = 3500;
const flightEfficiency = 0.85;
const boostIdlePower = 1500;
const boostEfficiency = 0.98;
const recoveryEfficiency = 0.72;
const fullDriveAlignment = Math.cos(MathUtils.degToRad(8));
const commandStep = fixedStep / 0.2;
const liftRiseBlend = 1 - Math.exp(-fixedStep / 0.045);
const liftFallBlend = 1 - Math.exp(-fixedStep / 0.10);
const gimbalStep = MathUtils.degToRad(900) * fixedStep;
const maxJetAcceleration = 76;
const coastTrimAcceleration = 19;
const airTrimRate = 5.8;
const stuntTurn = 2 * Math.PI;
const stuntAlignment = Math.cos(MathUtils.degToRad(35));
const stuntFollowThrough = 0.25;
const stuntBaseEnergy = 20_000;
const stuntChainBonus = 10_000;
const stuntAxisBonus = 15_000;
const inertia = { x: 73, y: 70, z: 39 };
const worldUp = new Vector3(0, 1, 0);
const boardRight = new Vector3(1, 0, 0);
const down = { x: 0, y: -1, z: 0 };
const zero = { x: 0, y: 0, z: 0 };

function rampCommand(current: number, target: number, step = commandStep) {
  const change = target - current;
  return Math.abs(change) <= step + Number.EPSILON ? target : current + Math.sign(change) * step;
}

function liftFluctuation(time: number, seed: number) {
  const sample = Math.floor(time);
  const start = Math.sin(sample * 78.233 + seed) * 43758.5453;
  const end = Math.sin((sample + 1) * 78.233 + seed) * 43758.5453;
  const blend = MathUtils.smoothstep(time - sample, 0, 1);
  return 2 * MathUtils.lerp(start - Math.floor(start), end - Math.floor(end), blend) - 1;
}

function supportThrottle(support: number, alignment: number) {
  return support * MathUtils.smoothstep(alignment, 0.08, 0.45) / Math.max(alignment, 0.45);
}

export type RideInput = {
  lean: number;
  steer: number;
  yaw?: number;
  lift: boolean;
  boost?: boolean;
};

export async function createPhysics(terrain: Terrain) {
  const { map, groundHeight } = terrain;
  await RAPIER.init();

  const world = new RAPIER.World({ x: 0, y: -gravity, z: 0 });
  world.timestep = fixedStep;
  world.numSolverIterations = 6;
  const { x, z, heading } = map.spawn;
  const spawn = { x, y: groundHeight(x, z) + hoverHeight, z };
  const startRotation = new Quaternion().setFromAxisAngle(worldUp, -heading);
  const body = world.createRigidBody(
    RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(spawn.x, spawn.y, spawn.z)
      .setRotation(startRotation)
      .setCcdEnabled(true)
      .setCanSleep(false)
      .setAngularDamping(1.2)
      .setAdditionalMassProperties(84, { x: 0, y: -0.36, z: 0 }, inertia, { ...zero, w: 1 }),
  );
  world.createCollider(
    RAPIER.ColliderDesc.roundCuboid(0.4, 0.075, 1.34, 0.08).setDensity(0).setFriction(0.38),
    body,
  );
  body.recomputeMassPropertiesFromColliders();
  const mass = body.mass();
  const jetImpulseScale = mass * fixedStep / liftMounts.length;

  const rotation = new Quaternion();
  const inverseRotation = new Quaternion();
  const gimbalTurn = new Quaternion();
  const partialTurn = new Quaternion();
  const forward = new Vector3();
  const right = new Vector3();
  const up = new Vector3();
  const surfaceNormal = new Vector3();
  const guideNormal = new Vector3();
  const guideRotation = new Quaternion();
  const guideUp = new Vector3();
  const guideForward = new Vector3();
  const guideRight = new Vector3();
  const forecastDrive = new Vector3();
  const forecastPoint = new Vector3();
  const forwardTangent = new Vector3();
  const rightTangent = new Vector3();
  const tangentVelocity = new Vector3();
  const drive = new Vector3();
  const propulsionInput = new Vector3();
  const boostDirection = new Vector3();
  const paidThrust = new Vector3();
  const paidDirection = new Vector3();
  const mount = new Vector3();
  const impulse = new Vector3();
  const baseTorque = new Vector3();
  const lever = new Vector3();
  const jetTarget = new Vector3();
  const nextAxis = new Vector3();
  const freeThrust = new Vector3();
  const idlePosition = new Vector3(spawn.x, 0, spawn.z);
  const liftJets = liftMounts.map(([x, y, z]) => ({
    mount: new Vector3(x, y, z), position: new Vector3(),
    axis: worldUp.clone(), direction: new Vector3(),
    support: 0, free: 0, powered: 0, pitchLever: 0, coastThrust: 0, coastAligned: false, power: 0,
  }));
  let lean = 0;
  let steer = 0;
  let brake = 0;
  let flightRequest = 0;
  let flightLevel = 0;
  let liftArmed = true;
  let boostRequest = 0;
  let boostLevel = 0;
  let boostArmed = true;
  let liftTime = 0;
  let holdingIdleSpot = true;
  let distance = 0;
  let acceleration = 0;
  let forwardAcceleration = 0;
  let airborne = false;
  let takeoffLean = 0;
  let pendingEnergy = 0;
  let storedEnergy = flightCapacity/100;
  const stuntAxes = [
    { name: 'Backflip', reverseName: 'Front flip', axis: right, turn: 0, followThrough: 0, scored: false },
    { name: 'Barrel roll', reverseName: 'Barrel roll', axis: forward, turn: 0, followThrough: 0, scored: false },
    { name: 'Spin', reverseName: 'Spin', axis: up, turn: 0, followThrough: 0, scored: false },
  ];
  let stuntCombo: { name: string; turns: number; axes: number; energy: number } | undefined;
  let landedStunt: { name: string; energy: number } | undefined;
  let slopeAngle = 0;
  let efficiency = 1;

  function sampleSurfaceNormal(x: number, z: number, normal: Vector3) {
    const footprint = 2;
    return normal.set(
      groundHeight(x - footprint, z) - groundHeight(x + footprint, z),
      2 * footprint,
      groundHeight(x, z - footprint) - groundHeight(x, z + footprint),
    ).normalize();
  }

  function predictLanding(position: Vector3Like, velocity: Vector3Like) {
    // Extrapolate motion with gravity, drag, and held forward drive. Paid thrust can change at any frame.
    const verticalAcceleration = forecastDrive.y - gravity;
    function gapAt(time: number) {
      const horizontalTravel = -Math.expm1(-horizontalDrag * time) / horizontalDrag;
      const verticalTravel = -Math.expm1(-verticalDrag * time) / verticalDrag;
      const horizontalDriveTime = (time - horizontalTravel) / horizontalDrag;
      forecastPoint.set(
        position.x + velocity.x * horizontalTravel + forecastDrive.x * horizontalDriveTime,
        position.y + velocity.y * verticalTravel + verticalAcceleration * (time - verticalTravel) / verticalDrag,
        position.z + velocity.z * horizontalTravel + forecastDrive.z * horizontalDriveTime,
      );
      return forecastPoint.y - groundHeight(forecastPoint.x, forecastPoint.z) - landingClearance;
    }

    const sampleStep = MathUtils.clamp(3 / Math.max(1, Math.hypot(velocity.x, velocity.z)), 0.045, 0.16);
    let previousTime = 0;
    let previousGap = gapAt(0);
    for (let time = sampleStep; time <= 8; time += sampleStep) {
      const gap = gapAt(time);
      if (previousGap > 0 && gap <= 0) {
        let early = previousTime;
        let late = time;
        for (let pass = 0; pass < 7; pass++) {
          const middle = (early + late) / 2;
          if (gapAt(middle) > 0) early = middle;
          else late = middle;
        }
        gapAt(late);
        return { x: forecastPoint.x, z: forecastPoint.z, seconds: late };
      }
      previousTime = time;
      previousGap = gap;
    }
    return undefined;
  }

  function addTerrain(tile: TerrainTile) {
    const collider = world.createCollider(
      RAPIER.ColliderDesc.trimesh(tile.vertices, tile.indices)
        .setTranslation(tile.x, 0, tile.z)
        .setFriction(0.45),
    );
    return () => world.removeCollider(collider, false);
  }

  function reset() {
    lean = steer = brake = flightRequest = flightLevel = 0;
    liftArmed = true;
    boostRequest = boostLevel = 0;
    boostArmed = true;
    liftTime = distance = acceleration = forwardAcceleration = 0;
    airborne = false;
    takeoffLean = 0;
    pendingEnergy = slopeAngle = 0;
    storedEnergy = flightCapacity;
    stuntCombo = undefined;
    landedStunt = undefined;
    efficiency = 1;
    forecastDrive.set(0, 0, 0);
    for (const jet of liftJets) {
      jet.axis.copy(worldUp);
      jet.support = jet.power = 0;
    }
    idlePosition.set(spawn.x, 0, spawn.z);
    holdingIdleSpot = true;
    body.setTranslation(spawn, true);
    body.setRotation(startRotation, true);
    body.setLinvel(zero, true);
    body.setAngvel(zero, true);
  }

  function step(input: RideInput) {
    liftTime += fixedStep;
    lean = rampCommand(lean, input.lean);
    steer = rampCommand(steer, input.steer);
    const position = body.translation();
    const velocity = body.linvel();
    const speed = Math.hypot(velocity.x, velocity.z);
    const angularVelocity = body.angvel();
    const orientation = body.rotation();
    rotation.set(orientation.x, orientation.y, orientation.z, orientation.w);
    inverseRotation.copy(rotation).invert();
    up.copy(worldUp).applyQuaternion(rotation);
    forward.set(0, 0, -1).applyQuaternion(rotation);
    right.set(1, 0, 0).applyQuaternion(rotation);

    const clearance = position.y - groundHeight(position.x, position.z);
    sampleSurfaceNormal(position.x, position.z, surfaceNormal);
    const alignment = up.dot(surfaceNormal);
    const normalSpeed = surfaceNormal.dot(velocity);
    const closingSpeed = Math.max(0, -normalSpeed);
    const distanceToHover = Math.max(0, clearance - hoverHeight) * surfaceNormal.y;
    const groundBlend = 1 - MathUtils.smoothstep(clearance, 1.65, 3.55);
    const driveBlend = groundBlend * MathUtils.smoothstep(alignment, 0.12, 0.76);
    slopeAngle = MathUtils.radToDeg(surfaceNormal.angleTo(worldUp));
    efficiency = MathUtils.smoothstep(alignment, Math.cos(Math.PI / 3), fullDriveAlignment);

    // Start arresting a fast descent sooner and taper continuously into the hover suspension.
    const plannedDeceleration = MathUtils.lerp(7.5, 28, MathUtils.smoothstep(closingSpeed, 7, 25));
    const stopDistance = closingSpeed * 0.14 + closingSpeed ** 2 / (2 * plannedDeceleration);
    const flare = closingSpeed > 0
      ? (1 - MathUtils.smoothstep(distanceToHover, stopDistance * 0.8, stopDistance * 1.4))
        * MathUtils.smoothstep(closingSpeed, 1.4, 6)
      : 0;
    if (!airborne && clearance > 3.1) {
      airborne = true;
      takeoffLean = input.lean;
      for (const axis of stuntAxes) {
        axis.turn = axis.followThrough = 0;
        axis.scored = false;
      }
    }
    if (airborne && clearance < landingClearance && normalSpeed <= 0) {
      const landingQuality = MathUtils.smoothstep(alignment, 0, 1);
      storedEnergy = Math.min(flightCapacity, storedEnergy + pendingEnergy * landingQuality);
      if (stuntCombo && alignment >= stuntAlignment) {
        const energy = Math.min(stuntCombo.energy, flightCapacity - storedEnergy);
        landedStunt = { name: stuntCombo.name, energy };
        storedEnergy += energy;
      }
      stuntCombo = undefined;
      pendingEnergy = 0;
      airborne = false;
    }
    // An input carried off a crest is still a ground command until the pilot changes it.
    if (input.lean !== takeoffLean) takeoffLean = 0;
    const airPitch = airborne && takeoffLean === 0 ? -input.lean : 0;

    // The four nozzles direct equal amounts of tangential thrust for drive and braking.
    forwardTangent.copy(forward).addScaledVector(surfaceNormal, -forward.dot(surfaceNormal)).normalize();
    rightTangent.crossVectors(forwardTangent, surfaceNormal).normalize();
    tangentVelocity.copy(velocity).addScaledVector(surfaceNormal, -normalSpeed);
    const forwardSpeed = forwardTangent.dot(velocity);
    const driveLimit = MathUtils.clamp(1 - forwardSpeed / driveCutoff, 0, 1);
    const reverseInput = Math.max(0, -lean) * driveBlend;
    const brakingBlend = MathUtils.smoothstep(forwardSpeed, 0.15, 2.2);
    brake = reverseInput * brakingBlend;
    const reverseLimit = MathUtils.clamp(1 + forwardSpeed / driveCutoff, 0, 1);
    const reverseThrust = driveAcceleration * reverseInput * (1 - brakingBlend) * reverseLimit;
    const forwardThrust = driveAcceleration * driveLimit * driveBlend * Math.max(0, lean);
    drive.copy(forwardTangent).multiplyScalar((forwardThrust - reverseThrust) * efficiency);
    drive.addScaledVector(rightTangent, 6 * driveBlend * steer * MathUtils.smoothstep(speed, 0, 12));
    drive.addScaledVector(tangentVelocity, -brake * Math.min(3.1, 21 / Math.max(tangentVelocity.length(), 0.01)));
    // Ground drive hands over to nose-directed thrust until the pilot releases W.
    const carryingDrive = input.lean > 0 && (airborne ? takeoffLean > 0
      : groundBlend < 1 && (normalSpeed > 0.2 || velocity.y > 0.4));
    const takeoffDrive = carryingDrive ? driveAcceleration * (1 - groundBlend) * Math.max(0, lean) : 0;
    const airDriveLimit = MathUtils.clamp(1 - forward.dot(velocity) / driveCutoff, 0, 1);
    // Free drive can carry speed through a jump, but its upward component cannot sustain hovering.
    const carryThrust = Math.min(takeoffDrive * airDriveLimit, 0.85 * gravity / Math.max(forward.y, 0.01));
    drive.addScaledVector(forward, carryThrust);
    forecastDrive.copy(forward).multiplyScalar(carryThrust);

    if (!input.lift) liftArmed = true;
    if (storedEnergy <= 0 && input.lift) {
      liftArmed = false;
      flightRequest = 0;
    }
    const powered = input.lift && liftArmed;
    flightRequest = rampCommand(flightRequest, Number(powered), fixedStep / (powered ? 0.17 : 0.12));
    const requestedLift = flightAcceleration * flightRequest;
    if (!input.boost) boostArmed = true;
    if (storedEnergy <= 0 && input.boost) boostArmed = false;
    propulsionInput.copy(drive).addScaledVector(up, requestedLift).addScaledVector(forward, takeoffDrive - carryThrust);
    const inputStrength = propulsionInput.length();
    boostDirection.copy(velocity);
    const travelSpeed = boostDirection.length();
    boostDirection.normalize();
    const inputAlongTravel = boostDirection.dot(propulsionInput);
    const inputAlignment = inputAlongTravel / Math.max(inputStrength, 0.01);
    const boostAuthority = MathUtils.smoothstep(travelSpeed, 1.5, 3)
      * MathUtils.smoothstep(Math.abs(inputAlignment), 0.65, 0.95)
      * MathUtils.smoothstep(inputStrength, 0.2, 8);
    const boosting = input.boost === true && boostArmed && boostAuthority > 0;
    boostRequest = rampCommand(boostRequest, Number(boosting), fixedStep / (boosting ? 0.10 : 0.16));
    let requestedBoost = boostAcceleration * boostRequest * boostAuthority;
    if (inputAlongTravel < 0) {
      boostDirection.negate();
      requestedBoost = Math.min(requestedBoost, Math.max(0, travelSpeed / fixedStep + inputAlongTravel));
    }

    const pilotIdle = lean === 0 && steer === 0 && flightRequest === 0 && boostRequest === 0;
    const holdPosition = pilotIdle && slopeAngle < 0.25 && clearance > 0.5 && clearance < 1.8
      && (holdingIdleSpot || speed < 0.65);
    if (holdPosition) {
      if (!holdingIdleSpot) idlePosition.set(position.x, 0, position.z);
      drive.set(
        MathUtils.clamp(1.35 * (idlePosition.x - position.x) - 2.1 * velocity.x, -0.85, 0.85),
        0,
        MathUtils.clamp(1.35 * (idlePosition.z - position.z) - 2.1 * velocity.z, -0.85, 0.85),
      );
    }
    holdingIdleSpot = holdPosition;

    const pitchRate = right.dot(angularVelocity);
    const rollRate = forward.dot(angularVelocity);
    // Surface trim fades into manual control. Neutral input only damps rotation in open air.
    const landingAssist = flare * (1 - Math.max(Math.abs(airPitch), Math.abs(steer))) * 0.75;
    const surfaceAssist = Math.max(groundBlend, landingAssist);
    const groundPitch = -0.15 * lean - 0.05 * brake;
    const groundRoll = -0.27 * steer;
    const airControl = airborne ? 1 - surfaceAssist : 0;
    const pitchTargetRate = 5.8 * surfaceAssist * (groundPitch - forward.dot(surfaceNormal))
      + airControl * airTrimRate * airPitch;
    const rollTargetRate = 6.8 * surfaceAssist * (right.dot(surfaceNormal) - groundRoll)
      + airControl * airTrimRate * input.steer;
    const trimGain = 7;
    const pitchTorque = inertia.x * MathUtils.clamp(trimGain * (pitchTargetRate - pitchRate), -85, 85);
    const rollTorque = inertia.z * MathUtils.clamp(trimGain * (rollTargetRate - rollRate), -85, 85);

    const yawRate = up.dot(angularVelocity);
    const lowSpeedCarve = 1.55 * (1 - MathUtils.smoothstep(speed, 3.5, 18));
    const carveRate = MathUtils.lerp(0.95, 0.65, MathUtils.smoothstep(speed, 4, 40)) + lowSpeedCarve;
    const carveYaw = -steer * driveBlend * carveRate;
    const headingError = Math.atan2(forward.z * velocity.x - forward.x * velocity.z,
      forward.x * velocity.x + forward.z * velocity.z);
    const approachTime = distanceToHover / (closingSpeed + 4);
    const approachYaw = MathUtils.smoothstep(closingSpeed, 0.3, 3)
      * (1 - MathUtils.smoothstep(approachTime, 0.5, 1.65));
    const headingAuthority = MathUtils.smoothstep(up.y, 0.25, 0.85)
      * MathUtils.smoothstep(Math.hypot(forward.x, forward.z), 0.15, 0.6)
      * MathUtils.smoothstep(speed, 1.5, 7);
    const manualYaw = input.yaw ?? 0;
    // Align on approach only. At hover height, neutral steering damps yaw rate.
    const yawAssist = airborne && manualYaw === 0 ? approachYaw * headingAuthority
      * (1 - groundBlend * Math.abs(steer)) : 0;
    const landingYaw = MathUtils.clamp(4.6 * headingError, -3.5, 3.5);
    const yawTarget = manualYaw === 0 ? MathUtils.lerp(carveYaw, landingYaw, yawAssist) : -manualYaw * 1.15;
    const yawTorque = inertia.y * 6 * (yawTarget - yawRate);

    const targetSink = Math.min(1.7 * distanceToHover, Math.sqrt(2 * plannedDeceleration * distanceToHover));
    const approachLift = MathUtils.clamp(gravity * surfaceNormal.y + closingSpeed * 1.7
      + 5.8 * (closingSpeed - targetSink), 0, 65);
    const poweredDemand = requestedLift + requestedBoost;
    paidThrust.copy(up).multiplyScalar(requestedLift).addScaledVector(boostDirection, requestedBoost);
    const paidMagnitude = paidThrust.length();
    paidDirection.copy(paidThrust).normalize();
    const liftNoise = 0.038 * liftFluctuation(liftTime * 2.3, 41.7) * (1 - 0.75 * flare);
    let meanLiftDemand = 0;
    let peakLiftDemand = 0;
    let headroom = maxJetAcceleration;
    const center = body.worldCom();
    baseTorque.set(0, 0, 0);
    for (const jet of liftJets) {
      mount.copy(jet.mount).applyQuaternion(rotation).add(position);
      jet.position.copy(mount);
      const ray = new RAPIER.Ray({ x: mount.x, y: mount.y + 0.45, z: mount.z }, down);
      const hit = world.castRay(ray, 4.85, false, RAPIER.QueryFilterFlags.ONLY_FIXED);
      let suspension = 0;
      if (hit) {
        const gap = hit.timeOfImpact - 0.45;
        const proximity = 1 - MathUtils.smoothstep(gap, 1.8, 4);
        const slopeSpeed = (groundHeight(mount.x + velocity.x * 0.13, mount.z + velocity.z * 0.13)
          - groundHeight(mount.x, mount.z)) / 0.13;
        const spring = gravity * surfaceNormal.y + 21 * (liftClearance - gap)
          + 5.8 * (slopeSpeed - velocity.y);
        suspension = proximity * MathUtils.clamp(spring, 0, 65);
      }
      const demand = Math.max(suspension, flare * approachLift) * (1 + liftNoise);
      const blend = demand > jet.support ? liftRiseBlend : liftFallBlend;
      jet.support = MathUtils.lerp(jet.support, demand, blend);
      impulse.copy(drive).addScaledVector(surfaceNormal, jet.support).add(paidThrust);
      const thrustDemand = jet.support + paidMagnitude;
      headroom = Math.min(headroom, Math.max(0, maxJetAcceleration - impulse.length()));
      meanLiftDemand += (thrustDemand + carryThrust) / liftJets.length;
      peakLiftDemand = Math.max(peakLiftDemand, thrustDemand);
      baseTorque.add(lever.copy(jet.position).sub(center).cross(impulse).multiplyScalar(mass / liftJets.length));
    }

    const coasting = airborne && peakLiftDemand < 0.05 && drive.lengthSq() < 0.0025;
    const neutralBoost = airborne && groundBlend === 0 && requestedLift === 0 && requestedBoost > 0
      && airPitch === 0 && flare < 0.05;
    // Cancel the moment from applying support and drive away from the center of mass.
    const trimPitchTorque = neutralBoost ? pitchTorque * carryThrust / (carryThrust + paidMagnitude) : pitchTorque;
    const pitchJet = (baseTorque.dot(right) - trimPitchTorque) / (mass * Math.abs(liftMounts[0][2]));
    const rollJet = (baseTorque.dot(forward) - rollTorque) / (mass * Math.abs(liftMounts[0][0]));
    const yawJet = (yawTorque - baseTorque.dot(up)) / (mass * Math.abs(liftMounts[0][0]));
    const trimDemand = Math.abs(pitchJet) + Math.abs(rollJet);
    const coastMix = Math.min(1, coastTrimAcceleration / Math.max(0.001, Math.hypot(trimDemand, yawJet)));
    const yawRoom = Math.min(headroom, meanLiftDemand * 1.1);
    const yawAcceleration = coasting ? yawJet * coastMix : MathUtils.clamp(yawJet, -yawRoom, yawRoom);
    const trimLimit = Math.min(meanLiftDemand * 0.8, Math.max(0, headroom - Math.abs(yawAcceleration)));
    const trimMix = coasting ? coastMix : Math.min(1, trimLimit / Math.max(trimDemand, 0.001));
    for (const jet of liftJets) {
      const trim = trimMix * (pitchJet * Math.sign(jet.mount.z) + rollJet * Math.sign(jet.mount.x));
      const yawVector = Math.sign(jet.mount.x) * yawAcceleration;
      freeThrust.copy(drive).addScaledVector(surfaceNormal, jet.support);
      jet.coastThrust = 0;
      if (coasting) {
        jetTarget.set(0, trim, -yawVector);
        jet.coastThrust = jetTarget.length();
        if (jet.coastThrust < 0.08) {
          jet.coastThrust = 0;
          jetTarget.copy(jet.axis);
        }
      } else jetTarget.copy(freeThrust).add(paidThrust).addScaledVector(up, trim)
        .addScaledVector(forward, yawVector).applyQuaternion(inverseRotation);
      if (jetTarget.lengthSq() < 1e-8) jetTarget.copy(worldUp);
      jetTarget.normalize();
      const side = Math.sign(jet.mount.x);
      clearHull(jetTarget, side);
      const turn = jet.axis.angleTo(jetTarget);
      gimbalTurn.setFromUnitVectors(jet.axis, jetTarget);
      partialTurn.identity().slerp(gimbalTurn, turn > gimbalStep ? gimbalStep / turn : 1);
      nextAxis.copy(jet.axis).applyQuaternion(partialTurn).normalize();
      if (turn <= gimbalStep) {
        jet.axis.copy(jetTarget);
      } else if (nextAxis.x * side > inwardExhaustLimit + 1e-6) {
        // Follow the stop around the axle when the shortest path would cross the hull.
        const aroundAxle = Math.atan2(jet.axis.y * jetTarget.z - jet.axis.z * jetTarget.y,
          jet.axis.y * jetTarget.y + jet.axis.z * jetTarget.z);
        jet.axis.applyAxisAngle(boardRight, MathUtils.clamp(aroundAxle, -gimbalStep, gimbalStep));
      } else {
        jet.axis.copy(nextAxis);
      }
      jet.direction.copy(jet.axis).applyQuaternion(rotation);
      jet.coastAligned = coasting && jet.axis.dot(jetTarget) > 0.987;

      if (coasting) {
        jet.free = jet.powered = 0;
        continue;
      }

      // Spend the available output on terrain support before paid lift.
      const supportCosine = jet.direction.dot(surfaceNormal);
      const freeDemand = jet.support + carryThrust;
      const freeShare = freeDemand / Math.max(freeDemand + paidMagnitude, 0.01);
      const freeTrim = trim * freeShare;
      freeThrust.addScaledVector(forward, yawVector * freeShare);
      const freeProjection = freeThrust.dot(jet.direction);
      const trimmedSupport = Math.max(0, jet.support + freeTrim * alignment);
      jet.free = MathUtils.clamp(Math.max(freeProjection + freeTrim * jet.axis.y,
        supportThrottle(trimmedSupport, supportCosine)), 0, maxJetAcceleration);
      const paidCosine = jet.direction.dot(paidDirection);
      const poweredAlignment = MathUtils.smoothstep(paidCosine, 0, 0.55) / Math.max(paidCosine, 0.55);
      const poweredTrim = (trim - freeTrim) * paidDirection.dot(up);
      const poweredYaw = yawVector * (1 - freeShare) * paidDirection.dot(forward);
      jet.powered = Math.min(maxJetAcceleration - jet.free, Math.max(0, paidMagnitude + poweredTrim + poweredYaw) * poweredAlignment);
    }

    if (neutralBoost) {
      // Balance the actual boost moment across the gimbals, even while they are slewing.
      let noseUp = 0;
      let noseDown = 0;
      for (const jet of liftJets) {
        jet.pitchLever = lever.copy(jet.position).sub(center).cross(jet.direction).dot(right);
        const moment = jet.powered * jet.pitchLever;
        noseUp += Math.max(0, moment);
        noseDown += Math.max(0, -moment);
      }
      const target = Math.min(noseUp, noseDown);
      if (Math.abs(noseUp - noseDown) > 1e-6) {
        for (const jet of liftJets) {
          if (jet.pitchLever > 0 && noseUp > noseDown) jet.powered *= target / noseUp;
          else if (jet.pitchLever < 0 && noseDown > noseUp) jet.powered *= target / noseDown;
        }
      }
    }

    let flightEnergy = 0;
    const boostShare = poweredDemand > 0 ? requestedBoost / poweredDemand : 0;
    const airflowPerAcceleration = MathUtils.lerp(flightIdlePower / flightAcceleration,
      boostIdlePower / boostAcceleration, boostShare);
    const workToReserve = MathUtils.lerp(1 / flightEfficiency, 1 / boostEfficiency, boostShare);
    for (const jet of liftJets) {
      if (jet.powered === 0) continue;
      // The debit includes airflow and positive work along the achieved nozzle direction.
      const poweredSpeed = Math.max(0, jet.direction.dot(body.velocityAtPoint(jet.position)))
        + fixedStep * (jet.free + jet.powered) / 2;
      flightEnergy += airflowPerAcceleration * fixedStep / liftJets.length * jet.powered
        + jet.powered * jetImpulseScale * poweredSpeed * workToReserve;
    }

    const paidFraction = flightEnergy > 0 ? Math.min(1, storedEnergy / flightEnergy) : 0;
    storedEnergy = Math.max(0, storedEnergy - flightEnergy);
    if (storedEnergy === 0) flightRequest = boostRequest = 0;
    let totalPowered = 0;
    for (const jet of liftJets) {
      jet.powered *= paidFraction;
      totalPowered += jet.powered;
    }
    const paidOutput = totalPowered / (liftJets.length * Math.max(poweredDemand, 0.01));
    flightLevel = Math.min(1, paidOutput * requestedLift / flightAcceleration);
    boostLevel = Math.min(1, paidOutput * requestedBoost / boostAcceleration);

    let brakingWork = 0;
    for (const [index, jet] of liftJets.entries()) {
      if (coasting && jet.coastAligned && jet.coastThrust > 0) {
        const opposite = liftJets[liftJets.length - 1 - index];
        // Both bells must reach opposition before an equal pulse can turn the board without pushing it.
        if (opposite.coastAligned && jet.axis.dot(opposite.axis) < -1 + 1e-12) {
          jet.free = Math.min(jet.coastThrust, opposite.coastThrust);
        }
      }
      const thrust = jet.free + jet.powered;
      const supportImpulse = MathUtils.clamp(jet.free * jet.direction.dot(surfaceNormal), 0, jet.support) * jetImpulseScale;
      const recovering = !coasting && airborne && totalPowered === 0 && closingSpeed > 0.6 && supportImpulse > 0.001;
      const before = recovering ? surfaceNormal.dot(body.velocityAtPoint(jet.position)) : 0;
      body.applyImpulseAtPoint(impulse.copy(jet.direction).multiplyScalar(thrust * jetImpulseScale), jet.position, true);
      if (recovering) {
        const after = surfaceNormal.dot(body.velocityAtPoint(jet.position));
        brakingWork += supportImpulse * (before + after) / 2;
      }
      jet.power = Math.min(1, thrust / 48);
    }
    pendingEnergy = Math.min(flightCapacity, pendingEnergy + Math.max(0, -brakingWork) * recoveryEfficiency);

    const drag = horizontalDrag + brake * 0.33;
    const crossflow = 0.31 * driveBlend * right.dot(velocity);
    body.applyImpulse({
      x: (-velocity.x * drag - right.x * crossflow) * mass * fixedStep,
      y: -velocity.y * verticalDrag * mass * fixedStep,
      z: (-velocity.z * drag - right.z * crossflow) * mass * fixedStep,
    }, true);
    world.step();

    if (airborne) {
      const rates = body.angvel();
      const commands = [airPitch, input.steer, manualYaw];
      for (const [index, stunt] of stuntAxes.entries()) {
        // Include the coast immediately after release, but exclude passive landing trim.
        if (commands[index]) stunt.followThrough = stuntFollowThrough;
        if (stunt.followThrough <= 0) continue;
        stunt.followThrough -= fixedStep;
        stunt.turn += stunt.axis.dot(rates) * fixedStep;
        if (Math.abs(stunt.turn) >= stuntTurn) {
          const direction = Math.sign(stunt.turn);
          stunt.turn -= direction * stuntTurn;
          const turns = (stuntCombo?.turns ?? 0) + 1;
          const axes = (stuntCombo?.axes ?? 0) + Number(!stunt.scored);
          const name = turns > 1 ? `${turns}-turn combo` : direction > 0 ? stunt.name : stunt.reverseName;
          const energy = stuntBaseEnergy * turns + stuntChainBonus * turns * (turns - 1) / 2
            + stuntAxisBonus * (axes - 1);
          stuntCombo = { name, turns, axes, energy: Math.min(flightCapacity, energy) };
          stunt.scored = true;
        }
      }
    }

    const next = body.translation();
    const nextVelocity = body.linvel();
    acceleration = (Math.hypot(nextVelocity.x, nextVelocity.z) - speed) / fixedStep;
    forwardAcceleration = (forward.x * (nextVelocity.x - velocity.x)
      + forward.z * (nextVelocity.z - velocity.z)) / fixedStep;
    distance += Math.hypot(next.x - position.x, next.z - position.z);
  }

  function read() {
    const position = body.translation();
    const velocity = body.linvel();
    const orientation = body.rotation();
    const forecast = airborne ? predictLanding(position, velocity) : undefined;
    sampleSurfaceNormal(forecast?.x ?? position.x, forecast?.z ?? position.z, guideNormal);
    guideRotation.set(orientation.x, orientation.y, orientation.z, orientation.w);
    guideUp.copy(worldUp).applyQuaternion(guideRotation);
    guideForward.set(0, 0, -1).applyQuaternion(guideRotation);
    guideRight.copy(boardRight).applyQuaternion(guideRotation);
    const guideAlignment = guideUp.dot(guideNormal);
    const guideQuality = MathUtils.smoothstep(guideAlignment, 0, 1);
    return {
      position,
      rotation: orientation,
      distance,
      horizontalVelocity: { x: velocity.x, z: velocity.z },
      speed: Math.hypot(velocity.x, velocity.z),
      verticalSpeed: velocity.y,
      acceleration,
      forwardAcceleration,
      controls: { steer, brake },
      clearance: position.y - groundHeight(position.x, position.z),
      liftJets: liftJets.map(({ axis, power }) => ({ x: axis.x, y: axis.y, z: axis.z, power })),
      flightLevel,
      boostLevel,
      flightEnergy: storedEnergy,
      stuntCombo,
      landedStunt,
      efficiency,
      slopeAngle,
      landing: {
        airborne,
        forecast,
        angle: MathUtils.radToDeg(guideUp.angleTo(guideNormal)),
        quality: guideQuality,
        pitchAdjustment: MathUtils.radToDeg(Math.atan2(-guideForward.dot(guideNormal), guideAlignment)),
        rollAdjustment: MathUtils.radToDeg(Math.atan2(guideRight.dot(guideNormal), guideAlignment)),
        pendingEnergy: Math.min(flightCapacity - storedEnergy, pendingEnergy * guideQuality),
      },
    };
  }

  return { addTerrain, step, read, reset, dispose: () => world.free() };
}

export type RideState = ReturnType<Awaited<ReturnType<typeof createPhysics>>['read']>;
