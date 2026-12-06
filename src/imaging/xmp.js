// Importa uma predefinição do Lightroom (.xmp, Camera Raw "crs:") para os ajustes da plataforma.
// A conversão é aproximada: o motor de cor é outro, então compare numa foto do evento e ajuste se precisar.

const num = (v) => { const n = Number(String(v).replace(',', '.')); return Number.isFinite(n) ? n : null; };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const round = (v, d = 0) => Math.round(v * 10 ** d) / 10 ** d;

// Lê os campos crs:* do XMP, em atributo (crs:Exposure2012="+0.50") ou em elemento (<crs:Exposure2012>0.5</crs:Exposure2012>).
export function readCrs(text) {
  const out = {};
  const s = String(text || '');
  for (const m of s.matchAll(/crs:(\w+)\s*=\s*"([^"]*)"/g)) out[m[1]] = m[2];
  for (const m of s.matchAll(/<crs:(\w+)>([^<]*)<\/crs:\1>/g)) out[m[1]] = m[2];
  const nome = /<rdf:li[^>]*>([^<]+)<\/rdf:li>/.exec(/<crs:Name>[\s\S]*?<\/crs:Name>/.exec(s)?.[0] || '')?.[1];
  return { campos: out, nome: nome || out.Name || '' };
}

// Campos do Lightroom que a plataforma ainda não reproduz (são listados para o fotógrafo saber).
const SEM_EQUIVALENTE = ['Clarity2012', 'Texture', 'Dehaze', 'Tint', 'IncrementalTint', 'ToneCurvePV2012', 'ParametricShadows', 'ParametricDarks', 'ParametricLights', 'ParametricHighlights',
  'LuminanceSmoothing', 'ColorNoiseReduction', 'SplitToningShadowHue', 'SplitToningHighlightHue', 'ColorGradeShadowHue', 'ColorGradeHighlightHue', 'ColorGradeMidtoneHue', 'GrainAmount', 'LensProfileEnable'];
const HSL = /^(Hue|Saturation|Luminance)Adjustment(Red|Orange|Yellow|Green|Aqua|Blue|Purple|Magenta)$/;

export function xmpToParams(text) {
  const { campos: c, nome } = readCrs(text);
  if (!Object.keys(c).length) throw new Error('o arquivo não tem ajustes do Lightroom (crs:)');
  const p = {};
  const usados = [];
  const set = (k, v, campo) => { if (v !== null && v !== 0) { p[k] = v; } usados.push(campo); };

  const exp = num(c.Exposure2012 ?? c.Exposure);
  if (exp !== null) set('exposicao', round(clamp(exp, -3, 3), 2), 'Exposure2012');
  const con = num(c.Contrast2012 ?? c.Contrast);
  if (con !== null) set('contraste', Math.round(clamp(con, -100, 100)), 'Contrast2012');
  for (const [crs, k] of [['Highlights2012', 'realces'], ['Shadows2012', 'sombras'], ['Whites2012', 'brancos'], ['Blacks2012', 'pretos']]) {
    const v = num(c[crs]); if (v !== null) set(k, Math.round(clamp(v, -100, 100)), crs);
  }
  // Temperatura: em JPEG o Lightroom grava IncrementalTemperature (-100..100); em RAW grava Kelvin absoluto.
  const inc = num(c.IncrementalTemperature);
  const kel = num(c.Temperature);
  if (inc !== null) set('temperatura', Math.round(clamp(inc, -100, 100)), 'IncrementalTemperature');
  else if (kel !== null && c.WhiteBalance !== 'As Shot') set('temperatura', Math.round(clamp((kel - 5500) / 35, -100, 100)), 'Temperature');
  // Saturação + metade da Vibratilidade (a plataforma tem um controle só)
  const sat = num(c.Saturation) ?? 0, vib = num(c.Vibrance) ?? 0;
  if (c.Saturation !== undefined || c.Vibrance !== undefined) set('saturacao', Math.round(clamp(sat + vib * 0.5, -100, 100)), 'Saturation/Vibrance');
  if (/^true$/i.test(c.ConvertToGrayscale || '')) { p.saturacao = -100; usados.push('ConvertToGrayscale'); }
  const sh = num(c.Sharpness);
  if (sh !== null) set('nitidez', Math.round(clamp(sh / 1.5, 0, 100)), 'Sharpness');
  // Vinheta pós-corte: negativo escurece as bordas no Lightroom; aqui a vinheta só escurece (0..100).
  const vin = num(c.PostCropVignetteAmount);
  if (vin !== null) { if (vin < 0) set('vinheta', Math.round(clamp(-vin, 0, 100)), 'PostCropVignetteAmount'); else usados.push('PostCropVignetteAmount'); }
  const ang = num(c.CropAngle);
  if (ang) set('angulo', round(clamp(ang, -15, 15), 1), 'CropAngle');

  const ignorados = Object.keys(c).filter((k) => {
    if (SEM_EQUIVALENTE.includes(k)) return num(c[k]) !== 0 && !/^(false|0)$/i.test(c[k]) && c[k] !== '';
    if (HSL.test(k)) return num(c[k]) !== 0;
    return false;
  });
  return { nome, params: p, ignorados };
}
