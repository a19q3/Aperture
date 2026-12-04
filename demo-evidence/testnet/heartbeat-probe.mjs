import http from 'node:http';
import fs from 'node:fs';

const mode = process.argv[2] || 'sample';
const file = process.argv[3] || 'demo-evidence/testnet/heartbeat-probe.jsonl';
const base = process.argv[4] || 'http://127.0.0.1:8794';

if (mode === 'sample') {
  const ms = Number(process.argv[5] || 200000);
  fs.writeFileSync(file, '');
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const started = Date.now();
    const row = await new Promise((resolve) => {
      const req = http.get(base + '/api/devices', (res) => {
        let s = '';
        res.on('data', (d) => { s += d; });
        res.on('end', () => {
          const out = { t: Date.now(), rt: Date.now() - started };
          try {
            const j = JSON.parse(s);
            for (const d of j.devices || []) {
              const kind = d.manifest && d.manifest.kind;
              if (kind) out[kind] = { seen: d.lastSeenAt == null ? null : d.lastSeenAt, status: d.status };
            }
          } catch { out.error = 'parse'; }
          resolve(out);
        });
      });
      req.on('error', (e) => resolve({ t: Date.now(), rt: Date.now() - started, error: e.message }));
      req.setTimeout(8000, () => req.destroy(new Error('timeout')));
    });
    fs.appendFileSync(file, JSON.stringify(row) + '\n');
    await new Promise((r) => setTimeout(r, 200));
  }
  process.exit(0);
}

const rows = fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const rts = rows.map((r) => r.rt);
const clock = (ms) => new Date(ms).toISOString().slice(11, 23);
console.log('samples ' + rows.length + ', span ' + ((rows[rows.length - 1].t - rows[0].t) / 1000).toFixed(1) + ' s, max probe round trip ' + Math.max.apply(null, rts) + ' ms, slow(>500ms) ' + rts.filter((x) => x > 500).length);
for (const kind of ['telescope', 'camera']) {
  const gaps = [];
  let last = null;
  for (const r of rows) {
    const d = r[kind];
    if (!d || d.seen == null) continue;
    if (last != null && d.seen !== last) gaps.push({ from: last, gap: d.seen - last });
    last = d.seen;
  }
  const statuses = [];
  let prev = null;
  for (const r of rows) {
    const st = (r[kind] && r[kind].status) || null;
    if (st !== prev) { statuses.push(clock(r.t) + ' ' + st); prev = st; }
  }
  console.log(kind + ': heartbeats ' + gaps.length + ', max gap ' + Math.max(0, ...gaps.map((g) => g.gap)) + ' ms');
  for (const g of gaps.filter((x) => x.gap > 1200)) {
    const inside = rows.filter((r) => r.t >= g.from && r.t <= g.from + g.gap);
    const slow = Math.max.apply(null, inside.map((r) => r.rt));
    console.log('  gap ' + g.gap + ' ms from ' + clock(g.from) + ' — probe round trip inside max ' + slow + ' ms over ' + inside.length + ' samples');
  }
  console.log('  status: ' + statuses.join(' -> '));
}
