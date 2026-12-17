import { useSyncExternalStore } from 'react';
import { subscribe, setSoundEnabled, soundEnabled } from '@aperture/shared/sound';

export { cue, onSound } from '@aperture/shared/sound';

export function useSound() {
  const on = useSyncExternalStore(subscribe, soundEnabled, () => false);
  return { on, toggle: () => setSoundEnabled(!on) };
}
