import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { inscribedRect, render, pickFrame } from '../src/imaging/render.js';
import { startServer, testJpeg, setupEventAndToken, upload, pixel } from './helpers.js';

let t, ev, token;
before(async () => { t = await startServer(); ({ event: ev, token } = await setupEventAndToken(t)); });
after(async () => t.stop());

// JPEG vertical "de câmera": pixels deitados + EXIF Orientation 6 (como a A7II grava quando o sensor de gravidade detecta retrato)
async function verticalPorSensor(seed = 1) {
  const deitada = await testJpeg({ width: 1200, height: 675, seed });
  return sharp(deitada).keepExif().withMetadata({ orientation: 6 }).jpeg({ quality: 95 }).toBuffer();
}

test('orientação vem do sensor (EXIF Orientation) e filtra horizontais/verticais', async () => {
  const h = await upload(t, ev.id, token, { name: 'h.jpg' }, await testJpeg({ seed: 1 }));
  const v = await upload(t, ev.id, token, { name: 'v.jpg' }, await verticalPorSensor(2));
  assert.equal(t.S.photo(h.body.id).orientacao, 'horizontal');
  const pv = t.S.photo(v.body.id);
  assert.equal(pv.orientacao, 'vertical');
  assert.deepEqual([pv.width, pv.height], [675, 1200]);
  const vs = await t.admin('GET', `/events/${ev.id}/photos?filtro=verticais`);
  assert.deepEqual(vs.body.map((p) => p.id), [v.body.id]);
  await t.jobs.idle();
  const prev = await sharp((await t.admin('GET', `/photos/${v.body.id}/arquivo/previa`)).body).metadata();
  assert.ok(prev.height > prev.width, 'prévia sai em pé');
});

test('endireitar: retângulo inscrito sem bordas pretas', async () => {
  const r = inscribedRect(1000, 600, 5);
  assert.ok(r.width < 1000 && r.height < 600);
  assert.ok(Math.abs(r.width / r.height - 1000 / 600) < 0.01);
  const img = await sharp({ create: { width: 1000, height: 600, channels: 3, background: { r: 200, g: 200, b: 200 } } }).jpeg().toBuffer();
  const out = await render({ input: img, params: { angulo: 8 } });
  for (const [x, y] of [[0, 0], [out.width - 1, 0], [0, out.height - 1], [out.width - 1, out.height - 1]]) {
    const p = await pixel(out.buffer, x, y);
    assert.ok(p[0] > 150, `canto (${x},${y}) sem borda preta: ${p}`);
  }
});

test('molduras-modelo: gera horizontal e vertical e cada foto usa a da sua orientação', async () => {
  const r = await t.admin('POST', `/events/${ev.id}/molduras-modelo`, { estilo: 'faixa', cor: '#c2255c', patrocinador: 'Loja X' });
  assert.equal(r.status, 201);
  const fr = await t.admin('GET', `/frames?eventId=${ev.id}`);
  const byId = Object.fromEntries(fr.body.map((f) => [f.id, f]));
  assert.equal(byId[r.body.horizontal].orientacao, 'horizontal');
  assert.equal(byId[r.body.vertical].orientacao, 'vertical');
  const hm = await sharp(t.dbq.get('SELECT path FROM frames WHERE id = ?', r.body.horizontal).path).metadata();
  const vm = await sharp(t.dbq.get('SELECT path FROM frames WHERE id = ?', r.body.vertical).path).metadata();
  assert.deepEqual([hm.width, hm.height, vm.width, vm.height], [6000, 3376, 3376, 6000]);
  const e = await t.admin('GET', `/events/${ev.id}`);
  assert.deepEqual([e.body.frameId, e.body.frameVerticalId], [r.body.horizontal, r.body.vertical]);
  // na prévia, a faixa magenta aparece embaixo nas duas orientações
  await t.jobs.idle();
  for (const name of ['h.jpg', 'v.jpg']) {
    const p = t.dbq.get('SELECT id FROM photos WHERE name = ?', name);
    const buf = (await t.admin('GET', `/photos/${p.id}/arquivo/previa`)).body;
    const m = await sharp(buf).metadata();
    const c = await pixel(buf, m.width * 0.5, m.height - 3);
    assert.ok(c[0] > 150 && c[1] < 90, `${name}: faixa da moldura embaixo (${c})`);
  }
  // sem moldura vertical, uma moldura "cobrir" horizontal não é esticada numa foto vertical
  assert.equal(pickFrame({ horizontal: { modo: 'cobrir' }, vertical: null }, 600, 1000), null);
  assert.ok(pickFrame({ horizontal: { modo: 'canto' }, vertical: null }, 600, 1000));
  const guia = await t.admin('GET', '/molduras-modelo/guia/vertical.png');
  assert.equal((await sharp(guia.body).metadata()).height, 6000);
});

test('moldura-modelo com logos dos patrocinadores: faixa embaixo com os logos, horizontal e vertical', async () => {
  const logo = (r, g, b) => sharp({ create: { width: 300, height: 120, channels: 4, background: { r, g, b, alpha: 1 } } }).png().toBuffer();
  const fd = new FormData();
  for (const [i, c] of [[255, 0, 0], [0, 200, 0], [0, 0, 255]].entries()) fd.append('files', new Blob([await logo(...c)], { type: 'image/png' }), `p${i}.png`);
  const up = await t.admin('POST', `/events/${ev.id}/patrocinadores`, fd);
  assert.equal(up.status, 200); assert.equal(up.body.length, 3);
  const r = await t.admin('POST', `/events/${ev.id}/molduras-modelo`, { estilo: 'patrocinadores', cor: '#ffffff' });
  assert.equal(r.status, 201);
  for (const o of ['horizontal', 'vertical']) {
    const png = t.dbq.get('SELECT path FROM frames WHERE id = ?', r.body[o]).path;
    const m = await sharp(png).metadata();
    const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    const row = Math.round(m.height * (o === 'vertical' ? 0.97 : 0.96));
    const cores = new Set();
    for (let x = 0; x < info.width; x += 20) { const i = (row * info.width + x) * 4; if (data[i + 3] > 200) cores.add(`${data[i] > 200 ? 'R' : ''}${data[i + 1] > 150 ? 'G' : ''}${data[i + 2] > 200 ? 'B' : ''}`); }
    for (const c of ['R', 'G', 'B']) assert.ok(cores.has(c), `${o}: logo ${c} na faixa (${[...cores]})`);
    const meio = (Math.round(m.height / 2) * info.width + Math.round(info.width / 2)) * 4;
    assert.equal(data[meio + 3], 0, `${o}: centro da foto transparente`);
  }
  const del = await t.admin('DELETE', `/events/${ev.id}/patrocinadores/${up.body[0]}`);
  assert.equal(del.body.length, 2);
  assert.equal((await t.admin('DELETE', `/events/${ev.id}/patrocinadores`)).body.length, 0);
});

test('variações: correção, enquadrada na pessoa, P&B e vertical 9:16 só para horizontais', async () => {
  const h = t.dbq.get("SELECT id FROM photos WHERE name = 'h.jpg'").id;
  const v = t.dbq.get("SELECT id FROM photos WHERE name = 'v.jpg'").id;
  const r = await t.admin('POST', `/events/${ev.id}/variacoes`, { ids: [h, v] });
  assert.equal(r.body.fotos, 2);
  await t.jobs.idle();
  const kinds = (id) => Object.fromEntries(t.dbq.all("SELECT kind, width, height, params FROM versions WHERE photo_id = ? AND kind LIKE 'var_%'", id).map((x) => [x.kind, x]));
  const kh = kinds(h), kv = kinds(v);
  assert.deepEqual(Object.keys(kh).sort(), ['var_correcao', 'var_pb', 'var_pessoa', 'var_vertical']);
  assert.deepEqual(Object.keys(kv).sort(), ['var_correcao', 'var_pb', 'var_pessoa'], 'foto vertical não ganha 9:16 extra');
  assert.ok(Math.abs(kh.var_vertical.width / kh.var_vertical.height - 9 / 16) < 0.01);
  assert.ok(kh.var_pessoa.width < kh.var_correcao.width && Math.abs(kh.var_pessoa.width / kh.var_pessoa.height - 1.5) < 0.01, 'enquadrada mais fechada, mesma orientação');
  assert.ok(kv.var_pessoa.height > kv.var_pessoa.width);
  const pbFile = t.dbq.get("SELECT path FROM versions WHERE photo_id = ? AND kind = 'var_pb'", h).path;
  const st = await sharp(pbFile).stats();
  assert.ok(Math.abs(st.channels[0].mean - st.channels[2].mean) < 2, 'P&B');
  const auto = JSON.parse(kh.var_correcao.params);
  assert.ok('exposicao' in auto && 'temperatura' in auto);
  // usar uma variação como a edição atual
  const vid = t.dbq.get("SELECT id FROM versions WHERE photo_id = ? AND kind = 'var_pessoa'", h).id;
  assert.equal((await t.admin('POST', `/photos/${h}/usar-versao`, { versionId: vid })).status, 200);
  await t.jobs.idle();
  assert.equal(t.S.editState(t.S.photo(h)).params.recorte.zoom, 0.62);
});

test('variações automáticas no recebimento quando o evento pede', async () => {
  await t.admin('PATCH', `/events/${ev.id}`, { variacoesAuto: true });
  const r = await upload(t, ev.id, token, { name: 'auto.jpg' }, await testJpeg({ seed: 44 }));
  await t.jobs.idle();
  assert.equal(t.dbq.get("SELECT COUNT(*) n FROM versions WHERE photo_id = ? AND kind LIKE 'var_%'", r.body.id).n, 4);
});

test('logos dos patrocinadores: limite de 8, envios simultâneos, arquivo ruim e evento apagado', async () => {
  const fs = await import('node:fs');
  const logo = (r) => sharp({ create: { width: 200, height: 80, channels: 4, background: { r, g: 10, b: 10, alpha: 1 } } }).png().toBuffer();
  const lote = async (n, extra) => { const fd = new FormData(); for (let i = 0; i < n; i++) fd.append('files', new Blob([await logo(20 * i)], { type: 'image/png' }), `l${i}.png`); if (extra) fd.append('files', new Blob([extra], { type: 'image/png' }), 'ruim.png'); return fd; };
  const e = (await t.admin('POST', '/events', { nome: 'Logos', tipo: 'corrida', data: '2026-12-06' })).body;
  // 9 de uma vez: 400 com mensagem clara
  const nove = await t.admin('POST', `/events/${e.id}/patrocinadores`, await lote(9));
  assert.equal(nove.status, 400); assert.match(nove.body.error, /8 logos/);
  // um arquivo ruim recusa o lote inteiro
  const ruim = await t.admin('POST', `/events/${e.id}/patrocinadores`, await lote(2, Buffer.from('não é imagem')));
  assert.equal(ruim.status, 400);
  assert.equal((await t.admin('GET', `/events/${e.id}/patrocinadores`)).body.length, 0);
  // dois envios juntos: os 6 ficam
  const [a, b] = await Promise.all([t.admin('POST', `/events/${e.id}/patrocinadores`, await lote(3)), t.admin('POST', `/events/${e.id}/patrocinadores`, await lote(3))]);
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  assert.equal((await t.admin('GET', `/events/${e.id}/patrocinadores`)).body.length, 6);
  // mais 3 passaria de 8
  assert.equal((await t.admin('POST', `/events/${e.id}/patrocinadores`, await lote(3))).status, 400);
  // apagar o evento apaga os logos: um evento novo com o mesmo id não os herda
  assert.equal((await t.admin('DELETE', `/events/${e.id}`)).status, 200);
  assert.equal(fs.readdirSync(`${t.dataDir}/logos`).filter((n) => n.startsWith(`${e.id}-pat-`)).length, 0);
});
