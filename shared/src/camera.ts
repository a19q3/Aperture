import type { DeviceManifest } from './protocol.js';

/** Chromium names its built-in test source and file-backed camera distinctly.
 * Older listings persisted those strings verbatim, sometimes with a local file path. */
export function describeCameraSource(manifest: DeviceManifest): DeviceManifest {
  if (manifest.kind !== 'camera') return manifest;
  const separator = manifest.model.lastIndexOf(' · ');
  const label = separator < 0 ? manifest.model : manifest.model.slice(0, separator);
  const recorded = /\.y4m$/i.test(label);
  if (!recorded && !/^fake_device_\d+$/.test(label)) return manifest;
  const source = recorded ? 'Recorded demo camera' : 'Browser test camera';
  return {
    ...manifest,
    name: manifest.name === label ? source : manifest.name,
    model: source,
    simulation: true,
    description: recorded
      ? 'A recording supplied through the browser camera interface. Playback and camera controls are for demonstration.'
      : 'A browser-generated test pattern. This listing exercises the camera interface with a simulated input.',
  };
}
