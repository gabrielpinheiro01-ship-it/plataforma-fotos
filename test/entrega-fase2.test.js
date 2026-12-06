import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';
import { startServer, testJpeg, setupEventAndToken, upload, form } from './helpers.js';
import { resolveFfmpeg } from '../src/video.js';
import { createOcr } from '../src/adapters/ocr.js';

let t, ev, token, ids = [];
const ocrMap = new Map();
before(async () => {
  t = await startServer({ AI_COST_PER_PHOTO_CENTS: '35' }, { adapters: { ocr: createOcr({ provider: 'fake' }, { fakeFn: async (buf) => ocrMap.get(buf.length) || [] }) } });
  ({ event: ev, token } = await setupEventAndToken(t));
  for (let i = 1; i <= 4; i++) {
    const img = await testJpeg({ width: 1200, height: 675, seed: 100 + i });
    const r = await upload(t, ev.id, token, { name: `2026-12-05_corrida_000${i}.jpg`, highlight: i === 1 ? 'true' : 'false' }, img);
    ocrMap.set(img.length, i <= 2 ? ['123'] : ['456']);
    ids.push(r.body.id);
  }
  await t.jobs.idle();
});
after(async () => t.stop());

const unzipList = (buf) => {
  const f = path.join(t.dataDir, `z${Date.now()}.zip`); fs.writeFileSync(f, buf);
  return execFileSync('unzip', ['-Z1', f]).toString().trim().split('\n').filter(Boolean);
};

test('seleção: favoritar, rejeitar, estrelas e filtro por destaque', async () => {
  await t.admin('PATCH', `/photos/${ids[0]}`, { favorite: true, rating: 5 });
  await t.admin('POST', `/events/${ev.id}/selecao`, { ids: [ids[3]], acao: 'rejeitar' });
  const f = (filtro) => t.admin('GET', `/events/${ev.id}/photos?filtro=${filtro}`).then((r) => r.body.map((p) => p.id));
  assert.deepEqual(await f('destaques'), [ids[0]]);
  assert.deepEqual(await f('favoritas'), [ids[0]]);
  assert.deepEqual(await f('rejeitadas'), [ids[3]]);
  assert.equal((await f('nao_rejeitadas')).length, 3);
  await t.admin('PATCH', `/photos/${ids[3]}`, { favorite: true });
  assert.deepEqual(await f('rejeitadas'), [], 'favoritar tira a rejeição');
  await t.admin('PATCH', `/photos/${ids[3]}`, { rejected: true });
});

test('galeria pública: só não rejeitadas, prévias com marca, completa só com entrega liberada, ZIP', async () => {
  const g = await (await fetch(`${t.base}/g/${ev.slug}/api`)).json();
  assert.equal(g.fotos.length, 3);
  assert.ok(!g.fotos.some((p) => p.id === ids[3]));
  assert.equal((await fetch(`${t.base}/g/${ev.slug}/foto/${ids[0]}/previa`)).status, 200);
  assert.equal((await fetch(`${t.base}/g/${ev.slug}/foto/${ids[3]}/previa`)).status, 404, 'rejeitada não aparece');
  assert.equal((await fetch(`${t.base}/g/${ev.slug}/foto/${ids[0]}/completa`)).status, 403);
  assert.equal((await fetch(`${t.base}/g/${ev.slug}/zip`)).status, 404, 'sem amostra nem entrega, nada a baixar');
  await t.admin('POST', `/events/${ev.id}/selecao`, { ids: [ids[1]], acao: 'amostra' });
  await t.jobs.idle();
  let z = await fetch(`${t.base}/g/${ev.slug}/zip`);
  assert.deepEqual(unzipList(Buffer.from(await z.arrayBuffer())), ['2026-12-05_corrida_0002_amostra.jpg']);
  await t.admin('PATCH', `/events/${ev.id}`, { entregaCompleta: true });
  const full = await fetch(`${t.base}/g/${ev.slug}/foto/${ids[0]}/completa?baixar=1`);
  assert.equal(full.status, 200);
  assert.match(full.headers.get('content-disposition'), /2026-12-05_corrida_0001\.jpg/);
  assert.equal((await sharp(Buffer.from(await full.arrayBuffer())).metadata()).width, 1200);
  z = await fetch(`${t.base}/g/${ev.slug}/zip?ids=${ids[0]},${ids[1]}`);
  assert.deepEqual(unzipList(Buffer.from(await z.arrayBuffer())).sort(), ['2026-12-05_corrida_0001.jpg', '2026-12-05_corrida_0002.jpg']);
  const adminZip = await t.admin('GET', `/events/${ev.id}/zip?tipo=original&filtro=favoritas`);
  assert.deepEqual(unzipList(adminZip.body), ['2026-12-05_corrida_0001.jpg']);
  await t.admin('PATCH', `/events/${ev.id}`, { entregaCompleta: false });
});

test('galeria com senha', async () => {
  await t.admin('PATCH', `/events/${ev.id}`, { senha: 'noivos2026' });
  assert.equal((await fetch(`${t.base}/g/${ev.slug}/api`)).status, 401);
  assert.equal((await fetch(`${t.base}/g/${ev.slug}/entrar`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"senha":"errada"}' })).status, 401);
  const ok = await fetch(`${t.base}/g/${ev.slug}/entrar`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"senha":"noivos2026"}' });
  const cookie = ok.headers.get('set-cookie').split(';')[0];
  assert.equal((await fetch(`${t.base}/g/${ev.slug}/api`, { headers: { cookie } })).status, 200);
  await t.admin('PATCH', `/events/${ev.id}`, { senha: '' });
  assert.equal((await fetch(`${t.base}/g/${ev.slug}/api`)).status, 200);
});

test('fase 2 — venda: pedido, pagamento falso e original sem marca liberado só das fotos pagas', async () => {
  const sem = await fetch(`${t.base}/g/${ev.slug}/pedido`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [ids[0]] }) });
  assert.equal(sem.status, 400, 'sem preço não vende');
  await t.admin('PATCH', `/events/${ev.id}`, { precoFotoCentavos: 1500 });
  const r = await fetch(`${t.base}/g/${ev.slug}/pedido`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: [ids[0], ids[2]], contato: 'atleta@exemplo.com' }) });
  const o = await r.json();
  assert.equal(o.totalCentavos, 3000);
  assert.equal((await fetch(`${t.base}/g/${ev.slug}/foto/${ids[0]}/completa?pedido=${o.pedido}`)).status, 403, 'antes de pagar');
  const pay = await fetch(`${t.base}${o.pagar}`, { method: 'POST', redirect: 'manual' });
  assert.equal(pay.status, 302);
  assert.equal((await fetch(`${t.base}/g/${ev.slug}/foto/${ids[0]}/completa?pedido=${o.pedido}`)).status, 200);
  assert.equal((await fetch(`${t.base}/g/${ev.slug}/foto/${ids[1]}/completa?pedido=${o.pedido}`)).status, 403, 'foto não comprada');
  const st = await (await fetch(`${t.base}/g/${ev.slug}/pedido/${o.pedido}`)).json();
  assert.equal(st.status, 'pago');
  assert.equal((await fetch(`${t.base}/webhooks/pagamento`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"id":"x","status":"pago"}' })).status, 400, 'webhook sem assinatura é recusado');
});

test('fase 2 — IA: orçamento mostra custo antes, executa uma vez e vira versão nova', async () => {
  const q = await t.admin('POST', '/ia/orcamento', { ids: [ids[0], ids[1]], instrucao: 'clarear o rosto' });
  assert.deepEqual([q.body.provedor, q.body.porFotoCentavos, q.body.totalCentavos, q.body.moeda], ['fake', 35, 70, 'BRL']);
  const run = await t.admin('POST', '/ia/executar', { quoteId: q.body.quoteId });
  assert.equal(run.body.enfileiradas, 2);
  assert.equal((await t.admin('POST', '/ia/executar', { quoteId: q.body.quoteId })).status, 400, 'não cobra duas vezes');
  await t.jobs.idle();
  const d = await t.admin('GET', `/photos/${ids[0]}`);
  const ia = d.body.versoes.find((v) => v.kind === 'ia');
  assert.ok(ia);
  assert.equal(d.body.editAtual.baseVersionId, ia.id);
});

test('fase 2 — recorte automático 4:5, 9:16 e 1:1', async () => {
  await t.admin('POST', `/events/${ev.id}/recortes`, { ids: [ids[2]] });
  await t.jobs.idle();
  const v = t.dbq.all('SELECT kind, width, height FROM versions WHERE photo_id = ? AND kind LIKE ? ORDER BY kind', ids[2], 'recorte_%');
  const r = Object.fromEntries(v.map((x) => [x.kind, x.width / x.height]));
  assert.ok(Math.abs(r.recorte_4x5 - 0.8) < 0.01);
  assert.ok(Math.abs(r.recorte_9x16 - 9 / 16) < 0.01);
  assert.equal(r.recorte_1x1, 1);
});

test('fase 2 — busca por número de peito (OCR) e por rosto', async () => {
  await t.admin('POST', `/events/${ev.id}/ocr`, {});
  await t.jobs.idle();
  const b = await (await fetch(`${t.base}/g/${ev.slug}/busca/peito/123`)).json();
  assert.deepEqual(b.ids.sort(), [ids[0], ids[1]].sort());
  const b2 = await (await fetch(`${t.base}/g/${ev.slug}/busca/peito/456`)).json();
  assert.deepEqual(b2.ids, [ids[2]], 'a rejeitada não aparece');
  await t.admin('PUT', `/photos/${ids[2]}/peito`, { numeros: '789, 456' });
  assert.deepEqual((await (await fetch(`${t.base}/g/${ev.slug}/busca/peito/789`)).json()).ids, [ids[2]]);
  await t.admin('POST', `/events/${ev.id}/rostos`, {});
  await t.jobs.idle();
  const selfie = fs.readFileSync(t.S.photo(ids[1]).path);
  const fd = new FormData(); fd.append('selfie', new Blob([selfie], { type: 'image/jpeg' }), 's.jpg');
  const fr = await (await fetch(`${t.base}/g/${ev.slug}/busca/rosto`, { method: 'POST', body: fd })).json();
  assert.equal(fr.resultados[0].id, ids[1]);
});

test('fase 2 — exportar para pasta (Fotop/Drive usam o mesmo caminho)', async () => {
  await t.admin('POST', `/events/${ev.id}/exportar`, { destino: 'fotop', filtro: 'favoritas' });
  await t.jobs.idle();
  const dir = path.join(t.cfg.export.dir, 'fotop');
  const sub = fs.readdirSync(dir)[0];
  assert.deepEqual(fs.readdirSync(path.join(dir, sub)), ['2026-12-05_corrida_0001.jpg']);
  assert.equal((await t.admin('POST', `/events/${ev.id}/exportar`, { destino: 'nada' })).status, 400);
});

const ffmpeg = resolveFfmpeg('');
const hasFfmpeg = (() => { try { execFileSync(ffmpeg, ['-version']); return true; } catch { return false; } })();

test('fase 2 — vídeo: LUT, marca d\'água, moldura, corte e versão 9:16', { skip: !hasFfmpeg && 'FFmpeg ausente' }, async () => {
  const src = path.join(t.dataDir, 'clip.mp4');
  execFileSync(ffmpeg, ['-y', '-f', 'lavfi', '-i', 'color=c=0x808080:s=640x360:d=3:r=25', '-f', 'lavfi', '-i', 'sine=d=3', '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', src], { stdio: 'ignore' });
  const up = await fetch(`${t.base}/api/events/${ev.id}/videos`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form({ name: 'C0001.MP4' }, fs.readFileSync(src), 'C0001.MP4', 'video/mp4') });
  const v = await up.json();
  assert.equal(up.status, 201);
  const again = await fetch(`${t.base}/api/events/${ev.id}/videos`, { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form({ name: 'C0001.MP4' }, fs.readFileSync(src), 'C0001.MP4', 'video/mp4') });
  assert.equal((await again.json()).status, 'duplicada');
  const vv = await t.admin('POST', `/videos/${v.id}/versoes`, { ajustes: { exposicao: 1 }, inicio: 0.5, fim: 2.5, vertical: true, marca: true });
  const vh = await t.admin('POST', `/videos/${v.id}/versoes`, { ajustes: { saturacao: -100 } });
  await t.jobs.idle();
  const rows = t.dbq.all('SELECT * FROM video_versions ORDER BY id');
  assert.deepEqual(rows.map((r) => r.status), ['pronta', 'pronta'], rows.map((r) => r.error).join(' | '));
  const info = execFileSync(ffmpeg, ['-hide_banner', '-i', rows[0].path, '-f', 'null', '-'], { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  const probe = (() => { try { execFileSync(ffmpeg, ['-hide_banner', '-i', rows[0].path]); } catch (e) { return e.stderr.toString(); } return ''; })();
  assert.match(probe, /1080x1920/);
  const dur = /Duration: 00:00:(\d+\.\d+)/.exec(probe);
  assert.ok(Math.abs(Number(dur[1]) - 2) < 0.3, `corte de 2 s (${dur[1]})`);
  // quadro do meio: mais claro que o cinza 128 de origem (exposição +1)
  const frame = execFileSync(ffmpeg, ['-v', 'error', '-ss', '1', '-i', rows[0].path, '-frames:v', '1', '-f', 'image2pipe', '-vcodec', 'png', '-']);
  const m = await sharp(frame).extract({ left: 500, top: 200, width: 80, height: 80 }).png().toBuffer().then((b) => sharp(b).stats());
  assert.ok(m.channels[0].mean > 160, `LUT aplicada no vídeo (${m.channels[0].mean})`);
  assert.ok(info !== undefined && vh.status === 201 && vv.status === 201);
});
