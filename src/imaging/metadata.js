import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import exifReader from 'exif-reader';
import sharp from 'sharp';
import { FUSO_PADRAO, parseOffset, relogioParaInstante } from '../tempo.js';

const run = promisify(execFile);
let available = null;

export async function exiftoolAvailable(bin) {
  if (available !== null) return available;
  try { await run(bin, ['-ver']); available = true; } catch { available = false; console.warn('[metadados] exiftool não encontrado: IPTC/XMP não serão gravados'); }
  return available;
}

// Lê data/hora da foto (DateTimeOriginal) e dimensões a partir do arquivo.
// O EXIF guarda a hora do relógio sem fuso (o exif-reader a devolve como se fosse UTC): vira instante
// com OffsetTimeOriginal, quando a câmera grava, ou com o fuso da plataforma.
export async function readPhotoInfo(file, { fuso = FUSO_PADRAO } = {}) {
  const m = await sharp(file).metadata();
  const swap = (m.orientation || 1) >= 5;
  let takenAt = null;
  if (m.exif) {
    try {
      const ex = exifReader(m.exif);
      const d = ex?.Photo?.DateTimeOriginal || ex?.Image?.DateTime;
      if (d instanceof Date && !Number.isNaN(d.getTime())) {
        const off = parseOffset(ex?.Photo?.OffsetTimeOriginal ?? ex?.Photo?.OffsetTime);
        takenAt = off === null ? relogioParaInstante(d.getTime(), fuso) : d.getTime() - off * 60000;
      }
    } catch { /* EXIF ilegível: segue sem data */ }
  }
  return { width: swap ? m.height : m.width, height: swap ? m.width : m.height, takenAt, format: m.format };
}

// EXIF básico para prévias (sem exiftool).
export function basicExif(fot) {
  const IFD0 = {};
  if (fot?.nome) IFD0.Artist = fot.nome;
  if (fot?.direitos || fot?.nome) IFD0.Copyright = fot.direitos || `© ${fot.nome}`;
  return Object.keys(IFD0).length ? { IFD0 } : null;
}

/**
 * Grava dados do evento e do fotógrafo em EXIF, IPTC e XMP numa VERSÃO (nunca no original).
 * copyFrom: original de onde copiar o EXIF da câmera (para versões renderizadas). Sem copyFrom, só acrescenta (cópia sem perdas).
 */
export async function writeMetadata(bin, target, { copyFrom = null, fotografo = {}, evento = {}, width, height, extraKeywords = [] }) {
  if (!(await exiftoolAvailable(bin))) return false;
  const f = fotografo || {}, e = evento || {};
  const direitos = f.direitos || (f.nome ? `© ${new Date().getFullYear()} ${f.nome}. Todos os direitos reservados.` : '');
  const descricao = [e.nome, e.local, e.data].filter(Boolean).join(' · ');
  const args = ['-overwrite_original', '-charset', 'iptc=UTF8', '-codedcharacterset=utf8', '-m'];
  if (copyFrom) {
    args.push('-TagsFromFile', copyFrom, '-all:all', '--IFD1:all', '--Orientation', '--MPF:all', '--PreviewImage', '--ThumbnailImage', '--ICC_Profile:all',
      '-Orientation#=1');
    if (width && height) args.push(`-ExifImageWidth=${width}`, `-ExifImageHeight=${height}`);
  }
  const set = (tag, v) => { if (v !== undefined && v !== null && v !== '') args.push(`-${tag}=${v}`); };
  set('EXIF:Artist', f.nome); set('EXIF:Copyright', direitos); set('EXIF:ImageDescription', descricao);
  set('IPTC:By-line', f.nome); set('IPTC:CopyrightNotice', direitos); set('IPTC:ObjectName', e.nome);
  set('IPTC:Caption-Abstract', descricao); set('IPTC:Sub-location', e.local); set('IPTC:Credit', f.nome);
  set('IPTC:Source', f.site || f.instagram);
  set('XMP-dc:Creator', f.nome); set('XMP-dc:Rights', direitos); set('XMP-dc:Title', e.nome); set('XMP-dc:Description', descricao);
  set('XMP-photoshop:Credit', f.nome); set('XMP-iptcExt:Event', e.nome); set('XMP-iptcCore:Location', e.local);
  set('XMP-iptcCore:CreatorWorkEmail', f.email); set('XMP-iptcCore:CreatorWorkTelephone', f.telefone); set('XMP-iptcCore:CreatorWorkURL', f.site);
  if (direitos) args.push('-XMP-xmpRights:Marked=True');
  const kws = [e.tipo, e.nome, f.instagram, ...extraKeywords].filter(Boolean);
  for (const k of kws) args.push(`-IPTC:Keywords+=${k}`, `-XMP-dc:Subject+=${k}`);
  args.push(target);
  await run(bin, args, { maxBuffer: 4 * 1024 * 1024 });
  return true;
}

export async function readMetadataJson(bin, file) {
  const { stdout } = await run(bin, ['-j', '-G1', '-charset', 'iptc=UTF8', file], { maxBuffer: 16 * 1024 * 1024 });
  return JSON.parse(stdout)[0];
}
