import { PhotographicSim } from './photographic-sim.js';
import type { DeviceKind } from '@aperture/shared';
import type { DeviceAdapter } from './types.js';
import { MicroscopeSimAdapter } from './microscope-sim.js';
import { PhoneCameraAdapter } from './phone-camera.js';
import { RoverSimAdapter } from './rover-sim.js';
import { TelescopeSimAdapter } from './telescope-sim.js';

export * from './types.js';

export type AdapterId = 'phone' | 'telescope' | 'rover' | 'microscope' | 'moon' | 'diatom';

export interface AdapterChoice {
  id: AdapterId;
  label: string;
  kind: DeviceKind;
  simulation: boolean;
  blurb: string;
}

/** The machines a host can put online from this console. */
export const ADAPTER_CHOICES: AdapterChoice[] = [
  {id:'moon', label:'Moon', kind:'telescope', simulation:true, blurb:'Focus on Tycho crater in a lunar orbital photograph.'},
  {id:'diatom', label:'Diatom', kind:'microscope', simulation:true, blurb:'Study a 400× slide of Arachnoidiscus in false colour.'},
  {
    id: 'phone',
    label: 'Phone camera',
    kind: 'camera',
    simulation: false,
    blurb: 'A real lens. The controls are measured on the device, not assumed.',
  },
  {
    id: 'telescope',
    label: 'Telescope',
    kind: 'telescope',
    simulation: true,
    blurb: 'A simulated sky: slew, focus, expose, filter, track.',
  },
  {
    id: 'rover',
    label: 'Rover',
    kind: 'robot',
    simulation: true,
    blurb: 'A simulated rover in an arena with obstacles and sample sites.',
  },
  {
    id: 'microscope',
    label: 'Microscope',
    kind: 'microscope',
    simulation: true,
    blurb: 'A simulated brightfield slide: stage, objectives, focus, light.',
  },
];

export function isAdapterId(value: string): value is AdapterId {
  return ADAPTER_CHOICES.some((choice) => choice.id === value);
}

export function createAdapter(id: AdapterId, preview?: HTMLVideoElement | null): DeviceAdapter {
  switch (id) {
    case 'moon': case 'diatom': return new PhotographicSim(id);
    case 'phone':
      return new PhoneCameraAdapter(preview);
    case 'telescope':
      return new TelescopeSimAdapter();
    case 'rover':
      return new RoverSimAdapter();
    case 'microscope':
      return new MicroscopeSimAdapter();
  }
}
