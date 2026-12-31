import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import type { RideState } from './physics';
import { makeSky, valueNoise } from './atmosphere';
import { liftMounts } from './board';
import { createRiderAnimation } from './rider';
import type { Terrain, TerrainTile } from './terrain';
import { createWake } from './wake';

const sunDirection = new THREE.Vector3(-0.45, 0.19, -0.87).normalize();
const turbineRadiusScale = 2 / 3;
const exhaustGeometry = new THREE.CylinderGeometry(0.035 * turbineRadiusScale, 0.19 * turbineRadiusScale, 1, 20, 1, true);
const mouthOffset = 0.235;
const ink = 0x142136, alloy = 0x728395, enamel = 0xfff1cb, ember = 0xf3471c, gold = 0xffaa22;
const metal = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.37, metalness: 0.26 });
const arc = new THREE.MeshBasicMaterial({ color: 0x64f5ef });

// Each point gives the radius, axial position and finish of the band leading to it.
// Use flat faces and a single draw call per shell, shared across all four mounts.
function turnedPart(profile: [number, number, number][], radiusScale = 1) {
  const points = profile.map(([radius, y]) => new THREE.Vector2(radius * radiusScale, y));
  const geometry = new THREE.LatheGeometry(points, 20).toNonIndexed();
  const colors = new Float32Array(geometry.attributes.position.count * 3);
  const color = new THREE.Color();
  for (let face = 0; face < colors.length / 18; face++) {
    color.setHex(profile[1 + face % (profile.length - 1)][2]);
    for (let i = 0; i < 6; i++) color.toArray(colors, face * 18 + i * 3);
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  return geometry;
}

// The bearing slips over the end of the model's trunnion. Distances are relative to the pivot.
const bearingGeometry = turnedPart([
  [0, -0.31, ink], [0.049, -0.31, ink], [0.056, -0.29, alloy], [0.056, -0.24, gold],
  [0.062, -0.22, ink], [0.062, -0.12, alloy], [0, -0.12, ink],
]);
const turbineGeometry = turnedPart([
  // Recessed intake, spinner and armoured shoulder.
  [0, -0.207, ink], [0.052, -0.19, gold], [0.075, -0.157, alloy], [0.143, -0.157, ink],
  [0.16, -0.203, alloy], [0.185, -0.203, enamel], [0.233, -0.163, enamel],
  [0.269, -0.09, ember], [0.269, -0.03, ember], [0.249, -0.01, gold],
  [0.249, 0.047, ink], [0.218, 0.086, alloy], [0.182, 0.098, ink],
  // Heat shield, flared lip and inner throat.
  [0.182, 0.133, ink], [0.225, 0.161, alloy], [0.238, 0.213, ink],
  [0.228, mouthOffset, gold], [0.198, mouthOffset, alloy], [0.138, 0.147, ink],
  [0, 0.147, ink],
], turbineRadiusScale);
const lightGeometry = new THREE.TorusGeometry(0.197 * turbineRadiusScale, 0.011 * turbineRadiusScale, 6, 20);
const intakeGeometry = new THREE.TorusGeometry(0.131 * turbineRadiusScale, 0.01 * turbineRadiusScale, 6, 20);

function makeEngine(
  rig: THREE.Group, position: readonly [number, number, number], clock: { value: number },
) {
  const bearing = new THREE.Mesh(bearingGeometry, metal);
  bearing.position.set(...position);
  bearing.rotation.z = -Math.sign(position[0]) * Math.PI / 2;
  bearing.castShadow = true;
  rig.add(bearing);

  const engine = new THREE.Mesh(turbineGeometry, metal);
  engine.position.set(...position);
  engine.castShadow = true;
  engine.receiveShadow = true;
  const rim = new THREE.Mesh(lightGeometry, arc);
  rim.rotation.x = Math.PI / 2;
  rim.position.y = mouthOffset;
  const intake = new THREE.Mesh(intakeGeometry, arc);
  intake.rotation.x = Math.PI / 2;
  intake.position.y = -0.168;
  engine.add(rim, intake);

  const material = new THREE.ShaderMaterial({
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
    uniforms: {
      tint: { value: new THREE.Color(0x62fcf3) },
      opacity: { value: 0 },
      time: clock,
    },
    vertexShader: /* glsl */ `
      varying vec2 plumeUv;
      void main() {
        plumeUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 plumeUv;
      uniform vec3 tint;
      uniform float opacity;
      uniform float time;
      void main() {
        float lengthwise = plumeUv.y;
        float rings = 0.78 + 0.22 * sin(lengthwise * 31.0 - time * 26.0 + sin(plumeUv.x * 19.0));
        float fade = pow(1.0 - lengthwise, 1.45) * smoothstep(0.0, 0.065, lengthwise);
        vec3 color = mix(tint, vec3(0.88, 0.99, 1.0), pow(1.0 - lengthwise, 3.0) * 0.78);
        gl_FragColor = vec4(color, opacity * fade * rings);
        #include <colorspace_fragment>
      }
    `,
  });
  const exhaust = new THREE.Mesh(exhaustGeometry, material);
  engine.add(exhaust);
  rig.add(engine);

  return (power: number, powered: boolean, aim: THREE.Vector3) => {
    // Rotate around the trunnion, then cant the bell out from the deck.
    engine.rotation.set(Math.atan2(aim.z, aim.y), 0, -Math.asin(THREE.MathUtils.clamp(aim.x, -1, 1)));
    exhaust.visible = power > 0.001;
    const plumeLength = 1.05 * power ** 0.42 * (powered ? 1.4 : 1);
    exhaust.scale.y = plumeLength;
    exhaust.position.y = mouthOffset - 0.015 + plumeLength / 2;
    material.uniforms.tint.value.setHex(powered ? 0x50eefa : 0x62fcf3);
    material.uniforms.opacity.value = (0.38 + power * 0.35) * THREE.MathUtils.smoothstep(power, 0.001, 0.04);
  };
}

function makeRig(model: THREE.Group, clock: { value: number }) {
  const rider = model.getObjectByName('Rider');
  const board = model.getObjectByName('Board');
  if (!rider || !board) throw new Error('Hoverboard model is missing its Rider or Board node.');

  model.traverse((object) => {
    if (object instanceof THREE.Mesh) {
      object.castShadow = true;
      object.receiveShadow = true;
    }
  });

  const rig = new THREE.Group();
  const deck = new THREE.Group();
  rig.add(deck);
  deck.add(model);
  const liftEngines = liftMounts.map((mount) => makeEngine(deck, mount, clock));

  return { rig, deck, animateRider: createRiderAnimation(rider), liftEngines };
}

function makeOriginBeacon(ground: number, beamLength: number) {
  const beacon = new THREE.Group();
  beacon.name = 'Dunes origin beacon';
  beacon.position.y = ground;

  const housing = new THREE.MeshStandardMaterial({ color: ink, roughness: 0.7, metalness: 0.3 });
  const rim = new THREE.MeshStandardMaterial({ color: alloy, roughness: 0.45, metalness: 0.5 });
  const plate = new THREE.Mesh(new THREE.CylinderGeometry(1.9, 2.2, 0.16, 12), housing);
  plate.receiveShadow = true;
  const inset = new THREE.Mesh(new THREE.CylinderGeometry(1.55, 1.7, 0.055, 24), rim);
  inset.position.y = 0.073;
  const ring = new THREE.Mesh(new THREE.RingGeometry(1.39, 1.47, 48), arc);
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.103;
  const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.42, 0.11, 24), arc);
  lens.position.y = 0.108;
  beacon.add(plate, inset, ring, lens);

  const geometry = new LineGeometry().setPositions([0, 0.16, 0, 0, 18, 0, 0, beamLength, 0]);
  const layers = [
    { color: 0x36d9ee, linewidth: 7, opacity: 0.24 },
    { color: 0xb8faff, linewidth: 2, opacity: 0.95 },
  ];
  for (const [index, layer] of layers.entries()) {
    const material = new LineMaterial({ ...layer, transparent: true, depthTest: true, depthWrite: false, fog: false, toneMapped: false });
    material.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying float beamHeight;')
        .replace('#include <fog_vertex>', 'beamHeight = position.y < 0.5 ? instanceStart.y : instanceEnd.y;\n#include <fog_vertex>');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying float beamHeight;')
        .replace('gl_FragColor = vec4( diffuseColor.rgb, alpha );',
          'gl_FragColor = vec4( diffuseColor.rgb, alpha * smoothstep( 0.16, 18.0, beamHeight ) );');
    };
    const beam = new Line2(geometry, material);
    beam.renderOrder = 3 + index;
    beacon.add(beam);
  }
  return beacon;
}

export async function createScene(viewport: HTMLElement, terrain: Terrain) {
  const { scene: model } = await new GLTFLoader().loadAsync(`${import.meta.env.BASE_URL}models/hoverboard.glb`);
  const visualClock = { value: 0 };
  const { rig, deck, animateRider, liftEngines } = makeRig(model, visualClock);
  const { groundHeight, map } = terrain;
  const tuning = map.id === 'slopes';
  const haze = new THREE.Color(tuning ? 0x98b3c5 : 0xf0ad86);
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(haze, 90, 425);
  const camera = new THREE.PerspectiveCamera(59, 1, 0.25, 800);
  const sky = makeSky(haze, tuning, sunDirection);
  scene.add(sky);

  const beaconLength = 4000;
  const originBeacon = tuning ? undefined : makeOriginBeacon(groundHeight(0, 0), beaconLength);
  if (originBeacon) scene.add(originBeacon);

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.65));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  viewport.append(renderer.domElement);

  const fill = new THREE.HemisphereLight(tuning ? 0xd4f0ff : 0xffdfc7, tuning ? 0x64728e : 0x806788, 1.85);
  const sun = new THREE.DirectionalLight(tuning ? 0xe5f6ff : 0xffce98, 3.05);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.radius = 2;
  Object.assign(sun.shadow.camera, { left: -13, right: 13, top: 13, bottom: -13, near: 1, far: 65 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.normalBias = 0.09;
  scene.add(fill, sun, sun.target);

  scene.add(rig);
  const wake = createWake(scene, terrain);

  const hoverWash = { value: new THREE.Vector3() };
  const terrainMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96 });
  const surfaceDetail = tuning ? `
    vec2 cell = ground / 4.0;
    vec2 pixel = max(vec2(0.001), fwidth(cell));
    vec2 edge = abs(fract(cell - 0.5) - 0.5) / pixel;
    float fade = 1.0 - smoothstep(0.2, 0.65, max(pixel.x, pixel.y));
    float grid = (1.0 - smoothstep(0.2, 1.1, min(edge.x, edge.y))) * fade;
    vec2 coarseCell = ground / 16.0;
    vec2 coarseEdge = abs(fract(coarseCell - 0.5) - 0.5) / max(vec2(0.001), fwidth(coarseCell));
    float seams = (1.0 - smoothstep(0.4, 1.6, min(coarseEdge.x, coarseEdge.y))) * fade;
    float laneArea = 1.0 - smoothstep(5.96, 6.03, abs(ground.x));
    float laneDistance = abs(abs(ground.x) - 6.0);
    float lane = (1.0 - smoothstep(0.055, 0.055 + fwidth(ground.x), laneDistance)) * fade;
    float dash = (1.0 - smoothstep(0.055, 0.055 + fwidth(ground.x), abs(ground.x)));
    dash *= (1.0 - smoothstep(0.30, 0.37, abs(fract(ground.y / 8.0) - 0.5))) * fade;
    float crossMarks = (1.0 - smoothstep(0.10, 0.10 + fwidth(ground.y), abs(fract(ground.y / 24.0 - 0.5) - 0.5) * 24.0));
    crossMarks *= (smoothstep(4.55, 4.60, abs(ground.x)) - smoothstep(5.30, 5.35, abs(ground.x))) * fade;
    float grit = (visualNoise(ground * 16.0) - 0.5) * (1.0 - smoothstep(0.025, 0.12, max(fwidth(ground.x), fwidth(ground.y))));
    diffuseColor.rgb *= (1.0 + 0.16 * grid - 0.23 * seams + 0.23 * laneArea + 0.11 * grit);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.14, 0.61, 0.68), 0.66 * lane + 0.45 * dash);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.39, 0.13), crossMarks * 0.72);
  ` : `
    float drift = visualNoise(ground * 0.028);
    float flow = dot(ground, vec2(0.46, 1.0)) + 0.95 * sin(ground.x * 0.33 + drift * 3.0);
    float ripple = flow * 6.2 + 0.50 * sin(ground.y * 1.8 + 5.0 * drift);
    float fade = 1.0 - smoothstep(0.75, 2.4, fwidth(ripple));
    float sandGrain = (visualNoise(ground * 22.0) - 0.5) * (1.0 - smoothstep(0.02, 0.10, max(fwidth(ground.x), fwidth(ground.y))));
    float vane = sin(ripple) * 0.065 + sin(ripple * 2.0 - 0.5) * 0.019;
    float strata = 0.07 * sin(terrainPoint.y * 0.29 + 3.8 * drift + sin(ground.x * 0.028));
    diffuseColor.rgb *= 1.0 + fade * vane + 0.14 * sandGrain + strata + (drift - 0.5) * 0.24;
  `;
  terrainMaterial.onBeforeCompile = (shader) => {
    shader.uniforms.hoverWash = hoverWash;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 terrainPoint;')
      .replace('#include <begin_vertex>', `
        #include <begin_vertex>
        terrainPoint = (modelMatrix * vec4(transformed, 1.0)).xyz;
      `);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `
        #include <common>
        varying vec3 terrainPoint;
        uniform vec3 hoverWash;
        ${valueNoise}
      `)
      .replace('#include <color_fragment>', `
        #include <color_fragment>
        vec2 ground = terrainPoint.xz;
        ${surfaceDetail}
      `)
      .replace('#include <emissivemap_fragment>', `
        #include <emissivemap_fragment>
        vec2 washDelta = terrainPoint.xz - hoverWash.xy;
        float wash = exp(-dot(washDelta, washDelta) * 0.68) * hoverWash.z;
        totalEmissiveRadiance += vec3(0.08, 0.31, 0.33) * wash;
      `);
  };
  const baseColor = new THREE.Color(tuning ? 0x405d73 : 0xc47d58);
  const lowColor = new THREE.Color(tuning ? 0x293d50 : 0x8e4c54);
  const highColor = new THREE.Color(tuning ? 0x5f8190 : 0xedaa72);
  const color = new THREE.Color();
  const normal = new THREE.Vector3();

  function addTerrain(tile: TerrainTile) {
    const normals = new Float32Array(tile.vertices.length);
    const colors = new Float32Array(tile.vertices.length);
    for (let i = 0; i < tile.vertices.length; i += 3) {
      const x = tile.x + tile.vertices[i];
      const y = tile.vertices[i + 1];
      const z = tile.z + tile.vertices[i + 2];
      const dx = map.height(x + 1, z) - map.height(x - 1, z);
      const dz = map.height(x, z + 1) - map.height(x, z - 1);
      normal.set(-dx, 2, -dz).normalize().toArray(normals, i);
      const layers = tuning ? 0 : Math.sin(y * 0.21 + Math.sin(x * 0.031) * 0.55);
      const low = Math.max(0, Math.min(1, (18 - y) / 62));
      const high = Math.max(0, Math.min(1, (y + 13) / 66));
      color.copy(baseColor).lerp(lowColor, low * 0.74).lerp(highColor, high * 0.52);
      color.multiplyScalar(1 + layers * 0.07).toArray(colors, i);
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(tile.vertices, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.setIndex(new THREE.BufferAttribute(tile.indices, 1));
    const mesh = new THREE.Mesh(geometry, terrainMaterial);
    mesh.position.set(tile.x, 0, tile.z);
    mesh.receiveShadow = true;
    scene.add(mesh);
    return () => {
      scene.remove(mesh);
      geometry.dispose();
    };
  }

  function resize() {
    const width = viewport.clientWidth;
    const height = viewport.clientHeight;
    if (!width || !height) return;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
    wake.resize(height * renderer.getPixelRatio());
  }
  new ResizeObserver(resize).observe(viewport);
  resize();

  const cameraGoal = new THREE.Vector3();
  const focus = new THREE.Vector3();
  let cameraHeading: number | undefined;

  function snapCamera() {
    cameraHeading = undefined;
    wake.reset();
  }

  const deckRotation = new THREE.Quaternion();
  const inverseDeckTilt = new THREE.Quaternion();
  const nozzleAim = new THREE.Vector3();

  function render(ride: RideState, dt: number) {
    visualClock.value += dt;
    const { position: { x, y, z }, rotation, speed, acceleration } = ride;
    const snap = cameraHeading === undefined;
    rig.position.set(x, y, z);
    rig.quaternion.set(rotation.x, rotation.y, rotation.z, rotation.w);
    deck.rotation.x = animateRider(ride, dt, snap);
    const { x: moveX, z: moveZ } = ride.horizontalVelocity;
    const followMotion = THREE.MathUtils.smoothstep(Math.hypot(moveX, moveZ), 0.8, 4);
    cameraHeading ??= map.spawn.heading;
    if (followMotion > 0) {
      const turn = Math.atan2(moveX, -moveZ) - cameraHeading;
      const shortestTurn = Math.atan2(Math.sin(turn), Math.cos(turn));
      cameraHeading += shortestTurn * (1 - Math.exp(-5 * followMotion * dt));
    }
    const forwardX = Math.sin(cameraHeading);
    const forwardZ = -Math.cos(cameraHeading);
    const speedBlend = Math.min(speed / 39, 1);

    inverseDeckTilt.copy(deck.quaternion).invert();
    liftEngines.forEach((engine, index) => {
      const { x, y, z, power } = ride.liftJets[index];
      // The plumes point opposite the solved force, even with the cosmetic deck lean.
      nozzleAim.set(-x, -y, -z).normalize().applyQuaternion(inverseDeckTilt);
      engine(power, ride.flightLevel > 0 || ride.boostLevel > 0, nozzleAim);
    });
    const meanLift = ride.liftJets.reduce((sum, jet) => sum + jet.power, 0) / ride.liftJets.length;
    hoverWash.value.set(x, z, (1 - THREE.MathUtils.smoothstep(ride.clearance, 0.9, 3.2)) * meanLift * 0.8);
    wake.update(ride, rig.quaternion, deckRotation.multiplyQuaternions(rig.quaternion, deck.quaternion), meanLift, dt);

    const cameraDistance = 9.2 + speedBlend * 2.8;
    const camX = x - forwardX * cameraDistance;
    const camZ = z - forwardZ * cameraDistance;
    cameraGoal.set(camX, Math.max(y + 3.65, groundHeight(camX, camZ) + 2.2), camZ);
    camera.position.lerp(cameraGoal, snap ? 1 : 1 - Math.exp(-7 * dt));
    camera.position.y = Math.max(camera.position.y, groundHeight(camera.position.x, camera.position.z) + 1.6);

    const lookX = x + forwardX * 13;
    const lookZ = z + forwardZ * 13;
    const lookY = y + Math.min(3.5, Math.max(-3.8, (map.height(lookX, lookZ) - y) * 0.37));
    focus.set(lookX, THREE.MathUtils.lerp(focus.y, lookY, snap ? 1 : 1 - Math.exp(-11 * dt)), lookZ);
    camera.lookAt(focus);
    const accelerationFov = Math.max(13 * ride.flightLevel, 18 * ride.boostLevel)
      * THREE.MathUtils.smoothstep(acceleration, 0, 13);
    const targetFov = 59 + speedBlend * 9 + accelerationFov;
    const fovResponse = targetFov > camera.fov ? 12 : 5;
    camera.fov = THREE.MathUtils.lerp(camera.fov, targetFov, snap ? 1 : 1 - Math.exp(-fovResponse * dt));
    if (originBeacon) {
      camera.far = Math.max(800, camera.position.distanceTo(originBeacon.position) + beaconLength + 1);
    }
    camera.updateProjectionMatrix();

    sky.position.copy(camera.position);
    sun.target.position.set(x, y, z);
    sun.position.copy(sun.target.position).addScaledVector(sunDirection, 34);
    renderer.render(scene, camera);
  }

  return { addTerrain, render, snapCamera };
}
