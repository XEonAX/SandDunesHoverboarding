// Engine positions are in board space. The nose points along local −Z.
export const liftMounts = [
  [-0.42, -0.23, -0.99],
  [0.42, -0.23, -0.99],
  [-0.42, -0.23, 0.99],
  [0.42, -0.23, 0.99],
] as const;

export const sideMounts = [
  { position: [-0.49, -0.29, -1.04], thrustDirection: 1 },
  { position: [0.49, -0.29, -1.04], thrustDirection: -1 },
  { position: [-0.49, -0.29, 1.04], thrustDirection: 1 },
  { position: [0.49, -0.29, 1.04], thrustDirection: -1 },
] as const;

export const driveMount = [0, -0.29, 1.37] as const;
