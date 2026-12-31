import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { RideState } from './physics';
import { makeSky, valueNoise } from './atmosphere';
import { driveMount, liftMounts, sideMounts } from './board';
import { createRiderAnimation } from './rider';
import type { Terrain, TerrainTile } from './terrain';
import { createWake } from './wake';

const sunDirection = new THREE.Vector3(-0.45, 0.19, -0.87).normalize();
const graphite = new THREE.MeshStandardMaterial({ color: 0x192634, roughness: 0.67, metalness: 0.18 });
const armor = new THREE.MeshStandardMaterial({ color: 0xf2974e, roughness: 0.33, metalness: 0.30 });
const energy = new THREE.MeshBasicMaterial({ color: 0x64f5ef });
const exhaustGeometry = new THREE.CylinderGeometry(0.035, 0.88, 1, 16, 1, true);
const engineAxis = new THREE.Vector3(0, 1, 0);

function makeEngine(
  rig: THREE.Group, position: readonly [number, number, number],
  exhaustDirection: THREE.Vector3, radius: number, color: number, length: number, clock: { value: number },
) {
  const engine = new THREE.Group();
  engine.position.set(...position);
  engine.quaternion.setFromUnitVectors(engineAxis, exhaustDirection);
  const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius * 0.76, 0.14, 16), graphite);
  engine.add(nozzle);
  const collar = new THREE.Mesh(new THREE.CylinderGeometry(radius * 1.08, radius * 1.04, 0.044, 16), armor);
  collar.position.y = 0.025;
  engine.add(collar);

  const rim = new THREE.Mesh(new THREE.TorusGeometry(radius * 0.85, 0.018, 6, 16), energy);
  rim.rotation.x = Math.PI / 2;
  rim.position.y = 0.07;
  engine.add(rim);

  const material = new THREE.ShaderMaterial({
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
    uniforms: {
      tint: { value: new THREE.Color(color) },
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

  return (power: number, boosted = false) => {
    const strength = Math.abs(power);
    const reversed = power < 0;
    exhaust.visible = strength > 0.001;
    const plumeLength = length * Math.sqrt(strength) * (boosted ? 1.4 : 1);
    exhaust.scale.set(radius, plumeLength, radius);
    exhaust.rotation.z = reversed ? Math.PI : 0;
    exhaust.position.y = (0.075 + plumeLength / 2) * (reversed ? -1 : 1);
    material.uniforms.tint.value.setHex(boosted ? 0x50eefa : color);
    material.uniforms.opacity.value = (0.28 + strength * 0.45) * THREE.MathUtils.smoothstep(strength, 0, 0.12);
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
  const liftEngines = liftMounts.map((mount) => makeEngine(
    deck, mount, new THREE.Vector3(0, -1, 0), 0.13, 0x62fcf3, 1.05, clock,
  ));
  const sideEngines = sideMounts.map(({ position, thrustDirection }) => makeEngine(
    deck, position, new THREE.Vector3(-thrustDirection, 0, 0), 0.085, 0xb0e5ff, 0.68, clock,
  ));
  const driveEngine = makeEngine(deck, driveMount, new THREE.Vector3(0, 0, 1), 0.19, 0xffa76a, 1.95, clock);

  return { rig, deck, animateRider: createRiderAnimation(rider), liftEngines, sideEngines, driveEngine };
}

export async function createScene(viewport: HTMLElement, terrain: Terrain) {
  const { scene: model } = await new GLTFLoader().loadAsync(`${import.meta.env.BASE_URL}models/hoverboard.glb`);
  const visualClock = { value: 0 };
  const { rig, deck, animateRider, liftEngines, sideEngines, driveEngine } = makeRig(model, visualClock);
  const { groundHeight, map } = terrain;
  const tuning = map.id === 'slopes';
  const haze = new THREE.Color(tuning ? 0x98b3c5 : 0xf0ad86);
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(haze, 90, 425);
  const camera = new THREE.PerspectiveCamera(59, 1, 0.25, 800);
  const sky = makeSky(haze, tuning, sunDirection);
  scene.add(sky);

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

    liftEngines.forEach((engine, index) => engine(ride.liftPower[index]));
    sideEngines.forEach((engine, index) => engine(ride.sidePower[index]));
    driveEngine(ride.drivePower, ride.boosting);
    const meanLift = ride.liftPower.reduce((sum, power) => sum + power, 0) / ride.liftPower.length;
    hoverWash.value.set(x, z, (1 - THREE.MathUtils.smoothstep(ride.clearance, 0.9, 3.2)) * meanLift * 0.8);
    wake.update(ride, deckRotation.multiplyQuaternions(rig.quaternion, deck.quaternion), meanLift, dt);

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
    const accelerationFov = ride.boosting ? 18 * THREE.MathUtils.smoothstep(acceleration, 1, 26) : 0;
    const targetFov = 59 + speedBlend * 9 + accelerationFov;
    const fovResponse = targetFov > camera.fov ? 12 : 5;
    camera.fov = THREE.MathUtils.lerp(camera.fov, targetFov, snap ? 1 : 1 - Math.exp(-fovResponse * dt));
    camera.updateProjectionMatrix();

    sky.position.copy(camera.position);
    sun.target.position.set(x, y, z);
    sun.position.copy(sun.target.position).addScaledVector(sunDirection, 34);
    renderer.render(scene, camera);
  }

  return { addTerrain, render, snapCamera };
}
