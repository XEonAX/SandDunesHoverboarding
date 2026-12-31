import RAPIER from '@dimforge/rapier3d-compat';
import { MathUtils, Quaternion, Vector3 } from 'three';
import { liftMounts, sideMounts } from './board';
import type { Terrain, TerrainTile } from './terrain';

export const fixedStep = 1 / 60;
export const flightCapacity = 18_000;
const gravity = 9.81;
const liftClearance = 0.97;
const hoverHeight = liftClearance - liftMounts[0][1];
const flightAcceleration = 29;
const flightIdlePower = 3500;
const flightEfficiency = 0.85;
const recoveryEfficiency = 0.72;
const fullDriveAlignment = Math.cos(MathUtils.degToRad(8));
const commandStep = fixedStep / 0.2;
const liftRiseBlend = 1 - Math.exp(-fixedStep / 0.045);
const liftFallBlend = 1 - Math.exp(-fixedStep / 0.10);
const fullTurn = 2 * Math.PI;
const airTrimRate = 2.4;
const trickMaxRate = 7.4;
const trickBraking = 26;
const inertia = { x: 73, y: 70, z: 39 };
const worldUp = new Vector3(0, 1, 0);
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

export type RideInput = {
  lean: number;
  steer: number;
  lift: boolean;
  trick: boolean;
};

type TrickAxis = 'pitch' | 'roll';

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
  const forward = new Vector3();
  const right = new Vector3();
  const up = new Vector3();
  const surfaceNormal = new Vector3();
  const forwardTangent = new Vector3();
  const rightTangent = new Vector3();
  const tangentVelocity = new Vector3();
  const drive = new Vector3();
  const mount = new Vector3();
  const impulse = new Vector3();
  const idlePosition = new Vector3(spawn.x, 0, spawn.z);
  const supportOutput = liftMounts.map(() => 0);
  const liftPower = liftMounts.map(() => 0);
  const sidePower = sideMounts.map(() => 0);
  let lean = 0;
  let steer = 0;
  let brake = 0;
  let flightRequest = 0;
  let flightLevel = 0;
  let liftArmed = true;
  let trickUsed = false;
  let trick: { axis: TrickAxis; direction: number; progress: number } | undefined;
  let liftTime = 0;
  let holdingIdleSpot = true;
  let distance = 0;
  let acceleration = 0;
  let forwardAcceleration = 0;
  let airborne = false;
  let takeoffLean = 0;
  let pendingEnergy = 0;
  let storedEnergy = 0;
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
    lean = steer = brake = flightRequest = flightLevel = 0;
    liftArmed = true;
    trickUsed = false;
    trick = undefined;
    liftTime = distance = acceleration = forwardAcceleration = 0;
    airborne = false;
    takeoffLean = 0;
    pendingEnergy = storedEnergy = slopeAngle = landingAngle = 0;
    landingQuality = efficiency = 1;
    pitchAdjustment = rollAdjustment = 0;
    supportOutput.fill(0);
    liftPower.fill(0);
    sidePower.fill(0);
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
    up.copy(worldUp).applyQuaternion(rotation);
    forward.set(0, 0, -1).applyQuaternion(rotation);
    right.set(1, 0, 0).applyQuaternion(rotation);

    const clearance = position.y - groundHeight(position.x, position.z);
    const footprint = 2;
    surfaceNormal.set(
      groundHeight(position.x - footprint, position.z) - groundHeight(position.x + footprint, position.z),
      2 * footprint,
      groundHeight(position.x, position.z - footprint) - groundHeight(position.x, position.z + footprint),
    ).normalize();
    const alignment = up.dot(surfaceNormal);
    const normalSpeed = surfaceNormal.dot(velocity);
    const closingSpeed = Math.max(0, -normalSpeed);
    const distanceToHover = Math.max(0, clearance - hoverHeight) * surfaceNormal.y;
    const groundBlend = 1 - MathUtils.smoothstep(clearance, 1.65, 3.55);
    const driveBlend = groundBlend * MathUtils.smoothstep(alignment, 0.12, 0.76);
    slopeAngle = MathUtils.radToDeg(surfaceNormal.angleTo(worldUp));
    landingAngle = MathUtils.radToDeg(up.angleTo(surfaceNormal));
    landingQuality = MathUtils.smoothstep(alignment, 0, 1);
    pitchAdjustment = MathUtils.radToDeg(Math.atan2(-forward.dot(surfaceNormal), alignment));
    rollAdjustment = MathUtils.radToDeg(Math.atan2(right.dot(surfaceNormal), alignment));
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
    }
    if (airborne && clearance < 2.0 && normalSpeed <= 0) {
      storedEnergy = Math.min(flightCapacity, storedEnergy + pendingEnergy * landingQuality);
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
    const driveLimit = MathUtils.clamp(1 - forwardSpeed / 56, 0, 1);
    brake = Math.max(0, -lean) * driveBlend;
    drive.copy(forwardTangent).multiplyScalar(16 * driveLimit * efficiency * driveBlend * Math.max(0, lean));
    drive.addScaledVector(rightTangent, 6 * driveBlend * steer * MathUtils.smoothstep(speed, 0, 12));
    drive.addScaledVector(tangentVelocity, -brake * Math.min(3.1, 21 / Math.max(tangentVelocity.length(), 0.01)));

    if (!input.lift) liftArmed = true;
    if (storedEnergy <= 0 && input.lift) liftArmed = false;
    const powered = input.lift && liftArmed;
    flightRequest = rampCommand(flightRequest, Number(powered), fixedStep / (powered ? 0.17 : 0.12));
    const flightForce = mass * flightAcceleration * flightRequest;
    // Airflow costs power even at zero airspeed. Debit positive work as well.
    const flightEnergy = fixedStep * (flightIdlePower * flightRequest + flightForce
      * (Math.max(0, up.dot(velocity)) + fixedStep * flightForce / (2 * mass)) / flightEfficiency);
    const paidFraction = flightEnergy > 0 ? Math.min(1, storedEnergy / flightEnergy) : 0;
    flightLevel = flightRequest * paidFraction;
    storedEnergy = Math.max(0, storedEnergy - flightEnergy);
    if (storedEnergy === 0) flightRequest = 0;

    const pilotIdle = lean === 0 && steer === 0 && flightLevel === 0;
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
    const requestedAxis = input.lean !== 0 ? 'pitch' : 'roll';
    const requestedDirection = requestedAxis === 'pitch' ? -Math.sign(input.lean) : Math.sign(input.steer);
    if (!input.trick || requestedDirection === 0) trickUsed = false;
    if (!trick && input.trick && requestedDirection !== 0 && !trickUsed && clearance > 3.2) {
      const normalGravity = gravity * surfaceNormal.y;
      const airtime = (normalSpeed + Math.sqrt(normalSpeed ** 2 + 2 * normalGravity * distanceToHover)) / normalGravity;
      if (airtime > 1.25) {
        trick = { axis: requestedAxis, direction: requestedDirection, progress: 0 };
        trickUsed = true;
      }
    }

    // Surface trim fades into manual control. Neutral input only damps rotation in open air.
    const landingAssist = flare * (1 - Math.max(Math.abs(airPitch), Math.abs(steer))) * 0.75;
    const surfaceAssist = Math.max(groundBlend, landingAssist);
    const groundPitch = -0.15 * Math.max(lean, 0) + 0.10 * Math.max(-lean, 0);
    const groundRoll = -0.27 * steer;
    let pitchTargetRate = 5.8 * surfaceAssist * (groundPitch - forward.dot(surfaceNormal))
      + (1 - surfaceAssist) * airTrimRate * airPitch;
    // Airborne trim commands torque through the rate error at any angle.
    let rollTargetRate = 6.8 * surfaceAssist * (right.dot(surfaceNormal) - groundRoll)
      + (1 - surfaceAssist) * airTrimRate * input.steer;
    if (trick) {
      const rate = trick.axis === 'pitch' ? pitchRate : rollRate;
      trick.progress += rate * trick.direction * fixedStep;
      const remaining = fullTurn - trick.progress;
      const reversed = input.trick && requestedAxis === trick.axis && requestedDirection === -trick.direction;
      if (reversed || (Math.abs(remaining) < 0.085 && Math.abs(rate) < 0.7) || clearance < 2.15) {
        trick = undefined;
      } else {
        // Slow the actual angular motion as it approaches a full turn. Never set the board pose.
        const target = trick.direction * Math.sign(remaining)
          * Math.min(trickMaxRate, Math.sqrt(2 * trickBraking * Math.abs(remaining)), 10 * Math.abs(remaining));
        pitchTargetRate = trick.axis === 'pitch' ? target : 0;
        rollTargetRate = trick.axis === 'roll' ? target : 0;
      }
    }
    const trimGain = trick ? 18 : 10;
    const pitchTorque = inertia.x * MathUtils.clamp(trimGain * (pitchTargetRate - pitchRate), -85, 85);
    const rollTorque = inertia.z * MathUtils.clamp(trimGain * (rollTargetRate - rollRate), -85, 85);
    const pitchJet = -pitchTorque / (mass * Math.abs(liftMounts[0][2]));
    const rollJet = -rollTorque / (mass * Math.abs(liftMounts[0][0]));

    const targetSink = Math.min(1.7 * distanceToHover, Math.sqrt(2 * plannedDeceleration * distanceToHover));
    const approachLift = MathUtils.clamp(gravity * surfaceNormal.y + closingSpeed * 1.7
      + 5.8 * (closingSpeed - targetSink), 0, 65);
    const powerLift = flightAcceleration * flightLevel;
    const liftNoise = 0.038 * liftFluctuation(liftTime * 2.3, 41.7) * (1 - 0.75 * flare);
    let brakingWork = 0;
    for (const [index, local] of liftMounts.entries()) {
      const [mx, my, mz] = local;
      mount.set(mx, my, mz).applyQuaternion(rotation).add(position);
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
      const blend = demand > supportOutput[index] ? liftRiseBlend : liftFallBlend;
      supportOutput[index] = MathUtils.lerp(supportOutput[index], demand, blend);

      const supportingImpulse = supportOutput[index] * jetImpulseScale;
      const recovering = airborne && flightLevel === 0 && closingSpeed > 0.6 && supportingImpulse > 0.001;
      const before = recovering ? surfaceNormal.dot(body.velocityAtPoint(mount)) : 0;
      body.applyImpulseAtPoint(impulse.copy(surfaceNormal).multiplyScalar(supportingImpulse), mount, true);
      if (recovering) {
        const after = surfaceNormal.dot(body.velocityAtPoint(mount));
        brakingWork += supportingImpulse * (before + after) / 2;
      }

      // Attitude is produced by opposing jets, so it cannot provide sustained lift.
      const attitudeJet = pitchJet * Math.sign(mz) + rollJet * Math.sign(mx);
      impulse.copy(drive).addScaledVector(up, powerLift + attitudeJet).multiplyScalar(jetImpulseScale);
      body.applyImpulseAtPoint(impulse, mount, true);
      liftPower[index] = Math.min(1, (supportOutput[index] + powerLift + Math.abs(attitudeJet) + drive.length()) / 48);
    }
    pendingEnergy = Math.min(flightCapacity, pendingEnergy + Math.max(0, -brakingWork) * recoveryEfficiency);

    // The side jets line the nose up with travel on approach. They have little yaw authority on a steep bank.
    const yawRate = up.dot(angularVelocity);
    const carveYaw = -steer * driveBlend * MathUtils.lerp(0.95, 0.65, MathUtils.smoothstep(speed, 4, 40));
    const headingError = Math.atan2(forward.z * velocity.x - forward.x * velocity.z,
      forward.x * velocity.x + forward.z * velocity.z);
    const approachTime = distanceToHover / (closingSpeed + 4);
    const approachYaw = MathUtils.smoothstep(closingSpeed, 0.3, 3)
      * (1 - MathUtils.smoothstep(approachTime, 0.5, 1.65));
    const headingAuthority = MathUtils.smoothstep(up.y, 0.25, 0.85)
      * MathUtils.smoothstep(Math.hypot(forward.x, forward.z), 0.15, 0.6)
      * MathUtils.smoothstep(speed, 1.5, 7);
    const yawAssist = trick ? 0 : Math.max(groundBlend, approachYaw) * headingAuthority
      * (1 - groundBlend * Math.abs(steer));
    const landingYaw = MathUtils.clamp(4.6 * headingError, -3.5, 3.5);
    const yawTarget = MathUtils.lerp(carveYaw, landingYaw, yawAssist);
    const yawTorque = inertia.y * 6 * (yawTarget - yawRate);
    for (const [index, engine] of sideMounts.entries()) {
      const longitudinal = Math.sign(engine.position[2]);
      const thrust = Math.max(0, yawTorque * longitudinal * engine.thrustDirection / (2 * Math.abs(engine.position[2])));
      sidePower[index] = Math.min(1, thrust / 190);
      if (thrust === 0) continue;
      const [mx, my, mz] = engine.position;
      mount.set(mx, my, mz).applyQuaternion(rotation).add(position);
      impulse.copy(right).multiplyScalar(thrust * engine.thrustDirection * fixedStep);
      body.applyImpulseAtPoint(impulse, mount, true);
    }

    const drag = 0.11 + brake * 0.21;
    const crossflow = 0.31 * driveBlend * right.dot(velocity);
    body.applyImpulse({
      x: (-velocity.x * drag - right.x * crossflow) * mass * fixedStep,
      y: -velocity.y * 0.08 * mass * fixedStep,
      z: (-velocity.z * drag - right.z * crossflow) * mass * fixedStep,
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
      controls: { steer, brake },
      clearance: position.y - groundHeight(position.x, position.z),
      liftPower: [...liftPower],
      sidePower: [...sidePower],
      flightLevel,
      flightEnergy: storedEnergy,
      trickAxis: trick?.axis,
      efficiency,
      slopeAngle,
      landing: {
        airborne,
        angle: landingAngle,
        quality: landingQuality,
        pitchAdjustment,
        rollAdjustment,
        pendingEnergy: Math.min(flightCapacity - storedEnergy, pendingEnergy * landingQuality),
      },
    };
  }

  return { addTerrain, step, read, reset, dispose: () => world.free() };
}

export type RideState = ReturnType<Awaited<ReturnType<typeof createPhysics>>['read']>;
