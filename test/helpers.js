import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/app.js';

export async function startServer(env = {}, opts = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plataforma-teste-'));
  const cfg = loadConfig({ DATA_DIR: dataDir, ADMIN_PASSWORD: 'senha-teste', SESSION_SECRET: 'segredo-teste', WORKERS: '2', ...env });
  const ctx = createApp(cfg, { log: { error() {} }, ...opts });
  const server = await new Promise((res) => { const s = ctx.app.listen(0, '127.0.0.1', () => res(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  ctx.cfg.baseUrl = base;
  const login = await fetch(`${base}/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ senha: 'senha-teste' }) });
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const admin = async (method, url, body) => {
    const headers = { cookie };
    let b = body;
    if (body && !(body instanceof FormData)) { headers['Content-Type'] = 'application/json'; b = JSON.stringify(body); }
    const r = await fetch(`${base}/admin/api${url}`, { method, headers, body: b });
    const ct = r.headers.get('content-type') || '';
    return { status: r.status, headers: r.headers, body: ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
  };
  return {
    ...ctx, base, cookie, admin, dataDir,
    async stop() { await new Promise((r) => server.close(r)); await ctx.jobs.idle(); ctx.close(); fs.rmSync(dataDir, { recursive: true, force: true }); },
  };
}

// JPEG de teste com EXIF de câmera (DateTimeOriginal, Make/Model).
export async function testJpeg({ width = 1200, height = 675, color = { r: 120, g: 140, b: 160 }, date = '2026:12:05 08:30:00', seed = 0 } = {}) {
  const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
    <rect width="100%" height="100%" fill="rgb(${color.r},${color.g},${color.b})"/>
    <circle cx="${width * 0.45}" cy="${height / 2}" r="${height / 4}" fill="rgb(210,150,120)"/>
    <rect x="${(seed * 37) % (width - 20)}" y="${(seed * 53) % (height - 20)}" width="16" height="16" fill="rgb(${(seed * 71) % 256},20,40)"/></svg>`;
  return sharp(Buffer.from(svg)).withExif({ IFD0: { Make: 'SONY', Model: 'ILCE-7M2' }, IFD2: { DateTimeOriginal: date } })
    .jpeg({ quality: 95 }).toBuffer();
}

export function form(fields, file, filename = 'foto.jpg', type = 'image/jpeg') {
  const fd = new FormData();
  if (file) fd.append('file', new Blob([file], { type }), filename);
  for (const [k, v] of Object.entries(fields)) fd.append(k, String(v));
  return fd;
}

export async function pixel(buf, x, y) {
  const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
  const i = (Math.round(y) * info.width + Math.round(x)) * info.channels;
  return [data[i], data[i + 1], data[i + 2]];
}

export async function meanRegion(buf, left, top, width, height) {
  const part = await sharp(buf).extract({ left, top, width, height }).png().toBuffer();
  const s = await sharp(part).stats();
  return s.channels.slice(0, 3).map((c) => c.mean);
}

export async function setupEventAndToken(t, ev = { nome: 'Corrida Teste', tipo: 'corrida', data: '2026-12-05', local: 'Belo Horizonte' }) {
  const e = await t.admin('POST', '/events', ev);
  const d = await t.admin('POST', '/devices', { nome: 'iPhone 15' });
  return { event: e.body, token: d.body.token };
}

export async function upload(t, eventId, token, fields, file, headers = {}) {
  const r = await fetch(`${t.base}/api/events/${eventId}/photos`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, ...headers }, body: form(fields, file) });
  return { status: r.status, headers: r.headers, body: await r.json() };
}
