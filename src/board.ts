import type { Vector3 } from 'three';

// Engine positions are in board space. The nose points along local −Z.
export const inwardExhaustLimit = 0.5;
export const liftMounts = [
  [-0.92, -0.105, -0.99],
  [0.92, -0.105, -0.99],
  [-0.92, -0.105, 0.99],
  [0.92, -0.105, 0.99],
] as const;

export function clearHull(axis: Vector3, side: number) {
  // Thrust points opposite the exhaust. Prevent the bell from pointing into its axle.
  if (axis.x * side <= inwardExhaustLimit) return;
  const length = Math.hypot(axis.y, axis.z);
  const tangent = Math.sqrt(1 - inwardExhaustLimit ** 2);
  if (length < 1e-6) axis.set(side * inwardExhaustLimit, tangent, 0);
  else axis.set(side * inwardExhaustLimit, axis.y * tangent / length, axis.z * tangent / length);
}
