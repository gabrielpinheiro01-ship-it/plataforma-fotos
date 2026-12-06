// Busca por rosto. Interface:
//   analyze(buffer) -> [{ embedding: [...], olhosFechados?: bool }, ...] (um por rosto; o principal primeiro)
//   embed(buffer)   -> [[...vetor], ...]
// "http" também pode devolver olhos_fechados por rosto; o "fake" não detecta olhos.
// A comparação (similaridade de cosseno) é feita aqui na plataforma.
// "http": POST da imagem para FACE_API_URL; espera { faces: [{ embedding: [...] }] }.
// "fake": NÃO reconhece rostos; gera um vetor de aparência da imagem inteira (8x8 em tons de cinza) só para testar o fluxo.
import sharp from 'sharp';

export function cosine(a, b) {
  let d = 0, na = 0, nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) { d += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  return na && nb ? d / Math.sqrt(na * nb) : 0;
}

export function createFaces(cfg) {
  if (cfg.provider === 'http') {
    if (!cfg.apiUrl) throw new Error('FACE_PROVIDER=http exige FACE_API_URL');
    return {
      name: 'http', limiar: 0.6,
      async embed(buffer) { return (await this.analyze(buffer)).map((f) => f.embedding); },
      async analyze(buffer) {
        const small = await sharp(buffer).rotate().resize({ width: 1600, height: 1600, fit: 'inside' }).jpeg({ quality: 88 }).toBuffer();
        const fd = new FormData(); fd.append('image', new Blob([small], { type: 'image/jpeg' }), 'foto.jpg');
        const r = await fetch(cfg.apiUrl, { method: 'POST', headers: cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}, body: fd });
        if (!r.ok) throw new Error(`serviço de rostos respondeu ${r.status}`);
        const j = await r.json();
        return (j.faces || []).map((f) => ({ embedding: f.embedding, olhosFechados: f.olhos_fechados ?? f.eyes_closed ?? null }));
      },
    };
  }
  return {
    name: 'fake', limiar: 0.995,
    async analyze(buffer) { return (await this.embed(buffer)).map((embedding) => ({ embedding, olhosFechados: null })); },
    async embed(buffer) {
      const { data } = await sharp(buffer).rotate().resize(8, 8, { fit: 'fill' }).grayscale().raw().toBuffer({ resolveWithObject: true });
      const v = Array.from(data, (x) => x / 255); const m = v.reduce((a, b) => a + b, 0) / v.length;
      return [v.map((x) => x - m + 1e-6)];
    },
  };
}
