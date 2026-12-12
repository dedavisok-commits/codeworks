/* global process */
// A stand-in for Claude Code's login prompt, for e2e/terminal-ctrlv.spec.ts: it turns on bracketed paste (as Claude
// Code's prompt does), prints "Paste code here if prompted >" and shows every byte it gets as hex, one "GOT <hex>" line
// per read, so the spec can tell a paste (bracketed, once) from the Ctrl+V key (byte 16). No Claude login runs.
const out = process.stdout;
out.write('\x1b[?2004h');
out.write(' Paste code here if prompted > \r\n');
process.stdin.setRawMode(true);
process.stdin.on('data', (d) => { out.write(`GOT ${Buffer.from(d).toString('hex')}\r\n`); });
