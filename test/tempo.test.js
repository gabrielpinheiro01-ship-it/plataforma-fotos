import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseTakenAt, offsetDoFuso, relogioParaInstante, parseOffset } from '../src/tempo.js';
import { checkFfmpeg } from '../src/video.js';
import { loadConfig } from '../src/config.js';
import { startServer } from './helpers.js';

test('tempo: deslocamento do fuso e hora de relógio → instante', () => {
  assert.equal(offsetDoFuso('America/Sao_Paulo', Date.UTC(2026, 11, 5)), -180);
  assert.equal(offsetDoFuso('UTC', Date.UTC(2026, 11, 5)), 0);
  assert.equal(offsetDoFuso('Asia/Kolkata', Date.UTC(2026, 11, 5)), 330);
  // Nova York: horário de verão em julho (-4), inverno em dezembro (-5)
  assert.equal(relogioParaInstante(Date.UTC(2026, 6, 1, 10), 'America/New_York'), Date.UTC(2026, 6, 1, 14));
  assert.equal(relogioParaInstante(Date.UTC(2026, 11, 1, 10), 'America/New_York'), Date.UTC(2026, 11, 1, 15));
  assert.equal(parseOffset('-03:00'), -180);
  assert.equal(parseOffset('+0530'), 330);
  assert.equal(parseOffset('Z'), 0);
  assert.equal(parseOffset('-3'), null);
  assert.equal(parseOffset(undefined), null);
});

test('tempo: parseTakenAt aceita ms, ISO com e sem fuso e recusa lixo', () => {
  // Número: hora do relógio da câmera (app ≤ 0.24.2), lida no fuso
  assert.equal(parseTakenAt('1796544000000'), 1796544000000 + 3 * 3600000);
  assert.equal(parseTakenAt(1796544000000, 'UTC'), 1796544000000);
  assert.equal(parseTakenAt('2026-12-06T09:15:02-03:00'), Date.UTC(2026, 11, 6, 12, 15, 2));
  assert.equal(parseTakenAt('2026-12-06 09:15-0300'), Date.UTC(2026, 11, 6, 12, 15));
  assert.equal(parseTakenAt('2026-12-06T09:15:02', 'UTC'), Date.UTC(2026, 11, 6, 9, 15, 2));
  assert.equal(parseTakenAt('2026-12-06T09:15:02'), Date.UTC(2026, 11, 6, 12, 15, 2));
  for (const lixo of ['', null, undefined, 'abc', '0', '-5', '2026-12-06T25:00:00Z', '2026-12-06T09:15:02+15:00', '1e20', '2026-02-31T10:00:00Z', '2026-04-31T10:00:00Z', '99999999999999']) {
    assert.equal(parseTakenAt(lixo), null, String(lixo));
  }
});

test('config: FUSO_HORARIO inválido volta ao padrão', () => {
  assert.equal(loadConfig({ FUSO_HORARIO: 'Marte/Base' }).fuso, 'America/Sao_Paulo');
  assert.equal(loadConfig({ FUSO_HORARIO: 'Europe/Lisbon' }).fuso, 'Europe/Lisbon');
  assert.equal(loadConfig({}).fuso, 'America/Sao_Paulo');
});

test('ffmpeg: caminho que faz o spawn falhar na hora não derruba a checagem', async () => {
  const r = await checkFfmpeg('a\u0000b');
  assert.equal(r.ok, false);
});

test('ffmpeg: checagem diz se falta e a versão quando existe', async () => {
  const falta = await checkFfmpeg('/caminho/que/nao/existe/ffmpeg');
  assert.equal(falta.ok, false);
  assert.equal(falta.erro, 'não encontrado');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ffmpeg-falso-'));
  const falso = path.join(dir, 'ffmpeg');
  fs.writeFileSync(falso, '#!/bin/sh\necho "ffmpeg version 6.1.1-teste Copyright"\n', { mode: 0o755 });
  const ok = await checkFfmpeg(falso);
  assert.deepEqual(ok, { caminho: falso, ok: true, versao: '6.1.1-teste' });
  const outro = path.join(dir, 'outro');
  fs.writeFileSync(outro, '#!/bin/sh\necho "nada"\n', { mode: 0o755 });
  assert.equal((await checkFfmpeg(outro)).ok, false);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Ajustes › Sistema: /admin/api/status avisa quando falta o FFmpeg', async () => {
  const t = await startServer({ FFMPEG_PATH: '/caminho/que/nao/existe/ffmpeg' });
  try {
    const r = await t.admin('GET', '/status');
    assert.equal(r.status, 200);
    assert.equal(r.body.ffmpeg.ok, false);
    assert.equal(r.body.ffmpeg.caminho, '/caminho/que/nao/existe/ffmpeg');
    assert.ok('fila' in r.body && 'provedores' in r.body);
  } finally { await t.stop(); }
});
