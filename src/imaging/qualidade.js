// Nota de nitidez (0 a 100) de uma foto.
// Mede a energia do Laplaciano (bordas finas) em blocos da foto reduzida e usa os blocos mais nítidos:
// assim uma foto com o atleta em foco e o fundo desfocado (bokeh) continua com nota alta.
import sharp from 'sharp';

const LAPLACIANO = { width: 3, height: 3, kernel: [0, 1, 0, 1, -4, 1, 0, 1, 0], scale: 1, offset: 128 };
export const ESCALA_NITIDEZ = 60; // variância do Laplaciano que vale nota ~63; calibrar com fotos reais se precisar

export async function notaNitidez(input, { lado = 1024, blocos = 6 } = {}) {
  const { data, info } = await sharp(input).autoOrient().resize(lado, lado, { fit: 'inside', withoutEnlargement: true })
    .greyscale().convolve(LAPLACIANO).raw().toBuffer({ resolveWithObject: true });
  const W = info.width, H = info.height, ch = info.channels;
  const bw = Math.floor(W / blocos), bh = Math.floor(H / blocos);
  const vars = [];
  for (let by = 0; by < blocos; by++) for (let bx = 0; bx < blocos; bx++) {
    let s = 0, s2 = 0, n = 0;
    for (let y = by * bh + 1; y < (by + 1) * bh - 1; y++) {
      for (let x = bx * bw + 1; x < (bx + 1) * bw - 1; x++) { const v = data[(y * W + x) * ch] - 128; s += v; s2 += v * v; n++; }
    }
    if (n) vars.push(s2 / n - (s / n) ** 2);
  }
  vars.sort((a, b) => b - a);
  const top = vars.slice(0, Math.max(2, Math.round(vars.length * 0.1)));
  const v = top.reduce((a, b) => a + b, 0) / top.length;
  return Math.round(100 * (1 - Math.exp(-v / ESCALA_NITIDEZ)));
}
