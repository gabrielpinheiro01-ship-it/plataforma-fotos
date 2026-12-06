import multer from 'multer';
import crypto from 'node:crypto';
import path from 'node:path';
import { parseCookies, readCookie, hashToken } from '../auth.js';

// A sessão do painel depende da senha: trocar ADMIN_PASSWORD desloga todo mundo.
export const adminPayload = (cfg) => `admin:${hashToken(cfg.adminPassword).slice(0, 16)}`;

export function uploader(cfg, mb, files = 1) {
  return multer({
    storage: multer.diskStorage({
      destination: path.join(cfg.dataDir, 'tmp'),
      filename: (_req, _f, cb) => cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}`),
    }),
    limits: { fileSize: mb * 1024 * 1024, files, fields: 20 },
  });
}

export const isAdmin = (cfg, req) => readCookie(cfg.sessionSecret, parseCookies(req).sessao, adminPayload(cfg));

export function requireAdmin(cfg) {
  return (req, res, next) => (isAdmin(cfg, req) ? next() : res.status(401).json({ error: 'faça login no painel' }));
}

// Aparelho (token Bearer gerado no painel) ou sessão do painel.
export function requireDeviceOrAdmin({ cfg, dbq }) {
  return (req, res, next) => {
    const m = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') || '');
    if (m) {
      const d = dbq.get('SELECT * FROM devices WHERE token_hash = ? AND revogado = 0', hashToken(m[1]));
      if (d) {
        req.device = d;
        dbq.run("UPDATE devices SET last_seen = datetime('now') WHERE id = ?", d.id);
        return next();
      }
      return res.status(401).json({ error: 'token inválido ou revogado' });
    }
    if (isAdmin(cfg, req)) return next();
    res.set('WWW-Authenticate', 'Bearer').status(401).json({ error: 'envie Authorization: Bearer <token do aparelho>' });
  };
}

export const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
export const idList = (v) => (Array.isArray(v) ? v : String(v || '').split(',')).map(Number).filter((n) => Number.isInteger(n) && n > 0);
