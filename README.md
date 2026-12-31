# Undulation

A browser-based 3D hoverboard game with four lift jets for drive and flight and four side thrusters for turning. Both maps stream terrain around the rider.

## Run locally

Use Node.js 20.19.x or 22.12+.

```sh
npm ci
npm run dev
```

Open the URL printed by Vite. Run `npm run build` to type-check and bundle into `dist/`. Run `npm run preview` to serve that build locally.

## Maps

- **Dunes** is the original rolling terrain and the default map.
- **Tuning slopes** starts on a flat deck facing straight 10°, 20°, and 35° descents, with flat sections between them, a long runout, and a 15° climb. The grid marks 4 m intervals, and the HUD shows the local slope angle.

Use the **Map** selector to start a fresh run on either course. The tuning map is also available at `?map=slopes`. Press **R** to return to the selected map's start after a crash or anytime during a ride.
The HUD shows horizontal and vertical speed, current height above ground, and the highest and lowest points of the run.

## Controls

| Input | Near the ground | In the air |
| --- | --- | --- |
| W / S | Lean forward to drive or lean back to brake | Pitch nose down or up |
| A / D | Carve left or right | Bank left or right |
| Space | Launch using stored lift charge | Hold for powered lift, release to coast |
| Shift + W / S | Ready a flip for takeoff | Forward or backward flip |
| Shift + A / D | Ready a roll for takeoff | Left or right barrel roll |
| R | Reset to spawn | Reset to spawn |

The arrow keys mirror WASD. On touch, use the arrow buttons and hold **Trick** or **Lift** with another finger. Ride downhill to build your first charge. A trick starts once there is enough predicted airtime. It completes after you release the keys. An opposite trick input cancels it.

## How the board rides

- Lean vectors the lift jets along the terrain. Drive is strongest with the deck nearly parallel to the slope. Releasing the keys leaves momentum and gravity in charge.
- In flight, hold W/S to pitch continuously or A/D to keep rolling. If you take off holding W or S, release and press it again or press the opposite key to pitch. Releasing the keys damps rotation. Near the surface, the suspension and landing trim take over. The trick controller drives the same jets through a full turn and brakes the rotation. The chase camera follows horizontal travel.
- On approach, the side jets turn the nose toward horizontal travel so the board can touch down pointing the way it is moving.
- Powered lift pushes along the board's up axis. Pitch or bank to direct that thrust. Space spends reserve on airflow and positive work, even at low speed. Releasing Space ramps the power down. With an empty reserve the board coasts under gravity.
- The striped meter previews energy recovered from the braking work of the landing flare. Touching down with the deck parallel to the slope banks the most energy, up to 18 kJ. Powered lift draws from the reserve and cannot charge it. Landing recovery returns a fraction of the braking work.
- The rider leans into acceleration and turns, braces when braking, and tucks during powered lift. These poses follow the board's physical motion.

## Editing the rider and board

Edit `assets/hoverboard.blend` in Blender. Keep the `Board` and `Rider` groups around the board origin, with the nose pointing along Blender's +Y axis. Export the updated game model from the repository root.

```sh
blender --background assets/hoverboard.blend --python-exit-code 1 --python assets/export_hoverboard.py
```

Save model updates with both the Blender project and the exported `public/models/hoverboard.glb`.

## Source map

| File | Responsibility |
| --- | --- |
| `src/maps.ts` | Course elevations and spawn positions |
| `src/terrain.ts` | Shared tile geometry, ground sampling, and tile streaming |
| `src/board.ts` | Engine mounts and thrust directions shared by physics and rendering |
| `assets/hoverboard.blend` | Editable rider and hoverboard model |
| `assets/hoverboard.py` | Original Blender model generator |
| `src/physics.ts` | Rapier rigid body, engine forces, terrain contact, and energy recovery |
| `src/scene.ts` | Three.js chase camera, rider, terrain shading, and sky |
| `src/rider.ts` | Rider poses and animation blending |
| `src/main.ts` | Input, telemetry, and the fixed 60 Hz game loop |

Audio is deferred. The game runs entirely in the browser.

[Rapier JavaScript guide](https://rapier.rs/docs/user_guides/javascript/getting_started_js/) · [Vite guide](https://vite.dev/guide/)
