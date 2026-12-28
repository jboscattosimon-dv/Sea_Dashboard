// Histórico de pendências do cliente: grava em portal_pendencias (scripts/portal-pendencias-migration.sql)
// o que a SEA pediu, o prazo e quando o cliente respondeu. As regras estão em portal-pendencias-regras.js.
// Nada daqui cria demandas para a equipe nem aparece para o cliente.
const express = require('express');
const crypto = require('crypto');
const supabase = require('./supabase');
const { hojeISO } = require('./colaborador-regras');
const R = require('./portal-pendencias-regras');

const PAGINA = 1000; // o Supabase devolve no máximo 1000 linhas por consulta
async function lerLinhas(clienteId) {
  const r = [];
  for (let i = 0; ; i += PAGINA) {
    const { data, error } = await supabase.from('portal_pendencias').select('*').eq('cliente_id', clienteId).order('criado_em').order('id').range(i, i + PAGINA - 1);
    if (error) throw error;
    r.push(...data);
    if (data.length < PAGINA) return r;
  }
}

// Atualiza só se ninguém mexeu na linha antes (versao); devolve se conseguiu.
async function mudarLinha(id, versao, campos) {
  const { data, error } = await supabase.from('portal_pendencias').update({ ...campos, versao: versao + 1 }).eq('id', id).eq('versao', versao).select('id');
  if (error) throw error;
  return data.length > 0;
}

// Compara o documento com o que está registrado e grava a diferença. Repete se outra pessoa gravou ao mesmo tempo.
async function sincronizar(c, dados, autor) {
  for (let i = 0; i < 3; i++) {
    const { novas, mudancas } = R.comparar(await lerLinhas(c.id), dados, new Date(), autor);
    if (!novas.length && !mudancas.length) return;
    if (novas.length) {
      const linhas = novas.map(({ rodada, ...n }) => ({ ...n, cliente_id: c.id, cliente_nome: c.nome, chave: `${c.id}:${n.base}#${rodada}` }));
      const { error } = await supabase.from('portal_pendencias').upsert(linhas, { onConflict: 'chave', ignoreDuplicates: true });
      if (error) throw error;
    }
    const feitas = await Promise.all(mudancas.map(m => mudarLinha(m.id, m.versao, m.campos)));
    if (feitas.every(Boolean)) return;
  }
}

// Ao salvar o portal: se falhar, o portal salva do mesmo jeito, e a próxima alteração (ou a abertura do
// histórico) completa o registro com as datas do histórico do próprio cartão.
async function registrar(c, dados, autor) {
  try { await sincronizar(c, dados, autor); }
  catch (e) { console.error('[pendencias]', c.id, e.message || e); }
}

// Dias em que o cliente entrou no portal: um registro por dia
const anotados = new Set();
async function anotarAcesso(clienteId) {
  const dia = hojeISO(), k = `${clienteId}:${dia}`;
  if (anotados.has(k)) return;
  if (anotados.size > 5000) anotados.clear();
  anotados.add(k);
  try {
    const { error } = await supabase.from('portal_acessos').upsert([{ cliente_id: clienteId, dia }], { onConflict: 'cliente_id,dia', ignoreDuplicates: true });
    if (error) throw error;
  } catch (e) { anotados.delete(k); console.error('[pendencias] acesso:', e.message || e); }
}

// ---------- rotas (montadas em /api/portal-novo/equipe/pendencias/:cliente, só para a gestão) ----------
const texto = (x, max) => String(x ?? '').trim().slice(0, max);
const data = x => (/^\d{4}-\d\d-\d\d$/.test(x || '') && !isNaN(Date.parse(x)) && new Date(x).toISOString().slice(0, 10) === x ? x : null);
const br = iso => iso.split('-').reverse().join('/');
// meio-dia em Brasília: a data digitada é a mesma em qualquer fuso
const instante = dia => `${dia}T15:00:00.000Z`;

function rotas(lerDocumento, historico, falha) {
  const r = express.Router({ mergeParams: true });

  const painel = async c => {
    const hoje = hojeISO(), [linhas, ac] = await Promise.all([lerLinhas(c.id), supabase.from('portal_acessos').select('dia').eq('cliente_id', c.id).order('dia', { ascending: false }).limit(PAGINA)]);
    if (ac.error) throw ac.error;
    const auto = linhas.filter(x => x.origem === 'portal').map(x => R.diaDe(x.criado_em)).sort()[0] || null;
    return { hoje, desde: auto, itens: linhas.map(x => R.paraTela(x, hoje)), acessos: ac.data.map(x => x.dia) };
  };

  r.get('/', async (req, res) => {
    try {
      const d = await lerDocumento(req.alvo.id);
      if (d) await registrar(req.alvo, d, null);
      res.json(await painel(req.alvo));
    } catch (e) { falha(res, e, 'Não foi possível carregar o histórico de pendências'); }
  });

  // Pedido feito fora do portal (WhatsApp, reunião...) ou de antes de o portal existir
  r.post('/', async (req, res) => {
    const b = req.body || {}, hoje = hojeISO(), titulo = texto(b.titulo, 200), detalhe = texto(b.detalhe, 2000), pedido = data(b.pedido), prazo = b.prazo ? data(b.prazo) : null;
    if (!titulo) return res.status(400).json({ erro: 'Escreva o que foi pedido ao cliente' });
    if (!pedido || pedido > hoje) return res.status(400).json({ erro: 'Informe o dia em que o pedido foi feito (até hoje)' });
    if (b.prazo && !prazo) return res.status(400).json({ erro: 'Confira a data do prazo' });
    if (prazo && prazo < pedido) return res.status(400).json({ erro: 'O prazo não pode ser antes do dia do pedido' });
    try {
      const base = 'manual:' + crypto.randomBytes(8).toString('hex');
      const { error } = await supabase.from('portal_pendencias').insert([{
        cliente_id: req.alvo.id, cliente_nome: req.alvo.nome, base, chave: `${req.alvo.id}:${base}#1`, origem: 'manual', tipo: 'outro', titulo, detalhe, pedido_em: instante(pedido), prazo, prazo_manual: true,
        criado_por: req.eu.quem, eventos: [{ t: new Date().toISOString(), q: req.eu.quem, x: `Registrou o pedido feito em ${br(pedido)}${prazo ? `, com prazo até ${br(prazo)}` : ', sem prazo'}` }]
      }]);
      if (error) throw error;
      await historico(req.alvo.id, req.alvo.nome, req.eu.quem, ['Registrou uma pendência do cliente']);
      res.json(await painel(req.alvo));
    } catch (e) { falha(res, e, 'Não foi possível registrar a pendência'); }
  });

  // Cada ação confere a situação da linha e devolve os campos novos e o acontecimento, ou { erro }
  const ACOES = {
    recebida(l, b, hoje) {
      const d = data(b.dia);
      if (l.fim) return { erro: 'Esta pendência já foi encerrada' };
      if (!d || d > hoje || d < R.diaDe(l.pedido_em)) return { erro: 'Informe o dia em que o cliente enviou: entre o dia do pedido e hoje' };
      return { campos: { fim: 'entregue', fim_em: instante(d), fim_como: 'Recebido fora do portal', fim_manual: true }, x: `Marcou como recebido fora do portal em ${br(d)}` };
    },
    recusou(l, b, hoje) {
      const d = data(b.dia);
      if (l.fim) return { erro: 'Esta pendência já foi encerrada' };
      if (!d || d > hoje || d < R.diaDe(l.pedido_em)) return { erro: 'Informe o dia em que o cliente avisou: entre o dia do pedido e hoje' };
      return { campos: { recusa_em: d }, x: `Registrou que o cliente não quis fazer, avisado em ${br(d)}` };
    },
    dispensar(l, b) {
      if (l.fim) return { erro: 'Esta pendência já foi encerrada' };
      if (!texto(b.obs, 1000)) return { erro: 'Escreva o motivo da dispensa' };
      return { campos: { fim: 'dispensada', fim_em: new Date().toISOString(), fim_como: 'Dispensada pela gestão', fim_manual: true }, x: 'Dispensou a pendência' };
    },
    reabrir(l) {
      if (!l.fim_manual && !(l.recusa_em && !l.fim)) return { erro: 'Só dá para desfazer o que foi marcado à mão' };
      return { campos: { fim: null, fim_em: null, fim_como: null, fim_por: null, fim_manual: false, recusa_em: null }, x: l.fim ? `Desfez a marcação "${l.fim_como}"` : 'Desfez a recusa do cliente' };
    },
    prazo(l, b, hoje) {
      const d = data(b.dia);
      if (l.fim) return { erro: 'Esta pendência já foi encerrada' };
      if (l.prazo && l.prazo < hoje) return { erro: 'O prazo já venceu e não pode mais ser alterado' };
      if (!d || d < hoje) return { erro: 'Escolha um prazo a partir de hoje' };
      return { campos: { prazo: d, prazo_manual: true }, x: `Combinou o prazo até ${br(d)}` };
    },
    anotar(l, b) { return texto(b.obs, 1000) ? { campos: {}, x: 'Anotação' } : { erro: 'Escreva a anotação' }; }
  };

  r.post('/:id/:acao', async (req, res) => {
    const acao = Object.hasOwn(ACOES, req.params.acao) && ACOES[req.params.acao], b = req.body || {}, obs = texto(b.obs, 1000);
    if (!acao || !/^[0-9a-f-]{36}$/i.test(req.params.id)) return res.status(404).json({ erro: 'Ação inválida' });
    try {
      for (let i = 0; i < 3; i++) {
        const { data: l, error } = await supabase.from('portal_pendencias').select('*').eq('id', req.params.id).eq('cliente_id', req.alvo.id).maybeSingle();
        if (error) throw error;
        if (!l) return res.status(404).json({ erro: 'Pendência não encontrada' });
        const m = acao(l, b, hojeISO());
        if (m.erro) return res.status(400).json({ erro: m.erro });
        const campos = { ...m.campos, ...(m.campos.fim ? { fim_por: req.eu.quem } : {}), eventos: [...l.eventos, { t: new Date().toISOString(), q: req.eu.quem, x: m.x + (obs ? `: ${obs}` : '') }] };
        if (!await mudarLinha(l.id, l.versao, campos)) continue;
        await historico(req.alvo.id, req.alvo.nome, req.eu.quem, ['Atualizou uma pendência do cliente']);
        return res.json(await painel(req.alvo));
      }
      res.status(409).json({ erro: 'Outra pessoa alterou esta pendência agora. Tente de novo.' });
    } catch (e) { falha(res, e, 'Não foi possível alterar a pendência'); }
  });
  return r;
}

module.exports = { registrar, anotarAcesso, rotas };
