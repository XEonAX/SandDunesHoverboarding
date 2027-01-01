import * as THREE from 'three';
import { liftMounts } from './board';
import type { RideState } from './physics';
import type { Terrain } from './terrain';

const particleLimit = 208;
type ParticleKind = 'dust' | 'exhaust' | 'spray' | 'grain';
export type NozzleEffects = {
  position: THREE.Vector3;
  direction: THREE.Vector3;
  power: number;
  ground: THREE.Vector3;
  groundStrength: number;
};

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
    kind: 'dust' as ParticleKind,
    density: 1,
  }));
  const dustColor = new THREE.Color(terrain.map.id === 'slopes' ? 0x9dc4d2 : 0xe2a178);
  const exhaustColor = new THREE.Color(0x78fff1);
  const sprayColor = new THREE.Color(terrain.map.id === 'slopes' ? 0xa9c5ce : 0xf8cf9e);
  const grainColor = new THREE.Color(terrain.map.id === 'slopes' ? 0xd9f2f1 : 0xffdfab);
  const back = new THREE.Vector3();
  const washBack = new THREE.Vector3();
  const boardForward = new THREE.Vector3();
  const slipSide = new THREE.Vector3();
  const rail = new THREE.Vector3();
  const carveEmitter = { position: new THREE.Vector3(), intensity: 0 };
  const nozzleBudgets = liftMounts.map(() => ({ dust: 0, exhaust: 0 }));
  let sprayBudget = 0;
  let nextGrain = 0;

  function takeGrain() {
    const grain = grains[nextGrain];
    nextGrain = (nextGrain + 1) % particleLimit;
    grain.density = 1;
    return grain;
  }

  function spawnExhaust(nozzle: NozzleEffects) {
    const grain = takeGrain();
    grain.kind = 'exhaust';
    grain.life = grain.remaining = 0.28 + Math.random() * 0.36;
    grain.size = 0.025 + Math.random() * 0.065;
    const spreadX = Math.random() - 0.5;
    const spreadZ = Math.random() - 0.5;
    grain.position.copy(nozzle.position).addScaledVector(nozzle.direction, 0.08 + Math.random() * 0.25);
    grain.position.x += spreadX * 0.14;
    grain.position.z += spreadZ * 0.14;
    grain.velocity.copy(nozzle.direction).multiplyScalar(4 + nozzle.power * 5);
    grain.velocity.x += spreadX * 1.3;
    grain.velocity.z += spreadZ * 1.3;
  }

  function spawnJetDust(nozzle: NozzleEffects) {
    const grain = takeGrain();
    const spreadX = Math.random() - 0.5;
    const spreadZ = Math.random() - 0.5;
    const x = nozzle.ground.x + spreadX * 0.75;
    const z = nozzle.ground.z + spreadZ * 0.75;
    grain.kind = 'dust';
    grain.life = grain.remaining = 0.65 + Math.random() * 0.96;
    grain.size = 0.18 + Math.random() * 0.44;
    grain.density = Math.min(1, nozzle.groundStrength * 4);
    grain.position.set(x, terrain.groundHeight(x, z) + 0.10, z);
    grain.velocity.copy(back).multiplyScalar(0.4 + Math.random() * 1.2);
    grain.velocity.x += nozzle.direction.x + spreadX * 1.6;
    grain.velocity.z += nozzle.direction.z + spreadZ * 1.6;
    grain.velocity.y = 0.14 + Math.random() * 0.56;
  }

  function landCombo(ride: RideState, strength: number) {
    const { x, z } = ride.horizontalVelocity;
    if (ride.speed > 1) washBack.set(-x, 0, -z).normalize();
    else {
      washBack.set(0, 0, 1).applyQuaternion(ride.rotation);
      washBack.y = 0;
      washBack.normalize();
    }
    const count = 4 + Math.round(strength * 17);
    for (const side of [-1, 1]) {
      for (let i = 0; i < count; i++) {
        const grain = takeGrain();
        const across = side * (0.68 + Math.random() * 0.62);
        const aft = (Math.random() - 0.28) * 2.1;
        const px = ride.position.x + washBack.z * across + washBack.x * aft;
        const pz = ride.position.z - washBack.x * across + washBack.z * aft;
        const spread = side * (1.8 + Math.random() * 2.8) * (0.7 + strength);
        grain.kind = 'dust';
        grain.life = grain.remaining = 0.5 + Math.random() * 0.56;
        grain.size = 0.12 + Math.random() * (0.25 + 0.26 * strength);
        grain.density = strength * 1.8;
        grain.position.set(px, terrain.groundHeight(px, pz) + 0.18, pz);
        grain.velocity.copy(washBack).multiplyScalar(1.4 + Math.random() * 2.2);
        grain.velocity.x += washBack.z * spread;
        grain.velocity.z -= washBack.x * spread;
        grain.velocity.y = 0.32 + Math.random() * 0.54;
      }
    }
  }

  function sprayCarve(ride: RideState, rotation: THREE.Quaternion, dt: number) {
    carveEmitter.intensity = 0;
    if (ride.clearance > 4 || ride.speed < 1.6) {
      sprayBudget = 0;
      return;
    }
    boardForward.set(0, 0, -1).applyQuaternion(rotation);
    boardForward.y = 0;
    boardForward.normalize();
    slipSide.set(-boardForward.z, 0, boardForward.x);
    const { x: vx, z: vz } = ride.horizontalVelocity;
    const slip = slipSide.x * vx + slipSide.z * vz;
    const slide = THREE.MathUtils.smoothstep(Math.abs(slip), 0.8, 5.8);
    if (slide === 0) {
      sprayBudget = 0;
      return;
    }

    // The sliding rail sets both the side of the fan and its local clearance on a bank.
    const side = Math.sign(slip);
    slipSide.multiplyScalar(side);
    if (boardForward.x * vx + boardForward.z * vz > 0) boardForward.negate();
    rail.set(side * 0.58, -0.06, 0.42).applyQuaternion(rotation).add(ride.position);
    const ground = terrain.groundHeight(rail.x, rail.z);
    const gap = rail.y - ground;
    const contact = 1 - THREE.MathUtils.smoothstep(gap, 1.25, 2.95);
    if (contact === 0) {
      sprayBudget = 0;
      return;
    }

    const intensity = slide * contact;
    carveEmitter.position.set(rail.x, ground + 0.14, rail.z).addScaledVector(slipSide, 0.4);
    carveEmitter.intensity = intensity;
    sprayBudget += dt * 135 * intensity;
    while (sprayBudget >= 1) {
      sprayBudget--;
      const grain = takeGrain();
      const coarse = Math.random() < 0.36;
      const aft = (Math.random() - 0.25) * 1.25;
      const out = 0.08 + Math.random() * 0.48;
      const x = rail.x + boardForward.x * aft + slipSide.x * out;
      const z = rail.z + boardForward.z * aft + slipSide.z * out;
      grain.kind = coarse ? 'grain' : 'spray';
      grain.life = grain.remaining = coarse ? 0.25 + Math.random() * 0.24 : 0.53 + Math.random() * 0.48;
      grain.size = coarse ? 0.025 + Math.random() * 0.065 : 0.21 + Math.random() * (0.32 + contact * 0.28);
      grain.density = (coarse ? 0.55 + 0.5 * slide : 1.0 + 1.45 * slide) * contact;
      grain.position.set(x, terrain.groundHeight(x, z) + 0.10, z);
      grain.velocity.copy(boardForward).multiplyScalar(1 + Math.random() * (2.8 + Math.min(4.5, ride.speed * 0.16)));
      grain.velocity.addScaledVector(slipSide, (0.55 + Math.random() * 0.85) * Math.min(9, 1 + Math.abs(slip)));
      grain.velocity.y = (0.48 + Math.random() * (coarse ? 2.3 : 1.4)) * (0.55 + intensity * 0.85);
    }
  }

  function update(ride: RideState, rotation: THREE.Quaternion, nozzles: readonly NozzleEffects[], dt: number) {
    back.set(-ride.horizontalVelocity.x, 0, -ride.horizontalVelocity.z).normalize();
    const powered = Math.max(ride.flightLevel, ride.boostLevel);
    for (const [index, nozzle] of nozzles.entries()) {
      const budget = nozzleBudgets[index];
      budget.dust += dt * nozzle.groundStrength * (13 + Math.min(12, ride.speed * 0.38));
      budget.exhaust += dt * nozzle.power * (4 + powered * 25);
      while (budget.dust >= 1) {
        spawnJetDust(nozzle);
        budget.dust--;
      }
      while (budget.exhaust >= 1) {
        spawnExhaust(nozzle);
        budget.exhaust--;
      }
    }
    sprayCarve(ride, rotation, dt);

    let active = 0;
    for (const grain of grains) {
      if (grain.remaining <= 0) continue;
      grain.remaining -= dt;
      if (grain.remaining <= 0) continue;
      const bright = grain.kind === 'grain' || grain.kind === 'exhaust';
      const tint = grain.kind === 'grain' ? grainColor : grain.kind === 'spray' ? sprayColor
        : grain.kind === 'exhaust' ? exhaustColor : dustColor;
      if (grain.kind === 'grain') grain.velocity.y -= 5.5 * dt;
      grain.position.addScaledVector(grain.velocity, dt);
      const age = 1 - grain.remaining / grain.life;
      grain.position.toArray(positions, active * 3);
      tint.toArray(colors, active * 3);
      sizes[active] = grain.size * (1 + age * (bright ? 0.28 : 1.9));
      opacity[active] = bright ? (1 - age) * 0.87 * grain.density
        : Math.min(1, age * 9) * (1 - age) ** 2 * 0.34 * grain.density;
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
    landCombo,
    carveEmitter,
    resize: (height: number) => { viewHeight.value = height; },
    reset() {
      for (const grain of grains) grain.remaining = 0;
      for (const budget of nozzleBudgets) budget.dust = budget.exhaust = 0;
      sprayBudget = 0;
      carveEmitter.intensity = 0;
      geometry.setDrawRange(0, 0);
    },
  };
}
