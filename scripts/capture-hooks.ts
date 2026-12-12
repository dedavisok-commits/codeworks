// Temporary catch-all raw hook logger used for §5.1 sample capture.
import http from 'node:http';
import fs from 'node:fs';
const out = process.argv[2] ?? '/tmp/hooks.jsonl';
http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    fs.appendFileSync(out, JSON.stringify({ at: Date.now(), url: req.url, auth: req.headers.authorization ? 'present' : 'missing', body: safe(body) }) + '\n');
    res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
  });
}).listen(7601, '127.0.0.1', () => console.log('capture on 7601 ->', out));
function safe(s: string) { try { return JSON.parse(s); } catch { return s; } }
