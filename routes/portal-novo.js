// Portal do Cliente (novo) - servido em /portal-novo, não substitui o /portal atual.
// Cada cliente tem um documento JSON em portal_novo_docs (ver scripts/portal-novo-migration.sql).
// A equipe (login da dashboard) vê e edita todos; o cliente (login do portal) só o próprio,
// sem rascunhos nem anotações internas. As regras de quem vê e altera o quê estão em portal-novo-regras.js.
// O que o cliente deve e quando respondeu é registrado à parte, em portal_pendencias (portal-pendencias.js).
// Outros documentos na mesma tabela: '_agenda' (horários das reuniões mensais),
// 'reservado:<cliente>' (dados, contrato e acessos) e 'contrato:<cliente>:<id>' (PDF), só da administradora;
// do 'reservado:', o cliente vê e altera apenas os próprios dados (dc).
const express = require('express');
const crypto = require('crypto');
const cofre = require('../cofre');
const supabase = require('../supabase');
const authMiddleware = require('../middleware/auth');
const adminAuth = require('../middleware/admin');
const portalAuth = require('../middleware/portal-auth');
const { hojeISO, funcaoDe, DEMANDAS_AUTOMATICAS } = require('../colaborador-regras');
const P = require('../portal-novo-regras');
const pendenciasDoCliente = require('../portal-pendencias');

const BUCKET = 'Portal';
const PRIVADO = 'portal-privado'; // banco de fotos e arquivos do cliente (scripts/portal-arquivos-privados.sql)
const GLOBAL = '_global';
const AGENDA = '_agenda';

// ---------- documento: ler e salvar com controle de versão ----------
async function lerDocs(chaves) {
  const { data, error } = await supabase.from('portal_novo_docs').select('chave, dados, versao').in('chave', chaves);
  if (error) throw error;
  const m = {};
  (data || []).forEach(d => { m[d.chave] = d; });
  return m;
}

// Salva só se ninguém salvou antes (versao igual à que a pessoa carregou).
// Retorna { ok:true, versao } ou { conflito:true, atual }.
async function salvarDoc(chave, dados, versao, quem) {
  const agora = new Date().toISOString();
  if (!versao) {
    const { data, error } = await supabase.from('portal_novo_docs')
      .insert([{ chave, dados, versao: 1, atualizado_em: agora, atualizado_por: quem }])
      .select('versao').single();
    if (!error) return { ok: true, versao: data.versao };
    if (error.code !== '23505') throw error;
  } else {
    const { data, error } = await supabase.from('portal_novo_docs')
      .update({ dados, versao: versao + 1, atualizado_em: agora, atualizado_por: quem })
      .eq('chave', chave).eq('versao', versao)
      .select('versao');
    if (error) throw error;
    if (data && data.length) return { ok: true, versao: data[0].versao };
  }
  const atual = (await lerDocs([chave]))[chave] || null;
  return { conflito: true, atual };
}

// Lê os documentos dos clientes já no formato atual (ver migrar em portal-novo-regras.js)
async function lerPortais(ids) {
  const m = await lerDocs(ids);
  ids.forEach(id => { if (m[id]) m[id] = { ...m[id], dados: P.migrar(m[id].dados) }; });
  return m;
}

// Aplica uma mudança no documento mais recente; se alguém salvou no meio, relê e tenta de novo.
// mudar(dados) altera o objeto e pode devolver { erro } para desistir.
async function alterarDoc(chave, quem, mudar, ler = lerDocs) {
  for (let i = 0; i < 6; i++) {
    const atual = (await ler([chave]))[chave], dados = atual ? JSON.parse(JSON.stringify(atual.dados)) : {};
    const r = await mudar(dados, !!atual);
    if (r?.erro) return r;
    if (r?.igual) return { dados };
    const s = await salvarDoc(chave, dados, atual?.versao || 0, quem);
    if (s.ok) return { dados, versao: s.versao };
  }
  throw new Error('Muitas pessoas salvando ao mesmo tempo');
}

async function historico(clienteId, clienteNome, quem, linhas) {
  if (!linhas.length) return;
  const { error } = await supabase.from('historico').insert(linhas.map(x => ({
    id: 'h_' + crypto.randomBytes(6).toString('hex'), tipo: 'atualizado', entidade: 'portal_cliente',
    entidade_id: clienteId, descricao: `${clienteNome}: ${x}`, usuario_nome: quem
  })));
  if (error) console.error('[portal-novo] histórico:', error.message);
}

// Reestruturação de perfil: cria as demandas da vez e conclui as que já foram feitas.
// Se falhar, o portal salva do mesmo jeito e a próxima alteração tenta de novo.
async function demandasDaReestruturacao(clienteId, dados) {
  try {
    const itens = P.demandasDaReestruturacao(dados, hojeISO()), chave = n => `reestruturacao:${clienteId}:${dados.rz.brf || 'inicio'}:${n}`;
    const feitas = itens.filter(x => x.feita).map(x => chave(x.n)), abertas = itens.filter(x => x.aberta);
    if (feitas.length) {
      const { error } = await supabase.from('demandas_internas').update({ status: 'concluida' }).in('auto_chave', feitas).neq('status', 'concluida');
      if (error) throw error;
    }
    if (!DEMANDAS_AUTOMATICAS || !abertas.length) return;
    const time = await equipePorFuncao();
    const novas = abertas.filter(x => time[x.funcao]?.length).map(x => {
      const p = time[x.funcao][0];
      return { id: 'di_' + crypto.randomBytes(5).toString('hex'), auto_chave: chave(x.n), titulo: x.titulo, descricao: x.descricao, cliente_id: clienteId,
        responsavel_id: p.id, responsavel_nome: p.nome, prazo: x.prazo, status: 'pendente', criado_por: p.id };
    });
    if (!novas.length) return;
    const { error } = await supabase.from('demandas_internas').upsert(novas, { onConflict: 'auto_chave', ignoreDuplicates: true });
    if (error) throw error;
  } catch (e) { console.error('[portal-novo] demandas da reestruturação:', e.message || e); }
}

async function pessoasDaEquipe() {
  const [us, fs] = await Promise.all([
    supabase.from('usuarios').select('id, nome, papel').order('nome'),
    supabase.from('funcionarios').select('usuario_id, cargo, status').order('criado_em')
  ]);
  if (us.error || fs.error) throw us.error || fs.error;
  const f = new Map();
  fs.data.forEach(x => { if (x.usuario_id && !f.has(x.usuario_id)) f.set(x.usuario_id, x); });
  return us.data.map(u => ({ ...u, funcao: funcaoDe(u, f.get(u.id)?.cargo), ativo: f.get(u.id)?.status !== 'inativo' }));
}
async function equipePorFuncao() {
  const m = {};
  (await pessoasDaEquipe()).filter(p => p.ativo).forEach(p => (m[p.funcao] ||= []).push({ id: p.id, nome: p.nome }));
  return m;
}

async function urlDeEnvio(pasta, nome, privado) {
  const limpo = String(nome || 'arquivo').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(-80);
  const caminho = `${privado ? '' : 'portal-novo/'}${pasta}/${Date.now()}_${crypto.randomBytes(16).toString('hex')}_${limpo}`;
  const { data, error } = await supabase.storage.from(privado ? PRIVADO : BUCKET).createSignedUploadUrl(caminho);
  if (error) throw error;
  if (privado) return { envio: data.signedUrl, p: caminho };
  const { data: pub } = supabase.storage.from(BUCKET).getPublicUrl(caminho);
  return { envio: data.signedUrl, url: pub.publicUrl };
}

// Endereços para ver os arquivos privados de UM cliente: valem 1 hora e só saem para os arquivos
// que constam no documento dele E estão na pasta dele.
async function urlsPrivadas(id) {
  const d = (await lerPortais([id]))[id]?.dados, ps = (d?.fb || []).map(f => f.p).filter(p => typeof p === 'string' && p.startsWith(id + '/') && !p.includes('..'));
  if (!ps.length) return {};
  const { data, error } = await supabase.storage.from(PRIVADO).createSignedUrls(ps, 3600);
  if (error) throw error;
  return Object.fromEntries(data.filter(x => x.signedUrl).map(x => [x.path, x.signedUrl]));
}

// Dados do cadastro de um ou de todos os clientes: { id: { dc, pend } }. Lê só o campo dc, nunca contrato ou senhas.
async function cadastros(id) {
  let c = supabase.from('clientes').select('id, nome, email, telefone'), r = supabase.from('portal_novo_docs').select('chave, dc:dados->dc');
  if (id) { c = c.eq('id', id); r = r.eq('chave', 'reservado:' + id); } else r = r.like('chave', 'reservado:%');
  const [cs, rs] = await Promise.all([c, r]);
  if (cs.error || rs.error) throw cs.error || rs.error;
  const m = new Map(rs.data.map(x => [x.chave.slice(10), x.dc]));
  return Object.fromEntries(cs.data.map(x => { const dc = P.cadastro(m.get(x.id), x); return [x.id, { dc, pend: P.pendencias(dc) }]; }));
}

// Endereço (1 hora) do print do perfil: só para o próprio cliente e para a administradora
async function urlDoPrint(id) {
  const { pp } = (await cadastros(id))[id]?.dc || {};
  if (!P.printValido(pp, id)) return '';
  const { data, error } = await supabase.storage.from(PRIVADO).createSignedUrls([pp], 3600);
  if (error) throw error;
  return data[0]?.signedUrl || '';
}

const falha = (res, e, msg) => { console.error('[portal-novo]', msg, e?.message || e); res.status(500).json({ erro: msg }); };

// ---------- equipe ----------
const equipe = express.Router();
equipe.use(authMiddleware);
// papel e função vêm do banco, porque o token vale 8h e pode estar desatualizado
equipe.use(async (req, res, next) => {
  try {
    const [u, f] = await Promise.all([
      supabase.from('usuarios').select('id, nome, papel').eq('id', req.usuario.id).maybeSingle(),
      supabase.from('funcionarios').select('cargo').eq('usuario_id', req.usuario.id).order('criado_em').limit(1)
    ]);
    if (u.error || f.error) throw u.error || f.error;
    if (!u.data) return res.status(401).json({ erro: 'Usuário não encontrado' });
    const funcao = funcaoDe(u.data, f.data[0]?.cargo);
    req.eu = { id: u.data.id, nome: u.data.nome, quem: req.usuario.por ? req.usuario.quem : u.data.nome, funcao, admin: funcao === 'admin', gestao: funcao === 'admin' || funcao === 'gestora' };
    next();
  } catch (e) { falha(res, e, 'Não foi possível conferir o seu acesso'); }
});

const clienteDe = async id => {
  const { data, error } = await supabase.from('clientes').select('id, nome').eq('id', id).maybeSingle();
  if (error) throw error;
  return data;
};
const comCliente = async (req, res, next) => {
  try {
    req.alvo = await clienteDe(req.params.cliente);
    if (!req.alvo) return res.status(404).json({ erro: 'Cliente não encontrado' });
    next();
  } catch (e) { falha(res, e, 'Erro ao carregar o cliente'); }
};

equipe.get('/', async (req, res) => {
  try {
    const { data: clientes, error } = await supabase.from('clientes').select('id, nome').order('nome');
    if (error) throw error;
    const [docs, gerais, pessoas, cad] = await Promise.all([lerPortais(clientes.map(c => c.id)), lerDocs([GLOBAL, AGENDA]), equipePorFuncao(), cadastros()]);
    res.json({
      usuario: { nome: req.eu.nome, admin: req.eu.admin, gestao: req.eu.gestao, funcao: req.eu.funcao },
      equipe: Object.fromEntries(Object.entries(pessoas).map(([k, v]) => [k, v.map(p => p.nome)])),
      global: { dados: gerais[GLOBAL]?.dados || {}, versao: gerais[GLOBAL]?.versao || 0 },
      agenda: gerais[AGENDA]?.dados.h || [],
      travaDesde: P.travaDesde(hojeISO()),
      clientes: clientes.map(c => ({ id: c.id, nome: c.nome, dados: P.paraEquipe(docs[c.id]?.dados || null, req.eu.admin, req.eu.gestao), versao: docs[c.id]?.versao || 0, pend: cad[c.id]?.pend || [] }))
    });
  } catch (e) { falha(res, e, 'Erro ao carregar o portal'); }
});

equipe.put('/docs/:chave', async (req, res) => {
  const { chave } = req.params, { dados, versao } = req.body || {}, admin = req.eu.admin;
  if (!dados || typeof dados !== 'object' || Array.isArray(dados)) return res.status(400).json({ erro: 'Dados inválidos' });
  const conflito = atual => res.status(409).json({ erro: 'Atualizado por outra pessoa', atual });
  try {
    if (chave === GLOBAL) {
      const r = await salvarDoc(chave, dados, +versao || 0, req.eu.quem);
      return r.conflito ? conflito(r.atual) : res.json({ versao: r.versao });
    }
    const c = await clienteDe(chave);
    if (!c) return res.status(404).json({ erro: 'Cliente não encontrado' });
    const tela = a => a && { ...a, dados: P.paraEquipe(a.dados, admin, req.eu.gestao) };
    const atual = (await lerPortais([chave]))[chave];
    if ((atual?.versao || 0) !== (+versao || 0)) return conflito(tela(atual));
    const novo = P.daEquipe(atual?.dados, dados, admin, req.eu.gestao, req.eu.quem), d0 = atual?.dados.rz?.d || [], pedido = JSON.stringify(novo.rz);
    // o cliente pode ter aprovado antes de a equipe marcar a entrega
    if ([0, 2].some(i => novo.rz?.d?.[i] && !d0[i])) P.avancarReestruturacao(novo, hojeISO());
    // com dados do cliente pendentes, nenhum conteúdo é marcado como postado
    let barrado = {};
    if ((novo.cs || []).some(x => x.l === 'po' && (atual?.dados.cs || []).find(y => y.id === x.id)?.l !== 'po')) {
      const { pend } = (await cadastros(c.id))[c.id], volta = pend.length && !P.travaDesde(hojeISO()) ? P.barrarPostagem(atual?.dados, novo) : [];
      if (volta.length) barrado = { volta, pend };
    }
    const linhas = P.anotarHistorico(atual?.dados, novo, req.eu.quem);
    const r = await salvarDoc(chave, novo, +versao || 0, req.eu.quem);
    if (r.conflito) return conflito(tela(r.atual && { ...r.atual, dados: P.migrar(r.atual.dados) }));
    await historico(c.id, c.nome, req.eu.quem, linhas);
    await pendenciasDoCliente.registrar(c, novo, { nome: req.eu.quem, cliente: false });
    if (JSON.stringify(novo.rz) !== JSON.stringify(atual?.dados.rz)) await demandasDaReestruturacao(c.id, novo);
    res.json({ versao: r.versao, ...(JSON.stringify(novo.rz) !== pedido ? { rz: novo.rz } : {}), ...barrado });
  } catch (e) { falha(res, e, 'Erro ao salvar'); }
});

equipe.post('/upload-url', async (req, res) => {
  try { res.json(await urlDeEnvio(String(req.body?.cliente || 'geral').replace(/[^a-zA-Z0-9_-]/g, ''), req.body?.nome, req.eu.admin && !!req.body?.privado)); }
  catch (e) { falha(res, e, 'Erro ao preparar o envio do arquivo'); }
});

// Reuniões mensais: a equipe abre os horários, o cliente escolhe um (rota do cliente, abaixo)
equipe.post('/agenda', async (req, res) => {
  const { acao, id, d, h } = req.body || {}, link = String(req.body?.link || '').trim();
  try {
    if (acao === 'abrir') {
      const erro = P.horarioValido(d, h, hojeISO());
      if (erro) return res.status(400).json({ erro });
    }
    if (link && !/^https:\/\//.test(link)) return res.status(400).json({ erro: 'Use um link que comece com https://' });
    let linha = null, dono = null;
    const r = await alterarDoc(AGENDA, req.eu.nome, a => {
      a.h ||= [];
      if (acao === 'abrir') {
        if (a.h.some(x => x.d === d && x.h === h)) return { erro: 'Esse horário já está aberto' };
        a.h.push({ id: crypto.randomBytes(6).toString('hex'), d, h, c: null });
        a.h.sort((x, y) => (x.d + x.h).localeCompare(y.d + y.h));
        return;
      }
      const x = a.h.find(y => y.id === id);
      if (!x) return { erro: 'Esse horário não existe mais' };
      dono = x.c;
      if (acao === 'remover') { a.h = a.h.filter(y => y !== x); linha = 'Removeu a reunião mensal'; }
      else if (acao === 'confirmar' && x.c) { x.ok = 1; x.lk = link; linha = 'Confirmou a reunião mensal'; }
      else return { erro: 'Ação inválida' };
      linha += ` de ${x.d.split('-').reverse().join('/')} às ${x.h}`;
    });
    if (r.erro) return res.status(409).json({ erro: r.erro });
    const c = dono && await clienteDe(dono);
    if (c) await historico(c.id, c.nome, req.eu.quem, [linha]);
    res.json({ agenda: r.dados.h });
  } catch (e) { falha(res, e, 'Não foi possível alterar a agenda'); }
});

// Onboarding: só a gestão vê, e só para consulta (a edição continua na dashboard anterior)
equipe.get('/onboarding/:cliente', (req, res, next) => (req.eu.gestao ? next() : res.status(403).json({ erro: 'Acesso restrito à gestão' })), comCliente, async (req, res) => {
  try {
    const { data: o, error } = await supabase.from('onboardings')
      .select('id, nome, status, data_inicio, previsao_conclusao, etapas:onboarding_etapas(id, nome, ordem, tarefas:onboarding_tarefas(id, titulo, status, prazo, ordem, responsavel:usuarios!onboarding_tarefas_responsavel_usuario_id_fkey(nome)))')
      .eq('cliente_id', req.alvo.id).maybeSingle();
    if (error) throw error;
    if (!o) return res.json({ onboarding: null });
    const ordem = (a, b) => a.ordem - b.ordem;
    o.etapas = (o.etapas || []).sort(ordem).map(e => ({ nome: e.nome, tarefas: (e.tarefas || []).sort(ordem).map(t => ({ titulo: t.titulo, status: t.status, prazo: t.prazo, responsavel: t.responsavel?.nome || '' })) }));
    res.json({ onboarding: o });
  } catch (e) { falha(res, e, 'Não foi possível carregar o onboarding'); }
});

equipe.get('/arquivos/:cliente', comCliente, async (req, res) => {
  try { res.json({ urls: await urlsPrivadas(req.alvo.id) }); }
  catch (e) { falha(res, e, 'Não foi possível abrir os arquivos'); }
});

// ---------- só a gestão: histórico de pendências do cliente ----------
equipe.use('/pendencias/:cliente', (req, res, next) => (req.eu.gestao ? next() : res.status(403).json({ erro: 'Acesso restrito à gestão' })), comCliente,
  pendenciasDoCliente.rotas(async id => (await lerPortais([id]))[id]?.dados || null, historico, falha));

// ---------- só a administradora ----------
equipe.get('/historico-cartao/:cliente/:cartao', adminAuth, comCliente, async (req, res) => {
  try {
    const d = (await lerPortais([req.alvo.id]))[req.alvo.id]?.dados;
    const c = [d, d?.pf, d?.tf].flatMap(q => q?.cs || []).find(x => String(x.id) === req.params.cartao);
    res.json({ historico: c?.hi || [] });
  } catch (e) { falha(res, e, 'Não foi possível carregar o histórico'); }
});

// Dados do cliente, contrato e acessos ficam fora do documento que a equipe carrega.
// As senhas são guardadas cifradas (AES-256-GCM) com a chave ACESSOS_CHAVE, que só existe no servidor.
const reservado = express.Router({ mergeParams: true });
equipe.use('/reservado/:cliente', adminAuth, comCliente, reservado);
const chaveReservado = req => 'reservado:' + req.alvo.id;
const paraTela = (d, c) => ({ dc: c.dc, pend: c.pend, ct: d.ct || {}, pdf: d.pdf || [], ac: (d.ac || []).map(({ p, ...a }) => ({ ...a, tem: !!p })), senhas: cofre.ligado() });
const campos = x => Object.fromEntries(Object.entries(x && typeof x === 'object' ? x : {}).slice(0, 40).map(([k, v]) => [k.slice(0, 20), String(v ?? '').slice(0, 2000)]));

reservado.get('/', async (req, res) => {
  try {
    const [d, c] = await Promise.all([lerDocs([chaveReservado(req)]), cadastros(req.alvo.id)]);
    res.json(paraTela(d[chaveReservado(req)]?.dados || {}, c[req.alvo.id]));
  }
  catch (e) { falha(res, e, 'Não foi possível carregar os dados reservados'); }
});

reservado.get('/print', async (req, res) => {
  try { res.json({ url: await urlDoPrint(req.alvo.id) }); }
  catch (e) { falha(res, e, 'Não foi possível abrir o print'); }
});

reservado.put('/', async (req, res) => {
  const b = req.body || {}, ac = Array.isArray(b.ac) ? b.ac.slice(0, 100) : null;
  if (ac?.some(a => a.p) && !cofre.ligado()) return res.status(400).json({ erro: 'Para guardar senhas falta configurar a chave ACESSOS_CHAVE no servidor. Os outros dados continuam funcionando.' });
  try {
    const mudou = new Set();
    const r = await alterarDoc(chaveReservado(req), req.eu.nome, d => {
      mudou.clear();
      const antes = JSON.stringify(d);
      const trocar = (k, v, nome) => { if (JSON.stringify(d[k] ?? null) !== JSON.stringify(v)) { d[k] = v; mudou.add(nome); } };
      if (b.dc) trocar('dc', { ...d.dc, ...P.camposDoCadastro(b.dc, req.alvo.id) }, 'os dados do cliente');
      if (b.ct) trocar('ct', campos(b.ct), 'os dados do contrato');
      if (ac) {
        const ja = new Map((d.ac || []).map(a => [a.id, a]));
        trocar('ac', ac.map(a => {
          const { id, s, l, o } = campos(a), v = ja.get(id);
          return { id: id || crypto.randomBytes(6).toString('hex'), s: s || '', l: l || '', o: o || '', ...(a.p ? { p: cofre.cifrar(a.p) } : v?.p ? { p: v.p } : {}) };
        }), 'os acessos');
      }
      if (JSON.stringify(d) === antes) return { igual: true };
    });
    await historico(req.alvo.id, req.alvo.nome, req.eu.nome, [...mudou].map(x => `Alterou ${x}`));
    res.json(paraTela(r.dados, (await cadastros(req.alvo.id))[req.alvo.id]));
  } catch (e) { falha(res, e, 'Não foi possível salvar os dados reservados'); }
});

// Mostra uma senha por vez, e cada consulta fica no Histórico
reservado.post('/senha/:id', async (req, res) => {
  try {
    const a = (await lerDocs([chaveReservado(req)]))[chaveReservado(req)]?.dados.ac?.find(x => x.id === req.params.id);
    if (!a?.p) return res.status(404).json({ erro: 'Nenhuma senha guardada' });
    if (!cofre.ligado()) return res.status(400).json({ erro: 'Falta configurar a chave ACESSOS_CHAVE no servidor' });
    let senha;
    try { senha = cofre.decifrar(a.p); } catch { return res.status(400).json({ erro: 'Esta senha foi guardada com outra chave. Digite e salve de novo.' }); }
    await historico(req.alvo.id, req.alvo.nome, req.eu.nome, [`Viu a senha de ${a.s || 'um acesso'}`]);
    res.set('Cache-Control', 'no-store').json({ senha });
  } catch (e) { falha(res, e, 'Não foi possível mostrar a senha'); }
});

// Contrato em PDF: fica no banco, nunca em endereço público
const MAX_PDF = 10 * 1024 * 1024;
reservado.post('/contrato', async (req, res) => {
  const b64 = String(req.body?.dados || '').replace(/^data:[^,]*,/, ''), arq = Buffer.from(b64, 'base64');
  if (arq.subarray(0, 5).toString() !== '%PDF-') return res.status(400).json({ erro: 'Escolha um arquivo em PDF' });
  if (arq.length > MAX_PDF) return res.status(413).json({ erro: 'O contrato pode ter até 10 MB' });
  try {
    const id = crypto.randomBytes(8).toString('hex'), nome = String(req.body?.nome || 'contrato.pdf').slice(0, 200);
    await salvarDoc(`contrato:${req.alvo.id}:${id}`, { b64: arq.toString('base64') }, 0, req.eu.nome);
    const r = await alterarDoc(chaveReservado(req), req.eu.nome, d => { (d.pdf ||= []).push({ id, n: nome, d: hojeISO() }); });
    await historico(req.alvo.id, req.alvo.nome, req.eu.nome, ['Anexou um contrato em PDF']);
    res.json(paraTela(r.dados, (await cadastros(req.alvo.id))[req.alvo.id]));
  } catch (e) { falha(res, e, 'Não foi possível guardar o contrato'); }
});
reservado.get('/contrato/:id', async (req, res) => {
  try {
    const k = `contrato:${req.alvo.id}:${req.params.id}`, d = (await lerDocs([k]))[k];
    if (!d) return res.status(404).json({ erro: 'Contrato não encontrado' });
    res.set({ 'Content-Type': 'application/pdf', 'Cache-Control': 'no-store' }).send(Buffer.from(d.dados.b64, 'base64'));
  } catch (e) { falha(res, e, 'Não foi possível abrir o contrato'); }
});
reservado.delete('/contrato/:id', async (req, res) => {
  try {
    const r = await alterarDoc(chaveReservado(req), req.eu.nome, d => { d.pdf = (d.pdf || []).filter(x => x.id !== req.params.id); });
    const { error } = await supabase.from('portal_novo_docs').delete().eq('chave', `contrato:${req.alvo.id}:${req.params.id}`);
    if (error) throw error;
    await historico(req.alvo.id, req.alvo.nome, req.eu.nome, ['Removeu um contrato em PDF']);
    res.json(paraTela(r.dados, (await cadastros(req.alvo.id))[req.alvo.id]));
  } catch (e) { falha(res, e, 'Não foi possível remover o contrato'); }
});

// ---------- cliente ----------
const cliente = express.Router();
cliente.use(portalAuth);

cliente.get('/', async (req, res) => {
  try {
    const c = await clienteDe(req.cliente.cliente_id);
    if (!c) return res.status(404).json({ erro: 'Cliente não encontrado' });
    if (!req.cliente.por) await pendenciasDoCliente.anotarAcesso(c.id);
    const [docs, gerais, cad] = await Promise.all([lerPortais([c.id]), lerDocs([GLOBAL, AGENDA]), cadastros(c.id)]);
    res.json({
      global: { dados: gerais[GLOBAL]?.dados || {}, versao: 0 },
      travaDesde: P.travaDesde(hojeISO()),
      agenda: P.agendaDoCliente(gerais[AGENDA]?.dados.h, c.id, hojeISO()),
      cliente: { id: c.id, nome: c.nome, dados: P.paraCliente(docs[c.id]?.dados || null), versao: docs[c.id]?.versao || 0, ...cad[c.id] }
    });
  } catch (e) { falha(res, e, 'Erro ao carregar o portal'); }
});

cliente.put('/', async (req, res) => {
  const id = req.cliente.cliente_id, { dados, versao } = req.body || {};
  if (!dados || typeof dados !== 'object' || Array.isArray(dados)) return res.status(400).json({ erro: 'Dados inválidos' });
  const conflito = a => res.status(409).json({ erro: 'Atualizado por outra pessoa', atual: a && { versao: a.versao, dados: P.paraCliente(P.migrar(a.dados)) } });
  try {
    const [c, docs] = await Promise.all([clienteDe(id), lerPortais([id])]), atual = docs[id];
    if (!c) return res.status(404).json({ erro: 'Cliente não encontrado' });
    if (!atual) return res.status(409).json({ erro: 'O portal ainda está sendo preparado pela equipe' });
    if (atual.versao !== +versao) return conflito(atual);
    const novo = P.doCliente(atual.dados, dados), quem = `${c.nome} (cliente)`;
    P.avancarReestruturacao(novo, hojeISO());
    const linhas = P.anotarHistorico(atual.dados, novo, quem, new Date(), true);
    const r = await salvarDoc(id, novo, atual.versao, 'cliente: ' + c.nome);
    if (r.conflito) return conflito(r.atual);
    await historico(c.id, c.nome, quem, linhas);
    await pendenciasDoCliente.registrar(c, novo, { nome: quem, cliente: true });
    if (JSON.stringify(novo.rz) !== JSON.stringify(atual.dados.rz)) await demandasDaReestruturacao(c.id, novo);
    res.json({ versao: r.versao, ...(novo.rz ? { rz: novo.rz } : {}) });
  } catch (e) { falha(res, e, 'Erro ao salvar'); }
});

// Um horário por mês: escolher outro libera o anterior
cliente.post('/agenda', async (req, res) => {
  const id = req.cliente.cliente_id, { acao, id: horario } = req.body || {}, hoje = hojeISO();
  if (!['reservar', 'cancelar'].includes(acao)) return res.status(400).json({ erro: 'Ação inválida' });
  try {
    const c = await clienteDe(id);
    if (!c) return res.status(404).json({ erro: 'Cliente não encontrado' });
    let linha;
    const r = await alterarDoc(AGENDA, 'cliente: ' + c.nome, a => {
      a.h ||= [];
      const x = a.h.find(y => y.id === horario);
      if (acao === 'cancelar' ? x?.c !== id : !x || x.c || x.d < hoje) return { erro: acao === 'cancelar' ? 'Agendamento não encontrado' : 'Esse horário acabou de ser reservado. Escolha outro.' };
      a.h.filter(y => y.c === id && y.d.slice(0, 7) === x.d.slice(0, 7)).forEach(y => { y.c = null; delete y.ok; delete y.lk; });
      if (acao === 'reservar') x.c = id;
      linha = `${acao === 'reservar' ? 'Agendou' : 'Cancelou'} a reunião mensal de ${x.d.split('-').reverse().join('/')} às ${x.h}`;
    });
    if (r.erro) return res.status(409).json({ erro: r.erro, agenda: P.agendaDoCliente((await lerDocs([AGENDA]))[AGENDA]?.dados.h, id, hoje) });
    await historico(c.id, c.nome, `${c.nome} (cliente)`, [linha]);
    res.json({ agenda: P.agendaDoCliente(r.dados.h, id, hoje) });
  } catch (e) { falha(res, e, 'Não foi possível agendar'); }
});

cliente.post('/upload-url', async (req, res) => {
  try { res.json(await urlDeEnvio(req.cliente.cliente_id, req.body?.nome, !!req.body?.privado)); }
  catch (e) { falha(res, e, 'Erro ao preparar o envio do arquivo'); }
});

// Dados do próprio cliente: grava só os campos enviados
cliente.put('/dados', async (req, res) => {
  const id = req.cliente.cliente_id, dc = P.camposDoCadastro(req.body?.dc, id);
  try {
    const c = await clienteDe(id);
    if (!c) return res.status(404).json({ erro: 'Cliente não encontrado' });
    let mudou = false;
    await alterarDoc('reservado:' + id, 'cliente: ' + c.nome, d => {
      const novo = { ...d.dc, ...dc };
      mudou = JSON.stringify(novo) !== JSON.stringify(d.dc || {});
      if (!mudou) return { igual: true };
      d.dc = novo;
    });
    if (mudou) await historico(id, c.nome, `${c.nome} (cliente)`, ['Alterou os dados do cliente']);
    res.json({ pend: (await cadastros(id))[id].pend });
  } catch (e) { falha(res, e, 'Não foi possível salvar os seus dados'); }
});

cliente.get('/print', async (req, res) => {
  try { res.json({ url: await urlDoPrint(req.cliente.cliente_id) }); }
  catch (e) { falha(res, e, 'Não foi possível abrir o print'); }
});

cliente.get('/arquivos', async (req, res) => {
  try { res.json({ urls: await urlsPrivadas(req.cliente.cliente_id) }); }
  catch (e) { falha(res, e, 'Não foi possível abrir os arquivos'); }
});

module.exports = { equipe, cliente, AGENDA, alterarDoc, lerPortais, lerDocs, demandasDaReestruturacao };
