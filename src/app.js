import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, q } from './db.js';
import { JobQueue } from './jobs.js';
import { createServices } from './services.js';
import { setupVideo } from './video.js';
import { createAiProvider } from './adapters/ai.js';
import { createOcr } from './adapters/ocr.js';
import { createFaces } from './adapters/faces.js';
import { createPayment } from './adapters/payment.js';
import { createExporters } from './adapters/exporters.js';
import { cameraApi } from './routes/api.js';
import { adminApi } from './routes/admin.js';
import { publicGallery, paymentWebhook } from './routes/public.js';

const here = path.dirname(fileURLToPath(import.meta.url));
export const PUBLIC_DIR = path.join(here, '..', 'public');

export function createApp(cfg, { adapters: override = {}, startJobs = true, log = console } = {}) {
  const db = openDb(cfg.dataDir);
  const dbq = q(db);
  const jobs = new JobQueue(dbq, { workers: cfg.workers, log });
  const adapters = {
    ai: createAiProvider(cfg.ai),
    ocr: createOcr(cfg.ocr, { tesseractPath: cfg.tesseract }),
    faces: createFaces(cfg.faces),
    payment: createPayment(cfg.payment),
    exporters: createExporters(cfg.export),
    autoOcr: cfg.ocr.provider !== 'fake',
    ...override,
  };
  const S = createServices({ cfg, dbq, jobs, adapters });
  const V = setupVideo({ cfg, dbq, jobs, S });
  const ctx = { cfg, dbq, jobs, S, V, adapters };

  const app = express();
  app.disable('x-powered-by');
  if (cfg.trustProxy) app.set('trust proxy', 1);
  app.use((req, res, next) => { res.set('X-Content-Type-Options', 'nosniff'); next(); });
  app.use(express.json({ limit: '2mb', verify: (req, _res, buf) => { req.rawBody = buf; } }));

  app.get('/saude', (_req, res) => res.json({ ok: true, fila: jobs.pending() }));
  app.use('/api', cameraApi(ctx));
  app.use('/admin', adminApi(ctx));
  app.post('/webhooks/pagamento', paymentWebhook(ctx));
  app.use('/g', publicGallery(ctx));
  app.use('/js', express.static(path.join(PUBLIC_DIR, 'js'), { maxAge: '1h' }));
  app.use('/painel', express.static(path.join(PUBLIC_DIR, 'painel')));
  app.get('/', (_req, res) => res.redirect('/painel/'));

  app.use((err, req, res, _next) => {
    if (err?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: 'arquivo grande demais' });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'JSON inválido' });
    log.error?.('[erro]', req.method, req.path, err);
    res.status(err.status || 500).json({ error: err.expose ? err.message : 'erro interno' });
  });

  if (startJobs) jobs.start();
  return { app, ...ctx, db, close() { jobs.stop(); db.close(); } };
}
