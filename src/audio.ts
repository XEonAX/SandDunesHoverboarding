import { MathUtils, type Vector3Like } from 'three';
import { liftMounts } from './board';
import type { RideState } from './physics';

type JetEmitter = { position: Vector3Like; direction: Vector3Like };
type ReadEmitters = () => {
  jets: readonly JetEmitter[];
  carve: { position: Vector3Like; intensity: number };
};

function createSoundstage(context: AudioContext) {
  const master = context.createGain();
  master.gain.value = 0;
  master.connect(context.destination);

  // Share one noise buffer, with independent playback and filtering for wind and exhaust.
  const noise = context.createBuffer(1, context.sampleRate * 4, context.sampleRate);
  const samples = noise.getChannelData(0);
  for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;

  function channel(destination: AudioNode = master) {
    const gain = context.createGain();
    gain.gain.value = 0;
    gain.connect(destination);
    return gain;
  }

  function wash(destination: AudioNode, rate: number, index: number) {
    const source = context.createBufferSource();
    source.buffer = noise;
    source.loop = true;
    source.playbackRate.value = rate;
    const filter = context.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 0.6;
    const volume = channel(destination);
    source.connect(filter).connect(volume);
    source.start(0, index * 0.53);
    return { frequency: filter.frequency, gain: volume.gain };
  }

  function tone(destination: AudioNode) {
    const source = context.createOscillator();
    const volume = channel(destination);
    source.connect(volume);
    source.start();
    return { frequency: source.frequency, gain: volume.gain };
  }

  // The wind sits around the camera. Each nozzle gets its own point source.
  const wind = [-0.48, 0.48].map((pan, index) => {
    const stereo = context.createStereoPanner();
    stereo.pan.value = pan;
    stereo.connect(master);
    return wash(stereo, 0.82 + index * 0.13, index + 4);
  });

  const sandPanner = context.createPanner();
  sandPanner.panningModel = 'HRTF';
  sandPanner.refDistance = 8;
  sandPanner.rolloffFactor = 0.45;
  sandPanner.connect(master);
  const sandScrape = wash(sandPanner, 1.03, 6);
  const sandHiss = wash(sandPanner, 1.28, 7);

  const jets = liftMounts.map((_, index) => {
    const panner = context.createPanner();
    panner.panningModel = 'HRTF';
    panner.refDistance = 8;
    panner.rolloffFactor = 0.65;
    panner.connect(master);

    const cutoff = context.createBiquadFilter();
    cutoff.type = 'lowpass';
    cutoff.Q.value = 0.12;
    const volume = channel(panner);
    cutoff.connect(volume);
    return {
      panner,
      input: cutoff,
      cutoff: cutoff.frequency,
      volume: volume.gain,
      air: wash(cutoff, 0.93 + index * 0.039, index),
      motor: tone(cutoff),
      shimmer: tone(cutoff),
    };
  });

  function glide(param: AudioParam, target: number, time: number) {
    param.setTargetAtTime(target, context.currentTime, time);
  }

  const pulses = new Set<OscillatorNode>();
  function pulse(start: number, end: number, level: number, duration: number,
    { destination = master, delay = 0 }: { destination?: AudioNode; delay?: number } = {}) {
    const now = context.currentTime + delay;
    const note = context.createOscillator();
    const volume = channel(destination);
    note.frequency.setValueAtTime(start, now);
    note.frequency.exponentialRampToValueAtTime(end, now + duration * 0.6);
    volume.gain.setValueAtTime(0, now);
    volume.gain.linearRampToValueAtTime(Math.max(0.0001, level), now + 0.008);
    volume.gain.exponentialRampToValueAtTime(0.00003, now + duration);
    note.connect(volume);
    note.onended = () => {
      pulses.delete(note);
      note.disconnect();
      volume.disconnect();
    };
    pulses.add(note);
    note.start(now);
    note.stop(now + duration);
  }

  let airborne = false;
  let descent = 0;

  function update(ride: RideState, dt: number, emitters: ReturnType<ReadEmitters>) {
    const { speed, verticalSpeed, liftJets, flightLevel, boostLevel, landing } = ride;
    const flow = MathUtils.smoothstep(Math.hypot(speed, verticalSpeed), 4, 56);
    for (const [index, voice] of wind.entries()) {
      glide(voice.frequency, 270 + flow * (index === 0 ? 810 : 950), 0.19);
      glide(voice.gain, flow ** 1.25 * (landing.airborne ? 0.30 : 0.19), 0.18);
    }

    const { position: sandPosition, intensity } = emitters.carve;
    if (intensity > 0) {
      glide(sandPanner.positionX, sandPosition.x, 0.035);
      glide(sandPanner.positionY, sandPosition.y, 0.035);
      glide(sandPanner.positionZ, sandPosition.z, 0.035);
    }
    glide(sandScrape.frequency, 1420 + intensity * 830, 0.065);
    glide(sandHiss.frequency, 3650 + intensity * 2200, 0.065);
    glide(sandScrape.gain, 0.35 * intensity ** 0.88, 0.052);
    glide(sandHiss.gain, 0.19 * intensity ** 1.4, 0.058);

    for (const [index, jet] of jets.entries()) {
      const { position, direction } = emitters.jets[index];
      const { x, y, z } = position;
      glide(jet.panner.positionX, x, 0.035);
      glide(jet.panner.positionY, y, 0.035);
      glide(jet.panner.positionZ, z, 0.035);

      // The listener is at the origin in camera space. Exhaust faces it at a dot product of 1.
      const facing = -(x * direction.x + y * direction.y + z * direction.z)
        / Math.max(Math.hypot(x, y, z), 0.001);
      const plume = MathUtils.smoothstep(facing, -0.85, 0.95);
      glide(jet.cutoff, 980 + plume * 5300, 0.09);
      glide(jet.volume, 0.28 + plume * 0.72, 0.07);

      const { power } = liftJets[index];
      const surge = Math.max(boostLevel, flightLevel * 0.48) * power;
      const motorPitch = 147 + 190 * power + 85 * surge + index * 2.7;
      glide(jet.air.frequency, 610 + 1130 * power + 680 * surge, 0.08);
      glide(jet.air.gain, power ** 1.25 * 0.18 + surge * 0.055, 0.065);
      glide(jet.motor.frequency, motorPitch, 0.10);
      glide(jet.motor.gain, power ** 1.35 * 0.067, 0.075);
      glide(jet.shimmer.frequency, motorPitch * 2.01, 0.13);
      glide(jet.shimmer.gain, power ** 2 * 0.012 + surge * 0.028, 0.11);
    }

    // Remember the speed before suspension flares and slows the last few metres.
    if (landing.airborne) {
      descent = Math.max(-verticalSpeed, descent * Math.exp(-2 * dt));
    } else if (airborne) {
      pulse(158, 62, 0.044 + Math.min(1, descent / 18) * 0.09, 0.32);
      pulse(328, 275, 0.012, 0.23);
      descent = 0;
    }
    airborne = landing.airborne;
  }

  return {
    update,
    setMuted: (muted: boolean) => glide(master.gain, muted ? 0 : 0.65, 0.015),
    reset() {
      airborne = false;
      descent = 0;
      for (const voice of wind) glide(voice.gain, 0, 0.015);
      glide(sandScrape.gain, 0, 0.015);
      glide(sandHiss.gain, 0, 0.015);
      for (const jet of jets) glide(jet.volume, 0, 0.015);
      for (const note of pulses) note.stop();
      pulses.clear();
    },
    playBoost(strength: number) {
      for (const [index, jet] of jets.entries()) {
        pulse(133 + index * 4, 49, 0.068 * strength, 0.21, { destination: jet.input });
        pulse(540, 310 + index * 9, 0.020 * strength, 0.12, { destination: jet.input, delay: 0.01 });
      }
    },
    playStunt(strength: number) {
      pulse(558, 583, 0.106 * strength, 0.42);
      pulse(875, 1047, 0.063 * strength, 0.41, { delay: 0.034 });
      if (strength > 0.55) pulse(1399, 1568, 0.04 * strength, 0.43, { delay: 0.087 });
    },
  };
}

export function createRideAudio() {
  let context: AudioContext | undefined;
  let stage: ReturnType<typeof createSoundstage> | undefined;
  let muted = false;

  function syncVolume() {
    stage?.setMuted(muted || document.hidden);
  }

  function unlock() {
    if (muted || !window.AudioContext) return;
    try {
      if (!context) {
        context = new AudioContext();
        stage = createSoundstage(context);
        document.addEventListener('visibilitychange', syncVolume);
        syncVolume();
      }
      if (context.state !== 'running') void context.resume().catch(() => {});
    } catch {
      // Audio may be disabled by browser or device settings. Keep the ride playable.
    }
  }

  return {
    unlock,
    setMuted(value: boolean) {
      muted = value;
      syncVolume();
    },
    update: (ride: RideState, dt: number, readEmitters: ReadEmitters) => stage?.update(ride, dt, readEmitters()),
    reset: () => stage?.reset(),
    playBoost: (strength: number) => stage?.playBoost(strength),
    playStunt: (strength: number) => stage?.playStunt(strength),
  };
}
