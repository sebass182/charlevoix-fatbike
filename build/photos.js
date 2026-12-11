// Réduit les photos du survol (sans métadonnées EXIF/GPS) : node build/photos.js <dossier source>
const sharp = require('sharp'), fs = require('fs'), path = require('path');
const src = process.argv[2], out = path.join(__dirname, '..', 'docs', 'photos');
const list = ['20240602_231601827','20240604_231002878','20240605_004234828','20240606_001318545','20240606_183124029','20240606_190706369','20240606_202407674','20240722_173329501','20240722_183929469','20241004_163824784','20241004_165002035','20250603_212426916-EFFECTS','20250603_231314501','20250731_195854926','20250731_201557025','20250731_213804287','20250801_202548325','20260709_220449773','20260709_220527375','20260709_221424653','20260709_231125375','20260711_000329048','20260711_223212063','20260712_004346592','20260712_004840322.MP','20260715_203007126','20260717_212501964.MP','20260717_212541839', '20240602_231326036','20240602_231534228','20240606_204915348','20240606_205622752','20240606_211842425','20240606_212008012','20241001_224339963.NIGHT~2','20250603_195923731','20250603_205828272','20250603_215033247','20250603_230324112.MP','20250728_175947240','20250728_210638844','20250728_213818815','20250728_220925476','20250801_192030888','20250801_203325083','20250801_212120515','20250801_213144406','20260706_211331490','20260706_211626225','20260708_213324447','20260709_003034365.MP'];
fs.mkdirSync(out, { recursive: true });
(async () => {
  const thumbs = [];
  for (const [i, n] of list.entries()) {
    const f = path.join(src, `PXL_${n}.jpg`), id = n.slice(0, 15);
    await sharp(f).rotate().resize(2560, 2560, { fit: 'inside' }).webp({ quality: 76 }).toFile(path.join(out, id + '.webp'));
    thumbs.push({ input: await sharp(f).rotate().resize(240, 240, { fit: 'cover' }).composite([{ input: Buffer.from(`<svg width="240" height="26"><rect width="240" height="26"/><text x="4" y="19" fill="#fff" font-size="16">${id}</text></svg>`), top: 0, left: 0 }]).jpeg().toBuffer(), left: (i % 7) * 240, top: Math.floor(i / 7) * 240 });
  }
  await sharp({ create: { width: 1680, height: Math.ceil(list.length / 7) * 240, channels: 3, background: '#000' } }).composite(thumbs).jpeg().toFile(process.argv[3]);
})();
