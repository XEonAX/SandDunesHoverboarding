# Undulation

A browser-based 3D hoverboard game with four lift engines, a rear drive engine, and four side thrusters. Both maps stream terrain around the rider.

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

| Action | Input |
| --- | --- |
| Throttle | W or ↑ |
| Spin | A and D or ← and → |
| Strafe | Q and E |
| Reverse | S or ↓ |
| Brake | X |
| Fire stored boost | Hold Shift |
| Lift | Hold Space |
| Trim | I for nose down, K for nose up, J to roll left, L to roll right |
| Reset to spawn | R |

WASD and QE cover basic riding. Automatic trim eases off high in the air and returns on approach. IJKL gives you optional pitch and roll corrections, including at hover height.
Use the HUD’s **Auto trim** switch to toggle automatic attitude and heading correction. Manual trim and lift remain available. The setting is saved between rides.
With **Auto trim** off, hold **I/K** for continuous pitch loops or **J/L** for barrel rolls. At 6.5 m of clearance the controls reach full rotation authority. They blend back to hover trim starting at 3.2 m.

Hold **Space** or the touch **Lift** button for extra lift at any height. Each nozzle pushes harder close to the surface and quickly tapers to weaker thrust that slows a fall. Releasing the control ramps the engines back toward automatic hover power.

On touch devices, hold **Go** to throttle, use the curved arrows to spin, and use the straight arrows to strafe.
Banking vectors lift sideways. Pitching nose-down pushes forward, and pitching nose-up pushes backward.

Throttle, reverse, brake, spin, strafe, pitch, and roll take 0.2 seconds to ramp up or down. Automatic lift builds faster than it fades. The board rocks gently at idle and holds its hover point on flat ground once it slows.

## How the board rides

- The low-mounted battery keeps the center of mass below the lift engines. The four engines trim pitch and roll and begin the landing flare based on closing speed and distance. They slow the descent through thrust and keep supporting the board as it settles to hover height. On a slope gravity pulls the board downhill with the throttle released.
- The rear engine delivers its best thrust when the deck is parallel to the terrain. The HUD shows the current thrust efficiency.
- Reverse drives the rear engine backward. Braking uses the rear and side thrusters against motion, vectors available lift into the slowdown, and adds aerodynamic drag at speed.
- The boost meter fills with striped charge as the lift engines do braking work. On touchdown, the amount earned becomes solid stored charge. The landing guide shows the slope angle, recovery percentage, and which way to trim. Each recovered joule unlocks 12 joules of battery-assisted boost, up to 1 MJ stored. Hold **Shift** or **Boost** to use it. Boost ramps up in 0.2 seconds and tapers as the reserve runs low. Releasing the control saves the remaining charge.
- Boost thrust acts through the center of mass. High in a boosted flight, the board coasts in its current attitude until a descent calls for landing trim. The chase camera widens with speed and adds a stronger FOV increase based on acceleration during boost.
- The chase camera follows horizontal travel through flips and slides. At low speed it holds its last heading.
- The rider shifts weight toward the nose under acceleration, braces over the tail under braking, and leans into turns and strafes. During boost the rider drops into a low sprint tuck with both arms swept back. The deck pitches slightly in the rendered pose.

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
