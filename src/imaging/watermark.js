import sharp from 'sharp';
import fs from 'node:fs';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));

// Substitui {evento}, {data}, {local}, {fotografo}, {instagram}, {site} no texto da marca d'água.
export function fillTemplate(tpl, ctx) {
  return String(tpl || '').replace(/\{(\w+)\}/g, (_, k) => (ctx[k] ?? ''));
}

const GRAV = {
  northwest: ['start', 0.03, 0.06], north: ['middle', 0.5, 0.06], northeast: ['end', 0.97, 0.06],
  west: ['start', 0.03, 0.5], centre: ['middle', 0.5, 0.5], center: ['middle', 0.5, 0.5], east: ['end', 0.97, 0.5],
  southwest: ['start', 0.03, 0.96], south: ['middle', 0.5, 0.96], southeast: ['end', 0.97, 0.96],
};

// Gera as camadas (para sharp.composite) da marca d'água: texto em SVG e logo PNG opcional.
// wm = { texto, logoPath, opacidade (0..100), posicao, escala (0.5..3), modo: 'canto'|'repetir' }
export async function watermarkLayers(width, height, wm, ctx) {
  if (!wm || (!wm.texto && !wm.logoPath)) return [];
  const opacity = Math.max(0, Math.min(100, wm.opacidade ?? 60)) / 100;
  const scale = Number(wm.escala) || 1;
  const pos = GRAV[wm.posicao] ? wm.posicao : 'southeast';
  const layers = [];
  const text = fillTemplate(wm.texto, ctx).trim();
  const fontSize = Math.max(10, Math.round(Math.min(width, height) * 0.03 * scale));
  if (text) {
    let svg;
    if (wm.modo === 'repetir') {
      const tw = Math.round(text.length * fontSize * 0.62 + fontSize * 3);
      const th = fontSize * 5;
      svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
<defs><pattern id="p" width="${tw}" height="${th}" patternUnits="userSpaceOnUse" patternTransform="rotate(-30)">
<text x="0" y="${fontSize * 1.5}" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="${fontSize}" font-weight="700" fill="#fff" fill-opacity="${opacity * 0.55}" stroke="#000" stroke-opacity="${opacity * 0.25}" stroke-width="${Math.max(1, fontSize / 24)}">${esc(text)}</text>
</pattern></defs><rect width="100%" height="100%" fill="url(#p)"/></svg>`;
    } else {
      const [anchor, fx, fy] = GRAV[pos];
      const x = Math.round(width * fx), y = Math.round(height * fy);
      svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
<text x="${x + Math.max(1, fontSize / 14)}" y="${y + Math.max(1, fontSize / 14)}" text-anchor="${anchor}" dominant-baseline="middle" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="${fontSize}" font-weight="700" fill="#000" fill-opacity="${opacity * 0.5}">${esc(text)}</text>
<text x="${x}" y="${y}" text-anchor="${anchor}" dominant-baseline="middle" font-family="DejaVu Sans, Helvetica, Arial, sans-serif" font-size="${fontSize}" font-weight="700" fill="#fff" fill-opacity="${opacity}">${esc(text)}</text></svg>`;
    }
    layers.push({ input: Buffer.from(svg), top: 0, left: 0 });
  }
  if (wm.logoPath && fs.existsSync(wm.logoPath)) {
    const logoW = Math.max(16, Math.round(Math.min(width, height) * 0.18 * scale));
    const alpha = Math.round(opacity * 255);
    const logo = await sharp(wm.logoPath).resize({ width: logoW }).ensureAlpha()
      .composite([{ input: Buffer.from([255, 255, 255, alpha]), raw: { width: 1, height: 1, channels: 4 }, tile: true, blend: 'dest-in' }])
      .png().toBuffer();
    const meta = await sharp(logo).metadata();
    // o logo fica junto do texto (acima dele se o texto está embaixo, abaixo se está em cima)
    const [, fx, fy] = GRAV[pos];
    const margin = Math.round(Math.min(width, height) * 0.03);
    const lw = meta.width, lh = meta.height;
    let left = fx < 0.4 ? margin : fx > 0.6 ? width - lw - margin : Math.round((width - lw) / 2);
    let top;
    if (text && wm.modo !== 'repetir') {
      const ty = height * fy;
      top = fy > 0.6 ? Math.round(ty - fontSize * 0.8 - lh - margin * 0.3) : Math.round(ty + fontSize * 0.8 + margin * 0.3);
    } else {
      top = fy < 0.4 ? margin : fy > 0.6 ? height - lh - margin : Math.round((height - lh) / 2);
    }
    left = Math.max(0, Math.min(width - lw, left));
    top = Math.max(0, Math.min(height - lh, top));
    layers.push({ input: logo, left, top });
  }
  return layers;
}

// Camada da moldura: PNG com transparência. modo 'cobrir' estica para o tamanho da foto; 'canto' coloca um selo do patrocinador.
export async function frameLayer(width, height, frame) {
  if (!frame || !frame.path || !fs.existsSync(frame.path)) return null;
  if (frame.modo === 'canto') {
    const w = Math.max(16, Math.round(width * (Number(frame.escala) || 0.25)));
    const input = await sharp(frame.path).resize({ width: w, height: Math.round(height * 0.9), fit: 'inside' }).png().toBuffer();
    return { input, gravity: frame.posicao || 'southeast' };
  }
  const input = await sharp(frame.path).resize({ width, height, fit: 'fill' }).png().toBuffer();
  return { input, top: 0, left: 0 };
}
