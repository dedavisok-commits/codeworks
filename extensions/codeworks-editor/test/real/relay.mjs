// The stand-in session's own process for run.sh. CodeWorks serves editor_state only to a call made from the claimed
// session's own processes (its tmux pane's), so drive.mjs can't call it itself: this runs in the test copy's tmux pane
// (as its stand-in `claude`) and makes the calls drive.mjs drops into the relay folder, one JSON file each, writing each
// answer next to it. It only ever talks to the test copy's own address.
//   node relay.mjs <relay folder> <test copy's address>
/* global process, console, setInterval, fetch, AbortSignal */
import fs from 'node:fs';
import path from 'node:path';

const [dir, base] = process.argv.slice(2);
if (!dir || !/^http:\/\/127\.0\.0\.1:\d+$/.test(base ?? '')) { console.error('usage: relay.mjs <folder> http://127.0.0.1:<port>'); process.exit(2); }
fs.mkdirSync(dir, { recursive: true });
const busy = new Set();
const log = (m) => { try { fs.appendFileSync(path.join(dir, '..', 'relay.log'), `${new Date().toISOString()} ${m}\n`); } catch { /* none */ } };
log(`started, pid ${process.pid}, parent ${process.ppid}`);
process.on('exit', (c) => log(`exit ${c}`));
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { log(sig); process.exit(0); });

async function serve(name) {
  const file = path.join(dir, name);
  const id = name.slice(4, -5);
  let out;
  try {
    const req = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (typeof req.path !== 'string' || !req.path.startsWith('/api/')) throw new Error('bad path');
    const r = await fetch(base + req.path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${req.key}` }, body: JSON.stringify(req.body), signal: AbortSignal.timeout(10_000) });
    let json = null;
    try { json = await r.json(); } catch { /* none */ }
    out = { status: r.status, json };
    log(`${req.path} -> ${r.status}`);
  } catch (e) { out = { status: 0, json: { error: String(e) } }; }
  fs.rmSync(file, { force: true });
  const tmp = path.join(dir, `res-${id}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(out));
  fs.renameSync(tmp, path.join(dir, `res-${id}.json`));
}

setInterval(() => {
  let names;
  try { names = fs.readdirSync(dir); } catch { return; }
  for (const n of names) {
    if (!/^req-[\w-]+\.json$/.test(n) || busy.has(n)) continue;
    busy.add(n);
    void serve(n).finally(() => busy.delete(n));
  }
}, 150);
