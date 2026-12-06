// Painel do fotógrafo: /admin/api/* (sessão por cookie).
import express from 'express';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import archiver from 'archiver';
import sharp from 'sharp';
import { getSetting, setSetting } from '../db.js';
import { newToken, hashToken, makeCookie, safeEqual, randomSlug, hashPassword } from '../auth.js';
import { TIPOS, slugify, sanitizeParams } from '../services.js';
import { parseCube } from '../imaging/lut.js';
import { CROP_RATIOS } from '../imaging/render.js';
import { frameTemplate, ESTILOS } from '../imaging/templates.js';
import { xmpToParams } from '../imaging/xmp.js';
import { uploader, requireAdmin, isAdmin, ah, idList, adminPayload } from './common.js';

export function photoFilterSql(filtro) {
  switch (filtro) {
    case 'destaques': return 'AND p.highlight = 1';
    case 'favoritas': return 'AND p.favorite = 1';
    case 'rejeitadas': return 'AND p.rejected = 1';
    case 'nao_rejeitadas': return 'AND p.rejected = 0';
    case 'sem_avaliacao': return 'AND p.favorite = 0 AND p.rejected = 0 AND p.rating = 0';
    case 'amostras': return 'AND p.is_sample = 1';
    case 'editadas': return 'AND p.edit_version_id IS NOT NULL';
    case 'horizontais': return "AND p.orientacao = 'horizontal'";
    case 'verticais': return "AND p.orientacao = 'vertical'";
    case 'espera': return 'AND p.espera = 1';
    case 'auto_rejeitadas': return 'AND p.rejected = 1 AND p.motivo IS NOT NULL';
    case 'visiveis': return 'AND p.rejected = 0 AND p.espera = 0';
    case 'sem_numero': return "AND NOT EXISTS (SELECT 1 FROM tags t WHERE t.photo_id = p.id AND t.kind = 'peito')";
    default: return '';
  }
}

// Filtro opcional por número de peito (?peito=285): devolve [sql, params].
export function peitoSql(v) {
  const n = String(v ?? '').replace(/\D/g, '');
  return n ? ["AND EXISTS (SELECT 1 FROM tags t2 WHERE t2.photo_id = p.id AND t2.kind = 'peito' AND t2.value = ?)", [n]] : ['', []];
}

export function sendZip(res, filename, files) {
  res.set('Content-Type', 'application/zip');
  res.set('Content-Disposition', `attachment; filename="${filename.replace(/[^\w.-]/g, '_')}"`);
  const z = archiver('zip', { store: true }); // JPEG já é comprimido: guarda sem recomprimir
  z.on('error', (e) => res.destroy(e));
  z.pipe(res);
  const used = new Set();
  for (const f of files) {
    let n = f.name; let i = 1;
    while (used.has(n)) n = n.replace(/(\.\w+)?$/, `_${i++}$1`);
    used.add(n);
    z.file(f.path, { name: n });
  }
  z.finalize();
}

export function adminApi(ctx) {
  const { cfg, dbq, jobs, S, V, adapters } = ctx;
  const r = express.Router();
  const up = (mb = 30, files = 1) => uploader(cfg, mb, files);

  // ---------- sessão ----------
  r.post('/login', (req, res) => {
    if (!safeEqual(req.body?.senha || '', cfg.adminPassword)) return res.status(401).json({ error: 'senha incorreta' });
    const c = makeCookie(cfg.sessionSecret, adminPayload(cfg), 30 * 24 * 3600);
    res.cookie('sessao', c, { httpOnly: true, sameSite: 'lax', secure: cfg.cookieSecure, maxAge: 30 * 24 * 3600 * 1000, path: '/' });
    res.json({ ok: true });
  });
  r.post('/logout', (_req, res) => { res.clearCookie('sessao', { path: '/' }); res.json({ ok: true }); });
  r.get('/api/me', (req, res) => res.json({ logado: !!isAdmin(cfg, req) }));

  r.use('/api', requireAdmin(cfg));
  const a = express.Router();
  r.use('/api', a);

  // ---------- painel geral ----------
  a.get('/status', ah(async (_req, res) => {
    res.json({
      ffmpeg: await V.ffmpegStatus(),
      fila: jobs.pending(),
      erros: dbq.all("SELECT id, type, error, updated_at FROM jobs WHERE status = 'erro' ORDER BY id DESC LIMIT 20"),
      provedores: { ia: adapters.ai.name, ocr: adapters.ocr.name, rostos: adapters.faces.name, pagamento: adapters.payment.name },
      baseUrl: cfg.baseUrl,
    });
  }));
  a.post('/status/limpar-erros', (_req, res) => { dbq.run("DELETE FROM jobs WHERE status IN ('erro','feita')"); res.json({ ok: true }); });

  a.get('/fotografo', (_req, res) => res.json(S.fotografo()));
  a.put('/fotografo', (req, res) => {
    const f = {}; for (const k of ['nome', 'email', 'telefone', 'site', 'instagram', 'direitos']) f[k] = String(req.body?.[k] ?? '').slice(0, 300);
    setSetting(dbq, 'fotografo', f); res.json(f);
  });

  // ---------- eventos ----------
  const evOut = (e) => {
    const c = dbq.get(`SELECT COUNT(*) n, SUM(highlight) destaques, SUM(favorite) favoritas, SUM(rejected) rejeitadas, SUM(is_sample) amostras
      FROM photos WHERE event_id = ?`, e.id);
    const wm = S.watermarkFor(e);
    return {
      id: e.id, nome: e.nome, tipo: e.tipo, data: e.data, local: e.local, ativo: !!e.ativo, slug: e.slug,
      temSenha: !!e.senha_hash, entregaCompleta: !!e.entrega_completa, presetId: e.preset_id, frameId: e.frame_id, frameVerticalId: e.frame_vertical_id, variacoesAuto: !!e.variacoes_auto,
      amostraMax: e.amostra_max, precoFotoCentavos: e.preco_foto_centavos, galeria: e.galeria,
      triagem: { nitidezMin: e.nitidez_min, olhosFechados: !!e.olhos_fechados, limitePessoa: e.limite_pessoa },
      fluxo: { modo: e.fluxo, params: JSON.parse(e.fluxo_params || '{}'), pausaMin: e.pausa_lote_min, liberado: !!e.lote_liberado,
        espera: dbq.get('SELECT COUNT(*) n FROM photos WHERE event_id = ? AND espera = 1', e.id).n },
      motivos: Object.fromEntries(dbq.all('SELECT motivo, COUNT(*) n FROM photos WHERE event_id = ? AND rejected = 1 AND motivo IS NOT NULL GROUP BY motivo', e.id).map((x) => [x.motivo, x.n])),
      marca: { texto: wm.texto, opacidade: wm.opacidade, posicao: wm.posicao, escala: wm.escala, modo: wm.modo, logo: !!wm.logoPath },
      link: `${cfg.baseUrl}/g/${e.slug}`,
      fotos: c.n || 0, destaques: c.destaques || 0, favoritas: c.favoritas || 0, rejeitadas: c.rejeitadas || 0, amostras: c.amostras || 0,
      videos: dbq.get('SELECT COUNT(*) n FROM videos WHERE event_id = ?', e.id).n,
    };
  };
  a.get('/events', (_req, res) => res.json(dbq.all('SELECT * FROM events ORDER BY data DESC, id DESC').map(evOut)));
  a.get('/events/:id', (req, res) => { const e = S.event(req.params.id); e ? res.json(evOut(e)) : res.status(404).json({ error: 'não encontrado' }); });

  function validEvent(b, partial = false) {
    const errs = [];
    if (!partial || b.nome !== undefined) if (!String(b.nome || '').trim()) errs.push('nome é obrigatório');
    if (!partial || b.tipo !== undefined) if (!TIPOS.includes(b.tipo)) errs.push(`tipo deve ser ${TIPOS.join(', ')}`);
    if (!partial || b.data !== undefined) if (!/^\d{4}-\d{2}-\d{2}$/.test(b.data || '')) errs.push('data no formato AAAA-MM-DD');
    return errs;
  }
  a.post('/events', (req, res) => {
    const b = req.body || {}; const errs = validEvent(b);
    if (errs.length) return res.status(400).json({ error: errs.join('; ') });
    const slug = `${slugify(b.nome)}-${randomSlug(6)}`;
    const rr = dbq.run('INSERT INTO events(nome, tipo, data, local, slug) VALUES (?,?,?,?,?)', String(b.nome).trim().slice(0, 120), b.tipo, b.data, String(b.local || '').slice(0, 200), slug);
    res.status(201).json(evOut(S.event(rr.lastInsertRowid)));
  });
  a.patch('/events/:id', (req, res) => {
    const e = S.event(req.params.id); if (!e) return res.status(404).json({ error: 'não encontrado' });
    const b = req.body || {}; const errs = validEvent(b, true);
    if (errs.length) return res.status(400).json({ error: errs.join('; ') });
    let rederive = false;
    const set = (col, v) => dbq.run(`UPDATE events SET ${col} = ? WHERE id = ?`, v, e.id);
    if (b.nome !== undefined) { set('nome', String(b.nome).trim().slice(0, 120)); rederive = true; }
    if (b.tipo !== undefined) set('tipo', b.tipo);
    if (b.data !== undefined) { set('data', b.data); rederive = true; }
    if (b.local !== undefined) { set('local', String(b.local).slice(0, 200)); rederive = true; }
    if (b.ativo !== undefined) set('ativo', b.ativo ? 1 : 0);
    if (b.entregaCompleta !== undefined) set('entrega_completa', b.entregaCompleta ? 1 : 0);
    if (b.presetId !== undefined) set('preset_id', b.presetId || null);
    if (b.frameId !== undefined) { set('frame_id', b.frameId || null); rederive = true; }
    if (b.frameVerticalId !== undefined) { set('frame_vertical_id', b.frameVerticalId || null); rederive = true; }
    if (b.variacoesAuto !== undefined) set('variacoes_auto', b.variacoesAuto ? 1 : 0);
    let triagem = false;
    if (b.triagem && typeof b.triagem === 'object') {
      const t = b.triagem;
      if (t.nitidezMin !== undefined) set('nitidez_min', Math.max(0, Math.min(100, Math.round(Number(t.nitidezMin) || 0))));
      if (t.olhosFechados !== undefined) set('olhos_fechados', t.olhosFechados ? 1 : 0);
      if (t.limitePessoa !== undefined) set('limite_pessoa', Math.max(0, Math.min(10000, Math.round(Number(t.limitePessoa) || 0))));
      triagem = true;
    }
    if (b.fluxo && typeof b.fluxo === 'object') {
      const f = b.fluxo;
      if (f.modo !== undefined) {
        if (!['manual', 'auto', 'aprovar'].includes(f.modo)) return res.status(400).json({ error: 'fluxo: manual, auto ou aprovar' });
        set('fluxo', f.modo); set('lote_liberado', 0);
      }
      if (f.params !== undefined) set('fluxo_params', JSON.stringify(sanitizeParams(f.params)));
      if (f.pausaMin !== undefined) set('pausa_lote_min', Math.max(0, Math.min(1440, Math.round(Number(f.pausaMin) || 0))));
    }
    if (b.amostraMax !== undefined) set('amostra_max', Math.max(640, Math.min(6000, Number(b.amostraMax) || 2048)));
    if (b.precoFotoCentavos !== undefined) set('preco_foto_centavos', b.precoFotoCentavos === null ? null : Math.max(0, Math.round(Number(b.precoFotoCentavos))));
    if (b.galeria !== undefined && ['nao_rejeitadas', 'favoritas', 'amostras'].includes(b.galeria)) set('galeria', b.galeria);
    if (b.senha !== undefined) set('senha_hash', b.senha ? hashPassword(b.senha) : null);
    if (b.novoLink) set('slug', `${slugify(b.nome || e.nome)}-${randomSlug(6)}`);
    if (b.marca && typeof b.marca === 'object') {
      const cur = JSON.parse(e.watermark || '{}'); const m = b.marca;
      const nw = { ...cur };
      if (m.texto !== undefined) nw.texto = String(m.texto).slice(0, 200);
      if (m.opacidade !== undefined) nw.opacidade = Math.max(0, Math.min(100, Number(m.opacidade)));
      if (m.posicao !== undefined) nw.posicao = String(m.posicao);
      if (m.escala !== undefined) nw.escala = Math.max(0.3, Math.min(4, Number(m.escala)));
      if (m.modo !== undefined) nw.modo = m.modo === 'repetir' ? 'repetir' : 'canto';
      set('watermark', JSON.stringify(nw)); rederive = true;
    }
    if (rederive) S.rederiveEvent(e.id);
    if (triagem) aplicarTriagem(e.id);
    res.json(evOut(S.event(e.id)));
  });
  a.delete('/events/:id', (req, res) => {
    const e = S.event(req.params.id); if (!e) return res.status(404).json({ error: 'não encontrado' });
    const n = dbq.get('SELECT COUNT(*) n FROM photos WHERE event_id = ?', e.id).n;
    if (n) return res.status(409).json({ error: 'o evento tem fotos; encerre-o em vez de apagar' });
    dbq.run('DELETE FROM events WHERE id = ?', e.id);
    // o SQLite pode reaproveitar o id: um evento novo não herda o logo nem os patrocinadores deste
    for (const p of patrocinadores(e.id)) fs.rmSync(p, { force: true });
    fs.rmSync(S.dir('logos', `${e.id}.png`), { force: true });
    res.json({ ok: true });
  });
  a.post('/events/:id/logo', up(10).single('file'), ah(async (req, res) => {
    const e = S.event(req.params.id); if (!e || !req.file) return res.status(400).json({ error: 'envie um PNG' });
    try { await sharp(req.file.path).png().toFile(S.dir('logos', `${e.id}.png`)); } finally { await fsp.rm(req.file.path, { force: true }); }
    const wm = JSON.parse(e.watermark || '{}'); wm.logo = true;
    dbq.run('UPDATE events SET watermark = ? WHERE id = ?', JSON.stringify(wm), e.id);
    S.rederiveEvent(e.id); res.json(evOut(S.event(e.id)));
  }));
  // Logos dos patrocinadores (PNG, até 8) para a moldura-modelo "Faixa com logos dos patrocinadores"
  const patrocinadores = (id) => (fs.existsSync(S.dir('logos')) ? fs.readdirSync(S.dir('logos')) : []).filter((n) => n.startsWith(`${id}-pat-`)).sort((x, y) => parseInt(x.split('-pat-')[1], 10) - parseInt(y.split('-pat-')[1], 10)).map((n) => S.dir('logos', n));
  a.get('/events/:id/patrocinadores', (req, res) => {
    const e = S.event(req.params.id); if (!e) return res.status(404).end();
    res.json(patrocinadores(e.id).map((p) => path.basename(p)));
  });
  a.get('/events/:id/patrocinadores/:arquivo', (req, res) => {
    const p = patrocinadores(Number(req.params.id)).find((x) => path.basename(x) === req.params.arquivo);
    if (!p) return res.status(404).end();
    res.set('Cache-Control', 'no-store').type('png').sendFile(p);
  });
  // Um envio de logos por evento de cada vez: dois envios juntos não calculam o mesmo número de arquivo.
  const filaPat = new Map();
  const naFila = (id, fn) => { const p = (filaPat.get(id) || Promise.resolve()).then(fn, fn); filaPat.set(id, p.catch(() => {})); return p; };
  const recebeLogos = (req, res, next) => up(10, 8).array('files', 8)(req, res, (err) => {
    if (err?.code === 'LIMIT_FILE_COUNT' || err?.code === 'LIMIT_UNEXPECTED_FILE') return res.status(400).json({ error: 'no máximo 8 logos' });
    next(err);
  });
  a.post('/events/:id/patrocinadores', recebeLogos, ah(async (req, res) => {
    const e = S.event(req.params.id);
    try {
      if (!e || !req.files?.length) return res.status(400).json({ error: 'envie um ou mais PNG' });
      // converte tudo antes de gravar: um arquivo ruim recusa o lote inteiro
      let pngs;
      try { pngs = await Promise.all(req.files.map((f) => sharp(f.path).png().toBuffer())); } catch { return res.status(400).json({ error: 'um dos arquivos não é uma imagem válida' }); }
      const erro = await naFila(e.id, async () => {
        const atuais = patrocinadores(e.id);
        if (atuais.length + pngs.length > 8) return 'no máximo 8 logos';
        let k = atuais.reduce((mx, p) => Math.max(mx, parseInt(path.basename(p).split('-pat-')[1], 10) || 0), 0);
        fs.mkdirSync(S.dir('logos'), { recursive: true });
        for (const b of pngs) await fsp.writeFile(S.dir('logos', `${e.id}-pat-${++k}.png`), b, { flag: 'wx' });
        return null;
      });
      if (erro) return res.status(400).json({ error: erro });
      res.json(patrocinadores(e.id).map((p) => path.basename(p)));
    } finally { for (const f of req.files || []) await fsp.rm(f.path, { force: true }); }
  }));
  a.delete(['/events/:id/patrocinadores', '/events/:id/patrocinadores/:arquivo'], (req, res) => {
    const e = S.event(req.params.id); if (!e) return res.status(404).end();
    for (const p of patrocinadores(e.id)) if (!req.params.arquivo || path.basename(p) === req.params.arquivo) fs.rmSync(p, { force: true });
    res.json(patrocinadores(e.id).map((p) => path.basename(p)));
  });
  a.delete('/events/:id/logo', (req, res) => {
    const e = S.event(req.params.id); if (!e) return res.status(404).end();
    const wm = JSON.parse(e.watermark || '{}'); delete wm.logo;
    dbq.run('UPDATE events SET watermark = ? WHERE id = ?', JSON.stringify(wm), e.id);
    S.rederiveEvent(e.id); res.json(evOut(S.event(e.id)));
  });
  // Prévia da marca d'água/moldura numa foto do evento (ou numa imagem neutra).
  a.get('/events/:id/previa-marca', ah(async (req, res) => {
    const e = S.event(req.params.id); if (!e) return res.status(404).end();
    const vert = req.query.orientacao === 'vertical';
    const p = dbq.get(`SELECT * FROM photos WHERE event_id = ? AND COALESCE(orientacao, 'horizontal') = ? ORDER BY highlight DESC, id LIMIT 1`, e.id, vert ? 'vertical' : 'horizontal');
    let buf;
    if (p) buf = (await S.renderFor(p, { maxSize: 1000, quality: 82, watermark: true, frame: true })).buffer;
    else {
      const { render } = await import('../imaging/render.js');
      const base = await sharp({ create: { width: vert ? 1000 : 1500, height: vert ? 1500 : 1000, channels: 3, background: '#6b7a8f' } }).jpeg().toBuffer();
      buf = (await render({ input: base, frame: S.frameFor(e), watermark: S.watermarkFor(e), ctx: S.eventCtx(e), maxSize: 1000, quality: 82 })).buffer;
    }
    res.type('jpeg').set('Cache-Control', 'no-store').send(buf);
  }));

  // ---------- aparelhos (tokens) ----------
  a.get('/devices', (_req, res) => res.json(dbq.all('SELECT id, nome, token_fim, revogado, last_seen, created_at FROM devices ORDER BY id DESC')));
  a.post('/devices', (req, res) => {
    const nome = String(req.body?.nome || 'iPhone').slice(0, 60); const t = newToken();
    const rr = dbq.run('INSERT INTO devices(nome, token_hash, token_fim) VALUES (?,?,?)', nome, hashToken(t), t.slice(-4));
    res.status(201).json({ id: Number(rr.lastInsertRowid), nome, token: t, aviso: 'Copie agora: o token não é mostrado de novo.' });
  });
  a.delete('/devices/:id', (req, res) => { dbq.run('UPDATE devices SET revogado = 1 WHERE id = ?', Number(req.params.id)); res.json({ ok: true }); });

  // ---------- fotos e seleção ----------
  const photoOut = (p) => ({
    id: p.id, name: p.name, cameraFile: p.camera_file, takenAt: p.taken_at, highlight: !!p.highlight, favorite: !!p.favorite,
    rejected: !!p.rejected, rating: p.rating, sample: !!p.is_sample, edited: !!p.edit_version_id, status: p.status,
    width: p.width, height: p.height, size: p.size, source: p.source, v: p.vstamp || 0, orientacao: p.orientacao,
    peito: p.peito ? p.peito.split(',') : [],
    nitidez: p.nitidez, motivo: p.rejected ? p.motivo : null, espera: !!p.espera, manual: !!p.rej_manual,
  });
  a.get('/events/:id/photos', (req, res) => {
    const ordem = req.query.ordem === 'nome' ? 'p.name' : req.query.ordem === 'recebida' ? 'p.id' : 'COALESCE(p.taken_at, 0), p.id';
    const rows = dbq.all(`SELECT p.*, (SELECT MAX(id) FROM versions v WHERE v.photo_id = p.id AND v.kind = 'miniatura') vstamp,
      (SELECT GROUP_CONCAT(value) FROM tags t WHERE t.photo_id = p.id AND t.kind = 'peito') peito
      FROM photos p WHERE p.event_id = ? ${photoFilterSql(req.query.filtro)} ${peitoSql(req.query.peito)[0]} ORDER BY ${ordem}`, Number(req.params.id), ...peitoSql(req.query.peito)[1]);
    res.json(rows.map(photoOut));
  });
  a.patch('/photos/:id', (req, res) => {
    const p = S.photo(req.params.id); if (!p) return res.status(404).json({ error: 'não encontrada' });
    const b = req.body || {};
    // decisão à mão: as regras automáticas deixam esta foto em paz
    if (b.favorite !== undefined) dbq.run('UPDATE photos SET favorite = ?, rejected = CASE WHEN ? THEN 0 ELSE rejected END, motivo = CASE WHEN ? THEN NULL ELSE motivo END, rej_manual = CASE WHEN ? THEN 1 ELSE rej_manual END WHERE id = ?', b.favorite ? 1 : 0, b.favorite ? 1 : 0, b.favorite ? 1 : 0, b.favorite ? 1 : 0, p.id);
    if (b.rejected !== undefined) dbq.run('UPDATE photos SET rejected = ?, favorite = CASE WHEN ? THEN 0 ELSE favorite END, motivo = NULL, rej_manual = 1 WHERE id = ?', b.rejected ? 1 : 0, b.rejected ? 1 : 0, p.id);
    if (b.rating !== undefined) dbq.run('UPDATE photos SET rating = ? WHERE id = ?', Math.max(0, Math.min(5, Number(b.rating) | 0)), p.id);
    if (b.highlight !== undefined) dbq.run('UPDATE photos SET highlight = ? WHERE id = ?', b.highlight ? 1 : 0, p.id);
    if (b.sample !== undefined) { dbq.run('UPDATE photos SET is_sample = ? WHERE id = ?', b.sample ? 1 : 0, p.id); if (b.sample) jobs.add('amostra', { photoId: p.id }); }
    res.json(photoOut(S.photo(p.id)));
  });
  a.post('/events/:id/selecao', (req, res) => {
    const ev = S.event(req.params.id); if (!ev) return res.status(404).end();
    const ids = idList(req.body?.ids); const acao = req.body?.acao;
    const sql = {
      favoritar: 'UPDATE photos SET favorite = 1, rejected = 0, motivo = NULL, rej_manual = 1', desfavoritar: 'UPDATE photos SET favorite = 0',
      rejeitar: 'UPDATE photos SET rejected = 1, favorite = 0, motivo = NULL, rej_manual = 1', aceitar: 'UPDATE photos SET rejected = 0, motivo = NULL, rej_manual = 1',
      devolver_regras: 'UPDATE photos SET rej_manual = 0',
      amostra: 'UPDATE photos SET is_sample = 1', tirar_amostra: 'UPDATE photos SET is_sample = 0',
      destacar: 'UPDATE photos SET highlight = 1', tirar_destaque: 'UPDATE photos SET highlight = 0',
    }[acao];
    if (!sql || !ids.length) return res.status(400).json({ error: 'ação ou fotos inválidas' });
    dbq.tx(() => { for (const id of ids) dbq.run(`${sql} WHERE id = ? AND event_id = ?`, id, ev.id); });
    if (acao === 'amostra') for (const id of ids) jobs.add('amostra', { photoId: id });
    res.json({ ok: true, fotos: ids.length });
  });

  const kindFile = (p, kind) => {
    if (kind === 'original') return p.path;
    if (/^\d+$/.test(kind)) return dbq.get('SELECT path FROM versions WHERE id = ? AND photo_id = ?', Number(kind), p.id)?.path;
    if (kind === 'edicao') return S.editState(p).version?.path;
    return dbq.get('SELECT path FROM versions WHERE photo_id = ? AND kind = ? ORDER BY id DESC LIMIT 1', p.id, kind)?.path;
  };
  a.get('/photos/:id/arquivo/:kind', ah(async (req, res) => {
    const p = S.photo(req.params.id); if (!p) return res.status(404).end();
    let f = req.params.kind === 'entrega' ? await S.deliveryFile(p) : kindFile(p, req.params.kind);
    if ((!f || !fs.existsSync(f)) && req.params.kind === 'miniatura') {
      // ainda processando: devolve uma miniatura rápida direto do original
      const buf = await sharp(p.path).rotate().resize({ width: cfg.thumbSize, height: cfg.thumbSize, fit: 'inside' }).jpeg({ quality: 70 }).toBuffer();
      return res.type('jpeg').set('Cache-Control', 'no-store').send(buf);
    }
    if (!f || !fs.existsSync(f)) return res.status(404).json({ error: 'versão ainda não gerada' });
    if (req.query.baixar) res.attachment(req.params.kind === 'original' ? p.name : `${path.parse(p.name).name}_${req.params.kind}.jpg`);
    res.set('Cache-Control', 'private, max-age=60').sendFile(f);
  }));
  a.get('/photos/:id', (req, res) => {
    const p = S.photo(req.params.id); if (!p) return res.status(404).end();
    const versions = dbq.all('SELECT id, kind, params, width, height, status, created_at FROM versions WHERE photo_id = ? ORDER BY id', p.id)
      .map((v) => ({ ...v, params: JSON.parse(v.params), atual: v.id === p.edit_version_id }));
    res.json({ ...photoOut(p), versoes: versions, editAtual: S.editState(p).params });
  });
  a.post('/photos/:id/reverter', (req, res) => {
    const ok = S.revertEdit(Number(req.params.id), req.body?.versionId ? Number(req.body.versionId) : null);
    ok ? res.json({ ok: true }) : res.status(400).json({ error: 'versão inválida' });
  });
  a.put('/photos/:id/peito', (req, res) => {
    const p = S.photo(req.params.id); if (!p) return res.status(404).end();
    const nums = (Array.isArray(req.body?.numeros) ? req.body.numeros : String(req.body?.numeros || '').split(/[,\s]+/)).map((n) => String(n).replace(/\D/g, '')).filter(Boolean);
    dbq.tx(() => { dbq.run("DELETE FROM tags WHERE photo_id = ? AND kind = 'peito'", p.id); for (const n of nums) dbq.run("INSERT OR IGNORE INTO tags(photo_id, kind, value) VALUES (?, 'peito', ?)", p.id, n); });
    S.checarNumeros(p.id);
    res.json({ ok: true, numeros: nums });
  });

  // ---------- predefinições e LUT ----------
  a.get('/presets', (_req, res) => res.json(dbq.all('SELECT * FROM presets ORDER BY nome').map((p) => ({ ...p, params: JSON.parse(p.params) }))));
  a.post('/presets', (req, res) => {
    const nome = String(req.body?.nome || '').trim(); if (!nome) return res.status(400).json({ error: 'nome é obrigatório' });
    const rr = dbq.run('INSERT INTO presets(nome, params) VALUES (?, ?)', nome.slice(0, 80), JSON.stringify(sanitizeParams(req.body.params)));
    res.status(201).json({ id: Number(rr.lastInsertRowid) });
  });
  a.patch('/presets/:id', (req, res) => {
    if (req.body?.nome) dbq.run('UPDATE presets SET nome = ? WHERE id = ?', String(req.body.nome).slice(0, 80), Number(req.params.id));
    if (req.body?.params) dbq.run('UPDATE presets SET params = ? WHERE id = ?', JSON.stringify(sanitizeParams(req.body.params)), Number(req.params.id));
    res.json({ ok: true });
  });
  a.delete('/presets/:id', (req, res) => { dbq.run('DELETE FROM presets WHERE id = ?', Number(req.params.id)); res.json({ ok: true }); });
  // Predefinições do Lightroom (.xmp): uma ou várias de uma vez. Cada uma vira uma predefinição da plataforma.
  a.post('/presets/xmp', up(2, 50).array('files', 50), ah(async (req, res) => {
    const files = req.files || [];
    if (!files.length) return res.status(400).json({ error: 'envie um ou mais arquivos .xmp' });
    const criadas = [], erros = [];
    for (const f of files) {
      try {
        const { nome, params, ignorados } = xmpToParams(await fsp.readFile(f.path, 'utf8'));
        const n = String(nome || f.originalname.replace(/\.xmp$/i, '')).slice(0, 80);
        const rr = dbq.run('INSERT INTO presets(nome, params) VALUES (?, ?)', n, JSON.stringify(sanitizeParams(params)));
        criadas.push({ id: Number(rr.lastInsertRowid), nome: n, params: sanitizeParams(params), ignorados });
      } catch (e) { erros.push({ arquivo: f.originalname, erro: e.message }); }
      finally { await fsp.rm(f.path, { force: true }); }
    }
    res.status(criadas.length ? 201 : 400).json({ criadas, erros, ...(criadas.length ? {} : { error: erros[0]?.erro || 'nenhuma predefinição importada' }) });
  }));

  a.get('/luts', (_req, res) => res.json(dbq.all('SELECT id, nome, size, created_at FROM luts ORDER BY nome')));
  a.post('/luts', up(20).single('file'), ah(async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'envie um arquivo .cube' });
    let cube;
    try { cube = parseCube(await fsp.readFile(req.file.path, 'utf8')); } catch (e) { await fsp.rm(req.file.path, { force: true }); return res.status(400).json({ error: e.message }); }
    const nome = String(req.body.nome || req.file.originalname.replace(/\.cube$/i, '')).slice(0, 80);
    const rr = dbq.run('INSERT INTO luts(nome, path, size) VALUES (?, ?, ?)', nome, '', cube.size);
    const id = Number(rr.lastInsertRowid); const dest = S.dir('luts', `${id}.cube`);
    await fsp.rename(req.file.path, dest); dbq.run('UPDATE luts SET path = ? WHERE id = ?', dest, id);
    res.status(201).json({ id, nome, size: cube.size, tipo: cube.kind });
  }));
  a.delete('/luts/:id', (req, res) => { dbq.run('DELETE FROM luts WHERE id = ?', Number(req.params.id)); res.json({ ok: true }); });

  // Prévia ao vivo de ajustes numa foto (não grava nada).
  a.post('/photos/:id/previa-ajustes', ah(async (req, res) => {
    const p = S.photo(req.params.id); if (!p) return res.status(404).end();
    const params = sanitizeParams(req.body?.params || {});
    const out = await S.renderFor({ ...p, edit_version_id: null }, { paramsOverride: params, maxSize: Number(req.body?.tamanho) || 1200, quality: 80 });
    res.type('jpeg').set('Cache-Control', 'no-store').send(out.buffer);
  }));

  // Aplica em lote: predefinição salva (presetId) ou ajustes avulsos (params). Cada foto ganha uma versão nova.
  a.post('/events/:id/aplicar', (req, res) => {
    const ev = S.event(req.params.id); if (!ev) return res.status(404).end();
    let ids = idList(req.body?.ids);
    if (!ids.length && req.body?.filtro) ids = dbq.all(`SELECT p.id FROM photos p WHERE p.event_id = ? ${photoFilterSql(req.body.filtro)}`, ev.id).map((x) => x.id);
    ids = ids.filter((id) => S.photo(id)?.event_id === ev.id);
    let params = req.body?.params; let presetId = null;
    if (req.body?.presetId) {
      const pr = dbq.get('SELECT * FROM presets WHERE id = ?', Number(req.body.presetId));
      if (!pr) return res.status(400).json({ error: 'predefinição não encontrada' });
      params = JSON.parse(pr.params); presetId = pr.id;
    }
    if (!params) return res.status(400).json({ error: 'informe presetId ou params' });
    const n = S.applyEdit(ids, params, presetId);
    res.json({ ok: true, fotos: n });
  });

  // ---------- molduras ----------
  const frameOut = (f) => ({ id: f.id, eventId: f.event_id, nome: f.nome, patrocinador: f.patrocinador, modo: f.modo, escala: f.escala, posicao: f.posicao, orientacao: f.orientacao });
  a.get('/frames', (req, res) => {
    const rows = req.query.eventId ? dbq.all('SELECT * FROM frames WHERE event_id IS NULL OR event_id = ? ORDER BY nome', Number(req.query.eventId)) : dbq.all('SELECT * FROM frames ORDER BY nome');
    res.json(rows.map(frameOut));
  });
  a.post('/frames', up(30).single('file'), ah(async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'envie um PNG com transparência' });
    const meta = await sharp(req.file.path).metadata().catch(() => null);
    if (!meta || meta.format !== 'png') { await fsp.rm(req.file.path, { force: true }); return res.status(400).json({ error: 'a moldura deve ser PNG' }); }
    const b = req.body;
    const rr = dbq.run('INSERT INTO frames(event_id, nome, patrocinador, path, modo, escala, posicao) VALUES (?,?,?,?,?,?,?)',
      b.eventId ? Number(b.eventId) : null, String(b.nome || req.file.originalname).slice(0, 80), String(b.patrocinador || '').slice(0, 80), '',
      b.modo === 'canto' ? 'canto' : 'cobrir', Math.max(0.05, Math.min(1, Number(b.escala) || 0.25)), String(b.posicao || 'southeast'));
    const id = Number(rr.lastInsertRowid); const dest = S.dir('molduras', `${id}.png`);
    await fsp.rename(req.file.path, dest);
    const orient = ['horizontal', 'vertical'].includes(b.orientacao) ? b.orientacao : (meta.height > meta.width ? 'vertical' : meta.width > meta.height ? 'horizontal' : 'qualquer');
    dbq.run('UPDATE frames SET path = ?, orientacao = ? WHERE id = ?', dest, orient, id);
    res.status(201).json(frameOut(dbq.get('SELECT * FROM frames WHERE id = ?', id)));
  }));
  a.patch('/frames/:id', (req, res) => {
    const f = dbq.get('SELECT * FROM frames WHERE id = ?', Number(req.params.id)); if (!f) return res.status(404).end();
    const b = req.body || {};
    if (b.nome !== undefined) dbq.run('UPDATE frames SET nome = ? WHERE id = ?', String(b.nome).slice(0, 80), f.id);
    if (b.patrocinador !== undefined) dbq.run('UPDATE frames SET patrocinador = ? WHERE id = ?', String(b.patrocinador).slice(0, 80), f.id);
    if (b.modo !== undefined) dbq.run('UPDATE frames SET modo = ? WHERE id = ?', b.modo === 'canto' ? 'canto' : 'cobrir', f.id);
    if (b.escala !== undefined) dbq.run('UPDATE frames SET escala = ? WHERE id = ?', Math.max(0.05, Math.min(1, Number(b.escala))), f.id);
    if (b.posicao !== undefined) dbq.run('UPDATE frames SET posicao = ? WHERE id = ?', String(b.posicao), f.id);
    for (const e of dbq.all('SELECT id FROM events WHERE frame_id = ?', f.id)) S.rederiveEvent(e.id);
    res.json(frameOut(dbq.get('SELECT * FROM frames WHERE id = ?', f.id)));
  });
  a.get('/frames/:id/arquivo', (req, res) => {
    const f = dbq.get('SELECT * FROM frames WHERE id = ?', Number(req.params.id)); f ? res.sendFile(f.path) : res.status(404).end();
  });
  a.delete('/frames/:id', (req, res) => {
    const id = Number(req.params.id);
    for (const e of dbq.all('SELECT id FROM events WHERE frame_id = ?', id)) { dbq.run('UPDATE events SET frame_id = NULL WHERE id = ?', e.id); S.rederiveEvent(e.id); }
    dbq.run('DELETE FROM frames WHERE id = ?', id); res.json({ ok: true });
  });

  // ---------- molduras-modelo (horizontal + vertical) ----------
  a.get('/molduras-modelo/estilos', (_req, res) => res.json(ESTILOS));
  a.post('/events/:id/molduras-modelo', ah(async (req, res) => {
    const e = S.event(req.params.id); if (!e) return res.status(404).end();
    const b = req.body || {};
    const estilo = ESTILOS[b.estilo] ? b.estilo : 'faixa';
    const hex = (v, d) => (/^#[0-9a-f]{6}$/i.test(v || '') ? v : d);
    const opts = { estilo, cor: hex(b.cor, '#111111'), corTexto: hex(b.corTexto, '#ffffff'), titulo: String(b.titulo ?? e.nome).slice(0, 80),
      subtitulo: String(b.subtitulo ?? [S.eventCtx(e).data, e.local].filter(Boolean).join(' · ')).slice(0, 120), patrocinador: String(b.patrocinador || '').slice(0, 60),
      logoPath: b.comLogo && JSON.parse(e.watermark || '{}').logo ? S.dir('logos', `${e.id}.png`) : null,
      logos: estilo === 'patrocinadores' ? patrocinadores(e.id) : [] };
    const ids = {};
    for (const [orient, w, h] of [['horizontal', 6000, 3376], ['vertical', 3376, 6000]]) {
      const png = await frameTemplate({ ...opts, width: w, height: h });
      const rr = dbq.run('INSERT INTO frames(event_id, nome, patrocinador, path, modo, orientacao) VALUES (?,?,?,?,?,?)', e.id, `${ESTILOS[estilo]} (${orient})`, opts.patrocinador, '', 'cobrir', orient);
      const id = Number(rr.lastInsertRowid); const dest = S.dir('molduras', `${id}.png`);
      await fsp.writeFile(dest, png); dbq.run('UPDATE frames SET path = ? WHERE id = ?', dest, id);
      ids[orient] = id;
    }
    dbq.run('UPDATE events SET frame_id = ?, frame_vertical_id = ? WHERE id = ?', ids.horizontal, ids.vertical, e.id);
    S.rederiveEvent(e.id);
    res.status(201).json({ horizontal: ids.horizontal, vertical: ids.vertical });
  }));
  // Guia em branco para desenhar a própria moldura (Canva, Photoshop): tamanho exato e margem de segurança.
  a.get('/molduras-modelo/guia/:orientacao.png', ah(async (req, res) => {
    const vert = req.params.orientacao === 'vertical';
    const [w, h] = vert ? [3376, 6000] : [6000, 3376];
    const m = Math.round(Math.min(w, h) * 0.05);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect x="${m}" y="${m}" width="${w - 2 * m}" height="${h - 2 * m}" fill="none" stroke="#00b4ff" stroke-width="6" stroke-dasharray="40 30"/>
      <text x="${w / 2}" y="${h / 2}" text-anchor="middle" font-family="DejaVu Sans, Arial" font-size="${Math.round(Math.min(w, h) * 0.03)}" fill="#00b4ff">${w}×${h} · área segura dentro da linha · apague este guia e deixe o centro transparente</text></svg>`;
    res.type('png').attachment(`guia-moldura-${vert ? 'vertical' : 'horizontal'}.png`).send(await sharp(Buffer.from(svg)).png().toBuffer());
  }));

  // ---------- fluxo de chegada: aprovar o lote ----------
  a.post('/events/:id/lote/aprovar', (req, res) => {
    const ev = S.event(req.params.id); if (!ev) return res.status(404).end();
    const params = req.body?.params ?? JSON.parse(ev.fluxo_params || '{}');
    res.json({ ok: true, fotos: S.aprovarLote(ev.id, params), evento: evOut(S.event(ev.id)) });
  });
  a.post('/events/:id/lote/travar', (req, res) => {
    const ev = S.event(req.params.id); if (!ev) return res.status(404).end();
    dbq.run('UPDATE events SET lote_liberado = 0 WHERE id = ?', ev.id); res.json(evOut(S.event(ev.id)));
  });

  // ---------- triagem automática ----------
  function aplicarTriagem(eventId) {
    const ev = S.event(eventId);
    const r = S.reavaliarNitidez(eventId);
    if (!ev.olhos_fechados) for (const p of dbq.all("SELECT id FROM photos WHERE event_id = ? AND motivo = 'olhos'", eventId)) S.aceitarAuto(p.id, 'olhos');
    const indexar = S.precisaRostos(ev) ? S.indexarRostosFaltando(eventId) : 0;
    const lim = S.calcularLimite(eventId);
    return { nitidez: r, limite: lim, indexando: indexar };
  }
  a.post('/events/:id/triagem/reavaliar', (req, res) => {
    const ev = S.event(req.params.id); if (!ev) return res.status(404).end();
    if (ev.olhos_fechados) for (const p of dbq.all('SELECT id FROM photos WHERE event_id = ? AND rostos_ok = 1', ev.id)) jobs.add('rostos', { photoId: p.id });
    res.json(aplicarTriagem(ev.id));
  });
  a.get('/events/:id/triagem/pessoas', (req, res) => {
    const ev = S.event(req.params.id); if (!ev) return res.status(404).end();
    const indexadas = dbq.get('SELECT COUNT(*) n FROM photos WHERE event_id = ? AND rostos_ok = 1', ev.id).n;
    res.json({ indexadas, ...(ev.limite_pessoa ? S.calcularLimite(ev.id) : { pessoas: null }) });
  });

  // ---------- pessoas (por enquanto, agrupadas pelo número de peito) ----------
  const numeroOk = (v) => String(v ?? '').replace(/\D/g, '').slice(0, 12);
  a.get('/events/:id/pessoas', (req, res) => {
    const ev = S.event(req.params.id); if (!ev) return res.status(404).end();
    const r = S.pessoasPorNumero(ev.id);
    res.json({ ...r, link: `${cfg.baseUrl}/g/${ev.slug}`, ocr: adapters.ocr.name });
  });
  a.put('/events/:id/pessoas/:numero', (req, res) => {
    const ev = S.event(req.params.id); const n = numeroOk(req.params.numero);
    if (!ev || !n) return res.status(404).end();
    S.marcarNumero(ev.id, n, { nome: req.body?.nome, bloqueado: req.body?.bloqueado });
    res.json(S.pessoasPorNumero(ev.id).pessoas.find((x) => x.numero === n) || { numero: n });
  });
  a.post('/events/:id/pessoas/juntar', (req, res) => {
    const ev = S.event(req.params.id); if (!ev) return res.status(404).end();
    const de = numeroOk(req.body?.de), para = numeroOk(req.body?.para);
    if (!de || !para || de === para) return res.status(400).json({ error: 'informe dois números diferentes' });
    res.json({ ok: true, fotos: S.juntarNumeros(ev.id, de, para) });
  });

  // ---------- quem não quer ser fotografado ----------
  const blOut = (b) => ({ id: b.id, nome: b.nome, eventId: b.event_id, criadoEm: b.created_at });
  a.get('/bloqueados', (req, res) => {
    const rows = req.query.eventId ? S.bloqueadosDo(Number(req.query.eventId)) : dbq.all('SELECT * FROM bloqueados ORDER BY id DESC');
    res.json(rows.map(blOut));
  });
  a.post('/bloqueados', up(15).single('file'), ah(async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'envie uma foto do rosto' });
    let faces;
    try {
      const buf = await fsp.readFile(req.file.path);
      faces = adapters.faces.analyze ? (await adapters.faces.analyze(buf)).map((f) => f.embedding) : await adapters.faces.embed(buf);
      if (!faces.length) return res.status(400).json({ error: 'não achei um rosto nessa foto; use uma de frente e com boa luz' });
      const eventId = req.body.eventId ? Number(req.body.eventId) : null;
      const rr = dbq.run('INSERT INTO bloqueados(event_id, nome, embedding) VALUES (?, ?, ?)', eventId, String(req.body.nome || '').slice(0, 80), JSON.stringify(faces[0]));
      const id = Number(rr.lastInsertRowid); const dest = S.dir('logos', `bloqueado-${id}.jpg`);
      await sharp(buf).rotate().resize(240, 240, { fit: 'cover' }).jpeg({ quality: 80 }).toFile(dest);
      dbq.run('UPDATE bloqueados SET path = ? WHERE id = ?', dest, id);
      jobs.add('bloqueio', { eventId });
      res.status(201).json(blOut(dbq.get('SELECT * FROM bloqueados WHERE id = ?', id)));
    } finally { await fsp.rm(req.file.path, { force: true }); }
  }));
  a.get('/bloqueados/:id/foto', (req, res) => {
    const b = dbq.get('SELECT path FROM bloqueados WHERE id = ?', Number(req.params.id));
    b?.path && fs.existsSync(b.path) ? res.sendFile(b.path) : res.status(404).end();
  });
  a.delete('/bloqueados/:id', (req, res) => {
    const b = dbq.get('SELECT * FROM bloqueados WHERE id = ?', Number(req.params.id)); if (!b) return res.status(404).end();
    dbq.run('DELETE FROM bloqueados WHERE id = ?', b.id); if (b.path) fsp.rm(b.path, { force: true });
    jobs.add('bloqueio', { eventId: b.event_id });
    res.json({ ok: true });
  });

  // ---------- variações automáticas ----------
  a.post('/events/:id/variacoes', (req, res) => {
    const ev = S.event(req.params.id); if (!ev) return res.status(404).end();
    let ids = idList(req.body?.ids);
    if (!ids.length) ids = dbq.all(`SELECT p.id FROM photos p WHERE p.event_id = ? ${photoFilterSql(req.body?.filtro || 'favoritas')}`, ev.id).map((x) => x.id);
    ids = ids.filter((id) => S.photo(id)?.event_id === ev.id);
    for (const id of ids) jobs.add('variacoes', { photoId: id });
    res.json({ ok: true, fotos: ids.length });
  });
  // Usa uma variação ou recorte como a edição atual (cria uma versão de edição nova com os mesmos ajustes).
  a.post('/photos/:id/usar-versao', (req, res) => {
    const p = S.photo(req.params.id); if (!p) return res.status(404).end();
    const v = dbq.get('SELECT * FROM versions WHERE id = ? AND photo_id = ?', Number(req.body?.versionId), p.id);
    if (!v || !/^(var_|recorte_)/.test(v.kind)) return res.status(400).json({ error: 'versão inválida' });
    S.applyEdit([p.id], JSON.parse(v.params), null);
    res.json({ ok: true });
  });

  // ---------- entrega ----------
  a.get('/events/:id/zip', ah(async (req, res) => {
    const ev = S.event(req.params.id); if (!ev) return res.status(404).end();
    let ids = idList(req.query.ids);
    if (!ids.length) ids = dbq.all(`SELECT p.id FROM photos p WHERE p.event_id = ? ${photoFilterSql(req.query.filtro || 'nao_rejeitadas')} ${peitoSql(req.query.peito)[0]} ORDER BY p.taken_at, p.id`, ev.id, ...peitoSql(req.query.peito)[1]).map((x) => x.id);
    const tipo = ['original', 'entrega', 'amostra'].includes(req.query.tipo) ? req.query.tipo : 'entrega';
    const files = [];
    for (const id of ids) {
      const p = S.photo(id); if (!p || p.event_id !== ev.id) continue;
      const f = tipo === 'original' ? p.path : tipo === 'entrega' ? await S.deliveryFile(p) : kindFile(p, 'amostra');
      if (f && fs.existsSync(f)) files.push({ path: f, name: p.name });
    }
    const pe = String(req.query.peito || '').replace(/\D/g, '');
    sendZip(res, `${ev.data}_${slugify(ev.nome)}${pe ? `_peito-${pe}` : ''}_${tipo}.zip`, files);
  }));

  // ---------- fase 2 ----------
  a.post('/ia/orcamento', (req, res) => {
    const ids = idList(req.body?.ids).filter((id) => S.photo(id));
    if (!ids.length) return res.status(400).json({ error: 'selecione fotos' });
    res.json(S.aiQuote(ids, String(req.body?.instrucao || '').slice(0, 1000)));
  });
  a.post('/ia/executar', (req, res) => {
    const out = S.aiRun(Number(req.body?.quoteId));
    out.error ? res.status(400).json(out) : res.json(out);
  });
  a.post('/events/:id/recortes', (req, res) => {
    const ev = S.event(req.params.id); if (!ev) return res.status(404).end();
    const ids = idList(req.body?.ids).filter((id) => S.photo(id)?.event_id === ev.id);
    const props = (req.body?.proporcoes || ['4:5', '9:16', '1:1']).filter((x) => CROP_RATIOS.includes(x));
    for (const id of ids) for (const proporcao of props) jobs.add('recorte', { photoId: id, proporcao });
    res.json({ ok: true, tarefas: ids.length * props.length });
  });
  a.post('/events/:id/ocr', (req, res) => {
    const ev = S.event(req.params.id); if (!ev) return res.status(404).end();
    let ids = idList(req.body?.ids); if (!ids.length) ids = dbq.all('SELECT id FROM photos WHERE event_id = ?', ev.id).map((x) => x.id);
    for (const id of ids) jobs.add('ocr', { photoId: id });
    res.json({ ok: true, fotos: ids.length, provedor: adapters.ocr.name });
  });
  a.post('/events/:id/rostos', (req, res) => {
    const ev = S.event(req.params.id); if (!ev) return res.status(404).end();
    const ids = dbq.all('SELECT id FROM photos WHERE event_id = ? AND rejected = 0', ev.id).map((x) => x.id);
    for (const id of ids) jobs.add('rostos', { photoId: id });
    res.json({ ok: true, fotos: ids.length, provedor: adapters.faces.name });
  });
  a.post('/events/:id/exportar', (req, res) => {
    const ev = S.event(req.params.id); if (!ev) return res.status(404).end();
    const destino = req.body?.destino; if (!adapters.exporters[destino]) return res.status(400).json({ error: 'destino: pasta, fotop ou drive' });
    let ids = idList(req.body?.ids);
    if (!ids.length) ids = dbq.all(`SELECT p.id FROM photos p WHERE p.event_id = ? ${photoFilterSql(req.body?.filtro || 'favoritas')}`, ev.id).map((x) => x.id);
    jobs.add('exportar', { eventId: ev.id, destino, photoIds: ids });
    res.json({ ok: true, fotos: ids.length, ultimo: getSetting(dbq, `exportacao:${ev.id}:${destino}`) });
  });
  a.get('/events/:id/videos', (req, res) => {
    const vids = dbq.all('SELECT * FROM videos WHERE event_id = ? ORDER BY id', Number(req.params.id));
    res.json(vids.map((v) => ({ id: v.id, name: v.name, size: v.size, highlight: !!v.highlight, orientacao: v.orientacao,
      versoes: dbq.all('SELECT id, params, status, error, created_at FROM video_versions WHERE video_id = ? ORDER BY id', v.id).map((x) => ({ ...x, params: JSON.parse(x.params) })) })));
  });
  a.post('/videos/:id/versoes', (req, res) => {
    const v = dbq.get('SELECT * FROM videos WHERE id = ?', Number(req.params.id)); if (!v) return res.status(404).end();
    const b = req.body || {};
    const params = { presetId: b.presetId ? Number(b.presetId) : null, ajustes: b.ajustes ? sanitizeParams(b.ajustes) : undefined,
      inicio: b.inicio ? Number(b.inicio) : null, fim: b.fim ? Number(b.fim) : null, vertical: !!b.vertical, marca: !!b.marca, moldura: !!b.moldura };
    res.status(201).json({ id: V.render(v.id, params) });
  });
  a.get('/videos/versoes/:id/arquivo', (req, res) => {
    const vv = dbq.get('SELECT * FROM video_versions WHERE id = ?', Number(req.params.id));
    if (!vv?.path || !fs.existsSync(vv.path)) return res.status(404).end();
    if (req.query.baixar) res.attachment(path.basename(vv.path));
    res.sendFile(vv.path);
  });
  a.get('/videos/:id/original', (req, res) => {
    const v = dbq.get('SELECT * FROM videos WHERE id = ?', Number(req.params.id)); v ? res.sendFile(v.path) : res.status(404).end();
  });
  a.get('/events/:id/pedidos', (req, res) => res.json(dbq.all('SELECT id, photo_ids, total_centavos, status, provider, contato, created_at, paid_at FROM orders WHERE event_id = ? ORDER BY id DESC', Number(req.params.id))));

  return r;
}
