import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, setupEventAndToken, upload, testJpeg } from './helpers.js';

async function evento(t) {
  const { event, token } = await setupEventAndToken(t);
  const ids = [];
  for (let i = 0; i < 6; i++) ids.push((await upload(t, event.id, token, { name: `P${i}.JPG` }, await testJpeg({ seed: i + 20 }))).body.id);
  await t.jobs.idle();
  // números como se viessem do visor/OCR: 285 em 3 fotos (uma com 2 pessoas), 31 em 2, 258 (leitura errada) em 1, uma sem número
  const peito = { [ids[0]]: '285', [ids[1]]: '285, 31', [ids[2]]: '285', [ids[3]]: '31', [ids[4]]: '258' };
  for (const [id, n] of Object.entries(peito)) await t.admin('PUT', `/photos/${id}/peito`, { numeros: n });
  return { event, ids };
}

test('pessoas por número: uma por peito, com contagem, capa e fotos sem número', async () => {
  const t = await startServer();
  try {
    const { event, ids } = await evento(t);
    await t.admin('PATCH', `/photos/${ids[2]}`, { favorite: true });
    const d = (await t.admin('GET', `/events/${event.id}/pessoas`)).body;
    assert.deepEqual(d.pessoas.map((p) => [p.numero, p.fotos]), [['31', 2], ['258', 1], ['285', 3]]);
    assert.equal(d.pessoas.find((p) => p.numero === '285').capa, ids[2], 'a favorita vira a capa');
    assert.equal(d.semNumero, 1);
    // galeria do painel filtrada pelo número, e o filtro "sem número"
    assert.deepEqual((await t.admin('GET', `/events/${event.id}/photos?peito=285`)).body.map((p) => p.id).sort(), [ids[0], ids[1], ids[2]].sort());
    assert.deepEqual((await t.admin('GET', `/events/${event.id}/photos?filtro=sem_numero`)).body.map((p) => p.id), [ids[5]]);
    // ZIP só daquele número
    const z = await t.admin('GET', `/events/${event.id}/zip?peito=31&tipo=original`);
    assert.equal(z.status, 200);
    assert.match(z.headers.get('content-disposition'), /peito-31/);
  } finally { await t.stop(); }
});

test('nome, juntar números e "não fotografar" pelo número', async () => {
  const t = await startServer();
  try {
    const { event, ids } = await evento(t);
    await t.admin('PUT', `/events/${event.id}/pessoas/258`, { nome: 'Maria' });
    // o leitor errou: 258 é o 285
    const j = await t.admin('POST', `/events/${event.id}/pessoas/juntar`, { de: '258', para: '285' });
    assert.equal(j.body.fotos, 1);
    let d = (await t.admin('GET', `/events/${event.id}/pessoas`)).body;
    assert.ok(!d.pessoas.some((p) => p.numero === '258'));
    const p285 = d.pessoas.find((p) => p.numero === '285');
    assert.equal(p285.fotos, 4); assert.equal(p285.nome, 'Maria');

    // 31 não quer ser fotografado: as fotos dele saem da galeria do cliente, inclusive a foto em grupo
    await t.admin('PUT', `/events/${event.id}/pessoas/31`, { bloqueado: true });
    for (const id of [ids[1], ids[3]]) { const f = (await t.admin('GET', `/photos/${id}`)).body; assert.equal(f.rejected, true); assert.equal(f.motivo, 'bloqueada'); }
    const pub = await (await fetch(`${t.base}/g/${event.slug}/api`)).json();
    assert.ok(!pub.fotos.some((f) => [ids[1], ids[3]].includes(f.id)));
    // foto nova marcada com o 31 também sai
    await t.admin('PUT', `/photos/${ids[5]}/peito`, { numeros: '31' });
    assert.equal((await t.admin('GET', `/photos/${ids[5]}`)).body.motivo, 'bloqueada');
    // liberar devolve
    await t.admin('PUT', `/events/${event.id}/pessoas/31`, { bloqueado: false });
    await t.jobs.idle();
    for (const id of [ids[1], ids[3], ids[5]]) assert.equal((await t.admin('GET', `/photos/${id}`)).body.rejected, false);

    // a galeria do cliente busca pelo número (o link ?peito= usa esta busca)
    const b = await (await fetch(`${t.base}/g/${event.slug}/busca/peito/285`)).json();
    assert.equal(b.ids.length, 4);
  } finally { await t.stop(); }
});
