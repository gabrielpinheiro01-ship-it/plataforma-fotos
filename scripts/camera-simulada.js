// Câmera simulada: envia JPEGs sintéticos pela mesma API que o app da câmera usa.
// Serve para testar o recebimento sem câmera, sem iPhone e sem VPS.
//
// Uso (com a plataforma rodando em outro terminal):
//   1. No painel (/painel → Aparelhos) gere um token.
//   2. node scripts/camera-simulada.js --token ilce_xxx [--url http://localhost:3000] [--evento 1] [--fotos 10] [--intervalo 2]
//
// Sem --evento, usa o primeiro evento ativo de GET /api/events.
import sharp from 'sharp';

function args() {
  const a = process.argv.slice(2);
  const o = { url: process.env.BASE_URL || 'http://localhost:3000', token: process.env.CAMERA_TOKEN || '', evento: null, fotos: 10, intervalo: 2 };
  for (let i = 0; i < a.length; i += 2) {
    const k = a[i].replace(/^--/, ''); const v = a[i + 1];
    if (k === 'url') o.url = v.replace(/\/$/, '');
    else if (k === 'token') o.token = v;
    else if (k === 'evento') o.evento = Number(v);
    else if (k === 'fotos') o.fotos = Number(v);
    else if (k === 'intervalo') o.intervalo = Number(v);
  }
  return o;
}

const o = args();
if (!o.token) { console.error('Falta o token: gere um no painel (Aparelhos) e passe --token ilce_...'); process.exit(1); }
const auth = { Authorization: `Bearer ${o.token}` };

const ping = await fetch(`${o.url}/api/ping`, { headers: auth });
if (!ping.ok) { console.error(`Token recusado (${ping.status}). Confira o token e o endereço ${o.url}.`); process.exit(1); }

let eventId = o.evento;
if (!eventId) {
  const evs = await (await fetch(`${o.url}/api/events`, { headers: auth })).json();
  if (!evs.length) { console.error('Nenhum evento ativo. Crie um no painel ou rode npm run seed.'); process.exit(1); }
  eventId = evs[0].id;
  console.log(`Evento: ${evs[0].nome} (id ${eventId})`);
}

const dia = new Date().toISOString().slice(0, 10);
for (let i = 1; i <= o.fotos; i++) {
  const cor = `hsl(${(i * 47) % 360}, 60%, 55%)`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="3000" height="2000">
    <rect width="3000" height="2000" fill="${cor}"/>
    <text x="1500" y="1100" font-size="400" text-anchor="middle" fill="#fff" font-family="sans-serif">${i}</text></svg>`;
  const jpeg = await sharp(Buffer.from(svg)).jpeg({ quality: 95 }).toBuffer();
  const name = `${dia}_simulada_${String(i).padStart(4, '0')}.jpg`;
  const fd = new FormData();
  fd.append('file', new Blob([jpeg], { type: 'image/jpeg' }), name);
  fd.append('name', name);
  fd.append('cameraFile', `DSC${String(i).padStart(5, '0')}.JPG`);
  fd.append('takenAt', String(Date.now()));
  fd.append('highlight', i % 5 === 0 ? 'true' : 'false');
  const r = await fetch(`${o.url}/api/events/${eventId}/photos`, { method: 'POST', headers: auth, body: fd });
  console.log(`${name} → ${r.status} ${JSON.stringify(await r.json())}`);
  if (i < o.fotos && o.intervalo > 0) await new Promise((ok) => setTimeout(ok, o.intervalo * 1000));
}
