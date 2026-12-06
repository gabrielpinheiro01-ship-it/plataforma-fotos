import os from 'node:os';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { parseCube, buildComposite, applyCubeToBuffer, cubeToText } from '../src/imaging/lut.js';
import { render } from '../src/imaging/render.js';
import { readMetadataJson } from '../src/imaging/metadata.js';
import { startServer, testJpeg, setupEventAndToken, upload, pixel, meanRegion, form } from './helpers.js';

const solid = (r, g, b, w = 400, h = 300) => sharp({ create: { width: w, height: h, channels: 3, background: { r, g, b } } }).jpeg({ quality: 100, chromaSubsampling: '4:4:4' }).toBuffer();
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

function cubeText(N, fn) {
  const lines = [`LUT_3D_SIZE ${N}`];
  for (let b = 0; b < N; b++) for (let g = 0; g < N; g++) for (let r = 0; r < N; r++) lines.push(fn(r / (N - 1), g / (N - 1), b / (N - 1)).map((x) => x.toFixed(6)).join(' '));
  return lines.join('\n');
}

test('parseCube lê 3D e 1D, com comentários e DOMAIN, e recusa arquivo quebrado', () => {
  const c = parseCube(`# comentário\nTITLE "teste"\nDOMAIN_MIN 0 0 0\nDOMAIN_MAX 1 1 1\n${cubeText(2, (r, g, b) => [r, g, b])}`);
  assert.equal(c.kind, '3d'); assert.equal(c.size, 2); assert.equal(c.title, 'teste');
  const one = parseCube('LUT_1D_SIZE 2\n0 0 0\n1 1 1');
  assert.equal(one.kind, '1d');
  assert.throws(() => parseCube('LUT_3D_SIZE 2\n0 0 0'), /incompleto/);
  assert.throws(() => parseCube('nada aqui'), /inválida|sem LUT/);
});

test('LUT identidade não altera os pixels; LUT que troca R e B troca os canais', () => {
  const buf = Buffer.from([10, 128, 250, 0, 255, 77]);
  const id = parseCube(cubeText(17, (r, g, b) => [r, g, b]));
  assert.deepEqual([...applyCubeToBuffer(Buffer.from(buf), 3, id)], [...buf]);
  const swap = parseCube(cubeText(17, (r, g, b) => [b, g, r]));
  assert.deepEqual([...applyCubeToBuffer(Buffer.from(buf), 3, buildComposite({ lut: swap }, 33))], [250, 128, 10, 77, 255, 0]);
  // a LUT composta exportada em .cube (usada no vídeo) lê de volta igual
  const back = parseCube(cubeToText(buildComposite({ exposicao: 0.5 }, 9)));
  assert.equal(back.size, 9);
});

test('predefinição: exposição, temperatura, contraste, saturação, recorte e nitidez', async () => {
  const mid = await solid(110, 120, 130);
  const p = async (params) => pixel((await render({ input: mid, params })).buffer, 200, 150);
  const base = await p({});
  const brighter = await p({ exposicao: 1 });
  assert.ok(brighter[1] > base[1] + 30, `exposição +1 clareia (${base} → ${brighter})`);
  const warm = await p({ temperatura: 80 });
  assert.ok(warm[0] - warm[2] > base[0] - base[2] + 15, 'temperatura positiva esquenta');
  const gray = await p({ saturacao: -100 });
  assert.ok(Math.abs(gray[0] - gray[2]) <= 2, 'saturação -100 deixa cinza');
  const dark = await solid(60, 60, 60);
  const contr = await pixel((await render({ input: dark, params: { contraste: 80 } })).buffer, 10, 10);
  assert.ok(contr[0] < 55, 'contraste escurece as sombras');
  const crop = await render({ input: await solid(1, 2, 3, 1200, 675), params: { recorte: { proporcao: '4:5' } } });
  assert.deepEqual([crop.width, crop.height], [540, 675]);
  const crop2 = await render({ input: await solid(1, 2, 3, 1200, 675), params: { recorte: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 } } });
  assert.deepEqual([crop2.width, crop2.height], [600, 338]);
  const edge = await sharp(Buffer.from('<svg width="200" height="100"><rect width="100" height="100" fill="#444"/><rect x="100" width="100" height="100" fill="#bbb"/></svg>')).jpeg({ quality: 100 }).toBuffer();
  const sharpOut = await render({ input: edge, params: { nitidez: 100 } });
  const soft = await render({ input: edge, params: {} });
  assert.notEqual(sha(sharpOut.buffer), sha(soft.buffer), 'nitidez muda a imagem');
});

test('moldura: PNG cobre a borda e deixa o centro transparente; modo canto vira selo', async () => {
  const frame = await sharp(Buffer.from('<svg width="300" height="200"><rect width="300" height="200" fill="none" stroke="#ff0000" stroke-width="40"/></svg>')).png().toBuffer();
  const fpath = `${os.tmpdir()}/moldura-teste-${process.pid}.png`; fs.writeFileSync(fpath, frame);
  const out = await render({ input: await solid(0, 0, 255, 600, 400), frame: { path: fpath, modo: 'cobrir' } });
  const edge = await pixel(out.buffer, 5, 200), center = await pixel(out.buffer, 300, 200);
  assert.ok(edge[0] > 200 && edge[2] < 60, `borda vermelha da moldura (${edge})`);
  assert.ok(center[2] > 200 && center[0] < 60, `centro mostra a foto (${center})`);
  const selo = await render({ input: await solid(0, 0, 255, 600, 400), frame: { path: fpath, modo: 'canto', escala: 0.2, posicao: 'southeast' } });
  const corner = await pixel(selo.buffer, 595, 395), nw = await pixel(selo.buffer, 5, 5);
  assert.ok(corner[0] > 200, 'selo no canto inferior direito'); assert.ok(nw[2] > 200, 'resto da foto intacto');
  fs.rmSync(fpath);
});

test('marca d\'água: texto e logo aparecem; modo repetir cobre a foto; texto com caracteres especiais', async () => {
  const input = await solid(40, 40, 40, 1000, 600);
  const clean = await render({ input });
  const wm = await render({ input, watermark: { texto: '{evento} & <Patrocinador>', opacidade: 90, posicao: 'southeast' }, ctx: { evento: 'Corrida' } });
  const br = (b) => meanRegion(b, 650, 560, 330, 30);
  assert.ok((await br(wm.buffer))[0] > (await br(clean.buffer))[0] + 8, 'texto claro no canto');
  assert.deepEqual(await meanRegion(wm.buffer, 0, 0, 300, 200), await meanRegion(clean.buffer, 0, 0, 300, 200), 'resto intacto');
  const rep = await render({ input, watermark: { texto: 'AMOSTRA', opacidade: 90, modo: 'repetir' } });
  assert.ok((await meanRegion(rep.buffer, 0, 0, 1000, 300))[0] > 44, 'repetida cobre a parte de cima também');
  const logoPath = `${os.tmpdir()}/logo-teste-${process.pid}.png`;
  await sharp({ create: { width: 200, height: 100, channels: 4, background: { r: 0, g: 255, b: 0, alpha: 1 } } }).png().toFile(logoPath);
  const lg = await render({ input, watermark: { logoPath, opacidade: 100, posicao: 'northwest' } });
  const g = await pixel(lg.buffer, 50, 40);
  assert.ok(g[1] > 200 && g[0] < 80, `logo no canto superior esquerdo (${g})`);
  fs.rmSync(logoPath);
});

// ---- fluxo completo pela API ----
let t, ev, token;
before(async () => { t = await startServer(); ({ event: ev, token } = await setupEventAndToken(t, { nome: 'Casamento Ana & Léo', tipo: 'casamento', data: '2026-11-21', local: 'Fazenda Boa Vista' })); });
after(async () => t.stop());

test('API: LUT .cube enviada + predefinição em lote geram versão nova; original intacto; EXIF/IPTC gravados', async () => {
  await t.admin('PUT', '/fotografo', { nome: 'Fulana de Tal', email: 'contato@exemplo.com', site: 'https://exemplo.com', instagram: '@exemplo', telefone: '+55 31 90000-0000' });
  const orig = await testJpeg({ width: 1500, height: 844, seed: 5 });
  const up = await upload(t, ev.id, token, { name: '2026-11-21_casamento_0001.jpg', cameraFile: 'DSC01001' }, orig);
  const ruim = await t.admin('POST', '/luts', form({ nome: 'quebrada' }, Buffer.from('LUT_3D_SIZE 2\n1 2'), 'x.cube', 'text/plain'));
  assert.equal(ruim.status, 400);
  const lut = await t.admin('POST', '/luts', form({ nome: 'Troca RB' }, Buffer.from(cubeText(9, (r, g, b) => [b, g, r])), 'troca.cube', 'text/plain'));
  assert.equal(lut.status, 201); assert.equal(lut.body.size, 9);
  const pr = await t.admin('POST', '/presets', { nome: 'Casamento quente', params: { exposicao: 0.3, temperatura: 20, contraste: 10, saturacao: 5, nitidez: 20, lutId: lut.body.id, lutIntensidade: 100, recorte: { proporcao: '4:5' } } });
  const ap = await t.admin('POST', `/events/${ev.id}/aplicar`, { presetId: pr.body.id, ids: [up.body.id] });
  assert.equal(ap.body.fotos, 1);
  await t.jobs.idle();
  const det = await t.admin('GET', `/photos/${up.body.id}`);
  const ed = det.body.versoes.find((v) => v.kind === 'edicao');
  assert.ok(ed.atual); assert.equal(ed.status, 'pronta'); assert.equal(ed.params.presetId, pr.body.id);
  assert.ok(Math.abs(ed.width / ed.height - 0.8) < 0.01);
  const edFile = await t.admin('GET', `/photos/${up.body.id}/arquivo/edicao`);
  const meta = await sharp(edFile.body).metadata();
  assert.equal(meta.width, ed.width); assert.equal(meta.chromaSubsampling, '4:4:4');
  // LUT troca R e B: a pele (R alto, B baixo) vira azulada
  const [r, , b] = await pixel(edFile.body, meta.width / 2, meta.height / 2);
  assert.ok(b > r, `LUT aplicada (r=${r}, b=${b})`);
  // original intacto
  assert.equal(sha(fs.readFileSync(t.S.photo(up.body.id).path)), sha(orig));
  // metadados
  const p = t.S.editState(t.S.photo(up.body.id)).version.path;
  const md = await readMetadataJson(t.cfg.exiftool, p);
  assert.equal(md['IFD0:Artist'], 'Fulana de Tal');
  assert.equal(md['IPTC:By-line'], 'Fulana de Tal');
  assert.equal(md['IPTC:ObjectName'], 'Casamento Ana & Léo');
  assert.equal(md['IPTC:Sub-location'], 'Fazenda Boa Vista');
  assert.equal(md['XMP-iptcExt:Event'], 'Casamento Ana & Léo');
  assert.equal(md['XMP-iptcCore:CreatorWorkEmail'], 'contato@exemplo.com');
  assert.equal(md['IFD0:Make'], 'SONY', 'EXIF da câmera preservado');
  assert.equal(md['IFD0:Orientation'], 'Horizontal (normal)');
  assert.match(md['IFD0:Copyright'], /Fulana de Tal/);
  // reverter ao original e voltar à edição
  await t.admin('POST', `/photos/${up.body.id}/reverter`, { versionId: null });
  assert.equal(t.S.photo(up.body.id).edit_version_id, null);
  await t.admin('POST', `/photos/${up.body.id}/reverter`, { versionId: ed.id });
  assert.equal(t.S.photo(up.body.id).edit_version_id, ed.id);
  // nova edição = nova versão; a anterior continua no histórico
  await t.admin('POST', `/events/${ev.id}/aplicar`, { params: { exposicao: -0.5 }, ids: [up.body.id] });
  await t.jobs.idle();
  const det2 = await t.admin('GET', `/photos/${up.body.id}`);
  assert.equal(det2.body.versoes.filter((v) => v.kind === 'edicao').length, 2);
});

test('API: moldura e marca d\'água do evento entram só na prévia e na amostra, nunca na edição em resolução total', async () => {
  const orig = await testJpeg({ width: 1600, height: 900, color: { r: 30, g: 30, b: 30 }, seed: 8 });
  const up = await upload(t, ev.id, token, { name: '2026-11-21_casamento_0002.jpg' }, orig);
  const frame = await sharp(Buffer.from('<svg width="800" height="450"><rect width="800" height="450" fill="none" stroke="#ff0000" stroke-width="30"/></svg>')).png().toBuffer();
  const fr = await t.admin('POST', '/frames', form({ nome: 'Borda', patrocinador: 'Loja X', eventId: ev.id, modo: 'cobrir' }, frame, 'borda.png', 'image/png'));
  assert.equal(fr.status, 201);
  const notPng = await t.admin('POST', '/frames', form({ nome: 'x' }, orig, 'x.jpg'));
  assert.equal(notPng.status, 400);
  await t.admin('PATCH', `/events/${ev.id}`, { frameId: fr.body.id, amostraMax: 800, marca: { texto: '{evento} · {data}', opacidade: 90, posicao: 'center', escala: 2 } });
  await t.admin('POST', `/events/${ev.id}/selecao`, { ids: [up.body.id], acao: 'amostra' });
  await t.admin('POST', `/events/${ev.id}/aplicar`, { params: { exposicao: 0 }, ids: [up.body.id] });
  await t.jobs.idle();
  const prev = (await t.admin('GET', `/photos/${up.body.id}/arquivo/previa`)).body;
  const amostra = (await t.admin('GET', `/photos/${up.body.id}/arquivo/amostra`)).body;
  const full = (await t.admin('GET', `/photos/${up.body.id}/arquivo/edicao`)).body;
  const am = await sharp(amostra).metadata();
  assert.equal(Math.max(am.width, am.height), 800, 'amostra em resolução menor');
  for (const [nome, buf] of [['prévia', prev], ['amostra', amostra]]) {
    const m = await sharp(buf).metadata();
    const borda = await pixel(buf, 3, m.height / 2);
    assert.ok(borda[0] > 180 && borda[1] < 80, `${nome}: moldura (${borda})`);
    const centro = await meanRegion(buf, Math.round(m.width * 0.3), Math.round(m.height * 0.45), Math.round(m.width * 0.4), Math.round(m.height * 0.1));
    assert.ok(centro[0] > 60, `${nome}: marca d'água no centro (${centro})`);
  }
  const fm = await sharp(full).metadata();
  assert.equal(fm.width, 1600, 'edição em resolução total');
  const fb = await pixel(full, 3, fm.height / 2);
  assert.ok(fb[0] < 80, `edição sem moldura (${fb})`);
  const fc = await meanRegion(full, 100, 400, 300, 100);
  assert.ok(fc[0] < 60, `edição sem marca d'água (${fc})`);
  const md = await readMetadataJson(t.cfg.exiftool, t.dbq.get("SELECT path FROM versions WHERE photo_id = ? AND kind = 'amostra'", up.body.id).path);
  assert.ok([].concat(md['IPTC:Keywords']).includes('amostra'));
});

test('API: entrega sem edição é cópia sem perdas do original com IPTC', async () => {
  const orig = await testJpeg({ seed: 12 });
  const up = await upload(t, ev.id, token, { name: '2026-11-21_casamento_0003.jpg' }, orig);
  await t.jobs.idle();
  const ent = (await t.admin('GET', `/photos/${up.body.id}/arquivo/entrega`)).body;
  const [a, b] = await Promise.all([sharp(orig).raw().toBuffer(), sharp(ent).raw().toBuffer()]);
  assert.ok(a.equals(b), 'pixels idênticos ao original');
  const md = await readMetadataJson(t.cfg.exiftool, t.dbq.get("SELECT path FROM versions WHERE photo_id = ? AND kind = 'entrega'", up.body.id).path);
  assert.equal(md['IPTC:By-line'], 'Fulana de Tal');
});

test('predefinições prontas: válidas, renderizam, e apagadas não voltam', async () => {
  const { PRESETS_INICIAIS, openDb } = await import('../src/db.js');
  const { sanitizeParams } = await import('../src/services.js');
  const os = await import('node:os'); const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'presets-'));
  try {
    let db = openDb(dir);
    const rows = db.prepare('SELECT nome, params FROM presets ORDER BY id').all();
    assert.equal(rows.length, PRESETS_INICIAIS.length);
    const foto = await testJpeg({ width: 900, height: 600 });
    const base = await meanRegion(foto, 0, 0, 900, 600);
    for (const r of rows) {
      const p = JSON.parse(r.params);
      assert.deepEqual(sanitizeParams(p), p, `${r.nome}: valores fora da faixa`);
      const out = await render({ input: foto, params: p, maxSize: 600 });
      const m = await sharp(out.buffer).metadata();
      if (p.recorte) { const [a, b] = p.recorte.proporcao.split(':').map(Number); assert.ok(Math.abs(m.width / m.height - a / b) < 0.02, r.nome); }
      const mean = await meanRegion(out.buffer, 0, 0, m.width, m.height);
      assert.notDeepEqual(mean, base, `${r.nome} não mudou a foto`);
    }
    const pb = rows.find((r) => r.nome === 'Preto e branco clássico');
    const outPb = await render({ input: foto, params: JSON.parse(pb.params) });
    const px = await pixel(outPb.buffer, 405, 300);
    assert.ok(Math.abs(px[0] - px[1]) <= 3 && Math.abs(px[1] - px[2]) <= 3, 'P&B tem cor');
    db.prepare('DELETE FROM presets WHERE nome = ?').run('Casamento · Cinema');
    db.close();
    db = openDb(dir);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM presets').get().n, PRESETS_INICIAIS.length - 1);
    db.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
