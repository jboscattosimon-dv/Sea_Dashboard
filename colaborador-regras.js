// Regras do Portal do Colaborador: função de cada pessoa, prazos da equipe e
// o que o calendário de conteúdos (portal_novo_docs) gera de trabalho para cada função.
// As situações dos cartões seguem as mesmas regras de dep()/late() em portal-novo.html.

// ---------- datas (sempre no horário de Brasília) ----------
const hojeISO = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
const ultimoDia = (ano, mes) => new Date(ano, mes, 0).getDate(); // mes de 1 a 12
const isoDia = (ano, mes, dia) => {
  const d = new Date(Date.UTC(ano, mes - 1, 1));
  const a = d.getUTCFullYear(), m = d.getUTCMonth() + 1;
  return `${a}-${String(m).padStart(2, '0')}-${String(Math.min(dia, ultimoDia(a, m))).padStart(2, '0')}`;
};

// ---------- função da pessoa, a partir do cargo no cadastro de funcionárias ----------
// A ordem importa: "Gestora de tráfego" é tráfego, não gestão.
const FUNCOES = [
  ['trafego', /tr[aá]fego|m[ií]dia paga/i],
  ['designer', /design/i],
  ['copywriter', /copy|redat/i],
  ['editor', /edi[tç]|v[ií]deo/i],
  ['gestora', /gest|gerent|coordena/i]
];
function funcaoDe(usuario, cargo) {
  if (usuario?.papel === 'admin') return 'admin';
  return (FUNCOES.find(([, re]) => re.test(cargo || '')) || ['outra'])[0];
}

// Janela de trabalho e "dia mágico" (Magic Number) de cada função
function prazoDaFuncao(funcao, hoje) {
  const [a, m] = hoje.split('-').map(Number), fim = ultimoDia(a, m);
  return {
    copywriter: { inicio: 1, fim: 10, magic: 10 },
    designer: { inicio: 11, fim: 20, magic: 20 },
    editor: { inicio: 22, fim, magic: fim },
    gestora: { magic: null, equipe: true }
  }[funcao] || null;
}

// ---------- cartões do portal do cliente ----------
const lista = x => (Array.isArray(x) ? x : []);
const tem = x => lista(x).length > 0;

// Qual etapa do cliente (0 textos, 1 gravação, 2 entregas) está pendente neste cartão
function etapaDoCliente(c) {
  if (c.rasc || c.aj) return null;
  if (c.pfl) return c.l === 'p3' && tem(c.eq) ? 2 : null;
  if (c.l === 'ra') return 0;
  if (c.l === 'rg') return tem(c.cl) ? null : 1;
  if (c.l === 're') return tem(c.eq) ? 2 : null;
  if (c.l === 'pa') return tem(c.eq) ? 2 : c.tok ? null : 0;
  return null;
}
function atrasado(doc, c, dia) {
  const e = etapaDoCliente(c), s = e == null ? null : lista(doc.st)[e];
  return !c.pfl && !!s && dia > s.f;
}

// Resumo de um cliente para a lista "Portal dos clientes"
function resumoDoCliente(doc, hoje) {
  if (!doc) return { situacao: 'novo', itens: [] };
  const dia = +hoje.slice(8, 10), cs = lista(doc.cs);
  const n = [0, 1, 2].map(i => cs.filter(c => etapaDoCliente(c) === i).length);
  const alt = cs.filter(c => c.aj && !c.rasc).length, tarde = cs.filter(c => atrasado(doc, c, dia)).length;
  const pl = (q, um, varios) => q ? [`${q} ${q === 1 ? um : varios}`] : [];
  return {
    situacao: tarde ? 'fora' : lista(doc.st).some(s => dia >= s.i && dia <= s.f) ? 'aberto' : 'encerrado',
    itens: [
      ...pl(n[0], 'texto sem aprovação', 'textos sem aprovação'),
      ...pl(n[1], 'vídeo não enviado', 'vídeos não enviados'),
      ...pl(n[2], 'entrega para aprovar', 'entregas para aprovar'),
      ...pl(alt, 'alteração pedida', 'alterações pedidas'),
      ...pl(tarde, 'item fora do prazo', 'itens fora do prazo')
    ]
  };
}

// O que o calendário de conteúdos pede de cada função: entregas, alterações e material recebido
function trabalhoDaFuncao(funcao, clientes) {
  const r = { entregas: [], alteracoes: [], material: [] };
  for (const { nome, doc } of clientes) {
    if (!doc) continue;
    const it = (alvo, c, obs) => alvo.push(`${nome}: ${c.tp || 'Conteúdo'} "${c.t || 'sem título'}"${obs ? ', ' + obs : ''}`);
    const quadro = [doc.cs, doc.pf?.cs, doc.tf?.cs].map(lista);
    const [cal, perfil, trafego] = quadro;
    const arquivos = c => `${c.cl.length} ${c.cl.length === 1 ? 'arquivo' : 'arquivos'}`;
    if (funcao === 'copywriter') {
      cal.filter(c => c.rasc).forEach(c => it(r.entregas, c, 'terminar o texto e liberar'));
      cal.filter(c => !c.rasc && c.aj && (c.l === 'ra' || (c.l === 'pa' && !tem(c.eq)))).forEach(c => it(r.alteracoes, c));
    } else if (funcao === 'designer') {
      cal.filter(c => !c.rasc && !c.aj && c.l === 'pa' && c.tok && !tem(c.eq)).forEach(c => it(r.entregas, c, 'texto aprovado'));
      [...perfil, ...trafego].filter(c => !c.rasc && !c.aj && c.l === 'p2').forEach(c => it(r.entregas, c));
      cal.filter(c => !c.rasc && c.aj && c.l === 'pa' && tem(c.eq)).forEach(c => it(r.alteracoes, c));
      [...perfil, ...trafego].filter(c => !c.rasc && c.aj).forEach(c => it(r.alteracoes, c));
      cal.filter(c => !c.rasc && c.l === 'pa' && tem(c.cl) && !tem(c.eq)).forEach(c => it(r.material, c, arquivos(c)));
    } else if (funcao === 'editor') {
      cal.filter(c => !c.rasc && !c.aj && ((c.l === 'rg' && tem(c.cl)) || (c.l === 're' && !tem(c.eq)))).forEach(c => it(r.entregas, c, 'editar o vídeo'));
      cal.filter(c => !c.rasc && c.aj && (c.l === 're' || c.l === 'rg')).forEach(c => it(r.alteracoes, c));
      cal.filter(c => !c.rasc && c.l === 'rg' && tem(c.cl)).forEach(c => it(r.material, c, arquivos(c)));
    } else if (funcao === 'gestora') {
      const n = cal.filter(c => !c.rasc && c.l === 'ok').length;
      if (n) r.entregas.push(`${nome}: ${n} ${n === 1 ? 'conteúdo aprovado' : 'conteúdos aprovados'} para postar`);
    } else if (funcao === 'trafego') {
      trafego.filter(c => c.rasc).forEach(c => it(r.entregas, c, 'terminar e liberar'));
      trafego.filter(c => !c.rasc && c.aj).forEach(c => it(r.alteracoes, c));
      trafego.filter(c => !c.rasc && tem(c.cl)).forEach(c => it(r.material, c, arquivos(c)));
    }
  }
  return r;
}

// Itens do Dashboard da gestão. O dia do cartão vale para o mês seguinte até ele ser
// postado, como em quando() no portal do cliente.
function itensDoPainel(doc, hoje) {
  if (!doc) return [];
  const [a, m, dia] = hoje.split('-').map(Number);
  return lista(doc.cs).map(c => {
    const tarde = atrasado(doc, c, dia);
    const sit = c.l === 'po' ? 'ok' : tarde ? 'atr' : c.rasc ? 'pend' : (c.l === 're' || c.l === 'ok' || c.aj || c.tok || tem(c.cl) || tem(c.eq)) ? 'and' : 'pend';
    return { data: isoDia(a, m + (c.l === 'po' ? 0 : 1), +c.post || 1), titulo: `${c.tp || 'Conteúdo'} "${c.t || 'sem título'}"`, sit };
  });
}

module.exports = { hojeISO, isoDia, ultimoDia, funcaoDe, prazoDaFuncao, resumoDoCliente, trabalhoDaFuncao, itensDoPainel };
