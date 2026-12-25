// Galeria pública do evento: /g/:slug
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { parseCookies, makeCookie, readCookie, checkPassword } from '../auth.js';
import { slugify } from '../services.js';
import { PUBLIC_DIR } from '../app.js';
import { sendZip } from './admin.js';
import { uploader, ah, idList, isAdmin } from './common.js';
import { imagemLegivel } from '../verificacao.js';

export function publicGallery(ctx) {
  const { cfg, dbq, S, adapters } = ctx;
  const r = express.Router();
  const upSelfie = uploader(cfg, 15);
  // Rota aberta ao público: poucas selfies por vez e até 64 MP, para não esgotar a memória.
  const MAX_SELFIES = 2, MAX_PIXELS_SELFIE = 64_000_000;
  let selfies = 0;

  const bySlug = (slug) => dbq.get('SELECT * FROM events WHERE slug = ?', String(slug));
  const unlocked = (req, ev) => !ev.senha_hash || isAdmin(cfg, req) || readCookie(cfg.sessionSecret, parseCookies(req)[`g${ev.id}`], `g${ev.id}:${ev.senha_hash.slice(0, 12)}`);
  // Fotos em espera (lote ainda não aprovado) não aparecem para o cliente.
  const visibleSql = (ev) => (ev.galeria === 'favoritas' ? 'AND favorite = 1 AND rejected = 0 AND espera = 0' : ev.galeria === 'amostras' ? 'AND is_sample = 1 AND rejected = 0 AND espera = 0' : 'AND rejected = 0 AND espera = 0');
  const visible = (ev, id) => dbq.get(`SELECT * FROM photos WHERE id = ? AND event_id = ? ${visibleSql(ev)}`, Number(id), ev.id);
  const paidIds = (ev, token) => {
    if (!token) return new Set();
    const o = dbq.get("SELECT * FROM orders WHERE token = ? AND event_id = ? AND status = 'pago'", String(token), ev.id);
    return new Set(o ? JSON.parse(o.photo_ids) : []);
  };
  const canFull = (req, ev, id) => ev.entrega_completa || paidIds(ev, req.query.pedido).has(Number(id));

  r.param('slug', (req, res, next, slug) => {
    const ev = bySlug(slug);
    if (!ev) return res.status(404).send('Galeria não encontrada');
    req.ev = ev; next();
  });

  const page = (_req, res) => res.sendFile(path.join(PUBLIC_DIR, 'galeria', 'index.html'));
  r.get('/:slug', page);
  r.get('/:slug/compra/:token', page);

  r.post('/:slug/entrar', (req, res) => {
    const ev = req.ev;
    if (!ev.senha_hash || !checkPassword(req.body?.senha || '', ev.senha_hash)) return res.status(401).json({ error: 'senha incorreta' });
    res.cookie(`g${ev.id}`, makeCookie(cfg.sessionSecret, `g${ev.id}:${ev.senha_hash.slice(0, 12)}`, 60 * 24 * 3600), { httpOnly: true, sameSite: 'lax', secure: cfg.cookieSecure, path: `/g/${ev.slug}` });
    res.json({ ok: true });
  });

  // Tudo abaixo exige a senha (quando o evento tem).
  r.use('/:slug', (req, res, next) => (unlocked(req, req.ev) ? next() : res.status(401).json({ error: 'senha', precisaSenha: true })));

  r.get('/:slug/api', (req, res) => {
    const ev = req.ev; const f = S.fotografo();
    const paid = paidIds(ev, req.query.pedido);
    const fotos = dbq.all(`SELECT id, name, highlight, is_sample, width, height, taken_at FROM photos WHERE event_id = ? ${visibleSql(ev)} AND status = 'pronta' ORDER BY highlight DESC, COALESCE(taken_at, 0), id`, ev.id)
      .map((p) => ({ id: p.id, nome: p.name, destaque: !!p.highlight, amostra: !!p.is_sample, w: p.width, h: p.height, completa: !!ev.entrega_completa || paid.has(p.id) }));
    res.json({
      evento: { nome: ev.nome, tipo: ev.tipo, data: ev.data, local: ev.local },
      fotografo: { nome: f.nome, instagram: f.instagram, site: f.site, telefone: f.telefone },
      entregaCompleta: !!ev.entrega_completa,
      venda: ev.preco_foto_centavos ? { precoFotoCentavos: ev.preco_foto_centavos, provedor: adapters.payment.name } : null,
      busca: { peito: ev.tipo === 'corrida', rosto: true },
      fotos,
    });
  });

  r.get('/:slug/foto/:id/:kind', ah(async (req, res) => {
    const ev = req.ev; const p = visible(ev, req.params.id);
    if (!p) return res.status(404).end();
    let f = null; const kind = req.params.kind;
    if (kind === 'previa') f = dbq.get("SELECT path FROM versions WHERE photo_id = ? AND kind = 'previa' ORDER BY id DESC LIMIT 1", p.id)?.path;
    else if (kind === 'amostra') { if (!p.is_sample) return res.status(403).end(); f = dbq.get("SELECT path FROM versions WHERE photo_id = ? AND kind = 'amostra' ORDER BY id DESC LIMIT 1", p.id)?.path; }
    else if (kind === 'completa') { if (!canFull(req, ev, p.id)) return res.status(403).json({ error: 'disponível após a compra' }); f = await S.deliveryFile(p); }
    else return res.status(404).end();
    if (!f || !fs.existsSync(f)) return res.status(404).end();
    if (req.query.baixar) res.attachment(kind === 'completa' ? p.name : `${path.parse(p.name).name}_${kind}.jpg`);
    res.set('Cache-Control', kind === 'completa' ? 'private, no-store' : 'public, max-age=300').sendFile(f);
  }));

  r.get('/:slug/zip', ah(async (req, res) => {
    const ev = req.ev; const ids = idList(req.query.ids);
    const all = dbq.all(`SELECT * FROM photos WHERE event_id = ? ${visibleSql(ev)} ORDER BY COALESCE(taken_at, 0), id`, ev.id).filter((p) => !ids.length || ids.includes(p.id));
    const files = [];
    for (const p of all) {
      if (canFull(req, ev, p.id)) files.push({ path: await S.deliveryFile(p), name: p.name });
      else if (p.is_sample) { const v = dbq.get("SELECT path FROM versions WHERE photo_id = ? AND kind = 'amostra' ORDER BY id DESC LIMIT 1", p.id); if (v?.path) files.push({ path: v.path, name: `${path.parse(p.name).name}_amostra.jpg` }); }
    }
    if (!files.length) return res.status(404).json({ error: 'nada para baixar' });
    sendZip(res, `${ev.data}_${slugify(ev.nome)}.zip`, files);
  }));

  // Busca por número de peito e por rosto (fase 2)
  r.get('/:slug/busca/peito/:numero', (req, res) => {
    const vis = new Set(dbq.all(`SELECT id FROM photos WHERE event_id = ? ${visibleSql(req.ev)}`, req.ev.id).map((x) => x.id));
    res.json({ ids: S.searchBib(req.ev.id, req.params.numero).filter((id) => vis.has(id)) });
  });
  r.post('/:slug/busca/rosto', upSelfie.single('selfie'), ah(async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'envie a selfie' });
    if (selfies >= MAX_SELFIES) {
      await fs.promises.rm(req.file.path, { force: true });
      return res.status(503).set('Retry-After', '5').json({ error: 'muitas buscas agora; tente de novo em instantes' });
    }
    selfies++;
    try {
      if (!await imagemLegivel(req.file.path, ['jpeg', 'png', 'webp'], MAX_PIXELS_SELFIE)) return res.status(415).json({ error: 'envie a selfie em JPEG, PNG ou WebP, com até 64 megapixels' });
      const buf = await fs.promises.readFile(req.file.path);
      const vis = new Set(dbq.all(`SELECT id FROM photos WHERE event_id = ? ${visibleSql(req.ev)}`, req.ev.id).map((x) => x.id));
      res.json({ resultados: (await S.searchFace(req.ev.id, buf)).filter((x) => vis.has(x.id)), provedor: adapters.faces.name });
    } finally { selfies--; fs.promises.rm(req.file.path, { force: true }); }
  }));

  // Venda (fase 2)
  r.post('/:slug/pedido', ah(async (req, res) => {
    const ev = req.ev;
    if (!ev.preco_foto_centavos) return res.status(400).json({ error: 'este evento não tem venda' });
    const ids = idList(req.body?.ids).filter((id) => visible(ev, id));
    if (!ids.length) return res.status(400).json({ error: 'escolha as fotos' });
    const token = crypto.randomBytes(18).toString('base64url');
    const rr = dbq.run('INSERT INTO orders(event_id, photo_ids, total_centavos, provider, token, contato) VALUES (?,?,?,?,?,?)',
      ev.id, JSON.stringify(ids), ids.length * ev.preco_foto_centavos, adapters.payment.name, token, String(req.body?.contato || '').slice(0, 200));
    const order = dbq.get('SELECT * FROM orders WHERE id = ?', rr.lastInsertRowid);
    const co = await adapters.payment.createCheckout(order, { baseUrl: cfg.baseUrl, slug: ev.slug });
    dbq.run('UPDATE orders SET provider_ref = ? WHERE id = ?', co.ref, order.id);
    res.status(201).json({ pedido: token, totalCentavos: order.total_centavos, pagar: co.url });
  }));
  r.get('/:slug/pedido/:token', (req, res) => {
    const o = dbq.get('SELECT * FROM orders WHERE token = ? AND event_id = ?', req.params.token, req.ev.id);
    if (!o) return res.status(404).json({ error: 'pedido não encontrado' });
    res.json({ status: o.status, ids: JSON.parse(o.photo_ids), totalCentavos: o.total_centavos });
  });
  if (adapters.payment.name === 'fake') {
    r.get('/:slug/pagamento-teste/:token', (req, res) => {
      const o = dbq.get('SELECT * FROM orders WHERE token = ? AND event_id = ?', req.params.token, req.ev.id);
      if (!o) return res.status(404).send('pedido não encontrado');
      res.type('html').send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pagamento de teste</title>
<body style="font-family:system-ui;max-width:420px;margin:40px auto;padding:0 16px"><h1>Pagamento de teste</h1>
<p>Provedor falso (PAYMENT_PROVIDER=fake). Nenhum dinheiro é cobrado.</p><p>Total: R$ ${(o.total_centavos / 100).toFixed(2).replace('.', ',')}</p>
<form method="post"><button style="font-size:18px;padding:12px 20px">Simular pagamento aprovado</button></form></body>`);
    });
    r.post('/:slug/pagamento-teste/:token', express.urlencoded({ extended: false }), (req, res) => {
      const o = dbq.get('SELECT * FROM orders WHERE token = ? AND event_id = ?', req.params.token, req.ev.id);
      if (!o) return res.status(404).end();
      dbq.run("UPDATE orders SET status = 'pago', paid_at = datetime('now') WHERE id = ?", o.id);
      res.redirect(`/g/${req.ev.slug}/compra/${o.token}`);
    });
  }
  return r;
}

export function paymentWebhook(ctx) {
  const { dbq, adapters } = ctx;
  return (req, res) => {
    const w = adapters.payment.parseWebhook(req);
    if (!w) return res.status(400).json({ error: 'assinatura inválida' });
    if (w.pago) dbq.run("UPDATE orders SET status = 'pago', paid_at = datetime('now') WHERE provider_ref = ? AND status <> 'pago'", String(w.ref));
    res.json({ ok: true });
  };
}
