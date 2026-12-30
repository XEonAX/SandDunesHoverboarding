import RAPIER from '@dimforge/rapier3d-compat';
import { board, cameraYaw, checkpointRadius, checkpoints, marbleRadius, obstacles, spawn } from './course';

export const fixedStep = 1 / 60;

export type RollInput = { horizontal: number; vertical: number; brake: boolean };

export async function createPhysics() {
  await RAPIER.init();

  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = fixedStep;

  world.createCollider(
    RAPIER.ColliderDesc.cuboid(board.width / 2, board.thickness / 2, board.depth / 2)
      .setTranslation(0, -board.thickness / 2, 0)
      .setFriction(0.85),
  );

  for (const { x, z, width, depth, height } of obstacles) {
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(width / 2, height / 2, depth / 2)
        .setTranslation(x, height / 2, z)
        .setRestitution(0.32),
    );
  }

  const sensors = checkpoints.map(({ x, z }) =>
    world.createCollider(
      RAPIER.ColliderDesc.cylinder(0.24, checkpointRadius - marbleRadius / 2)
        .setTranslation(x, 0.25, z)
        .setSensor(true),
    ),
  );

  const marble = world.createRigidBody(
    RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(spawn.x, spawn.y, spawn.z)
      .setCcdEnabled(true)
      .setCanSleep(false)
      .setAngularDamping(0.3),
  );
  const marbleCollider = world.createCollider(
    RAPIER.ColliderDesc.ball(marbleRadius).setFriction(0.85).setRestitution(0.24),
    marble,
  );
  const visited = new Set<number>();

  const cos = Math.cos(cameraYaw);
  const sin = Math.sin(cameraYaw);

  function respawn() {
    marble.setTranslation(spawn, true);
    marble.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
    marble.setLinvel({ x: 0, y: 0, z: 0 }, true);
    marble.setAngvel({ x: 0, y: 0, z: 0 }, true);
  }

  function reset() {
    visited.clear();
    respawn();
  }

  function step({ horizontal, vertical, brake }: RollInput) {
    const length = Math.max(1, Math.hypot(horizontal, vertical));
    const impulse = (brake ? 2 : 15) * marble.mass() * fixedStep / length;
    marble.setLinearDamping(brake ? 7 : 1.25);
    marble.setAngularDamping(brake ? 7 : 0.3);
    if (marble.translation().y > 0) {
      marble.applyImpulse({
        x: (horizontal * cos + vertical * sin) * impulse,
        y: 0,
        z: (vertical * cos - horizontal * sin) * impulse,
      }, true);
    }

    world.step();
    if (marble.translation().y < -4) {
      respawn();
      return;
    }

    for (const [index, sensor] of sensors.entries()) {
      if (world.intersectionPair(sensor, marbleCollider)) visited.add(index);
    }
  }

  return { marble, visited, step, reset, dispose: () => world.free() };
}
