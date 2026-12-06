// Configuração lida do ambiente (.env é carregado em src/index.js).
import path from 'node:path';
import { FUSO_PADRAO, fusoValido } from './tempo.js';

function num(v, d) { const n = Number(v); return Number.isFinite(n) ? n : d; }
function bool(v, d = false) { if (v === undefined || v === '') return d; return /^(1|true|sim|yes)$/i.test(v); }

export function loadConfig(env = process.env) {
  const dataDir = path.resolve(env.DATA_DIR || './data');
  return {
    port: num(env.PORT, 3000),
    baseUrl: (env.BASE_URL || `http://localhost:${num(env.PORT, 3000)}`).replace(/\/$/, ''),
    dataDir,
    adminPassword: env.ADMIN_PASSWORD || 'troque-esta-senha',
    sessionSecret: env.SESSION_SECRET || 'dev-secret-troque',
    cookieSecure: bool(env.COOKIE_SECURE, false),
    trustProxy: bool(env.TRUST_PROXY, false),
    corsExtraOrigins: (env.CORS_EXTRA_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean),
    maxUploadMb: num(env.MAX_UPLOAD_MB, 60),
    maxVideoMb: num(env.MAX_VIDEO_MB, 4000),
    jpegQuality: num(env.JPEG_QUALITY, 96),
    previewSize: num(env.PREVIEW_SIZE, 1600),
    thumbSize: num(env.THUMB_SIZE, 480),
    workers: num(env.WORKERS, 2),
    exiftool: env.EXIFTOOL_PATH || 'exiftool',
    ffmpeg: env.FFMPEG_PATH || '',
    // Fuso das câmeras: a hora do EXIF (sem fuso) e um takenAt sem fuso são lidos nele
    fuso: fusoValido(env.FUSO_HORARIO || FUSO_PADRAO) ? (env.FUSO_HORARIO || FUSO_PADRAO) : FUSO_PADRAO,
    tesseract: env.TESSERACT_PATH || 'tesseract',
    ai: {
      provider: env.AI_PROVIDER || 'fake',
      apiUrl: env.AI_API_URL || '',
      apiKey: env.AI_API_KEY || '',
      costPerPhotoCents: num(env.AI_COST_PER_PHOTO_CENTS, 0),
      currency: env.AI_CURRENCY || 'BRL',
    },
    ocr: { provider: env.OCR_PROVIDER || 'fake' },
    faces: { provider: env.FACE_PROVIDER || 'fake', apiUrl: env.FACE_API_URL || '', apiKey: env.FACE_API_KEY || '' },
    payment: {
      provider: env.PAYMENT_PROVIDER || 'fake',
      apiUrl: env.PAYMENT_API_URL || '',
      apiKey: env.PAYMENT_API_KEY || '',
      webhookSecret: env.PAYMENT_WEBHOOK_SECRET || '',
    },
    export: {
      dir: path.resolve(env.EXPORT_DIR || path.join(dataDir, 'exportar')),
      rcloneRemote: env.RCLONE_REMOTE || '',
      rclonePath: env.RCLONE_PATH || 'rclone',
    },
  };
}
