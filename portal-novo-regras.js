// Regras do Portal do Cliente (portal-novo): formato do documento de cada cliente,
// o que cada pessoa pode ver e alterar, e o que vai para o histórico.
// Só funções puras, sem banco. Usado por routes/portal-novo.js e routes/colaborador.js.
const { isoDia, ultimoDia } = require('./colaborador-regras');

const FORMATO = 3; // versão do documento (campo fv)
const copia = x => JSON.parse(JSON.stringify(x));
const lista = x => (Array.isArray(x) ? x : []);

const ETAPAS = [
  { n: 'Aprovar roteiros de vídeos e copies ou pedir alterações', i: 11, f: 15 },
  { n: 'Gravar e enviar os vídeos', i: 11, f: 21 },
  { n: 'Aprovar posts estáticos e enviar fotos', i: 21, f: 25 }
];
const LISTAS = {
  cal: [['ra', 'Roteiros de reels para aprovar'], ['rg', 'Roteiros de reels aprovados para gravar'], ['re', 'Reels editados para aprovar'],
    ['pa', 'Posts estáticos para aprovar'], ['ok', 'Posts estáticos aprovados para postar'], ['po', 'Todos os conteúdos postados']],
  pf: [['q1', 'Projeto do perfil'], ['q2', 'Perfil (foto, nome e biografia)'], ['q3', 'Destaques'], ['q4', 'Posts fixados']],
  tf: [['p1', 'Estratégia do período'], ['p5', 'Criativos em vídeos para gravar'], ['p6', 'Criativos em vídeo gravados e editados'],
    ['p3', 'Criativos estáticos'], ['p7', 'Criativos ativos'], ['p8', 'Criativos inativos']]
};
// nomes que o sistema usava antes; se a equipe deu outro nome à lista, o nome dela fica
const NOMES_ANTIGOS = /^(Roteiros (de reels )?(aprovados )?para gravar|Aprovados para postar|Postados)$/;

// ---------- datas ----------
const somaDias = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const somaUteis = (iso, n) => { let d = iso; while (n > 0) { d = somaDias(d, 1); if (new Date(d + 'T12:00:00Z').getUTCDay() % 6) n--; } return d; };
const brasilia = d => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(d);
// o id de cada item é o instante da criação (milissegundos x 1000)
const criadoEm = (id, reserva) => (id > 1e15 ? brasilia(new Date(id / 1000)) : reserva);

// ---------- documento antigo → formato atual ----------
// Nenhum cartão é descartado: só muda de lista e ganha a data completa da postagem.
function migrar(dados, reserva) {
  if (!dados || dados.fv >= FORMATO) return dados;
  const d = copia(dados), ref = reserva || brasilia(new Date());
  d.fv = FORMATO;
  d.st = copia(ETAPAS);
  const novas = k => LISTAS[k].map(([id, n]) => ({ id, n }));
  // antes o cartão guardava só o dia, sempre do mês seguinte ao da criação
  const datar = c => {
    if (c.pdt) return;
    const [a, m] = criadoEm(c.id, ref).split('-').map(Number);
    c.pdt = isoDia(a, m + 1, Math.max(1, +c.post || 1));
  };

  d.ls = lista(d.ls);
  d.ls.forEach(l => { const p = LISTAS.cal.find(x => x[0] === l.id); if (p && NOMES_ANTIGOS.test(l.n)) l.n = p[1]; });
  LISTAS.cal.forEach(([id, n]) => { if (!d.ls.some(l => l.id === id)) d.ls.push({ id, n }); });
  d.cs = lista(d.cs);
  d.cs.forEach(datar);

  const trocar = (k, destino) => {
    const q = d[k] = d[k] || {}, padrao = /^p[1-8]$/;
    q.ls = [...novas(k), ...lista(q.ls).filter(l => !padrao.test(l.id) && !/^q[1-4]$/.test(l.id))];
    q.cs = lista(q.cs);
    q.cs.forEach(c => { c.pfl = 1; if (padrao.test(c.l)) destino(c); });
  };
  trocar('pf', c => {
    if (c.l === 'p4' || c.l === 'p5') c.apv = 1;
    c.l = /foto|bio/i.test(c.tp + ' ' + c.t) ? 'q2' : /destaque/i.test(c.tp + ' ' + c.t) ? 'q3' : /feed|fixad/i.test(c.tp + ' ' + c.t) ? 'q4' : 'q1';
  });
  trocar('tf', c => {
    datar(c);
    if (c.l === 'p4') c.apv = 1;
    if (c.l === 'p2' || c.l === 'p4') c.l = 'p3';
  });

  const p = d.pr = d.pr || {};
  if (!Array.isArray(p.rn)) {
    const ano = ref.slice(0, 4);
    p.rn = lista(p.reun).map((x, i) => {
      const m = /^(\d\d)\/(\d\d)/.exec(x.d || '');
      return { id: i + 1, dt: m ? `${ano}-${m[2]}-${m[1]}` : ref, tema: 'Reunião', x: String(x.x || '') };
    });
  }
  return d;
}

// ---------- quadros ----------
const QUADROS = [[null, 'Calendário de conteúdos'], ['pf', 'Reestruturação de perfil'], ['tf', 'Tráfego pago']];
const quadro = (d, k) => (k ? d?.[k] : d);

// ---------- o que cada pessoa recebe ----------
const FINANCEIRO = ['vto', 'pg', 'pay', 'ind'];
const INTERNO = ['hi', 'hg'];

// Notas sobre contrato, pagamento, valores e gestão são só da administradora (Gabriela, 22/12).
// O assunto e o subtópico decidem primeiro; depois, o que o cliente escreveu. Nos assuntos que
// viram conteúdo (promoção, novo serviço...) "valor" e "pagamento" são do negócio dele, então lá
// só contam as palavras que falam da relação com a SEA. A administradora pode corrigir nota a nota (rv).
const NOTA_ASSUNTO = /administrativo|contrat|pagament|financeir|mensalidade|cobran|\bvalores\b|\bgest[aã]o\b|verba|investimento/i;
const NOTA_SEMPRE = /\bcontrat(o|os|ual|uais)\b|mensalidade|boleto|cobran[cç]a|pagamento da sea|\bfaturas?\b|nota fiscal|inadimpl|rescis|rescind|reajust/i;
const NOTA_ADMINISTRATIVA = /pagament|\bpag(ar|o|a|uei|amos|ando)\b|\bvalor(es)?\b|pre[cç]o|cobr(an|ar|ad|ou)|desconto|financeir|\bmulta\b|\bpix\b|cancelar (o |os )?(servi[cç]o|plano)|\bgest[aã]o\b/i;
const NOTA_DE_CONTEUDO = /^(Sugestão de melhoria|Inclusão de conteúdos|Observações sobre|Mudança no meu negócio|Urgente|Elogio)/i;
function notaReservada(n) {
  if (n?.rv === 1 || n?.rv === 0) return n.rv === 1;
  const qs = lista(n?.qs), sub = qs.filter(q => /^Subtópico/.test(q?.[0] || '')).map(q => q[1]).join(' ');
  if (NOTA_ASSUNTO.test(`${n?.k || ''} ${sub} ${n?.area || ''}`)) return true;
  // com perguntas guiadas, olha só as respostas: as perguntas também usam a palavra "valores"
  const escrito = `${qs.length ? qs.map(q => q?.[1] || '').join(' ') : n?.x || ''} ${n?.att?.n || ''}`;
  return NOTA_SEMPRE.test(escrito) || (!NOTA_DE_CONTEUDO.test(n?.k || '') && NOTA_ADMINISTRATIVA.test(escrito));
}

// Áudio e vídeo não dá para conferir pelo texto: vão direto para a gestão (Maitê), que ouve e
// libera para a equipe ou reserva para a administradora.
const notaComGravacao = n => ['aud', 'vid'].includes(n?.att?.t) || /\.(mp3|m4a|aac|wav|ogg|opus|mp4|mov|webm|3gp|avi|mkv)$/i.test(n?.att?.n || '');
const NIVEL = { equipe: 0, admin: 1, gestao: 2 };
const nivelDaNota = n => (notaReservada(n) ? NIVEL.admin : n?.rv !== 0 && notaComGravacao(n) ? NIVEL.gestao : NIVEL.equipe);
const recebeNota = (n, admin, gestao) => admin || nivelDaNota(n) === NIVEL.equipe || (gestao && nivelDaNota(n) === NIVEL.gestao);

// Resposta à nota (rs): só a administradora e a gestão escrevem, e só nas notas que recebem (Gabriela, 23/12).
// Quem respondeu (q) é posto aqui e nunca vai para o cliente. rl = última resposta que o cliente abriu.
function respostasDaNota(guardadas, novas, quem) {
  const ja = new Map(lista(guardadas).map(x => [x.id, x])), vistos = new Set();
  return lista(novas).filter(x => x && !vistos.has(x.id) && vistos.add(x.id))
    .map(x => ja.get(x.id) || { id: novoId(x.id), x: texto(x.x).trim(), d: quando(x.d), q: quem }).filter(x => x.id && x.x).slice(0, 50);
}

// Feedback semanal do tráfego (tf.fs), guardado pela segunda-feira da semana: { x, d }.
// Texto sobre contrato, pagamento ou verba segue a regra das notas: a equipe só sabe que ele respondeu.
const segunda = iso => somaDias(iso, -((new Date(iso + 'T12:00:00Z').getUTCDay() + 6) % 7));
const feedbackReservado = f => NOTA_SEMPRE.test(f.x || '') || /\bverbas?\b|investimento/i.test(f.x || '');
const feedbackParaEquipe = fs => Object.fromEntries(Object.entries(fs).map(([k, f]) => [k, feedbackReservado(f) ? { d: f.d, adm: 1 } : f]));

// Histórico não vai para ninguém junto com o documento: a administradora consulta à parte.
function paraEquipe(dados, admin, gestao = false) {
  if (!dados) return dados;
  const d = copia(dados);
  INTERNO.forEach(k => delete d[k]);
  QUADROS.forEach(([k]) => lista(quadro(d, k)?.cs).forEach(c => delete c.hi));
  if (!admin) FINANCEIRO.forEach(k => delete d[k]);
  if (!admin && d.tf?.fs) d.tf.fs = feedbackParaEquipe(d.tf.fs);
  if (!gestao && !admin) delete d.cxr; // pedido de cancelamento do contrato
  // adm: nível da nota (1 só a administradora, 2 só a gestão), só para a tela mostrar a etiqueta; não é guardado
  if (Array.isArray(d.nt)) d.nt = d.nt.filter(n => recebeNota(n, admin, gestao)).map(n => {
    const { rv, ...r } = n, nivel = nivelDaNota(n);
    return { ...(admin ? n : r), ...(nivel ? { adm: nivel } : {}) };
  });
  return d;
}

// Dia do primeiro mês do cliente (1 a 30), contado da assinatura do contrato; 0 fora desse período
function diaDoContrato(d, hoje = brasilia(new Date())) {
  const ass = d?.ob?.ass, n = /^\d{4}-\d\d-\d\d$/.test(ass || '') ? 1 + Math.round((Date.parse(hoje) - Date.parse(ass)) / 864e5) : 0;
  return n >= 1 && n <= 30 ? n : 0;
}

function paraCliente(dados) {
  if (!dados) return dados;
  const d = paraEquipe(dados, false);
  if (Array.isArray(dados.nt)) d.nt = copia(dados.nt).map(({ rv, rs, ...n }) => ({ ...n, ...(lista(rs).length ? { rs: rs.map(({ q, ...x }) => x) } : {}) })); // o cliente vê todas as notas que ele mesmo enviou, sem o nome de quem respondeu
  if (dados.cxr) d.cxr = copia(dados.cxr); // o próprio pedido de cancelamento
  if (dados.tf?.fs) d.tf.fs = copia(dados.tf.fs); // o próprio feedback, completo
  // aba Onboarding: o cliente recebe só a data da assinatura, e só durante os 30 primeiros dias
  if (diaDoContrato(d)) d.ob = { ass: d.ob.ass, ok: [] }; else delete d.ob;
  QUADROS.forEach(([k]) => {
    const q = quadro(d, k);
    if (!q) return;
    q.cs = lista(q.cs).filter(c => !c.rasc && !c.arq).map(({ an, oi, ...resto }) => resto);
  });
  if (d.pr) delete d.pr.eqan;
  if (d.tf) {
    const pub = d.tf.sp || {};
    d.tf.sg = Object.fromEntries(Object.entries(d.tf.sg || {}).filter(([mes]) => pub[mes]));
  }
  return d;
}

// ---------- o que a equipe salva ----------
function daEquipe(guardado, novo, admin, gestao = false, quem = '') {
  const d = copia(novo), g = guardado || {};
  [...INTERNO, ...(admin ? [] : FINANCEIRO)].forEach(k => { if (k in g) d[k] = g[k]; else delete d[k]; });
  QUADROS.forEach(([k]) => {
    const antes = new Map(lista(quadro(g, k)?.cs).map(c => [c.id, c]));
    lista(quadro(d, k)?.cs).forEach(c => { c.hi = lista(antes.get(c.id)?.hi); });
  });
  if (d.rz && 'brh' in d.rz && !/^([01]\d|2[0-3]):[0-5]\d$/.test(d.rz.brh || '')) d.rz.brh = '';
  if (d.fpr) d.fpr = { d: quando(d.fpr.d), t: +d.fpr.t || 0 }; else delete d.fpr; // pedido de fotos novas
  // o banco de fotos e os links do briefing são do cliente; os links de referência precisam ser endereços da internet
  ['fb', 'fp', 'bl', 'cxr'].forEach(k => { if (g[k]) d[k] = g[k]; else delete d[k]; });
  QUADROS.forEach(([k]) => lista(quadro(d, k)?.cs).forEach(c => {
    if ('rl' in c) c.rl = lista(c.rl).filter(u => typeof u === 'string' && /^https?:\/\//i.test(u)).map(u => u.slice(0, 2000)).slice(0, 50);
  }));
  // o feedback semanal do tráfego é do cliente
  if (g.tf?.fs) (d.tf ||= {}).fs = g.tf.fs; else if (d.tf) delete d.tf.fs;
  // as notas que a pessoa não recebe continuam guardadas, no mesmo lugar
  const antigas = lista(g.nt), porId = new Map(antigas.map(n => [n.id, n]));
  const notas = lista(d.nt).filter(n => n && typeof n === 'object').map(({ adm, rv, rs, rl, ...n }) => {
    // a gestão decide só sobre as notas com gravação que ainda esperam por ela
    const g0 = porId.get(n.id), decide = admin || (gestao && g0 && nivelDaNota(g0) === NIVEL.gestao);
    const v = decide ? rv : g0?.rv;
    const resp = (admin || gestao) && (!g0 || recebeNota(g0, admin, gestao)) ? respostasDaNota(g0?.rs, rs, quem) : lista(g0?.rs);
    return { ...n, ...(v === 1 || v === 0 ? { rv: v } : {}), ...(resp.length ? { rs: resp } : {}), ...(g0?.rl ? { rl: g0.rl } : {}) };
  });
  if (admin) { if (Array.isArray(d.nt)) d.nt = notas; } else if (antigas.length || notas.length) {
    const mandou = new Map(notas.map(n => [n.id, n]));
    d.nt = [...antigas.flatMap(n => (!recebeNota(n, false, gestao) ? [n] : mandou.has(n.id) ? [mandou.get(n.id)] : [])), ...notas.filter(n => !porId.has(n.id))];
  }
  return d;
}

// ---------- o que o cliente salva ----------
// Parte sempre do que está guardado e aceita só o que o cliente pode mudar. Tudo é
// reconstruído campo a campo, porque o que ele escreve aparece na tela da equipe.
const texto = (x, max = 5000) => String(x ?? '').slice(0, max);
const quando = x => (/^[\d/: ]{1,16}$/.test(x || '') ? x : '');
const flag = x => (x ? 1 : 0);
const link = x => (/^https?:\/\//i.test(x || '') ? texto(x, 2000) : '');
const novoId = x => (Number.isSafeInteger(x) && x > 0 ? x : null);
const anexo = a => a && typeof a === 'object' ? {
  n: texto(a.n, 200), t: ['img', 'vid', 'aud', 'doc'].includes(a.t) ? a.t : 'doc',
  ...(/^https:\/\//i.test(a.src || '') ? { src: texto(a.src, 2000) } : {}), ...(quando(a.d) ? { d: quando(a.d) } : {})
} : null;
const anexos = x => lista(x).map(anexo).filter(Boolean).slice(0, 100);
const ASSUNTO_COMENTARIO = ['Sugestão', 'Alteração', 'Elogio'];

function cartaoDoCliente(o, c, listas) {
  const r = { ...o };
  if (c.l !== o.l && c.l !== 'po' && listas.has(c.l)) r.l = c.l;
  // reconhece os arquivos que já estavam no cartão, para não perder nada deles
  const ja = new Map(lista(o.cl).map(a => [a.src || a.n, a]));
  if (Array.isArray(c.cl)) r.cl = anexos(c.cl).map(a => ja.get(a.src || a.n) || a);
  r.cm = lista(o.cm).map((m, i) => {
    const rs = lista(c.cm?.[i]?.rs).slice(lista(m.rs).length).filter(x => x?.w === 'c' && x.x);
    return rs.length ? { ...m, rs: [...lista(m.rs), ...rs.map(x => ({ w: 'c', x: texto(x.x), d: quando(x.d) }))] } : m;
  });
  lista(c.cm).slice(r.cm.length).filter(m => m?.w === 'c' && m.x)
    .forEach(m => r.cm.push({ w: 'c', k: ASSUNTO_COMENTARIO.includes(m.k) ? m.k : 'Sugestão', x: texto(m.x), d: quando(m.d) }));
  r.aj = flag(c.aj);
  r.pr = flag(c.pr && o.pr);
  r.ok2 = flag(c.ok2 && r.pr);
  if (c.tok || o.tok) r.tok = 1;
  if (c.apv || o.apv) r.apv = 1;
  return r;
}

function notaDoCliente(n) {
  const id = novoId(n?.id);
  if (!id) return null;
  return {
    id, k: texto(n.k, 120), x: texto(n.x), d: quando(n.d), ok: 0, att: anexo(n.att), area: texto(n.area, 60),
    dt: /^\d{4}-\d\d-\d\d$/.test(n.dt || '') ? n.dt : '',
    qs: lista(n.qs).slice(0, 20).map(q => [texto(q?.[0], 200), texto(q?.[1])]),
    rt: { para: texto(n.rt?.para, 200), acao: texto(n.rt?.acao, 200), prio: ['Normal', 'Alta', 'Urgente'].includes(n.rt?.prio) ? n.rt.prio : 'Normal', res: texto(n.rt?.res, 400) }
  };
}

// Banco de fotos e arquivos: pastas fixas mais as que o cliente cria. O arquivo é guardado pelo
// caminho no espaço privado (p); quem confere de quem é o caminho é a rota que gera o endereço.
const PASTAS = ['pro', 'dia', 'logo', 'cat', 'ad', 'dep'], SO_IMAGEM = ['pro', 'dia', 'ad'];
const pastas = x => lista(x).filter(p => /^p\d{10,16}$/.test(p?.id || '') && String(p.n || '').trim() && String(p.p || '').trim())
  .map(p => ({ id: p.id, n: texto(p.n, 80), p: texto(p.p, 500) })).slice(0, 40);
const arquivos = (x, minhas) => lista(x).map(f => ({ id: novoId(f?.id), n: texto(f?.n, 200), t: ['img', 'vid', 'aud'].includes(f?.t) ? f.t : 'doc', p: texto(f?.p, 300), g: f?.g, d: quando(f?.d) }))
  .filter(f => f.id && /^[\w-]+\/[\w.-]+$/.test(f.p) && (PASTAS.includes(f.g) || minhas.some(p => p.id === f.g)) && (f.t === 'img' || !SO_IMAGEM.includes(f.g))).slice(0, 1000);

// Links para a reunião de briefing: 3 carrosséis, 3 reels e 3 perfis, até 2 horas antes da reunião
// (rz.brf e rz.brh, no horário de Brasília). Sem hora marcada, vale o fim do dia; sem data, fica aberto.
const GRUPOS_BRIEFING = ['car', 'ree', 'per'];
function prazoDosLinks(d) {
  const r = d?.rz || {}, m = r.brf ? new Date(`${r.brf}T${r.brh || '23:59'}:00-03:00`) : null;
  return m && !isNaN(m) ? new Date(m - 2 * 3600e3) : null;
}
const linksDoBriefing = x => Object.fromEntries(GRUPOS_BRIEFING.map(g => [g, Object.fromEntries([0, 1, 2].map(i => [i, link(x?.[g]?.[i])]))]));

// Dados do cliente (ficam no documento 'reservado:'): o cliente e a administradora preenchem; a equipe
// só recebe os nomes dos campos que faltam. Com dado pendente, nenhum conteúdo vai para "postados".
const CADASTRO = [['nome', 'Nome completo'], ['emp', 'Clínica / empresa'], ['esp', 'Especialidade'], ['cpf', 'CPF'], ['cnpj', 'CNPJ', 'opcional'], ['mail', 'E-mail'], ['tel', 'WhatsApp pessoal'], ['telp', 'WhatsApp profissional', 'opcional'],
  ['ig', 'Instagram'], ['rua', 'Endereço'], ['num', 'Número'], ['comp', 'Complemento', 'opcional'], ['bai', 'Bairro'], ['cid', 'Cidade'], ['uf', 'Estado'], ['cep', 'CEP'],
  ['nasc', 'Data de nascimento'], ['ass', 'Responsável pelas aprovações']];
// O site saiu da tela; quem já tinha um salvo continua com ele guardado, sem aparecer.
// o que ainda não foi preenchido aproveita os campos antigos (doc = CPF ou CNPJ; end = endereço inteiro) e o
// cadastro da dashboard; um campo apagado (vazio) continua pendente
function cadastro(dc, c) {
  const cnpj = String(dc?.doc || '').replace(/\D/g, '').length === 14;
  const base = { nome: String(c?.nome || '').replace(/^Dra?\.\s*/, ''), mail: c?.email, tel: c?.telefone, [cnpj ? 'cnpj' : 'cpf']: dc?.doc, rua: dc?.end };
  return { ...Object.fromEntries(CADASTRO.map(([k]) => [k, texto(dc?.[k] ?? base[k] ?? '', 2000)])), pp: texto(dc?.pp, 300) };
}
// pp = caminho do print do perfil no espaço privado; só vale se estiver na pasta do próprio cliente
const printValido = (p, id) => typeof p === 'string' && p.startsWith(id + '/') && /^[\w-]+\/[\w.-]+$/.test(p);
function camposDoCadastro(x, id) {
  const r = Object.fromEntries(CADASTRO.filter(([k]) => typeof x?.[k] === 'string').map(([k]) => [k, texto(x[k], 2000)]));
  if (printValido(x?.pp, id)) r.pp = x.pp;
  return r;
}
// Data (AAAA-MM-DD) em que a trava começa a valer, para dar alguns dias só com o aviso: variável DADOS_TRAVA_DESDE.
// Vazia ou já passada = a trava vale; nesse caso devolve ''.
function travaDesde(hoje, desde = process.env.DADOS_TRAVA_DESDE) {
  return /^\d{4}-\d\d-\d\d$/.test(desde || '') && desde > hoje ? desde : '';
}
const pendencias = dc => [...CADASTRO, ['pp', 'Print do perfil do Instagram']].filter(([k, , opcional]) => !opcional && !String(dc[k] || '').trim()).map(x => x[1]);
// devolve à lista anterior os cartões que alguém tentou marcar como postados; retorna o que voltou
function barrarPostagem(antes, d) {
  const era = new Map(lista(antes?.cs).map(c => [c.id, c])), volta = [];
  lista(d.cs).forEach(c => {
    const a = era.get(c.id);
    if (c.l !== 'po' || c.arq || a?.l === 'po' || (a?.arq && a.al === 'po')) return;
    c.l = a && !a.arq ? a.l : a?.al || 'ok';
    volta.push({ id: c.id, l: c.l });
  });
  return volta;
}

function doCliente(guardado, novo, agora = new Date()) {
  const d = copia(guardado), n = novo && typeof novo === 'object' ? novo : {};
  QUADROS.forEach(([k]) => {
    const g = quadro(d, k), q = quadro(n, k);
    if (!g || !q || !Array.isArray(q.cs)) return;
    const listas = new Set(lista(g.ls).map(l => l.id)), visivel = c => !c.rasc && !c.arq;
    const porId = new Map(lista(g.cs).filter(visivel).map(c => [c.id, c])), ordem = [];
    q.cs.forEach(c => {
      const o = porId.get(c?.id);
      if (!o) return; // cliente não cria cartões
      porId.delete(c.id);
      ordem.push(cartaoDoCliente(o, c, listas));
    });
    const fila = [...ordem, ...porId.values()]; // cartões que ele não mandou continuam
    g.cs = lista(g.cs).map(c => (visivel(c) ? fila.shift() : c));
  });
  // nas notas já enviadas, o cliente só marca que leu a resposta
  const lidas = new Map(lista(n.nt).map(x => [x?.id, x?.rl]));
  lista(d.nt).forEach(x => { const v = lidas.get(x.id); if (v > (x.rl || 0) && lista(x.rs).some(y => y.id === v)) x.rl = v; });
  const notas = new Set(lista(d.nt).map(x => x.id));
  d.nt = [...lista(d.nt), ...lista(n.nt).map(notaDoCliente).filter(x => x && !notas.has(x.id))];
  const chave = o => JSON.stringify([o.r, o.x, o.y || '', o.d]), ja = new Set(lista(d.op).map(chave));
  d.op = [...lista(d.op), ...lista(n.op).map(o => ({ r: [0, 1, 2, 3].map(i => Math.min(5, Math.max(0, Math.round(+o?.r?.[i]) || 0))), x: texto(o?.x), y: texto(o?.y), d: quando(o?.d) }))
    .filter(o => !ja.has(chave(o)))];
  const p = d.pr = d.pr || {}, np = n.pr || {};
  if (Array.isArray(np.refs)) {
    const velhas = new Map(lista(p.refs).map(r => [JSON.stringify([r.l || '', r.x || '', r.d || '']), r]));
    p.refs = np.refs.slice(0, 200).map(r => velhas.get(JSON.stringify([r?.l || '', r?.x || '', r?.d || ''])) || { ...(link(r?.l) ? { l: link(r.l) } : {}), x: texto(r?.x), d: quando(r?.d) });
  }
  // PDFs do perfil: o cliente acrescenta e retira só os que ele mesmo enviou
  ['bpdf', 'ppdf', ...lista(p.rn).map(r => 'rn' + r.id)].forEach(k => {
    if (!Array.isArray(np[k])) return;
    p[k] = [...lista(p[k]).filter(a => a.w !== 'c'), ...lista(np[k]).filter(a => a?.w === 'c').map(a => ({ ...anexo(a), w: 'c' }))];
  });
  // banco de fotos: é do cliente, que envia e remove; a equipe só vê e baixa
  if (Array.isArray(n.fp)) d.fp = pastas(n.fp);
  if (Array.isArray(n.fb)) {
    const ja = new Set(lista(d.fb).map(f => f.p));
    d.fb = arquivos(n.fb, lista(d.fp));
    // chegaram fotos novas: o pedido da equipe se encerra
    if (d.fb.some(f => !ja.has(f.p) && ['pro', 'dia'].includes(f.g))) delete d.fpr;
  }
  // pedido de cancelamento: só uma solicitação, com a data do servidor; o cliente pode desistir
  const cx = n.cxr && { m: texto(n.cxr.m).trim(), sg: texto(n.cxr.sg).trim() };
  if (!cx) delete d.cxr;
  else if (!d.cxr && cx.m && cx.sg) d.cxr = { d: brasilia(agora).split('-').reverse().slice(0, 2).join('/'), ...cx };
  const prazo = prazoDosLinks(d);
  if (n.bl && typeof n.bl === 'object' && !(prazo && agora > prazo)) d.bl = linksDoBriefing(n.bl);
  // feedback do tráfego: só a semana atual (um dia de folga para fusos e a virada da semana)
  const hoje = brasilia(agora);
  new Set([-1, 0, 1].map(i => segunda(somaDias(hoje, i)))).forEach(k => {
    const f = n.tf?.fs?.[k], x = texto(f?.x, 3000).trim();
    if (x) ((d.tf ||= {}).fs ||= {})[k] = { x, d: quando(f.d) };
  });
  ['bv0', 'bvok', 'tvis'].forEach(k => { if (n[k]) d[k] = 1; });
  return d;
}

// ---------- reestruturação de perfil: o sistema avança as etapas do cliente ----------
// rz.d = [projeto entregue, projeto aprovado, parte visual entregue, aprovação final, executado]
function avancarReestruturacao(d, hoje) {
  const r = d.rz, cs = lista(d.pf?.cs).filter(c => !c.rasc && !c.arq);
  if (!r?.d) return;
  const projeto = cs.filter(c => c.l === 'q1');
  if (r.d[0] && !r.d[1] && projeto.length && projeto.every(c => c.apv && !c.aj)) r.d[1] = hoje;
  if (r.d[2] && !r.d[3] && cs.length && cs.every(c => c.apv && !c.aj)) r.d[3] = hoje;
}

// Demandas que a reestruturação gera para a equipe (aparecem em Minhas demandas)
function demandasDaReestruturacao(d, hoje) {
  const r = d?.rz, x = r?.d || [], T = 'Reestruturação de perfil: ';
  if (!r) return [];
  const depois = (a, b) => (a > b ? a : b);
  return [
    { n: 1, funcao: 'copywriter', aberta: r.brf && !x[0], feita: !!x[0], prazo: r.brf && somaUteis(r.brf, 2), titulo: T + 'entregar o projeto do perfil',
      descricao: 'Até 2 dias úteis após a reunião de briefing, antes de começar o calendário editorial. O cliente tem 3 dias úteis para aprovar.' },
    { n: 3, funcao: 'designer', aberta: x[1] && !x[2], feita: !!x[2], prazo: x[1] && somaDias(x[1], 5), titulo: T + 'entregar a parte visual',
      descricao: '5 dias corridos depois que o cliente aprovou o projeto. Depois vai para a aprovação final (2 dias úteis).' },
    { n: 5, funcao: 'gestora', aberta: x[3] && !x[4], feita: !!x[4], prazo: x[3] && depois(r.brf ? somaDias(r.brf, 14) : '', somaUteis(x[3] || hoje, 1)), titulo: T + 'executar no perfil',
      descricao: 'Logo após a aprovação final do cliente. O perfil precisa estar pronto antes da primeira postagem.' }
  ];
}

// ---------- histórico: o que mudou entre o documento guardado e o novo ----------
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
const CAMPOS = [['t', 'o título'], ['txt', 'o texto'], ['oc', 'as orientações para o cliente'], ['oi', 'as orientações internas'], ['pdt', 'a data da postagem'], ['fmt', 'o formato'], ['dfm', 'o formato do destaque']];
const ARQUIVOS = [['eq', 'arte ou vídeo pronto', 'artes ou vídeos prontos'], ['cl', 'arquivo do cliente', 'arquivos do cliente'], ['rf', 'referência', 'referências'], ['rl', 'link de referência', 'links de referência']];
const igual = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const vazio = x => (!x || (Array.isArray(x) && !x.length) ? null : x);
const br = iso => String(iso || '').split('-').reverse().join('/');

function mudancasDoCartao(a, b, nomeLista, cliente) {
  const r = [];
  if (a.l !== b.l && !b.arq && !a.arq) r.push(cliente && a.l === 'ra' && b.l === 'rg' ? 'Aprovou o roteiro' : cliente && b.l === 'ok' ? 'Deu a aprovação final' : b.l === 'po' ? 'Marcou como postado' : `Moveu para "${nomeLista(b.l)}"`);
  if (!a.arq !== !b.arq) r.push(b.arq ? 'Arquivou o cartão' : 'Restaurou o cartão');
  if (!a.rasc !== !b.rasc) r.push(b.rasc ? 'Voltou o cartão para rascunho' : 'Liberou para o cliente');
  if (!a.aj && b.aj) r.push(cliente ? 'Pediu alteração' : 'Marcou como alteração pedida');
  if (!a.pr && b.pr) r.push('Marcou a alteração como pronta');
  if ((a.aj && !b.aj && !b.pr) || (a.pr && !b.pr && !b.aj)) r.push('Tirou a marcação de alteração');
  if (!a.ok2 && b.ok2) r.push('Aprovou a alteração');
  if (!a.apv && b.apv) r.push('Aprovou o cartão');
  if (a.apv && !b.apv) r.push('Tirou a aprovação do cartão');
  if (!a.tok && b.tok && b.l !== 'ok') r.push('Aprovou o texto');
  CAMPOS.forEach(([k, nome]) => { if (!igual(a[k] || '', b[k] || '')) r.push(`Alterou ${nome}${k === 'pdt' ? ` para ${br(b.pdt)}` : ''}`); });
  ARQUIVOS.forEach(([k, um, varios]) => {
    if (igual(a[k] || [], b[k] || [])) return;
    const n = lista(b[k]).length - lista(a[k]).length;
    r.push(n > 0 ? `Enviou ${plural(n, um, varios)}` : n < 0 ? `Removeu ${plural(-n, um, varios)}` : `Trocou ou reordenou ${varios}`);
  });
  const conta = c => lista(c.cm).reduce((s, m) => s + 1 + lista(m.rs).length, 0);
  if (conta(b) > conta(a)) r.push('Comentou no cartão');
  if (lista(b.an).length > lista(a.an).length) r.push('Escreveu uma nota da equipe');
  return r;
}

// Compara, escreve o histórico em cada cartão e devolve as linhas para o Histórico geral.
// A mesma pessoa mexendo no mesmo campo na mesma hora gera uma linha só.
function anotarHistorico(antes, depois, quem, agora = new Date(), cliente = false) {
  const linhas = [], a0 = antes || {}, t = agora.toISOString();
  const recente = (h, x) => lista(h).some(e => e && e.x === x && e.q === quem && agora - new Date(e.t) < 36e5);
  QUADROS.forEach(([k, onde]) => {
    const qa = quadro(a0, k), qb = quadro(depois, k);
    if (!qb) return;
    const nomeLista = id => lista(qb.ls).find(l => l.id === id)?.n || 'outra lista';
    const nomeCartao = c => `"${c.t || 'sem título'}"${!k && c.pdt ? ` (${br(c.pdt)})` : ''}`;
    const velhos = new Map(lista(qa?.cs).map(c => [c.id, c]));
    lista(qb.cs).forEach(c => {
      const v = velhos.get(c.id);
      velhos.delete(c.id);
      (v ? mudancasDoCartao(v, c, nomeLista, cliente) : ['Criou o cartão']).forEach(x => {
        if (recente(c.hi, x)) return;
        c.hi = [...lista(c.hi), { x, q: quem, t }].slice(-200);
        linhas.push(`${x} ${nomeCartao(c)} · ${onde}`);
      });
    });
    velhos.forEach(c => linhas.push(`Excluiu o cartão ${nomeCartao(c)} · ${onde}`));
    if (qa && !igual(qa.ls, qb.ls)) geral(`Alterou as listas · ${onde}`);
  });
  function geral(x) {
    if (recente(depois.hg, x)) return;
    depois.hg = [...lista(depois.hg), { x, q: quem, t }].slice(-60);
    linhas.push(x);
  }
  if (antes) {
    const pa = a0.pr || {}, pb = depois.pr || {};
    if (lista(depois.nt).length > lista(a0.nt).length) linhas.push(nivelDaNota(lista(depois.nt).at(-1)) ? 'Enviou uma nota' : `Enviou uma nota: ${lista(depois.nt).at(-1).k || 'Nota'}`);
    if (lista(depois.nt).filter(n => n.ok).length > lista(a0.nt).filter(n => n.ok).length) geral('Marcou nota como vista');
    const respostas = d => lista(d.nt).flatMap(n => lista(n.rs).map(x => x.id)), ra = respostas(a0), rb = respostas(depois);
    if (rb.some(x => !ra.includes(x))) geral('Respondeu uma nota do cliente');
    if (ra.some(x => !rb.includes(x))) geral('Excluiu a resposta de uma nota');
    if (lista(depois.op).length > lista(a0.op).length) linhas.push('Enviou uma avaliação');
    [['brief', 'o briefing'], ['plano', 'o plano de marketing'], ['eqan', 'as anotações da equipe'], ['rn', 'as pautas de reuniões'], ['refs', 'os perfis de referência']]
      .forEach(([k, nome]) => { if (!igual(vazio(pa[k]), vazio(pb[k]))) geral(`Alterou ${nome}`); });
    if (Object.keys({ ...pa, ...pb }).some(k => /pdf$|^rn\d+$/.test(k) && !igual(pa[k] || [], pb[k] || []))) geral('Alterou os PDFs do perfil');
    if (!igual(a0.tf?.sg || {}, depois.tf?.sg || {})) geral('Alterou a estratégia de tráfego');
    if (!igual(a0.tf?.sp || {}, depois.tf?.sp || {})) geral('Publicou ou recolheu a estratégia de tráfego');
    if (!igual(a0.tf?.fs || {}, depois.tf?.fs || {})) geral('Enviou o feedback semanal do tráfego');
    if (!igual([a0.fb || [], a0.fp || []], [depois.fb || [], depois.fp || []])) geral('Atualizou o banco de fotos e arquivos');
    if (!cliente && !igual(a0.fpr, depois.fpr)) geral(depois.fpr ? 'Pediu fotos novas ao cliente' : 'Cancelou o pedido de fotos novas');
    // só no histórico da administradora: o geral (linhas) aparece para mais gente
    if (!igual(a0.cxr, depois.cxr)) depois.hg = [...lista(depois.hg), { x: depois.cxr ? 'Solicitou o cancelamento do contrato' : 'Desistiu do cancelamento do contrato', q: quem, t }].slice(-60);
    if (!igual(a0.bl, depois.bl)) geral('Atualizou os links para a reunião de briefing');
    if (!igual(a0.rz, depois.rz)) geral('Atualizou os prazos da reestruturação de perfil');
    if (!igual(a0.ob, depois.ob)) geral('Atualizou o mapa de início');
    if (!igual(a0.ini || '', depois.ini || '')) geral('Alterou a data da primeira postagem');
    if (!igual(a0.ind || [], depois.ind || [])) geral('Atualizou as indicações');
  }
  return linhas;
}

// ---------- agenda das reuniões mensais ----------
// Só dias úteis da última semana do mês (7 últimos dias).
function horarioValido(d, h, hoje) {
  if (!/^\d{4}-\d\d-\d\d$/.test(d || '') || !/^([01]\d|2[0-3]):[0-5]\d$/.test(h || '')) return 'Escolha a data e o horário';
  const [a, m, dia] = d.split('-').map(Number), x = new Date(d + 'T12:00:00Z');
  if (isNaN(x) || x.toISOString().slice(0, 10) !== d) return 'Escolha a data e o horário';
  if (d < hoje) return 'Escolha uma data a partir de hoje';
  if (!(x.getUTCDay() % 6)) return 'Escolha um dia de segunda a sexta-feira';
  if (dia < ultimoDia(a, m) - 6) return 'A reunião mensal acontece sempre na última semana do mês';
  return null;
}
// O cliente vê os horários livres e o próprio; nunca quem reservou os outros.
const agendaDoCliente = (h, id, hoje) => lista(h).filter(x => x.c === id || (!x.c && x.d >= hoje));

module.exports = { diaDoContrato, cadastro, camposDoCadastro, pendencias, printValido, travaDesde, barrarPostagem, FORMATO, ETAPAS, LISTAS, migrar, paraEquipe, paraCliente, daEquipe, doCliente, anotarHistorico, notaReservada, nivelDaNota, avancarReestruturacao, demandasDaReestruturacao,
  horarioValido, agendaDoCliente, somaDias, somaUteis, prazoDosLinks };
