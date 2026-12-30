# Undulation

A browser-based 3D marble game and starter repository. Roll through all three checkpoints on a floating platform. Falling off returns the marble to spawn and preserves checkpoint progress. Reset starts a fresh run.

## Run locally

Use Node.js 20.19+ or 22.12+.

```sh
npm ci
npm run dev
```

Open the URL printed by Vite. Run `npm run build` to type-check and bundle into `dist/`. Run `npm run preview` to serve that build locally.

## Controls

| Action | Input |
| --- | --- |
| Roll | WASD or arrow keys |
| Brake | Space |
| Reset | R or the Reset button |

Touch devices can use the on-screen arrows and Brake button.

## Source map

| File | Responsibility |
| --- | --- |
| `src/course.ts` | Shared geometry, spawn, and checkpoint positions |
| `src/physics.ts` | Rapier rigid bodies, collision geometry, checkpoint sensors, and run state |
| `src/scene.ts` | Three.js camera, lights, platform, and marble rendering |
| `src/main.ts` | Input, HUD, and the fixed 60 Hz game loop |

Audio is deferred. The game runs entirely in the browser.

[Rapier JavaScript guide](https://rapier.rs/docs/user_guides/javascript/getting_started_js/) · [Vite guide](https://vite.dev/guide/)
