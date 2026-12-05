import { useSyncExternalStore } from 'react';

/**
 * Sound, off until the visitor turns it on.
 *
 * The art direction allows motion only when it explains something; sound gets
 * the same rule. There are six cues and each one names a fact the page already
 * shows: a payment reaching the next node, the funds locking, the machine
 * answering a control, a plate being taken, a second of purchased time being
 * consumed, and ten seconds of it left. Nothing plays for ambience.
 *
 * Every cue is synthesised with WebAudio, so there are no audio files to ship
 * and nothing to preload. The context is created inside the click that turns
 * sound on, which is what browsers require.
 */

const KEY = 'aperture.sound';

export type Cue = 'hop' | 'lock' | 'ack' | 'shutter' | 'tick' | 'low';

let enabled = false;
let context: AudioContext | null = null;
const listeners = new Set<() => void>();

function readPreference(): boolean {
  try {
    return window.localStorage.getItem(KEY) === 'on';
  } catch {
    // Private mode, or storage that refuses writes: sound stays off.
    return false;
  }
}

export function soundEnabled(): boolean {
  return enabled;
}

export function setSoundEnabled(next: boolean): void {
  enabled = next;
  try {
    window.localStorage.setItem(KEY, next ? 'on' : 'off');
  } catch {
    // The preference simply does not persist; the toggle still works.
  }
  for (const listener of listeners) listener();
  // A cue the moment it is switched on, so the visitor hears what they turned on.
  if (next) cue('ack');
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSound(): { on: boolean; toggle: () => void } {
  const on = useSyncExternalStore(subscribe, soundEnabled, () => false);
  return { on, toggle: () => setSoundEnabled(!on) };
}

function audio(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!context) {
    const Ctor =
      window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    try {
      context = new Ctor();
    } catch {
      return null;
    }
  }
  if (context.state === 'suspended') void context.resume().catch(() => undefined);
  return context;
}

function tone(at: number, hz: number, ms: number, gain: number, type: OscillatorType = 'sine'): void {
  const ctx = context;
  if (!ctx) return;
  const oscillator = ctx.createOscillator();
  const amplifier = ctx.createGain();
  oscillator.type = type;
  oscillator.frequency.value = hz;
  amplifier.gain.setValueAtTime(0, at);
  amplifier.gain.linearRampToValueAtTime(gain, at + 0.005);
  amplifier.gain.exponentialRampToValueAtTime(0.0001, at + ms / 1000);
  oscillator.connect(amplifier).connect(ctx.destination);
  oscillator.start(at);
  oscillator.stop(at + ms / 1000 + 0.02);
}

/** Play one cue. A no-op while sound is off, so callers never have to check. */
export function cue(name: Cue): void {
  if (!enabled) return;
  const ctx = audio();
  if (!ctx) return;
  const now = ctx.currentTime + 0.01;
  switch (name) {
    case 'hop':
      tone(now, 880, 45, 0.03);
      break;
    case 'lock':
      tone(now, 660, 110, 0.05);
      tone(now + 0.09, 990, 160, 0.05);
      break;
    case 'ack':
      tone(now, 1180, 28, 0.025);
      break;
    case 'shutter':
      tone(now, 210, 70, 0.06, 'triangle');
      tone(now + 0.06, 1400, 22, 0.02);
      break;
    // A second of purchased time, consumed. Barely there on purpose: it is
    // heard once a second for as long as the lease runs.
    case 'tick':
      tone(now, 2400, 12, 0.012, 'triangle');
      break;
    case 'low':
      tone(now, 440, 180, 0.04);
      break;
  }
}

enabled = typeof window !== 'undefined' ? readPreference() : false;
