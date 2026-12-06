// Cria um evento de demonstração com fotos sintéticas, predefinição, LUT, moldura e marca d'água.
// Uso: npm run seed   (depois: npm start)
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/app.js';
import { setSetting } from '../src/db.js';
import { newToken, hashToken, randomSlug } from '../src/auth.js';
import { cubeToText, buildComposite } from '../src/imaging/lut.js';
import { frameTemplate } from '../src/imaging/templates.js';

if (fs.existsSync('.env')) for (const l of fs.readFileSync('.env', 'utf8').split(/\r?\n/)) { const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(l); if (m && !process.env[m[1]]) process.env[m[1]] = m[2]; }
const cfg = loadConfig();
const { dbq, S, jobs, close } = createApp(cfg, { log: console });

setSetting(dbq, 'fotografo', { nome: 'Seu Nome', email: 'contato@exemplo.com', telefone: '', site: 'https://exemplo.com', instagram: '@seuperfil', direitos: '' });
const ev = dbq.run("INSERT INTO events(nome, tipo, data, local, slug) VALUES ('Corrida da Lagoa (demonstração)', 'corrida', '2026-12-05', 'Lagoa da Pampulha, BH', ?)", `corrida-da-lagoa-${randomSlug(6)}`);
const eventId = Number(ev.lastInsertRowid);
const token = newToken();
dbq.run("INSERT INTO devices(nome, token_hash, token_fim) VALUES ('iPhone 15 (demo)', ?, ?)", hashToken(token), token.slice(-4));

// LUT "quente" de exemplo
const lutPath = S.dir('luts', 'demo.cube');
fs.writeFileSync(lutPath, cubeToText({ ...buildComposite({ temperatura: 25, contraste: 15, saturacao: 10 }, 17), title: 'Quente suave' }));
const lut = dbq.run("INSERT INTO luts(nome, path, size) VALUES ('Quente suave', ?, 17)", lutPath);
dbq.run("INSERT INTO presets(nome, params) VALUES ('Corrida — sol', ?)", JSON.stringify({ exposicao: 0.2, contraste: 12, saturacao: 8, nitidez: 25, lutId: Number(lut.lastInsertRowid), lutIntensidade: 70 }));
dbq.run("INSERT INTO presets(nome, params) VALUES ('Feed 4:5', ?)", JSON.stringify({ exposicao: 0.1, contraste: 10, recorte: { proporcao: '4:5', modo: 'atencao' } }));

// Molduras-modelo horizontal e vertical (faixa com patrocinador)
const ids = {};
for (const [orient, w, h] of [['horizontal', 6000, 3376], ['vertical', 3376, 6000]]) {
  const png = await frameTemplate({ width: w, height: h, estilo: 'faixa', cor: '#0b3d91', titulo: 'Corrida da Lagoa', subtitulo: '05/12/2026 · Lagoa da Pampulha', patrocinador: 'Patrocínio: Loja Exemplo' });
  const fr = dbq.run("INSERT INTO frames(event_id, nome, patrocinador, path, modo, orientacao) VALUES (?, ?, 'Loja Exemplo', '', 'cobrir', ?)", eventId, `Faixa (${orient})`, orient);
  const fp = S.dir('molduras', `${fr.lastInsertRowid}.png`); fs.writeFileSync(fp, png);
  dbq.run('UPDATE frames SET path = ? WHERE id = ?', fp, fr.lastInsertRowid);
  ids[orient] = Number(fr.lastInsertRowid);
}
dbq.run('UPDATE events SET frame_id = ?, frame_vertical_id = ?, watermark = ? WHERE id = ?', ids.horizontal, ids.vertical, JSON.stringify({ texto: '{evento} · {instagram}', opacidade: 70, posicao: 'north', escala: 1.2, modo: 'canto' }), eventId);

// Fotos sintéticas 6000x3376 (como a A7II em 16:9)
const ceus = [['#87b7e8', '#f4d9b0'], ['#f6b26b', '#fbe3c4'], ['#6fa8dc', '#d9ead3'], ['#a4c2f4', '#fff2cc']];
const cores = ['#d9480f', '#1c7ed6', '#2b8a3e', '#7048e8', '#e8590c', '#0c8599'];
for (let i = 1; i <= 14; i++) {
  const [c1, c2] = ceus[i % ceus.length];
  const n = 100 + ((i * 37) % 900);
  const camisa = cores[i % cores.length];
  const vertical = i % 5 === 0;
  const [W, H] = vertical ? [3376, 6000] : [6000, 3376];
  const x = vertical ? 1688 : 1200 + ((i * 853) % 3600);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
  <defs><linearGradient id="c" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient>
  <linearGradient id="r" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#6b6b6b"/><stop offset="1" stop-color="#3a3a3a"/></linearGradient></defs>
  <rect width="${W}" height="${H}" fill="url(#c)"/>
  <ellipse cx="${(i * 1300) % W}" cy="900" rx="900" ry="260" fill="#ffffff" opacity=".55"/>
  <rect y="${H * 0.55}" width="${W}" height="${H * 0.45}" fill="#5c8a3a"/>
  <polygon points="${W * 0.2},${H} ${W * 0.45},${H * 0.55} ${W * 0.55},${H * 0.55} ${W * 0.85},${H}" fill="url(#r)"/>
  <g transform="translate(${x},${H * 0.3})">
    <circle cx="0" cy="0" r="170" fill="#c68c64"/>
    <rect x="-260" y="190" width="520" height="900" rx="120" fill="${camisa}"/>
    <rect x="-200" y="430" width="400" height="300" rx="20" fill="#fff"/>
    <text x="0" y="650" text-anchor="middle" font-family="Helvetica, Arial" font-weight="800" font-size="210" fill="#111">${n}</text>
    <rect x="-230" y="1080" width="170" height="700" rx="70" fill="#222"/><rect x="60" y="1080" width="170" height="700" rx="70" fill="#222"/>
  </g></svg>`;
  const tmp = path.join(cfg.dataDir, 'tmp', `seed-${i}.jpg`);
  const date = `2026:12:05 07:${String(10 + i).padStart(2, '0')}:00`;
  // vertical: como a câmera grava — pixels deitados + EXIF Orientation 6 (sensor de gravidade)
  let img = sharp(Buffer.from(svg));
  if (vertical) img = sharp(await img.rotate(-90).png().toBuffer()).withMetadata({ orientation: 6 });
  await img.withExif({ IFD0: { Make: 'SONY', Model: 'ILCE-7M2' }, IFD2: { DateTimeOriginal: date } }).jpeg({ quality: 94 }).toFile(tmp);
  const r = await S.ingestPhoto({ eventId, tmpPath: tmp, name: `2026-12-05_corrida_${String(i).padStart(4, '0')}.jpg`, cameraFile: `DSC0${1000 + i}`, highlight: i % 4 === 1, source: 'api' });
  dbq.run("INSERT OR IGNORE INTO tags(photo_id, kind, value) VALUES (?, 'peito', ?)", r.body.id, String(n));
  if (i % 3 === 0) dbq.run('UPDATE photos SET favorite = 1 WHERE id = ?', r.body.id);
  if (i === 7) dbq.run('UPDATE photos SET rejected = 1 WHERE id = ?', r.body.id);
  if (i <= 3) dbq.run('UPDATE photos SET is_sample = 1 WHERE id = ?', r.body.id);
  if (i % 3 === 0 || i === 5) jobs.add('variacoes', { photoId: r.body.id });
  process.stdout.write('.');
}
dbq.run("INSERT INTO events(nome, tipo, data, local, slug) VALUES ('Casamento Ana & Léo', 'casamento', '2026-11-21', 'Fazenda Boa Vista', ?)", `casamento-ana-leo-${randomSlug(6)}`);
await jobs.idle();
const e = S.event(eventId);
console.log(`\nPronto. Evento #${eventId}: ${cfg.baseUrl}/g/${e.slug}`);
console.log(`Token do aparelho de demonstração: ${token}`);
close();
