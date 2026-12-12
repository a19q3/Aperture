const KEY = 'aperture.sound';
export type Cue =
  | 'enable'
  | 'detent'
  | 'centre'
  | 'select'
  | 'enter'
  | 'back'
  | 'wallet'
  | 'hold'
  | 'cancel'
  | 'lock'
  | 'live'
  | 'send'
  | 'ack'
  | 'shutter'
  | 'low'
  | 'ended'
  | 'error'
  | 'half'
  | 'pair';

function readPreference() {
  try {
    return localStorage.getItem(KEY) === 'on';
  } catch {
    return false;
  }
}
let enabled = readPreference();
const listeners = new Set<() => void>();
const last = new Map<Cue, number>();
let engine: ReturnType<typeof createEngine> | undefined;

// A short filtered noise burst gives each physical action a softer edge than
// an oscillator alone. Both photographs share a fifth, resolved on publication.
function createEngine() {
  const Ctor =
    window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  const ctx = new Ctor({ latencyHint: 'interactive' });
  const output = ctx.createGain();
  output.gain.value = 0.68;
  output.connect(ctx.destination);
  const noise = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 0.22), ctx.sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;

  function play(name: Cue, position: number) {
    const bus = ctx.createStereoPanner();
    bus.pan.value = position * 0.48;
    bus.connect(output);
    const now = ctx.currentTime + 0.003;
    let voices = 0;
    function voice(ms: number, hz: number, duration: number, volume: number, mechanical = false, end = hz) {
      const t = now + ms / 1000;
      const amp = ctx.createGain();
      amp.gain.setValueAtTime(0, t);
      amp.gain.linearRampToValueAtTime(volume, t + (mechanical ? 0.001 : 0.004));
      amp.gain.exponentialRampToValueAtTime(0.00001, t + duration / 1000);
      amp.connect(bus);
      let source: AudioScheduledSourceNode;
      if (mechanical) {
        const sample = ctx.createBufferSource();
        sample.buffer = noise;
        const filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.setValueAtTime(hz, t);
        filter.frequency.exponentialRampToValueAtTime(end, t + duration / 1000);
        filter.Q.value = 1.8;
        sample.connect(filter).connect(amp);
        source = sample;
      } else {
        const oscillator = ctx.createOscillator();
        oscillator.frequency.setValueAtTime(hz, t);
        oscillator.frequency.exponentialRampToValueAtTime(end, t + duration / 1000);
        oscillator.connect(amp);
        source = oscillator;
      }
      voices++;
      source.onended = () => {
        source.disconnect();
        amp.disconnect();
        if (!--voices) bus.disconnect();
      };
      source.start(t);
      source.stop(t + duration / 1000 + 0.001);
    }
    const click = (delay: number, hz: number, level: number) => voice(delay, hz, 44, level, true, hz * 0.56);
    switch (name) {
      case 'enable':
        click(0, 1800, 0.16);
        voice(8, 440, 230, 0.075);
        voice(78, 660, 250, 0.055);
        break;
      case 'detent':
        click(0, 2200 + position * 500, 0.135);
        voice(0, 640 + position * 90, 25, 0.036, false, 392);
        break;
      case 'centre':
        click(0, 1700, 0.22);
        voice(2, 880, 115, 0.065);
        break;
      case 'select':
        click(0, 1650, 0.16);
        voice(1, 495, 50, 0.047, false, 370);
        break;
      case 'enter':
        voice(0, 560, 190, 0.12, true, 2300);
        voice(15, position < 0 ? 294 : 440, 290, 0.057);
        break;
      case 'back':
        voice(0, 1810, 135, 0.11, true, 420);
        voice(8, 330, 150, 0.055, false, 220);
        break;
      case 'wallet':
        click(0, 1450, 0.16);
        voice(12, 330, 170, 0.08);
        voice(68, 495, 210, 0.05);
        break;
      case 'hold':
        click(0, 970, 0.17);
        voice(0, 240, 112, 0.08, false, 176);
        break;
      case 'cancel':
        click(0, 1300, 0.135);
        voice(0, 290, 92, 0.055, false, 180);
        break;
      case 'lock':
        click(0, 830, 0.26);
        click(35, 2150, 0.17);
        voice(12, 330, 205, 0.08);
        voice(78, 660, 245, 0.065);
        break;
      case 'live':
        voice(0, 420, 185, 0.11, true, 2050);
        voice(15, 440, 260, 0.056);
        voice(64, 554.37, 300, 0.044);
        break;
      case 'send':
        click(0, 1150, 0.135);
        break;
      case 'ack':
        voice(0, 740, 95, 0.053);
        voice(3, 1110, 65, 0.019);
        break;
      case 'shutter':
        click(0, 2700, 0.38);
        voice(2, 285, 120, 0.13, false, 110);
        voice(27, 840, 81, 0.25, true, 470);
        click(69, 1940, 0.31);
        voice(70, 340, 70, 0.068, false, 196);
        break;
      case 'low':
        voice(0, 440, 221, 0.105);
        voice(222, 440, 260, 0.092);
        break;
      case 'error':
        voice(0, 349, 170, 0.084);
        voice(92, 247, 215, 0.082);
        break;
      case 'ended':
        click(0, 1340, 0.18);
        voice(0, 440, 265, 0.064);
        voice(101, 220, 365, 0.08);
        break;
      case 'half':
        click(0, 1760, 0.16);
        voice(6, 440, 285, 0.075);
        voice(83, 660, 295, 0.055);
        break;
      case 'pair':
        voice(0, 294, 440, 0.083);
        voice(82, 440, 435, 0.065);
        voice(164, 587, 476, 0.063);
        voice(245, 880, 420, 0.037);
        break;
    }
  }
  return { ctx, output, play };
}

// Reopen only on a trusted gesture. There is no queue to replay old events
// after restoring a tab, enabling sound or dismissing a browser autoplay gate.
function unlock() {
  if (!enabled || document.hidden) return;
  try {
    engine ??= createEngine();
    if (engine.ctx.state !== 'running') void engine.ctx.resume().catch(() => {});
  } catch {
    /* unsupported audio must never interfere with control */
  }
}

function silence() {
  const active = engine;
  engine = undefined;
  last.clear();
  if (!active) return;
  active.output.gain.setTargetAtTime(0, active.ctx.currentTime, 0.004);
  setTimeout(() => {
    void active.ctx.close().catch(() => {});
  }, 35);
}

export function soundEnabled() {
  return enabled;
}
function change(next: boolean) {
  enabled = next;
  if (!enabled) silence();
  for (const listener of listeners) listener();
}
export function setSoundEnabled(next: boolean) {
  try {
    localStorage.setItem(KEY, next ? 'on' : 'off');
  } catch {
    /* session only */
  }
  change(next);
  if (next) {
    unlock();
    cue('enable');
  }
}
export function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
if (typeof window !== 'undefined') {
  for (const type of ['pointerdown', 'pointerup', 'keydown'])
    window.addEventListener(type, unlock, { capture: true, passive: true });
  window.addEventListener('storage', (e) => {
    if (e.key === KEY || !e.key) change(readPreference());
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) silence();
  });
  window.addEventListener('pagehide', silence);
}

const interval: Partial<Record<Cue, number>> = {
  detent: 49,
  centre: 180,
  send: 80,
  select: 65,
  ack: 135,
  error: 1300,
  live: 1500,
  enter: 330,
  back: 330,
};
export function cue(name: Cue, position = 0) {
  if (!enabled || !engine || document.hidden || (engine.ctx.state !== 'running' && name !== 'enable')) return;
  const now = performance.now();
  if (now - (last.get(name) ?? -Infinity) < (interval[name] ?? 0)) return;
  last.set(name, now);
  try {
    engine.play(name, Math.min(1, Math.max(-1, position)));
  } catch {
    /* non-essential feedback */
  }
}
