// Trace de côte Baie-Saint-Paul → Baie-Sainte-Catherine (OpenStreetMap) : node build/coast.js coast.json
const fs = require('fs'), path = require('path');
const ways = JSON.parse(fs.readFileSync(process.argv[2])).elements;
const key = p => p.lat.toFixed(7) + ',' + p.lon.toFixed(7);
// les ways de côte sont orientés : on les chaîne bout à bout
const byStart = new Map(ways.map(w => [key(w.geometry[0]), w]));
const ends = new Set(ways.map(w => key(w.geometry.at(-1))));
const seen = new Set(), chains = [];
for (const w of [...ways.filter(w => !ends.has(key(w.geometry[0]))), ...ways]) {
  let c = [], x = w;
  while (x && !seen.has(x.id)) { seen.add(x.id); c.push(...x.geometry.slice(c.length ? 1 : 0)); x = byStart.get(key(x.geometry.at(-1))); }
  if (c.length) chains.push(c);
}
const m = (a, b) => Math.hypot((a.lon - b.lon) * 75000, (a.lat - b.lat) * 111200);
const A = { lat: 47.437, lon: -70.502 }, B = { lat: 48.108, lon: -69.722 };
const near = (c, p) => c.reduce((best, q, i) => m(q, p) < best[1] ? [i, m(q, p)] : best, [0, Infinity]);
const best = chains.map(c => ({ c, a: near(c, A), b: near(c, B) })).sort((x, y) => x.a[1] + x.b[1] - y.a[1] - y.b[1])[0];
console.log('chaînes', chains.length, 'écarts (m)', best.a[1] | 0, best.b[1] | 0, 'indices', best.a[0], best.b[0]);
let c = best.a[0] < best.b[0] ? best.c.slice(best.a[0], best.b[0] + 1) : best.c.slice(best.b[0], best.a[0] + 1).reverse();
const out = [c[0]];
for (const p of c) if (m(p, out.at(-1)) > 60) out.push(p);
const coords = out.map(p => [+p.lon.toFixed(5), +p.lat.toFixed(5)]);
console.log(coords.length, 'points,', (out.reduce((s, p, i) => i ? s + m(p, out[i - 1]) : 0, 0) / 1000).toFixed(0), 'km');
fs.writeFileSync(path.join(__dirname, '..', 'docs', 'cote.json'), JSON.stringify(coords));
