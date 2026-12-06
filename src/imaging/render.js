import sharp from 'sharp';
import { applyCubeToBuffer, buildComposite, isIdentityColor } from './lut.js';
import { watermarkLayers, frameLayer } from './watermark.js';

sharp.cache({ memory: 256, files: 0 });

const RATIOS = { '1:1': 1, '4:5': 4 / 5, '5:4': 5 / 4, '9:16': 9 / 16, '16:9': 16 / 9, '3:2': 3 / 2, '2:3': 2 / 3 };
export const CROP_RATIOS = Object.keys(RATIOS);

const compositeCache = new Map();
function compositeFor(params, cube, cubeKey) {
  const key = JSON.stringify([params.exposicao, params.temperatura, params.contraste, params.saturacao, params.realces, params.sombras, params.brancos, params.pretos, params.lutIntensidade, cubeKey]);
  let c = compositeCache.get(key);
  if (!c) {
    c = buildComposite({ ...params, lut: cube }, 33);
    compositeCache.set(key, c);
    if (compositeCache.size > 50) compositeCache.delete(compositeCache.keys().next().value);
  }
  return c;
}

// Maior retângulo com a mesma proporção que cabe dentro da imagem girada (para endireitar sem bordas pretas).
export function inscribedRect(w, h, graus) {
  const a = Math.abs(graus) * Math.PI / 180;
  if (!a) return { left: 0, top: 0, width: w, height: h };
  const sin = Math.sin(a), cos = Math.cos(a);
  const W = Math.round(w * cos + h * sin), H = Math.round(w * sin + h * cos);
  // fator de escala s tal que o retângulo (s·w × s·h) centrado cabe na imagem girada
  const s = Math.min(1 / (cos + (h / w) * sin), 1 / ((w / h) * sin + cos));
  const cw = Math.floor(w * s), ch = Math.floor(h * s);
  return { left: Math.floor((W - cw) / 2), top: Math.floor((H - ch) / 2), width: cw, height: ch };
}

// Endireita a foto (ângulo em graus, -15..15) e corta as bordas. Devolve um TIFF sem compressão (sem perda).
export async function straighten(input, graus) {
  const m = await orientedSize(input);
  const rot = await sharp(input, { failOn: 'none' }).autoOrient().rotate(graus, { background: '#000' }).raw().toBuffer({ resolveWithObject: true });
  const r = inscribedRect(m.width, m.height, graus);
  r.left = Math.min(r.left, rot.info.width - r.width); r.top = Math.min(r.top, rot.info.height - r.height);
  return sharp(rot.data, { raw: { width: rot.info.width, height: rot.info.height, channels: rot.info.channels } }).extract(r).tiff({ compression: 'none' }).toBuffer();
}

// Escolhe a moldura pela orientação da SAÍDA: { horizontal, vertical } ou uma moldura só.
export function pickFrame(frame, width, height) {
  if (!frame) return null;
  if (!('horizontal' in frame) && !('vertical' in frame)) return frame;
  const vertical = height > width;
  const own = vertical ? frame.vertical : frame.horizontal;
  if (own) return own;
  const other = vertical ? frame.horizontal : frame.vertical;
  // moldura da outra orientação só serve como selo; esticada distorceria
  return other && other.modo === 'canto' ? other : null;
}

export async function orientedSize(input) {
  const m = await sharp(input).metadata();
  const swap = (m.orientation || 1) >= 5;
  return { width: swap ? m.height : m.width, height: swap ? m.width : m.height, meta: m };
}

// Calcula o retângulo de recorte (em pixels da imagem já orientada).
// recorte = { x,y,w,h } normalizados 0..1, ou { proporcao: '4:5', modo: 'centro'|'atencao' }.
export async function cropRect(input, recorte, size) {
  if (!recorte) return null;
  const { width: W, height: H } = size || await orientedSize(input);
  if (recorte.w && recorte.h) {
    const left = Math.round(Math.max(0, Math.min(1, recorte.x || 0)) * W);
    const top = Math.round(Math.max(0, Math.min(1, recorte.y || 0)) * H);
    const width = Math.max(1, Math.min(W - left, Math.round(recorte.w * W)));
    const height = Math.max(1, Math.min(H - top, Math.round(recorte.h * H)));
    return { left, top, width, height };
  }
  const a = RATIOS[recorte.proporcao];
  if (!a) return null;
  let bw, bh;
  if (W / H > a) { bh = H; bw = Math.round(H * a); } else { bw = W; bh = Math.round(W / a); }
  const zoom = Math.max(0.3, Math.min(1, Number(recorte.zoom) || 1));
  if (zoom < 1) { bw = Math.round(bw * zoom); bh = Math.round(bh * zoom); }
  let left = Math.round((W - bw) / 2), top = Math.round((H - bh) / 2);
  if (recorte.modo === 'atencao') {
    // procura a região de interesse (pele, cor, contraste) numa cópia pequena e leva a posição para o original
    const small = await sharp(input).autoOrient().resize({ width: 800, height: 800, fit: 'inside' }).toBuffer({ resolveWithObject: true });
    const s = small.info.width / W;
    const sw = Math.max(1, Math.round(bw * s)), sh = Math.max(1, Math.round(bh * s));
    const r = await sharp(small.data).resize(sw, sh, { fit: 'cover', position: sharp.strategy.attention }).toBuffer({ resolveWithObject: true });
    left = Math.round(Math.abs(r.info.cropOffsetLeft || 0) / s);
    top = Math.round(Math.abs(r.info.cropOffsetTop || 0) / s);
    left = Math.max(0, Math.min(W - bw, left)); top = Math.max(0, Math.min(H - bh, top));
  }
  return { left, top, width: bw, height: bh };
}

/**
 * Gera uma versão a partir do ORIGINAL (o original nunca é alterado).
 * opts: { input, params, cube, cubeKey, frame, watermark, ctx, maxSize, quality, exif }
 */
export async function render(opts) {
  const { params = {}, cube = null, cubeKey = null, frame = null, watermark = null, ctx = {}, maxSize = null, quality = 96, exif = null } = opts;
  let input = opts.input;
  const ang = Number(params.angulo) || 0;
  if (ang) input = await straighten(input, Math.max(-15, Math.min(15, ang)));
  const size = await orientedSize(input);
  const rect = await cropRect(input, params.recorte, size);

  let a = sharp(input, { failOn: 'none' }).autoOrient();
  if (rect) a = a.extract(rect);
  if (maxSize) a = a.resize({ width: maxSize, height: maxSize, fit: 'inside', withoutEnlargement: true });
  const { data, info } = await a.removeAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });

  if (!isIdentityColor({ ...params, lut: cube })) {
    applyCubeToBuffer(data, info.channels, compositeFor(params, cube, cubeKey));
  }

  let b = sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } });
  const nit = Number(params.nitidez) || 0;
  if (nit > 0) b = b.sharpen({ sigma: 0.5 + (Math.min(100, nit) / 100) * 1.5 });
  const layers = [];
  const fl = await frameLayer(info.width, info.height, pickFrame(frame, info.width, info.height));
  if (fl) { const { inset, ...l } = fl; layers.push(l); }
  layers.push(...await watermarkLayers(info.width, info.height, watermark, ctx, fl?.inset));
  if (params.vinheta) {
    const v = Math.max(0, Math.min(100, Number(params.vinheta))) / 100;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${info.width}" height="${info.height}"><defs><radialGradient id="g" cx="50%" cy="50%" r="75%"><stop offset="55%" stop-color="#000" stop-opacity="0"/><stop offset="100%" stop-color="#000" stop-opacity="${v * 0.75}"/></radialGradient></defs><rect width="100%" height="100%" fill="url(#g)"/></svg>`;
    layers.unshift({ input: Buffer.from(svg), top: 0, left: 0 });
  }
  if (layers.length) b = b.composite(layers);
  if (exif) b = b.withExif(exif);
  const out = await b.withIccProfile('srgb')
    .jpeg({ quality, chromaSubsampling: quality >= 90 ? '4:4:4' : '4:2:0', mozjpeg: false })
    .toBuffer({ resolveWithObject: true });
  return { buffer: out.data, width: out.info.width, height: out.info.height };
}

export async function thumbnail(input, size, params = {}, cube = null, cubeKey = null) {
  return render({ input, params, cube, cubeKey, maxSize: size, quality: 82 });
}
