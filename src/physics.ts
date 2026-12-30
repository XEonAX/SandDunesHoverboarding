import RAPIER from '@dimforge/rapier3d-compat';
import { MathUtils, Quaternion, Vector3 } from 'three';
import { driveMount, liftMounts, sideMounts } from './board';
import { duneHeight, groundHeight, type TerrainTile } from './terrain';

export const fixedStep = 1 / 60;
const gravity = 9.81;
const liftClearance = 0.97;
const fullEfficiency = Math.cos(MathUtils.degToRad(8));
const recoveryEfficiency = 0.78;
const flareRecoveryEfficiency = 0.24;
const landingBoostMultiplier = 12;
const maximumBoostForce = 650;
const maximumBoostPower = 7_000;
const driveAcceleration = 20;
const brakeResponse = 4.8;
const commandStep = fixedStep / 0.2;
const worldUp = new Vector3(0, 1, 0);
const down = { x: 0, y: -1, z: 0 };
const zero = { x: 0, y: 0, z: 0 };

function rampCommand(current: number, target: number) {
  const change = target - current;
  if (Math.abs(change) <= commandStep + Number.EPSILON) return target;
  return current + Math.sign(change) * commandStep;
}

export type RideInput = {
  steer: number;
  strafe: number;
  pitch: number;
  roll: number;
  throttle: boolean;
  brake: boolean;
  hop: boolean;
};

export async function createPhysics() {
  await RAPIER.init();

  const world = new RAPIER.World({ x: 0, y: -gravity, z: 0 });
  world.timestep = fixedStep;
  world.numSolverIterations = 6;

  const spawn = { x: 14, y: groundHeight(14, 13) + 1.2, z: 13 };
  const startRotation = new Quaternion().setFromAxisAngle(worldUp, 0.07);
  const body = world.createRigidBody(
    RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(spawn.x, spawn.y, spawn.z)
      .setRotation(startRotation)
      .setCcdEnabled(true)
      .setCanSleep(false)
      .setAngularDamping(1.65)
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
  const liftPower = liftMounts.map(() => 0);
  const sidePower = sideMounts.map(() => 0);
  const idleCommands = { steer: 0, strafe: 0, pitch: 0, roll: 0, throttle: 0, brake: 0 };
  let commands = { ...idleCommands };
  let boostCommand = 0;
  let drivePower = 0;
  let boosting = false;
  let distance = 0;
  let hopTime = 0;
  let airborne = false;
  let pendingFlareEnergy = 0;
  let recoveredEnergy = 0;
  let landingAngle = 0;
  let landingQuality = 1;
  let pitchAdjustment = 0;
  let rollAdjustment = 0;
  let efficiency = 1;
  let overturnedTime = 0;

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
    hopTime = 0;
    airborne = false;
    pendingFlareEnergy = 0;
    recoveredEnergy = 0;
    landingAngle = 0;
    landingQuality = 1;
    pitchAdjustment = 0;
    rollAdjustment = 0;
    efficiency = 1;
    overturnedTime = 0;
    drivePower = 0;
    boosting = false;
    sidePower.fill(0);
    liftPower.fill(0);
    commands = { ...idleCommands };
    boostCommand = 0;
    body.setTranslation(spawn, true);
    body.setRotation(startRotation, true);
    body.setLinvel(zero, true);
    body.setAngvel(zero, true);
  }

  function step(input: RideInput) {
    commands = {
      steer: rampCommand(commands.steer, input.steer),
      strafe: rampCommand(commands.strafe, input.strafe),
      pitch: rampCommand(commands.pitch, input.pitch),
      roll: rampCommand(commands.roll, input.roll),
      throttle: rampCommand(commands.throttle, Number(input.throttle)),
      brake: rampCommand(commands.brake, Number(input.brake)),
    };
    const { steer, strafe, pitch, roll, throttle, brake } = commands;
    const position = body.translation();
    const velocity = body.linvel();
    const angularVelocity = body.angvel();
    const center = body.worldCom();
    const ground = groundHeight(position.x, position.z);
    const clearance = position.y - ground;
    const orientation = body.rotation();
    rotation.set(orientation.x, orientation.y, orientation.z, orientation.w);
    forward.set(0, 0, -1).applyQuaternion(rotation);
    right.set(1, 0, 0).applyQuaternion(rotation);
    up.copy(worldUp).applyQuaternion(rotation);
    const footprint = 2;
    surfaceNormal.set(
      groundHeight(position.x - footprint, position.z) - groundHeight(position.x + footprint, position.z),
      2 * footprint,
      groundHeight(position.x, position.z - footprint) - groundHeight(position.x, position.z + footprint),
    ).normalize();
    // Slope-normal support leaves the downhill component of gravity free to accelerate the board.
    const tilt = up.angleTo(surfaceNormal);
    liftDirection.copy(up).lerp(surfaceNormal, Math.min(1, 0.6 / Math.max(tilt, 0.001))).normalize();
    const alignment = up.dot(surfaceNormal);
    landingAngle = MathUtils.radToDeg(tilt);
    landingQuality = MathUtils.smoothstep(alignment, 0, 1);
    pitchAdjustment = MathUtils.radToDeg(Math.atan2(-forward.dot(surfaceNormal), alignment));
    rollAdjustment = MathUtils.radToDeg(Math.atan2(right.dot(surfaceNormal), alignment));
    const landingSpeed = -surfaceNormal.dot(velocity);
    const brakingDistance = Math.max(0.5, (clearance - 1.65) * surfaceNormal.y);
    const arrestAcceleration = (landingSpeed ** 2 - 25) / (2 * brakingDistance);
    const flare = MathUtils.smoothstep(landingSpeed, 6, 11) * MathUtils.smoothstep(arrestAcceleration, 5, 14);
    const approachLift = flare * (gravity + Math.min(54, Math.max(0, arrestAcceleration)))
      / Math.max(0.55, surfaceNormal.dot(liftDirection));

    // In flight the nozzles trim toward level, then bank into the slope during a fast approach.
    const flightBlend = MathUtils.smoothstep(clearance, 3.7, 7.0) * (1 - flare);
    const pilotTrim = 0.52 * MathUtils.smoothstep(clearance, 1.65, 3.2);
    attitudeTarget.copy(surfaceNormal).lerp(worldUp, flightBlend)
      .addScaledVector(forward, -pitch * pilotTrim)
      .addScaledVector(right, roll * pilotTrim).normalize();
    const pitchCorrection = 14 * forward.dot(attitudeTarget) + 3.8 * right.dot(angularVelocity);
    const rollCorrection = -43 * right.dot(attitudeTarget) + 6.5 * forward.dot(angularVelocity);
    efficiency = 0.3 + 0.7 * MathUtils.smoothstep(alignment, Math.cos(Math.PI / 3), fullEfficiency);
    if (input.hop && clearance < 1.85 && up.y > 0.5) hopTime = 0.22;

    if (clearance > 3.1) airborne = true;
    if (airborne && clearance < 2.55 && landingSpeed > 0) {
      airborne = false;
      if (landingQuality > 0) {
        const absorbedShare = (1 - 0.26 ** 2) * landingQuality;
        const absorbedSpeed = landingSpeed * (1 - Math.sqrt(1 - absorbedShare));
        impulse.copy(surfaceNormal).multiplyScalar(mass * absorbedSpeed);
        body.applyImpulse(impulse, true);
        const absorbedEnergy = 0.5 * mass * landingSpeed ** 2 * absorbedShare;
        recoveredEnergy += absorbedEnergy * recoveryEfficiency + pendingFlareEnergy * landingQuality;
      }
      pendingFlareEnergy = 0;
    }
    const hopping = hopTime > 0;
    const impulseScale = mass * fixedStep;
    const leadTime = 0.13;
    let flareWork = 0;

    for (const [index, local] of liftMounts.entries()) {
      const [x, y, z] = local;
      mount.set(x, y, z).applyQuaternion(rotation).add(position);
      // Start above the pad so a nozzle can still recover when it clips a crest.
      const ray = new RAPIER.Ray({ x: mount.x, y: mount.y + 0.45, z: mount.z }, down);
      const hit = world.castRay(ray, 4.85, false, RAPIER.QueryFilterFlags.ONLY_FIXED);
      let groundSupport = 0;
      let proximity = 0;
      const correction = pitchCorrection * Math.sign(z) + rollCorrection * Math.sign(x);
      if (hit) {
        const gap = hit.timeOfImpact - 0.45;
        const verticalSpeed = velocity.y
          + angularVelocity.z * (mount.x - center.x) - angularVelocity.x * (mount.z - center.z);
        const rise = duneHeight(mount.x + velocity.x * leadTime, mount.z + velocity.z * leadTime)
          - duneHeight(mount.x, mount.z);
        const climbRate = Math.max(-23, Math.min(23, rise / leadTime));
        proximity = Math.max(0, Math.min(1, (4 - gap) / 2));
        groundSupport = gravity / Math.max(0.55, liftDirection.y)
          + 26 * (liftClearance - gap) + 8.4 * (climbRate - verticalSpeed);
      }
      const suspension = proximity * Math.max(0, Math.min(65, groundSupport + correction));
      const airTrim = (1 - proximity) * Math.max(0, Math.min(9, correction));
      const flareSupport = Math.max(0, Math.min(65, approachLift + correction * flare));
      const extraFlare = Math.max(0, flareSupport - suspension - airTrim);
      const acceleration = Math.max(suspension + airTrim, flareSupport) + (hopping ? 36 : 0);
      liftPower[index] = Math.min(1, acceleration / 48);
      const liftImpulse = acceleration * impulseScale / liftMounts.length;
      const measuringFlare = airborne && extraFlare > 0;
      const speedBefore = measuringFlare ? liftDirection.dot(body.velocityAtPoint(mount)) : 0;
      impulse.copy(liftDirection).multiplyScalar(liftImpulse);
      body.applyImpulseAtPoint(impulse, mount, true);
      if (measuringFlare) {
        const speedAfter = liftDirection.dot(body.velocityAtPoint(mount));
        const flareFraction = extraFlare / acceleration;
        // Attribute the last part of the impulse to the flare and measure its work at the nozzle.
        const speedAtFlareStart = MathUtils.lerp(speedAfter, speedBefore, flareFraction);
        flareWork += liftImpulse * flareFraction * (speedAtFlareStart + speedAfter) / 2;
      }
    }
    pendingFlareEnergy += Math.max(0, -flareWork) * flareRecoveryEfficiency;

    // The front and rear pairs combine to strafe or brake sideways and oppose one another for yaw.
    const yawRate = up.dot(angularVelocity);
    const yaw = 2.05 * steer - 0.75 * yawRate;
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
    boostCommand = rampCommand(boostCommand, Number(input.throttle && !input.brake && recoveredEnergy > 0.25));
    let driveImpulse = 0;
    let recoveredImpulse = 0;
    if (brake > 0 || throttle > 0 || boostCommand > 0) {
      mount.set(...driveMount).applyQuaternion(rotation).add(position);
      const forwardImpulse = maxDriveImpulse * MathUtils.clamp(1 - forward.dot(velocity) / 59, 0, 1) * efficiency;
      driveImpulse = forwardImpulse * throttle * (1 - brake);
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

      if (boostCommand > 0 && recoveredEnergy > 0.25) {
        const nozzleSpeed = forward.dot(body.velocityAtPoint(mount));
        if (nozzleSpeed >= 0) {
          // Each recovered joule unlocks extra drive energy from the board's battery.
          const energyBudget = Math.min(recoveredEnergy * landingBoostMultiplier, maximumBoostPower * fixedStep * boostCommand);
          // Solve E = J·v + ½·J²/m for the extra drive impulse J.
          const energyLimitedImpulse = 2 * energyBudget
            / (nozzleSpeed + Math.sqrt(nozzleSpeed ** 2 + 2 * driveInverseMass * energyBudget));
          recoveredImpulse = Math.min(energyLimitedImpulse, maximumBoostForce * fixedStep * boostCommand);
          body.applyImpulseAtPoint(impulse.copy(forward).multiplyScalar(recoveredImpulse), mount, true);
          const energySpent = recoveredImpulse * (nozzleSpeed + 0.5 * driveInverseMass * recoveredImpulse);
          recoveredEnergy -= energySpent / landingBoostMultiplier;
          if (recoveredEnergy < 0.25) recoveredEnergy = 0;
        }
      }
    }
    drivePower = MathUtils.clamp((driveImpulse + recoveredImpulse) / maxDriveImpulse, -1, 1);
    boosting = recoveredImpulse > 0;

    const drag = 0.19;
    const crossflow = 0.36 * (velocity.x * right.x + velocity.z * right.z);
    body.applyImpulse({
      x: (-velocity.x * drag - right.x * crossflow) * impulseScale,
      y: -velocity.y * 0.08 * impulseScale,
      z: (-velocity.z * drag - right.z * crossflow) * impulseScale,
    }, true);
    world.step();
    hopTime = Math.max(0, hopTime - fixedStep);

    const next = body.translation();
    distance += Math.hypot(next.x - position.x, next.z - position.z);
    overturnedTime = up.y < 0.05 ? overturnedTime + fixedStep : 0;
    const respawned = overturnedTime > 0.7 || next.y < groundHeight(next.x, next.z) - 8;
    if (respawned) reset();
    return respawned;
  }

  function read() {
    const position = body.translation();
    const velocity = body.linvel();
    return {
      position,
      rotation: body.rotation(),
      distance,
      speed: Math.hypot(velocity.x, velocity.z),
      clearance: position.y - groundHeight(position.x, position.z),
      liftPower: [...liftPower],
      sidePower: [...sidePower],
      drivePower,
      boosting,
      efficiency,
      recoveredEnergy,
      boostEnergy: recoveredEnergy * landingBoostMultiplier,
      landing: {
        airborne,
        angle: landingAngle,
        quality: landingQuality,
        pitchAdjustment,
        rollAdjustment,
        flareBoostEnergy: pendingFlareEnergy * landingBoostMultiplier,
      },
    };
  }

  return { addTerrain, step, read, reset, dispose: () => world.free() };
}

export type RideState = ReturnType<Awaited<ReturnType<typeof createPhysics>>['read']>;
