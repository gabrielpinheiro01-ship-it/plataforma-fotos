// Regras da plataforma: recebimento, versões, edição, amostras, entrega e fase 2.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { getSetting } from './db.js';
import { parseCube } from './imaging/lut.js';
import { render, CROP_RATIOS } from './imaging/render.js';
import sharp from 'sharp';
import { readPhotoInfo, writeMetadata, basicExif } from './imaging/metadata.js';
import { cosine } from './adapters/faces.js';
import { permanent } from './jobs.js';
import { notaNitidez } from './imaging/qualidade.js';

export const TIPOS = ['corrida', 'casamento', 'outro'];

export function sha256File(file) {
  return new Promise((res, rej) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => res(h.digest('hex'))).on('error', rej);
  });
}

export function slugify(s) {
  return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'evento';
}

export function safeName(name) {
  const base = path.basename(String(name || '')).trim();
  if (!/^[\w.\- ()]{1,120}$/.test(base) || base.startsWith('.')) return null;
  return base;
}

export function formatDateBR(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso || '';
}

export function createServices({ cfg, dbq, jobs, adapters }) {
  const dir = (...p) => path.join(cfg.dataDir, ...p);
  for (const d of ['originais', 'versoes', 'luts', 'molduras', 'logos', 'tmp', 'videos', 'cubes']) fs.mkdirSync(dir(d), { recursive: true });

  const S = {};
  S.dir = dir;

  S.fotografo = () => getSetting(dbq, 'fotografo', { nome: '', email: '', telefone: '', site: '', instagram: '', direitos: '' });
  S.event = (id) => dbq.get('SELECT * FROM events WHERE id = ?', Number(id));
  S.photo = (id) => dbq.get('SELECT * FROM photos WHERE id = ?', Number(id));
  S.eventCtx = (ev) => {
    const f = S.fotografo();
    return { evento: ev.nome, data: formatDateBR(ev.data), local: ev.local, fotografo: f.nome, instagram: f.instagram, site: f.site };
  };
  S.watermarkFor = (ev) => {
    const wm = JSON.parse(ev.watermark || '{}');
    const logoPath = dir('logos', `${ev.id}.png`);
    return { texto: '{evento} · {data}', opacidade: 60, posicao: 'southeast', escala: 1, modo: 'canto', ...wm, logoPath: wm.logo ? logoPath : null };
  };
  // Molduras do evento por orientação; a escolha acontece no render, pela orientação da saída.
  S.frameFor = (ev) => {
    const get = (id) => (id ? dbq.get('SELECT * FROM frames WHERE id = ?', id) : null);
    const horizontal = get(ev.frame_id), vertical = get(ev.frame_vertical_id);
    return horizontal || vertical ? { horizontal, vertical } : null;
  };

  // ---------- LUT ----------
  const cubeCache = new Map();
  S.loadCube = (lutId) => {
    if (!lutId) return null;
    if (cubeCache.has(lutId)) return cubeCache.get(lutId);
    const l = dbq.get('SELECT * FROM luts WHERE id = ?', Number(lutId));
    if (!l) return null;
    const c = parseCube(fs.readFileSync(l.path, 'utf8'));
    cubeCache.set(lutId, c);
    return c;
  };

  // Parâmetros de edição atuais de uma foto (da versão de edição atual ou nenhum).
  S.editState = (photo) => {
    if (!photo.edit_version_id) return { params: {}, input: photo.path, version: null };
    const v = dbq.get('SELECT * FROM versions WHERE id = ?', photo.edit_version_id);
    if (!v) return { params: {}, input: photo.path, version: null };
    const params = JSON.parse(v.params);
    let input = photo.path;
    if (params.baseVersionId) {
      const b = dbq.get('SELECT * FROM versions WHERE id = ? AND photo_id = ?', params.baseVersionId, photo.id);
      if (b?.path && fs.existsSync(b.path)) input = b.path;
    }
    return { params, input, version: v };
  };

  S.versionPath = (photo, kind, id) => {
    const d = dir('versoes', String(photo.event_id), String(photo.id));
    fs.mkdirSync(d, { recursive: true });
    return path.join(d, `${kind}-${id}.jpg`);
  };

  // Troca uma versão "de cache" (miniatura, prévia, amostra, entrega): uma só por foto.
  async function replaceCached(photo, kind, buffer, info, params = {}) {
    const old = dbq.all('SELECT * FROM versions WHERE photo_id = ? AND kind = ?', photo.id, kind);
    const r = dbq.run('INSERT INTO versions(photo_id, kind, params, width, height) VALUES (?,?,?,?,?)', photo.id, kind, JSON.stringify(params), info.width, info.height);
    const id = Number(r.lastInsertRowid);
    const p = S.versionPath(photo, kind, id);
    if (buffer) await fsp.writeFile(p, buffer); else await fsp.copyFile(info.copyFrom, p);
    dbq.run('UPDATE versions SET path = ? WHERE id = ?', p, id);
    for (const o of old) { dbq.run('DELETE FROM versions WHERE id = ?', o.id); if (o.path) fsp.rm(o.path, { force: true }); }
    return { id, path: p };
  }

  // ---------- Recebimento ----------
  /** Recebe um JPEG já gravado em tmpPath. Idempotente por conteúdo (sha256) no evento. O mesmo nome com outro
   * conteúdo é outra foto (dois fotógrafos com o evento "corrida" na câmera geram 2026-12-05_corrida_0001.jpg cada):
   * entra com o nome desambiguado pelo início do sha256. */
  S.ingestPhoto = async ({ eventId, tmpPath, name, cameraFile, takenAt, highlight, source = 'api' }) => {
    const ev = S.event(eventId);
    if (!ev) { await fsp.rm(tmpPath, { force: true }); return { code: 404, body: { error: 'evento não encontrado' } }; }
    const fd = await fsp.open(tmpPath, 'r'); const head = Buffer.alloc(3); await fd.read(head, 0, 3, 0); await fd.close();
    if (!(head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff)) { await fsp.rm(tmpPath, { force: true }); return { code: 415, body: { error: 'o arquivo não é JPEG' } }; }
    const sha = await sha256File(tmpPath);
    const size = (await fsp.stat(tmpPath)).size;

    // Daqui até o INSERT não há await: a checagem e a gravação são atômicas no processo.
    const bySha = dbq.get('SELECT * FROM photos WHERE event_id = ? AND sha256 = ?', ev.id, sha);
    if (!bySha && dbq.get('SELECT 1 FROM photos WHERE event_id = ? AND name = ?', ev.id, name)) {
      name = name.replace(/(\.[^.]+)$/, `_${sha.slice(0, 8)}$1`);
    }
    if (bySha) {
      await fsp.rm(tmpPath, { force: true });
      if (highlight && !bySha.highlight) dbq.run('UPDATE photos SET highlight = 1 WHERE id = ?', bySha.id);
      return { code: 200, body: { id: bySha.id, status: 'duplicada' } };
    }
    const evDir = dir('originais', String(ev.id)); fs.mkdirSync(evDir, { recursive: true });
    let dest = path.join(evDir, name);
    if (fs.existsSync(dest)) dest = path.join(evDir, `${sha.slice(0, 8)}_${name}`);
    const r = dbq.run(`INSERT INTO photos(event_id, name, camera_file, taken_at, highlight, sha256, size, path, source, status)
      VALUES (?,?,?,?,?,?,?,?,?,'gravando')`, ev.id, name, cameraFile || null, takenAt || null, highlight ? 1 : 0, sha, size, dest, source);
    const id = Number(r.lastInsertRowid);
    try {
      await fsp.rename(tmpPath, dest).catch(async (e) => { if (e.code !== 'EXDEV') throw e; await fsp.copyFile(tmpPath, dest); await fsp.rm(tmpPath); });
      await fsp.chmod(dest, 0o444); // o original fica somente leitura
      const info = await readPhotoInfo(dest, { fuso: cfg.fuso }).catch(() => ({}));
      dbq.run("UPDATE photos SET width = ?, height = ?, orientacao = ?, taken_at = COALESCE(taken_at, ?), status = 'recebida' WHERE id = ?",
        info.width || null, info.height || null, info.width ? (info.height > info.width ? 'vertical' : 'horizontal') : null, info.takenAt || null, id);
    } catch (e) {
      dbq.run('DELETE FROM photos WHERE id = ?', id); await fsp.rm(tmpPath, { force: true });
      throw e;
    }
    if (!S.fluxoNovaFoto(ev, id)) jobs.add('derivar', { photoId: id });
    jobs.add('qualidade', { photoId: id });
    if (ev.variacoes_auto) jobs.add('variacoes', { photoId: id });
    if (adapters.autoOcr) jobs.add('ocr', { photoId: id });
    if (S.precisaRostos(ev)) jobs.add('rostos', { photoId: id });
    return { code: 201, body: { id, status: 'recebida' } };
  };

  // ---------- Fluxo de chegada (ajuste automático e aprovação do lote) ----------
  /** Decide o que acontece com uma foto nova. Devolve true se já enfileirou a edição (que refaz as prévias). */
  S.fluxoNovaFoto = (ev, photoId) => {
    const params = JSON.parse(ev.fluxo_params || '{}');
    const temAjuste = Object.keys(params).length > 0;
    if (ev.fluxo === 'auto') { if (temAjuste) { S.applyEdit([photoId], params, null); return true; } return false; }
    if (ev.fluxo !== 'aprovar') return false;
    const agora = Date.now();
    const pausa = (ev.pausa_lote_min || 0) * 60000;
    const liberado = ev.lote_liberado && (!pausa || !ev.ultima_foto_ms || agora - ev.ultima_foto_ms < pausa);
    dbq.run('UPDATE events SET ultima_foto_ms = ?, lote_liberado = ? WHERE id = ?', agora, liberado ? 1 : 0, ev.id);
    if (liberado) { if (temAjuste) { S.applyEdit([photoId], params, null); return true; } return false; }
    dbq.run('UPDATE photos SET espera = 1 WHERE id = ?', photoId);
    return false;
  };
  /** Aprova o lote: grava os ajustes como os do fluxo, aplica em todas as fotos em espera e libera as próximas. */
  S.aprovarLote = (eventId, params) => {
    const clean = sanitizeParams(params);
    const ids = dbq.all('SELECT id FROM photos WHERE event_id = ? AND espera = 1 ORDER BY id', eventId).map((x) => x.id);
    dbq.tx(() => {
      dbq.run('UPDATE events SET fluxo_params = ?, lote_liberado = 1, ultima_foto_ms = ? WHERE id = ?', JSON.stringify(clean), Date.now(), eventId);
      dbq.run('UPDATE photos SET espera = 0 WHERE event_id = ? AND espera = 1', eventId);
    });
    if (Object.keys(clean).length) S.applyEdit(ids, clean, null);
    return ids.length;
  };

  // ---------- Triagem automática (nitidez, olhos, limite por pessoa, bloqueio) ----------
  // As regras só mexem em fotos que o fotógrafo não decidiu à mão (rej_manual = 0).
  S.rejeitarAuto = (photoId, motivo) => dbq.run('UPDATE photos SET rejected = 1, favorite = 0, motivo = ? WHERE id = ? AND rej_manual = 0 AND rejected = 0', motivo, photoId).changes > 0;
  S.aceitarAuto = (photoId, motivo) => dbq.run('UPDATE photos SET rejected = 0, motivo = NULL WHERE id = ? AND rej_manual = 0 AND motivo = ?', photoId, motivo).changes > 0;
  S.bloqueadosDo = (eventId) => dbq.all('SELECT * FROM bloqueados WHERE event_id IS NULL OR event_id = ?', eventId);
  S.precisaRostos = (ev) => !!(ev.limite_pessoa || ev.olhos_fechados || S.bloqueadosDo(ev.id).length);
  const umaVez = (type, payload) => {
    const ja = dbq.get("SELECT id FROM jobs WHERE type = ? AND payload = ? AND status = 'fila'", type, JSON.stringify(payload));
    if (!ja) jobs.add(type, payload);
  };

  jobs.register('qualidade', async ({ photoId }) => {
    const photo = S.photo(photoId); if (!photo) return;
    const nota = await notaNitidez(photo.path);
    dbq.run('UPDATE photos SET nitidez = ? WHERE id = ?', nota, photo.id);
    const ev = S.event(photo.event_id);
    if (ev.nitidez_min && nota < ev.nitidez_min) S.rejeitarAuto(photo.id, 'desfocada');
  });
  // Reaplica a nota mínima às fotos que já têm nota (e calcula a das que não têm).
  S.reavaliarNitidez = (eventId) => {
    const ev = S.event(eventId); let rej = 0, volta = 0;
    for (const p of dbq.all('SELECT id, nitidez, motivo FROM photos WHERE event_id = ?', eventId)) {
      if (p.nitidez === null) { jobs.add('qualidade', { photoId: p.id }); continue; }
      if (ev.nitidez_min && p.nitidez < ev.nitidez_min) { if (S.rejeitarAuto(p.id, 'desfocada')) rej++; } else if (p.motivo === 'desfocada' && S.aceitarAuto(p.id, 'desfocada')) volta++;
    }
    return { rejeitadas: rej, voltaram: volta };
  };

  const rostosDa = async (photo) => {
    const buf = await fsp.readFile(photo.path);
    return adapters.faces.analyze ? adapters.faces.analyze(buf) : (await adapters.faces.embed(buf)).map((embedding) => ({ embedding, olhosFechados: null }));
  };
  jobs.register('rostos', async ({ photoId }) => {
    const photo = S.photo(photoId); if (!photo) return;
    const faces = await rostosDa(photo);
    dbq.tx(() => {
      dbq.run('DELETE FROM faces WHERE photo_id = ?', photo.id);
      for (const f of faces) dbq.run('INSERT INTO faces(photo_id, embedding) VALUES (?, ?)', photo.id, JSON.stringify(f.embedding));
      dbq.run('UPDATE photos SET rostos_ok = 1 WHERE id = ?', photo.id);
    });
    const ev = S.event(photo.event_id);
    if (ev.olhos_fechados && faces[0]?.olhosFechados === true) S.rejeitarAuto(photo.id, 'olhos');
    S.checarBloqueio(photo.id, faces.map((f) => f.embedding));
    if (ev.limite_pessoa) umaVez('limite', { eventId: ev.id });
  });
  S.checarBloqueio = (photoId, embs) => {
    const photo = S.photo(photoId); if (!photo) return false;
    const bl = S.bloqueadosDo(photo.event_id).map((b) => JSON.parse(b.embedding));
    const hit = bl.length && embs.some((e) => bl.some((b) => cosine(b, e) >= adapters.faces.limiar));
    if (hit) return S.rejeitarAuto(photo.id, 'bloqueada');
    if (photo.motivo === 'bloqueada') S.aceitarAuto(photo.id, 'bloqueada');
    return false;
  };
  // Confere a lista de bloqueio em todas as fotos já indexadas (depois de incluir ou tirar alguém).
  jobs.register('bloqueio', async ({ eventId = null }) => {
    const evs = eventId ? [S.event(eventId)].filter(Boolean) : dbq.all('SELECT * FROM events');
    for (const ev of evs) {
      const fotos = dbq.all('SELECT id FROM photos WHERE event_id = ? AND rostos_ok = 1', ev.id);
      for (const p of fotos) S.checarBloqueio(p.id, dbq.all('SELECT embedding FROM faces WHERE photo_id = ?', p.id).map((f) => JSON.parse(f.embedding)));
      for (const p of dbq.all('SELECT id FROM photos WHERE event_id = ? AND rostos_ok = 0', ev.id)) if (S.bloqueadosDo(ev.id).length) umaVez('rostos', { photoId: p.id });
    }
  });

  // Limite de fotos por pessoa: agrupa os rostos do evento por semelhança e, em cada pessoa,
  // fica com as N melhores (favorita, destaque, nitidez). Uma foto só sai se TODAS as pessoas dela já passaram do limite.
  S.calcularLimite = (eventId) => {
    const ev = S.event(eventId); const N = ev.limite_pessoa;
    const fotos = new Map(dbq.all("SELECT id, favorite, highlight, nitidez, rejected, motivo, rej_manual FROM photos WHERE event_id = ? AND rostos_ok = 1 AND (rejected = 0 OR motivo = 'limite')", eventId).map((p) => [p.id, p]));
    const rows = dbq.all('SELECT f.photo_id, f.embedding FROM faces f JOIN photos p ON p.id = f.photo_id WHERE p.event_id = ? ORDER BY f.photo_id, f.id', eventId).filter((r) => fotos.has(r.photo_id));
    const pessoas = []; // { ref: embedding, fotos: Set }
    for (const r of rows) {
      const e = JSON.parse(r.embedding);
      let alvo = null, melhor = -1;
      for (const g of pessoas) { const s = cosine(g.ref, e); if (s >= adapters.faces.limiar && s > melhor) { melhor = s; alvo = g; } }
      if (!alvo) { alvo = { ref: e, fotos: new Set() }; pessoas.push(alvo); }
      alvo.fotos.add(r.photo_id);
    }
    const nota = (p) => [p.rej_manual && !p.rejected ? 1 : 0, p.favorite, p.highlight, p.nitidez ?? 0];
    const cmp = (a, b) => { const x = nota(fotos.get(a)), y = nota(fotos.get(b)); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return y[i] - x[i]; return a - b; };
    const fica = new Set();
    if (N) for (const g of pessoas) [...g.fotos].sort(cmp).slice(0, N).forEach((id) => fica.add(id));
    const comRosto = new Set(rows.map((r) => r.photo_id));
    let rej = 0, volta = 0;
    for (const id of fotos.keys()) {
      const sai = N && comRosto.has(id) && !fica.has(id);
      if (sai) { if (S.rejeitarAuto(id, 'limite')) rej++; } else if (fotos.get(id).motivo === 'limite' && S.aceitarAuto(id, 'limite')) volta++;
    }
    return { pessoas: pessoas.length, rejeitadas: rej, voltaram: volta, porPessoa: pessoas.map((g) => g.fotos.size).sort((a, b) => b - a) };
  };
  jobs.register('limite', async ({ eventId }) => { if (S.event(eventId)) S.calcularLimite(eventId); });
  S.indexarRostosFaltando = (eventId) => {
    const ids = dbq.all('SELECT id FROM photos WHERE event_id = ? AND rostos_ok = 0', eventId).map((x) => x.id);
    for (const id of ids) umaVez('rostos', { photoId: id });
    return ids.length;
  };

  // ---------- Tarefas de imagem ----------
  S.renderFor = async (photo, { maxSize = null, quality = cfg.jpegQuality, watermark = false, frame = false, paramsOverride = null, exif = null } = {}) => {
    const ev = S.event(photo.event_id);
    const st = S.editState(photo);
    const params = paramsOverride || st.params;
    let input = st.input;
    if (paramsOverride) {
      const b = params.baseVersionId ? dbq.get('SELECT path FROM versions WHERE id = ? AND photo_id = ?', params.baseVersionId, photo.id) : null;
      input = b?.path && fs.existsSync(b.path) ? b.path : photo.path;
    }
    const cube = S.loadCube(params.lutId);
    return render({
      input, params, cube, cubeKey: params.lutId || null,
      frame: frame ? S.frameFor(ev) : null,
      watermark: watermark ? S.watermarkFor(ev) : null,
      ctx: S.eventCtx(ev), maxSize, quality, exif,
    });
  };

  jobs.register('derivar', async ({ photoId }) => {
    const photo = S.photo(photoId); if (!photo) return;
    const ex = basicExif(S.fotografo());
    const t = await S.renderFor(photo, { maxSize: cfg.thumbSize, quality: 80 });
    await replaceCached(photo, 'miniatura', t.buffer, t);
    const p = await S.renderFor(photo, { maxSize: cfg.previewSize, quality: 85, watermark: true, frame: true, exif: ex });
    await replaceCached(photo, 'previa', p.buffer, p);
    if (photo.is_sample) jobs.add('amostra', { photoId });
    dbq.run("UPDATE photos SET status = 'pronta' WHERE id = ? AND status <> 'pronta'", photoId);
  });

  // Versão editada em resolução total (sem marca d'água), com EXIF/IPTC.
  jobs.register('editar', async ({ photoId, versionId }) => {
    const photo = S.photo(photoId); if (!photo) return;
    const v = dbq.get('SELECT * FROM versions WHERE id = ?', versionId); if (!v) return;
    const params = JSON.parse(v.params);
    const ev = S.event(photo.event_id);
    const out = await S.renderFor({ ...photo, edit_version_id: v.id }, { paramsOverride: params, frame: !!params.moldura });
    const p = S.versionPath(photo, 'edicao', v.id);
    await fsp.writeFile(p, out.buffer);
    await writeMetadata(cfg.exiftool, p, { copyFrom: photo.path, fotografo: S.fotografo(), evento: ev, width: out.width, height: out.height });
    dbq.run("UPDATE versions SET path = ?, width = ?, height = ?, status = 'pronta' WHERE id = ?", p, out.width, out.height, v.id);
  });

  jobs.register('amostra', async ({ photoId }) => {
    const photo = S.photo(photoId); if (!photo) return;
    const ev = S.event(photo.event_id);
    const out = await S.renderFor(photo, { maxSize: ev.amostra_max || 2048, quality: 90, watermark: true, frame: true });
    const v = await replaceCached(photo, 'amostra', out.buffer, out);
    await writeMetadata(cfg.exiftool, v.path, { copyFrom: photo.path, fotografo: S.fotografo(), evento: ev, width: out.width, height: out.height, extraKeywords: ['amostra'] });
  });

  // Arquivo de entrega em resolução total e sem marca: a edição atual, ou uma cópia SEM PERDAS do original com IPTC.
  S.deliveryFile = async (photo) => {
    const st = S.editState(photo);
    if (st.version) {
      if (st.version.status !== 'pronta' || !st.version.path || !fs.existsSync(st.version.path)) {
        await jobs.handlers.get('editar')({ photoId: photo.id, versionId: st.version.id });
        return dbq.get('SELECT path FROM versions WHERE id = ?', st.version.id).path;
      }
      return st.version.path;
    }
    const cached = dbq.get("SELECT * FROM versions WHERE photo_id = ? AND kind = 'entrega' ORDER BY id DESC LIMIT 1", photo.id);
    if (cached?.path && fs.existsSync(cached.path)) return cached.path;
    const ev = S.event(photo.event_id);
    const v = await replaceCached(photo, 'entrega', null, { copyFrom: photo.path, width: photo.width, height: photo.height });
    await fsp.chmod(v.path, 0o644);
    await writeMetadata(cfg.exiftool, v.path, { fotografo: S.fotografo(), evento: ev });
    return v.path;
  };

  // Recorte automático 4:5, 9:16, 1:1 (região de interesse). Cada um vira uma versão nova.
  jobs.register('recorte', async ({ photoId, proporcao }) => {
    const photo = S.photo(photoId); if (!photo) return;
    if (!CROP_RATIOS.includes(proporcao)) throw permanent('proporção inválida');
    const st = S.editState(photo);
    const params = { ...st.params, recorte: { proporcao, modo: 'atencao' } };
    const out = await S.renderFor(photo, { paramsOverride: params });
    const kind = `recorte_${proporcao.replace(':', 'x')}`;
    const r = dbq.run('INSERT INTO versions(photo_id, kind, params, width, height) VALUES (?,?,?,?,?)', photo.id, kind, JSON.stringify(params), out.width, out.height);
    const id = Number(r.lastInsertRowid); const p = S.versionPath(photo, kind, id);
    await fsp.writeFile(p, out.buffer);
    await writeMetadata(cfg.exiftool, p, { copyFrom: photo.path, fotografo: S.fotografo(), evento: S.event(photo.event_id), width: out.width, height: out.height });
    dbq.run('UPDATE versions SET path = ? WHERE id = ?', p, id);
  });

  // ---------- Variações automáticas ----------
  // Correção automática: exposição pela luminância média e balanço de branco pelo "mundo cinza", com limites suaves.
  S.autoParams = async (input) => {
    const { data } = await sharp(input).autoOrient().resize(256, 256, { fit: 'inside' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    let r = 0, g = 0, b = 0, n = 0, y2 = 0;
    for (let i = 0; i < data.length; i += 3) { r += data[i]; g += data[i + 1]; b += data[i + 2]; const y = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]; y2 += y * y; n++; }
    r /= n * 255; g /= n * 255; b /= n * 255;
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const sd = Math.sqrt(Math.max(0, y2 / n / 65025 - y * y));
    const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
    const round = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d;
    return {
      exposicao: round(clamp(Math.log2(lin(0.46) / Math.max(1e-3, lin(y))) * 0.6, -1, 1.2)),
      temperatura: Math.round(clamp(-((r - b) / Math.max(0.05, g)) * 120, -40, 40)),
      contraste: sd < 0.16 ? 18 : sd < 0.22 ? 10 : 4,
      saturacao: 8, nitidez: 25,
    };
  };

  S.VARIACOES = {
    var_correcao: 'Correção de cor e ângulo',
    var_pessoa: 'Enquadrada na pessoa',
    var_pb: 'P&B clássico',
    var_vertical: 'Vertical 9:16 para redes',
  };
  S.variationParams = async (photo) => {
    const st = S.editState(photo);
    const auto = await S.autoParams(st.input);
    const base = { ...auto };
    if (st.params.angulo) base.angulo = st.params.angulo;
    if (st.params.baseVersionId) base.baseVersionId = st.params.baseVersionId;
    const vertical = (photo.orientacao || (photo.height > photo.width ? 'vertical' : 'horizontal')) === 'vertical';
    const out = {
      var_correcao: base,
      var_pessoa: { ...base, recorte: { proporcao: vertical ? '2:3' : '3:2', modo: 'atencao', zoom: 0.62 } },
      var_pb: { ...base, saturacao: -100, contraste: Math.min(100, (base.contraste || 0) + 22), vinheta: 35 },
    };
    if (!vertical) out.var_vertical = { ...base, recorte: { proporcao: '9:16', modo: 'atencao' } };
    return out;
  };
  jobs.register('variacoes', async ({ photoId }) => {
    const photo = S.photo(photoId); if (!photo) return;
    const ev = S.event(photo.event_id);
    for (const [kind, params] of Object.entries(await S.variationParams(photo))) {
      const out = await S.renderFor(photo, { paramsOverride: params });
      const v = await replaceCached(photo, kind, out.buffer, out, params);
      await writeMetadata(cfg.exiftool, v.path, { copyFrom: photo.path, fotografo: S.fotografo(), evento: ev, width: out.width, height: out.height });
    }
  });

  // ---------- Edição ----------
  /** Cria uma versão de edição nova (não destrutiva) e a torna atual. */
  S.applyEdit = (photoIds, params, presetId = null) => {
    const clean = sanitizeParams(params);
    const ids = [];
    dbq.tx(() => {
      for (const pid of photoIds) {
        const photo = S.photo(pid); if (!photo) continue;
        const prev = S.editState(photo).params;
        const p = { ...clean, presetId };
        if (prev.baseVersionId && clean.baseVersionId === undefined) p.baseVersionId = prev.baseVersionId;
        const r = dbq.run("INSERT INTO versions(photo_id, kind, params, status) VALUES (?, 'edicao', ?, 'fila')", photo.id, JSON.stringify(p));
        const vid = Number(r.lastInsertRowid);
        dbq.run('UPDATE photos SET edit_version_id = ? WHERE id = ?', vid, photo.id);
        ids.push([photo.id, vid]);
      }
    });
    for (const [photoId, versionId] of ids) { jobs.add('derivar', { photoId }); jobs.add('editar', { photoId, versionId }); }
    return ids.length;
  };

  S.revertEdit = (photoId, versionId = null) => {
    const photo = S.photo(photoId); if (!photo) return false;
    if (versionId) {
      const v = dbq.get("SELECT * FROM versions WHERE id = ? AND photo_id = ? AND kind = 'edicao'", versionId, photoId);
      if (!v) return false;
    }
    dbq.run('UPDATE photos SET edit_version_id = ? WHERE id = ?', versionId || null, photoId);
    jobs.add('derivar', { photoId });
    return true;
  };

  S.rederiveEvent = (eventId) => {
    for (const p of dbq.all('SELECT id FROM photos WHERE event_id = ?', eventId)) jobs.add('derivar', { photoId: p.id });
    dbq.run("DELETE FROM versions WHERE kind = 'entrega' AND photo_id IN (SELECT id FROM photos WHERE event_id = ?)", eventId);
  };

  // ---------- IA (fase 2) ----------
  S.aiQuote = (photoIds, instrucao = '') => {
    const q = adapters.ai.quote(photoIds.length, instrucao);
    const total = q.porFotoCentavos * photoIds.length;
    const r = dbq.run('INSERT INTO ai_quotes(photo_ids, instrucao, provider, por_foto_centavos, total_centavos, moeda) VALUES (?,?,?,?,?,?)',
      JSON.stringify(photoIds), instrucao, adapters.ai.name, q.porFotoCentavos, total, q.moeda);
    return { quoteId: Number(r.lastInsertRowid), provedor: adapters.ai.name, fotos: photoIds.length, porFotoCentavos: q.porFotoCentavos, totalCentavos: total, moeda: q.moeda };
  };
  S.aiRun = (quoteId) => {
    const qt = dbq.get('SELECT * FROM ai_quotes WHERE id = ?', quoteId);
    if (!qt) return { error: 'orçamento não encontrado' };
    if (qt.usado) return { error: 'orçamento já usado' };
    dbq.run('UPDATE ai_quotes SET usado = 1 WHERE id = ?', quoteId);
    const ids = JSON.parse(qt.photo_ids);
    for (const photoId of ids) jobs.add('ia', { photoId, quoteId });
    return { enfileiradas: ids.length };
  };
  jobs.register('ia', async ({ photoId, quoteId }) => {
    const photo = S.photo(photoId); if (!photo) return;
    const qt = dbq.get('SELECT * FROM ai_quotes WHERE id = ?', quoteId);
    const src = await S.renderFor(photo, { quality: 96 });
    const out = await adapters.ai.edit(src.buffer, { instrucao: qt?.instrucao || '' });
    const r = dbq.run("INSERT INTO versions(photo_id, kind, params) VALUES (?, 'ia', ?)", photo.id, JSON.stringify({ quoteId, provedor: adapters.ai.name, instrucao: qt?.instrucao || '' }));
    const id = Number(r.lastInsertRowid); const p = S.versionPath(photo, 'ia', id);
    await fsp.writeFile(p, out);
    await writeMetadata(cfg.exiftool, p, { copyFrom: photo.path, fotografo: S.fotografo(), evento: S.event(photo.event_id) });
    dbq.run('UPDATE versions SET path = ? WHERE id = ?', p, id);
    // o resultado da IA vira a base da edição atual (dá para voltar ao original no histórico)
    S.applyEdit([photo.id], { baseVersionId: id }, null);
  });

  // ---------- Busca por peito e rosto (fase 2) ----------
  jobs.register('ocr', async ({ photoId }) => {
    const photo = S.photo(photoId); if (!photo) return;
    const nums = await adapters.ocr.detect(await fsp.readFile(photo.path));
    for (const n of nums) dbq.run("INSERT OR IGNORE INTO tags(photo_id, kind, value, origem) VALUES (?, 'peito', ?, 'ocr')", photo.id, String(n));
    S.checarNumeros(photo.id);
  });

  // ---------- Pessoas por número de peito ----------
  /** Uma "pessoa" por número de peito: quantas fotos, a melhor para capa, nome e se pediu para não ser fotografada. */
  const maior = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i]; return false; };
  S.pessoasPorNumero = (eventId) => {
    const rows = dbq.all(`SELECT t.value numero, p.id, p.highlight, p.favorite, p.rejected, p.motivo, COALESCE(p.nitidez, 0) nitidez
      FROM tags t JOIN photos p ON p.id = t.photo_id WHERE p.event_id = ? AND t.kind = 'peito'`, eventId);
    const extra = new Map(dbq.all('SELECT * FROM numeros WHERE event_id = ?', eventId).map((x) => [x.numero, x]));
    const g = new Map();
    for (const r of rows) {
      let x = g.get(r.numero);
      if (!x) { x = { numero: r.numero, nome: extra.get(r.numero)?.nome || '', bloqueado: !!extra.get(r.numero)?.bloqueado, fotos: 0, rejeitadas: 0, favoritas: 0, capa: null, _melhor: null }; g.set(r.numero, x); }
      x.fotos++; if (r.rejected) x.rejeitadas++; if (r.favorite) x.favoritas++;
      const nota = [r.rejected ? 0 : 1, r.highlight, r.favorite, r.nitidez];
      if (!x._melhor || maior(nota, x._melhor)) { x._melhor = nota; x.capa = r.id; }
    }
    const pessoas = [...g.values()].map(({ _melhor, ...x }) => x)
      .sort((a, b) => (Number(a.numero) - Number(b.numero)) || a.numero.localeCompare(b.numero));
    const semNumero = dbq.get(`SELECT COUNT(*) n FROM photos p WHERE p.event_id = ? AND p.rejected = 0
      AND NOT EXISTS (SELECT 1 FROM tags t WHERE t.photo_id = p.id AND t.kind = 'peito')`, eventId).n;
    return { pessoas, semNumero };
  };
  S.marcarNumero = (eventId, numero, { nome, bloqueado } = {}) => {
    dbq.run('INSERT OR IGNORE INTO numeros(event_id, numero) VALUES (?, ?)', eventId, numero);
    if (nome !== undefined) dbq.run('UPDATE numeros SET nome = ? WHERE event_id = ? AND numero = ?', String(nome).slice(0, 80), eventId, numero);
    if (bloqueado !== undefined) {
      dbq.run('UPDATE numeros SET bloqueado = ? WHERE event_id = ? AND numero = ?', bloqueado ? 1 : 0, eventId, numero);
      for (const p of S.fotosDoNumero(eventId, numero)) S.checarNumeros(p);
      if (!bloqueado) jobs.add('bloqueio', { eventId }); // quem também estiver na lista por rosto continua fora
    }
  };
  S.fotosDoNumero = (eventId, numero) => dbq.all(`SELECT DISTINCT p.id FROM photos p JOIN tags t ON t.photo_id = p.id
    WHERE p.event_id = ? AND t.kind = 'peito' AND t.value = ?`, eventId, numero).map((x) => x.id);
  /** Foto com algum número bloqueado sai da galeria; sem nenhum, volta (se foi a regra que tirou). */
  S.checarNumeros = (photoId) => {
    const p = S.photo(photoId); if (!p) return;
    const bloq = dbq.get(`SELECT 1 FROM tags t JOIN numeros n ON n.numero = t.value AND n.event_id = ?
      WHERE t.photo_id = ? AND t.kind = 'peito' AND n.bloqueado = 1`, p.event_id, p.id);
    if (bloq) S.rejeitarAuto(p.id, 'bloqueada');
    else if (p.motivo === 'bloqueada') S.aceitarAuto(p.id, 'bloqueada');
  };
  /** Junta dois números (ex.: o OCR leu 258 numa foto que é do 285). O número "de" deixa de existir no evento. */
  S.juntarNumeros = (eventId, de, para) => {
    const fotos = S.fotosDoNumero(eventId, de);
    dbq.tx(() => {
      for (const id of fotos) {
        dbq.run("INSERT OR IGNORE INTO tags(photo_id, kind, value) VALUES (?, 'peito', ?)", id, para);
        dbq.run("DELETE FROM tags WHERE photo_id = ? AND kind = 'peito' AND value = ?", id, de);
      }
      const a = dbq.get('SELECT * FROM numeros WHERE event_id = ? AND numero = ?', eventId, de);
      if (a) {
        dbq.run('INSERT OR IGNORE INTO numeros(event_id, numero) VALUES (?, ?)', eventId, para);
        dbq.run("UPDATE numeros SET nome = CASE WHEN nome = '' THEN ? ELSE nome END, bloqueado = MAX(bloqueado, ?) WHERE event_id = ? AND numero = ?", a.nome, a.bloqueado, eventId, para);
        dbq.run('DELETE FROM numeros WHERE event_id = ? AND numero = ?', eventId, de);
      }
    });
    for (const id of fotos) S.checarNumeros(id);
    return fotos.length;
  };
  S.searchBib = (eventId, numero) => dbq.all(`SELECT DISTINCT p.id FROM photos p JOIN tags t ON t.photo_id = p.id
      WHERE p.event_id = ? AND t.kind = 'peito' AND t.value = ? AND p.rejected = 0 AND p.espera = 0 ORDER BY p.taken_at, p.id`, eventId, String(numero).replace(/\D/g, '')).map((r) => r.id);
  S.searchFace = async (eventId, selfieBuffer) => {
    const q = await adapters.faces.embed(selfieBuffer);
    if (!q.length) return [];
    const rows = dbq.all('SELECT f.photo_id, f.embedding FROM faces f JOIN photos p ON p.id = f.photo_id WHERE p.event_id = ? AND p.rejected = 0 AND p.espera = 0', eventId);
    const best = new Map();
    for (const r of rows) {
      const e = JSON.parse(r.embedding);
      const s = Math.max(...q.map((qq) => cosine(qq, e)));
      if (s >= adapters.faces.limiar && s > (best.get(r.photo_id) ?? -1)) best.set(r.photo_id, s);
    }
    return [...best.entries()].sort((a, b) => b[1] - a[1]).map(([id, score]) => ({ id, score: Math.round(score * 1000) / 1000 }));
  };

  // ---------- Exportar (fase 2) ----------
  jobs.register('exportar', async ({ eventId, destino, photoIds }) => {
    const ev = S.event(eventId); const exp = adapters.exporters[destino];
    if (!ev || !exp) throw permanent('destino inválido');
    const arquivos = [];
    for (const id of photoIds) { const p = S.photo(id); if (p && p.event_id === ev.id) arquivos.push({ path: await S.deliveryFile(p), name: p.name }); }
    const r = await exp.export({ evento: ev, arquivos });
    dbq.run("INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", `exportacao:${eventId}:${destino}`, JSON.stringify({ ...r, em: new Date().toISOString() }));
  });

  return S;
}

const NUM = { angulo: [-15, 15], vinheta: [0, 100], exposicao: [-3, 3], temperatura: [-100, 100], contraste: [-100, 100], saturacao: [-100, 100], realces: [-100, 100], sombras: [-100, 100], brancos: [-100, 100], pretos: [-100, 100], nitidez: [0, 100], lutIntensidade: [0, 100] };
export function sanitizeParams(p = {}) {
  const out = {};
  for (const [k, [lo, hi]] of Object.entries(NUM)) {
    if (p[k] === undefined || p[k] === null || p[k] === '') continue;
    const n = Number(p[k]); if (Number.isFinite(n)) out[k] = Math.max(lo, Math.min(hi, n));
  }
  if (p.lutId) out.lutId = Number(p.lutId);
  if (p.moldura) out.moldura = true;
  if (p.baseVersionId) out.baseVersionId = Number(p.baseVersionId);
  if (p.recorte && typeof p.recorte === 'object') {
    const r = p.recorte;
    if (r.w && r.h) out.recorte = { x: +r.x || 0, y: +r.y || 0, w: +r.w, h: +r.h };
    else if (CROP_RATIOS.includes(r.proporcao)) {
      out.recorte = { proporcao: r.proporcao, modo: r.modo === 'atencao' ? 'atencao' : 'centro' };
      if (r.zoom && Number(r.zoom) < 1) out.recorte.zoom = Math.max(0.3, Number(r.zoom));
    }
  }
  return out;
}
