// Regras do histórico de pendências do cliente (Perfil > Histórico de pendências).
// A partir do documento do portal, diz o que o cliente deve agora, e o que mudou em relação ao que já
// está registrado em portal_pendencias. Só funções puras, sem banco. Usado por portal-pendencias.js.
// Como o registro serve de respaldo jurídico, na dúvida ele favorece o cliente: só há atraso quando
// existe um prazo que ainda não tinha vencido no dia em que a SEA fez o pedido.
const { isoDia, etapaDoCliente } = require('./colaborador-regras');
const { somaUteis, prazoDosLinks } = require('./portal-novo-regras');

const lista = x => (Array.isArray(x) ? x : []);
const tem = x => lista(x).length > 0;
const br = iso => String(iso || '').split('-').reverse().join('/');
const diaDe = t => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(t));
const HORA = 36e5;

const TIPOS = {
  roteiro: 'Aprovar o roteiro', texto: 'Aprovar o texto do post', video: 'Gravar e enviar o vídeo', reels: 'Aprovar o vídeo editado', arte: 'Aprovar a arte do post',
  criativo: 'Gravar e enviar o vídeo do anúncio', projeto: 'Aprovar o projeto do perfil', visual: 'Aprovar o visual do perfil',
  fotos: 'Enviar fotos novas', briefing: 'Enviar os links para a reunião de briefing', outro: 'Outro pedido'
};
const DE_ENVIO = ['video', 'criativo', 'fotos', 'briefing'];

// ---------- o que o cliente deve agora ----------
// { base, tipo, titulo, detalhe, pauta, prazo } de cada pendência; base identifica o pedido.
const QUADROS = [['cal', d => d], ['pf', d => d.pf], ['tf', d => d.tf]];
function tipoDoCartao(k, c) {
  if (c.rasc || c.arq || c.aj) return null;
  if (k === 'tf') return c.l === 'p5' && !tem(c.cl) ? 'criativo' : null;
  const e = etapaDoCliente(c, k === 'pf' ? 'pf' : undefined);
  if (e == null || (c.pr && c.ok2 && e !== 1)) return null;
  if (k === 'pf') return c.l === 'q1' ? 'projeto' : 'visual';
  return { ra: 'roteiro', rg: 'video', re: 'reels' }[c.l] || (e === 2 ? 'arte' : 'texto');
}
// Prazo normal do portal: os dias do mês valem para a pauta do mês seguinte; vídeo editado, até o dia da postagem.
function prazoDoCartao(d, tipo, c) {
  if (tipo === 'projeto') return d.rz?.d?.[0] ? somaUteis(d.rz.d[0], 3) : null;
  if (tipo === 'visual') return d.rz?.d?.[2] ? somaUteis(d.rz.d[2], 2) : null;
  if (!/^\d{4}-\d\d-\d\d$/.test(c.pdt || '')) return null;
  if (tipo === 'reels') return c.pdt;
  const s = lista(d.st)[{ roteiro: 0, texto: 0, video: 1, criativo: 1, arte: 2 }[tipo]], [a, m] = c.pdt.split('-').map(Number);
  return s ? isoDia(a, m - 1, s.f) : null;
}
const linksQueFaltam = d => 9 - ['car', 'ree', 'per'].reduce((n, g) => n + [0, 1, 2].filter(i => d.bl?.[g]?.[i]).length, 0);
function pendenciasDoDocumento(d) {
  const r = [];
  if (!d) return r;
  QUADROS.forEach(([k, q]) => lista(q(d)?.cs).forEach(c => {
    const tipo = tipoDoCartao(k, c);
    if (tipo) r.push({ base: `${k}:${c.id}:${tipo}`, tipo, titulo: String(c.t || '').trim() || 'Conteúdo sem título', detalhe: '', pauta: k !== 'pf' && /^\d{4}-\d\d-\d\d$/.test(c.pdt || '') ? c.pdt : null, prazo: prazoDoCartao(d, tipo, c), cartao: c });
  }));
  if (d.fpr) r.push({ base: `fotos:${+d.fpr.t || d.fpr.d}`, tipo: 'fotos', titulo: 'profissionais ou do dia a dia', detalhe: 'Pedido feito no Banco de fotos', pauta: null, prazo: null, desde: +d.fpr.t || null });
  const n = d.rz?.brf ? linksQueFaltam(d) : 0;
  if (n) r.push({ base: 'briefing', tipo: 'briefing', titulo: 'Links de 3 carrosséis, 3 reels e 3 perfis', detalhe: `Faltam ${n} de 9 links`, pauta: null, prazo: prazoDosLinks(d) ? diaDe(prazoDosLinks(d)) : null });
  return r;
}

// ---------- quando aconteceu ----------
// Ao salvar, a hora é a de agora. Ao conferir depois (quem = null), vale o histórico do próprio cartão.
const ABRIU = /^(Criou|Liberou|Restaurou|Moveu|Aprovou o roteiro|Marcou a alteração|Tirou|Enviou .*(arte|vídeo))/;
function quandoPediu(p, agora, quem) {
  if (quem) return agora;
  if (p.desde) return new Date(p.desde);
  const h = lista(p.cartao?.hi).filter(x => x?.t && ABRIU.test(x.x)).at(-1);
  if (h) return new Date(h.t);
  if (p.cartao?.id > 1e15) return new Date(p.cartao.id / 1000);
  return agora;
}
function cartaoDaBase(d, base) {
  const [k, id] = base.split(':'), q = QUADROS.find(x => x[0] === k);
  return q ? lista(q[1](d)?.cs).find(c => String(c.id) === id) : null;
}
// Por que a pendência saiu da lista: [fim, como]
function comoTerminou(d, r, cliente) {
  if (r.tipo === 'fotos') return cliente || lista(d.fb).some(f => ['pro', 'dia'].includes(f.g) && f.id / 1000 > new Date(r.pedido_em)) ? ['entregue', 'Enviou as fotos'] : ['retirada', 'A equipe cancelou o pedido'];
  if (r.tipo === 'briefing') return linksQueFaltam(d) ? ['retirada', 'A equipe tirou a data da reunião'] : ['entregue', 'Enviou os links'];
  const c = cartaoDaBase(d, r.base);
  if (!c) return ['retirada', 'A equipe excluiu o conteúdo'];
  if (c.arq) return ['retirada', 'A equipe arquivou o conteúdo'];
  if (c.rasc) return ['retirada', 'A equipe voltou o conteúdo para rascunho'];
  if (c.aj) return ['entregue', 'Pediu alteração'];
  if (DE_ENVIO.includes(r.tipo)) return tem(c.cl) ? ['entregue', 'Enviou o material'] : /^(re|ok|p6|p7)$/.test(c.l) ? ['entregue', 'Material recebido fora do portal'] : ['retirada', 'A equipe mudou a etapa do conteúdo'];
  if (c.l === 'po' && !cliente) return ['retirada', 'Publicado sem a aprovação registrada'];
  if (r.tipo === 'texto' && !c.tok && c.l === 'pa') return ['retirada', 'A equipe seguiu sem a aprovação do texto'];
  if (['projeto', 'visual'].includes(r.tipo) && !c.apv && !c.ok2) return ['retirada', 'A equipe mudou a etapa do conteúdo'];
  if (r.tipo === 'reels' && c.l !== 'ok' && c.l !== 'po' && !c.ok2) return ['retirada', 'A equipe mudou a etapa do conteúdo'];
  return ['entregue', cliente ? 'Aprovou' : 'Aprovação registrada pela equipe'];
}
// Primeiro acontecimento do cartão, depois do pedido, que explica o fim da pendência
const FECHOU = { envio: /^Enviou .*arquivos? do cliente/, resposta: /^(Aprovou|Deu a aprovação|Pediu alteração|Marcou como alteração|Moveu|Marcou como postado)/ };
function acontecimento(d, r) {
  const h = lista(cartaoDaBase(d, r.base)?.hi).filter(x => x?.t && new Date(x.t) > new Date(r.pedido_em));
  return h.find(x => FECHOU[DE_ENVIO.includes(r.tipo) ? 'envio' : 'resposta'].test(x.x)) || h.at(-1) || null;
}

// ---------- o que mudou ----------
// linhas = o que já está registrado deste cliente; autor = { nome, cliente } de quem salvou, ou null ao só conferir.
// Devolve { novas: [linha], mudancas: [{ id, versao, campos }] }.
function comparar(linhas, d, agora = new Date(), autor = null) {
  const hoje = diaDe(agora), novas = [], mudancas = [], porBase = new Map(), vistas = new Set();
  linhas.filter(r => r.origem === 'portal').forEach(r => { const a = porBase.get(r.base); if (!a || r.chave.length > a.chave.length || (r.chave.length === a.chave.length && r.chave > a.chave)) porBase.set(r.base, r); });
  const sistema = autor?.nome || 'Sistema';
  const mudar = (r, campos, x, q = sistema, t = agora) => mudancas.push({ id: r.id, versao: r.versao, campos: { ...campos, ...(x ? { eventos: [...lista(r.eventos), { t: new Date(t).toISOString(), q, x }] } : {}) } });

  pendenciasDoDocumento(d).forEach(p => {
    vistas.add(p.base);
    const r = porBase.get(p.base);
    if (r && !r.fim) {
      // o prazo acompanha a data da postagem só enquanto não venceu, e nunca passa a valer para trás
      const campos = {};
      let x = '';
      if (p.titulo !== r.titulo) campos.titulo = p.titulo;
      if (p.detalhe !== r.detalhe) campos.detalhe = p.detalhe;
      if ((p.pauta || null) !== (r.pauta || null)) campos.pauta = p.pauta;
      if (!r.prazo_manual && p.prazo && p.prazo !== r.prazo && p.prazo >= hoje && !(r.prazo && r.prazo < hoje)) {
        Object.assign(campos, { prazo: p.prazo, prazo_padrao: null });
        x = r.prazo ? `Prazo mudou de ${br(r.prazo)} para ${br(p.prazo)}` : `Prazo definido: ${br(p.prazo)}`;
      }
      if (Object.keys(campos).length) mudar(r, campos, x);
      return;
    }
    if (r?.fim_manual) return; // a gestão já resolveu esta pendência
    // desfeito logo em seguida, material retirado pelo cliente ou cartão desarquivado: é o mesmo pedido, não um novo
    if (r && (autor?.cliente || agora - new Date(r.fim_em) < HORA || /arquivou/.test(r.fim_como || ''))) {
      if (!(r.fim_como === 'Pediu alteração' && p.cartao?.pr)) return mudar(r, { fim: null, fim_em: null, fim_como: null, fim_por: null }, 'Voltou a ficar pendente');
    }
    const pedido = quandoPediu(p, agora, autor), vale = p.prazo && p.prazo >= diaDe(pedido), n = r ? +r.chave.split('#')[1] + 1 : 1;
    novas.push({
      base: p.base, rodada: n, origem: 'portal', tipo: p.tipo, titulo: p.titulo, detalhe: p.detalhe, pauta: p.pauta, pedido_em: pedido.toISOString(),
      prazo: vale ? p.prazo : null, prazo_padrao: vale ? null : p.prazo, criado_por: sistema,
      eventos: [{ t: pedido.toISOString(), q: autor && !autor.cliente ? autor.nome : 'Sistema', x: n > 1 ? 'Pedido de novo ao cliente no portal' : 'Pedido ao cliente no portal' }]
    });
  });

  porBase.forEach((r, base) => {
    if (r.fim || vistas.has(base)) return;
    const h = autor ? null : acontecimento(d, r);
    const deQuem = autor || (h ? { nome: h.q, cliente: /\(cliente\)$/.test(h.q || '') } : { nome: 'Sistema', cliente: false });
    const [fim, como] = comoTerminou(d, r, deQuem.cliente), t = h ? new Date(h.t) : agora;
    mudar(r, { fim, fim_em: t.toISOString(), fim_como: como, fim_por: deQuem.nome }, como, deQuem.nome, t);
  });
  return { novas, mudancas };
}

// ---------- como aparece no histórico mensal ----------
// nao: venceu e não veio · atraso: veio depois do prazo · ok: veio no prazo · aberta: ainda no prazo ·
// sem: em aberto, sem prazo válido · semok: veio, sem prazo válido · ret: a SEA retirou antes de vencer · disp: dispensada
function situacao(r, hoje) {
  const dia = r.fim_em && diaDe(r.fim_em);
  if (r.fim === 'dispensada') return 'disp';
  if (r.fim === 'entregue') return !r.prazo ? 'semok' : dia > r.prazo ? 'atraso' : 'ok';
  if (r.fim === 'retirada') return (r.prazo && dia > r.prazo) || r.recusa_em ? 'nao' : 'ret';
  if (r.recusa_em || (r.prazo && hoje > r.prazo)) return 'nao';
  return r.prazo ? 'aberta' : 'sem';
}
const dias = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
function paraTela(r, hoje) {
  const s = situacao(r, hoje), pedido = diaDe(r.pedido_em), fim = r.fim_em && diaDe(r.fim_em);
  return {
    id: r.id, mes: (r.prazo || pedido).slice(0, 7), s, aberta: !r.fim, origem: r.origem, tipo: r.tipo, oque: TIPOS[r.tipo] || TIPOS.outro, titulo: r.titulo, detalhe: r.detalhe, pauta: r.pauta,
    pedido, prazo: r.prazo, padrao: r.prazo_padrao, recusa: r.recusa_em, fim, como: r.fim_como, por: r.fim_por, manual: r.fim_manual,
    dias: r.prazo && ['nao', 'atraso'].includes(s) ? Math.max(0, dias(r.prazo, fim || hoje)) : 0, eventos: lista(r.eventos), por0: r.criado_por, registro: diaDe(r.criado_em)
  };
}

module.exports = { TIPOS, DE_ENVIO, pendenciasDoDocumento, comparar, situacao, paraTela, diaDe };
