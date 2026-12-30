import * as THREE from 'three';
import { board, cameraYaw, checkpointRadius, checkpoints, marbleRadius, obstacles, spawn } from './course';

export function createScene(viewport: HTMLElement) {
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
  camera.position.set(Math.sin(cameraYaw) * 26, 21, Math.cos(cameraYaw) * 26);
  camera.lookAt(0, -0.25, 0);

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  viewport.append(renderer.domElement);

  const fill = new THREE.HemisphereLight(0xd9edff, 0x495984, 2.15);
  const sun = new THREE.DirectionalLight(0xffedd1, 3.0);
  sun.position.set(-8, 16, 6);
  sun.castShadow = true;
  Object.assign(sun.shadow.camera, { left: -16, right: 16, top: 14, bottom: -14, near: 0.5, far: 35 });
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.normalBias = 0.035;
  scene.add(fill, sun);

  const slab = new THREE.Mesh(
    new THREE.BoxGeometry(board.width, board.thickness, board.depth),
    new THREE.MeshStandardMaterial({ color: 0x203d52, roughness: 0.86 }),
  );
  slab.position.y = -board.thickness / 2;
  slab.receiveShadow = true;
  scene.add(slab);

  const base = new THREE.Mesh(
    new THREE.BoxGeometry(board.width - 0.36, 0.48, board.depth - 0.36),
    new THREE.MeshStandardMaterial({ color: 0x0c222f, roughness: 0.75 }),
  );
  base.position.y = -board.thickness - 0.24;
  scene.add(base);

  const gridPoints: number[] = [];
  const halfWidth = board.width / 2;
  const halfDepth = board.depth / 2;
  const gridY = 0.012;
  for (let x = -halfWidth + 0.5; x < halfWidth; x += 1) {
    gridPoints.push(x, gridY, -halfDepth, x, gridY, halfDepth);
  }
  for (let z = -halfDepth + 1; z < halfDepth; z += 1) {
    gridPoints.push(-halfWidth, gridY, z, halfWidth, gridY, z);
  }
  const grid = new THREE.BufferGeometry();
  grid.setAttribute('position', new THREE.Float32BufferAttribute(gridPoints, 3));
  scene.add(new THREE.LineSegments(grid, new THREE.LineBasicMaterial({
    color: 0x91ccdd,
    transparent: true,
    opacity: 0.21,
  })));

  const border = new THREE.LineLoop(
    new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-halfWidth, gridY, -halfDepth),
      new THREE.Vector3(halfWidth, gridY, -halfDepth),
      new THREE.Vector3(halfWidth, gridY, halfDepth),
      new THREE.Vector3(-halfWidth, gridY, halfDepth),
    ]),
    new THREE.LineBasicMaterial({ color: 0x7bb5cc, transparent: true, opacity: 0.75 }),
  );
  scene.add(border);

  const ledge = new THREE.Mesh(
    new THREE.BoxGeometry(board.width + 0.012, 0.045, board.depth + 0.012),
    new THREE.MeshBasicMaterial({ color: 0x559fba }),
  );
  ledge.position.y = -0.18;
  scene.add(ledge);

  const obstacleMaterial = new THREE.MeshStandardMaterial({ color: 0x6f8294, roughness: 0.65 });
  const obstacleEdgeMaterial = new THREE.LineBasicMaterial({ color: 0xb1c7d1, transparent: true, opacity: 0.55 });
  for (const { x, z, width, depth, height } of obstacles) {
    const geometry = new THREE.BoxGeometry(width, height, depth);
    const block = new THREE.Mesh(geometry, obstacleMaterial);
    block.castShadow = true;
    block.receiveShadow = true;
    block.position.set(x, height / 2, z);
    block.add(new THREE.LineSegments(new THREE.EdgesGeometry(geometry), obstacleEdgeMaterial));
    scene.add(block);
  }

  const ringGeometry = new THREE.TorusGeometry(checkpointRadius, 0.047, 10, 64);
  const diskGeometry = new THREE.CircleGeometry(checkpointRadius - 0.085, 48);
  const glowGeometry = new THREE.RingGeometry(checkpointRadius + 0.09, checkpointRadius + 0.12, 64);
  const checkpointVisuals = checkpoints.map(({ x, z }) => {
    const ring = new THREE.Mesh(ringGeometry, new THREE.MeshBasicMaterial({ color: 0xffc46b }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(x, 0.06, z);

    const disk = new THREE.Mesh(diskGeometry, new THREE.MeshBasicMaterial({
      color: 0xffc46b,
      transparent: true,
      opacity: 0.12,
      depthWrite: false,
    }));
    disk.rotation.x = -Math.PI / 2;
    disk.position.set(x, 0.02, z);

    const glow = new THREE.Mesh(glowGeometry, new THREE.MeshBasicMaterial({
      color: 0xffc46b,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
    }));
    glow.rotation.x = -Math.PI / 2;
    glow.position.set(x, 0.024, z);
    scene.add(ring, disk, glow);
    return { ring, disk, glow };
  });

  const launchPad = new THREE.Mesh(
    new THREE.RingGeometry(0.8, 0.825, 48),
    new THREE.MeshBasicMaterial({ color: 0x7bb5cc }),
  );
  launchPad.rotation.x = -Math.PI / 2;
  launchPad.position.set(spawn.x, 0.018, spawn.z);
  scene.add(launchPad);

  const marble = new THREE.Mesh(
    new THREE.SphereGeometry(marbleRadius, 40, 24),
    new THREE.MeshStandardMaterial({ color: 0xf58b35, roughness: 0.29, metalness: 0.19 }),
  );
  const stripe = new THREE.Mesh(
    new THREE.SphereGeometry(marbleRadius + 0.003, 40, 8, 0, 2 * Math.PI, 1.38, 0.20),
    new THREE.MeshStandardMaterial({ color: 0xffdb86, roughness: 0.27, metalness: 0.1 }),
  );
  stripe.rotation.z = 0.65;
  marble.add(stripe);
  marble.castShadow = true;
  marble.position.set(spawn.x, spawn.y, spawn.z);
  scene.add(marble);

  function resize() {
    const width = viewport.clientWidth;
    const height = viewport.clientHeight;
    if (width === 0 || height === 0) return;

    const aspect = width / height;
    const halfHeight = Math.max(8.2, 14.1 / aspect);
    camera.left = -halfHeight * aspect;
    camera.right = halfHeight * aspect;
    camera.top = halfHeight;
    camera.bottom = -halfHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
  }

  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(viewport);
  resize();

  function render(visited: ReadonlySet<number>, time: number) {
    for (const [index, { ring, disk, glow }] of checkpointVisuals.entries()) {
      const active = visited.has(index);
      const color = active ? 0x69eed1 : 0xffc46b;
      ring.material.color.setHex(color);
      disk.material.color.setHex(color);
      glow.material.color.setHex(color);
      glow.material.opacity = active ? 0.3 : 0.36 + Math.sin(time * 3 + index) * 0.18;
    }
    renderer.render(scene, camera);
  }

  return { marble, render };
}
