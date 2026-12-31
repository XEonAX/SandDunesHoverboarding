import RAPIER from '@dimforge/rapier3d-compat';
import { MathUtils, Quaternion, Vector3 } from 'three';
import { driveMount, liftMounts, sideMounts } from './board';
import type { Terrain, TerrainTile } from './terrain';

export const fixedStep = 1 / 60;
const gravity = 9.81;
const liftClearance = 0.97;
const hoverHeight = liftClearance - liftMounts[0][1];
const groundHopAcceleration = 36;
const openAirHopAcceleration = 4.5;
const groundEffectRange = 2.22;
const approachDeceleration = 7.5;
const fastApproachDeceleration = 28;
const approachLead = 0.14;
const descentRate = 1.4;
const fullEfficiency = Math.cos(MathUtils.degToRad(8));
const recoveryEfficiency = 0.78;
const flareRecoveryEfficiency = 0.24;
const landingBoostMultiplier = 12;
const boostRampUp = 0.2;
const boostRampDown = 0.7;
export const boostCapacity = 1_000_000;
const maximumBoostPower = 222_222;
const boostFadeRate = maximumBoostPower / boostRampDown;
const driveAcceleration = 20;
const brakeResponse = 4.8;
const freeTrimRate = 2 * Math.PI;
const freeTrimGain = 18;
const commandStep = fixedStep / 0.2;
const liftRiseBlend = 1 - Math.exp(-fixedStep / 0.045);
const liftFallBlend = 1 - Math.exp(-fixedStep / 0.10);
const worldUp = new Vector3(0, 1, 0);
const down = { x: 0, y: -1, z: 0 };
const zero = { x: 0, y: 0, z: 0 };

function rampCommand(current: number, target: number) {
  const change = target - current;
  if (Math.abs(change) <= commandStep + Number.EPSILON) return target;
  return current + Math.sign(change) * commandStep;
}

function liftFluctuation(time: number, seed: number) {
  const sample = Math.floor(time);
  const start = Math.sin(sample * 78.233 + seed) * 43758.5453;
  const end = Math.sin((sample + 1) * 78.233 + seed) * 43758.5453;
  const blend = MathUtils.smoothstep(time - sample, 0, 1);
  return 2 * MathUtils.lerp(start - Math.floor(start), end - Math.floor(end), blend) - 1;
}

export type RideInput = {
  steer: number;
  strafe: number;
  pitch: number;
  roll: number;
  throttle: boolean;
  reverse: boolean;
  brake: boolean;
  hop: boolean;
  boost: boolean;
  autoTrim?: boolean;
};

export async function createPhysics(terrain: Terrain) {
  const { map, groundHeight } = terrain;
  await RAPIER.init();

  const world = new RAPIER.World({ x: 0, y: -gravity, z: 0 });
  world.timestep = fixedStep;
  world.numSolverIterations = 6;

  const { x, z, heading } = map.spawn;
  const spawn = { x, y: groundHeight(x, z) + 1.2, z };
  const startRotation = new Quaternion().setFromAxisAngle(worldUp, -heading);
  const body = world.createRigidBody(
    RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(spawn.x, spawn.y, spawn.z)
      .setRotation(startRotation)
      .setCcdEnabled(true)
      .setCanSleep(false)
      .setAngularDamping(1.2)
      .setAdditionalMassProperties(84, { x: 0, y: -0.36, z: 0 }, { x: 73, y: 70, z: 39 }, { ...zero, w: 1 }),
  );
  world.createCollider(
    RAPIER.ColliderDesc.roundCuboid(0.4, 0.075, 1.34, 0.08).setDensity(0).setFriction(0.38),
    body,
  );

  body.recomputeMassPropertiesFromColliders();
  const mass = body.mass();
  const driveLever = driveMount[1] - body.localCom().y;
  // Rear thrust is offset from the center of mass and does both linear and angular work.
  const driveInverseMass = body.invMass() + driveLever ** 2 * body.invPrincipalInertia().x;
  const rotation = new Quaternion();
  const forward = new Vector3();
  const right = new Vector3();
  const up = new Vector3();
  const liftDirection = new Vector3();
  const surfaceNormal = new Vector3();
  const attitudeTarget = new Vector3();
  const mount = new Vector3();
  const impulse = new Vector3();
  const idlePosition = new Vector3(spawn.x, 0, spawn.z);
  const liftOutput = liftMounts.map(() => ({ acceleration: 0, recovery: 0 }));
  const sidePower = sideMounts.map(() => 0);
  const idleCommands = { steer: 0, strafe: 0, pitch: 0, roll: 0, throttle: 0, reverse: 0, brake: 0 };
  let commands = { ...idleCommands };
  let trimHeading = heading;
  let liftTime = 0;
  let holdingIdleSpot = true;
  let boostHeldTime = 0;
  let boostLevel = 0;
  let drivePower = 0;
  let boosting = false;
  let boostFlight = false;
  let distance = 0;
  let acceleration = 0;
  let forwardAcceleration = 0;
  let pilotLiftWasHeld = false;
  let airborne = false;
  let landingApproach = 0;
  let touchdownQuality = 0;
  let pendingFlareEnergy = 0;
  let recoveredEnergy = 0;
  let slopeAngle = 0;
  let landingAngle = 0;
  let landingQuality = 1;
  let pitchAdjustment = 0;
  let rollAdjustment = 0;
  let efficiency = 1;

  function addTerrain(tile: TerrainTile) {
    const collider = world.createCollider(
      RAPIER.ColliderDesc.trimesh(tile.vertices, tile.indices)
        .setTranslation(tile.x, 0, tile.z)
        .setFriction(0.45),
    );
    return () => world.removeCollider(collider, false);
  }

  function reset() {
    distance = 0;
    acceleration = 0;
    forwardAcceleration = 0;
    pilotLiftWasHeld = false;
    airborne = false;
    landingApproach = 0;
    touchdownQuality = 0;
    pendingFlareEnergy = 0;
    recoveredEnergy = 0;
    slopeAngle = 0;
    landingAngle = 0;
    landingQuality = 1;
    pitchAdjustment = 0;
    rollAdjustment = 0;
    efficiency = 1;
    drivePower = 0;
    boosting = false;
    boostFlight = false;
    sidePower.fill(0);
    for (const engine of liftOutput) {
      engine.acceleration = 0;
      engine.recovery = 0;
    }
    commands = { ...idleCommands };
    trimHeading = heading;
    liftTime = 0;
    idlePosition.set(spawn.x, 0, spawn.z);
    holdingIdleSpot = true;
    boostHeldTime = 0;
    boostLevel = 0;
    body.setTranslation(spawn, true);
    body.setRotation(startRotation, true);
    body.setLinvel(zero, true);
    body.setAngvel(zero, true);
  }

  function storeLandingEnergy(energy: number) {
    recoveredEnergy = Math.min(
      boostCapacity / landingBoostMultiplier,
      recoveredEnergy + energy * touchdownQuality,
    );
  }

  function step(input: RideInput) {
    liftTime += fixedStep;
    const autoTrim = input.autoTrim !== false;
    commands = {
      steer: rampCommand(commands.steer, input.steer),
      strafe: rampCommand(commands.strafe, input.strafe),
      pitch: rampCommand(commands.pitch, input.pitch),
      roll: rampCommand(commands.roll, input.roll),
      throttle: rampCommand(commands.throttle, Number(input.throttle)),
      reverse: rampCommand(commands.reverse, Number(Boolean(input.reverse))),
      brake: rampCommand(commands.brake, Number(input.brake)),
    };
    const { steer, strafe, throttle, reverse, brake } = commands;
    const pitch = commands.pitch * (1 - brake);
    const roll = commands.roll * (1 - brake);
    const driveCommand = throttle - reverse;
    const position = body.translation();
    const velocity = body.linvel();
    const speed = Math.hypot(velocity.x, velocity.z);
    const angularVelocity = body.angvel();
    const center = body.worldCom();
    const ground = groundHeight(position.x, position.z);
    const clearance = position.y - ground;
    const orientation = body.rotation();
    rotation.set(orientation.x, orientation.y, orientation.z, orientation.w);
    forward.set(0, 0, -1).applyQuaternion(rotation);
    right.set(1, 0, 0).applyQuaternion(rotation);
    up.copy(worldUp).applyQuaternion(rotation);
    const pilotLift = input.hop && up.y > 0.5;
    if (pilotLift && !pilotLiftWasHeld && !airborne) {
      landingApproach = 0;
      touchdownQuality = 0;
    }
    pilotLiftWasHeld = pilotLift;
    const footprint = 2;
    surfaceNormal.set(
      groundHeight(position.x - footprint, position.z) - groundHeight(position.x + footprint, position.z),
      2 * footprint,
      groundHeight(position.x, position.z - footprint) - groundHeight(position.x, position.z + footprint),
    ).normalize();
    const tilt = up.angleTo(surfaceNormal);
    const alignment = up.dot(surfaceNormal);
    slopeAngle = MathUtils.radToDeg(surfaceNormal.angleTo(worldUp));
    landingAngle = MathUtils.radToDeg(tilt);
    landingQuality = MathUtils.smoothstep(alignment, 0, 1);
    pitchAdjustment = MathUtils.radToDeg(Math.atan2(-forward.dot(surfaceNormal), alignment));
    rollAdjustment = MathUtils.radToDeg(Math.atan2(right.dot(surfaceNormal), alignment));
    const landingSpeed = -surfaceNormal.dot(velocity);
    const approachDistance = Math.max(0, clearance - hoverHeight) * surfaceNormal.y;
    const closingSpeed = Math.max(0, landingSpeed);
    // Faster descents use more of the available lift in a shorter braking window.
    const plannedDeceleration = MathUtils.lerp(
      approachDeceleration,
      fastApproachDeceleration,
      MathUtils.smoothstep(closingSpeed, 7, 25),
    );
    const stoppingDistance = closingSpeed * approachLead + closingSpeed ** 2 / (2 * plannedDeceleration);
    const predictiveLift = closingSpeed > 0
      ? 1 - MathUtils.smoothstep(approachDistance, stoppingDistance * 0.8, stoppingDistance * 1.4)
      : 0;
    if (!airborne && clearance > 3.1) {
      airborne = true;
      landingApproach = 0;
      touchdownQuality = 0;
    }
    if (airborne && landingSpeed > 0) {
      const closeLift = 1 - MathUtils.smoothstep(approachDistance, 1.55, 3.1);
      landingApproach = Math.max(landingApproach, predictiveLift, closeLift);
    }
    if (boostFlight && clearance > 14 && landingSpeed < -1) {
      // A boosted board that is pulling away from the surface has left the landing approach.
      landingApproach = Math.max(0, landingApproach - fixedStep / 0.25);
    }
    if (airborne && clearance < 2.55 && landingSpeed > 0) {
      airborne = false;
      touchdownQuality = landingQuality;
      storeLandingEnergy(pendingFlareEnergy);
      pendingFlareEnergy = 0;
    }
    if (clearance < hoverHeight + 0.03) landingApproach = 0;
    const handoffBlend = landingApproach * MathUtils.smoothstep(clearance, hoverHeight + 0.03, hoverHeight + 0.36);
    const brakingDistance = Math.max(0.5, (clearance - 1.65) * surfaceNormal.y);
    const arrestAcceleration = (landingSpeed ** 2 - 25) / (2 * brakingDistance);
    const flare = predictiveLift * MathUtils.smoothstep(landingSpeed, 6, 11) * MathUtils.smoothstep(arrestAcceleration, 5, 14);
    // Neutral lift mostly follows the slope, while pilot trim vectors it with the deck.
    const trimAmount = Math.min(1, Math.hypot(pitch, roll));
    const deckBlend = MathUtils.lerp(0.06 * (1 - flare), 0.85 * (1 - 0.7 * flare), trimAmount);
    const gimbalBlend = Math.min(1, 0.6 / Math.max(tilt, 0.001)) * (1 - deckBlend);
    liftDirection.copy(up).lerp(surfaceNormal, gimbalBlend).normalize();

    const pilotIdle = throttle === 0 && reverse === 0 && brake === 0 && steer === 0 && strafe === 0 && pitch === 0 && roll === 0;
    const holdPosition = pilotIdle && slopeAngle < 0.25 && clearance > 0.5 && clearance < 1.8
      && !pilotLift && !(input.boost && recoveredEnergy > 0)
      && (holdingIdleSpot || speed < 0.65);
    if (holdPosition) {
      if (!holdingIdleSpot) idlePosition.set(position.x, 0, position.z);
      // Use small horizontal lift components to hold the hover point on flat ground.
      liftDirection.set(
        MathUtils.clamp((1.35 * (idlePosition.x - position.x) - 2.1 * velocity.x) / gravity, -0.085, 0.085),
        1,
        MathUtils.clamp((1.35 * (idlePosition.z - position.z) - 2.1 * velocity.z) / gravity, -0.085, 0.085),
      ).normalize();
    }
    holdingIdleSpot = holdPosition;
    if (brake > 0 && speed > 0.01) {
      // Point some lift against motion, with priority given to support in a landing flare.
      const brakeTilt = brake * Math.min(0.16, speed * 0.025) * (1 - 0.7 * flare) / speed;
      liftDirection.x -= velocity.x * brakeTilt;
      liftDirection.z -= velocity.z * brakeTilt;
      liftDirection.normalize();
    }
    const normalLift = Math.max(0.55, surfaceNormal.dot(liftDirection));
    const approachLift = flare * (gravity + Math.min(54, Math.max(0, arrestAcceleration))) / normalLift;
    const targetSink = Math.min(descentRate * approachDistance, Math.sqrt(2 * approachDeceleration * approachDistance));
    const guidedLift = (gravity * surfaceNormal.y + descentRate * targetSink + 6.4 * (landingSpeed - targetSink)) / normalLift;

    // In flight the nozzles trim toward level, then bank into the slope during a fast approach.
    const flightBlend = MathUtils.smoothstep(clearance, 3.7, 7.0) * (1 - Math.max(flare, 0.7 * landingApproach));
    const flightTrimBlend = MathUtils.smoothstep(clearance, 1.65, 3.2);
    const freeTrimBlend = autoTrim ? 0 : MathUtils.smoothstep(clearance, 3.2, 6.5);
    const hoverTrim = 0.18 * MathUtils.smoothstep(clearance, 0.45, 0.9);
    const pilotTrim = MathUtils.lerp(hoverTrim, 0.52, flightTrimBlend);
    if (clearance < 3.1 && !boosting) boostFlight = false;
    const freeFlight = MathUtils.smoothstep(clearance, 6, 14) * (1 - Math.max(flare, landingApproach)) * (1 - trimAmount);
    // High boosted flight coasts in the current attitude until a descent calls for landing alignment.
    const landingTrim = Math.max(flare, predictiveLift) * MathUtils.smoothstep(-velocity.y, 1.5, 9);
    const boostedCoast = boostFlight ? MathUtils.smoothstep(clearance, 14, 25) * (1 - landingTrim) : 0;
    const manualCoast = boostedCoast * (1 - trimAmount);
    const autoTrimReduction = autoTrim ? MathUtils.lerp(0.9 * freeFlight, 1, manualCoast) : 1;
    const trimDamping = autoTrim ? (1 - 0.35 * freeFlight) * (1 - manualCoast) : trimAmount;
    attitudeTarget.copy(surfaceNormal).lerp(worldUp, flightBlend);
    const automaticScale = autoTrimReduction / attitudeTarget.length();
    const automaticPitch = forward.dot(attitudeTarget) * automaticScale;
    const automaticRoll = right.dot(attitudeTarget) * automaticScale;
    attitudeTarget
      .addScaledVector(forward, -pitch * pilotTrim)
      .addScaledVector(right, roll * pilotTrim).normalize();
    const pitchRate = right.dot(angularVelocity);
    const rollRate = forward.dot(angularVelocity);
    const pitchAngleCorrection = 14 * (forward.dot(attitudeTarget) - automaticPitch) + 2.65 * trimDamping * pitchRate;
    const rollAngleCorrection = -43 * (right.dot(attitudeTarget) - automaticRoll) + 4.6 * trimDamping * rollRate;
    // Use body-axis rotation rates in free flight so the pilot can continue past vertical.
    const pitchRateCorrection = freeTrimGain * (pitchRate - freeTrimRate * pitch) * MathUtils.smoothstep(Math.abs(pitch), 0, 0.15);
    const rollRateCorrection = freeTrimGain * (rollRate - freeTrimRate * roll) * MathUtils.smoothstep(Math.abs(roll), 0, 0.15);
    const pitchCorrection = MathUtils.lerp(pitchAngleCorrection, pitchRateCorrection, freeTrimBlend);
    const rollCorrection = MathUtils.lerp(rollAngleCorrection, rollRateCorrection, freeTrimBlend);
    const airTrimLimit = MathUtils.lerp(9, 24, freeTrimBlend * trimAmount);
    efficiency = 0.3 + 0.7 * MathUtils.smoothstep(alignment, Math.cos(Math.PI / 3), fullEfficiency);
    const impulseScale = mass * fixedStep;
    const leadTime = 0.13;
    const recoveryBlend = landingApproach > 0 || flare > 0
      ? MathUtils.smoothstep(landingSpeed, 0.15, 0.8)
      : 0;
    const liftPulse = 0.045 * liftFluctuation(liftTime * 2.3, 41.7);
    const pitchPulse = 0.075 * liftFluctuation(liftTime * 1.1, 12.4);
    const rollPulse = 0.085 * liftFluctuation(liftTime * 0.85, 58.7);
    const diagonalPulse = 0.05 * liftFluctuation(liftTime * 3.7, 83.1);
    const pulseScale = 1 - 0.6 * Math.max(flare, handoffBlend);
    let recoveryWork = 0;

    for (const [index, local] of liftMounts.entries()) {
      const [x, y, z] = local;
      mount.set(x, y, z).applyQuaternion(rotation).add(position);
      // Start above the pad so a nozzle can still recover when it clips a crest.
      const ray = new RAPIER.Ray({ x: mount.x, y: mount.y + 0.45, z: mount.z }, down);
      const hit = world.castRay(ray, 4.85, false, RAPIER.QueryFilterFlags.ONLY_FIXED);
      let groundSupport = 0;
      let proximity = 0;
      let groundEffect = 0;
      const correction = pitchCorrection * Math.sign(z) + rollCorrection * Math.sign(x);
      if (hit) {
        const gap = hit.timeOfImpact - 0.45;
        groundEffect = 1 - MathUtils.smoothstep(gap, liftClearance, groundEffectRange);
        const verticalSpeed = velocity.y
          + angularVelocity.z * (mount.x - center.x) - angularVelocity.x * (mount.z - center.z);
        const rise = map.height(mount.x + velocity.x * leadTime, mount.z + velocity.z * leadTime)
          - map.height(mount.x, mount.z);
        const climbRate = Math.max(-23, Math.min(23, rise / leadTime));
        proximity = Math.max(0, Math.min(1, (4 - gap) / 2));
        groundSupport = gravity / Math.max(0.55, liftDirection.y)
          + 22 * (liftClearance - gap) + 6.4 * (climbRate - verticalSpeed);
      }
      const suspension = proximity * Math.max(0, Math.min(65, groundSupport + correction));
      const airTrim = (1 - proximity) * MathUtils.clamp(correction, 0, airTrimLimit);
      const ordinarySupport = suspension + airTrim;
      const descentSupport = MathUtils.clamp(Math.max(0.75 * gravity, guidedLift) + correction, 0, 65);
      const support = MathUtils.lerp(ordinarySupport, descentSupport, handoffBlend);
      const flareSupport = Math.max(0, Math.min(65, approachLift + correction * flare));
      const variation = 1 + pulseScale * (
        liftPulse + pitchPulse * Math.sign(z) + rollPulse * Math.sign(x) + diagonalPulse * Math.sign(x * z)
      );
      const automaticBraking = Math.max(0, Math.max(support, flareSupport) - airTrim);
      const guidedBraking = Math.max(0, support - ordinarySupport);
      const recoveryDemand = recoveryBlend * (
        flareRecoveryEfficiency * automaticBraking + (recoveryEfficiency - flareRecoveryEfficiency) * guidedBraking
      ) * variation;
      const hopLift = pilotLift ? MathUtils.lerp(openAirHopAcceleration, groundHopAcceleration, groundEffect) : 0;
      const demand = (Math.max(support, flareSupport) + hopLift) * variation;
      const engine = liftOutput[index];
      const blend = demand > engine.acceleration ? liftRiseBlend : liftFallBlend;
      engine.acceleration = MathUtils.lerp(engine.acceleration, demand, blend);
      engine.recovery = MathUtils.lerp(engine.recovery, recoveryDemand, blend);

      const liftImpulse = engine.acceleration * impulseScale / liftMounts.length;
      const measuringRecovery = (airborne || landingApproach > 0) && engine.recovery > 0.001;
      const speedBefore = measuringRecovery ? liftDirection.dot(body.velocityAtPoint(mount)) : 0;
      impulse.copy(liftDirection).multiplyScalar(liftImpulse);
      body.applyImpulseAtPoint(impulse, mount, true);
      if (measuringRecovery) {
        const speedAfter = liftDirection.dot(body.velocityAtPoint(mount));
        // Measure work at the mount and credit only the recovery-weighted part of the applied lift.
        const recoveryImpulse = liftImpulse * engine.recovery / engine.acceleration;
        recoveryWork += recoveryImpulse * (speedBefore + speedAfter) / 2;
      }
    }
    const capturedEnergy = Math.max(0, -recoveryWork);
    if (airborne) pendingFlareEnergy += capturedEnergy;
    else if (capturedEnergy > 0) storeLandingEnergy(capturedEnergy);

    // The front and rear pairs combine to strafe or brake sideways and oppose one another for yaw.
    const yawRate = up.dot(angularVelocity);
    const noseHeading = Math.atan2(forward.x, -forward.z);
    // Air trim allows a small turn in the direction of the bank.
    const bank = roll * (1 - freeTrimBlend);
    const bankTurnRate = 0.07 * bank * 0.52 * flightTrimBlend;
    const headingTrim = autoTrim ? 1 - boostedCoast * (1 - Math.abs(bank)) : Math.abs(bank);
    trimHeading = steer === 0 && brake === 0 && headingTrim > 0
      ? trimHeading + bankTurnRate * fixedStep
      : noseHeading;
    const headingOffset = trimHeading - noseHeading;
    const headingError = Math.atan2(Math.sin(headingOffset), Math.cos(headingOffset));
    const headingAuthority = MathUtils.smoothstep(Math.hypot(forward.x, forward.z), 0.1, 0.3);
    const headingCorrection = 5.2 * MathUtils.clamp(headingError, -0.45, 0.45) * headingAuthority * headingTrim;
    // Positive mixer output creates negative torque about board-up and damps positive yaw rate.
    const yawDamping = 0.75 * Math.max(headingTrim, Math.abs(steer)) + brake;
    const yaw = 2.05 * steer * (1 - brake) + yawDamping * yawRate + headingCorrection + bankTurnRate;
    const sideBrake = brake > 0 ? -brake * brakeResponse * right.dot(body.linvel()) : 0;
    const side = 5.7 * strafe * (1 - brake) + sideBrake;
    for (const [index, engine] of sideMounts.entries()) {
      const longitudinal = Math.sign(engine.position[2]);
      const command = (side - yaw * longitudinal) * engine.thrustDirection;
      const acceleration = Math.max(0, Math.min(8, command));
      sidePower[index] = acceleration / 8;
      if (acceleration === 0) continue;
      const [x, y, z] = engine.position;
      mount.set(x, y, z).applyQuaternion(rotation).add(position);
      impulse.copy(right).multiplyScalar(acceleration * engine.thrustDirection * impulseScale / 2);
      body.applyImpulseAtPoint(impulse, mount, true);
    }

    const maxDriveImpulse = driveAcceleration * impulseScale;
    let boostEnergyBudget = 0;
    if (input.boost && recoveredEnergy > 0) {
      const rise = Math.min(1, (boostHeldTime + fixedStep / 2) / boostRampUp);
      boostHeldTime = Math.min(boostRampUp, boostHeldTime + fixedStep);
      const storedEnergy = recoveredEnergy * landingBoostMultiplier;
      // The remaining charge determines how far down the falling power ramp we are.
      const fadeTime = Math.sqrt(2 * storedEnergy / boostFadeRate);
      const fadeStep = Math.min(fixedStep, fadeTime);
      const fadeBudget = boostFadeRate * fadeStep * (fadeTime - fadeStep / 2);
      boostEnergyBudget = Math.min(storedEnergy, maximumBoostPower * fixedStep * rise, fadeBudget) * (1 - brake);
    } else {
      boostHeldTime = 0;
    }
    boostLevel = boostEnergyBudget / (maximumBoostPower * fixedStep);
    let driveImpulse = 0;
    let boostImpulse = 0;
    if (brake > 0 || driveCommand !== 0) {
      mount.set(...driveMount).applyQuaternion(rotation).add(position);
      const speedAlongCommand = Math.sign(driveCommand) * forward.dot(velocity);
      const driveLimit = MathUtils.clamp(1 - speedAlongCommand / 59, 0, 1);
      driveImpulse = maxDriveImpulse * driveCommand * driveLimit * efficiency * (1 - brake);
      if (brake > 0) {
        const nozzleSpeed = forward.dot(body.velocityAtPoint(mount));
        // The reverser opposes motion along the drive axis, including backward slide.
        const brakeImpulse = MathUtils.clamp(
          -nozzleSpeed * brakeResponse * fixedStep / driveInverseMass,
          -maxDriveImpulse,
          maxDriveImpulse,
        );
        driveImpulse += brakeImpulse * brake;
      }
      body.applyImpulseAtPoint(impulse.copy(forward).multiplyScalar(driveImpulse), mount, true);

    }
    if (boostEnergyBudget > 0) {
      const forwardSpeed = Math.max(0, forward.dot(body.linvel()));
      // Boost acts through the center of mass, so its energy goes into translation.
      boostImpulse = 2 * boostEnergyBudget
        / (forwardSpeed + Math.sqrt(forwardSpeed ** 2 + 2 * body.invMass() * boostEnergyBudget));
      body.applyImpulse(impulse.copy(forward).multiplyScalar(boostImpulse), true);
      const remaining = recoveredEnergy * landingBoostMultiplier - boostEnergyBudget;
      recoveredEnergy = remaining > 1e-8 ? remaining / landingBoostMultiplier : 0;
    }
    drivePower = MathUtils.clamp((driveImpulse + boostImpulse) / maxDriveImpulse, -1, 1);
    boosting = boostImpulse > 0;
    if (boosting) boostFlight = true;

    const drag = 0.19 + brake * Math.min(0.4, 0.008 * speed);
    const crossflow = 0.36 * (velocity.x * right.x + velocity.z * right.z);
    body.applyImpulse({
      x: (-velocity.x * drag - right.x * crossflow) * impulseScale,
      y: -velocity.y * 0.08 * impulseScale,
      z: (-velocity.z * drag - right.z * crossflow) * impulseScale,
    }, true);
    world.step();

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
    return {
      position,
      rotation: body.rotation(),
      distance,
      horizontalVelocity: { x: velocity.x, z: velocity.z },
      speed: Math.hypot(velocity.x, velocity.z),
      verticalSpeed: velocity.y,
      acceleration,
      forwardAcceleration,
      controls: { steer: commands.steer, strafe: commands.strafe, brake: commands.brake },
      clearance: position.y - groundHeight(position.x, position.z),
      liftPower: liftOutput.map(({ acceleration }) => Math.min(1, acceleration / 48)),
      sidePower: [...sidePower],
      drivePower,
      boosting,
      boostLevel,
      efficiency,
      slopeAngle,
      recoveredEnergy,
      boostEnergy: recoveredEnergy * landingBoostMultiplier,
      landing: {
        airborne,
        angle: landingAngle,
        quality: landingQuality,
        pitchAdjustment,
        rollAdjustment,
        flareBoostEnergy: Math.min(boostCapacity - recoveredEnergy * landingBoostMultiplier, pendingFlareEnergy * landingBoostMultiplier),
      },
    };
  }

  return { addTerrain, step, read, reset, dispose: () => world.free() };
}

export type RideState = ReturnType<Awaited<ReturnType<typeof createPhysics>>['read']>;
