// Hora das fotos: taken_at é sempre o instante real (ms desde 1970 em UTC).
// A câmera e o EXIF guardam a hora do relógio local sem fuso; aqui ela vira instante com o fuso certo.

export const FUSO_PADRAO = 'America/Sao_Paulo';

export function fusoValido(fuso) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: fuso }); return true; } catch { return false; }
}

/** Deslocamento do fuso (minutos, ex. -180) no instante utcMs. */
export function offsetDoFuso(fuso, utcMs) {
  const part = new Intl.DateTimeFormat('en-US', { timeZone: fuso, timeZoneName: 'longOffset' })
    .formatToParts(new Date(utcMs)).find((p) => p.type === 'timeZoneName');
  const m = /GMT([+-])(\d{2}):?(\d{2})?/.exec(part?.value || '');
  if (!m) return 0; // "GMT" puro: UTC
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] || 0));
}

/** Hora de relógio (lida como se fosse UTC) no fuso dado → instante real. */
export function relogioParaInstante(relogioMs, fuso) {
  let off = offsetDoFuso(fuso, relogioMs);
  // Segunda volta: perto da troca de horário de verão o deslocamento do instante final é o que vale
  off = offsetDoFuso(fuso, relogioMs - off * 60000);
  return relogioMs - off * 60000;
}

/** "-03:00" / "+0530" / "Z" → minutos, ou null. */
export function parseOffset(texto) {
  const s = String(texto ?? '').trim();
  if (/^z$/i.test(s)) return 0;
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(s);
  if (!m || Number(m[2]) > 14 || Number(m[3]) > 59) return null;
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3]));
}

const ANO_MIN = Date.UTC(1990, 0, 1), ANO_MAX = Date.UTC(2100, 0, 1);
const ISO = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3})\d*)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i;

/**
 * takenAt enviado pelo app → instante (ms UTC) ou null.
 * - número (ms): o app da câmera até 0.24.2 manda a hora do relógio da câmera gravada como se fosse UTC;
 *   lida no fuso da plataforma (assim câmeras com app antigo e novo no mesmo evento ficam na mesma hora).
 * - ISO 8601 com fuso ("2026-12-06T09:15:02-03:00" ou "...Z"): o instante exato (app da câmera ≥ 0.24.3).
 * - ISO sem fuso: hora do relógio, no fuso padrão da plataforma.
 */
export function parseTakenAt(valor, fuso = FUSO_PADRAO) {
  if (valor === undefined || valor === null) return null;
  const s = String(valor).trim();
  if (!s) return null;
  let ms = null;
  if (/^\d+(\.\d+)?$/.test(s)) {
    const relogio = Math.round(Number(s));
    if (!(relogio > ANO_MIN && relogio < ANO_MAX)) return null;
    ms = relogioParaInstante(relogio, fuso);
  }
  else {
    const m = ISO.exec(s);
    if (!m) return null;
    const [, y, mo, d, h, mi, se = '0', frac = '0'] = m;
    if (+mo < 1 || +mo > 12 || +d < 1 || +h > 23 || +mi > 59 || +se > 59) return null;
    const relogio = Date.UTC(+y, +mo - 1, +d, +h, +mi, +se, Number(frac.padEnd(3, '0')));
    if (new Date(relogio).getUTCDate() !== +d) return null; // 31/04, 30/02
    if (m[8]) {
      const off = parseOffset(m[8]);
      if (off === null) return null;
      ms = relogio - off * 60000;
    } else ms = relogioParaInstante(relogio, fuso);
  }
  return Number.isFinite(ms) && ms > ANO_MIN && ms < ANO_MAX ? ms : null;
}
