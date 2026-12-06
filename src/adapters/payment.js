// Pagamento. Interface:
//   createCheckout(order, { baseUrl, slug }) -> { url, ref }
//   parseWebhook(req) -> { ref|orderId, pago: boolean } | null
// "fake": página de teste dentro da própria plataforma com um botão "simular pagamento aprovado".
// Um provedor real (Mercado Pago, Stripe, Pagar.me...) entra aqui quando você escolher — ver DEPLOY.md.
import crypto from 'node:crypto';

export function createPayment(cfg) {
  if (cfg.provider === 'http') {
    if (!cfg.apiUrl) throw new Error('PAYMENT_PROVIDER=http exige PAYMENT_API_URL');
    return {
      name: 'http',
      async createCheckout(order, { baseUrl, slug }) {
        const r = await fetch(cfg.apiUrl, {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
          body: JSON.stringify({ referencia: order.token, valor_centavos: order.total_centavos, descricao: `Fotos do evento ${slug}`, retorno: `${baseUrl}/g/${slug}/compra/${order.token}` }),
        });
        if (!r.ok) throw new Error(`pagamento respondeu ${r.status}`);
        const j = await r.json();
        return { url: j.url, ref: j.id };
      },
      parseWebhook(req) {
        const sig = req.get('x-assinatura') || '';
        const expected = crypto.createHmac('sha256', cfg.webhookSecret).update(req.rawBody || '').digest('hex');
        if (!cfg.webhookSecret || sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
        return { ref: req.body?.id, pago: req.body?.status === 'pago' };
      },
    };
  }
  return {
    name: 'fake',
    async createCheckout(order, { slug }) { return { url: `/g/${slug}/pagamento-teste/${order.token}`, ref: `fake-${order.id}` }; },
    parseWebhook() { return null; },
  };
}
