// Leitura de número de peito. Interface: detect(buffer) -> ['123', ...]
// "tesseract": usa o binário tesseract (instalado na imagem Docker). Funciona melhor com peito grande e nítido.
// "fake": não lê nada (ou usa uma função injetada nos testes). Os números também podem ser digitados no painel.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
const run = promisify(execFile);

export function createOcr(cfg, { tesseractPath = 'tesseract', fakeFn = null } = {}) {
  if (cfg.provider === 'tesseract') {
    return {
      name: 'tesseract',
      async detect(buffer) {
        const tmp = path.join(os.tmpdir(), `ocr-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.png`);
        await sharp(buffer).rotate().resize({ width: 2000, height: 2000, fit: 'inside' }).grayscale().normalise().png().toFile(tmp);
        try {
          const { stdout } = await run(tesseractPath, [tmp, 'stdout', '--psm', '11', '-c', 'tessedit_char_whitelist=0123456789']);
          return [...new Set((stdout.match(/\b\d{1,5}\b/g) || []).filter((n) => n.length >= 2))];
        } finally { fs.rm(tmp, { force: true }); }
      },
    };
  }
  return { name: 'fake', async detect(buffer) { return fakeFn ? fakeFn(buffer) : []; } };
}
