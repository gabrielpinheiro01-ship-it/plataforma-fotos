// Envio para fora: Interface export({ evento, arquivos: [{ path, name }] }) -> { enviados, destino }
// "pasta": copia para EXPORT_DIR/<destino>/<evento>/ (serve para pasta sincronizada ou montada).
// "drive": usa rclone (RCLONE_REMOTE, ex.: "gdrive:Fotos") — configure o rclone uma vez na VPS.
// "fotop": prepara a pasta no formato de envio (JPEG final com nome original) em EXPORT_DIR/fotop/<evento>.
//          A Fotop não tem API pública documentada; o envio final é pelo uploader deles. Ver DEPLOY.md.
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = promisify(execFile);

const safe = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\w.-]+/g, '_').slice(0, 80);

async function copyTo(dir, arquivos) {
  await fs.mkdir(dir, { recursive: true });
  for (const a of arquivos) await fs.copyFile(a.path, path.join(dir, a.name));
  return dir;
}

export function createExporters(cfg) {
  return {
    pasta: { async export({ evento, arquivos }) { const d = await copyTo(path.join(cfg.dir, 'pasta', safe(`${evento.data}_${evento.nome}`)), arquivos); return { enviados: arquivos.length, destino: d }; } },
    fotop: { async export({ evento, arquivos }) { const d = await copyTo(path.join(cfg.dir, 'fotop', safe(`${evento.data}_${evento.nome}`)), arquivos); return { enviados: arquivos.length, destino: d }; } },
    drive: {
      async export({ evento, arquivos }) {
        if (!cfg.rcloneRemote) throw new Error('Configure RCLONE_REMOTE (ex.: gdrive:Fotos) para enviar ao Drive');
        const d = await copyTo(path.join(cfg.dir, 'drive', safe(`${evento.data}_${evento.nome}`)), arquivos);
        const dest = `${cfg.rcloneRemote.replace(/\/$/, '')}/${path.basename(d)}`;
        await run(cfg.rclonePath, ['copy', d, dest]);
        return { enviados: arquivos.length, destino: dest };
      },
    },
  };
}
