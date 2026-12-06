import { test } from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { startServer, setupEventAndToken, upload, testJpeg, form } from './helpers.js';
import { notaNitidez } from '../src/imaging/qualidade.js';
import { xmpToParams } from '../src/imaging/xmp.js';
import { colorTransform } from '../src/imaging/lut.js';

// Cena com textura (texto e formas), parecida com uma foto real; blur > 0 simula foto fora de foco.
async function cena({ blur = 0, seed = 1 } = {}) {
  const W = 1800, H = 1200;
  const svg = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="#7a8796"/>
    ${Array.from({ length: 40 }, (_, i) => `<text x="${(i * 397 + seed * 13) % W}" y="${((i * 211) % H) + 40}" font-size="${18 + (i % 5) * 10}" fill="#${((i + seed) * 999999 % 0xffffff).toString(16).padStart(6, '0')}">CORRIDA ${i}</text>`).join('')}
    <circle cx="900" cy="600" r="260" fill="#d29678"/></svg>`;
  let img = sharp(Buffer.from(svg));
  if (blur) img = sharp(await img.png().toBuffer()).blur(blur);
  return img.withExif({ IFD0: { Make: 'SONY', Model: 'ILCE-7M2' } }).jpeg({ quality: 92 }).toBuffer();
}

test('nota de nitidez separa foto nítida de foto desfocada', async () => {
  const nitida = await notaNitidez(await cena());
  const borrada = await notaNitidez(await cena({ blur: 6 }));
  assert.ok(nitida >= 70, `nítida deu ${nitida}`);
  assert.ok(borrada <= 25, `desfocada deu ${borrada}`);
});

test('triagem por nitidez: rejeita sozinha, mostra o motivo e respeita a decisão manual', async () => {
  const t = await startServer();
  try {
    const { event, token } = await setupEventAndToken(t);
    await t.admin('PATCH', `/events/${event.id}`, { triagem: { nitidezMin: 40 } });
    const a = await upload(t, event.id, token, { name: 'NITIDA.JPG' }, await cena({ seed: 1 }));
    const b = await upload(t, event.id, token, { name: 'BORRADA.JPG' }, await cena({ seed: 2, blur: 6 }));
    await t.jobs.idle();
    const fotos = (await t.admin('GET', `/events/${event.id}/photos`)).body;
    const fa = fotos.find((p) => p.id === a.body.id), fb = fotos.find((p) => p.id === b.body.id);
    assert.equal(fa.rejected, false); assert.ok(fa.nitidez >= 40);
    assert.equal(fb.rejected, true); assert.equal(fb.motivo, 'desfocada');
    const ev = (await t.admin('GET', `/events/${event.id}`)).body;
    assert.equal(ev.motivos.desfocada, 1);

    // o fotógrafo aceita à mão: reavaliar não rejeita de novo
    await t.admin('PATCH', `/photos/${fb.id}`, { rejected: false });
    await t.admin('POST', `/events/${event.id}/triagem/reavaliar`, {});
    assert.equal((await t.admin('GET', `/photos/${fb.id}`)).body.rejected, false);

    // baixar a nota mínima devolve as que a regra tinha tirado
    const c = await upload(t, event.id, token, { name: 'BORRADA2.JPG' }, await cena({ seed: 3, blur: 6 }));
    await t.jobs.idle();
    assert.equal((await t.admin('GET', `/photos/${c.body.id}`)).body.motivo, 'desfocada');
    await t.admin('PATCH', `/events/${event.id}`, { triagem: { nitidezMin: 0 } });
    const dc = (await t.admin('GET', `/photos/${c.body.id}`)).body;
    assert.equal(dc.rejected, false); assert.equal(dc.motivo, null);
  } finally { await t.stop(); }
});

test('fluxo "aprovar o lote": fotos esperam, aprovar aplica o ajuste em todas e libera as próximas', async () => {
  const t = await startServer();
  try {
    const { event, token } = await setupEventAndToken(t);
    await t.admin('PATCH', `/events/${event.id}`, { fluxo: { modo: 'aprovar', pausaMin: 30 } });
    const ids = [];
    for (let i = 0; i < 3; i++) ids.push((await upload(t, event.id, token, { name: `L${i}.JPG` }, await testJpeg({ seed: i + 1 }))).body.id);
    await t.jobs.idle();
    let ev = (await t.admin('GET', `/events/${event.id}`)).body;
    assert.equal(ev.fluxo.espera, 3);
    assert.equal((await t.admin('GET', `/events/${event.id}/photos?filtro=espera`)).body.length, 3);
    // o cliente não vê fotos em espera
    const pub = await (await fetch(`${t.base}/g/${event.slug}/api`)).json();
    assert.equal(pub.fotos.length, 0);

    const ap = await t.admin('POST', `/events/${event.id}/lote/aprovar`, { params: { exposicao: 0.5, contraste: 10 } });
    assert.equal(ap.body.fotos, 3);
    await t.jobs.idle();
    for (const id of ids) {
      const d = (await t.admin('GET', `/photos/${id}`)).body;
      assert.equal(d.espera, false); assert.equal(d.edited, true);
      assert.equal(d.editAtual.exposicao, 0.5);
    }
    // lote liberado: a próxima foto já sai com o ajuste
    const n = (await upload(t, event.id, token, { name: 'L9.JPG' }, await testJpeg({ seed: 9 }))).body.id;
    await t.jobs.idle();
    const dn = (await t.admin('GET', `/photos/${n}`)).body;
    assert.equal(dn.espera, false); assert.equal(dn.editAtual.contraste, 10);
    // depois da pausa sem fotos, o lote trava de novo
    t.dbq.run('UPDATE events SET ultima_foto_ms = ? WHERE id = ?', Date.now() - 31 * 60000, event.id);
    const m = (await upload(t, event.id, token, { name: 'L10.JPG' }, await testJpeg({ seed: 10 }))).body.id;
    await t.jobs.idle();
    assert.equal((await t.admin('GET', `/photos/${m}`)).body.espera, true);
    ev = (await t.admin('GET', `/events/${event.id}`)).body;
    assert.equal(ev.fluxo.liberado, false);
  } finally { await t.stop(); }
});

test('fluxo "auto": cada foto nova sai com os ajustes do fluxo', async () => {
  const t = await startServer();
  try {
    const { event, token } = await setupEventAndToken(t);
    await t.admin('PATCH', `/events/${event.id}`, { fluxo: { modo: 'auto', params: { saturacao: 20 } } });
    const id = (await upload(t, event.id, token, { name: 'A1.JPG' }, await testJpeg({ seed: 4 }))).body.id;
    await t.jobs.idle();
    const d = (await t.admin('GET', `/photos/${id}`)).body;
    assert.equal(d.espera, false); assert.equal(d.editAtual.saturacao, 20);
    assert.ok(d.versoes.some((v) => v.kind === 'edicao' && v.status === 'pronta'));
  } finally { await t.stop(); }
});

const XMP = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
 <rdf:Description rdf:about="" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
  crs:Version="15.0" crs:Exposure2012="+0.65" crs:Contrast2012="+18" crs:Highlights2012="-40" crs:Shadows2012="+35"
  crs:Whites2012="+10" crs:Blacks2012="-12" crs:IncrementalTemperature="+12" crs:Vibrance="+20" crs:Saturation="-5"
  crs:Sharpness="60" crs:PostCropVignetteAmount="-18" crs:Clarity2012="+15" crs:HueAdjustmentOrange="-5">
  <crs:Name><rdf:Alt><rdf:li xml:lang="x-default">Corrida Quente</rdf:li></rdf:Alt></crs:Name>
 </rdf:Description></rdf:RDF></x:xmpmeta>`;

test('importa predefinição do Lightroom (.xmp) e lista o que ficou de fora', async () => {
  const r = xmpToParams(XMP);
  assert.equal(r.nome, 'Corrida Quente');
  assert.deepEqual(r.params, { exposicao: 0.65, contraste: 18, realces: -40, sombras: 35, brancos: 10, pretos: -12, temperatura: 12, saturacao: 5, nitidez: 40, vinheta: 18 });
  assert.deepEqual(r.ignorados.sort(), ['Clarity2012', 'HueAdjustmentOrange']);
  assert.throws(() => xmpToParams('<x>nada</x>'), /Lightroom/);

  const t = await startServer();
  try {
    const fd = new FormData();
    fd.append('files', new Blob([XMP], { type: 'application/rdf+xml' }), 'corrida.xmp');
    fd.append('files', new Blob(['lixo'], { type: 'text/plain' }), 'ruim.xmp');
    const res = await t.admin('POST', '/presets/xmp', fd);
    assert.equal(res.status, 201);
    assert.equal(res.body.criadas.length, 1); assert.equal(res.body.erros.length, 1);
    const pr = (await t.admin('GET', '/presets')).body.find((p) => p.nome === 'Corrida Quente');
    assert.equal(pr.params.sombras, 35);
  } finally { await t.stop(); }
});

test('sombras clareiam o escuro e realces negativos seguram o claro', () => {
  const [s] = colorTransform({ sombras: 60 })(0.2, 0.2, 0.2);
  const [h] = colorTransform({ realces: -60 })(0.85, 0.85, 0.85);
  assert.ok(s > 0.22, `sombra ${s}`); assert.ok(h < 0.83, `realce ${h}`);
  // monotônico
  const f = colorTransform({ realces: -100, sombras: 100, brancos: 100, pretos: -100 });
  let prev = -1; for (let x = 0; x <= 1.0001; x += 0.01) { const [y] = f(x, x, x); assert.ok(y >= prev - 1e-9); prev = y; }
});

// "Rostos" de teste: cada cor de fundo é uma pessoa (o vetor é a cor média). Fundo vermelho = olhos fechados.
const facesTeste = {
  name: 'teste', limiar: 0.999,
  async analyze(buf) {
    const s = await sharp(buf).stats();
    const [r, g, b] = s.channels.map((c) => c.mean);
    return [{ embedding: [r, g, b], olhosFechados: r > 200 && g < 80 }];
  },
  async embed(buf) { return (await this.analyze(buf)).map((f) => f.embedding); },
};
const PESSOA_A = { r: 40, g: 90, b: 200 }, PESSOA_B = { r: 30, g: 170, b: 60 }, PISCOU = { r: 230, g: 30, b: 30 };

test('limite de fotos por pessoa: fica com as melhores e devolve quando o limite sobe', async () => {
  const t = await startServer({}, { adapters: { faces: facesTeste } });
  try {
    const { event, token } = await setupEventAndToken(t);
    await t.admin('PATCH', `/events/${event.id}`, { triagem: { limitePessoa: 2 } });
    const a = [];
    for (let i = 0; i < 4; i++) a.push((await upload(t, event.id, token, { name: `A${i}.JPG` }, await testJpeg({ color: PESSOA_A, seed: i + 1 }))).body.id);
    const b = (await upload(t, event.id, token, { name: 'B0.JPG' }, await testJpeg({ color: PESSOA_B, seed: 7 }))).body.id;
    await t.jobs.idle();
    // a última foto da pessoa A vira favorita: ela tem prioridade
    await t.admin('PATCH', `/photos/${a[3]}`, { favorite: true });
    await t.admin('POST', `/events/${event.id}/triagem/reavaliar`, {});
    const ps = (await t.admin('GET', `/events/${event.id}/triagem/pessoas`)).body;
    assert.equal(ps.pessoas, 2);
    const st = async (id) => (await t.admin('GET', `/photos/${id}`)).body;
    assert.equal((await st(a[3])).rejected, false);
    assert.equal((await st(b)).rejected, false);
    const rejA = [];
    for (const id of a.slice(0, 3)) { const d = await st(id); if (d.rejected) { assert.equal(d.motivo, 'limite'); rejA.push(id); } }
    assert.equal(rejA.length, 2, 'pessoa A: 4 fotos, limite 2');

    await t.admin('PATCH', `/events/${event.id}`, { triagem: { limitePessoa: 10 } });
    for (const id of rejA) assert.equal((await st(id)).rejected, false);
  } finally { await t.stop(); }
});

test('olhos fechados e lista de quem não quer ser fotografado', async () => {
  const t = await startServer({}, { adapters: { faces: facesTeste } });
  try {
    const { event, token } = await setupEventAndToken(t);
    await t.admin('PATCH', `/events/${event.id}`, { triagem: { olhosFechados: true } });
    const p = (await upload(t, event.id, token, { name: 'PISCOU.JPG' }, await testJpeg({ color: PISCOU, seed: 3 }))).body.id;
    const a = (await upload(t, event.id, token, { name: 'A.JPG' }, await testJpeg({ color: PESSOA_A, seed: 4 }))).body.id;
    const b = (await upload(t, event.id, token, { name: 'B.JPG' }, await testJpeg({ color: PESSOA_B, seed: 5 }))).body.id;
    await t.jobs.idle();
    const st = async (id) => (await t.admin('GET', `/photos/${id}`)).body;
    assert.equal((await st(p)).motivo, 'olhos');
    assert.equal((await st(a)).rejected, false);

    // a pessoa B pede para não ser fotografada
    const bl = await t.admin('POST', '/bloqueados', form({ nome: 'Fulana', eventId: event.id }, await testJpeg({ color: PESSOA_B, seed: 9 }), 'rosto.jpg'));
    assert.equal(bl.status, 201);
    await t.jobs.idle();
    assert.equal((await st(b)).motivo, 'bloqueada');
    // fotos novas dela também saem
    const b2 = (await upload(t, event.id, token, { name: 'B2.JPG' }, await testJpeg({ color: PESSOA_B, seed: 11 }))).body.id;
    await t.jobs.idle();
    assert.equal((await st(b2)).motivo, 'bloqueada');
    const pub = await (await fetch(`${t.base}/g/${event.slug}/api`)).json();
    assert.ok(!pub.fotos.some((f) => [b, b2, p].includes(f.id)));
    // tirou da lista: as fotos voltam
    await t.admin('DELETE', `/bloqueados/${bl.body.id}`);
    await t.jobs.idle();
    assert.equal((await st(b)).rejected, false);
    assert.equal((await st(b2)).rejected, false);
  } finally { await t.stop(); }
});
