// API chamada pelo app da câmera (ILCE Remote, aba "No iPhone") e pela importação do cartão.
import express from 'express';
import fsp from 'node:fs/promises';
import { isPrivateHttpOrigin } from '../auth.js';
import { safeName } from '../services.js';
import { parseTakenAt } from '../tempo.js';
import { uploader, requireDeviceOrAdmin, ah } from './common.js';

export function cameraApi(ctx) {
  const { cfg, dbq, S, V } = ctx;
  const r = express.Router();

  // CORS: a página que envia é HTTP numa origem local que muda (http://192.168.0.216:8080, http://172.20.10.x:8080).
  r.use((req, res, next) => {
    const origin = req.get('origin');
    const allowed = origin && (isPrivateHttpOrigin(origin) || cfg.corsExtraOrigins.includes(origin) || origin === cfg.baseUrl);
    res.vary('Origin');
    if (allowed) {
      res.set('Access-Control-Allow-Origin', origin);
      res.set('Access-Control-Expose-Headers', 'Location, Retry-After, Content-Length');
    }
    if (req.method === 'OPTIONS') {
      if (!allowed) return res.status(403).end();
      res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.set('Access-Control-Allow-Headers', req.get('access-control-request-headers') ? 'Authorization, Content-Type, X-Requested-With' : 'Authorization, Content-Type');
      res.set('Access-Control-Max-Age', '600');
      if (req.get('access-control-request-private-network')) res.set('Access-Control-Allow-Private-Network', 'true');
      return res.status(204).end();
    }
    next();
  });

  const auth = requireDeviceOrAdmin(ctx);

  r.get('/ping', auth, (req, res) => res.json({ ok: true, aparelho: req.device?.nome || 'painel' }));

  r.get('/events', auth, (_req, res) => {
    res.json(dbq.all('SELECT id, nome, tipo, data FROM events WHERE ativo = 1 ORDER BY data DESC, id DESC'));
  });

  const upPhoto = uploader(cfg, cfg.maxUploadMb);
  r.post('/events/:id/photos', auth, upPhoto.single('file'), ah(async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'falta o campo file' });
    const name = safeName(req.body.name || req.file.originalname);
    if (!name || !/\.jpe?g$/i.test(name)) { await fsp.rm(req.file.path, { force: true }); return res.status(400).json({ error: 'name inválido (use algo como 2026-12-05_corrida_0001.jpg)' }); }
    const out = await S.ingestPhoto({
      eventId: Number(req.params.id), tmpPath: req.file.path, name,
      cameraFile: req.body.cameraFile ? String(req.body.cameraFile).slice(0, 40) : null,
      takenAt: parseTakenAt(req.body.takenAt, cfg.fuso),
      highlight: /^(true|1|sim)$/i.test(String(req.body.highlight || '')),
      source: req.device ? 'api' : 'importacao',
    });
    if (out.code === 201) res.set('Location', `/admin/api/photos/${out.body.id}`);
    res.status(out.code).json(out.body);
  }));

  // Para retomar uma fila: diz quais arquivos o evento já tem (aditivo ao contrato, opcional para o app da câmera).
  // Com sizes (mesma ordem de names) só conta como existente o mesmo nome com o mesmo tamanho:
  // o mesmo nome vindo de outra câmera é outra foto e precisa ser enviado.
  r.post('/events/:id/photos/exists', auth, (req, res) => {
    const names = Array.isArray(req.body?.names) ? req.body.names.slice(0, 5000).map(String) : [];
    const sizes = Array.isArray(req.body?.sizes) ? req.body.sizes.slice(0, 5000).map(Number) : null;
    const ev = S.event(req.params.id); if (!ev) return res.status(404).json({ error: 'evento não encontrado' });
    const have = new Map();
    for (const x of dbq.all('SELECT name, size FROM photos WHERE event_id = ?', ev.id)) {
      if (!have.has(x.name)) have.set(x.name, new Set());
      have.get(x.name).add(x.size);
    }
    res.json({ existentes: names.filter((n, i) => have.has(n) && (!sizes || !Number.isFinite(sizes[i]) || have.get(n).has(sizes[i]))) });
  });

  const upVideo = uploader(cfg, cfg.maxVideoMb);
  r.post('/events/:id/videos', auth, upVideo.single('file'), ah(async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'falta o campo file' });
    const name = safeName(req.body.name || req.file.originalname);
    if (!name || !/\.(mp4|mov|m4v)$/i.test(name)) { await fsp.rm(req.file.path, { force: true }); return res.status(400).json({ error: 'name inválido (MP4/MOV)' }); }
    const out = await V.ingestVideo({ eventId: Number(req.params.id), tmpPath: req.file.path, name, takenAt: parseTakenAt(req.body.takenAt, cfg.fuso), highlight: /^(true|1)$/i.test(String(req.body.highlight || '')) });
    res.status(out.code).json(out.body);
  }));

  r.use((_req, res) => res.status(404).json({ error: 'rota não encontrada' }));
  return r;
}
