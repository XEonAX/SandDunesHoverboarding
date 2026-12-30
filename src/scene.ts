import * as THREE from 'three';
import type { RideState } from './physics';
import { driveMount, liftMounts, sideMounts } from './board';
import { duneHeight, groundHeight, type TerrainTile } from './terrain';

const sunDirection = new THREE.Vector3(-0.54, 0.37, -0.75).normalize();
const haze = new THREE.Color(0xe8ae8f);
const graphite = new THREE.MeshStandardMaterial({ color: 0x202837, roughness: 0.74 });
const shell = new THREE.MeshStandardMaterial({ color: 0xffe8c4, roughness: 0.41 });
const amber = new THREE.MeshStandardMaterial({ color: 0xd75d2b, roughness: 0.62 });
const visor = new THREE.MeshStandardMaterial({ color: 0x223747, metalness: 0.35, roughness: 0.26 });
const energy = new THREE.MeshBasicMaterial({ color: 0x64f5ef });
const exhaustGeometry = new THREE.ConeGeometry(0.82, 1, 12);
const engineAxis = new THREE.Vector3(0, 1, 0);

function makeEngine(
  rig: THREE.Group, position: readonly [number, number, number],
  exhaustDirection: THREE.Vector3, radius: number, color: number, length: number,
) {
  const engine = new THREE.Group();
  engine.position.set(...position);
  engine.quaternion.setFromUnitVectors(engineAxis, exhaustDirection);
  const nozzle = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius * 0.76, 0.14, 16), graphite);
  engine.add(nozzle);

  const rim = new THREE.Mesh(new THREE.TorusGeometry(radius * 0.85, 0.018, 6, 16), energy);
  rim.rotation.x = Math.PI / 2;
  rim.position.y = 0.07;
  engine.add(rim);

  const material = new THREE.MeshBasicMaterial({
    color, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const exhaust = new THREE.Mesh(exhaustGeometry, material);
  engine.add(exhaust);
  rig.add(engine);

  return (power: number, boosted = false) => {
    const strength = Math.abs(power);
    const reversed = power < 0;
    exhaust.visible = strength > 0.01;
    const plumeLength = length * Math.sqrt(strength) * (boosted ? 1.4 : 1);
    exhaust.scale.set(radius, plumeLength, radius);
    exhaust.rotation.z = reversed ? Math.PI : 0;
    exhaust.position.y = (0.075 + plumeLength / 2) * (reversed ? -1 : 1);
    material.color.setHex(boosted ? 0x80fff2 : color);
    material.opacity = Math.min(0.82, 0.25 + strength * 0.75);
  };
}

function makeRider() {
  const rig = new THREE.Group();
  const body = new THREE.Group();
  rig.add(body);

  function capsule(radius: number, length: number, material: THREE.Material) {
    const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(radius, length, 4, 12), material);
    mesh.castShadow = true;
    return mesh;
  }

  function limb(from: [number, number, number], to: [number, number, number], radius: number, material: THREE.Material) {
    const start = new THREE.Vector3(...from);
    const end = new THREE.Vector3(...to);
    const direction = end.clone().sub(start);
    const mesh = capsule(radius, Math.max(0.05, direction.length() - radius), material);
    mesh.position.copy(start).lerp(end, 0.5);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction.normalize());
    body.add(mesh);
  }

  const deck = capsule(0.49, 2.08, shell);
  deck.rotation.x = Math.PI / 2;
  deck.scale.z = 0.25;
  rig.add(deck);

  const underside = capsule(0.41, 1.95, graphite);
  underside.rotation.x = Math.PI / 2;
  underside.scale.z = 0.27;
  underside.position.y = -0.14;
  rig.add(underside);

  for (const side of [-1, 1]) {
    const rail = capsule(0.039, 1.73, energy);
    rail.rotation.x = Math.PI / 2;
    rail.position.set(side * 0.414, -0.08, 0.08);
    rig.add(rail);
  }

  const liftEngines = liftMounts.map((mount) => makeEngine(
    rig, mount, new THREE.Vector3(0, -1, 0), 0.13, 0x62fcf3, 0.91,
  ));
  const sideEngines = sideMounts.map(({ position, thrustDirection }) => makeEngine(
    rig, position, new THREE.Vector3(-thrustDirection, 0, 0), 0.085, 0xb0e5ff, 0.61,
  ));
  const driveEngine = makeEngine(rig, driveMount, new THREE.Vector3(0, 0, 1), 0.19, 0xffa76a, 1.65);

  // A low, staggered stance keeps the rider's silhouette legible from behind.
  limb([-0.18, 0.93, -0.16], [-0.22, 0.52, -0.59], 0.135, graphite);
  limb([-0.22, 0.52, -0.59], [-0.16, 0.25, -0.66], 0.115, graphite);
  limb([0.14, 0.93, 0.09], [0.32, 0.53, 0.46], 0.145, graphite);
  limb([0.32, 0.53, 0.46], [0.19, 0.24, 0.64], 0.112, graphite);
  limb([-0.17, 0.2, -0.55], [-0.22, 0.2, -0.78], 0.11, shell);
  limb([0.19, 0.2, 0.75], [0.12, 0.2, 0.53], 0.11, shell);

  const jacket = capsule(0.31, 0.47, amber);
  jacket.scale.set(1, 1, 0.72);
  jacket.rotation.x = -0.22;
  jacket.position.set(0, 1.16, -0.12);
  body.add(jacket);

  const pack = capsule(0.21, 0.24, shell);
  pack.scale.z = 0.44;
  pack.position.set(0.015, 1.23, 0.097);
  pack.rotation.x = -0.22;
  body.add(pack);

  limb([-0.28, 1.39, -0.19], [-0.53, 1.05, -0.39], 0.095, amber);
  limb([-0.53, 1.05, -0.39], [-0.48, 0.98, -0.68], 0.081, shell);
  limb([0.27, 1.38, -0.14], [0.57, 1.08, 0.18], 0.097, amber);
  limb([0.57, 1.08, 0.18], [0.54, 1.01, -0.11], 0.081, shell);

  const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.225, 20, 12), shell);
  helmet.scale.z = 1.12;
  helmet.position.set(0.01, 1.72, -0.22);
  helmet.castShadow = true;
  body.add(helmet);
  const face = new THREE.Mesh(new THREE.SphereGeometry(0.193, 20, 12), visor);
  face.scale.y = 0.65;
  face.position.set(0.015, 1.72, -0.333);
  body.add(face);

  return { rig, body, liftEngines, sideEngines, driveEngine };
}

function makeSky() {
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      horizon: { value: haze },
      zenith: { value: new THREE.Color(0x5d6b97) },
      sunDir: { value: sunDirection },
    },
    vertexShader: `
      varying vec3 direction;
      void main() {
        direction = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec3 direction;
      uniform vec3 horizon;
      uniform vec3 zenith;
      uniform vec3 sunDir;
      void main() {
        vec3 ray = normalize(direction);
        float gradient = smoothstep(-0.05, 0.67, ray.y);
        vec3 color = mix(horizon, zenith, gradient);
        float facing = max(0.0, dot(ray, sunDir));
        color += vec3(0.30, 0.15, 0.075) * pow(facing, 15.0);
        color += vec3(0.62, 0.38, 0.16) * pow(facing, 170.0);
        color = mix(color, vec3(1.0, 0.86, 0.65), smoothstep(0.99925, 0.99956, facing));
        gl_FragColor = vec4(color, 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(680, 28, 16), material);
  sky.renderOrder = -1;
  return sky;
}

export function createScene(viewport: HTMLElement) {
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(haze, 90, 425);
  const camera = new THREE.PerspectiveCamera(59, 1, 0.25, 800);
  const sky = makeSky();
  scene.add(sky);

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.65));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  viewport.append(renderer.domElement);

  const fill = new THREE.HemisphereLight(0xffe4d2, 0x9c869d, 2.05);
  const sun = new THREE.DirectionalLight(0xffd7ae, 2.7);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -13, right: 13, top: 13, bottom: -13, near: 1, far: 65 });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.normalBias = 0.09;
  scene.add(fill, sun, sun.target);

  const { rig, body, liftEngines, sideEngines, driveEngine } = makeRider();
  scene.add(rig);

  const terrainMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96 });
  terrainMaterial.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 terrainPoint;')
      .replace('#include <begin_vertex>', `
        #include <begin_vertex>
        terrainPoint = (modelMatrix * vec4(transformed, 1.0)).xyz;
      `);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 terrainPoint;')
      .replace('#include <color_fragment>', `
        #include <color_fragment>
        vec2 ground = terrainPoint.xz;
        float flow = dot(ground, vec2(0.46, 1.0)) + 0.65 * sin(ground.x * 0.37);
        float ripple = flow * 6.8 + 0.3 * sin(ground.y * 1.8);
        float fade = 1.0 - smoothstep(0.7, 2.8, fwidth(ripple));
        diffuseColor.rgb *= 1.0 + 0.048 * fade * sin(ripple) + 0.025 * sin(flow * 1.3);
      `);
  };
  const sand = new THREE.Color(0xbd795b);
  const redSand = new THREE.Color(0x9b5349);
  const lightSand = new THREE.Color(0xd69669);
  const color = new THREE.Color();
  const normal = new THREE.Vector3();

  function addTerrain(tile: TerrainTile) {
    const normals = new Float32Array(tile.vertices.length);
    const colors = new Float32Array(tile.vertices.length);
    for (let i = 0; i < tile.vertices.length; i += 3) {
      const x = tile.x + tile.vertices[i];
      const y = tile.vertices[i + 1];
      const z = tile.z + tile.vertices[i + 2];
      const dx = duneHeight(x + 1, z) - duneHeight(x - 1, z);
      const dz = duneHeight(x, z + 1) - duneHeight(x, z - 1);
      normal.set(-dx, 2, -dz).normalize().toArray(normals, i);
      const layers = Math.sin(y * 0.21 + Math.sin(x * 0.031) * 0.55);
      const low = Math.max(0, Math.min(1, (18 - y) / 62));
      const high = Math.max(0, Math.min(1, (y + 13) / 66));
      color.copy(sand).lerp(redSand, low * 0.74).lerp(lightSand, high * 0.52);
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
  }
  new ResizeObserver(resize).observe(viewport);
  resize();

  const cameraGoal = new THREE.Vector3();
  const focus = new THREE.Vector3();
  let cameraHeading: number | undefined;

  function snapCamera() {
    cameraHeading = undefined;
  }

  const boardForward = new THREE.Vector3();

  function render(ride: RideState, dt: number) {
    const { position: { x, y, z }, rotation, speed } = ride;
    const snap = cameraHeading === undefined;
    rig.position.set(x, y, z);
    rig.quaternion.set(rotation.x, rotation.y, rotation.z, rotation.w);
    boardForward.set(0, 0, -1).applyQuaternion(rig.quaternion);
    const heading = Math.atan2(boardForward.x, -boardForward.z);
    const previousHeading = cameraHeading ?? heading;
    const turn = Math.atan2(Math.sin(heading - previousHeading), Math.cos(heading - previousHeading));
    cameraHeading = previousHeading + turn * (1 - Math.exp(-5 * dt));
    const forwardX = Math.sin(cameraHeading);
    const forwardZ = -Math.cos(cameraHeading);
    const speedBlend = Math.min(speed / 39, 1);

    body.rotation.x = -speedBlend * 0.16;
    liftEngines.forEach((engine, index) => engine(ride.liftPower[index]));
    sideEngines.forEach((engine, index) => engine(ride.sidePower[index]));
    driveEngine(ride.drivePower, ride.boosting);

    const cameraDistance = 9.2 + speedBlend * 2.8;
    const camX = x - forwardX * cameraDistance;
    const camZ = z - forwardZ * cameraDistance;
    cameraGoal.set(camX, Math.max(y + 3.65, groundHeight(camX, camZ) + 2.2), camZ);
    camera.position.lerp(cameraGoal, snap ? 1 : 1 - Math.exp(-7 * dt));
    camera.position.y = Math.max(camera.position.y, groundHeight(camera.position.x, camera.position.z) + 1.6);

    const lookX = x + forwardX * 13;
    const lookZ = z + forwardZ * 13;
    const lookY = y + Math.min(3.5, Math.max(-3.8, (duneHeight(lookX, lookZ) - y) * 0.37));
    focus.set(lookX, THREE.MathUtils.lerp(focus.y, lookY, snap ? 1 : 1 - Math.exp(-11 * dt)), lookZ);
    camera.lookAt(focus);
    camera.fov = 59 + speedBlend * 9;
    camera.updateProjectionMatrix();

    sky.position.copy(camera.position);
    sun.target.position.set(x, y, z);
    sun.position.copy(sun.target.position).addScaledVector(sunDirection, 34);
    renderer.render(scene, camera);
  }

  return { addTerrain, render, snapCamera };
}
