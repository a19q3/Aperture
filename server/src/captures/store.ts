/**
 * Captures: full-resolution plates on disk, one metadata row each.
 *
 * A plate is the thing a renter keeps, so it is stored as a file
 * (`<data>/captures/<id>.jpg`) and served over HTTP rather than pushed through
 * a WebSocket. Plate numbers are per device and start at 1 — they are the
 * device's public field log.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Capture, TelemetryValues } from '@aperture/shared';
import { all, one, parseJson, run, transaction, type CaptureRow } from '../db.js';
import type { Config } from '../config.js';

export interface SaveCaptureInput {
  deviceId: string;
  leaseId: string;
  caption: string;
  jpeg: Buffer;
  width: number;
  height: number;
  telemetry: TelemetryValues;
  paymentHash: string | null;
  author: string;
}

export interface ListCapturesQuery {
  deviceId?: string;
  leaseId?: string;
  limit?: number;
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

export class CaptureStore {
  constructor(private readonly config: Config) {
    fs.mkdirSync(this.config.capturesDir, { recursive: true });
  }

  save(input: SaveCaptureInput): Capture {
    assertJpeg(input.jpeg);
    const id = `cap_${crypto.randomBytes(8).toString('hex')}`;
    const fileName = `${id}.jpg`;
    const capturedAt = Date.now();

    fs.writeFileSync(path.join(this.config.capturesDir, fileName), input.jpeg);

    const capture = transaction(() => {
      const last = one<{ plate: number }>(
        'SELECT COALESCE(MAX(plate), 0) AS plate FROM captures WHERE device_id = ?',
        input.deviceId,
      );
      const plate = (last?.plate ?? 0) + 1;
      run(
        `INSERT INTO captures (id, device_id, lease_id, plate, caption, captured_at, width, height, bytes, telemetry_json, payment_hash, author, file_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id,
        input.deviceId,
        input.leaseId,
        plate,
        input.caption,
        capturedAt,
        input.width,
        input.height,
        input.jpeg.length,
        JSON.stringify(input.telemetry),
        input.paymentHash,
        input.author,
        fileName,
      );
      return {
        id,
        deviceId: input.deviceId,
        leaseId: input.leaseId,
        plate,
        caption: input.caption,
        capturedAt,
        width: input.width,
        height: input.height,
        bytes: input.jpeg.length,
        telemetry: input.telemetry,
        paymentHash: input.paymentHash,
        author: input.author,
      } satisfies Capture;
    });

    return capture;
  }

  get(id: string): Capture | null {
    const row = one<CaptureRow>('SELECT * FROM captures WHERE id = ?', id);
    return row ? toCapture(row) : null;
  }

  list(query: ListCapturesQuery = {}): Capture[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (query.deviceId) {
      clauses.push('device_id = ?');
      params.push(query.deviceId);
    }
    if (query.leaseId) {
      clauses.push('lease_id = ?');
      params.push(query.leaseId);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const limit = Math.min(MAX_LIMIT, Math.max(1, Math.floor(query.limit ?? DEFAULT_LIMIT)));
    const rows = all<CaptureRow>(
      `SELECT * FROM captures ${where} ORDER BY captured_at DESC, plate DESC LIMIT ?`,
      ...params,
      limit,
    );
    return rows.map(toCapture);
  }

  /** Absolute path of a plate, or null when the row or the file is gone. */
  imagePath(id: string): string | null {
    const row = one<{ file_name: string }>('SELECT file_name FROM captures WHERE id = ?', id);
    if (!row) return null;
    const file = path.join(this.config.capturesDir, path.basename(row.file_name));
    return fs.existsSync(file) ? file : null;
  }
}

function toCapture(row: CaptureRow): Capture {
  return {
    id: row.id,
    deviceId: row.device_id,
    leaseId: row.lease_id,
    plate: row.plate,
    caption: row.caption,
    capturedAt: row.captured_at,
    width: row.width,
    height: row.height,
    bytes: row.bytes,
    telemetry: parseJson<TelemetryValues>(row.telemetry_json, {}),
    paymentHash: row.payment_hash,
    author: row.author,
  };
}

function assertJpeg(buffer: Buffer): void {
  // SOI marker: a plate that is not a JPEG would poison the field log.
  if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) {
    throw new Error('capture payload is not a JPEG');
  }
}
