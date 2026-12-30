# Undulation agent guide

- Start with [README.md](README.md) for controls, commands, and the source map.
- When changing terrain, keep Three.js geometry, Rapier colliders, and `groundHeight` on the same triangulated surface. Sample shared edges in world coordinates so adjacent tiles agree.
- Keep engine forces and the joule budget in the fixed-step simulation. Render the interpolated rigid-body pose. Remove tile meshes and colliders as they leave their streaming ranges.
- Run `npm run build` before handoff. For ride changes, verify the affected controls, a tile crossing, and reset in the browser or simulation as appropriate.
