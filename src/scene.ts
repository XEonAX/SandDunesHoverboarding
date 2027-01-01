import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import type { RideState } from './physics';
import { makeSky, valueNoise } from './atmosphere';
import { liftMounts } from './board';
import { createRiderAnimation } from './rider';
import type { Terrain, TerrainTile } from './terrain';
import { createWake, type NozzleEffects } from './wake';

const sunDirection = new THREE.Vector3(-0.45, 0.19, -0.87).normalize();
const turbineRadiusScale = 2 / 3;
const exhaustGeometry = new THREE.CylinderGeometry(0.035 * turbineRadiusScale, 0.19 * turbineRadiusScale, 1, 20, 1, true);
const mouthOffset = 0.235;
const ink = 0x142136, alloy = 0x728395, enamel = 0xfff1cb, ember = 0xf3471c, gold = 0xffaa22;
const metal = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.37, metalness: 0.26 });
const arc = new THREE.MeshBasicMaterial({ color: 0x64f5ef });
const ignitionWhite = new THREE.Color(0xf2fffe);

// Each point gives the radius, axial position and finish of the band leading to it.
// Use flat faces and a single draw call per shell, shared across all four mounts.
function turnedPart(profile: [number, number, number][], radiusScale = 1, segments = 20, sweep = Math.PI * 2) {
  const points = profile.map(([radius, y]) => new THREE.Vector2(radius * radiusScale, y));
  const geometry = new THREE.LatheGeometry(points, segments, 0, sweep).toNonIndexed();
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
  const nozzle: NozzleEffects = {
    position: new THREE.Vector3(),
    direction: new THREE.Vector3(),
    power: 0,
    ground: new THREE.Vector3(),
    groundStrength: 0,
  };

  function update(power: number, powered: boolean, aim: THREE.Vector3, ignition: number) {
    // Rotate around the trunnion, then cant the bell out from the deck.
    engine.rotation.set(Math.atan2(aim.z, aim.y), 0, -Math.asin(THREE.MathUtils.clamp(aim.x, -1, 1)));
    nozzle.power = power;
    exhaust.visible = power > 0.001;
    const plumeLength = 1.05 * power ** 0.42 * ((powered ? 1.4 : 1) + ignition * 0.85);
    exhaust.scale.set(1 + ignition * 0.28, plumeLength, 1 + ignition * 0.28);
    exhaust.position.y = mouthOffset - 0.015 + plumeLength / 2;
    material.uniforms.tint.value.setHex(powered ? 0x50eefa : 0x62fcf3);
    material.uniforms.tint.value.lerp(ignitionWhite, ignition);
    material.uniforms.opacity.value = (0.38 + power * 0.35 + ignition * 0.52)
      * THREE.MathUtils.smoothstep(power, 0.001, 0.04);
    rim.getWorldPosition(nozzle.position);
    nozzle.direction.set(0, 1, 0).transformDirection(engine.matrixWorld);
  }

  return { update, nozzle };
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

  // A buried foundation, recessed induction track and raised lens collar.
  const bronze = 0x95684e, ceramic = 0xa99a86, graphite = 0x364051;
  const casing = [turnedPart([
    [2.68, -0.05, ink], [2.49, 0.052, bronze], [2.45, 0.067, ink],
    [2.05, 0.067, graphite], [2.02, 0.088, alloy], [1.94, 0.088, bronze],
    [1.91, 0.061, ink], [1.6, 0.061, ink], [1.56, 0.115, bronze],
    [1.52, 0.115, ceramic], [1.5, 0.087, ink], [0.76, 0.087, graphite],
    [0.7, 0.14, alloy], [0.58, 0.14, ink], [0.54, 0.18, bronze],
    [0.45, 0.18, enamel], [0.42, 0.125, ink],
  ], 1, 128)];
  const lights: THREE.BufferGeometry[] = [new THREE.LatheGeometry([
    new THREE.Vector2(0.43, 0.13), new THREE.Vector2(0.27, 0.159), new THREE.Vector2(0, 0.16),
  ], 64)];

  // Separate the ceramic shields with ribbed expansion joints. Batch the static
  // parts by finish so the entire emitter only needs two surface draws.
  const pitch = Math.PI / 4;
  for (let i = 0; i < 8; i++) {
    const angle = i * pitch;
    casing.push(turnedPart([
      [2.58, 0.01, ink], [2.44, 0.115, graphite], [2.39, 0.142, alloy],
      [2.31, 0.158, ceramic], [2.13, 0.158, ceramic],
      [2.08, 0.125, bronze], [2.06, 0.067, ink],
    ], 1, 14, pitch - 0.19).rotateY(angle + 0.095));
    casing.push(turnedPart([
      [1.47, 0.087, ink], [1.43, 0.118, alloy], [1.23, 0.118, graphite],
      [1.2, 0.107, bronze], [0.84, 0.107, ink], [0.81, 0.087, alloy],
    ], 1, 14, pitch - 0.035).rotateY(angle + 0.0175));
    for (let rib = -2; rib <= 2; rib++) {
      casing.push(turnedPart([
        [2.45, 0.06, ink], [2.38, 0.115, graphite],
        [2.1, 0.115, rib === 0 ? bronze : alloy], [2.08, 0.06, ink],
      ], 1, 1, 0.02).rotateY(angle + rib * 0.032 - 0.01));
    }
    // Paired dark fasteners on the removable shields.
    for (const edge of [angle + 0.15, angle + pitch - 0.15]) {
      casing.push(turnedPart([
        [0.051, 0.157, ink], [0.041, 0.166, bronze], [0.028, 0.166, graphite], [0, 0.166, ink],
      ], 1, 6).translate(0, 0, 2.24).rotateY(edge));
    }
    lights.push(new THREE.RingGeometry(0.98, 1.09, 1, 1, angle - 0.018, 0.036)
      .rotateX(-Math.PI / 2).translate(0, 0.11, 0));
    lights.push(new THREE.RingGeometry(1.71, 1.785, 16, 1, angle + 0.064, pitch - 0.128)
      .rotateX(-Math.PI / 2).translate(0, 0.077, 0));
  }
  const chassis = new THREE.Mesh(mergeGeometries(casing), metal);
  chassis.receiveShadow = true;
  chassis.castShadow = true;
  const lens = new THREE.Mesh(mergeGeometries(lights), new THREE.MeshBasicMaterial({ color: 0x56938d }));
  const base = new THREE.Group();
  base.scale.set(0.62, 0.58, 0.62);
  base.add(chassis, lens);
  beacon.add(base);

  const lensHeight = 0.16 * base.scale.y;
  const geometry = new LineGeometry().setPositions([0, lensHeight, 0, 0, 18, 0, 0, beamLength, 0]);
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
          `gl_FragColor = vec4( diffuseColor.rgb, alpha * smoothstep( ${lensHeight}, 18.0, beamHeight ) );`);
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
  const nozzles = liftEngines.map(({ nozzle }) => nozzle);
  const hoverWash = { value: nozzles.map(() => new THREE.Vector4()) };

  function projectNozzle(nozzle: NozzleEffects, wash: THREE.Vector4) {
    const { position, direction, ground } = nozzle;
    nozzle.groundStrength = 0;
    wash.z = 0;
    if (nozzle.power < 0.004 || direction.y > -0.12 || position.y - groundHeight(position.x, position.z) > 5) return;

    // March along the visible exhaust, then refine the first crossing of the terrain.
    const maxReach = 4.4;
    let low = 0;
    for (let high = 0.55; high <= maxReach + 0.001; high += 0.55) {
      ground.copy(position).addScaledVector(direction, high);
      if (ground.y > groundHeight(ground.x, ground.z)) {
        low = high;
        continue;
      }
      let hit = high;
      for (let step = 0; step < 4; step++) {
        const mid = (low + hit) / 2;
        ground.copy(position).addScaledVector(direction, mid);
        if (ground.y > groundHeight(ground.x, ground.z)) low = mid;
        else hit = mid;
      }
      ground.copy(position).addScaledVector(direction, hit);
      ground.y = groundHeight(ground.x, ground.z);
      nozzle.groundStrength = nozzle.power * (1 - THREE.MathUtils.smoothstep(hit, 0.9, maxReach))
        * THREE.MathUtils.smoothstep(-direction.y, 0.12, 0.76);
      wash.set(ground.x, ground.z, nozzle.groundStrength, 1 / (0.14 + 0.041 * hit * hit));
      return;
    }
  }

  const terrainMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: tuning ? 0.96 : 0.72 });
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
    float ripple = flow * 7.6 + 2.6 * visualNoise(ground * 0.59) + 0.50 * sin(ground.y * 1.8 + 5.0 * drift);
    float fade = 1.0 - smoothstep(0.75, 2.4, fwidth(ripple));
    float footprint = max(fwidth(ground.x), fwidth(ground.y));
    float sandGrain = (visualNoise(ground * 32.0) - 0.5) * (1.0 - smoothstep(0.012, 0.045, footprint));
    float vane = fade * (sin(ripple) + 0.32 * sin(ripple * 2.0 - 0.5));
    float strata = 0.07 * sin(terrainPoint.y * 0.29 + 3.8 * drift + sin(ground.x * 0.028));
    diffuseColor.rgb *= 1.0 + 0.085 * vane + 0.32 * sandGrain + strata + (drift - 0.5) * 0.24;
  `;
  const sandHighlights = /* glsl */ `
    vec3 eye = normalize(cameraPosition - terrainPoint);
    vec3 dune = inverseTransformDirection(normal, viewMatrix);
    vec3 facet = normalize(dune + vec3(0.46, 0.0, 1.0) * (0.075 * vane + 0.18 * sandGrain));
    float sheen = pow(max(0.0, dot(reflect(-sandSun, facet), eye)), 15.0);
    float rim = pow(1.0 - clamp(dot(dune, eye), 0.0, 1.0), 5.0);
    vec3 skyTint = mix(vec3(0.19, 0.14, 0.35), vec3(0.08, 0.44, 0.53), drift);
    reflectedLight.indirectSpecular += skyTint * rim * 0.55;

    // Each mineral fleck has a fixed tilt. Only its brightness changes with the view.
    vec2 bed = ground * 5.5;
    float seed = visualHash(floor(bed));
    float radius = length(fract(bed) - 0.25 - 0.5 * fract(seed * vec2(19.0, 31.0)));
    float fleck = (1.0 - smoothstep(0.02, 0.16, radius)) * (1.0 - smoothstep(0.022, 0.053, footprint));
    float flash = smoothstep(0.96, 1.0, cos(seed * 6.283 + dot(eye, vec3(7.0, 12.0, 4.0))));
    // Direct diffuse already includes the rider's shadow and sun incidence.
    float sunlight = reflectedLight.directDiffuse.r / max(0.001, diffuseColor.r);
    reflectedLight.directSpecular += sunlight * (
      vec3(1.65, 1.10, 0.63) * sheen +
      vec3(2.4, 3.8, 4.8) * fleck * flash * (1.0 + 2.0 * sheen)
    );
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
        uniform vec4 hoverWash[${nozzles.length}];
        ${valueNoise}
      `)
      .replace('#include <color_fragment>', `
        #include <color_fragment>
        vec2 ground = terrainPoint.xz;
        ${surfaceDetail}
      `)
      .replace('#include <emissivemap_fragment>', `
        #include <emissivemap_fragment>
        float wash = 0.0;
        for (int jet = 0; jet < ${nozzles.length}; jet++) {
          vec4 spot = hoverWash[jet];
          vec2 washDelta = ground - spot.xy;
          wash += exp(-dot(washDelta, washDelta) * spot.w) * spot.z;
        }
        totalEmissiveRadiance += vec3(0.10, 0.47, 0.48) * wash;
      `);
    if (!tuning) {
      shader.uniforms.sandSun = { value: sunDirection };
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform vec3 sandSun;')
        .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>\n${sandHighlights}`);
    }
  };
  const baseColor = new THREE.Color(tuning ? 0x405d73 : 0xe49658);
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
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let cameraHeading: number | undefined;
  let ignition = 0;
  let landingStrength = 0;
  let landingAge = 1;

  function snapCamera() {
    cameraHeading = undefined;
    ignition = landingStrength = 0;
    landingAge = 1;
    wake.reset();
  }

  function igniteBoost(strength: number) {
    ignition = strength;
  }

  function landCombo(ride: RideState, strength: number) {
    landingStrength = strength;
    landingAge = 0;
    wake.landCombo(ride, strength);
  }

  const inverseDeckTilt = new THREE.Quaternion();
  const nozzleAim = new THREE.Vector3();

  function render(ride: RideState, dt: number) {
    visualClock.value += dt;
    const { position: { x, y, z }, rotation, speed, acceleration } = ride;
    const snap = cameraHeading === undefined;
    rig.position.set(x, y, z);
    rig.quaternion.set(rotation.x, rotation.y, rotation.z, rotation.w);
    landingAge += dt;
    const compression = landingStrength * THREE.MathUtils.smoothstep(landingAge, 0, 0.07)
      * (1 - THREE.MathUtils.smoothstep(landingAge, 0.085, 0.34));
    deck.rotation.x = animateRider(ride, dt, snap, compression);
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
      engine.update(power, ride.flightLevel > 0 || ride.boostLevel > 0, nozzleAim, ignition);
      projectNozzle(engine.nozzle, hoverWash.value[index]);
    });
    wake.update(ride, rig.quaternion, nozzles, dt);

    const cameraDistance = 9.2 + speedBlend * 2.8 + (reducedMotion.matches ? 0 : ignition * 1.35);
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
    ignition = THREE.MathUtils.damp(ignition, 0, 11, dt);
  }

  const soundEmitters = {
    jets: nozzles.map(() => ({ position: new THREE.Vector3(), direction: new THREE.Vector3() })),
    carve: { position: new THREE.Vector3(), intensity: 0 },
  };
  function readEmitters() {
    for (const [index, nozzle] of nozzles.entries()) {
      const emitter = soundEmitters.jets[index];
      emitter.position.copy(nozzle.position).applyMatrix4(camera.matrixWorldInverse);
      emitter.direction.copy(nozzle.direction).transformDirection(camera.matrixWorldInverse);
    }
    soundEmitters.carve.intensity = wake.carveEmitter.intensity;
    soundEmitters.carve.position.copy(wake.carveEmitter.position).applyMatrix4(camera.matrixWorldInverse);
    return soundEmitters;
  }
  return { addTerrain, render, snapCamera, readEmitters, igniteBoost, landCombo };
}
