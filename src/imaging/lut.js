// LUT 3D: leitura de .cube, composição com os ajustes da predefinição e aplicação em pixels RGB 8 bits.
// Todos os ajustes de cor viram UMA LUT 3D composta. A mesma LUT serve para foto (aqui) e para vídeo (FFmpeg lut3d),
// então foto e vídeo do mesmo evento ficam com a mesma cor.

export function parseCube(text) {
  let size3 = 0, size1 = 0, min = [0, 0, 0], max = [1, 1, 1], title = '';
  const vals = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const up = line.split(/\s+/)[0].toUpperCase();
    if (up === 'TITLE') { title = line.slice(5).trim().replace(/^"|"$/g, ''); continue; }
    if (up === 'LUT_3D_SIZE') { size3 = parseInt(line.split(/\s+/)[1], 10); continue; }
    if (up === 'LUT_1D_SIZE') { size1 = parseInt(line.split(/\s+/)[1], 10); continue; }
    if (up === 'DOMAIN_MIN') { min = line.split(/\s+/).slice(1, 4).map(Number); continue; }
    if (up === 'DOMAIN_MAX') { max = line.split(/\s+/).slice(1, 4).map(Number); continue; }
    if (/^[A-Z_]+$/.test(up) && !/^[-+.\d]/.test(up)) continue; // outras palavras-chave (LUT_1D_INPUT_RANGE etc.)
    const p = line.split(/\s+/).map(Number);
    if (p.length < 3 || p.slice(0, 3).some(Number.isNaN)) throw new Error(`Linha inválida no .cube: "${line}"`);
    vals.push(p[0], p[1], p[2]);
  }
  if (size3) {
    if (size3 < 2 || size3 > 256) throw new Error('LUT_3D_SIZE fora do intervalo');
    if (vals.length !== size3 ** 3 * 3) throw new Error(`.cube incompleto: esperado ${size3 ** 3} linhas, veio ${vals.length / 3}`);
    return { kind: '3d', size: size3, data: Float32Array.from(vals), min, max, title };
  }
  if (size1) {
    if (vals.length !== size1 * 3) throw new Error('.cube 1D incompleto');
    return { kind: '1d', size: size1, data: Float32Array.from(vals), min, max, title };
  }
  throw new Error('Arquivo .cube sem LUT_3D_SIZE nem LUT_1D_SIZE');
}

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const clampN = (v) => Math.max(-1, Math.min(1, (Number(v) || 0) / 100));
const toLin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

// Amostra uma LUT (.cube) num ponto rgb 0..1 com interpolação trilinear.
export function sampleCube(cube, r, g, b) {
  const nr = (r - cube.min[0]) / (cube.max[0] - cube.min[0]);
  const ng = (g - cube.min[1]) / (cube.max[1] - cube.min[1]);
  const nb = (b - cube.min[2]) / (cube.max[2] - cube.min[2]);
  const N = cube.size, d = cube.data;
  if (cube.kind === '1d') {
    const s = (v, ch) => { const x = clamp01(v) * (N - 1); const i = Math.min(N - 2, Math.floor(x)); const f = x - i; return d[i * 3 + ch] * (1 - f) + d[(i + 1) * 3 + ch] * f; };
    return [s(nr, 0), s(ng, 1), s(nb, 2)];
  }
  const fx = clamp01(nr) * (N - 1), fy = clamp01(ng) * (N - 1), fz = clamp01(nb) * (N - 1);
  const x0 = Math.min(N - 2, Math.floor(fx)), y0 = Math.min(N - 2, Math.floor(fy)), z0 = Math.min(N - 2, Math.floor(fz));
  const dx = fx - x0, dy = fy - y0, dz = fz - z0;
  const out = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const at = (x, y, z) => d[((z * N + y) * N + x) * 3 + c];
    const c00 = at(x0, y0, z0) * (1 - dx) + at(x0 + 1, y0, z0) * dx;
    const c10 = at(x0, y0 + 1, z0) * (1 - dx) + at(x0 + 1, y0 + 1, z0) * dx;
    const c01 = at(x0, y0, z0 + 1) * (1 - dx) + at(x0 + 1, y0, z0 + 1) * dx;
    const c11 = at(x0, y0 + 1, z0 + 1) * (1 - dx) + at(x0 + 1, y0 + 1, z0 + 1) * dx;
    out[c] = (c00 * (1 - dy) + c10 * dy) * (1 - dz) + (c01 * (1 - dy) + c11 * dy) * dz;
  }
  return out;
}

// Ajustes de cor da predefinição. Valores: exposicao em EV (-3..3), os demais em -100..100.
export function isIdentityColor(p = {}) {
  return !(p.exposicao || p.temperatura || p.contraste || p.saturacao || p.realces || p.sombras || p.brancos || p.pretos) && !p.lut;
}

export function colorTransform(p = {}) {
  const ev = Number(p.exposicao) || 0;
  const temp = (Number(p.temperatura) || 0) / 100;
  const k = Math.max(-1, Math.min(1, (Number(p.contraste) || 0) / 100));
  const sat = 1 + (Number(p.saturacao) || 0) / 100;
  const gain = 2 ** ev;
  const rG = 1 + 0.25 * temp, bG = 1 - 0.25 * temp, gG = 1 + 0.03 * temp;
  // tons (como Realces/Sombras/Brancos/Pretos do Lightroom), -100..100, curvas monotônicas em sRGB
  const aH = 0.9 * clampN(p.realces), aS = 0.9 * clampN(p.sombras), aW = clampN(p.brancos), aB = clampN(p.pretos);
  const tone = aH || aS || aW || aB ? (x) => {
    let y = x + aH * x * x * (1 - x) * 1.1 + aS * 1.1 * x * (1 - x) * (1 - x) + aW * 0.15 * x ** 4 + aB * 0.15 * (1 - x) ** 4;
    return clamp01(y);
  } : null;
  const cube = p.lut || null;
  const strength = p.lutIntensidade === undefined ? 1 : clamp01(Number(p.lutIntensidade) / 100);
  return (r, g, b) => {
    // exposição e temperatura em luz linear
    let lr = toLin(r) * gain * rG, lg = toLin(g) * gain * gG, lb = toLin(b) * gain * bG;
    r = toSrgb(clamp01(lr)); g = toSrgb(clamp01(lg)); b = toSrgb(clamp01(lb));
    if (tone) { r = tone(r); g = tone(g); b = tone(b); }
    // contraste: curva em S suave e monotônica (|k| <= 1)
    if (k) {
      const s = (x) => clamp01(x - (k * Math.sin(2 * Math.PI * x)) / (2 * Math.PI));
      r = s(r); g = s(g); b = s(b);
    }
    if (sat !== 1) {
      const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = clamp01(y + (r - y) * sat); g = clamp01(y + (g - y) * sat); b = clamp01(y + (b - y) * sat);
    }
    if (cube) {
      const [cr, cg, cb] = sampleCube(cube, r, g, b);
      r = clamp01(r + (cr - r) * strength); g = clamp01(g + (cg - g) * strength); b = clamp01(b + (cb - b) * strength);
    }
    return [r, g, b];
  };
}

// Constrói a LUT 3D composta (N³) a partir dos ajustes.
export function buildComposite(params, N = 33) {
  const f = colorTransform(params);
  const data = new Float32Array(N * N * N * 3);
  let i = 0;
  for (let b = 0; b < N; b++) for (let g = 0; g < N; g++) for (let r = 0; r < N; r++) {
    const o = f(r / (N - 1), g / (N - 1), b / (N - 1));
    data[i++] = o[0]; data[i++] = o[1]; data[i++] = o[2];
  }
  return { kind: '3d', size: N, data, min: [0, 0, 0], max: [1, 1, 1], title: 'composta' };
}

export function cubeToText(cube) {
  const lines = [`TITLE "${cube.title || 'plataforma'}"`, `LUT_3D_SIZE ${cube.size}`, 'DOMAIN_MIN 0 0 0', 'DOMAIN_MAX 1 1 1'];
  for (let i = 0; i < cube.data.length; i += 3) lines.push(`${cube.data[i].toFixed(6)} ${cube.data[i + 1].toFixed(6)} ${cube.data[i + 2].toFixed(6)}`);
  return lines.join('\n') + '\n';
}

// Aplica a LUT 3D a um buffer RGB(A) 8 bits, no lugar. Interpolação trilinear.
export function applyCubeToBuffer(buf, channels, cube) {
  const N = cube.size, d = cube.data, N1 = N - 1;
  const idx = new Int32Array(256), frac = new Float32Array(256);
  for (let v = 0; v < 256; v++) {
    const x = (v / 255) * N1; let i = Math.floor(x); if (i >= N1) i = N1 - 1;
    idx[v] = i; frac[v] = x - i;
  }
  const sY = N * 3, sZ = N * N * 3;
  for (let p = 0; p < buf.length; p += channels) {
    const R = buf[p], G = buf[p + 1], B = buf[p + 2];
    const x = idx[R], y = idx[G], z = idx[B];
    const dx = frac[R], dy = frac[G], dz = frac[B];
    const base = z * sZ + y * sY + x * 3;
    for (let c = 0; c < 3; c++) {
      const o = base + c;
      const c00 = d[o] + (d[o + 3] - d[o]) * dx;
      const c10 = d[o + sY] + (d[o + sY + 3] - d[o + sY]) * dx;
      const c01 = d[o + sZ] + (d[o + sZ + 3] - d[o + sZ]) * dx;
      const c11 = d[o + sZ + sY] + (d[o + sZ + sY + 3] - d[o + sZ + sY]) * dx;
      const c0 = c00 + (c10 - c00) * dy, c1 = c01 + (c11 - c01) * dy;
      let v = (c0 + (c1 - c0) * dz) * 255 + 0.5;
      buf[p + c] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
  }
  return buf;
}
