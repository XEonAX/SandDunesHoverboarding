import type { TerrainMap } from './maps';

export const tileSize = 160;
const segments = 40;
const spacing = tileSize / segments;
const stride = segments + 1;

const indices = new Uint32Array(segments * segments * 6);
for (let row = 0; row < segments; row++) {
  for (let col = 0; col < segments; col++) {
    const a = row * stride + col;
    indices.set([a, a + stride, a + 1, a + 1, a + stride, a + stride + 1], (row * segments + col) * 6);
  }
}

export function createTerrain(map: TerrainMap) {
  // Interpolate the same two triangles used by each rendered and simulated cell.
  function groundHeight(x: number, z: number) {
    const west = Math.floor(x / spacing) * spacing;
    const north = Math.floor(z / spacing) * spacing;
    const u = (x - west) / spacing;
    const v = (z - north) / spacing;
    const a = map.height(west, north);
    const b = map.height(west + spacing, north);
    const c = map.height(west, north + spacing);
    if (u + v <= 1) return a + (b - a) * u + (c - a) * v;
    const d = map.height(west + spacing, north + spacing);
    return d + (c - d) * (1 - u) + (b - d) * (1 - v);
  }

  function makeTile(tileX: number, tileZ: number) {
    const x = tileX * tileSize;
    const z = tileZ * tileSize;
    const vertices = new Float32Array(stride * stride * 3);
    for (let row = 0; row < stride; row++) {
      for (let col = 0; col < stride; col++) {
        const localX = col * spacing;
        const localZ = row * spacing;
        const i = (row * stride + col) * 3;
        vertices[i] = localX;
        vertices[i + 1] = map.height(x + localX, z + localZ);
        vertices[i + 2] = localZ;
      }
    }
    return { x, z, vertices, indices };
  }

  return { map, groundHeight, makeTile };
}

export type Terrain = ReturnType<typeof createTerrain>;
export type TerrainTile = ReturnType<Terrain['makeTile']>;

export function createTileStream(terrain: Terrain, attach: (tile: TerrainTile, nearby: boolean) => {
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
        else tiles.set(key, attach(terrain.makeTile(col, row), nearby));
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
