export const tileSize = 160;
const segments = 40;
const spacing = tileSize / segments;
const stride = segments + 1;

// Wavelengths and directions overlap to keep the dunes continuous across tiles.
export function duneHeight(x: number, z: number) {
  const longWaves = 19 * Math.cos(0.013 * z - 0.008 * x + 0.55 * Math.sin(0.009 * x));
  const dunes = 12 * Math.sin(0.032 * z + 0.014 * x + 0.95 * Math.sin(0.013 * x));
  const crossDunes = 7 * Math.sin(0.041 * x - 0.023 * z) + 5 * Math.sin(0.058 * z - 0.014 * x + 0.8);
  const ripples = 1.1 * Math.sin(0.11 * x + 0.11 * z);
  return longWaves + dunes + crossDunes + ripples;
}

// Interpolate the same two triangles used by each rendered and simulated cell.
export function groundHeight(x: number, z: number) {
  const west = Math.floor(x / spacing) * spacing;
  const north = Math.floor(z / spacing) * spacing;
  const u = (x - west) / spacing;
  const v = (z - north) / spacing;
  const a = duneHeight(west, north);
  const b = duneHeight(west + spacing, north);
  const c = duneHeight(west, north + spacing);
  if (u + v <= 1) return a + (b - a) * u + (c - a) * v;
  const d = duneHeight(west + spacing, north + spacing);
  return d + (c - d) * (1 - u) + (b - d) * (1 - v);
}

const indices = new Uint32Array(segments * segments * 6);
for (let row = 0; row < segments; row++) {
  for (let col = 0; col < segments; col++) {
    const a = row * stride + col;
    indices.set([a, a + stride, a + 1, a + 1, a + stride, a + stride + 1], (row * segments + col) * 6);
  }
}

export function makeTerrainTile(tileX: number, tileZ: number) {
  const x = tileX * tileSize;
  const z = tileZ * tileSize;
  const vertices = new Float32Array(stride * stride * 3);
  for (let row = 0; row < stride; row++) {
    for (let col = 0; col < stride; col++) {
      const localX = col * spacing;
      const localZ = row * spacing;
      const i = (row * stride + col) * 3;
      vertices[i] = localX;
      vertices[i + 1] = duneHeight(x + localX, z + localZ);
      vertices[i + 2] = localZ;
    }
  }
  return { x, z, vertices, indices };
}

export type TerrainTile = ReturnType<typeof makeTerrainTile>;

export function createTileStream(attach: (tile: TerrainTile, nearby: boolean) => {
  setNearby: (nearby: boolean) => void;
  remove: () => void;
}) {
  const tiles = new Map<string, { setNearby: (nearby: boolean) => void; remove: () => void }>();
  let previousX = Infinity;
  let previousZ = Infinity;
  const visibleRadius = 3;
  const physicsRadius = 1;

  return function update(x: number, z: number) {
    const tileX = Math.floor(x / tileSize);
    const tileZ = Math.floor(z / tileSize);
    if (tileX === previousX && tileZ === previousZ) return;
    previousX = tileX;
    previousZ = tileZ;

    const visible = new Set<string>();
    for (let dz = -visibleRadius; dz <= visibleRadius; dz++) {
      for (let dx = -visibleRadius; dx <= visibleRadius; dx++) {
        const col = tileX + dx;
        const row = tileZ + dz;
        const key = `${col},${row}`;
        const nearby = Math.abs(dx) <= physicsRadius && Math.abs(dz) <= physicsRadius;
        const tile = tiles.get(key);
        if (tile) tile.setNearby(nearby);
        else tiles.set(key, attach(makeTerrainTile(col, row), nearby));
        visible.add(key);
      }
    }
    for (const [key, tile] of tiles) {
      if (visible.has(key)) continue;
      tile.remove();
      tiles.delete(key);
    }
  };
}
