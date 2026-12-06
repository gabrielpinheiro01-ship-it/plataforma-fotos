import fs from 'node:fs';
import { loadConfig } from './config.js';
import { createApp } from './app.js';

// .env simples (sem dependência): KEY=valor por linha
if (fs.existsSync('.env')) {
  for (const line of fs.readFileSync('.env', 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const cfg = loadConfig();
const padrao = [];
if (!cfg.adminPassword || cfg.adminPassword === 'troque-esta-senha') padrao.push('ADMIN_PASSWORD');
if (!cfg.sessionSecret || ['dev-secret-troque', 'troque-este-segredo-longo'].includes(cfg.sessionSecret)) padrao.push('SESSION_SECRET');
if (padrao.length) {
  // Em produção (a imagem Docker define NODE_ENV=production) o valor de exemplo daria senha conhecida e cookie forjável.
  if (process.env.NODE_ENV === 'production') { console.error(`[erro] ${padrao.join(' e ')} ainda com o valor de exemplo: defina no .env (ex.: openssl rand -base64 32).`); process.exit(1); }
  console.warn(`[aviso] ${padrao.join(' e ')} com o valor de exemplo: defina no .env antes de publicar.`);
}
const { app, close } = createApp(cfg);
const server = app.listen(cfg.port, () => console.log(`Plataforma em ${cfg.baseUrl} (porta ${cfg.port}) — painel: /painel`));
server.requestTimeout = 0; // uploads grandes em rede móvel
server.headersTimeout = 120000;
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { server.close(); close(); process.exit(0); });
