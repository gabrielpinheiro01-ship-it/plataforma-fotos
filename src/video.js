// Vídeo (fase 2): LUT, marca d'água, moldura, cortes e versão 9:16 com FFmpeg.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import sharp from 'sharp';
import { buildComposite, cubeToText, isIdentityColor } from './imaging/lut.js';
import { watermarkLayers, frameLayer } from './imaging/watermark.js';
import { pickFrame } from './imaging/render.js';
import { sha256File, safeName } from './services.js';
import { permanent } from './jobs.js';

export function resolveFfmpeg(configured) {
  if (configured) return configured;
  try { const r = createRequire(import.meta.url)('ffmpeg-static'); if (r && fs.existsSync(r)) return r; } catch { /* opcional */ }
  return 'ffmpeg';
}

function runFfmpeg(bin, args) {
  return new Promise((res, rej) => {
    const p = spawn(bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d; if (err.length > 200000) err = err.slice(-100000); });
    p.on('error', (e) => rej(permanent(`FFmpeg não encontrado (${bin}): ${e.message}`)));
    p.on('close', (code) => (code === 0 ? res(err) : rej(new Error(`FFmpeg saiu com ${code}: ${err.slice(-600)}`))));
  });
}

// Obriga o FFmpeg a tratar a entrada como MP4/MOV. Sem isso ele adivinha o formato pelo conteúdo, e um .mp4 falso
// (lista HLS ou concat) poderia fazê-lo abrir outros arquivos ou endereços.
const SO_MP4 = ['-f', 'mov'];
// Acima de 8K. Barra vídeo que declara dimensões absurdas para esgotar a memória.
const MAX_LADO = 8192;

/** Dados do vídeo; width 0 quando não é um MP4/MOV legível. Rejeita se o FFmpeg não rodou ou passou do tempo (0 = sem limite). */
export async function probe(bin, file, timeoutMs = 0) {
  const saida = await new Promise((res, rej) => {
    const p = spawn(bin, ['-hide_banner', ...SO_MP4, '-i', file], { stdio: ['ignore', 'ignore', 'pipe'], timeout: timeoutMs, killSignal: 'SIGKILL' });
    let e = ''; p.stderr.on('data', (d) => { if (e.length < 200000) e += d; });
    p.on('close', (_code, sinal) => (sinal ? rej(new Error('o FFmpeg não respondeu')) : res(e))); p.on('error', rej);
  });
  // Linha comprida é metadado, nunca faixa: fora, para as buscas abaixo não travarem com texto feito para isso.
  const linhas = saida.split(/\r?\n/).filter((l) => l.length < 1000);
  // 415 só com prova de que o FFmpeg leu o arquivo; qualquer outra falha é nossa, e o aparelho deve tentar de novo.
  if (!linhas.some((l) => /^Input #0|Invalid data found|moov atom not found|End of file/.test(l))) throw new Error('o FFmpeg falhou ao abrir o vídeo');
  // A faixa vem com exatamente dois espaços; título e outros metadados, texto livre de quem gravou, vêm com quatro ou mais.
  // Capa de áudio (attached pic) não é vídeo.
  const FAIXA = /^ {2}Stream #\d+:\d+(?:\[0x[0-9a-f]+\])?(?:\([^)]{0,20}\))?: /;
  const i = linhas.findIndex((l) => FAIXA.test(l) && /: Video: /.test(l) && !l.includes('(attached pic)'));
  const v = i < 0 ? null : /: Video: .*?\b(\d{2,})x(\d{2,})\b/.exec(linhas[i]);
  const d = /^ {2}Duration: (\d+):(\d+):([\d.]+)/m.exec(linhas.join('\n'));
  const rot = i < 0 ? null : /^ +Display ?Matrix: rotation of (-?[\d.]+)/mi.exec(linhas.slice(i + 1).join('\n'));
  let width = v ? +v[1] : 0, height = v ? +v[2] : 0;
  if (Math.max(width, height) > MAX_LADO) width = height = 0;
  const r = rot ? Math.abs(Math.round(+rot[1])) : 0;
  if (r === 90 || r === 270) [width, height] = [height, width];
  return { width, height, duration: d ? +d[1] * 3600 + +d[2] * 60 + +d[3] : 0, hasAudio: linhas.some((l) => FAIXA.test(l) && /: Audio: /.test(l)) };
}

/** Roda `ffmpeg -version`: {ok, caminho, versao} ou {ok:false, caminho, erro}. */
export function checkFfmpeg(bin, timeoutMs = 5000) {
  return new Promise((res) => {
    let out = '', done = false, timer = null;
    const fim = (r) => { if (!done) { done = true; clearTimeout(timer); res({ caminho: bin, ...r }); } };
    let p;
    try { p = spawn(bin, ['-hide_banner', '-version'], { stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { return fim({ ok: false, erro: e.message }); }
    timer = setTimeout(() => { p.kill('SIGKILL'); fim({ ok: false, erro: 'não respondeu' }); }, timeoutMs);
    p.stdout.on('data', (d) => { if (out.length < 4000) out += d; });
    p.on('error', (e) => fim({ ok: false, erro: e.code === 'ENOENT' ? 'não encontrado' : e.message }));
    p.on('close', (code) => {
      const v = /ffmpeg version (\S+)/i.exec(out);
      fim(code === 0 && v ? { ok: true, versao: v[1] } : { ok: false, erro: code === 0 ? 'não parece o FFmpeg' : `saiu com ${code}` });
    });
  });
}

export function setupVideo({ cfg, dbq, jobs, S }) {
  const ffmpeg = resolveFfmpeg(cfg.ffmpeg);
  const V = { ffmpeg };

  // Para Ajustes › Sistema: o resultado bom fica 5 min; a falta é checada de novo a cada pedido
  // (assim instalar o FFmpeg aparece sem reiniciar)
  let ffmpegOk = null, ffmpegEm = 0;
  V.ffmpegStatus = async () => {
    if (ffmpegOk && Date.now() - ffmpegEm < 5 * 60000) return ffmpegOk;
    const r = await checkFfmpeg(ffmpeg);
    ffmpegOk = r.ok ? r : null; ffmpegEm = Date.now();
    return r;
  };

  V.ingestVideo = async ({ eventId, tmpPath, name, takenAt, highlight }) => {
    const ev = S.event(eventId);
    if (!ev) { await fsp.rm(tmpPath, { force: true }); return { code: 404, body: { error: 'evento não encontrado' } }; }
    // Falha do FFmpeg não é defeito do vídeo: 503 faz o aparelho tentar de novo.
    const info = await probe(ffmpeg, tmpPath, 60000).catch(() => null);
    if (!info?.width) {
      await fsp.rm(tmpPath, { force: true });
      return info
        ? { code: 415, body: { error: 'o arquivo não é um vídeo MP4/MOV válido' } }
        : { code: 503, body: { error: 'não foi possível conferir o vídeo agora; tente de novo' } };
    }
    const sha = await sha256File(tmpPath); const size = (await fsp.stat(tmpPath)).size;
    const dup = dbq.get('SELECT id FROM videos WHERE event_id = ? AND sha256 = ?', ev.id, sha);
    if (dup) { await fsp.rm(tmpPath, { force: true }); return { code: 200, body: { id: dup.id, status: 'duplicada' } }; }
    // mesmo nome com outro conteúdo é outro vídeo (duas câmeras com o mesmo evento): nome desambiguado, como nas fotos
    if (dbq.get('SELECT 1 FROM videos WHERE event_id = ? AND name = ?', ev.id, name)) name = name.replace(/(\.[^.]+)$/, `_${sha.slice(0, 8)}$1`);
    const d = S.dir('videos', String(ev.id)); fs.mkdirSync(d, { recursive: true });
    const dest = path.join(d, name);
    const r = dbq.run('INSERT INTO videos(event_id, name, sha256, size, path, highlight, taken_at) VALUES (?,?,?,?,?,?,?)', ev.id, name, sha, size, dest, highlight ? 1 : 0, takenAt || null);
    await fsp.rename(tmpPath, dest).catch(async () => { await fsp.copyFile(tmpPath, dest); await fsp.rm(tmpPath); });
    await fsp.chmod(dest, 0o444);
    // orientação pelo metadado de rotação do vídeo (sensor da câmera/iPhone)
    dbq.run('UPDATE videos SET orientacao = ? WHERE id = ?', info.height > info.width ? 'vertical' : 'horizontal', Number(r.lastInsertRowid));
    return { code: 201, body: { id: Number(r.lastInsertRowid), status: 'recebida' } };
  };

  /** params: { presetId|ajustes, inicio, fim (s), vertical (9:16), marca (bool), moldura (bool) } */
  V.render = (videoId, params) => {
    const r = dbq.run("INSERT INTO video_versions(video_id, params) VALUES (?, ?)", videoId, JSON.stringify(params));
    const vvId = Number(r.lastInsertRowid);
    jobs.add('video', { videoVersionId: vvId });
    return vvId;
  };

  jobs.register('video', async ({ videoVersionId }) => {
    const vv = dbq.get('SELECT * FROM video_versions WHERE id = ?', videoVersionId); if (!vv) return;
    const video = dbq.get('SELECT * FROM videos WHERE id = ?', vv.video_id);
    const ev = S.event(video.event_id);
    const params = JSON.parse(vv.params);
    dbq.run("UPDATE video_versions SET status = 'rodando' WHERE id = ?", vv.id);
    const work = S.dir('videos', String(ev.id), `v${vv.id}`); await fsp.mkdir(work, { recursive: true });
    try {
      const info = await probe(ffmpeg, video.path);
      if (!info.width) throw permanent('não consegui ler o vídeo');
      let outW = info.width, outH = info.height;
      const filters = [];
      if (params.vertical) {
        // recorte central 9:16 e escala 1080x1920
        filters.push(`crop='min(iw,ih*9/16)':'min(ih,iw*16/9)'`, 'scale=1080:1920:flags=lanczos', 'setsar=1');
        outW = 1080; outH = 1920;
      } else {
        outW -= outW % 2; outH -= outH % 2;
        filters.push(`scale=${outW}:${outH}`);
      }
      let ajustes = params.ajustes || {};
      if (params.presetId) { const p = dbq.get('SELECT params FROM presets WHERE id = ?', params.presetId); if (p) ajustes = JSON.parse(p.params); }
      const cube = S.loadCube(ajustes.lutId);
      if (!isIdentityColor({ ...ajustes, lut: cube })) {
        const cubeFile = path.join(work, 'cor.cube');
        await fsp.writeFile(cubeFile, cubeToText(buildComposite({ ...ajustes, lut: cube }, 33)));
        filters.unshift(`lut3d=file='${cubeFile.replace(/'/g, "'\\''").replace(/:/g, '\\:')}'`);
      }
      // camadas (moldura + marca d'água) prontas num PNG do tamanho da saída
      const layers = [];
      let inset;
      if (params.moldura) { const f = await frameLayer(outW, outH, pickFrame(S.frameFor(ev), outW, outH)); if (f) { ({ inset } = f); delete f.inset; layers.push(f); } }
      if (params.marca) layers.push(...await watermarkLayers(outW, outH, S.watermarkFor(ev), S.eventCtx(ev), inset));
      const args = ['-hide_banner', '-y'];
      if (params.inicio) args.push('-ss', String(Number(params.inicio)));
      if (params.fim) args.push('-to', String(Number(params.fim)));
      args.push(...SO_MP4, '-i', video.path);
      let fc = `[0:v]${filters.join(',')}[v0]`; let last = 'v0';
      if (layers.length) {
        const overlay = path.join(work, 'camadas.png');
        await sharp({ create: { width: outW, height: outH, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite(layers).png().toFile(overlay);
        args.push('-i', overlay);
        fc += `;[v0][1:v]overlay=0:0[v1]`; last = 'v1';
      }
      const out = path.join(work, `${path.parse(video.name).name}${params.vertical ? '_9x16' : ''}.mp4`);
      args.push('-filter_complex', fc, '-map', `[${last}]`);
      if (info.hasAudio) args.push('-map', '0:a?', '-c:a', 'aac', '-b:a', '192k');
      args.push('-c:v', 'libx264', '-crf', String(params.crf ?? 17), '-preset', 'medium', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out);
      await runFfmpeg(ffmpeg, args);
      dbq.run("UPDATE video_versions SET status = 'pronta', path = ?, error = NULL WHERE id = ?", out, vv.id);
    } catch (e) {
      dbq.run("UPDATE video_versions SET status = 'erro', error = ? WHERE id = ?", String(e.message).slice(0, 1000), vv.id);
      throw e;
    }
  });

  V.safeName = safeName;
  return V;
}
