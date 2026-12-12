import {
  photographicField,
  projectField,
  subjects,
  type Subject,
  type ControlCommand,
  type DeviceKind,
} from '@aperture/shared';
import { CanvasSimAdapter, type SimDescription } from './canvas-sim.js';
import { numberValue, snap, xyValue } from './values.js';

export class PhotographicSim extends CanvasSimAdapter {
  readonly kind: DeviceKind;
  private source?: HTMLCanvasElement;
  private focus = 50;
  private zoom = 1;
  private light = 100;
  private origin = { x: 0, y: 0 };
  private dirty = true;

  constructor(private subject: Subject) {
    super(1920, 1080, 12);
    this.kind = subjects[subject].kind;
  }

  override async start() {
    this.source = await photographicField(this.subject, true);
    this.dirty = true;
    return super.start();
  }

  protected describe(): SimDescription {
    const { model, detail } = subjects[this.subject];
    return {
      model,
      description:
        detail + '. Simulated optics on a recorded photograph. Focus, move the field and adjust the light.',
      controls: [
        {
          id: 'focus',
          label: 'Focus',
          group: 'Optics',
          type: 'range',
          unit: 'µm',
          min: 40,
          max: 60,
          step: 0.5,
          precision: 1,
          default: 50,
        },
        {
          id: 'zoom',
          label: 'Magnification',
          group: 'Framing',
          type: 'range',
          unit: '×',
          min: 1,
          max: 3,
          step: 0.1,
          precision: 1,
          default: 1,
        },
        {
          id: 'origin',
          label: 'Position',
          group: 'Framing',
          type: 'xy',
          min: -60,
          max: 60,
          step: 1,
          axes: [
            { label: 'X', unit: '%' },
            { label: 'Y', unit: '%' },
          ],
          hint: 'Magnify to move across the field.',
        },
        {
          id: 'light',
          label: 'Brightness',
          group: 'Lighting',
          type: 'range',
          min: 35,
          max: 140,
          step: 1,
          unit: '%',
          default: 100,
        },
        this.captureControl(),
      ],
      telemetry: [
        { id: 'subject', label: 'Field', kind: 'text' },
        { id: 'focus', label: 'Focus', kind: 'number', unit: 'µm', precision: 1 },
        { id: 'zoom', label: 'Magnification', kind: 'number', unit: '×', precision: 1 },
        { id: 'light', label: 'Brightness', kind: 'number', unit: '%' },
        { id: 'horizontal', label: 'Field X', kind: 'number', unit: '%' },
        { id: 'vertical', label: 'Field Y', kind: 'number', unit: '%' },
      ],
    };
  }

  async apply({ controlId, value }: ControlCommand) {
    switch (controlId) {
      case 'focus':
        this.focus = snap(numberValue(value, this.focus), 40, 60, 0.5);
        break;
      case 'zoom':
        this.zoom = snap(numberValue(value, this.zoom), 1, 3, 0.1);
        break;
      case 'light':
        this.light = snap(numberValue(value, this.light), 35, 140, 1);
        break;
      case 'origin': {
        const { x, y } = xyValue(value, this.origin);
        this.origin = { x: snap(x, -60, 60, 1), y: snap(y, -60, 60, 1) };
        break;
      }
      default:
        throw new Error('Unknown adjustment');
    }
    this.dirty = true;
    return this.telemetry();
  }

  telemetry() {
    return {
      subject: subjects[this.subject].detail,
      focus: this.focus,
      zoom: this.zoom,
      light: this.light,
      horizontal: this.origin.x,
      vertical: this.origin.y,
    };
  }

  async safeState() {
    this.focus = 50;
    this.zoom = 1;
    this.light = 100;
    this.origin = { x: 0, y: 0 };
    this.dirty = true;
  }

  protected render(): void | false {
    // A static specimen needs new pixels only after an adjustment.
    if (!this.source || !this.dirty) return false;
    projectField(
      this.ctx,
      this.source,
      this.subject,
      this.focus,
      this.zoom,
      this.origin.x,
      this.origin.y,
      this.light,
    );
    this.dirty = false;
  }
}
