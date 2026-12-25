// Arquivos falsos ou disfarçados: nada disso pode virar foto ou vídeo do evento.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';
import { probe } from '../src/video.js';
import { imagemLegivel } from '../src/verificacao.js';
import { form, setupEventAndToken, startServer, testJpeg, upload } from './helpers.js';

const SCRIPT = Buffer.from('<script>alert(1)</script><?php system($_GET["c"]); ?>');

test('foto falsa é recusada com 415 e não deixa rastro', async (t) => {
  const s = await startServer();
  t.after(() => s.stop());
  const { event, token } = await setupEventAndToken(s);
  const jpeg = await testJpeg();
  const falsas = {
    'script puro': SCRIPT,
    'script com assinatura de JPEG': Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), SCRIPT]),
    'só o cabeçalho do JPEG': jpeg.subarray(0, 200),
    'PNG com nome de JPEG': await sharp(jpeg).png().toBuffer(),
  };
  for (const [caso, bytes] of Object.entries(falsas)) {
    const r = await upload(s, event.id, token, { name: 'foto.jpg' }, bytes);
    assert.equal(r.status, 415, caso);
  }
  assert.deepEqual((await s.admin('GET', `/events/${event.id}/photos`)).body, []);
  assert.deepEqual(fs.readdirSync(path.join(s.dataDir, 'tmp')), []);
  assert.equal((await upload(s, event.id, token, { name: 'foto.jpg' }, jpeg)).status, 201);
});

test('foto real com bytes a mais no fim continua aceita e é entregue só como imagem', async (t) => {
  const s = await startServer();
  t.after(() => s.stop());
  const { event, token } = await setupEventAndToken(s);
  const r = await upload(s, event.id, token, { name: 'foto.jpg' }, Buffer.concat([await testJpeg(), SCRIPT]));
  assert.equal(r.status, 201);
  const o = await s.admin('GET', `/photos/${r.body.id}/arquivo/original`);
  assert.equal(o.status, 200);
  assert.match(o.headers.get('content-type'), /^image\/jpeg/);
  assert.equal(o.headers.get('x-content-type-options'), 'nosniff');
});

test('imagem com dimensões absurdas é recusada antes de decodificar', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'envio-seguro-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const f = path.join(dir, 'a.jpg');
  const b = Buffer.from(await testJpeg());
  const sof = b.findIndex((x, i) => x === 0xff && [0xc0, 0xc2].includes(b[i + 1]) && b.readUInt16BE(i + 2) === 17);
  b.writeUInt16BE(60000, sof + 5); b.writeUInt16BE(60000, sof + 7);
  fs.writeFileSync(f, b);
  assert.equal(await imagemLegivel(f), false);
  fs.writeFileSync(f, '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>');
  assert.equal(await imagemLegivel(f, ['jpeg', 'png', 'webp']), false);
});

test('vídeo falso é recusado com 415, inclusive lista de reprodução que aponta para outro arquivo', async (t) => {
  const s = await startServer();
  t.after(() => s.stop());
  const { event, token } = await setupEventAndToken(s);
  const enviar = async (bytes, name) => (await fetch(`${s.base}/api/events/${event.id}/videos`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form({ name }, bytes, name, 'video/mp4'),
  })).status;
  const real = path.join(s.dataDir, 'real.mp4');
  execFileSync(s.V.ffmpeg, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=blue:s=64x64:d=0.2', '-c:v', 'libx264', real]);
  const lista = path.join(s.dataDir, 'lista.mp4');
  fs.writeFileSync(lista, `ffconcat version 1.0\nfile ${path.basename(real)}\n`);
  assert.equal(await enviar(SCRIPT, 'a.mp4'), 415);
  assert.equal(await enviar(fs.readFileSync(lista), 'b.mp4'), 415);
  assert.equal(await enviar(await testJpeg(), 'c.mov'), 415);
  assert.equal((await probe(s.V.ffmpeg, lista)).width, 0, 'o FFmpeg não pode seguir a lista');
  assert.deepEqual((await s.admin('GET', `/events/${event.id}/videos`)).body, []);
  assert.deepEqual(fs.readdirSync(path.join(s.dataDir, 'tmp')), []);
  assert.equal(await enviar(fs.readFileSync(real), 'd.mp4'), 201);
});

test('sem FFmpeg o envio de vídeo pede nova tentativa em vez de perder o arquivo', async (t) => {
  const s = await startServer({ FFMPEG_PATH: 'ffmpeg-que-nao-existe' });
  t.after(() => s.stop());
  const { event, token } = await setupEventAndToken(s);
  const r = await fetch(`${s.base}/api/events/${event.id}/videos`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}` }, body: form({ name: 'a.mp4' }, SCRIPT, 'a.mp4', 'video/mp4'),
  });
  assert.equal(r.status, 503);
});
