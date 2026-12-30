# Undulation

A browser-based 3D hoverboard game. Ride across procedural dunes with four lift engines, a rear drive engine, and four side thrusters. The world loads terrain around the rider as you travel, with no course boundary.

## Run locally

Use Node.js 20.19.x or 22.12+.

```sh
npm ci
npm run dev
```

Open the URL printed by Vite. Run `npm run build` to type-check and bundle into `dist/`. Run `npm run preview` to serve that build locally.

## Controls

| Action | Input |
| --- | --- |
| Throttle | W or ↑ |
| Spin | A and D or ← and → |
| Strafe | Q and E |
| Brake | S or ↓ |
| Hop | Space |
| Air trim | I for nose up, K for nose down, J to roll left, L to roll right |
| Reset to spawn | R or the Reset button |

Touch controls appear on touch devices. Hold **Go** to throttle, use the curved arrows to spin, and use the straight arrows to strafe. The landing guide adds pitch and roll controls in the air.

Throttle, brake, spin, strafe, pitch, and roll take 0.2 seconds to ramp up or down.

## How the board rides

- The low-mounted battery keeps the center of mass below the lift engines. The four engines trim pitch and roll and flare before fast landings. On a slope their thrust supports the board while gravity pulls it downhill, even with the throttle released.
- The rear engine delivers its best thrust when the deck is parallel to the terrain. The HUD shows the current thrust efficiency.
- Braking reverses or adjusts the rear engine against forward or backward motion. The side thrusters counter sideways drift.
- The landing guide shows the potential flare charge, the angle to the slope, and which way to trim. Landing parallel awards the full charge. Recovery falls off smoothly as the angle grows. Each recovered joule unlocks 12 joules of battery-assisted boost. Hold throttle to spend it through the rear engine.

## Source map

| File | Responsibility |
| --- | --- |
| `src/terrain.ts` | Procedural dune heights, shared tile geometry, and tile streaming |
| `src/board.ts` | Engine mounts and thrust directions shared by physics and rendering |
| `src/physics.ts` | Rapier rigid body, engine forces, terrain contact, and energy recovery |
| `src/scene.ts` | Three.js chase camera, rider, terrain shading, and sky |
| `src/main.ts` | Input, telemetry, and the fixed 60 Hz game loop |

Audio is deferred. The game runs entirely in the browser.

[Rapier JavaScript guide](https://rapier.rs/docs/user_guides/javascript/getting_started_js/) · [Vite guide](https://vite.dev/guide/)
