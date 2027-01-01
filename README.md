# Sand Dunes

A browser-based 3D hoverboard game with four gimballed jets for drive, steering, and flight. Both maps stream terrain around the rider.

## Run locally

Use Node.js 20.19.x or 22.12+.

```sh
npm ci
npm run dev
```

Open the URL printed by Vite. Run `npm run build` to type-check and bundle into `dist/`. Run `npm run preview` to serve that build locally.

## Publishing

In the GitHub repository, set **Settings → Pages → Source** to **GitHub Actions** and set the custom domain to `dunes.aeonax.com`. Point its DNS CNAME at `<github-owner>.github.io` and enable **Enforce HTTPS** when GitHub makes it available. The workflow builds and publishes `dist/` on pushes to `main`. See the [GitHub Pages custom domain guide](https://docs.github.com/en/pages/configuring-a-custom-domain-for-your-github-pages-site/managing-a-custom-domain-for-your-github-pages-site).

After the page loads, it sends a single request containing the page URL to `ping.aeonax.com` on non-loopback hosts.

## Maps

- **Dunes**, the default map, starts in a low basin at the origin. Sunlight glides over wind ripples, and mineral flecks catch the light as the camera moves. A circular emitter marks the basin floor and sends up a beacon visible beyond the terrain draw distance when you have a clear line of sight. The dunes grow taller and broader with straight-line distance from the origin, and the average elevation rises gradually.
- **Tuning slopes** starts on a flat deck facing straight 10°, 20°, and 35° descents, with flat sections between them, a long runout, and a 15° climb. The grid marks 4 m intervals, and the HUD shows the local slope angle.

Open `?map=slopes` on the Vite development server to ride the tuning course. The published game opens on Dunes. Press **R** or use **Reset** to return to spawn.
The HUD shows horizontal speed and boost charge. In the air, the landing guide compares the deck with the slope at the projected touchdown. The projection uses current velocity, gravity, drag, and held forward drive. Open the **Ride guide** to pause and see controls, distance, vertical speed, and the highest and lowest points of the run.

## Controls

| Input | Near the ground | In the air |
| --- | --- | --- |
| W / S | Drive forward or brake and reverse | Pitch nose down or up |
| A / D | Carve left or right | Bank left or right |
| Q / E | Yaw left or right | Yaw left or right |
| Space | Launch using stored lift charge | Hold for powered lift, release to coast |
| Shift + drive, brake, or lift | Boost aligned thrust or brake harder | Boost lift or forward drive carried off a crest when aligned with travel |
| R | Reset to spawn | Reset to spawn |

The arrow keys mirror WASD. On touch, use the arrow buttons and hold **Lift** or **Boost** with another finger. Recover energy in the flare or land a stunt to recharge.

## How the board rides

- Four side-mounted lift jets swivel vertically, fore and aft, and outboard for suspension, drive, braking, and powered flight. Their nozzles and exhaust follow the simulated thrust, with an inward stop to clear the deck. Forward and reverse have the same drive power. Drive is strongest with the deck nearly parallel to the slope. A/D carves more tightly at low speed. Releasing the keys leaves momentum and gravity in charge.
- Holding W over a crest keeps forward thrust on until you release it. Hold Shift to boost that carried drive while it lines up with travel. The upward part of ordinary drive is capped below gravity, so sustained powered lift still uses the reserve. In flight, release and press W/S again to pitch for front or back flips. Hold A/D for barrel rolls. Releasing the keys damps rotation. Landing trim aligns the board during approach. On the ground, releasing a turn slows yaw without steering the board back. The chase camera follows horizontal travel.
- Each gimbal aims along the combined demand for support, propulsion, and attitude. While coasting, diagonal pairs fire equal, opposite pulses for pitch, roll, and yaw once both nozzles are aligned. The pulses rotate the board without changing its linear momentum.
- Powered lift pushes along the board's up axis. Pitch or bank to direct that thrust. Space spends reserve on airflow and positive work, even at low speed. Releasing Space ramps the power down. With an empty reserve the board coasts under gravity.
- Boost draws from the same reserve as Space. Shift reinforces thrust in the direction of travel when the combined drive, brake, and lift input points that way. If the input opposes travel, the boost acts as stronger braking. Boost has lower airflow and conversion losses than lift. A sideways input or Shift alone spends no charge.
- The striped meter previews energy recovered from the braking work of the landing flare. Touching down with the deck parallel to the slope banks the most energy, up to the reserve capacity shown in the HUD. Powered lift draws from the reserve and cannot charge it. Landing recovery returns a fraction of the braking work.
- Complete full flips, barrel rolls, or yaw spins in one jump and land within 35° of parallel to the slope to bank stunt energy. The HUD names each trick and counts repeats. A flip and roll that overlap form a corkscrew, and an overlapping spin forms a twisting flip or twisting roll. The first rotation earns 20 kJ, each successive rotation earns 10 kJ more than the last, and each additional axis adds a 15 kJ bonus.
- To nose spin, lift off, pitch the nose down with **W**, release **W** near vertical, then use **A/D**. A clean **Nose Spin 180** banks half a turn’s charge. Finishing the full circle upgrades it to **Nose Spin 360**.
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
| `src/audio.ts` | Procedural jet, wind, boost, and landing sounds |
| `src/main.ts` | Input, telemetry, and the fixed 60 Hz game loop |

Sound starts with the first ride input. Each nozzle has a spatial sound that brightens when the exhaust points at the chase camera. Wind follows airspeed through climbs, dives, and coasting. Use **Sound** in the top bar to mute or unmute it. The game remembers your choice.

[Rapier JavaScript guide](https://rapier.rs/docs/user_guides/javascript/getting_started_js/) · [Vite guide](https://vite.dev/guide/)
