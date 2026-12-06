// Fila de envio com retomada: usada na importação do cartão e reaproveitável pelo app da câmera.
// - concorrência configurável, nova tentativa com espera crescente em falha de rede ou 5xx
// - antes de começar, pergunta ao servidor quais nomes já chegaram e pula esses
// - o servidor é idempotente por (evento, name), então reenviar nunca duplica
export class FilaEnvio {
  constructor({ base = '', eventId, token = null, concorrencia = 2, onChange = () => {} }) {
    Object.assign(this, { base, eventId, token, concorrencia, onChange });
    this.itens = []; this.ativos = 0; this.pausado = false;
  }
  headers(extra = {}) { return this.token ? { Authorization: `Bearer ${this.token}`, ...extra } : extra; }
  async adicionar(files, campos = () => ({})) {
    const novos = [...files].filter((f) => /\.jpe?g$/i.test(f.name) && !this.itens.some((i) => i.nome === f.name));
    const nomes = novos.map((f) => f.name);
    let existentes = new Set();
    try {
      const r = await fetch(`${this.base}/api/events/${this.eventId}/photos/exists`, { method: 'POST', credentials: 'include', headers: this.headers({ 'Content-Type': 'application/json' }), body: JSON.stringify({ names: nomes, sizes: novos.map((f) => f.size) }) });
      if (r.ok) existentes = new Set((await r.json()).existentes);
    } catch { /* sem rede: tenta tudo */ }
    for (const f of novos) this.itens.push({ nome: f.name, file: f, campos: campos(f), estado: existentes.has(f.name) ? 'ja-estava' : 'fila', tentativas: 0, progresso: 0, erro: '' });
    this.onChange(this); this.bombear();
  }
  pausar() { this.pausado = true; this.onChange(this); }
  retomar() { this.pausado = false; for (const i of this.itens) if (i.estado === 'erro') { i.estado = 'fila'; i.tentativas = 0; } this.onChange(this); this.bombear(); }
  resumo() {
    const c = { total: this.itens.length, enviadas: 0, fila: 0, enviando: 0, erro: 0, bytes: 0, bytesTotal: 0 };
    for (const i of this.itens) {
      c.bytesTotal += i.file.size;
      if (i.estado === 'ok' || i.estado === 'duplicada' || i.estado === 'ja-estava') { c.enviadas++; c.bytes += i.file.size; }
      else if (i.estado === 'enviando') { c.enviando++; c.bytes += i.file.size * i.progresso; }
      else if (i.estado === 'erro') c.erro++; else c.fila++;
    }
    return c;
  }
  bombear() {
    while (!this.pausado && this.ativos < this.concorrencia) {
      const it = this.itens.find((i) => i.estado === 'fila' && (!i.esperaAte || i.esperaAte <= Date.now()));
      if (!it) {
        const prox = this.itens.filter((i) => i.estado === 'fila' && i.esperaAte).map((i) => i.esperaAte).sort()[0];
        if (prox && !this.timer) this.timer = setTimeout(() => { this.timer = null; this.bombear(); }, prox - Date.now() + 50);
        break;
      }
      this.enviar(it);
    }
  }
  enviar(it) {
    this.ativos++; it.estado = 'enviando'; it.progresso = 0; this.onChange(this);
    const fd = new FormData();
    fd.append('file', it.file, it.nome); fd.append('name', it.nome);
    for (const [k, v] of Object.entries(it.campos)) if (v !== undefined && v !== null) fd.append(k, String(v));
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${this.base}/api/events/${this.eventId}/photos`);
    xhr.withCredentials = true;
    if (this.token) xhr.setRequestHeader('Authorization', `Bearer ${this.token}`);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) { it.progresso = e.loaded / e.total; this.onChange(this); } };
    const fim = (ok, erro, definitivo) => {
      this.ativos--;
      if (ok) it.estado = ok;
      else {
        it.tentativas++; it.erro = erro;
        if (definitivo || it.tentativas >= 6) it.estado = 'erro';
        else { it.estado = 'fila'; it.esperaAte = Date.now() + Math.min(60000, 1000 * 2 ** it.tentativas); }
      }
      this.onChange(this); this.bombear();
    };
    xhr.onload = () => {
      let body = {}; try { body = JSON.parse(xhr.responseText); } catch { /* */ }
      if (xhr.status === 201) fim('ok');
      else if (xhr.status === 200) fim('duplicada');
      else fim(null, body.error || `HTTP ${xhr.status}`, xhr.status >= 400 && xhr.status < 500 && xhr.status !== 408 && xhr.status !== 429);
    };
    xhr.onerror = () => fim(null, 'sem conexão');
    xhr.ontimeout = () => fim(null, 'tempo esgotado');
    xhr.send(fd);
  }
}
