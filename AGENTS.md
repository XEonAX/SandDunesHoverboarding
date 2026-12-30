# Undulation agent guide

- Start with [README.md](README.md) for controls, commands, and the source map.
- When adding course geometry, define dimensions in `src/course.ts` so Rapier colliders and Three.js meshes share the same layout.
- When changing movement or collision behavior, keep gameplay updates in the fixed-step simulation. Read body transforms in the renderer.
- Run `npm run build` before handoff. For gameplay changes, launch the browser and exercise the changed controls or objective. Include fall recovery and reset when changing simulation state.
