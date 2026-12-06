// Molduras-modelo geradas pela plataforma, uma horizontal e uma vertical, no tamanho da A7II (6000×3376 e 3376×6000).
import sharp from 'sharp';
import fs from 'node:fs';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const FONT = 'DejaVu Sans, Helvetica, Arial, sans-serif';
export const ESTILOS = { faixa: 'Faixa embaixo', borda: 'Borda fina com etiqueta', cantos: 'Cantos (selo do patrocinador)', patrocinadores: 'Faixa com logos dos patrocinadores' };

export async function frameTemplate({ width, height, estilo = 'faixa', cor = '#111111', corTexto = '#ffffff', titulo = '', subtitulo = '', patrocinador = '', logoPath = null, logos = [] }) {
  const m = Math.min(width, height);
  const vertical = height > width;
  let svg;
  const extra = []; // camadas além do SVG (logos dos patrocinadores)
  if (estilo === 'patrocinadores') {
    // faixa na base com os logos lado a lado, em células iguais; na vertical, mais de 4 logos vão em duas linhas
    const n = Math.max(1, logos.length), rows = vertical && n > 4 ? 2 : 1, perRow = Math.ceil(n / rows);
    const rowH = Math.round(height * (vertical ? 0.075 : 0.1)), bh = rowH * rows + Math.round(rowH * 0.3), pad = Math.round(m * 0.03);
    const y0 = height - bh, cellW = (width - pad * 2) / perRow;
    svg = `<rect y="${y0}" width="${width}" height="${bh}" fill="${cor}" fill-opacity=".94"/>
      <rect y="${y0}" width="${width}" height="${Math.max(2, Math.round(bh * 0.03))}" fill="${corTexto}" fill-opacity=".5"/>
      ${logos.length ? '' : `<text x="${width / 2}" y="${y0 + bh * 0.6}" text-anchor="middle" font-family="${FONT}" font-weight="800" font-size="${Math.round(rowH * 0.32)}" fill="${corTexto}">${esc(patrocinador || titulo)}</text>`}`;
    for (let i = 0; i < logos.length; i++) {
      if (!fs.existsSync(logos[i])) continue;
      const r = Math.floor(i / perRow), inRow = r === rows - 1 ? n - perRow * (rows - 1) : perRow, c = i - r * perRow;
      const rowPad = (width - pad * 2 - cellW * inRow) / 2; // a última linha incompleta fica centrada
      const logo = await sharp(logos[i]).resize({ width: Math.round(cellW * 0.78), height: Math.round(rowH * 0.72), fit: 'inside' }).png().toBuffer();
      const lm = await sharp(logo).metadata();
      extra.push({ input: logo, left: Math.round(pad + rowPad + cellW * c + (cellW - lm.width) / 2), top: Math.round(y0 + rowH * 0.15 + rowH * r + (rowH - lm.height) / 2) });
    }
  } else if (estilo === 'borda') {
    const b = Math.round(m * 0.018), fs1 = Math.round(m * 0.03);
    const lw = Math.round(Math.min(width * 0.8, (titulo.length + 4) * fs1 * 0.62));
    svg = `<rect x="${b / 2}" y="${b / 2}" width="${width - b}" height="${height - b}" fill="none" stroke="${cor}" stroke-width="${b}"/>
      <rect x="${b}" y="${height - b - fs1 * 2}" width="${lw}" height="${fs1 * 2}" fill="${cor}"/>
      <text x="${b + fs1}" y="${height - b - fs1 * 0.65}" font-family="${FONT}" font-weight="700" font-size="${fs1}" fill="${corTexto}">${esc(titulo)}</text>
      ${patrocinador ? `<text x="${width - b - fs1}" y="${b + fs1 * 1.6}" text-anchor="end" font-family="${FONT}" font-weight="700" font-size="${fs1 * 0.8}" fill="${cor}">${esc(patrocinador)}</text>` : ''}`;
  } else if (estilo === 'cantos') {
    const fs1 = Math.round(m * 0.028), pad = Math.round(m * 0.03);
    const w = Math.round(Math.max(patrocinador.length, titulo.length) * fs1 * 0.62 + pad * 2), hh = Math.round(fs1 * 3.2);
    svg = `<rect x="${width - w - pad}" y="${pad}" rx="${fs1 * 0.5}" width="${w}" height="${hh}" fill="${cor}" fill-opacity=".85"/>
      <text x="${width - pad - w / 2}" y="${pad + fs1 * 1.35}" text-anchor="middle" font-family="${FONT}" font-weight="800" font-size="${fs1}" fill="${corTexto}">${esc(patrocinador || titulo)}</text>
      <text x="${width - pad - w / 2}" y="${pad + fs1 * 2.5}" text-anchor="middle" font-family="${FONT}" font-size="${fs1 * 0.7}" fill="${corTexto}" fill-opacity=".85">${esc(patrocinador ? titulo : subtitulo)}</text>`;
  } else {
    // faixa: barra na base com título à esquerda e data/local + patrocinador à direita (empilha na vertical)
    const bh = Math.round(height * (vertical ? 0.1 : 0.12)), fs1 = Math.round(bh * (vertical ? 0.26 : 0.3)), pad = Math.round(m * 0.035);
    const y0 = height - bh;
    svg = `<defs><linearGradient id="f" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${cor}" stop-opacity="0"/><stop offset="1" stop-color="${cor}" stop-opacity=".55"/></linearGradient></defs>
      <rect y="${y0 - bh * 0.6}" width="${width}" height="${bh * 0.6}" fill="url(#f)"/>
      <rect y="${y0}" width="${width}" height="${bh}" fill="${cor}" fill-opacity=".88"/>
      <rect y="${y0}" width="${width}" height="${Math.max(2, Math.round(bh * 0.04))}" fill="${corTexto}" fill-opacity=".6"/>
      ${vertical
        ? `<text x="${width / 2}" y="${y0 + bh * 0.42}" text-anchor="middle" font-family="${FONT}" font-weight="800" font-size="${fs1}" fill="${corTexto}">${esc(titulo)}</text>
           <text x="${width / 2}" y="${y0 + bh * 0.75}" text-anchor="middle" font-family="${FONT}" font-size="${fs1 * 0.62}" fill="${corTexto}" fill-opacity=".85">${esc([subtitulo, patrocinador].filter(Boolean).join('  ·  '))}</text>`
        : `<text x="${pad}" y="${y0 + bh * 0.48}" font-family="${FONT}" font-weight="800" font-size="${fs1}" fill="${corTexto}">${esc(titulo)}</text>
           <text x="${pad}" y="${y0 + bh * 0.8}" font-family="${FONT}" font-size="${fs1 * 0.6}" fill="${corTexto}" fill-opacity=".85">${esc(subtitulo)}</text>
           ${patrocinador ? `<text x="${width - pad}" y="${y0 + bh * 0.62}" text-anchor="end" font-family="${FONT}" font-weight="700" font-size="${fs1 * 0.75}" fill="${corTexto}">${esc(patrocinador)}</text>` : ''}`}`;
  }
  const layers = [{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${svg}</svg>`), top: 0, left: 0 }, ...extra];
  if (logoPath && fs.existsSync(logoPath)) {
    const lh = Math.round(m * 0.07);
    const logo = await sharp(logoPath).resize({ height: lh, width: Math.round(width * 0.25), fit: 'inside' }).png().toBuffer();
    const lm = await sharp(logo).metadata();
    const pad = Math.round(m * 0.03);
    layers.push({ input: logo, left: width - lm.width - pad, top: estilo === 'cantos' ? height - lm.height - pad : pad });
  }
  return sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite(layers).png().toBuffer();
}
