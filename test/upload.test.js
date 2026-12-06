import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { startServer, testJpeg, setupEventAndToken, upload, form } from './helpers.js';

let t, ev, token, jpg;
before(async () => { t = await startServer(); ({ event: ev, token } = await setupEventAndToken(t)); jpg = await testJpeg(); });
after(async () => t.stop());

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

test('GET /api/events exige token e devolve [{id, nome, tipo, data}] só dos ativos', async () => {
  assert.equal((await fetch(`${t.base}/api/events`)).status, 401);
  assert.equal((await fetch(`${t.base}/api/events`, { headers: { Authorization: 'Bearer errado' } })).status, 401);
  const inativo = await t.admin('POST', '/events', { nome: 'Antigo', tipo: 'outro', data: '2025-01-01' });
  await t.admin('PATCH', `/events/${inativo.body.id}`, { ativo: false });
  const r = await fetch(`${t.base}/api/events`, { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(r.status, 200);
  const list = await r.json();
  assert.deepEqual(list, [{ id: ev.id, nome: 'Corrida Teste', tipo: 'corrida', data: '2026-12-05' }]);
});

test('CORS: preflight de origens locais HTTP (Wi-Fi e Acesso Pessoal) é aceito', async () => {
  for (const origin of ['http://192.168.0.216:8080', 'http://172.20.10.3:8080', 'http://10.0.0.7:8080', 'http://localhost:8080']) {
    const r = await fetch(`${t.base}/api/events/${ev.id}/photos`, {
      method: 'OPTIONS',
      headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'authorization' },
    });
    assert.equal(r.status, 204, origin);
    assert.equal(r.headers.get('access-control-allow-origin'), origin);
    assert.match(r.headers.get('access-control-allow-methods'), /POST/);
    assert.match(r.headers.get('access-control-allow-headers'), /Authorization/i);
    assert.match(r.headers.get('vary'), /Origin/);
  }
});

test('CORS: origens públicas, HTTPS de terceiros e faixas não privadas são recusadas', async () => {
  for (const origin of ['https://exemplo.com', 'http://8.8.8.8:8080', 'http://172.32.0.1:8080', 'http://192.169.0.1', 'null']) {
    const r = await fetch(`${t.base}/api/events`, { method: 'OPTIONS', headers: { Origin: origin, 'Access-Control-Request-Method': 'GET' } });
    assert.equal(r.status, 403, origin);
    assert.equal(r.headers.get('access-control-allow-origin'), null);
  }
});

test('CORS: a resposta real do upload traz Allow-Origin e expõe headers', async () => {
  const r = await upload(t, ev.id, token, { name: '2026-12-05_corrida_0100.jpg', cameraFile: 'DSC00100', takenAt: Date.now(), highlight: 'false' }, await testJpeg({ seed: 7 }), { Origin: 'http://172.20.10.2:8080' });
  assert.equal(r.status, 201);
  assert.equal(r.headers.get('access-control-allow-origin'), 'http://172.20.10.2:8080');
  assert.match(r.headers.get('access-control-expose-headers'), /Location/);
});

test('upload: grava o original intacto, somente leitura, e é idempotente por (evento, name)', async () => {
  const fields = { name: '2026-12-05_corrida_0001.jpg', cameraFile: 'DSC00001', takenAt: '1796544000000', highlight: 'true' };
  const r1 = await upload(t, ev.id, token, fields, jpg);
  assert.equal(r1.status, 201);
  assert.deepEqual(Object.keys(r1.body).sort(), ['id', 'status']);
  assert.equal(r1.body.status, 'recebida');

  const r2 = await upload(t, ev.id, token, fields, jpg);
  assert.equal(r2.status, 200);
  assert.deepEqual(r2.body, { id: r1.body.id, status: 'duplicada' });

  // mesmo nome com outro conteúdo (outro fotógrafo com o mesmo evento na câmera): é outra foto, não sobrescreve o original
  const other = await testJpeg({ seed: 3 });
  const r3 = await upload(t, ev.id, token, { ...fields, highlight: 'false' }, other);
  assert.equal(r3.status, 201);
  assert.notEqual(r3.body.id, r1.body.id);
  assert.equal(t.S.photo(r3.body.id).name, `2026-12-05_corrida_0001_${sha(other).slice(0, 8)}.jpg`);
  assert.equal(t.S.photo(r3.body.id).highlight, 0);
  const r4 = await upload(t, ev.id, token, fields, other);
  assert.deepEqual(r4.body, { id: r3.body.id, status: 'duplicada' });

  const p = t.S.photo(r1.body.id);
  const stored = fs.readFileSync(p.path);
  assert.equal(sha(stored), sha(jpg), 'original byte a byte');
  assert.equal(fs.statSync(p.path).mode & 0o222, 0, 'original sem permissão de escrita');
  assert.equal(p.highlight, 1); assert.equal(p.camera_file, 'DSC00001'); assert.equal(p.taken_at, 1796544000000 + 3 * 3600000); // ms = relógio da câmera (UTC-3)
  assert.equal(t.dbq.get('SELECT COUNT(*) n FROM photos WHERE event_id = ? AND name = ?', ev.id, fields.name).n, 1);
});

test('upload: mesmo conteúdo com outro nome (ex.: importado pelo USB) não duplica', async () => {
  const img = await testJpeg({ seed: 11 });
  const a = await upload(t, ev.id, token, { name: '2026-12-05_corrida_0002.jpg' }, img);
  const b = await upload(t, ev.id, token, { name: 'DSC00002.JPG' }, img);
  assert.equal(a.status, 201);
  assert.deepEqual(b.body, { id: a.body.id, status: 'duplicada' });
});

test('upload: envios simultâneos do mesmo arquivo geram uma foto só', async () => {
  const img = await testJpeg({ seed: 21 });
  const fields = { name: '2026-12-05_corrida_0003.jpg' };
  const rs = await Promise.all([1, 2, 3, 4].map(() => upload(t, ev.id, token, fields, img)));
  const ids = new Set(rs.map((r) => r.body.id));
  assert.equal(ids.size, 1);
  assert.equal(rs.filter((r) => r.status === 201).length, 1);
});

test('upload: data da foto vem do EXIF quando takenAt não é enviado; reenvio com highlight marca destaque', async () => {
  const img = await testJpeg({ seed: 31, date: '2026:12:05 07:15:30' });
  const r = await upload(t, ev.id, token, { name: '2026-12-05_corrida_0004.jpg', highlight: 'false' }, img);
  const p = t.S.photo(r.body.id);
  // EXIF sem fuso, lido no fuso da plataforma (America/Sao_Paulo, UTC-3): 07:15:30 local = 10:15:30 UTC
  assert.equal(p.taken_at, Date.UTC(2026, 11, 5, 10, 15, 30));
  await upload(t, ev.id, token, { name: '2026-12-05_corrida_0004.jpg', highlight: 'true' }, img);
  assert.equal(t.S.photo(r.body.id).highlight, 1);
});

test('upload: erros claros (não JPEG, nome inválido, evento inexistente, sem arquivo, token revogado)', async () => {
  assert.equal((await upload(t, ev.id, token, { name: 'x.jpg' }, Buffer.from('não é jpeg'))).status, 415);
  assert.equal((await upload(t, ev.id, token, { name: 'foto<script>.jpg' }, jpg)).status, 400);
  const trav = await upload(t, ev.id, token, { name: '../../etc/x.jpg' }, await testJpeg({ seed: 99 }));
  assert.equal(t.S.photo(trav.body.id).name, 'x.jpg', 'caminho é descartado, fica só o nome');
  assert.equal((await upload(t, ev.id, token, { name: 'foto.png' }, jpg)).status, 400);
  assert.equal((await upload(t, 9999, token, { name: 'a.jpg' }, jpg)).status, 404);
  const r = await fetch(`${t.base}/api/events/${ev.id}/photos`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form({ name: 'a.jpg' }) });
  assert.equal(r.status, 400);
  const d = await t.admin('POST', '/devices', { nome: 'velho' });
  await t.admin('DELETE', `/devices/${d.body.id}`);
  assert.equal((await upload(t, ev.id, d.body.token, { name: 'b.jpg' }, jpg)).status, 401);
  // nada ficou para trás na pasta temporária
  assert.deepEqual(fs.readdirSync(`${t.dataDir}/tmp`), []);
});

test('retomada: /photos/exists diz quais nomes já chegaram', async () => {
  const r = await fetch(`${t.base}/api/events/${ev.id}/photos/exists`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ names: ['2026-12-05_corrida_0001.jpg', 'nao-existe.jpg'] }),
  });
  assert.deepEqual(await r.json(), { existentes: ['2026-12-05_corrida_0001.jpg'] });
});

test('retomada com tamanhos: mesmo nome com outro tamanho (outra câmera) não conta como existente', async () => {
  const nome = '2026-12-05_corrida_0001.jpg';
  const size = t.dbq.get('SELECT size FROM photos WHERE event_id = ? AND name = ?', ev.id, nome).size;
  const r = await fetch(`${t.base}/api/events/${ev.id}/photos/exists`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ names: [nome, nome, 'nao-existe.jpg'], sizes: [size, size + 1, 10] }),
  });
  assert.deepEqual(await r.json(), { existentes: [nome] });
});

test('após o recebimento a fila gera miniatura e prévia', async () => {
  await t.jobs.idle();
  const list = await t.admin('GET', `/events/${ev.id}/photos`);
  assert.ok(list.body.length >= 4);
  assert.ok(list.body.every((p) => p.status === 'pronta'));
  const kinds = t.dbq.all('SELECT DISTINCT kind FROM versions').map((x) => x.kind).sort();
  assert.deepEqual(kinds, ['miniatura', 'previa']);
});

test('trocar a senha do painel derruba as sessões abertas', async () => {
  assert.equal((await t.admin('GET', '/events')).status, 200);
  t.cfg.adminPassword = 'senha-nova';
  assert.equal((await t.admin('GET', '/events')).status, 401);
  t.cfg.adminPassword = 'senha-teste';
});

test('upload: takenAt ISO com fuso grava o instante certo; número (app antigo) é relógio no fuso; inválido cai no EXIF', async () => {
  const casos = [
    ['2026-12-05T09:15:02-03:00', Date.UTC(2026, 11, 5, 12, 15, 2)],
    ['2026-12-05T09:15:02.250+01:00', Date.UTC(2026, 11, 5, 8, 15, 2, 250)],
    ['2026-12-05T09:15:02Z', Date.UTC(2026, 11, 5, 9, 15, 2)],
    ['2026-12-05T09:15:02', Date.UTC(2026, 11, 5, 12, 15, 2)], // sem fuso: fuso da plataforma
    [String(Date.UTC(2026, 11, 5, 1, 2, 3)), Date.UTC(2026, 11, 5, 4, 2, 3)], // app ≤ 0.24.2: relógio 01:02:03 em UTC-3
    ['2026-02-30T09:00:00-03:00', Date.UTC(2026, 11, 5, 8, 30, 0) + 3 * 3600000], // dia inexistente: EXIF
    ['ontem', Date.UTC(2026, 11, 5, 8, 30, 0) + 3 * 3600000], // ignorado: EXIF 08:30 em UTC-3
    ['2026-13-05T09:15:02-03:00', Date.UTC(2026, 11, 5, 11, 30, 0)],
  ];
  let seed = 200;
  for (const [takenAt, esperado] of casos) {
    const r = await upload(t, ev.id, token, { name: `2026-12-05_fuso_${seed}.jpg`, takenAt }, await testJpeg({ seed: seed++ }));
    assert.equal(r.status, 201, takenAt);
    assert.equal(t.S.photo(r.body.id).taken_at, esperado, takenAt);
  }
});
