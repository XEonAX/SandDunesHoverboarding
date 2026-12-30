import './style.css';
import { checkpoints } from './course';
import { createPhysics, fixedStep } from './physics';
import { createScene } from './scene';

const viewport = document.querySelector<HTMLElement>('#viewport')!;
const arena = document.querySelector<HTMLElement>('#arena')!;
const progress = document.querySelector<HTMLElement>('#progress')!;
const objective = document.querySelector<HTMLElement>('#objective-title')!;
const resetButton = document.querySelector<HTMLButtonElement>('#reset')!;

async function start() {
  const physics = await createPhysics();
  let scene: ReturnType<typeof createScene>;
  try {
    scene = createScene(viewport);
  } catch (error) {
    physics.dispose();
    throw error;
  }

  const rollKeys = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space']);
  const keyboard = new Set<string>();
  const pointers = new Map<number, string>();
  const touchButtons = document.querySelectorAll<HTMLButtonElement>('[data-key]');
  let displayedCount = -1;
  let accumulator = 0;
  let previousTime = performance.now();

  function pressed(...keys: string[]) {
    return keys.some((key) => keyboard.has(key) || Array.from(pointers.values()).includes(key));
  }

  function updateHud() {
    const count = physics.visited.size;
    if (displayedCount === count) return;

    displayedCount = count;
    const complete = count === checkpoints.length;
    arena.classList.toggle('complete', complete);
    objective.textContent = complete ? 'Run complete' : 'Roll through all three rings';
    progress.textContent = `${count} / ${checkpoints.length} checkpoints`;
  }

  function reset() {
    physics.reset();
    accumulator = 0;
    updateHud();
  }

  window.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.code === 'KeyR' && !event.repeat) reset();
    if (!rollKeys.has(event.code)) return;
    if (event.code === 'Space' && event.target instanceof HTMLButtonElement) return;
    event.preventDefault();
    keyboard.add(event.code);
  });

  window.addEventListener('keyup', (event) => keyboard.delete(event.code));
  window.addEventListener('blur', () => {
    keyboard.clear();
    pointers.clear();
  });

  for (const button of touchButtons) {
    button.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      button.setPointerCapture(event.pointerId);
      pointers.set(event.pointerId, button.dataset.key!);
    });
    button.addEventListener('lostpointercapture', (event) => pointers.delete(event.pointerId));
  }

  resetButton.addEventListener('click', (event) => {
    reset();
    if (event.detail > 0) resetButton.blur();
  });
  resetButton.disabled = false;
  updateHud();

  function frame(time: number) {
    // Limit catch-up work after a slow frame or a backgrounded tab.
    accumulator += Math.min((time - previousTime) / 1000, 0.1);
    previousTime = time;
    const input = {
      horizontal: Number(pressed('ArrowRight', 'KeyD')) - Number(pressed('ArrowLeft', 'KeyA')),
      vertical: Number(pressed('ArrowDown', 'KeyS')) - Number(pressed('ArrowUp', 'KeyW')),
      brake: pressed('Space'),
    };

    while (accumulator >= fixedStep) {
      physics.step(input);
      accumulator -= fixedStep;
    }

    const { x, y, z } = physics.marble.translation();
    const rotation = physics.marble.rotation();
    scene.marble.position.set(x, y, z);
    scene.marble.quaternion.set(rotation.x, rotation.y, rotation.z, rotation.w);
    scene.render(physics.visited, time / 1000);
    updateHud();
    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}

start().catch((error: unknown) => {
  objective.textContent = 'The game could not start';
  progress.textContent = 'Try reloading in a current browser with WebGL 2 enabled.';
  console.error(error);
});
