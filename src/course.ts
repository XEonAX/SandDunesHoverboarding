export const board = { width: 23, depth: 16, thickness: 0.8 };
export const marbleRadius = 0.53;
export const checkpointRadius = 1.12;

// The camera and movement axes share this angle around the vertical axis.
export const cameraYaw = 0.32;

export const spawn = { x: 0, y: marbleRadius + 0.08, z: 5.1 };

export const checkpoints = [
  { x: -7.7, z: 2.8 },
  { x: -5.8, z: -5.2 },
  { x: 7.4, z: -2.9 },
];

export const obstacles = [
  { x: -3.4, z: 0.5, width: 2.5, depth: 0.75, height: 0.8 },
  { x: 3.2, z: 1.6, width: 0.9, depth: 3.1, height: 0.65 },
  { x: 0.5, z: -4, width: 3.9, depth: 0.9, height: 0.74 },
  { x: 7.7, z: 3.7, width: 2.5, depth: 0.9, height: 0.55 },
];
