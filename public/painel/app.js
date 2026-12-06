// Painel do fotógrafo (sem framework).
import { FilaEnvio } from '/js/fila-envio.js';

const $app = document.getElementById('app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const h = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
const fmtData = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || ''); return m ? `${m[3]}/${m[2]}/${m[1]}` : ''; };
const reais = (c) => (c / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const TIPOS = { corrida: 'Corrida', casamento: 'Casamento', outro: 'Outro' };
const POSICOES = { northwest: 'Sup. esquerda', north: 'Topo', northeast: 'Sup. direita', west: 'Esquerda', center: 'Centro', east: 'Direita', southwest: 'Inf. esquerda', south: 'Embaixo', southeast: 'Inf. direita' };

function toast(msg, erro = false) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.className = `toast${erro ? ' erro' : ''}`; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, erro ? 5000 : 2500);
}

async function api(method, url, body) {
  const opt = { method, headers: {}, credentials: 'same-origin' };
  if (body instanceof FormData) opt.body = body;
  else if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  const r = await fetch(`/admin/api${url}`, opt);
  if (r.status === 401) { renderLogin(); throw new Error('login'); }
  const ct = r.headers.get('content-type') || '';
  const data = ct.includes('json') ? await r.json() : await r.blob();
  if (!r.ok) { toast(data.error || `Erro ${r.status}`, true); throw new Error(data.error); }
  return data;
}

// ---------------- login ----------------
function renderLogin() {
  document.querySelector('.top nav').style.visibility = 'hidden';
  $app.innerHTML = '';
  const f = h(`<form class="card login"><h1>Entrar</h1><p class="muted small">Senha do painel (ADMIN_PASSWORD no .env).</p>
    <label>Senha</label><input type="password" name="senha" autocomplete="current-password" autofocus>
    <p><button class="pri" style="width:100%">Entrar</button></p></form>`);
  f.onsubmit = async (e) => {
    e.preventDefault();
    const r = await fetch('/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ senha: f.senha.value }) });
    if (r.ok) { document.querySelector('.top nav').style.visibility = ''; pollStatus(); route(); } else toast('Senha incorreta', true);
  };
  $app.append(f);
}

// ---------------- fila (status) ----------------
async function pollStatus() {
  try {
    const s = await fetch('/admin/api/status').then((r) => (r.ok ? r.json() : null));
    const el = document.getElementById('fila');
    if (s) { el.textContent = s.fila ? `processando ${s.fila}` : (s.erros.length ? `${s.erros.length} erro(s)` : 'em dia'); el.className = `fila${s.fila ? ' ativa' : ''}`; window.__status = s; }
  } catch { /* offline */ }
  setTimeout(pollStatus, 4000);
}

// ---------------- rotas ----------------
let cleanup = null;
async function route() {
  if (cleanup) { cleanup(); cleanup = null; }
  const hash = location.hash || '#/';
  document.querySelectorAll('.top nav a').forEach((a) => a.classList.toggle('on', a.getAttribute('href') === hash || (hash.startsWith('#/evento') && a.getAttribute('href') === '#/')));
  const m = /^#\/evento\/(\d+)(?:\/(\w+))?/.exec(hash);
  try {
    if (m) return await viewEvento(Number(m[1]), m[2] || 'galeria');
    if (hash === '#/aparelhos') return await viewAparelhos();
    if (hash === '#/ajustes') return await viewAjustes();
    return await viewEventos();
  } catch (e) { if (e.message !== 'login') console.error(e); }
}
window.addEventListener('hashchange', route);

// ---------------- eventos ----------------
async function viewEventos() {
  const evs = await api('GET', '/events');
  $app.innerHTML = '';
  const novo = h(`<form class="card"><h2>Novo evento</h2><div class="form-grid">
    <div><label>Nome</label><input name="nome" required placeholder="Corrida da Lagoa"></div>
    <div><label>Tipo</label><select name="tipo"><option value="corrida">Corrida</option><option value="casamento">Casamento</option><option value="outro">Outro</option></select></div>
    <div><label>Data</label><input name="data" type="date" required value="${new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10)}"></div>
    <div><label>Local</label><input name="local" placeholder="Belo Horizonte"></div></div>
    <p><button class="pri">Criar evento</button> <span class="tiny">O app da câmera passa a listar o evento em GET /api/events.</span></p></form>`);
  novo.onsubmit = async (e) => {
    e.preventDefault();
    const ev = await api('POST', '/events', Object.fromEntries(new FormData(novo)));
    location.hash = `#/evento/${ev.id}`;
  };
  const lista = h('<div class="ev-list"></div>');
  for (const ev of evs) {
    lista.append(h(`<a class="ev${ev.ativo ? '' : ' inativo'}" href="#/evento/${ev.id}">
      <div class="tipo">${TIPOS[ev.tipo]}${ev.ativo ? '' : ' · encerrado'}</div>
      <h2 style="margin:2px 0">${esc(ev.nome)}</h2>
      <div class="muted small">${fmtData(ev.data)}${ev.local ? ` · ${esc(ev.local)}` : ''}</div>
      <div class="nums"><span><b>${ev.fotos}</b> fotos</span><span><b>${ev.destaques}</b> destaques</span><span><b>${ev.favoritas}</b> favoritas</span>${ev.videos ? `<span><b>${ev.videos}</b> vídeos</span>` : ''}</div></a>`));
  }
  $app.append(h('<h1 style="margin-bottom:14px">Eventos</h1>'), evs.length ? lista : h('<div class="vazio">Nenhum evento ainda. Crie o primeiro abaixo.</div>'), h('<div style="height:16px"></div>'), novo);
}

// ---------------- evento ----------------
const ABAS = [['galeria', 'Galeria'], ['pessoas', 'Pessoas'], ['edicao', 'Edição'], ['triagem', 'Triagem'], ['marca', 'Moldura e marca'], ['entrega', 'Entrega'], ['importar', 'Importar'], ['videos', 'Vídeos'], ['dados', 'Dados']];
async function viewEvento(id, aba) {
  const ev = await api('GET', `/events/${id}`);
  $app.innerHTML = '';
  $app.append(h(`<div><div class="tiny" style="text-transform:uppercase;letter-spacing:.06em;color:var(--ac)">${TIPOS[ev.tipo]}${ev.ativo ? '' : ' · encerrado'}</div>
    <h1>${esc(ev.nome)}</h1><div class="muted small">${fmtData(ev.data)}${ev.local ? ` · ${esc(ev.local)}` : ''} · ${ev.fotos} fotos</div></div>`));
  const tabs = h('<nav class="tabs"></nav>');
  for (const [k, n] of ABAS) tabs.append(h(`<a href="#/evento/${id}/${k}" class="${k === aba ? 'on' : ''}">${n}</a>`));
  const body = h('<div></div>');
  $app.append(tabs, body);
  const fn = { galeria: abaGaleria, pessoas: abaPessoas, edicao: abaEdicao, triagem: abaTriagem, marca: abaMarca, entrega: abaEntrega, importar: abaImportar, videos: abaVideos, dados: abaDados }[aba] || abaGaleria;
  await fn(ev, body);
}

// ---- Galeria e seleção ----
const FILTROS = [['', 'Todas'], ['destaques', 'Destaques'], ['favoritas', 'Favoritas'], ['sem_avaliacao', 'Sem avaliação'], ['rejeitadas', 'Rejeitadas'], ['amostras', 'Amostras'], ['editadas', 'Editadas'], ['horizontais', 'Horizontais'], ['verticais', 'Verticais'], ['espera', 'Em espera'], ['auto_rejeitadas', 'Tiradas pelas regras'], ['sem_numero', 'Sem número']];
const MOTIVOS = { desfocada: 'Desfocada', olhos: 'Olhos fechados', limite: 'Passou do limite da pessoa', bloqueada: 'Pessoa que não quer ser fotografada' };
async function abaGaleria(ev, body) {
  const st = { filtro: sessionStorage.getItem(`filtro${ev.id}`) || '', peito: sessionStorage.getItem(`peito${ev.id}`) || '', fotos: [], sel: new Set(), presets: [] };
  const urlFotos = () => `/events/${ev.id}/photos?filtro=${st.filtro}${st.peito ? `&peito=${encodeURIComponent(st.peito)}` : ''}`;
  const filtros = h('<div class="filtros"></div>');
  const grid = h('<div class="grid"></div>');
  const info = h('<div class="row" style="margin-top:10px"><span class="muted small grow" id="contagem"></span></div>');
  const extra = h(`<div class="row"><button class="chip" data-a="todas">Selecionar todas</button>
    <button class="chip" data-a="ocr" title="Lê números de peito (OCR)">Ler peitos</button>
    <button class="chip" data-a="rostos" title="Indexa rostos para busca por selfie">Indexar rostos</button>
    <a class="chip btn" href="/painel/ao-vivo.html?evento=${ev.id}" target="_blank" title="Mostra cada foto nova em tela cheia (segundo monitor ou TV)">Tela ao vivo</a>
    <button class="chip" data-a="atalhos" title="Atalhos de teclado">⌨</button></div>`);
  info.append(extra);
  body.append(filtros, info, grid);
  for (const [k, n] of FILTROS) {
    const b = h(`<button class="chip${st.filtro === k ? ' on' : ''}">${n}</button>`);
    b.onclick = () => { st.filtro = k; sessionStorage.setItem(`filtro${ev.id}`, k); filtros.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c === b)); st.sel.clear(); carregar(); };
    filtros.append(b);
  }
  if (st.peito) {
    const c = h(`<button class="chip on" title="Tirar o filtro do número">Peito ${esc(st.peito)} ✕</button>`);
    c.onclick = () => { st.peito = ''; sessionStorage.removeItem(`peito${ev.id}`); c.remove(); st.sel.clear(); carregar(); };
    filtros.prepend(c);
  }
  extra.onclick = async (e) => {
    const a = e.target.dataset.a; if (!a) return;
    if (a === 'todas') { if (st.sel.size === st.fotos.length) st.sel.clear(); else st.fotos.forEach((p) => st.sel.add(p.id)); desenhar(); }
    if (a === 'ocr') { const r = await api('POST', `/events/${ev.id}/ocr`, {}); toast(`Lendo peitos de ${r.fotos} fotos (${r.provedor})`); }
    if (a === 'rostos') { const r = await api('POST', `/events/${ev.id}/rostos`, {}); toast(`Indexando ${r.fotos} fotos (${r.provedor})`); }
    if (a === 'atalhos') alert('Galeria: setas movem · Enter abre · F favorita · X rejeita · U tira a marcação · D destaque · S amostra · Espaço seleciona · ⌘A seleciona todas · Esc limpa a seleção\nFoto aberta: ← → · F · X · S · 1–5 estrelas · 0 tira as estrelas · Esc fecha');
  };
  const barra = h('<div class="barra-sel" hidden></div>');
  document.body.append(barra);

  st.presets = await api('GET', '/presets');
  async function carregar() {
    st.fotos = await api('GET', urlFotos());
    desenhar();
  }
  const thumbUrl = (p) => `/admin/api/photos/${p.id}/arquivo/miniatura?v=${p.v}`;
  function card(p) {
    const el = h(`<div class="ft${p.rejected ? ' rej' : ''}${st.sel.has(p.id) ? ' sel' : ''}" data-id="${p.id}" tabindex="0">
      <img loading="lazy" src="${thumbUrl(p)}" alt="">
      <span class="chk">✓</span>
      <span class="badges">${p.highlight ? '<span class="badge hl" title="Destaque (C1)">D</span>' : ''}${p.favorite ? '<span class="badge fav">★</span>' : ''}${p.sample ? '<span class="badge am" title="Amostra">A</span>' : ''}${p.edited ? '<span class="badge ed" title="Editada">E</span>' : ''}${p.rating ? `<span class="badge">${p.rating}★</span>` : ''}${p.orientacao === 'vertical' ? '<span class="badge" title="Vertical (sensor)">▯</span>' : ''}${p.espera ? '<span class="badge esp" title="Em espera: aprove o lote na aba Edição">⏸</span>' : ''}${p.motivo ? `<span class="badge mot" title="${esc(MOTIVOS[p.motivo] || p.motivo)} (regra automática)">${{ desfocada: '≈', olhos: '◡', limite: '#', bloqueada: '⦸' }[p.motivo] || '!'}</span>` : ''}</span>
      <span class="nome">${esc(p.name)}</span>
      <div class="acoes"><button class="f${p.favorite ? ' on' : ''}" title="Favoritar (F)">★</button><button class="x${p.rejected ? ' on' : ''}" title="Rejeitar (X)">✕</button></div></div>`);
    return el;
  }
  function desenhar() {
    grid.replaceChildren(...st.fotos.map(card));
    if (st.cur >= 0 && st.fotos[st.cur]) grid.querySelector(`[data-id="${st.fotos[st.cur].id}"]`)?.classList.add('cur');
    if (!st.fotos.length) grid.append(h(`<div class="vazio" style="grid-column:1/-1">${st.filtro ? 'Nenhuma foto neste filtro.' : 'Nenhuma foto ainda. Envie pelo app da câmera ou pela aba Importar.'}</div>`));
    body.querySelector('#contagem').textContent = `${st.fotos.length} foto(s)${st.peito ? ` com o número ${st.peito}` : ''}`;
    desenharBarra();
  }
  function desenharBarra() {
    grid.querySelectorAll('.ft').forEach((el) => el.classList.toggle('sel', st.sel.has(Number(el.dataset.id))));
    barra.hidden = st.sel.size === 0;
    if (!st.sel.size) return;
    barra.innerHTML = `<span class="n">${st.sel.size}</span>
      <button data-a="favoritar">★ Favoritar</button><button data-a="rejeitar">✕ Rejeitar</button>
      <button data-a="amostra">Amostra</button>
      <select data-a="preset" style="width:auto"><option value="">Aplicar predefinição…</option>${st.presets.map((p) => `<option value="${p.id}">${esc(p.nome)}</option>`).join('')}</select>
      <button data-a="variacoes" title="Correção, enquadrada na pessoa, P&B e vertical 9:16">Variações</button><button data-a="recortes">Recortes 4:5 · 9:16 · 1:1</button><button data-a="ia">IA…</button>
      <button data-a="zip">ZIP</button><button data-a="limpar">Limpar</button>`;
  }
  barra.onclick = async (e) => {
    const a = e.target.dataset.a; if (!a || a === 'preset') return;
    const ids = [...st.sel];
    if (['favoritar', 'rejeitar', 'amostra'].includes(a)) { await api('POST', `/events/${ev.id}/selecao`, { ids, acao: a }); toast(`${ids.length} foto(s) atualizadas`); await carregar(); }
    if (a === 'variacoes') { const r = await api('POST', `/events/${ev.id}/variacoes`, { ids }); toast(`Gerando variações de ${r.fotos} foto(s)`); }
    if (a === 'recortes') { const r = await api('POST', `/events/${ev.id}/recortes`, { ids }); toast(`${r.tarefas} recortes na fila`); }
    if (a === 'zip') location.href = `/admin/api/events/${ev.id}/zip?ids=${ids.join(',')}&tipo=entrega`;
    if (a === 'limpar') { st.sel.clear(); desenharBarra(); }
    if (a === 'ia') {
      const instrucao = prompt('Instrução para a IA (ex.: "clarear a pele, remover manchas")', '') ?? null;
      if (instrucao === null) return;
      const q = await api('POST', '/ia/orcamento', { ids, instrucao });
      if (confirm(`Edição por IA (${q.provedor}): ${q.fotos} foto(s) × ${reais(q.porFotoCentavos)} = ${reais(q.totalCentavos)}.\nConfirmar?`)) {
        const r = await api('POST', '/ia/executar', { quoteId: q.quoteId }); toast(`${r.enfileiradas} foto(s) na fila da IA`);
      }
    }
  };
  barra.onchange = async (e) => {
    if (e.target.dataset.a !== 'preset' || !e.target.value) return;
    const pr = st.presets.find((p) => p.id === Number(e.target.value));
    if (confirm(`Aplicar "${pr.nome}" em ${st.sel.size} foto(s)? Cada uma ganha uma versão nova; o original fica intacto.`)) {
      const r = await api('POST', `/events/${ev.id}/aplicar`, { presetId: pr.id, ids: [...st.sel] }); toast(`Aplicando em ${r.fotos} foto(s)`);
      setTimeout(carregar, 1500);
    }
    e.target.value = '';
  };
  async function marcar(p, campo, valor) {
    const np = await api('PATCH', `/photos/${p.id}`, { [campo]: valor });
    Object.assign(p, np);
    const old = grid.querySelector(`[data-id="${p.id}"]`); if (old) { const c = card(p); if (old.classList.contains('cur')) c.classList.add('cur'); old.replaceWith(c); }
    return p;
  }
  grid.onclick = (e) => {
    const el = e.target.closest('.ft'); if (!el) return;
    const p = st.fotos.find((x) => x.id === Number(el.dataset.id));
    if (e.target.closest('.f')) return marcar(p, 'favorite', !p.favorite);
    if (e.target.closest('.x')) return marcar(p, 'rejected', !p.rejected);
    if (e.target.closest('.chk') || e.shiftKey || e.metaKey || st.sel.size) { st.sel.has(p.id) ? st.sel.delete(p.id) : st.sel.add(p.id); return desenharBarra(); }
    abrirVisor(st.fotos.indexOf(p));
  };

  function abrirVisor(i) {
    let p = st.fotos[i];
    const lb = h(`<div class="lb"><header><b class="grow nome"></b><span class="tiny dim"></span><button data-a="fechar">Fechar</button></header>
      <div class="img"><img alt=""></div><footer></footer></div>`);
    document.body.append(lb);
    async function mostrar() {
      p = st.fotos[i];
      lb.querySelector('.nome').textContent = p.name;
      lb.querySelector('.dim').textContent = `${p.width || '?'}×${p.height || '?'} · ${(p.size / 1e6).toFixed(1)} MB${p.nitidez !== null && p.nitidez !== undefined ? ` · nitidez ${p.nitidez}` : ''}${p.peito.length ? ` · peito ${p.peito.join(', ')}` : ''}${p.motivo ? ` · tirada pela regra: ${MOTIVOS[p.motivo] || p.motivo}` : ''}${p.espera ? ' · em espera' : ''}`;
      lb.querySelector('img').src = `/admin/api/photos/${p.id}/arquivo/previa?v=${p.v}`;
      lb.querySelector('footer').innerHTML = `<button data-a="ant">←</button>
        <button data-a="fav" class="f${p.favorite ? ' on' : ''}">★ Favorita</button><button data-a="rej" class="x${p.rejected ? ' on' : ''}">✕ Rejeitar</button>
        <span class="stars">${[1, 2, 3, 4, 5].map((n) => `<button data-a="r${n}" class="${p.rating >= n ? 'on' : ''}">★</button>`).join('')}</span>
        <button data-a="amostra">${p.sample ? 'Tirar amostra' : 'Amostra'}</button><button data-a="peito">Peito…</button>
        <button data-a="versoes">Versões</button><a class="btn" href="/admin/api/photos/${p.id}/arquivo/original?baixar=1">Original</a>
        <button data-a="prox">→</button>`;
    }
    const acao = async (a) => {
      if (a === 'fechar') return fechar();
      if (a === 'ant') { i = (i - 1 + st.fotos.length) % st.fotos.length; return mostrar(); }
      if (a === 'prox') { i = (i + 1) % st.fotos.length; return mostrar(); }
      if (a === 'fav') await marcar(p, 'favorite', !p.favorite);
      if (a === 'rej') await marcar(p, 'rejected', !p.rejected);
      if (a === 'amostra') await marcar(p, 'sample', !p.sample);
      if (/^r\d$/.test(a)) { const n = Number(a[1]); await marcar(p, 'rating', p.rating === n ? 0 : n); }
      if (a === 'peito') {
        const v = prompt('Números de peito nesta foto (separados por vírgula)', p.peito.join(', '));
        if (v !== null) { const r = await api('PUT', `/photos/${p.id}/peito`, { numeros: v }); p.peito = r.numeros; }
      }
      if (a === 'versoes') return versoes(p);
      mostrar();
    };
    lb.onclick = (e) => { const a = e.target.closest('[data-a]')?.dataset.a; if (a) acao(a); };
    const tecla = (e) => {
      if (e.target.tagName === 'INPUT') return;
      const k = e.key.toLowerCase();
      const map = { escape: 'fechar', arrowleft: 'ant', arrowright: 'prox', f: 'fav', x: 'rej', s: 'amostra', 1: 'r1', 2: 'r2', 3: 'r3', 4: 'r4', 5: 'r5' };
      if (k === '0') { marcar(p, 'rating', 0).then(mostrar); return; }
      if (map[k]) { e.preventDefault(); acao(map[k]); }
    };
    let x0 = null;
    lb.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
    lb.addEventListener('touchend', (e) => { if (x0 === null) return; const dx = e.changedTouches[0].clientX - x0; if (Math.abs(dx) > 60) acao(dx > 0 ? 'ant' : 'prox'); x0 = null; });
    document.addEventListener('keydown', tecla);
    function fechar() { document.removeEventListener('keydown', tecla); lb.remove(); }
    mostrar();
  }

  async function versoes(p) {
    const d = await api('GET', `/photos/${p.id}`);
    const nomes = { edicao: 'Edição', ia: 'IA', recorte_4x5: 'Recorte 4:5', recorte_9x16: 'Recorte 9:16', recorte_1x1: 'Recorte 1:1',
      var_correcao: 'Variação: correção de cor e ângulo', var_pessoa: 'Variação: enquadrada na pessoa', var_pb: 'Variação: P&B clássico', var_vertical: 'Variação: vertical 9:16 (redes)' };
    const lst = d.versoes.filter((v) => nomes[v.kind]);
    const box = h(`<div class="lb" style="grid-template-rows:auto 1fr"><header><b class="grow">Versões de ${esc(p.name)}</b><button data-a="fechar">Fechar</button></header>
      <div style="overflow:auto;padding:16px"><p class="muted small">O original nunca é alterado. Cada edição, recorte ou resultado de IA é uma versão nova.</p>
      <ul class="vers">
      <li><b>Original</b> ${d.versoes.some((v) => v.atual) ? `<button data-v="0">Usar original</button>` : '(atual)'} <a href="/admin/api/photos/${p.id}/arquivo/original?baixar=1">baixar</a></li>
      ${lst.map((v) => `<li><b>${nomes[v.kind]}</b> #${v.id} · ${v.width || '?'}×${v.height || '?'} · ${v.status} · <span class="tiny">${new Date(v.created_at.replace(' ', 'T') + 'Z').toLocaleString('pt-BR')} ${esc(Object.entries(v.params).filter(([k]) => !['recorte'].includes(k)).map(([k, x]) => `${k}=${typeof x === 'object' ? JSON.stringify(x) : x}`).join(' '))}</span>
        ${v.kind === 'edicao' ? (v.atual ? ' <b>(atual)</b>' : ` <button data-v="${v.id}">Usar esta</button>`) : /^(var_|recorte_)/.test(v.kind) ? ` <button data-u="${v.id}">Usar como edição</button> <a href="/admin/api/photos/${p.id}/arquivo/${v.id}" target="_blank">ver</a>` : ''} <a href="/admin/api/photos/${p.id}/arquivo/${v.id}?baixar=1">baixar</a></li>`).join('')}
      </ul></div></div>`);
    box.onclick = async (e) => {
      if (e.target.dataset.a === 'fechar') return box.remove();
      if (e.target.dataset.u) { await api('POST', `/photos/${p.id}/usar-versao`, { versionId: Number(e.target.dataset.u) }); toast('Variação virou a edição atual'); box.remove(); carregar(); return; }
      if (e.target.dataset.v !== undefined) { await api('POST', `/photos/${p.id}/reverter`, { versionId: Number(e.target.dataset.v) || null }); toast('Versão atual trocada'); box.remove(); carregar(); }
    };
    document.body.append(box);
  }

  // Atalhos na grade (com a foto aberta, os atalhos do visor valem).
  st.cur = -1;
  const cols = () => getComputedStyle(grid).gridTemplateColumns.split(' ').length || 1;
  const mover = (i) => {
    if (!st.fotos.length) return;
    st.cur = Math.max(0, Math.min(st.fotos.length - 1, i));
    grid.querySelectorAll('.ft.cur').forEach((x) => x.classList.remove('cur'));
    const el = grid.querySelector(`[data-id="${st.fotos[st.cur].id}"]`);
    if (el) { el.classList.add('cur'); el.scrollIntoView({ block: 'nearest' }); }
  };
  const teclaGrade = async (e) => {
    if (document.querySelector('.lb') || /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
    const k = e.key.toLowerCase();
    if ((e.metaKey || e.ctrlKey) && k === 'a') { e.preventDefault(); st.fotos.forEach((p) => st.sel.add(p.id)); return desenharBarra(); }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const nav = { arrowright: 1, arrowleft: -1, arrowdown: cols(), arrowup: -cols() }[k];
    if (nav) { e.preventDefault(); return mover(st.cur < 0 ? 0 : st.cur + nav); }
    if (k === 'escape') { st.sel.clear(); return desenharBarra(); }
    const p = st.fotos[st.cur]; if (!p) return;
    if (k === 'enter') { e.preventDefault(); return abrirVisor(st.cur); }
    if (k === ' ') { e.preventDefault(); st.sel.has(p.id) ? st.sel.delete(p.id) : st.sel.add(p.id); return desenharBarra(); }
    const campo = { f: ['favorite', !p.favorite], p: ['favorite', !p.favorite], x: ['rejected', !p.rejected], d: ['highlight', !p.highlight], s: ['sample', !p.sample] }[k];
    if (campo) { e.preventDefault(); await marcar(p, ...campo); mover(st.cur); return; }
    if (k === 'u') { e.preventDefault(); if (p.favorite) await marcar(p, 'favorite', false); if (p.rejected) await marcar(p, 'rejected', false); mover(st.cur); }
  };
  document.addEventListener('keydown', teclaGrade);
  grid.addEventListener('focusin', (e) => { const el = e.target.closest('.ft'); if (el) { const i = st.fotos.findIndex((x) => x.id === Number(el.dataset.id)); if (i >= 0 && i !== st.cur) mover(i); } });

  await carregar();
  const t = setInterval(async () => {
    if (document.querySelector('.lb')) return;
    const novas = await api('GET', urlFotos()).catch(() => null);
    if (novas && (novas.length !== st.fotos.length || novas.some((n, k) => n.v !== st.fotos[k]?.v))) { st.fotos = novas; desenhar(); }
  }, 6000);
  cleanup = () => { clearInterval(t); barra.remove(); document.removeEventListener('keydown', teclaGrade); };
}

// ---- Edição: predefinições, LUT, prévia ao vivo ----
const SLIDERS = [['angulo', 'Ângulo', -15, 15, 0.1, '°'], ['exposicao', 'Exposição', -3, 3, 0.05, ' EV'], ['temperatura', 'Temperatura', -100, 100, 1, ''], ['contraste', 'Contraste', -100, 100, 1, ''], ['saturacao', 'Saturação', -100, 100, 1, ''], ['realces', 'Realces', -100, 100, 1, ''], ['sombras', 'Sombras', -100, 100, 1, ''], ['brancos', 'Brancos', -100, 100, 1, ''], ['pretos', 'Pretos', -100, 100, 1, ''], ['nitidez', 'Nitidez', 0, 100, 1, ''], ['vinheta', 'Vinheta', 0, 100, 1, ''], ['lutIntensidade', 'Força da LUT', 0, 100, 1, '%']];
async function abaEdicao(ev, body) {
  const [presets, luts, fotos] = await Promise.all([api('GET', '/presets'), api('GET', '/luts'), api('GET', `/events/${ev.id}/photos?filtro=nao_rejeitadas`)]);
  const espera = ev.fluxo.espera ? await api('GET', `/events/${ev.id}/photos?filtro=espera&ordem=recebida`) : [];
  for (const f of espera) if (!fotos.some((x) => x.id === f.id)) fotos.unshift(f);
  const st = { params: { lutIntensidade: 100 }, photoId: espera[0]?.id || fotos.find((f) => f.highlight)?.id || fotos[0]?.id };
  const painel = h(`<div class="card"><h2>Ajustes</h2>
    <label>Partir de uma predefinição</label><div class="row"><select name="preset" class="grow"><option value="">—</option>${presets.map((p) => `<option value="${p.id}">${esc(p.nome)}</option>`).join('')}</select>
      <label class="btn" style="margin:0" title="Predefinições do Lightroom (.xmp); pode escolher várias">Importar .xmp<input type="file" accept=".xmp" multiple hidden name="xmp"></label></div>
    <div id="sl"></div>
    <label>LUT (.cube)</label><div class="row"><select name="lut" class="grow"><option value="">Nenhuma</option>${luts.map((l) => `<option value="${l.id}">${esc(l.nome)} (${l.size}³)</option>`).join('')}</select>
      <label class="btn" style="margin:0">Enviar .cube<input type="file" accept=".cube" hidden name="cube"></label></div>
    <label>Recorte</label><select name="recorte"><option value="">Sem recorte</option>${['4:5', '1:1', '9:16', '3:2', '16:9'].map((r) => `<option>${r}</option>`).join('')}</select>
    <label class="inline" style="margin-top:8px"><input type="checkbox" name="atencao"> Recorte centrado no assunto (automático)</label>
    <label class="inline"><input type="checkbox" name="moldura"> Moldura também na versão final</label>
    <h3>Salvar e aplicar</h3>
    <div class="row"><input name="nome" placeholder="Nome da predefinição" class="grow"><button data-a="salvar">Salvar</button></div>
    <div class="row" style="margin-top:10px"><select name="alvo" class="grow"><option value="favoritas">Aplicar nas favoritas</option><option value="nao_rejeitadas">Aplicar em todas não rejeitadas</option><option value="destaques">Aplicar nos destaques</option><option value="">Aplicar em todas</option></select>
    <button class="pri" data-a="aplicar">Aplicar em lote</button></div>
    <h3>Fluxo de chegada</h3>
    <select name="fluxoModo"><option value="manual" ${ev.fluxo.modo === 'manual' ? 'selected' : ''}>Manual: as fotos chegam sem ajuste</option>
      <option value="auto" ${ev.fluxo.modo === 'auto' ? 'selected' : ''}>Automático: cada foto nova sai com os ajustes do fluxo</option>
      <option value="aprovar" ${ev.fluxo.modo === 'aprovar' ? 'selected' : ''}>Aprovar o lote: as fotos esperam até eu aprovar a primeira</option></select>
    <div class="row" style="margin-top:8px"><span class="tiny grow">Ajustes do fluxo: ${esc(Object.entries(ev.fluxo.params).map(([k, v]) => `${k} ${typeof v === 'object' ? v.proporcao || '' : v}`).join(' · ') || 'nenhum')}</span><button data-a="fluxoUsar">Usar os ajustes ao lado</button></div>
    <div class="row" ${ev.fluxo.modo === 'aprovar' ? '' : 'hidden'} id="pausa"><label class="grow" style="margin:6px 0">Travar de novo depois de (min) sem fotos — 0 = nunca</label><input name="pausaMin" type="number" min="0" max="1440" value="${ev.fluxo.pausaMin}" style="width:90px"></div>
    <div class="lote" ${ev.fluxo.espera ? '' : 'hidden'}><b>${ev.fluxo.espera} foto(s) em espera.</b> A prévia mostra a primeira delas. Ajuste e aprove: o ajuste vale para todas as fotos em espera e para as próximas.
      <div class="row" style="margin-top:8px"><button class="pri" data-a="aprovar">Aprovar e liberar o lote</button></div></div>
    <p class="tiny">${ev.fluxo.modo === 'aprovar' ? (ev.fluxo.liberado ? 'Lote liberado: as fotos novas saem com o ajuste do fluxo.' : 'Lote travado: as próximas fotos esperam a sua aprovação (o cliente não vê fotos em espera).') : ''}</p>
    <h3>Variações automáticas</h3>
    <p class="tiny">Até 4 versões por foto: correção de cor e ângulo; enquadrada na pessoa; P&B clássico; e, se a foto for horizontal, um vertical 9:16 para redes.</p>
    <label class="inline"><input type="checkbox" name="variacoesAuto" ${ev.variacoesAuto ? 'checked' : ''}> Gerar ao receber cada foto</label>
    <div class="row" style="margin-top:8px"><button data-a="variacoes">Gerar nas favoritas</button><button data-a="variacoesTodas">Gerar em todas não rejeitadas</button></div>
    <p class="tiny">Cada foto ganha uma versão nova em resolução total (JPEG ${'≥'}96, 4:4:4) com EXIF/IPTC. O original fica intacto.</p></div>`);
  const sl = painel.querySelector('#sl');
  for (const [k, n, min, max, step, suf] of SLIDERS) {
    sl.append(h(`<div class="slider"><span>${n}</span><input type="range" name="${k}" min="${min}" max="${max}" step="${step}" value="${k === 'lutIntensidade' ? 100 : 0}"><output>${k === 'lutIntensidade' ? 100 : 0}${suf}</output></div>`));
  }
  const prev = h(`<div><div class="preview-box"><img alt="Prévia"></div>
    <div class="row" style="margin-top:8px"><span class="tiny grow">Prévia em ${fotos.length ? 'foto do evento' : '—'}: </span>
    <select name="foto" style="width:auto;max-width:60%">${fotos.slice(0, 300).map((f) => `<option value="${f.id}" ${f.id === st.photoId ? 'selected' : ''}>${esc(f.name)}${f.highlight ? ' (destaque)' : ''}</option>`).join('')}</select>
    <label class="inline small"><input type="checkbox" name="comparar"> Antes</label></div></div>`);
  body.append(h('<div class="editor"></div>'));
  body.firstElementChild.append(painel, prev);
  if (!fotos.length) prev.querySelector('.preview-box').innerHTML = '<div class="vazio">Envie fotos para ver a prévia.</div>';

  const ler = () => {
    const p = {};
    for (const [k] of SLIDERS) { const v = Number(painel.querySelector(`[name=${k}]`).value); if (v || k === 'lutIntensidade') p[k] = v; }
    const lut = painel.querySelector('[name=lut]').value; if (lut) p.lutId = Number(lut); else delete p.lutIntensidade;
    const rc = painel.querySelector('[name=recorte]').value;
    if (rc) p.recorte = { proporcao: rc, modo: painel.querySelector('[name=atencao]').checked ? 'atencao' : 'centro' };
    if (painel.querySelector('[name=moldura]').checked) p.moldura = true;
    return p;
  };
  const escrever = (p) => {
    for (const [k, , , , , suf] of SLIDERS) { const el = painel.querySelector(`[name=${k}]`); el.value = p[k] ?? (k === 'lutIntensidade' ? 100 : 0); el.nextElementSibling.textContent = el.value + suf; }
    painel.querySelector('[name=lut]').value = p.lutId || '';
    painel.querySelector('[name=recorte]').value = p.recorte?.proporcao || '';
    painel.querySelector('[name=atencao]').checked = p.recorte?.modo === 'atencao';
    painel.querySelector('[name=moldura]').checked = !!p.moldura;
  };
  let tmr, url;
  const atualizar = () => {
    clearTimeout(tmr);
    tmr = setTimeout(async () => {
      if (!st.photoId) return;
      const img = prev.querySelector('img'); img.classList.add('carregando');
      const params = prev.querySelector('[name=comparar]').checked ? {} : ler();
      const blob = await api('POST', `/photos/${st.photoId}/previa-ajustes`, { params, tamanho: 1400 });
      if (url) URL.revokeObjectURL(url);
      url = URL.createObjectURL(blob); img.src = url; img.classList.remove('carregando');
    }, 250);
  };
  painel.addEventListener('input', (e) => { if (e.target.type === 'range') { const s = SLIDERS.find((x) => x[0] === e.target.name); e.target.nextElementSibling.textContent = e.target.value + s[5]; } atualizar(); });
  painel.addEventListener('change', async (e) => {
    if (e.target.name === 'fluxoModo') { await api('PATCH', `/events/${ev.id}`, { fluxo: { modo: e.target.value } }); toast('Fluxo de chegada atualizado'); route(); return; }
    if (e.target.name === 'pausaMin') { await api('PATCH', `/events/${ev.id}`, { fluxo: { pausaMin: Number(e.target.value) } }); toast('Pausa salva'); return; }
    if (e.target.name === 'xmp' && e.target.files.length) {
      const fd = new FormData(); for (const f of e.target.files) fd.append('files', f);
      const r = await api('POST', '/presets/xmp', fd);
      const sel = painel.querySelector('[name=preset]');
      for (const c of r.criadas) { presets.push(c); sel.append(h(`<option value="${c.id}">${esc(c.nome)}</option>`)); }
      const ult = r.criadas[r.criadas.length - 1];
      if (ult) { sel.value = ult.id; escrever(ult.params); painel.querySelector('[name=nome]').value = ult.nome; atualizar(); }
      const fora = [...new Set(r.criadas.flatMap((c) => c.ignorados))];
      toast(`${r.criadas.length} predefinição(ões) importada(s)${r.erros.length ? `, ${r.erros.length} com erro` : ''}${fora.length ? `. Sem equivalente aqui: ${fora.join(', ')}` : ''}`, !!r.erros.length);
      e.target.value = ''; return;
    }
    if (e.target.name === 'variacoesAuto') { await api('PATCH', `/events/${ev.id}`, { variacoesAuto: e.target.checked }); toast(e.target.checked ? 'Variações automáticas ligadas' : 'Variações automáticas desligadas'); return; }
    if (e.target.name === 'preset' && e.target.value) { const p = presets.find((x) => x.id === Number(e.target.value)); escrever(p.params); painel.querySelector('[name=nome]').value = p.nome; atualizar(); }
    if (e.target.name === 'cube' && e.target.files[0]) {
      const fd = new FormData(); fd.append('file', e.target.files[0]);
      const l = await api('POST', '/luts', fd);
      const sel = painel.querySelector('[name=lut]'); sel.append(h(`<option value="${l.id}">${esc(l.nome)} (${l.size}³)</option>`)); sel.value = l.id;
      toast(`LUT "${l.nome}" carregada`); atualizar();
    }
  });
  prev.addEventListener('change', (e) => { if (e.target.name === 'foto') st.photoId = Number(e.target.value); atualizar(); });
  painel.onclick = async (e) => {
    const a = e.target.dataset.a; if (!a) return;
    e.preventDefault();
    if (a === 'salvar') {
      const nome = painel.querySelector('[name=nome]').value.trim(); if (!nome) return toast('Dê um nome à predefinição', true);
      const ex = presets.find((p) => p.nome === nome);
      if (ex) await api('PATCH', `/presets/${ex.id}`, { params: ler() }); else { const r = await api('POST', '/presets', { nome, params: ler() }); presets.push({ id: r.id, nome, params: ler() }); painel.querySelector('[name=preset]').append(h(`<option value="${r.id}">${esc(nome)}</option>`)); }
      toast('Predefinição salva');
    }
    if (a === 'fluxoUsar') { await api('PATCH', `/events/${ev.id}`, { fluxo: { params: ler() } }); toast('Estes ajustes agora são os do fluxo'); route(); return; }
    if (a === 'aprovar') { const r = await api('POST', `/events/${ev.id}/lote/aprovar`, { params: ler() }); toast(`Lote aprovado: ${r.fotos} foto(s) recebendo o ajuste`); route(); return; }
    if (a === 'variacoes' || a === 'variacoesTodas') { const r = await api('POST', `/events/${ev.id}/variacoes`, { filtro: a === 'variacoes' ? 'favoritas' : 'nao_rejeitadas' }); toast(`Gerando variações de ${r.fotos} foto(s)`); return; }
    if (a === 'aplicar') {
      const filtro = painel.querySelector('[name=alvo]').value;
      if (!confirm('Aplicar estes ajustes em lote? Cada foto ganha uma versão nova.')) return;
      const r = await api('POST', `/events/${ev.id}/aplicar`, { params: ler(), filtro: filtro || 'todas' });
      toast(`Aplicando em ${r.fotos} foto(s)`);
    }
  };
  atualizar();
}

// ---- Pessoas (por enquanto, pelo número de peito) ----
async function abaPessoas(ev, body) {
  const d = await api('GET', `/events/${ev.id}/pessoas`);
  const st = { busca: '', ordem: sessionStorage.getItem('pessoasOrdem') || 'numero' };
  const topo = h(`<div class="card"><div class="row"><h2 class="grow" style="margin:0">Pessoas por número de peito</h2>
      <button data-a="ocr" title="Lê os números de peito das fotos (provedor: ${esc(d.ocr)})">Ler peitos</button></div>
    <p class="tiny">Cada número é uma pessoa. Os números vêm da leitura automática (OCR) ou do que você digita no visor (botão "Peito…"). ${d.ocr === 'fake' ? 'O leitor atual é o de teste: ele não lê números de verdade. Em produção use OCR_PROVIDER=tesseract.' : ''}</p>
    <div class="row"><input name="busca" placeholder="Procurar número ou nome" class="grow" style="max-width:280px" inputmode="search">
      <select name="ordem" style="width:auto"><option value="numero">Ordem do número</option><option value="fotos">Mais fotos primeiro</option></select>
      <span class="tiny" id="resumo"></span></div></div>`);
  const grade = h('<div class="pessoas"></div>');
  body.append(topo, grade);
  topo.querySelector('[name=ordem]').value = st.ordem;
  const linkCliente = (n) => `${d.link}?peito=${encodeURIComponent(n)}`;
  const verFotos = (n) => { sessionStorage.setItem(`peito${ev.id}`, n); sessionStorage.setItem(`filtro${ev.id}`, ''); location.hash = `#/evento/${ev.id}/galeria`; };
  function desenhar() {
    const q = st.busca.trim().toLowerCase();
    let lst = d.pessoas.filter((p) => !q || p.numero.includes(q) || p.nome.toLowerCase().includes(q));
    if (st.ordem === 'fotos') lst = [...lst].sort((a, b) => b.fotos - a.fotos);
    topo.querySelector('#resumo').textContent = `${d.pessoas.length} número(s) · ${d.semNumero} foto(s) sem número`;
    grade.replaceChildren(...lst.map((p) => h(`<div class="pessoa${p.bloqueado ? ' bloq' : ''}" data-n="${esc(p.numero)}">
      <div class="capa" data-a="ver">${p.capa ? `<img loading="lazy" src="/admin/api/photos/${p.capa}/arquivo/miniatura" alt="">` : ''}<span class="num">${esc(p.numero)}</span></div>
      <div class="info"><input class="nome" value="${esc(p.nome)}" placeholder="Nome (opcional)" data-a="nome">
        <div class="tiny">${p.fotos} foto(s)${p.favoritas ? ` · ${p.favoritas} favorita(s)` : ''}${p.rejeitadas ? ` · ${p.rejeitadas} rejeitada(s)` : ''}${p.bloqueado ? ' · <b style="color:var(--bad)">não quer ser fotografado</b>' : ''}</div>
        <div class="row acoes-p"><button data-a="ver">Ver fotos</button><a class="btn" href="/admin/api/events/${ev.id}/zip?peito=${encodeURIComponent(p.numero)}&tipo=entrega" title="Fotos não rejeitadas, versão final">ZIP</a>
          <button data-a="link" title="Link da galeria do cliente já filtrado neste número">Link</button>
          <a class="btn" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(`Suas fotos de ${ev.nome}: ${linkCliente(p.numero)}`)}">WhatsApp</a>
          <button data-a="juntar" title="O leitor errou o número? Junte com o certo">Juntar…</button>
          <button data-a="bloq" class="${p.bloqueado ? '' : 'perigo'}">${p.bloqueado ? 'Liberar' : 'Não fotografar'}</button></div></div></div>`)));
    if (!lst.length) grade.append(h(`<div class="vazio" style="grid-column:1/-1">${d.pessoas.length ? 'Nenhum número com essa busca.' : 'Nenhum número de peito ainda. Clique em "Ler peitos" ou digite o número no visor de cada foto.'}</div>`));
    if (d.semNumero && !q) {
      const c = h(`<div class="pessoa sem"><div class="capa" data-a="sem"><span class="num">?</span></div><div class="info"><b>Sem número</b><div class="tiny">${d.semNumero} foto(s) não rejeitada(s) sem número de peito</div>
        <div class="row acoes-p"><button data-a="sem">Ver e marcar</button></div></div></div>`);
      grade.append(c);
    }
  }
  desenhar();
  topo.addEventListener('input', (e) => { if (e.target.name === 'busca') { st.busca = e.target.value; desenhar(); } });
  topo.addEventListener('change', (e) => { if (e.target.name === 'ordem') { st.ordem = e.target.value; sessionStorage.setItem('pessoasOrdem', st.ordem); desenhar(); } });
  topo.onclick = async (e) => { if (e.target.dataset.a === 'ocr') { const r = await api('POST', `/events/${ev.id}/ocr`, {}); toast(`Lendo peitos de ${r.fotos} foto(s) (${r.provedor}); atualize em instantes`); } };
  grade.addEventListener('change', async (e) => {
    if (e.target.dataset.a !== 'nome') return;
    const n = e.target.closest('.pessoa').dataset.n;
    await api('PUT', `/events/${ev.id}/pessoas/${encodeURIComponent(n)}`, { nome: e.target.value });
    d.pessoas.find((p) => p.numero === n).nome = e.target.value; toast(`Nome do ${n} salvo`);
  });
  grade.onclick = async (e) => {
    const a = e.target.closest('[data-a]')?.dataset.a; if (!a || a === 'nome') return;
    if (a === 'sem') { sessionStorage.setItem(`filtro${ev.id}`, 'sem_numero'); sessionStorage.removeItem(`peito${ev.id}`); location.hash = `#/evento/${ev.id}/galeria`; return; }
    const n = e.target.closest('.pessoa').dataset.n; const p = d.pessoas.find((x) => x.numero === n);
    if (a === 'ver') return verFotos(n);
    if (a === 'link') { if (await copiar(linkCliente(n))) toast(`Link do ${n} copiado`); }
    if (a === 'juntar') {
      const para = (prompt(`Juntar as ${p.fotos} foto(s) do número ${n} em qual número?`, '') || '').replace(/\D/g, '');
      if (!para || para === n) return;
      const r = await api('POST', `/events/${ev.id}/pessoas/juntar`, { de: n, para }); toast(`${r.fotos} foto(s) passaram para o ${para}`); route();
    }
    if (a === 'bloq') {
      if (!p.bloqueado && !confirm(`Tirar da galeria todas as fotos com o número ${n}? Elas vão para Rejeitadas e voltam se você liberar.`)) return;
      await api('PUT', `/events/${ev.id}/pessoas/${encodeURIComponent(n)}`, { bloqueado: !p.bloqueado }); toast(p.bloqueado ? `Número ${n} liberado` : `Fotos do ${n} tiradas da galeria`); route();
    }
  };
}

// ---- Triagem automática ----
async function abaTriagem(ev, body) {
  const [bl, pessoas] = await Promise.all([api('GET', `/bloqueados?eventId=${ev.id}`), api('GET', `/events/${ev.id}/triagem/pessoas`)]);
  const t = ev.triagem; const m = ev.motivos;
  const prov = window.__status?.provedores?.rostos || '—';
  const f = h(`<div class="cols">
    <div class="card"><h2>Fotos desfocadas</h2>
      <p class="tiny">Cada foto ganha uma nota de nitidez de 0 a 100 (aparece ao abrir a foto). Abaixo da nota mínima, ela vai para Rejeitadas com o motivo "desfocada". Medida nas partes mais nítidas da foto, então o fundo desfocado não pesa.</p>
      <div class="slider"><span>Nota mínima</span><input type="range" name="nitidezMin" min="0" max="80" step="5" value="${t.nitidezMin}"><output>${t.nitidezMin || 'desligado'}</output></div>
      <p class="tiny">Comece com 30 a 40 e confira o filtro "Tiradas pelas regras" na Galeria. ${m.desfocada ? `<b>${m.desfocada}</b> foto(s) tiradas agora.` : ''}</p>
      <h2 style="margin-top:18px">Olhos fechados</h2>
      <label class="inline"><input type="checkbox" name="olhosFechados" ${t.olhosFechados ? 'checked' : ''}> Rejeitar quando o rosto principal piscou</label>
      <p class="tiny">Precisa de um provedor de rostos que informe olhos fechados (FACE_PROVIDER=http devolvendo <code>olhos_fechados</code>). Provedor atual: <b>${esc(prov)}</b>${prov === 'fake' ? ' — não detecta olhos' : ''}. ${m.olhos ? `<b>${m.olhos}</b> foto(s) tiradas.` : ''}</p></div>
    <div class="card"><h2>Limite de fotos por pessoa</h2>
      <p class="tiny">Agrupa as fotos por rosto. Em cada pessoa, fica com as melhores (favoritas, destaques e as mais nítidas) e manda o resto para Rejeitadas com o motivo "limite". Uma foto com várias pessoas só sai se todas já passaram do limite.</p>
      <div class="row"><input name="limitePessoa" type="number" min="0" max="10000" value="${t.limitePessoa}" style="width:110px"><span class="tiny grow">fotos por pessoa (0 = sem limite)</span></div>
      <p class="tiny">${pessoas.indexadas} foto(s) com rostos indexados${pessoas.pessoas !== null ? ` · ${pessoas.pessoas} pessoa(s) encontrada(s)${pessoas.porPessoa?.length ? ` · mais fotografada: ${pessoas.porPessoa[0]} foto(s)` : ''}` : ''}${m.limite ? ` · <b>${m.limite}</b> foto(s) tiradas pelo limite` : ''}. Com o provedor "fake" os rostos não são reconhecidos de verdade.</p>
      <p><button data-a="reavaliar">Reavaliar o evento agora</button></p></div>
    <div class="card"><h2>Quem não quer ser fotografado</h2>
      <p class="tiny">Cadastre uma foto do rosto (de frente e com boa luz; 2 ou 3 fotos da mesma pessoa reconhecem melhor). Toda foto com essa pessoa vai para Rejeitadas e não aparece para o cliente. Tirar da lista devolve as fotos.</p>
      <div class="row"><input name="blNome" placeholder="Nome (opcional)" class="grow"><label class="inline small"><input type="checkbox" name="blTodos"> Em todos os eventos</label>
        <label class="btn" style="margin:0">Escolher foto do rosto<input type="file" accept="image/jpeg,image/png" capture="user" hidden name="blFoto"></label></div>
      <div class="bl">${bl.map((b) => `<div class="bl-item"><img src="/admin/api/bloqueados/${b.id}/foto" alt=""><span class="grow">${esc(b.nome || 'Sem nome')}<br><span class="tiny">${b.eventId ? 'só neste evento' : 'todos os eventos'}</span></span><button class="perigo" data-del="${b.id}">Tirar</button></div>`).join('') || '<p class="tiny">Ninguém na lista.</p>'}</div>
      ${m.bloqueada ? `<p class="tiny"><b>${m.bloqueada}</b> foto(s) tiradas por esta lista.</p>` : ''}</div>
  </div>`);
  body.append(f);
  const patch = async (triagem, msg) => { await api('PATCH', `/events/${ev.id}`, { triagem }); toast(msg); setTimeout(route, 600); };
  f.addEventListener('input', (e) => { if (e.target.name === 'nitidezMin') e.target.nextElementSibling.textContent = Number(e.target.value) || 'desligado'; });
  f.addEventListener('change', async (e) => {
    const n = e.target.name;
    if (n === 'nitidezMin') await patch({ nitidezMin: Number(e.target.value) }, 'Nota mínima salva; reavaliando as fotos');
    if (n === 'olhosFechados') await patch({ olhosFechados: e.target.checked }, e.target.checked ? 'Olhos fechados: ligado' : 'Olhos fechados: desligado');
    if (n === 'limitePessoa') await patch({ limitePessoa: Number(e.target.value) }, 'Limite salvo; reavaliando');
    if (n === 'blFoto' && e.target.files[0]) {
      const fd = new FormData(); fd.append('file', e.target.files[0]); fd.append('nome', f.querySelector('[name=blNome]').value);
      if (!f.querySelector('[name=blTodos]').checked) fd.append('eventId', ev.id);
      await api('POST', '/bloqueados', fd); toast('Pessoa incluída; conferindo as fotos'); setTimeout(route, 800);
    }
  });
  f.onclick = async (e) => {
    if (e.target.dataset.del && confirm('Tirar esta pessoa da lista? As fotos dela voltam.')) { await api('DELETE', `/bloqueados/${e.target.dataset.del}`); toast('Pessoa tirada da lista'); setTimeout(route, 800); }
    if (e.target.dataset.a === 'reavaliar') { const r = await api('POST', `/events/${ev.id}/triagem/reavaliar`, {}); toast(`Reavaliado${r.indexando ? `; indexando rostos de ${r.indexando} foto(s)` : ''}`); setTimeout(route, 800); }
  };
}

// ---- Moldura e marca d'água ----
async function abaMarca(ev, body) {
  const [frames, pats] = await Promise.all([api('GET', `/frames?eventId=${ev.id}`), api('GET', `/events/${ev.id}/patrocinadores`)]);
  const m = ev.marca;
  const f = h(`<div class="editor"><div>
    <div class="card"><h2>Moldura</h2>
      <p class="tiny">Uma para fotos horizontais e outra para verticais. A orientação vem do sensor da câmera (EXIF), e cada foto, recorte ou vídeo usa a moldura da sua orientação.</p>
      <div class="form-grid"><div><label>Horizontal</label><select name="frameId"><option value="">Nenhuma</option>${frames.filter((x) => x.orientacao !== 'vertical').map((x) => `<option value="${x.id}" ${x.id === ev.frameId ? 'selected' : ''}>${esc(x.nome)}${x.patrocinador ? ` · ${esc(x.patrocinador)}` : ''}</option>`).join('')}</select></div>
      <div><label>Vertical</label><select name="frameVerticalId"><option value="">Nenhuma</option>${frames.filter((x) => x.orientacao !== 'horizontal').map((x) => `<option value="${x.id}" ${x.id === ev.frameVerticalId ? 'selected' : ''}>${esc(x.nome)}${x.patrocinador ? ` · ${esc(x.patrocinador)}` : ''}</option>`).join('')}</select></div></div>
      <h3>Gerar modelos (horizontal + vertical)</h3>
      <div class="form-grid"><div><label>Estilo</label><select name="testilo"><option value="faixa">Faixa embaixo</option><option value="borda">Borda fina com etiqueta</option><option value="cantos">Selo no canto</option><option value="patrocinadores" ${pats.length ? 'selected' : ''}>Faixa com logos dos patrocinadores</option></select></div>
      <div><label>Patrocinador</label><input name="tpat" placeholder="opcional"></div>
      <div><label>Cor</label><input name="tcor" type="color" value="#111111"></div><div><label>Cor do texto</label><input name="tcortx" type="color" value="#ffffff"></div></div>
      <label class="inline" style="margin-top:8px"><input type="checkbox" name="tlogo"> Incluir o logo do evento</label>
      <label style="margin-top:10px">Logos dos patrocinadores (PNG com fundo transparente, até 8)</label>
      <div class="row logos-pat">${pats.map((n) => `<span class="logo-pat"><img src="/admin/api/events/${ev.id}/patrocinadores/${n}" alt=""><button data-a="sempat" data-n="${n}" title="Remover este logo" aria-label="Remover este logo">✕</button></span>`).join('')}
        ${pats.length < 8 ? `<label class="btn" style="margin:0">Adicionar logos<input type="file" name="patlogos" accept="image/png" multiple hidden></label>` : ''}</div>
      <p class="tiny">Escolha o estilo "Faixa com logos dos patrocinadores" e toque em Gerar e usar: os logos ficam lado a lado numa faixa embaixo, na horizontal e na vertical.</p>
      <p class="row"><button data-a="modelos" class="pri">Gerar e usar</button><a class="btn" href="/admin/api/molduras-modelo/guia/horizontal.png">Guia horizontal</a><a class="btn" href="/admin/api/molduras-modelo/guia/vertical.png">Guia vertical</a></p>
      <p class="tiny">Os guias têm o tamanho exato (6000×3376 e 3376×6000) para você desenhar a moldura no Canva ou no Photoshop e enviar abaixo.</p>
      <h3>Enviar moldura própria</h3>
      <div class="form-grid"><div><label>Nome</label><input name="fnome"></div><div><label>Patrocinador</label><input name="fpat"></div>
      <div><label>Orientação</label><select name="forient"><option value="">Pelo tamanho do PNG</option><option value="horizontal">Horizontal</option><option value="vertical">Vertical</option></select></div>
      <div><label>Modo</label><select name="fmodo"><option value="cobrir">Cobrir a foto</option><option value="canto">Selo no canto</option></select></div>
      <div><label>Tamanho do selo</label><input name="fesc" type="number" step="0.05" min="0.05" max="1" value="0.25"></div>
      <div><label>Posição do selo</label><select name="fpos">${Object.entries(POSICOES).map(([k, v]) => `<option value="${k}" ${k === 'southeast' ? 'selected' : ''}>${v}</option>`).join('')}</select></div></div>
      <p><label class="btn" style="display:inline-flex">Escolher PNG e enviar<input type="file" name="fpng" accept="image/png" hidden></label></p></div>
    <div class="card"><h2>Marca d'água</h2><p class="tiny">Só nas prévias e amostras. A entrega em resolução total sai sem marca.</p>
      <label>Texto</label><input name="texto" value="${esc(m.texto)}"><div class="tiny">Use {evento}, {data}, {local}, {fotografo}, {instagram}, {site}</div>
      <div class="form-grid"><div><label>Posição</label><select name="posicao">${Object.entries(POSICOES).map(([k, v]) => `<option value="${k}" ${k === m.posicao ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
      <div><label>Modo</label><select name="modo"><option value="canto" ${m.modo !== 'repetir' ? 'selected' : ''}>Num canto</option><option value="repetir" ${m.modo === 'repetir' ? 'selected' : ''}>Repetida na foto</option></select></div></div>
      <div class="slider"><span>Opacidade</span><input type="range" name="opacidade" min="0" max="100" value="${m.opacidade}"><output>${m.opacidade}%</output></div>
      <div class="slider"><span>Tamanho</span><input type="range" name="escala" min="0.3" max="4" step="0.1" value="${m.escala}"><output>${m.escala}×</output></div>
      <label>Logo (PNG)</label><div class="row"><label class="btn" style="margin:0">${m.logo ? 'Trocar logo' : 'Enviar logo'}<input type="file" name="logo" accept="image/png" hidden></label>${m.logo ? '<button data-a="semlogo" class="perigo">Remover logo</button>' : ''}</div>
      <p><button class="pri" data-a="salvar">Salvar marca d'água</button></p></div>
  </div><div class="previas"><div class="preview-box"><img alt="Prévia horizontal" data-o="horizontal"></div><div class="preview-box" style="margin-top:10px"><img alt="Prévia vertical" data-o="vertical" style="max-height:60vh"></div><p class="tiny">Prévias horizontal e vertical com a moldura e a marca atuais. As prévias e amostras do evento são refeitas quando você salva.</p></div></div>`);
  body.append(f);
  const recarregar = () => { f.querySelectorAll('.preview-box img').forEach((img) => { img.src = `/admin/api/events/${ev.id}/previa-marca?orientacao=${img.dataset.o}&t=${Date.now()}`; }); };
  recarregar();
  f.addEventListener('input', (e) => { if (e.target.type === 'range') e.target.nextElementSibling.textContent = e.target.value + (e.target.name === 'escala' ? '×' : '%'); });
  f.addEventListener('change', async (e) => {
    const n = e.target.name;
    if (n === 'frameId' || n === 'frameVerticalId') { await api('PATCH', `/events/${ev.id}`, { [n]: Number(e.target.value) || null }); toast('Moldura do evento atualizada'); recarregar(); }
    if (n === 'fpng' && e.target.files[0]) {
      const fd = new FormData(); fd.append('file', e.target.files[0]);
      fd.append('nome', f.querySelector('[name=fnome]').value || e.target.files[0].name.replace(/\.png$/i, ''));
      fd.append('patrocinador', f.querySelector('[name=fpat]').value); fd.append('modo', f.querySelector('[name=fmodo]').value);
      fd.append('escala', f.querySelector('[name=fesc]').value); fd.append('posicao', f.querySelector('[name=fpos]').value); fd.append('eventId', ev.id);
      fd.append('orientacao', f.querySelector('[name=forient]').value);
      const fr = await api('POST', '/frames', fd);
      await api('PATCH', `/events/${ev.id}`, fr.orientacao === 'vertical' ? { frameVerticalId: fr.id } : { frameId: fr.id });
      toast('Moldura enviada e aplicada ao evento'); route();
    }
    if (n === 'patlogos' && e.target.files.length) {
      const fd = new FormData(); for (const file of e.target.files) fd.append('files', file);
      await api('POST', `/events/${ev.id}/patrocinadores`, fd); toast('Logos enviados'); route();
    }
    if (n === 'logo' && e.target.files[0]) { const fd = new FormData(); fd.append('file', e.target.files[0]); await api('POST', `/events/${ev.id}/logo`, fd); toast('Logo enviado'); route(); }
  });
  f.onclick = async (e) => {
    const a = e.target.dataset.a; if (!a) return;
    if (a === 'semlogo') { await api('DELETE', `/events/${ev.id}/logo`); route(); }
    if (a === 'sempat') { await api('DELETE', `/events/${ev.id}/patrocinadores/${e.target.dataset.n}`); route(); }
    if (a === 'modelos') {
      const v = (k) => f.querySelector(`[name=${k}]`);
      await api('POST', `/events/${ev.id}/molduras-modelo`, { estilo: v('testilo').value, patrocinador: v('tpat').value, cor: v('tcor').value, corTexto: v('tcortx').value, comLogo: v('tlogo').checked });
      toast('Molduras horizontal e vertical criadas'); route();
    }
    if (a === 'salvar') {
      const v = (k) => f.querySelector(`[name=${k}]`).value;
      await api('PATCH', `/events/${ev.id}`, { marca: { texto: v('texto'), posicao: v('posicao'), modo: v('modo'), opacidade: Number(v('opacidade')), escala: Number(v('escala')) } });
      toast("Marca d'água salva; refazendo prévias"); recarregar();
    }
  };
}

// ---- Entrega ----
async function abaEntrega(ev, body) {
  const pedidos = await api('GET', `/events/${ev.id}/pedidos`);
  const link = ev.link;
  const wa = `https://wa.me/?text=${encodeURIComponent(`Fotos de ${ev.nome}: ${link}`)}`;
  const f = h(`<div class="cols">
    <div class="card"><h2>Link da galeria</h2>
      <div class="token mono">${esc(link)}</div>
      <div class="row" style="margin-top:10px"><button data-a="copiar">Copiar</button><a class="btn" target="_blank" href="${esc(link)}">Abrir</a><a class="btn" target="_blank" href="${wa}">WhatsApp</a><button data-a="novolink">Gerar link novo</button></div>
      <label>O que a galeria mostra</label><select name="galeria">
        <option value="nao_rejeitadas" ${ev.galeria === 'nao_rejeitadas' ? 'selected' : ''}>Todas as não rejeitadas</option>
        <option value="favoritas" ${ev.galeria === 'favoritas' ? 'selected' : ''}>Só as favoritas</option>
        <option value="amostras" ${ev.galeria === 'amostras' ? 'selected' : ''}>Só as amostras</option></select>
      <label>Senha da galeria ${ev.temSenha ? '(definida)' : '(aberta)'}</label>
      <div class="row"><input name="senha" type="text" placeholder="${ev.temSenha ? 'Nova senha' : 'Deixe vazio para link aberto'}" class="grow"><button data-a="senha">Salvar</button>${ev.temSenha ? '<button data-a="semsenha">Tirar senha</button>' : ''}</div>
      <label class="inline" style="margin-top:14px"><input type="checkbox" name="entregaCompleta" ${ev.entregaCompleta ? 'checked' : ''}> Liberar download em resolução total, sem marca (entrega ao cliente)</label>
      <p class="tiny">Desligado: a galeria mostra prévias com marca d'água e baixa só as amostras.</p></div>
    <div class="card"><h2>Amostras grátis</h2>
      <p class="muted small">${ev.amostras} foto(s) marcadas como amostra. Saem com moldura e marca d'água, em resolução menor.</p>
      <label>Lado maior da amostra (px)</label><div class="row"><input name="amostraMax" type="number" min="640" max="6000" value="${ev.amostraMax}" class="grow"><button data-a="amostraMax">Salvar</button></div>
      <h3>Baixar em ZIP</h3><div class="row">
        <a class="btn" href="/admin/api/events/${ev.id}/zip?tipo=entrega&filtro=favoritas">Favoritas (final)</a>
        <a class="btn" href="/admin/api/events/${ev.id}/zip?tipo=entrega&filtro=nao_rejeitadas">Não rejeitadas (final)</a>
        <a class="btn" href="/admin/api/events/${ev.id}/zip?tipo=amostra&filtro=amostras">Amostras</a>
        <a class="btn" href="/admin/api/events/${ev.id}/zip?tipo=original&filtro=">Originais</a></div></div>
    <div class="card"><h2>Enviar para fora</h2><p class="tiny">Envia as favoritas na versão final.</p>
      <div class="row"><button data-a="exp" data-d="fotop">Fotop (pasta)</button><button data-a="exp" data-d="drive">Google Drive</button><button data-a="exp" data-d="pasta">Pasta local</button></div>
      <p class="tiny">Fotop: a pasta fica pronta para o uploader deles. Drive: precisa do rclone configurado (veja DEPLOY.md).</p></div>
    <div class="card"><h2>Venda</h2>
      <label>Preço por foto (R$) — vazio desliga a venda</label>
      <div class="row"><input name="preco" type="number" step="0.01" min="0" value="${ev.precoFotoCentavos ? (ev.precoFotoCentavos / 100).toFixed(2) : ''}" class="grow"><button data-a="preco">Salvar</button></div>
      <p class="tiny">Provedor de pagamento: ${esc(window.__status?.provedores?.pagamento || '—')}. Com "fake", o pagamento é simulado (para testes).</p>
      ${pedidos.length ? `<table><tr><th>#</th><th>Fotos</th><th>Total</th><th>Status</th><th>Contato</th></tr>${pedidos.map((p) => `<tr><td>${p.id}</td><td>${JSON.parse(p.photo_ids).length}</td><td>${reais(p.total_centavos)}</td><td>${p.status}</td><td>${esc(p.contato)}</td></tr>`).join('')}</table>` : '<p class="tiny">Nenhum pedido.</p>'}</div>
  </div>`);
  body.append(f);
  const patch = async (b, msg) => { await api('PATCH', `/events/${ev.id}`, b); toast(msg); };
  f.addEventListener('change', async (e) => {
    if (e.target.name === 'galeria') await patch({ galeria: e.target.value }, 'Galeria atualizada');
    if (e.target.name === 'entregaCompleta') await patch({ entregaCompleta: e.target.checked }, e.target.checked ? 'Download completo liberado' : 'Download completo bloqueado');
  });
  f.onclick = async (e) => {
    const a = e.target.dataset.a; if (!a) return;
    const v = (k) => f.querySelector(`[name=${k}]`).value;
    if (a === 'copiar') { if (await copiar(link)) toast('Link copiado'); }
    if (a === 'novolink' && confirm('O link antigo para de funcionar. Continuar?')) { await patch({ novoLink: true }, 'Link novo gerado'); route(); }
    if (a === 'senha') { await patch({ senha: v('senha') }, v('senha') ? 'Senha definida' : 'Galeria aberta'); route(); }
    if (a === 'semsenha') { await patch({ senha: '' }, 'Senha removida'); route(); }
    if (a === 'amostraMax') await patch({ amostraMax: Number(v('amostraMax')) }, 'Tamanho salvo');
    if (a === 'preco') await patch({ precoFotoCentavos: v('preco') ? Math.round(Number(v('preco')) * 100) : null }, 'Preço salvo');
    if (a === 'exp') { const r = await api('POST', `/events/${ev.id}/exportar`, { destino: e.target.dataset.d }); toast(`Enviando ${r.fotos} foto(s)`); }
  };
}

// ---- Importar do cartão (USB-C) ----
let filaImport = null;
async function abaImportar(ev, body) {
  const f = h(`<div class="card"><h2>Importar do cartão</h2>
    <p class="muted small">No iPhone 15: ligue a câmera pelo USB-C (Armazenamento em massa), toque em "Escolher fotos", vá em Arquivos → cartão → DCIM e selecione tudo. Só JPEG. Fotos que já chegaram são puladas.</p>
    <div class="row"><label class="btn pri" style="margin:0">Escolher fotos<input type="file" multiple accept="image/jpeg,.jpg,.jpeg" hidden name="arquivos"></label>
      <label class="inline small"><input type="checkbox" name="destaque"> Marcar como destaque</label>
      <span class="grow"></span><button data-a="pausar">Pausar</button><button data-a="retomar">Retomar</button></div>
    <div style="margin-top:14px"><div class="progresso"><i></i></div><div class="row small muted" style="margin-top:6px"><span class="resumo grow">Nada na fila.</span></div></div>
    <div class="lista-envio"></div></div>`);
  body.append(f);
  const desenhar = (fila) => {
    const r = fila.resumo();
    f.querySelector('.progresso i').style.width = `${r.bytesTotal ? (100 * r.bytes) / r.bytesTotal : 0}%`;
    f.querySelector('.resumo').textContent = `${r.enviadas} de ${r.total} · ${(r.bytes / 1e6).toFixed(0)} de ${(r.bytesTotal / 1e6).toFixed(0)} MB${r.erro ? ` · ${r.erro} com erro` : ''}${fila.pausado ? ' · pausado' : ''}`;
    const nomes = { fila: 'na fila', enviando: 'enviando', ok: 'enviada', duplicada: 'já estava', 'ja-estava': 'já estava', erro: 'erro' };
    f.querySelector('.lista-envio').innerHTML = fila.itens.slice(-400).reverse().map((i) => `<div><span>${esc(i.nome)}</span><span class="st-${i.estado}">${nomes[i.estado]}${i.estado === 'enviando' ? ` ${Math.round(i.progresso * 100)}%` : ''}${i.erro && i.estado !== 'ok' ? ` (${esc(i.erro)})` : ''}</span></div>`).join('');
  };
  if (!filaImport || filaImport.eventId !== ev.id) filaImport = new FilaEnvio({ eventId: ev.id, concorrencia: 2 });
  filaImport.onChange = desenhar; desenhar(filaImport);
  f.addEventListener('change', (e) => {
    if (e.target.name !== 'arquivos') return;
    const hl = f.querySelector('[name=destaque]').checked;
    filaImport.adicionar(e.target.files, (file) => ({ highlight: hl, cameraFile: (/(\d{4,})/.exec(file.name) || [])[1] || '' }));
    e.target.value = '';
  });
  f.onclick = (e) => { if (e.target.dataset.a === 'pausar') filaImport.pausar(); if (e.target.dataset.a === 'retomar') filaImport.retomar(); };
  const sair = (e) => { if (filaImport.resumo().fila + filaImport.resumo().enviando) { e.preventDefault(); e.returnValue = ''; } };
  window.addEventListener('beforeunload', sair);
  cleanup = () => { window.removeEventListener('beforeunload', sair); filaImport.onChange = () => {}; };
}

// ---- Vídeos ----
async function abaVideos(ev, body) {
  const [vids, presets] = await Promise.all([api('GET', `/events/${ev.id}/videos`), api('GET', '/presets')]);
  const up = h(`<div class="card"><h2>Vídeos</h2><p class="muted small">Envie MP4 da câmera. O original fica intacto; cada versão aplica LUT/predefinição, marca d'água, moldura, corte e formato 9:16.</p>
    <label class="btn" style="display:inline-flex">Enviar vídeo<input type="file" accept="video/mp4,video/quicktime,.mp4,.mov" hidden></label> <span class="tiny st"></span></div>`);
  body.append(up);
  up.querySelector('input').onchange = async (e) => {
    const file = e.target.files[0]; if (!file) return;
    const fd = new FormData(); fd.append('file', file); fd.append('name', file.name);
    up.querySelector('.st').textContent = 'enviando…';
    const r = await fetch(`/api/events/${ev.id}/videos`, { method: 'POST', body: fd, credentials: 'same-origin' });
    up.querySelector('.st').textContent = r.ok ? 'enviado' : `erro ${r.status}`; if (r.ok) route();
  };
  for (const v of vids) {
    const c = h(`<div class="card"><div class="row"><b class="grow">${esc(v.name)}</b><span class="tiny">${(v.size / 1e6).toFixed(0)} MB</span><a class="btn" href="/admin/api/videos/${v.id}/original">Original</a></div>
      <div class="form-grid"><div><label>Cor</label><select name="presetId"><option value="">Sem ajuste</option>${presets.map((p) => `<option value="${p.id}">${esc(p.nome)}</option>`).join('')}</select></div>
      <div><label>Início (s)</label><input name="inicio" type="number" step="0.1" min="0"></div><div><label>Fim (s)</label><input name="fim" type="number" step="0.1" min="0"></div></div>
      <div class="row" style="margin-top:10px"><label class="inline"><input type="checkbox" name="vertical"> 9:16 para redes</label><label class="inline"><input type="checkbox" name="marca" checked> Marca d'água</label><label class="inline"><input type="checkbox" name="moldura"> Moldura</label>
      <span class="grow"></span><button class="pri">Gerar versão</button></div>
      <table style="margin-top:10px">${v.versoes.map((x) => `<tr><td>#${x.id}</td><td class="tiny">${x.params.vertical ? '9:16 ' : ''}${x.params.inicio || x.params.fim ? `${x.params.inicio || 0}–${x.params.fim || 'fim'}s ` : ''}${x.params.marca ? 'marca ' : ''}${x.params.moldura ? 'moldura' : ''}</td><td>${x.status}${x.error ? ` <span class="tiny">${esc(x.error.slice(0, 120))}</span>` : ''}</td><td>${x.status === 'pronta' ? `<a href="/admin/api/videos/versoes/${x.id}/arquivo?baixar=1">baixar</a>` : ''}</td></tr>`).join('')}</table></div>`);
    c.querySelector('button.pri').onclick = async () => {
      const g = (k) => c.querySelector(`[name=${k}]`);
      await api('POST', `/videos/${v.id}/versoes`, { presetId: g('presetId').value || null, inicio: g('inicio').value || null, fim: g('fim').value || null, vertical: g('vertical').checked, marca: g('marca').checked, moldura: g('moldura').checked });
      toast('Versão na fila do FFmpeg'); setTimeout(route, 1200);
    };
    body.append(c);
  }
  if (!vids.length) body.append(h('<div class="vazio">Nenhum vídeo neste evento.</div>'));
  const t = setInterval(() => { if (vids.some((v) => v.versoes.some((x) => ['fila', 'rodando'].includes(x.status)))) route(); }, 5000);
  cleanup = () => clearInterval(t);
}

// ---- Dados do evento ----
async function abaDados(ev, body) {
  const f = h(`<form class="card"><h2>Dados do evento</h2><div class="form-grid">
    <div><label>Nome</label><input name="nome" value="${esc(ev.nome)}"></div>
    <div><label>Tipo</label><select name="tipo">${Object.entries(TIPOS).map(([k, v]) => `<option value="${k}" ${k === ev.tipo ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
    <div><label>Data</label><input name="data" type="date" value="${ev.data}"></div>
    <div><label>Local</label><input name="local" value="${esc(ev.local)}"></div></div>
    <p class="tiny">Nome, data e local vão para o EXIF/IPTC das versões e para a marca d'água.</p>
    <div class="row"><button class="pri">Salvar</button><span class="grow"></span>
    <button type="button" data-a="ativo">${ev.ativo ? 'Encerrar evento' : 'Reabrir evento'}</button>${ev.fotos ? '' : '<button type="button" class="perigo" data-a="apagar">Apagar</button>'}</div></form>`);
  body.append(f);
  f.onsubmit = async (e) => { e.preventDefault(); await api('PATCH', `/events/${ev.id}`, Object.fromEntries(new FormData(f))); toast('Salvo'); route(); };
  f.onclick = async (e) => {
    if (e.target.dataset.a === 'ativo') { await api('PATCH', `/events/${ev.id}`, { ativo: !ev.ativo }); toast(ev.ativo ? 'Evento encerrado: some da lista da câmera' : 'Evento reaberto'); route(); }
    if (e.target.dataset.a === 'apagar' && confirm('Apagar este evento vazio?')) { await api('DELETE', `/events/${ev.id}`); location.hash = '#/'; }
  };
}

// ---------------- aparelhos ----------------
async function viewAparelhos() {
  const devs = await api('GET', '/devices');
  $app.innerHTML = '';
  const c = h(`<div class="card"><h1>Aparelhos</h1><p class="muted small">Cada iPhone (ou outro cliente) usa um token próprio no header <code>Authorization: Bearer …</code>. Revogue se perder o aparelho.</p>
    <div class="row"><input name="nome" placeholder="iPhone 15" class="grow" style="max-width:300px"><button class="pri">Gerar token</button></div><div class="novo"></div>
    <table style="margin-top:14px"><tr><th>Nome</th><th>Final</th><th>Último uso</th><th></th></tr>
    ${devs.map((d) => linhaAparelho(d)).join('')}</table></div>`);
  function linhaAparelho(d) { return `<tr><td>${esc(d.nome)}</td><td class="mono">…${esc(d.token_fim)}</td><td class="tiny">${d.revogado ? 'revogado' : esc(d.last_seen || 'nunca')}</td><td>${d.revogado ? '' : `<button class="perigo" data-id="${d.id}" data-nome="${esc(d.nome)}">Revogar</button>`}</td></tr>`; }
  c.querySelector('button.pri').onclick = async () => {
    const d = await api('POST', '/devices', { nome: c.querySelector('[name=nome]').value || 'iPhone' });
    c.querySelector('.novo').innerHTML = `<p class="small">Token de <b>${esc(d.nome)}</b> — copie agora, ele não aparece de novo:</p><div class="row"><div class="token mono grow">${esc(d.token)}</div><button type="button" data-copiar="${esc(d.token)}">Copiar</button></div>
      <p class="tiny">No app da câmera, use o endereço <code>${esc(location.origin)}</code> e este token.</p>`;
    // o aparelho novo entra no alto da lista, já com o botão Revogar
    c.querySelector('table tr').insertAdjacentHTML('afterend', linhaAparelho({ ...d, token_fim: d.token.slice(-4), last_seen: null }));
    c.querySelector('[name=nome]').value = '';
  };
  c.onclick = async (e) => {
    if (e.target.dataset.copiar) { if (await copiar(e.target.dataset.copiar, 'o token')) toast('Token copiado'); return; }
    if (e.target.dataset.id && confirm(`Revogar o token de ${e.target.dataset.nome}? Esse aparelho para de enviar fotos.`)) { await api('DELETE', `/devices/${e.target.dataset.id}`); viewAparelhos(); } };
  $app.append(c);
}

// ---------------- ajustes ----------------
async function viewAjustes() {
  const [f, presets, luts, frames, status] = await Promise.all([api('GET', '/fotografo'), api('GET', '/presets'), api('GET', '/luts'), api('GET', '/frames'), api('GET', '/status')]);
  $app.innerHTML = '';
  const form = h(`<form class="card"><h1>Ajustes</h1><h2>Fotógrafo</h2><p class="tiny">Vai para o EXIF/IPTC/XMP de todas as versões e pode aparecer na marca d'água.</p><div class="form-grid">
    ${[['nome', 'Nome'], ['email', 'E-mail'], ['telefone', 'Telefone'], ['site', 'Site'], ['instagram', 'Instagram'], ['direitos', 'Direitos autorais']].map(([k, n]) => `<div><label>${n}</label><input name="${k}" value="${esc(f[k])}"${k === 'direitos' ? ' placeholder="© 2026 Seu Nome. Todos os direitos reservados."' : ''}></div>`).join('')}
    </div><p><button class="pri">Salvar</button></p></form>`);
  form.onsubmit = async (e) => { e.preventDefault(); await api('PUT', '/fotografo', Object.fromEntries(new FormData(form))); toast('Dados do fotógrafo salvos'); };
  const lista = (titulo, itens, rota, desc) => {
    const c = h(`<div class="card"><h2>${titulo}</h2>${itens.length ? `<table>${itens.map((i) => `<tr><td>${esc(i.nome)}</td><td class="tiny">${esc(desc(i))}</td><td style="text-align:right"><button class="perigo" data-id="${i.id}">Apagar</button></td></tr>`).join('')}</table>` : '<p class="tiny">Nenhum.</p>'}</div>`);
    c.onclick = async (e) => { if (e.target.dataset.id && confirm('Apagar?')) { await api('DELETE', `/${rota}/${e.target.dataset.id}`); viewAjustes(); } };
    return c;
  };
  const prov = status.provedores;
  const ff = status.ffmpeg || {};
  const ffTxt = ff.ok ? `<p class="small">Vídeos: FFmpeg <b>${esc(ff.versao)}</b> pronto.</p>`
    : `<p class="small aviso-ffmpeg"><b>⚠ Falta o FFmpeg</b> (${esc(ff.caminho || 'ffmpeg')}: ${esc(ff.erro || 'não encontrado')}). Vídeos enviados ficam guardados, mas não são processados (moldura, marca d'água, 9:16). Instale o <code>ffmpeg</code> no servidor ou aponte <code>FFMPEG_PATH</code> no <code>.env</code> e reinicie.</p>`;
  const st = h(`<div class="card"><h2>Sistema</h2>${ffTxt}<p class="small">Provedores: IA <b>${prov.ia}</b> · OCR <b>${prov.ocr}</b> · rostos <b>${prov.rostos}</b> · pagamento <b>${prov.pagamento}</b>. Troque no <code>.env</code>.</p>
    <p class="small">Fila: ${status.fila} tarefa(s). ${status.erros.length ? `Erros recentes:</p><ul class="tiny">${status.erros.map((x) => `<li>#${x.id} ${x.type}: ${esc(x.error)}</li>`).join('')}</ul><button data-a="limpar">Limpar erros</button>` : 'Sem erros.</p>'}</div>`);
  st.onclick = async (e) => { if (e.target.dataset.a === 'limpar') { await api('POST', '/status/limpar-erros', {}); viewAjustes(); } };
  $app.append(form, h('<div class="cols"></div>'));
  $app.lastChild.append(
    lista('Predefinições', presets, 'presets', (p) => Object.entries(p.params).map(([k, v]) => `${k} ${typeof v === 'object' ? v.proporcao || '' : v}`).join(' · ')),
    lista('LUTs', luts, 'luts', (l) => `${l.size}³`),
    lista('Molduras', frames, 'frames', (x) => `${x.patrocinador || ''} ${x.modo === 'canto' ? 'selo' : 'cobrir'}`),
    st,
  );
}

// ---------------- início ----------------
(async () => {
  const me = await fetch('/admin/api/me').then((r) => r.json());
  if (!me.logado) return renderLogin();
  pollStatus();
  route();
})();

// Copia o texto; se o navegador recusar a área de transferência, mostra o texto para copiar à mão.
async function copiar(texto, rotulo = 'o link') {
  try { await navigator.clipboard.writeText(texto); return true; } catch { /* segue para o plano B */ }
  const ta = document.createElement('textarea'); ta.value = texto; ta.style.cssText = 'position:fixed;opacity:0';
  document.body.append(ta); ta.select();
  let ok = false; try { ok = document.execCommand('copy'); } catch { ok = false; }
  ta.remove();
  if (!ok) window.prompt(`Copie ${rotulo}:`, texto);
  return ok;
}
