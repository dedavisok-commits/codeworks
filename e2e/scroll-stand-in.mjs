/* global process */
// A stand-in for Claude Code's full-screen view, for e2e/terminal-tablet-scroll.spec.ts: it takes the alternate screen
// and the mouse (SGR reports, every event), as Claude Code does, and scrolls its own list of 300 rows with the mouse
// wheel (one row a step), Page Up and Page Down (half a screen) and Ctrl+End (to the bottom), the keys Claude Code names
// on its screen. Its top line says which row is at the top; every other key it gets, and every mouse button press, is
// counted on the last line, so the spec can tell a scroll from typing or a click. Ends on Ctrl+C.
const ROWS = 300;
let top = ROWS;
let typed = 0;
let clicks = 0;
const out = process.stdout;
const height = () => (out.rows || 24) - 2;
const bottom = () => Math.max(0, ROWS - height());
const draw = () => {
  top = Math.min(Math.max(0, top), bottom());
  let s = '\x1b[H\x1b[2J';
  s += `top=${top + 1}\r\n`;
  for (let i = 0; i < height() - 1; i++) s += `stand-in row ${top + i + 1}\r\n`;
  s += `typed=${typed} clicks=${clicks}`;
  out.write(s);
};
out.write('\x1b[?1049h\x1b[?1003h\x1b[?1006h\x1b[?25l');
top = bottom();
draw();
process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  let rest = d;
  const take = (re) => { const m = re.exec(rest); if (!m) return null; rest = rest.slice(m[0].length); return m; };
  while (rest.length) {
    let m;
    if ((m = take(/^\x1b\[<(\d+);\d+;\d+[Mm]/))) { const b = Number(m[1]); if (b === 64) top--; else if (b === 65) top++; else if (!(b & 32) && m[0].endsWith('M')) clicks++; continue; }
    if (take(/^\x1b\[5~/)) { top -= Math.floor(height() / 2); continue; }
    if (take(/^\x1b\[6~/)) { top += Math.floor(height() / 2); continue; }
    if (take(/^\x1b\[1;5F/)) { top = bottom(); continue; }
    if (take(/^\x1b\[[IO]/)) continue; // focus reports
    if (rest[0] === '\x03') { out.write('\x1b[?1003l\x1b[?1006l\x1b[?1049l\x1b[?25h'); process.exit(0); }
    rest = rest.slice(1);
    typed++;
  }
  draw();
});
out.on('resize', draw);
