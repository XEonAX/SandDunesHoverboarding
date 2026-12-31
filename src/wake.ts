import * as THREE from 'three';
import { liftMounts } from './board';
import type { RideState } from './physics';
import type { Terrain } from './terrain';

const particleLimit = 144;

export function createWake(scene: THREE.Scene, terrain: Terrain) {
  const positions = new Float32Array(particleLimit * 3);
  const colors = new Float32Array(particleLimit * 3);
  const sizes = new Float32Array(particleLimit);
  const opacity = new Float32Array(particleLimit);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute('particleColor', new THREE.BufferAttribute(colors, 3).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute('particleSize', new THREE.BufferAttribute(sizes, 1).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute('particleOpacity', new THREE.BufferAttribute(opacity, 1).setUsage(THREE.DynamicDrawUsage));
  geometry.setDrawRange(0, 0);

  const viewHeight = { value: 1 };
  const material = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: { viewHeight },
    vertexShader: /* glsl */ `
      attribute vec3 particleColor;
      attribute float particleSize;
      attribute float particleOpacity;
      uniform float viewHeight;
      varying vec3 tint;
      varying float fade;
      void main() {
        vec4 view = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * view;
        gl_PointSize = clamp(viewHeight * particleSize / max(1.0, -view.z), 1.0, 86.0);
        tint = particleColor;
        fade = particleOpacity * (1.0 - smoothstep(25.0, 65.0, -view.z));
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 tint;
      varying float fade;
      void main() {
        vec2 offset = gl_PointCoord * 2.0 - 1.0;
        float rim = 1.0 - dot(offset, offset);
        float alpha = pow(max(rim, 0.0), 2.2) * fade;
        gl_FragColor = vec4(tint, alpha);
        #include <colorspace_fragment>
      }
    `,
  });
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  scene.add(points);

  const grains = Array.from({ length: particleLimit }, () => ({
    position: new THREE.Vector3(),
    velocity: new THREE.Vector3(),
    life: 0,
    remaining: 0,
    size: 0,
    spark: false,
  }));
  const dustColor = new THREE.Color(terrain.map.id === 'slopes' ? 0x9dc4d2 : 0xe2a178);
  const exhaustColor = new THREE.Color(0x78fff1);
  const nozzle = new THREE.Vector3();
  const exhaust = new THREE.Vector3();
  const back = new THREE.Vector3();
  let dustBudget = 0;
  let exhaustBudget = 0;
  let nextGrain = 0;

  function spawn(ride: RideState, rotation: THREE.Quaternion, deckRotation: THREE.Quaternion, spark: boolean) {
    const grain = grains[nextGrain];
    nextGrain = (nextGrain + 1) % particleLimit;
    grain.spark = spark;
    grain.life = grain.remaining = spark ? 0.28 + Math.random() * 0.36 : 0.8 + Math.random() * 1.15;
    grain.size = spark ? 0.025 + Math.random() * 0.065 : 0.20 + Math.random() * 0.42;
    const spreadX = Math.random() - 0.5;
    const spreadZ = Math.random() - 0.5;
    if (spark) {
      const index = nextGrain % liftMounts.length;
      const [mx, my, mz] = liftMounts[index];
      const { x, y, z } = ride.liftJets[index];
      nozzle.set(mx, my, mz).applyQuaternion(deckRotation).add(ride.position);
      exhaust.set(-x, -y, -z).normalize().applyQuaternion(rotation);
      grain.position.copy(nozzle).addScaledVector(exhaust, 0.32 + Math.random() * 0.4);
      grain.position.x += spreadX * 0.24;
      grain.position.y += spreadZ * 0.22;
      grain.velocity.copy(exhaust).multiplyScalar(5 + Math.random() * 3);
      grain.velocity.x += spreadX * 1.3;
      grain.velocity.y += spreadZ * 1.3;
    } else {
      const x = ride.position.x + spreadX * 1.6 + back.x * 0.78;
      const z = ride.position.z + spreadZ * 2.1 + back.z * 0.78;
      grain.position.set(x, terrain.groundHeight(x, z) + 0.14, z);
      grain.velocity.copy(back).multiplyScalar(0.40 + Math.random() * 1.15);
      grain.velocity.x += spreadX * 1.85 + 0.28;
      grain.velocity.z += spreadZ * 1.85;
      grain.velocity.y = 0.11 + Math.random() * 0.58;
    }
  }

  function update(ride: RideState, rotation: THREE.Quaternion, deckRotation: THREE.Quaternion, meanLift: number, dt: number) {
    back.set(-ride.horizontalVelocity.x, 0, -ride.horizontalVelocity.z).normalize();
    const nearGround = 1 - THREE.MathUtils.smoothstep(ride.clearance, 1.2, 3.25);
    dustBudget += dt * nearGround * Math.min(34, 3 + ride.speed * 0.68 + meanLift * 21);
    exhaustBudget += dt * Math.max(ride.flightLevel, ride.boostLevel) * 66;
    while (dustBudget >= 1) {
      spawn(ride, rotation, deckRotation, false);
      dustBudget--;
    }
    while (exhaustBudget >= 1) {
      spawn(ride, rotation, deckRotation, true);
      exhaustBudget--;
    }

    let active = 0;
    for (const grain of grains) {
      if (grain.remaining <= 0) continue;
      grain.remaining -= dt;
      if (grain.remaining <= 0) continue;
      grain.position.addScaledVector(grain.velocity, dt);
      const age = 1 - grain.remaining / grain.life;
      const tint = grain.spark ? exhaustColor : dustColor;
      grain.position.toArray(positions, active * 3);
      tint.toArray(colors, active * 3);
      sizes[active] = grain.size * (1 + age * (grain.spark ? 0.28 : 1.9));
      opacity[active] = grain.spark ? grain.remaining / grain.life * 0.87
        : Math.min(1, age * 9) * (1 - age) ** 2 * 0.34;
      active++;
    }

    geometry.setDrawRange(0, active);
    geometry.attributes.position.needsUpdate = true;
    geometry.attributes.particleColor.needsUpdate = true;
    geometry.attributes.particleSize.needsUpdate = true;
    geometry.attributes.particleOpacity.needsUpdate = true;
  }

  return {
    update,
    resize: (height: number) => { viewHeight.value = height; },
    reset() {
      for (const grain of grains) grain.remaining = 0;
      dustBudget = 0;
      exhaustBudget = 0;
      geometry.setDrawRange(0, 0);
    },
  };
}
