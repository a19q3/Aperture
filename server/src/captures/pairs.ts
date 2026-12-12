import { createHash, randomUUID } from 'node:crypto';
import type { Request, Router } from 'express';
import { z } from 'zod';
import type { PairPlate, PhotoPair } from '@aperture/shared';
import { AuthError, type RenterIdentity } from '../auth/tokens.js';
import type { RouteDeps } from '../http/routes.js';
import { all, one, run, transaction } from '../db.js';

interface Row {
  id: string;
  creator: string;
  contributor: string | null;
  first_id: string;
  first_name: string;
  second_id: string | null;
  second_name: string | null;
  published: number;
  updated_at: number;
}
const contribution = z.object({ plate: z.string().min(1).max(80), name: z.string().trim().min(1).max(36) });
const decision = z.object({
  action: z.enum(['publish', 'decline', 'withdraw', 'cancel']),
  revision: z.number().int(),
});

function editorId(renter: string, tab: string) {
  return createHash('sha256')
    .update(JSON.stringify([renter, tab]))
    .digest('hex');
}

export function recordGuestAuthor(req: Request, renter: string, lease: string) {
  const tab = req.header('x-aperture-editor');
  if (tab) run('INSERT OR IGNORE INTO guest_authors (lease_id,editor) VALUES (?,?)', lease, editorId(renter, tab));
}

export function mountPairs(
  router: Router,
  { captures, registry, config }: RouteDeps,
  verify: (req: Request) => RenterIdentity | null,
) {
  // Local demo guests share a spending principal. Keep their creative decisions
  // separate per browser, without minting any new spending authority.
  function editor(req: Request, required = true) {
    const identity = verify(req);
    if (!identity) {
      if (required) throw new AuthError(401, 'Connect your wallet or continue as a guest.');
      return null;
    }
    const demo = identity.renterId === config.renterId;
    const tab = demo ? req.header('x-aperture-editor') : '';
    if (demo && !tab) {
      if (!required) return null;
      throw new AuthError(400, 'Open the invitation in the same guest browser.');
    }
    const id = editorId(identity.renterId, tab ?? '');
    return { id, renter: identity.renterId };
  }
  const get = (id: string) => {
    const row = one<Row>('SELECT * FROM photo_pairs WHERE id=?', id);
    if (!row) throw new AuthError(404, 'This invitation is no longer available.');
    return row;
  };
  function plate(id: string, byline: string): PairPlate {
    const frame = captures.get(id);
    if (!frame) throw new AuthError(404, 'This photograph is no longer available.');
    const device = registry.get(frame.deviceId);
    const manifest = device?.manifest;
    return {
      id,
      plate: frame.plate,
      deviceId: frame.deviceId,
      instrument: manifest?.name ?? 'Archived instrument',
      subject: String(frame.telemetry.subject ?? manifest?.name ?? 'Plate ' + frame.plate),
      caption: frame.caption,
      capturedAt: frame.capturedAt,
      telemetry: frame.telemetry,
      byline,
      simulation: !!manifest?.simulation,
    };
  }
  function present(row: Row, viewer?: string): PhotoPair {
    const role = row.creator === viewer ? 'creator' : row.contributor === viewer ? 'contributor' : 'viewer';
    const visible = row.published === 1 || role !== 'viewer';
    return {
      id: row.id,
      role,
      revision: row.updated_at,
      status: row.published ? 'published' : row.second_id ? 'proposed' : 'open',
      first: plate(row.first_id, row.first_name),
      second: row.second_id && visible ? plate(row.second_id, row.second_name!) : null,
    };
  }
  const eligible = `SELECT c.id FROM captures c JOIN leases l ON l.id=c.lease_id
    LEFT JOIN guest_authors a ON a.lease_id=l.id
    WHERE l.renter_id=? AND (l.renter_id<>? OR a.editor=?)`;
  function checkPlate(id: string, user: { id: string; renter: string }) {
    if (!one(eligible + ' AND c.id=?', user.renter, config.renterId, user.id, id))
      throw new AuthError(403, 'Select a photograph from one of your own sessions.');
    if (!captures.imagePath(id)) throw new AuthError(404, 'This photograph is no longer available.');
  }
  router.use('/pairs', (_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });
  router.get('/pairs', (req, res) => {
    const user = editor(req)!;
    const rows = all<Row>(
      'SELECT * FROM photo_pairs WHERE creator=? OR contributor=? ORDER BY updated_at DESC',
      user.id,
      user.id,
    );
    const plates = all<{ id: string }>(
      eligible + ' ORDER BY c.captured_at DESC',
      user.renter,
      config.renterId,
      user.id,
    );
    res.json({ pairs: rows.map((row) => present(row, user.id)), plates: plates.map((p) => plate(p.id, '')) });
  });
  router.get('/pairs/:id', (req, res) => res.json(present(get(req.params.id), editor(req, false)?.id)));
  router.post('/pairs', (req, res) => {
    const user = editor(req)!;
    const { plate: id, name } = contribution.parse(req.body);
    checkPlate(id, user);
    const key = randomUUID();
    run(
      'INSERT INTO photo_pairs (id,creator,first_id,first_name,updated_at) VALUES(?,?,?,?,?)',
      key,
      user.id,
      id,
      name,
      Date.now(),
    );
    res.status(201).json(present(get(key), user.id));
  });
  router.post('/pairs/:id/contribute', (req, res) => {
    const user = editor(req)!;
    const { plate: id, name } = contribution.parse(req.body);
    checkPlate(id, user);
    const result = transaction(() => {
      const row = get(req.params.id);
      if (row.creator === user.id) throw new AuthError(403, 'Invite a second photographer to complete the pair.');
      if (row.second_id) throw new AuthError(409, 'This invitation already has a reply.');
      if (row.first_id === id) throw new AuthError(400, 'Choose a different photograph.');
      run(
        'UPDATE photo_pairs SET contributor=?,second_id=?,second_name=?,updated_at=? WHERE id=?',
        user.id,
        id,
        name,
        Math.max(Date.now(), row.updated_at + 1),
        row.id,
      );
      return present(get(row.id), user.id);
    });
    res.json(result);
  });
  router.patch('/pairs/:id', (req, res) => {
    const user = editor(req)!;
    const { action, revision } = decision.parse(req.body);
    const result = transaction(() => {
      const row = get(req.params.id);
      if ((action === 'withdraw' ? row.contributor : row.creator) !== user.id)
        throw new AuthError(403, 'Only the participating author can do that.');
      if (revision !== row.updated_at) throw new AuthError(409, 'The selection changed. Review the pair again.');
      if (action === 'cancel' || (action === 'withdraw' && row.published)) {
        run('DELETE FROM photo_pairs WHERE id=?', row.id);
        return null;
      }
      if (!row.second_id || row.published) throw new AuthError(409, 'There is no pending reply.');
      if (action === 'publish')
        run(
          'UPDATE photo_pairs SET published=1,updated_at=? WHERE id=?',
          Math.max(Date.now(), row.updated_at + 1),
          row.id,
        );
      else
        run(
          'UPDATE photo_pairs SET contributor=NULL,second_name=NULL,second_id=NULL,updated_at=? WHERE id=?',
          Math.max(Date.now(), row.updated_at + 1),
          row.id,
        );
      return present(get(row.id), user.id);
    });
    res.json(result);
  });
}
