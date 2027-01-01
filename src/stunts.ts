const fullTurn = 2 * Math.PI;
const followThrough = 0.25;
const baseEnergy = 20_000;
const chainBonus = 10_000;
const axisBonus = 15_000;

type Axis = 'pitch' | 'roll' | 'yaw';
type Rotation = { axis: Axis; direction: number; start: number; end: number };
type Trick = { name: string; turns: number; rotation?: Rotation };
type AxisValues = readonly [number, number, number];
type StuntCombo = { name: string; turns: number; axes: number; energy: number };
type NosePose = { forwardY: number; worldYawRate: number };

function rotationName({ axis, direction }: Rotation) {
  if (axis === 'pitch') return direction > 0 ? 'Backflip' : 'Front flip';
  return axis === 'roll' ? 'Barrel roll' : '360 spin';
}

function overlap(a: Rotation, b: Rotation) {
  if (a.axis === b.axis) return 0;
  const shared = Math.min(a.end, b.end) - Math.max(a.start, b.start);
  return shared / Math.min(a.end - a.start, b.end - b.start);
}

function pairName(a: Axis, b: Axis) {
  if (a !== 'yaw' && b !== 'yaw') return 'Corkscrew';
  return a === 'pitch' || b === 'pitch' ? 'Twisting flip' : 'Twisting roll';
}

export function createStuntTracker(capacity: number) {
  const axes: Axis[] = ['pitch', 'roll', 'yaw'];
  const motion = axes.map(axis => ({ axis, angle: 0, start: 0, coast: 0, intent: 0 }));
  const tricks: Trick[] = [];
  const usedAxes = new Set<Axis>();
  let elapsed = 0;
  let combo: StuntCombo | undefined;
  let noseActive = false;
  let noseAngle = 0;
  let noseTrick: Trick | undefined;

  function updateCombo() {
    const axes = usedAxes.size;
    const counts = new Map<string, number>();
    let turns = 0;
    for (const trick of tricks) {
      counts.set(trick.name, (counts.get(trick.name) ?? 0) + 1);
      turns += trick.turns;
    }
    const name = Array.from(counts, ([trick, count]) => count === 1 ? trick : `${trick} ×${count}`).join(' + ');
    const full = Math.floor(turns);
    const energy = baseEnergy * full + chainBonus * full * (full - 1) / 2
      + (turns - full) * (baseEnergy + chainBonus * full) + axisBonus * (axes - 1);
    combo = { name, turns, axes, energy: Math.min(capacity, energy) };
  }

  function score(rotation: Rotation) {
    // Prefer the other turn that spent the largest share of its duration in this one.
    let match: Trick | undefined;
    let bestOverlap = 0.55;
    for (const trick of tricks) {
      if (!trick.rotation) continue;
      const shared = overlap(trick.rotation, rotation);
      if (shared > bestOverlap) {
        bestOverlap = shared;
        match = trick;
      }
    }
    if (match?.rotation) {
      match.name = pairName(match.rotation.axis, rotation.axis);
      match.rotation = undefined;
      match.turns += 1;
    } else {
      tricks.push({ name: rotationName(rotation), turns: 1, rotation });
    }

    usedAxes.add(rotation.axis);
    updateCombo();
  }

  function scoreNoseSpin(rollRate: number, pose: NosePose, dt: number) {
    // Near vertical, only the part of the roll visible around world up counts.
    const verticalRoll = rollRate * pose.forwardY;
    if (verticalRoll * pose.worldYawRate <= 0) return;
    noseAngle += Math.sign(rollRate) * Math.min(Math.abs(verticalRoll), Math.abs(pose.worldYawRate)) * dt;
    if (!noseTrick && Math.abs(noseAngle) >= Math.PI) {
      noseTrick = { name: 'Nose Spin 180', turns: 0.5 };
      tricks.push(noseTrick);
      usedAxes.add('roll');
      updateCombo();
    }
    if (noseTrick && Math.abs(noseAngle) >= fullTurn) {
      noseTrick.name = 'Nose Spin 360';
      noseTrick.turns = 1;
      noseAngle -= Math.sign(noseAngle) * fullTurn;
      noseTrick = undefined;
      updateCombo();
    }
  }

  function step(rates: AxisValues, commands: AxisValues, dt: number, pose?: NosePose) {
    elapsed += dt;
    // Releasing pitch before the turn distinguishes it from a held corkscrew.
    noseActive = Boolean(pose && !commands[0]
      && (noseActive ? pose.forwardY < -0.74 : commands[1] && pose.forwardY < -0.88 && Math.abs(rates[0]) < 2));
    if (!noseActive) {
      noseAngle = 0;
      noseTrick = undefined;
    }
    for (const [i, turn] of motion.entries()) {
      if (commands[i]) {
        turn.intent = Math.sign(commands[i]);
        turn.coast = followThrough;
      }
      if (turn.coast <= 0) continue;
      turn.coast -= dt;

      const rate = rates[i];
      if (!commands[i] && rate * turn.intent <= 0) continue;
      if (turn.axis === 'roll' && noseActive && pose) {
        scoreNoseSpin(rate, pose, dt);
        continue;
      }
      const oldAngle = turn.angle;
      turn.angle += rate * dt;
      if (oldAngle === 0 || Math.sign(oldAngle) !== Math.sign(turn.angle)) turn.start = elapsed - dt;
      if (Math.abs(turn.angle) >= fullTurn) {
        const direction = Math.sign(turn.angle);
        const end = elapsed - (Math.abs(turn.angle) - fullTurn) / Math.abs(rate);
        score({ axis: turn.axis, direction, start: turn.start, end });
        turn.angle -= direction * fullTurn;
        turn.start = end;
      }
    }
  }

  function reset() {
    combo = undefined;
    elapsed = 0;
    tricks.length = 0;
    usedAxes.clear();
    noseActive = false;
    noseAngle = 0;
    noseTrick = undefined;
    for (const turn of motion) turn.angle = turn.start = turn.coast = turn.intent = 0;
  }

  return { step, reset, read: () => combo };
}
