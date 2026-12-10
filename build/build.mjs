// Construit les tuiles : image à marée basse et image à marée haute.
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
const gH = await mosaic(HIGH, 'B03', 1, Uint16Array);
const nH = await mosaic(HIGH, 'B08', 1, Uint16Array);

const N = W * H;
const waterH = new Uint8Array(N);
for (let i = 0; i < N; i++) {
  // NDWI : eau si le vert domine l'infrarouge
  if (gH[i] && (gH[i] - nH[i]) / (gH[i] + nH[i]) > 0.0) waterH[i] = 1;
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

fs.mkdirSync('../docs', { recursive: true });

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
