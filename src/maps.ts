import { MathUtils } from 'three';

type Height = (x: number, z: number) => number;

export type TerrainMap = {
  id: 'dunes' | 'slopes';
  spawn: { x: number; z: number; heading: number };
  height: Height;
};

function duneHeight(x: number, z: number) {
  const distanceSq = x * x + z * z;
  const distance = Math.sqrt(distanceSq);
  const growth = distanceSq / (distanceSq + 720 ** 2);
  const basin = 7 * distanceSq / (distanceSq + 65 ** 2);
  const basinBlend = MathUtils.smoothstep(distance, 24, 132);

  // Taller dunes are also broader, so the change in height doesn't turn them into walls.
  const wavelength = 1 + 0.55 * growth;
  x /= wavelength;
  z /= wavelength;
  const longWaves = 19 * Math.cos(0.013 * z - 0.008 * x + 0.55 * Math.sin(0.009 * x));
  const dunes = 12 * Math.sin(0.032 * z + 0.014 * x + 0.95 * Math.sin(0.013 * x));
  const crossDunes = 7 * Math.sin(0.041 * x - 0.023 * z) + 5 * Math.sin(0.058 * z - 0.014 * x + 0.8);
  const ripples = 1.1 * Math.sin(0.11 * x + 0.11 * z);
  const amplitude = MathUtils.lerp(0.72, 1.75, growth);
  const field = 100 * growth + amplitude * (12 + longWaves + dunes + crossDunes + ripples);
  return MathUtils.lerp(basin, field, basinBlend);
}

// The rider starts on a flat apron and rides toward negative Z.
// Place grade changes on the terrain's 4 m sample grid.
const ramps = [
  { start: 0, end: 80, angle: -10 },
  { start: 120, end: 196, angle: -20 },
  { start: 244, end: 296, angle: -35 },
  { start: 396, end: 476, angle: 15 },
].map(({ start, end, angle }) => ({ start, length: end - start, rise: Math.tan(angle * Math.PI / 180) }));

function slopeHeight(_x: number, z: number) {
  const distance = -z;
  let height = 82;
  for (const { start, length, rise } of ramps) {
    height += Math.min(length, Math.max(0, distance - start)) * rise;
  }
  return height;
}

const dunes: TerrainMap = {
  id: 'dunes',
  spawn: { x: 0, z: 0, heading: -0.07 },
  height: duneHeight,
};

const slopes: TerrainMap = {
  id: 'slopes',
  spawn: { x: 0, z: 20, heading: 0 },
  height: slopeHeight,
};

export function selectMap(id: string | null) {
  return id === slopes.id ? slopes : dunes;
}
