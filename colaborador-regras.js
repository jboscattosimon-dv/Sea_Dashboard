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

// ---------- função da pessoa, a partir do cargo no cadastro de funcionários ----------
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

// Qual etapa do cliente (0 textos, 1 gravação, 2 entregas) está pendente neste cartão.
// Quadros: calendário, 'pf' (reestruturação de perfil) e 'tf' (tráfego, que não passa por aprovação do cliente).
function etapaDoCliente(c, quadro) {
  if (c.rasc || c.arq || c.aj || quadro === 'tf') return null;
  if (quadro === 'pf') return !c.apv && (tem(c.eq) || (/^q[12]$/.test(c.l) && String(c.txt || '').trim())) ? 2 : null;
  if (c.l === 'ra') return 0;
  if (c.l === 'rg') return tem(c.cl) ? null : 1;
  if (c.l === 're') return tem(c.eq) ? 2 : null;
  if (c.l === 'pa') return tem(c.eq) ? 2 : c.tok ? null : 0;
  return null;
}
// Quantos meses à frente de hoje está a postagem (os prazos do mês valem para a pauta do mês seguinte)
const mesesAdiante = (pdt, hoje) => (+pdt.slice(0, 4) - +hoje.slice(0, 4)) * 12 + +pdt.slice(5, 7) - +hoje.slice(5, 7);
function atrasado(doc, c, hoje) {
  const e = etapaDoCliente(c), s = e == null ? null : lista(doc.st)[e];
  if (!s || !c.pdt) return false;
  if (c.l === 're') return c.pdt < hoje; // vídeo editado sai uma semana antes: atrasa só no dia da postagem
  const m = mesesAdiante(c.pdt, hoje);
  return m < 1 || (m === 1 && +hoje.slice(8, 10) > s.f);
}

// Resumo de um cliente para a lista "Portal dos clientes"
function resumoDoCliente(doc, hoje) {
  if (!doc) return { situacao: 'novo', itens: [] };
  const dia = +hoje.slice(8, 10), cs = lista(doc.cs).filter(c => !c.arq);
  const n = [0, 1, 2].map(i => cs.filter(c => etapaDoCliente(c) === i).length);
  n[2] += lista(doc.pf?.cs).filter(c => etapaDoCliente(c, 'pf') === 2).length;
  const alt = cs.filter(c => c.aj && !c.rasc).length, tarde = cs.filter(c => atrasado(doc, c, hoje)).length;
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
    const quadro = [doc.cs, doc.pf?.cs, doc.tf?.cs].map(q => lista(q).filter(c => !c.arq));
    const [cal, perfil, trafego] = quadro;
    const arquivos = c => `${c.cl.length} ${c.cl.length === 1 ? 'arquivo' : 'arquivos'}`;
    if (funcao === 'copywriter') {
      cal.filter(c => c.rasc).forEach(c => it(r.entregas, c, 'terminar o texto e liberar'));
      cal.filter(c => !c.rasc && c.aj && (c.l === 'ra' || (c.l === 'pa' && !tem(c.eq)))).forEach(c => it(r.alteracoes, c));
      perfil.filter(c => !c.rasc && c.aj && c.l === 'q1').forEach(c => it(r.alteracoes, c));
    } else if (funcao === 'designer') {
      cal.filter(c => !c.rasc && !c.aj && c.l === 'pa' && c.tok && !tem(c.eq)).forEach(c => it(r.entregas, c, 'texto aprovado'));
      // o visual do perfil começa depois que o cliente aprova o projeto
      if (doc.rz?.d?.[1]) perfil.filter(c => !c.rasc && !c.aj && !c.apv && c.l !== 'q1' && !tem(c.eq)).forEach(c => it(r.entregas, c, 'parte visual'));
      trafego.filter(c => !c.rasc && !c.aj && c.l === 'p3' && !tem(c.eq)).forEach(c => it(r.entregas, c));
      cal.filter(c => !c.rasc && c.aj && c.l === 'pa' && tem(c.eq)).forEach(c => it(r.alteracoes, c));
      perfil.filter(c => !c.rasc && c.aj && c.l !== 'q1').forEach(c => it(r.alteracoes, c));
      trafego.filter(c => !c.rasc && c.aj && c.l === 'p3').forEach(c => it(r.alteracoes, c));
      cal.filter(c => !c.rasc && c.l === 'pa' && tem(c.cl) && !tem(c.eq)).forEach(c => it(r.material, c, arquivos(c)));
    } else if (funcao === 'editor') {
      cal.filter(c => !c.rasc && !c.aj && ((c.l === 'rg' && tem(c.cl)) || (c.l === 're' && !tem(c.eq)))).forEach(c => it(r.entregas, c, 'editar o vídeo'));
      trafego.filter(c => !c.rasc && !c.aj && c.l === 'p5' && tem(c.cl) && !tem(c.eq)).forEach(c => it(r.entregas, c, 'editar o criativo'));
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

// Itens do Dashboard da gestão, pela data da postagem de cada cartão
function itensDoPainel(doc, hoje) {
  if (!doc) return [];
  return lista(doc.cs).filter(c => c.pdt && !c.arq).map(c => {
    const tarde = atrasado(doc, c, hoje);
    const sit = c.l === 'po' ? 'ok' : tarde ? 'atr' : c.rasc ? 'pend' : (c.l === 're' || c.l === 'ok' || c.aj || c.tok || tem(c.cl) || tem(c.eq)) ? 'and' : 'pend';
    return { data: c.pdt, titulo: `${c.tp || 'Conteúdo'} "${c.t || 'sem título'}"`, sit };
  });
}

// Demandas que o sistema cria sozinho: reunião mensal, primeiro mês de cliente novo e reestruturação de perfil.
// Desligadas a pedido da Gabriela em 28/12/2026: por enquanto só entram demandas criadas por pessoas.
// Para voltar, basta trocar para true.
const DEMANDAS_AUTOMATICAS = false;

// ---------- cliente novo: etapas da equipe no primeiro mês (Gabriela, 22/12) ----------
// [dia contado da assinatura do contrato, função, o que fazer, etapa da reestruturação de perfil (rz.d) que é o mesmo trabalho]
const ONBOARDING = [
  [1, 'gestora', 'Liberar o acesso ao portal e enviar o login ao cliente'],
  [1, 'gestora', 'Agendar a reunião de briefing (ela acontece até o 3º dia)'],
  [3, 'gestora', 'Reunião de briefing: conferir os links de referência que o cliente enviou até 2 h antes'],
  [6, 'copywriter', 'Entregar o projeto do perfil (até 2 dias úteis após o briefing)', 0],
  [6, 'admin', 'Plano de marketing: benchmark + briefing'],
  [6, 'gestora', 'Conferir se o cliente enviou fotos, logo e arquivos; cobrar o que faltar'],
  [6, 'copywriter', 'Começar o calendário de conteúdos (roteiros)'],
  [9, 'gestora', 'Reunião de implementação + entrega do plano de marketing'],
  [9, 'gestora', 'Cobrar a aprovação do projeto do perfil (cliente tem 3 dias úteis)'],
  [14, 'designer', 'Parte visual do perfil (5 dias após o cliente aprovar o projeto)', 2],
  [15, 'copywriter', 'Roteiros do calendário editorial prontos'],
  [15, 'designer', 'Artes do calendário editorial prontas'],
  [15, 'gestora', 'Entregar o calendário editorial ao cliente'],
  [20, 'gestora', 'Conferir as aprovações e ajustes do cliente (prazo dele: 20º dia)'],
  [25, 'gestora', 'Conferir se o cliente enviou os vídeos (prazo dele: 25º dia)'],
  [30, 'editor', 'Edições dos vídeos prontas'],
  [30, 'gestora', 'Primeira postagem no ar']
].map(([dia, funcao, titulo, rz], i) => ({ n: i + 1, dia, funcao, titulo, rz }));

module.exports = { DEMANDAS_AUTOMATICAS, ONBOARDING, hojeISO, isoDia, ultimoDia, etapaDoCliente, funcaoDe, prazoDaFuncao, resumoDoCliente, trabalhoDaFuncao, itensDoPainel };
