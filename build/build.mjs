// Construit les tuiles : image à marée basse, image à marée haute, estran par secteur continu.
import fs from 'fs';
import { fromUrl } from 'geotiff';
import proj4 from 'proj4';
import sharp from 'sharp';

const LOW = '2024/9/S2B_{t}_20240918_0_L2A'; // ~0,64 m à Saint-Joseph-de-la-Rive
const HIGH = '2024/8/S2B_{t}_20240829_0_L2A'; // ~3,64 m
const MGRS = ['19TCN', '19TDN', '19UCP', '19UDP'];
const url = (scene, t, band) => {
  const [, z, lat, sq] = t.match(/(\d\d)(\w)(\w\w)/);
  const [y, m, name] = scene.split('/');
  return `https://sentinel-cogs.s3.us-west-2.amazonaws.com/sentinel-s2-l2a-cogs/${z}/${lat}/${sq}/${y}/${m}/${name.replace('{t}', t)}/${band}.tif`;
};
proj4.defs('U19', '+proj=utm +zone=19 +datum=WGS84');
const toU = proj4('WGS84', 'U19');

const BBOX = [-70.65, 47.26, -69.68, 48.15];
// Milieu du fleuve : on garde seulement la rive nord et l'île aux Coudres.
const MID = [[-70.65, 47.15], [-70.45, 47.27], [-70.30, 47.355], [-70.10, 47.45], [-69.95, 47.575], [-69.84, 47.70], [-69.74, 47.90], [-69.64, 48.16]];

const corners = [];
for (let i = 0; i <= 10; i++) for (let j = 0; j <= 10; j++)
  corners.push(toU.forward([BBOX[0] + (BBOX[2] - BBOX[0]) * i / 10, BBOX[1] + (BBOX[3] - BBOX[1]) * j / 10]));
const x0 = Math.floor(Math.min(...corners.map(c => c[0])) / 10) * 10;
const x1 = Math.ceil(Math.max(...corners.map(c => c[0])) / 10) * 10;
const y0 = Math.floor(Math.min(...corners.map(c => c[1])) / 10) * 10;
const y1 = Math.ceil(Math.max(...corners.map(c => c[1])) / 10) * 10;
const W = (x1 - x0) / 10, H = (y1 - y0) / 10;
console.log('grille', W, H);

async function mosaic(scene, band, channels, Type) {
  const out = new Type(W * H * channels);
  for (const t of MGRS) {
    const img = await (await fromUrl(url(scene, t, band))).getImage();
    const [ox, oy] = img.getOrigin(), [rx] = img.getResolution();
    if (rx !== 10) throw new Error('résolution ' + rx);
    const left = Math.round((x0 - ox) / 10), top = Math.round((oy - y1) / 10);
    const win = [Math.max(0, left), Math.max(0, top), Math.min(img.getWidth(), left + W), Math.min(img.getHeight(), top + H)];
    if (win[0] >= win[2] || win[1] >= win[3]) continue;
    const data = await img.readRasters({ window: win, interleave: true });
    const w = win[2] - win[0], h = win[3] - win[1];
    for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) {
      const s = (r * w + c) * channels, d = ((r + win[1] - top) * W + c + win[0] - left) * channels;
      let any = 0; for (let k = 0; k < channels; k++) any |= data[s + k];
      if (any) for (let k = 0; k < channels; k++) out[d + k] = data[s + k];
    }
    console.log(scene.slice(0, 6), band, t, 'ok');
  }
  return out;
}

const lowRGB = await mosaic(LOW, 'TCI', 3, Uint8Array);
const highRGB = await mosaic(HIGH, 'TCI', 3, Uint8Array);
const gL = await mosaic(LOW, 'B03', 1, Uint16Array);
const nL = await mosaic(LOW, 'B08', 1, Uint16Array);
const gH = await mosaic(HIGH, 'B03', 1, Uint16Array);
const nH = await mosaic(HIGH, 'B08', 1, Uint16Array);

// Masque rive nord
const midU = MID.map(p => toU.forward(p));
const limitX = new Float64Array(H).fill(Infinity);
for (let r = 0; r < H; r++) {
  const y = y1 - (r + 0.5) * 10;
  for (let i = 1; i < midU.length; i++) {
    const [ax, ay] = midU[i - 1], [bx, by] = midU[i];
    if (y >= ay && y <= by) limitX[r] = ax + (bx - ax) * (y - ay) / (by - ay);
  }
}

const N = W * H;
const waterH = new Uint8Array(N), waterL = new Uint8Array(N);
for (let i = 0; i < N; i++) {
  // NDWI : eau si le vert domine l'infrarouge
  if (gH[i] && (gH[i] - nH[i]) / (gH[i] + nH[i]) > 0.0) waterH[i] = 1;
  if (gL[i] && (gL[i] - nL[i]) / (gL[i] + nL[i]) > 0.05) waterL[i] = 1;
}

const stack = new Int32Array(N);
function flood(mask, labels, start, id) {
  let sp = 0, count = 0; stack[sp++] = start; labels[start] = id;
  const cells = [];
  while (sp) {
    const i = stack[--sp]; cells.push(i); count++;
    const c = i % W, r = (i / W) | 0;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      const cc = c + dc, rr = r + dr;
      if (cc < 0 || rr < 0 || cc >= W || rr >= H) continue;
      const j = rr * W + cc;
      if (mask[j] && !labels[j]) { labels[j] = id; stack[sp++] = j; }
    }
  }
  return cells;
}

// Le fleuve = plus grand plan d'eau à marée haute (élimine lacs et ombres)
const wl = new Int32Array(N);
let river = 0, best = 0, id = 0;
for (let i = 0; i < N; i++) if (waterH[i] && !wl[i]) { const n = flood(waterH, wl, i, ++id).length; if (n > best) { best = n; river = id; } }

const estran = new Uint8Array(N);
for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) {
  const i = r * W + c;
  if (wl[i] === river && !waterL[i] && gL[i] && x0 + (c + 0.5) * 10 < limitX[r]) estran[i] = 1;
}

// Secteurs continus : trous de moins de ~30 m tolérés
const grown = new Uint8Array(N);
for (let r = 2; r < H - 2; r++) for (let c = 2; c < W - 2; c++) if (estran[r * W + c])
  for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) grown[(r + dr) * W + c + dc] = 1;
const gl = new Int32Array(N);
const comps = [];
id = 0;
for (let i = 0; i < N; i++) if (grown[i] && !gl[i]) {
  const cells = flood(grown, gl, i, ++id).filter(j => estran[j]);
  comps.push({ id, cells });
}
const far = (cells, from) => {
  let b = from, bd = -1;
  for (const j of cells) { const d = (j % W - from % W) ** 2 + (((j / W) | 0) - ((from / W) | 0)) ** 2; if (d > bd) { bd = d; b = j; } }
  return [b, Math.sqrt(bd) * 10];
};
const toLL = j => toU.inverse([x0 + (j % W + 0.5) * 10, y1 - (((j / W) | 0) + 0.5) * 10]);
const segs = comps.map(s => {
  const [a] = far(s.cells, s.cells[0]); const [, len] = far(s.cells, a);
  return { ...s, len, ha: s.cells.length / 100 };
}).filter(s => s.ha >= 1 && s.len >= 250).sort((a, b) => b.len - a.len);

const PAL = [[255, 214, 10], [255, 69, 58], [48, 209, 88], [255, 55, 200], [255, 149, 0], [0, 230, 255], [191, 90, 242], [190, 255, 60]];
const color = new Uint8Array(N); // 0 = rien
const features = segs.map((s, k) => {
  const ci = k % PAL.length;
  for (const j of s.cells) color[j] = ci + 1;
  const mx = s.cells.reduce((a, j) => a + j % W, 0) / s.cells.length, my = s.cells.reduce((a, j) => a + ((j / W) | 0), 0) / s.cells.length;
  let anchor = s.cells[0], bd = Infinity;
  for (const j of s.cells) { const d = (j % W - mx) ** 2 + (((j / W) | 0) - my) ** 2; if (d < bd) { bd = d; anchor = j; } }
  const lons = [], lats = [];
  const bb = [180, 90, -180, -90];
  for (const j of s.cells) { const [lo, la] = toLL(j); bb[0] = Math.min(bb[0], lo); bb[1] = Math.min(bb[1], la); bb[2] = Math.max(bb[2], lo); bb[3] = Math.max(bb[3], la); }
  return { type: 'Feature', geometry: { type: 'Point', coordinates: toLL(anchor) }, properties: { n: k + 1, km: +(s.len / 1000).toFixed(1), ha: Math.round(s.ha), color: `rgb(${PAL[ci]})`, bbox: bb } };
});
fs.mkdirSync('../docs', { recursive: true });
fs.writeFileSync('../docs/segments.json', JSON.stringify({ type: 'FeatureCollection', features }));
console.log('secteurs', features.length, features.slice(0, 12).map(f => f.properties.km));

// Images satellite gardées seulement près de la côte (< 400 m du fleuve), le reste montre la HD
{
  const near = new Uint8Array(N);
  let front = [];
  for (let i = 0; i < N; i++) if (wl[i] === river) { near[i] = 1; front.push(i); }
  for (let d = 0; d < 40; d++) {
    const next = [];
    for (const i of front) for (const j of [i - 1, i + 1, i - W, i + W]) if (j >= 0 && j < N && !near[j]) { near[j] = 1; next.push(j); }
    front = next;
  }
  for (let i = 0; i < N; i++) if (!near[i]) lowRGB.fill(0, i * 3, i * 3 + 3), highRGB.fill(0, i * 3, i * 3 + 3);
}

// Tuiles Web Mercator
const lon2x = (l, z) => (l + 180) / 360 * 2 ** z;
const lat2y = (l, z) => (1 - Math.asinh(Math.tan(l * Math.PI / 180)) / Math.PI) / 2 * 2 ** z;
const y2lat = (y, z) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 2 ** z))) * 180 / Math.PI;

async function tiles(name, maxZ, sample, ext) {
  let total = 0;
  for (let z = 9; z <= maxZ; z++) {
    for (let tx = Math.floor(lon2x(BBOX[0], z)); tx <= Math.floor(lon2x(BBOX[2], z)); tx++)
      for (let ty = Math.floor(lat2y(BBOX[3], z)); ty <= Math.floor(lat2y(BBOX[1], z)); ty++) {
        const buf = Buffer.alloc(256 * 256 * 4);
        // Grille de reprojection 17×17, interpolée
        const G = 16, gx = [], gy = [];
        for (let j = 0; j <= G; j++) for (let i = 0; i <= G; i++) {
          const [ux, uy] = toU.forward([(tx + i / G) / 2 ** z * 360 - 180, y2lat(ty + j / G, z)]);
          gx.push((ux - x0) / 10); gy.push((y1 - uy) / 10);
        }
        let any = false;
        for (let py = 0; py < 256; py++) for (let px = 0; px < 256; px++) {
          const u = (px + 0.5) / 256 * G, v = (py + 0.5) / 256 * G, i = u | 0, j = v | 0, fu = u - i, fv = v - j, a = j * (G + 1) + i, b = a + G + 1;
          const sx = (gx[a] * (1 - fu) + gx[a + 1] * fu) * (1 - fv) + (gx[b] * (1 - fu) + gx[b + 1] * fu) * fv;
          const sy = (gy[a] * (1 - fu) + gy[a + 1] * fu) * (1 - fv) + (gy[b] * (1 - fu) + gy[b + 1] * fu) * fv;
          if (sx < 0 || sy < 0 || sx >= W || sy >= H) continue;
          // à petit zoom, on suréchantillonne pour garder l'estran étroit visible
          const step = Math.max(1, 2 ** (14 - z));
          if (sample(sx, sy, step, buf, (py * 256 + px) * 4)) any = true;
        }
        if (!any) continue;
        const dir = `../docs/tiles/${name}/${z}/${tx}`;
        fs.mkdirSync(dir, { recursive: true });
        const img = sharp(buf, { raw: { width: 256, height: 256, channels: 4 } });
        await (ext === 'png' ? img.png() : img.webp({ quality: 82 })).toFile(`${dir}/${ty}.${ext}`);
        total++;
      }
    console.log(name, 'z' + z);
  }
  console.log(name, total, 'tuiles');
}
const rgb = src => (sx, sy, step, buf, o) => {
  const c = Math.min(W - 2, Math.max(0, sx - 0.5)), r = Math.min(H - 2, Math.max(0, sy - 0.5));
  const ci = c | 0, ri = r | 0, fc = c - ci, fr = r - ri, p = (ri * W + ci) * 3;
  if (![p, p + 3, p + W * 3, p + W * 3 + 3].every(q => src[q] | src[q + 1] | src[q + 2])) return false;
  for (let k = 0; k < 3; k++) {
    const v = (src[p + k] * (1 - fc) + src[p + 3 + k] * fc) * (1 - fr) + (src[p + W * 3 + k] * (1 - fc) + src[p + W * 3 + 3 + k] * fc) * fr;
    buf[o + k] = Math.min(255, v * 1.12);
  }
  buf[o + 3] = 255; return true;
};
await tiles('basse', 14, rgb(lowRGB), 'webp');
await tiles('haute', 14, rgb(highRGB), 'webp');
await tiles('estran', 14, (sx, sy, step, buf, o) => {
  let k = color[(sy | 0) * W + (sx | 0)];
  if (!k && step > 1) {
    const h = Math.min(8, step >> 1);
    for (let dy = -h; dy <= h && !k; dy += 2) for (let dx = -h; dx <= h && !k; dx += 2) {
      const x = (sx + dx) | 0, y = (sy + dy) | 0;
      if (x >= 0 && y >= 0 && x < W && y < H) k = color[y * W + x];
    }
  }
  if (!k) return false;
  const p = PAL[k - 1]; buf[o] = p[0]; buf[o + 1] = p[1]; buf[o + 2] = p[2]; buf[o + 3] = 255; return true;
}, 'png');
