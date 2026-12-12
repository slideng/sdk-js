// The public types use DOM types (RTCPeerConnection, MediaStream...). Make sure consumers get them even in Node-only projects.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
for (const f of readdirSync('dist').filter((n) => /\.d\.c?ts$/.test(n))) {
  const p = `dist/${f}`, s = readFileSync(p, 'utf8');
  if (!s.includes('reference lib="dom"')) writeFileSync(p, `/// <reference lib="dom" />\n${s}`);
}
