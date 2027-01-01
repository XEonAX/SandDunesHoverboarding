import {
  Box3, BufferAttribute, type BufferGeometry, MathUtils, Matrix3, Matrix4,
  Mesh, type Object3D, Quaternion, Vector3,
} from 'three';
import type { RideState } from './physics';

// Offsets are in board space, with the nose along -Z and the rider's right along +X.
const poses = [
  { side: 0, forward: 0.40, crouch: 0.13, twist: 0 },
  { side: 0, forward: -0.33, crouch: 0.15, twist: 0 },
  { side: -0.28, forward: 0.08, crouch: 0.10, twist: 0.24 },
  { side: 0.28, forward: 0.08, crouch: 0.10, twist: -0.24 },
  { tuck: 1 },
  { tuck: 0.5 },
  { tuck: 0.32, landing: true },
];

// The GLB batches by material. Recover each separate piece of the suit so that
// hard edges and the backs of sleeves rotate with the rest of their limb.
function suitPieces(geometry: BufferGeometry, toRider: Matrix4) {
  const position = geometry.attributes.position;
  const points = Array.from({ length: position.count }, (_, i) =>
    new Vector3().fromBufferAttribute(position, i).applyMatrix4(toRider));
  const parent = points.map((_, i) => i);
  function root(i: number): number {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  }
  const shared = new Map<string, number>();
  points.forEach((p, i) => {
    const key = p.toArray().join(',');
    parent[i] = shared.get(key) ?? i;
    shared.set(key, i);
  });
  const index = geometry.index;
  for (let i = 0; i < (index?.count ?? position.count); i += 3) {
    const a = root(index?.getX(i) ?? i);
    parent[root(index?.getX(i + 1) ?? i + 1)] = a;
    parent[root(index?.getX(i + 2) ?? i + 2)] = a;
  }
  const boxes = new Map<number, Box3>();
  points.forEach((p, i) => {
    const id = root(i);
    if (!boxes.has(id)) boxes.set(id, new Box3());
    boxes.get(id)!.expandByPoint(p);
  });
  return parent.map((_, i) => boxes.get(root(i))!);
}

// Joint centers match assets/hoverboard.py, in board space. Interpolate the
// rotations at half travel too so the leading glove swings around the rider.
function tuckPose(amount: number, landing = false) {
  const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
  function pivot(start: Vector3, target: Vector3, rotation: Quaternion) {
    return new Matrix4().makeRotationFromQuaternion(rotation)
      .setPosition(target.clone().sub(start.clone().applyQuaternion(rotation)));
  }
  function aim(start: Vector3, end: Vector3, target: Vector3, direction: Vector3, blend = amount) {
    const rotation = new Quaternion().setFromUnitVectors(end.clone().sub(start).normalize(), direction.normalize());
    return pivot(start, target, new Quaternion().slerp(rotation, blend));
  }
  const hip = v(-0.05, 0.945, -0.04);
  const drop = landing ? v(0, -0.20, 0.04) : v(0, -0.145, 0.025).multiplyScalar(amount);
  const hips = new Matrix4().makeTranslation(drop);
  const chest = pivot(hip, hip.clone().add(drop), new Quaternion().setFromAxisAngle(v(1, 0, 0), -0.62 * amount));
  const neck = v(0, 1.565, -0.185);
  const helmet = pivot(neck, neck.clone().applyMatrix4(chest), new Quaternion().setFromAxisAngle(v(1, 0, 0), -0.12 * amount));

  function arm(shoulder: Vector3, elbow: Vector3, wrist: Vector3, upper: Vector3, lower: Vector3) {
    const sleeve = aim(shoulder, elbow, shoulder.clone().applyMatrix4(chest), upper);
    const glove = aim(elbow, wrist, elbow.clone().applyMatrix4(sleeve), lower);
    return { sleeve, glove };
  }
  const left = arm(v(-0.233, 1.425, -0.271), v(-0.479, 1.262, -0.439), v(-0.586, 1.192, -0.736),
    v(-0.20, -0.060, 0.27), v(-0.11, -0.155, 0.26));
  const right = arm(v(0.226, 1.429, -0.073), v(0.468, 1.242, 0.123), v(0.681, 1.096, -0.018),
    v(0.17, 0.125, 0.29), v(0.11, -0.025, 0.27));
  function leg(joint: Vector3, knee: Vector3, ankle: Vector3, bent: Vector3) {
    // Land with a deep knee bend while the arms stay out for balance.
    const bend = landing ? 1 : amount;
    const thigh = aim(joint, knee, joint.clone().add(drop), bent.clone().sub(joint).sub(drop), bend);
    const shin = aim(ankle, knee, ankle, bent.clone().sub(ankle), bend);
    return { thigh, shin };
  }
  const front = leg(v(-0.158, 0.944, -0.184), v(-0.236, 0.592, -0.509), v(-0.099, 0.272, -0.515),
    landing ? v(-0.380, 0.475, -0.482) : v(-0.347, 0.518, -0.512));
  const rear = leg(v(0.047, 0.947, 0.095), v(0.276, 0.583, 0.275), v(0.112, 0.272, 0.547),
    landing ? v(0.404, 0.493, 0.295) : v(0.35, 0.514, 0.32));
  const boot = new Matrix4();
  return (piece: Box3) => {
    const { x, y, z } = piece.getCenter(new Vector3());
    if (y < 0.34) return boot;
    if (y < 0.9) {
      const leg = z < 0 ? front : rear;
      return y < 0.68 ? leg.shin : leg.thigh;
    }
    if (y > 1.59) return helmet;
    // Shoulder caps sit closer to the centerline than the lower sleeves.
    if (Math.abs(x) > (y > 1.30 ? 0.255 : 0.4)) {
      const arm = x < 0 ? left : right;
      return Math.abs(x) > 0.505 ? arm.glove : arm.sleeve;
    }
    return y < 1.10 ? hips : chest;
  };
}

export function createRiderAnimation(rider: Object3D) {
  rider.updateWorldMatrix(true, true);
  const riderInverse = rider.matrixWorld.clone().invert();
  const meshWeights: number[][] = [];
  const point = new Vector3();
  const posed = new Vector3();
  const original = new Vector3();
  const dx = new Vector3();
  const dy = new Vector3();
  const dz = new Vector3();
  const normal = new Vector3();
  const posedNormal = new Vector3();
  const jacobian = new Matrix3();
  const epsilon = 0.001;

  rider.traverse((object) => {
    if (!(object instanceof Mesh)) return;
    const geometry = object.geometry.clone();
    const { position, normal: normals } = geometry.attributes;
    const toRider = riderInverse.clone().multiply(object.matrixWorld);
    const toMesh = toRider.clone().invert();
    geometry.morphTargetsRelative = true;
    geometry.morphAttributes.position = [];
    geometry.morphAttributes.normal = [];

    const pieces = suitPieces(geometry, toRider);
    for (const pose of poses) {
      const tuck = pose.tuck && tuckPose(pose.tuck, pose.landing);
      const matrices = new Map<Box3, Matrix4>();
      let transform: Matrix4;
      function deform(x: number, y: number, z: number, out: Vector3) {
        out.set(x, y, z).applyMatrix4(toRider);
        if (pose.tuck !== undefined) {
          const cuff = MathUtils.smoothstep(out.y, 0.30, 0.42);
          original.copy(out);
          return out.applyMatrix4(transform).lerp(original, 1 - cuff).applyMatrix4(toMesh);
        }
        // Blend above the boots so the soles and bindings keep their original contact points.
        const weight = MathUtils.smoothstep(out.y, 0.30, 1.55);
        const twist = pose.twist * MathUtils.smoothstep(out.y, 0.78, 1.55);
        const cos = Math.cos(twist);
        const sin = Math.sin(twist);
        return out.set(
          out.x * cos + out.z * sin + pose.side * weight,
          out.y - pose.crouch * weight,
          out.z * cos - out.x * sin - pose.forward * weight,
        ).applyMatrix4(toMesh);
      }

      const offsets = new Float32Array(position.count * 3);
      const normalOffsets = new Float32Array(position.count * 3);
      for (let i = 0; i < position.count; i++) {
        if (tuck) {
          const piece = pieces[i];
          if (!matrices.has(piece)) matrices.set(piece, tuck(piece));
          transform = matrices.get(piece)!;
        }
        point.fromBufferAttribute(position, i);
        const { x, y, z } = point;
        deform(x, y, z, posed);
        dx.subVectors(deform(x + epsilon, y, z, dx), posed);
        dy.subVectors(deform(x, y + epsilon, z, dy), posed);
        dz.subVectors(deform(x, y, z + epsilon, dz), posed);
        jacobian.set(dx.x, dy.x, dz.x, dx.y, dy.y, dz.y, dx.z, dy.z, dz.z).invert().transpose();
        normal.fromBufferAttribute(normals, i);
        posedNormal.copy(normal).applyMatrix3(jacobian).normalize().sub(normal).toArray(normalOffsets, i * 3);
        posed.sub(point).toArray(offsets, i * 3);
      }
      geometry.morphAttributes.position.push(new BufferAttribute(offsets, 3));
      geometry.morphAttributes.normal.push(new BufferAttribute(normalOffsets, 3));
    }

    object.geometry = geometry;
    object.updateMorphTargets();
    meshWeights.push(object.morphTargetInfluences!);
  });

  const weights = new Array<number>(5).fill(0);
  return (ride: RideState, dt: number, snap: boolean, landingCompression = 0) => {
    const { steer, brake } = ride.controls;
    const accelerate = MathUtils.smoothstep(ride.forwardAcceleration, 0.6, 14) * (1 - brake);
    const brace = brake * Math.max(
      0.6 * MathUtils.smoothstep(ride.speed, 0.4, 12),
      MathUtils.smoothstep(-ride.acceleration, 1, 15),
    );
    const turn = steer * MathUtils.lerp(0.45, 1, MathUtils.smoothstep(ride.speed, 1, 20));
    const sprint = MathUtils.smoothstep(Math.max(ride.flightLevel, ride.boostLevel * (1 - brake)), 0, 0.40);
    const lateralWeight = 1 - 0.60 * sprint;
    const targets = [
      accelerate * (1 - sprint), brace * (1 - sprint),
      Math.max(0, -turn) * lateralWeight, Math.max(0, turn) * lateralWeight,
      sprint,
    ];
    for (const [index, target] of targets.entries()) {
      weights[index] = snap ? target : MathUtils.damp(weights[index], target, target > weights[index] ? 11 : 7, dt);
    }
    // Crossfade through the half tuck using the same damped flight weight.
    const middle = 2 * Math.min(weights[4], 1 - weights[4]);
    // Keep the underlying ride pose tracking input through the impact.
    const riding = 1 - landingCompression;
    for (const influences of meshWeights) {
      for (let i = 0; i < 4; i++) influences[i] = weights[i] * riding;
      influences[4] = (weights[4] - middle / 2) * riding;
      influences[5] = middle * riding;
      influences[6] = landingCompression;
    }
    return MathUtils.degToRad(7 * weights[1] - 5 * weights[0] - 7 * weights[4]);
  };
}
