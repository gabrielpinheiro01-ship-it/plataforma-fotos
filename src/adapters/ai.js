// Edição por IA. Interface:
//   name, quote(n, instrucao) -> { porFotoCentavos, moeda }
//   edit(buffer, { instrucao }) -> Buffer (JPEG)
// "fake": não chama ninguém, faz um auto-ajuste local (normalize) só para testar o fluxo.
// "http": genérico; POST multipart (image + instrucao) para AI_API_URL com Bearer AI_API_KEY e espera um JPEG/PNG de volta.
import sharp from 'sharp';

export function createAiProvider(cfg) {
  if (cfg.provider === 'http') {
    if (!cfg.apiUrl) throw new Error('AI_PROVIDER=http exige AI_API_URL');
    return {
      name: 'http',
      quote: () => ({ porFotoCentavos: cfg.costPerPhotoCents, moeda: cfg.currency }),
      async edit(buffer, { instrucao = '' } = {}) {
        const fd = new FormData();
        fd.append('image', new Blob([buffer], { type: 'image/jpeg' }), 'foto.jpg');
        fd.append('instrucao', instrucao);
        const r = await fetch(cfg.apiUrl, { method: 'POST', headers: cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}, body: fd });
        if (!r.ok) throw new Error(`provedor de IA respondeu ${r.status}`);
        const out = Buffer.from(await r.arrayBuffer());
        return sharp(out).jpeg({ quality: 96, chromaSubsampling: '4:4:4' }).toBuffer();
      },
    };
  }
  return {
    name: 'fake',
    quote: () => ({ porFotoCentavos: cfg.costPerPhotoCents || 0, moeda: cfg.currency || 'BRL' }),
    async edit(buffer) {
      return sharp(buffer).rotate().normalise({ lower: 1, upper: 99 }).jpeg({ quality: 96, chromaSubsampling: '4:4:4' }).toBuffer();
    },
  };
}
