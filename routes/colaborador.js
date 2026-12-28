// Portal do Colaborador (/colaborador): o que cada pessoa da equipe vê do próprio trabalho,
// mais demandas, dashboard e pagamentos por pauta para a gestão.
// Tabelas: scripts/portal-colaborador-migration.sql. Regras: colaborador-regras.js.
// Aqui a permissão é conferida no servidor (e no banco, porque o token vale 8h):
// pagamentos e histórico só para administradoras; lembretes e financeiro só da própria pessoa.
const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const supabase = require('../supabase');
const authMiddleware = require('../middleware/auth');
const R = require('../colaborador-regras');
const P = require('../portal-novo-regras');
const PN = require('./portal-novo');
const guardadas = require('../senhas-guardadas');

const router = express.Router();
router.use(authMiddleware);

const falha = (res, e, msg) => {
  console.error('[colaborador]', msg, e?.message || e);
  res.status(500).json({ erro: msg });
};
const rota = (msg, fn) => async (req, res) => { try { await fn(req, res); } catch (e) { falha(res, e, msg); } };
const ler = async q => { const { data, error } = await q; if (error) throw error; return data; };
const dataValida = s => {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s || '') ? new Date(s + 'T00:00:00Z') : null;
  return !!d && !isNaN(d) && d.toISOString().slice(0, 10) === s;
};

async function pessoa(id) {
  const [u, f] = await Promise.all([
    ler(supabase.from('usuarios').select('id, nome, email, papel, permissoes').eq('id', id).maybeSingle()),
    ler(supabase.from('funcionarios').select('id, nome, cargo, telefone, email').eq('usuario_id', id).order('criado_em').limit(1))
  ]);
  if (!u) return null;
  const func = f[0] || null;
  const funcao = R.funcaoDe(u, func?.cargo);
  return { id: u.id, nome: u.nome, email: u.email, papel: u.papel, permissoes: u.permissoes || {}, funcionario: func, funcao,
    cargo: func?.cargo || (funcao === 'admin' ? 'Administradora' : ''), admin: funcao === 'admin', gestao: funcao === 'admin' || funcao === 'gestora' };
}

// req.eu = quem está conectado; req.alvo = de quem é o portal na tela.
// "Ver como" (?como=<usuario>) é só para administradoras e só para leitura.
router.use(async (req, res, next) => {
  try {
    req.eu = await pessoa(req.usuario.id);
    if (!req.eu) return res.status(401).json({ erro: 'Usuário não encontrado' });
    req.alvo = req.eu;
    if (req.query.como && req.query.como !== req.eu.id) {
      if (!req.eu.admin) return res.status(403).json({ erro: 'Sem permissão' });
      if (req.method !== 'GET') return res.status(403).json({ erro: 'Em "Ver como" você só visualiza' });
      req.alvo = await pessoa(req.query.como);
      if (!req.alvo) return res.status(404).json({ erro: 'Pessoa não encontrada' });
    }
    next();
  } catch (e) { falha(res, e, 'Não foi possível carregar o seu acesso'); }
});
const soGestao = (req, res, next) => req.eu.gestao ? next() : res.status(403).json({ erro: 'Acesso restrito à gestão' });
const soAdmin = (req, res, next) => req.eu.admin ? next() : res.status(403).json({ erro: 'Acesso restrito à administradora' });

async function registrar(req, tipo, entidade, entidadeId, descricao) {
  const { error } = await supabase.from('historico').insert([{
    id: 'h_' + Math.random().toString(36).slice(2, 10), tipo, entidade,
    entidade_id: String(entidadeId || ''), descricao, usuario_nome: req.usuario.por ? req.usuario.quem : req.eu.nome
  }]);
  if (error) console.error('[colaborador] histórico:', error.message);
}

async function clientesComDocs() {
  const clientes = await ler(supabase.from('clientes').select('id, nome').order('nome'));
  // só os documentos dos clientes: na mesma tabela ficam dados reservados da administradora
  const docs = await PN.lerPortais(clientes.map(c => c.id));
  return clientes.map(c => ({ id: c.id, nome: c.nome, doc: docs[c.id]?.dados || null }));
}

async function equipeAtiva() {
  const [us, fs] = await Promise.all([
    ler(supabase.from('usuarios').select('id, nome, papel').order('nome')),
    ler(supabase.from('funcionarios').select('usuario_id, cargo, status'))
  ]);
  const m = new Map(fs.filter(f => f.usuario_id).map(f => [f.usuario_id, f]));
  return us.filter(u => m.get(u.id)?.status !== 'inativo').map(u => {
    const cargo = m.get(u.id)?.cargo || '', funcao = R.funcaoDe(u, cargo);
    return { id: u.id, nome: u.nome, funcao, cargo: cargo || (funcao === 'admin' ? 'Administradora' : '') };
  });
}

const DEM = 'id, titulo, descricao, cliente_id, responsavel_id, responsavel_nome, prazo, status, auto_chave, anexo_nome';

// Todo mês, na última semana, a gestora de equipe recebe a demanda de contatar quem não agendou a reunião
async function demandaDaReuniao(alvo) {
  if (!R.DEMANDAS_AUTOMATICAS || alvo.funcao !== 'gestora') return;
  const hoje = R.hojeISO(), [a, m] = hoje.split('-').map(Number), prazo = R.isoDia(a, m, R.ultimoDia(a, m) - 6);
  if (hoje < R.isoDia(a, m, R.ultimoDia(a, m) - 13)) return; // aparece uma semana antes do prazo
  const { error } = await supabase.from('demandas_internas').upsert([{
    id: 'di_' + Math.random().toString(36).slice(2, 10), auto_chave: 'reuniao-mensal:' + hoje.slice(0, 7),
    titulo: 'Reunião de alinhamento mensal: contatar quem ainda não agendou',
    descricao: 'Na última semana do mês acontece a reunião de alinhamento mensal (entrega da pauta do próximo mês). Entre em contato com os clientes que ainda não agendaram e marque o horário com eles.',
    responsavel_id: alvo.id, responsavel_nome: alvo.nome, prazo, status: 'pendente', criado_por: alvo.id
  }], { onConflict: 'auto_chave', ignoreDuplicates: true });
  if (error) throw error;
}

// Cliente novo: nos 30 dias após a assinatura do contrato, cada etapa vira uma demanda de quem tem a função.
// Etapa vencida há mais de 2 dias quando a data é informada não é criada, para não encher a equipe de atrasos antigos.
// Devolve o passo a passo de cada cliente novo para a tela.
const chaveOnb = (cliente, n) => `onboarding:${cliente}:${n}`;
async function onboardingDaEquipe(clientes, hoje) {
  const novos = clientes.map(c => ({ ...c, dia: P.diaDoContrato(c.doc, hoje) })).filter(c => c.dia);
  if (!novos.length) return [];
  const [equipe, linhas] = await Promise.all([
    equipeAtiva(),
    ler(supabase.from('demandas_internas').select('id, auto_chave, status, prazo, responsavel_id, responsavel_nome').in('cliente_id', novos.map(c => c.id)).like('auto_chave', 'onboarding:%'))
  ]);
  const feitas = new Map(linhas.map(l => [l.auto_chave, l])), criar = [];
  for (const c of novos) for (const e of R.ONBOARDING) {
    const chave = chaveOnb(c.id, e.n), prazo = P.somaDias(c.doc.ob.ass, e.dia - 1), l = feitas.get(chave), pronta = e.rz != null && !!c.doc.rz?.d?.[e.rz];
    if (l) {
      // a data da assinatura foi corrigida, ou o mesmo trabalho já foi marcado na reestruturação de perfil
      const muda = l.status === 'concluida' ? {} : { ...(l.prazo !== prazo ? { prazo } : {}), ...(pronta ? { status: 'concluida' } : {}) };
      if (Object.keys(muda).length) { await ler(supabase.from('demandas_internas').update(muda).eq('id', l.id).select('id')); Object.assign(l, muda); }
      continue;
    }
    const p = equipe.find(x => x.funcao === e.funcao);
    if (!p || pronta || prazo < P.somaDias(hoje, -2)) continue;
    criar.push({ id: 'di_' + Math.random().toString(36).slice(2, 12), auto_chave: chave, titulo: `Onboarding (${e.dia}º dia): ${e.titulo}`,
      descricao: 'Cliente novo. Prazo contado da assinatura do contrato. O calendário editorial é entregue no 15º dia, se o cliente cumprir a parte dele.',
      cliente_id: c.id, responsavel_id: p.id, responsavel_nome: p.nome, prazo, status: 'pendente', criado_por: p.id });
  }
  if (!R.DEMANDAS_AUTOMATICAS) criar.length = 0;
  if (criar.length) await ler(supabase.from('demandas_internas').upsert(criar, { onConflict: 'auto_chave', ignoreDuplicates: true }).select('id'));
  criar.forEach(l => feitas.set(l.auto_chave, l));
  return novos.map(c => ({
    id: c.id, nome: c.nome, dia: c.dia, ass: c.doc.ob.ass,
    etapas: R.ONBOARDING.map(e => {
      const l = feitas.get(chaveOnb(c.id, e.n)), p = l ? null : equipe.find(x => x.funcao === e.funcao);
      return { dia: e.dia, data: P.somaDias(c.doc.ob.ass, e.dia - 1), titulo: e.titulo, funcao: e.funcao, quem: l?.responsavel_nome || p?.nome || '', resp: l?.responsavel_id || '',
        status: l?.status || (e.rz != null && c.doc.rz?.d?.[e.rz] ? 'concluida' : '') };
    })
  }));
}
// O projeto e o visual do perfil também são etapas da reestruturação: com as duas abertas, aparece só a da reestruturação
function semRepetir(demandas) {
  const abertas = new Set(demandas.filter(d => d.status !== 'concluida').map(d => /^reestruturacao:(.+):[^:]+:([13])$/.exec(d.auto_chave || '')).filter(Boolean).map(m => `${m[1]}:${m[2] - 1}`));
  return demandas.filter(d => {
    const m = d.status !== 'concluida' && /^onboarding:(.+):(\d+)$/.exec(d.auto_chave || ''), rz = m && R.ONBOARDING[m[2] - 1]?.rz;
    return !m || rz == null || !abertas.has(`${m[1]}:${rz}`);
  });
}

// Reuniões mensais que os clientes marcaram no portal, e quem ainda não marcou a deste mês
async function reunioesMensais(clientes, hoje) {
  const h = (await PN.lerDocs([PN.AGENDA]))[PN.AGENDA]?.dados.h || [], nome = new Map(clientes.map(c => [c.id, c.nome]));
  const marcadas = h.filter(x => nome.has(x.c));
  const jaMarcou = new Set(marcadas.filter(x => x.d.slice(0, 7) === hoje.slice(0, 7)).map(x => x.c));
  return {
    marcadas: marcadas.filter(x => x.d >= hoje).map(x => ({ data: x.d, hora: x.h, cliente: nome.get(x.c), confirmada: !!x.ok, link: x.lk || '' })),
    faltam: clientes.filter(c => !jaMarcou.has(c.id)).map(c => c.nome)
  };
}

// ---------- "Entrar como" ----------
// A administradora entra no acesso de outra pessoa sem saber a senha dela. O acesso dura 1 hora e fica no Histórico.
// Equipe: age como a pessoa, com as permissões dela. Cliente: só visualiza (middleware/portal-auth.js).
router.post('/entrar-como', soAdmin, rota('Não foi possível entrar neste acesso', async (req, res) => {
  const { tipo, id } = req.body || {}, por = { id: req.eu.id, nome: req.eu.nome };
  let dados;
  if (tipo === 'cliente') {
    const c = await ler(supabase.from('clientes').select('id, nome').eq('id', String(id || '')).maybeSingle());
    if (!c) return res.status(404).json({ erro: 'Cliente não encontrado' });
    dados = { cliente_id: c.id, nome: c.nome, tipo: 'cliente' };
  } else {
    const p = await pessoa(String(id || ''));
    if (!p) return res.status(404).json({ erro: 'Pessoa não encontrada' });
    if (p.admin) return res.status(400).json({ erro: 'Não dá para entrar no acesso de uma administradora' });
    dados = { id: p.id, nome: p.nome, papel: p.papel };
  }
  const token = jwt.sign({ ...dados, por }, process.env.JWT_SECRET || 'segredo', { expiresIn: '1h' });
  await registrar(req, 'acesso', tipo === 'cliente' ? 'cliente' : 'usuario', id, `Entrou no acesso de ${dados.nome}`);
  res.set('Cache-Control', 'no-store').json({ token });
}));

// ---------- login e senha da equipe e dos clientes ----------
// Só a administradora consulta e altera. Cada consulta de senha fica no Histórico.
const TABELA = { usuario: 'usuarios', cliente: 'clientes' };
const acesso = express.Router({ mergeParams: true });
router.use('/acesso/:tipo/:id', soAdmin, async (req, res, next) => {
  try {
    const t = Object.hasOwn(TABELA, req.params.tipo) && TABELA[req.params.tipo];
    req.conta = t && await ler(supabase.from(t).select(`id, nome, email, senha_hash${t === 'clientes' ? ', acesso_portal' : ''}`).eq('id', req.params.id).maybeSingle());
    if (!req.conta) return res.status(404).json({ erro: 'Cadastro não encontrado' });
    next();
  } catch (e) {
    if (e.code === '22P02') return res.status(404).json({ erro: 'Cadastro não encontrado' }); // id fora do formato
    falha(res, e, 'Não foi possível carregar o cadastro');
  }
}, acesso);

acesso.get('/', rota('Não foi possível carregar o acesso', async (req, res) => {
  const { tipo } = req.params, c = req.conta, { estado } = await guardadas.consultar(tipo, c.id, c.senha_hash);
  res.json({ nome: c.nome, email: c.email || '', estado, ...(tipo === 'cliente' ? { liberado: !!c.acesso_portal } : {}) });
}));

acesso.post('/ver', rota('Não foi possível mostrar a senha', async (req, res) => {
  const { tipo } = req.params, c = req.conta, { senha } = await guardadas.consultar(tipo, c.id, c.senha_hash);
  if (senha === undefined) return res.status(404).json({ erro: 'Esta senha não está guardada. Crie uma nova.' });
  await registrar(req, 'acesso', tipo, c.id, `Viu a senha de entrada de ${c.nome}`);
  res.set('Cache-Control', 'no-store').json({ senha });
}));

acesso.put('/', rota('Não foi possível salvar o acesso', async (req, res) => {
  const { tipo } = req.params, c = req.conta, senha = String(req.body?.senha || ''), email = String(req.body?.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ erro: 'Informe um e-mail válido' });
  if (senha && senha.length < 6) return res.status(400).json({ erro: 'A senha deve ter pelo menos 6 caracteres' });
  const muda = {}, feito = [];
  if (email !== String(c.email || '').toLowerCase()) { muda.email = email; feito.push('o e-mail'); }
  if (senha) { muda.senha_hash = await bcrypt.hash(senha, 10); feito.push('a senha'); }
  if (tipo === 'cliente' && typeof req.body.liberado === 'boolean' && req.body.liberado !== !!c.acesso_portal) {
    muda.acesso_portal = req.body.liberado; feito.push(req.body.liberado ? 'o acesso (liberado)' : 'o acesso (bloqueado)');
  }
  if (feito.length) {
    const { error } = await supabase.from(TABELA[tipo]).update(muda).eq('id', c.id);
    if (error?.code === '23505') return res.status(409).json({ erro: 'Este e-mail já é usado em outro cadastro' });
    if (error) throw error;
    await registrar(req, 'atualizado', tipo, c.id, `Alterou ${feito.join(' e ')} de entrada de ${c.nome}`);
  }
  const guardada = senha ? await guardadas.guardar(tipo, c.id, senha, muda.senha_hash) : null;
  res.json({ mudou: feito.length > 0, guardada });
}));

// ---------- tudo o que a pessoa precisa ao abrir ----------
router.get('/', rota('Não foi possível carregar o portal', async (req, res) => {
  const { eu, alvo } = req, hoje = R.hojeISO();
  if (alvo.id === eu.id) await demandaDaReuniao(alvo);
  const clientes = await clientesComDocs(), novos = await onboardingDaEquipe(clientes, hoje);
  const [demandas, lembretes, equipe] = await Promise.all([
    ler(supabase.from('demandas_internas').select(DEM).eq('responsavel_id', alvo.id).order('prazo')),
    // lembretes são particulares: em "Ver como" e "Entrar como" não vão para a tela
    alvo.id === eu.id && !req.usuario.por ? ler(supabase.from('colab_lembretes').select('id, texto, data, concluido').eq('usuario_id', eu.id).order('data')) : [],
    eu.gestao ? equipeAtiva() : []
  ]);
  res.json({
    hoje, eu: { id: eu.id, nome: eu.nome, admin: eu.admin, gestao: eu.gestao }, por: req.usuario.por?.nome || '', alvo, prazo: R.prazoDaFuncao(alvo.funcao, hoje),
    novos, automaticas: R.DEMANDAS_AUTOMATICAS, clientes: clientes.map(c => ({ id: c.id, nome: c.nome, ...R.resumoDoCliente(c.doc, hoje) })),
    trabalho: R.trabalhoDaFuncao(alvo.funcao, clientes), demandas: semRepetir(demandas), lembretes, equipe, reunioes: await reunioesMensais(clientes, hoje)
  });
}));

// ---------- demandas ----------
router.get('/demandas', soGestao, rota('Não foi possível carregar as demandas', async (req, res) => {
  res.json(semRepetir(await ler(supabase.from('demandas_internas').select(DEM).order('prazo'))));
}));

router.post('/demandas', soGestao, rota('Não foi possível criar a demanda', async (req, res) => {
  const { titulo, descricao, cliente_id, responsavel_id, prazo } = req.body || {};
  if (!titulo?.trim()) return res.status(400).json({ erro: 'Escreva a demanda' });
  if (!dataValida(prazo)) return res.status(400).json({ erro: 'Informe o prazo' });
  const resp = responsavel_id && await ler(supabase.from('usuarios').select('id, nome').eq('id', responsavel_id).maybeSingle());
  if (!resp) return res.status(400).json({ erro: 'Escolha o responsável' });
  const d = await ler(supabase.from('demandas_internas').insert([{
    id: 'di_' + Math.random().toString(36).slice(2, 10), titulo: titulo.trim(),
    descricao: descricao?.trim() || titulo.trim(), // a dashboard anterior mostra só a descrição
    cliente_id: cliente_id || null, responsavel_id: resp.id, responsavel_nome: resp.nome, prazo, status: 'pendente', criado_por: req.eu.id
  }]).select(DEM).single());
  await registrar(req, 'criado', 'demanda_interna', d.id, `Criou a demanda "${d.titulo}" para ${resp.nome}`);
  res.status(201).json(d);
}));

// Demanda automática da reestruturação de perfil: concluir aqui marca a etapa no portal do cliente
async function concluirReestruturacao(d, quem) {
  const o = /^onboarding:(.+):(\d+)$/.exec(d.auto_chave || ''), rz = o && R.ONBOARDING[o[2] - 1]?.rz;
  const m = rz != null ? [0, o[1], null, rz + 1] : /^reestruturacao:(.+):([^:]+):([135])$/.exec(d.auto_chave || '');
  if (!m) return;
  const hoje = R.hojeISO(), etapa = +m[3] - 1;
  const r = await PN.alterarDoc(m[1], quem, (doc, existe) => {
    if (!existe || !doc.rz?.d || (m[2] ? (doc.rz.brf || 'inicio') !== m[2] : etapa ? !doc.rz.d[etapa - 1] : !doc.rz.brf) || doc.rz.d[etapa]) return { igual: true };
    doc.rz.d[etapa] = hoje;
    P.avancarReestruturacao(doc, hoje);
  }, PN.lerPortais);
  if (r.versao) await PN.demandasDaReestruturacao(m[1], r.dados);
}

// Quem recebeu a demanda aceita e conclui
router.patch('/demandas/:id', rota('Não foi possível atualizar a demanda', async (req, res) => {
  const { status } = req.body || {};
  if (!['aceita', 'concluida'].includes(status)) return res.status(400).json({ erro: 'Situação inválida' });
  // as etapas do onboarding a gestão também pode concluir, porque não são excluídas
  let q = supabase.from('demandas_internas').update({ status }).eq('id', req.params.id);
  q = req.eu.gestao && status === 'concluida' ? q.or(`responsavel_id.eq.${req.eu.id},auto_chave.like.onboarding:*`) : q.eq('responsavel_id', req.eu.id);
  const [d] = await ler(q.select(DEM));
  if (!d) return res.status(404).json({ erro: 'Demanda não encontrada' });
  await registrar(req, 'atualizado', 'demanda_interna', d.id, `${status === 'concluida' ? 'Concluiu' : 'Aceitou'} a demanda "${d.titulo || d.descricao}"`);
  if (status === 'concluida') await concluirReestruturacao(d, req.usuario.por ? req.usuario.quem : req.eu.nome);
  res.json(d);
}));

router.delete('/demandas/:id', soGestao, rota('Não foi possível excluir a demanda', async (req, res) => {
  const alvo = await ler(supabase.from('demandas_internas').select('auto_chave').eq('id', req.params.id).maybeSingle());
  if (/^onboarding:/.test(alvo?.auto_chave || '')) return res.status(400).json({ erro: 'As etapas do onboarding são automáticas. Se já foi resolvida, marque como concluída.' });
  const [d] = await ler(supabase.from('demandas_internas').delete().eq('id', req.params.id).select(DEM));
  if (!d) return res.status(404).json({ erro: 'Demanda não encontrada' });
  await registrar(req, 'excluido', 'demanda_interna', d.id, `Excluiu a demanda "${d.titulo || d.descricao}" de ${d.responsavel_nome || 'alguém'}`);
  res.json({ ok: true });
}));

// Anexo de demanda criada na dashboard anterior (fica fora da lista por ser pesado)
router.get('/demandas/:id/anexo', rota('Não foi possível abrir o anexo', async (req, res) => {
  const d = await ler(supabase.from('demandas_internas').select('responsavel_id, anexo_nome, anexo_b64').eq('id', req.params.id).maybeSingle());
  if (!d?.anexo_b64 || (!req.eu.gestao && d.responsavel_id !== req.eu.id)) return res.status(404).json({ erro: 'Anexo não encontrado' });
  res.json({ nome: d.anexo_nome, dados: d.anexo_b64 });
}));

// ---------- lembretes ----------
router.use('/lembretes', (req, res, next) => req.usuario.por ? res.status(403).json({ erro: 'Os lembretes são particulares desta pessoa' }) : next());
router.post('/lembretes', rota('Não foi possível salvar o lembrete', async (req, res) => {
  const texto = String(req.body?.texto || '').trim();
  if (!texto) return res.status(400).json({ erro: 'Escreva o lembrete' });
  if (texto.length > 500) return res.status(400).json({ erro: 'O lembrete pode ter até 500 letras' });
  const data = req.body.data || R.hojeISO();
  if (!dataValida(data)) return res.status(400).json({ erro: 'Data inválida' });
  res.status(201).json(await ler(supabase.from('colab_lembretes').insert([{ usuario_id: req.eu.id, texto, data }]).select('id, texto, data, concluido').single()));
}));

router.patch('/lembretes/:id', rota('Não foi possível salvar o lembrete', async (req, res) => {
  const [l] = await ler(supabase.from('colab_lembretes').update({ concluido: !!req.body?.concluido })
    .eq('id', req.params.id).eq('usuario_id', req.eu.id).select('id, texto, data, concluido'));
  if (!l) return res.status(404).json({ erro: 'Lembrete não encontrado' });
  res.json(l);
}));

// ---------- dashboard da gestão ----------
router.get('/dashboard', soGestao, rota('Não foi possível carregar o Dashboard', async (req, res) => {
  const hoje = R.hojeISO();
  const [clientes, demandas] = await Promise.all([
    clientesComDocs(),
    ler(supabase.from('demandas').select('cliente_id, data, descricao, titulo, postado, status_id, status(nome), formatos(nome)'))
  ]);
  const nomeSit = { pend: 'Pendente', and: 'Em andamento', ok: 'Concluída', atr: 'Atrasada' };
  res.json(clientes.map(c => ({
    id: c.id, nome: c.nome,
    itens: [
      ...R.itensDoPainel(c.doc, hoje).map(i => ({ ...i, rotulo: nomeSit[i.sit] })),
      // demandas lançadas na dashboard anterior continuam aparecendo
      ...demandas.filter(d => d.cliente_id === c.id).map(d => {
        const sit = d.postado || d.status_id === 's_concl' ? 'ok' : d.data < hoje ? 'atr' : d.status_id === 's2' ? 'pend' : 'and';
        return { data: d.data, sit, rotulo: sit === 'ok' || sit === 'atr' ? nomeSit[sit] : d.status?.nome || nomeSit[sit],
          titulo: [d.formatos?.nome, d.titulo || d.descricao].filter(Boolean).join(' · ') || 'Demanda' };
      })
    ].sort((a, b) => a.data.localeCompare(b.data))
  })));
}));

// ---------- pagamentos por pauta ----------
const PG = 'id, funcionario_id, cliente_id, tipo, quantidade, inicio, fim, valor, status, pago_em, clientes(nome), funcionarios(nome)';
const nomeDoItem = p => ({
  pauta: `Pauta · ${p.clientes?.nome || ''}`, trafego: `Tráfego pago · ${p.clientes?.nome || ''}`,
  videos: `${p.quantidade} ${p.quantidade === 1 ? 'vídeo entregue' : 'vídeos entregues'}${p.clientes?.nome ? ' · ' + p.clientes.nome : ''}`,
  fixo: 'Valor fixo', magic: 'Magic Number'
})[p.tipo];
const paraTela = p => ({ id: p.id, funcionario_id: p.funcionario_id, pessoa: p.funcionarios?.nome || '', tipo: p.tipo, item: nomeDoItem(p),
  inicio: p.inicio, fim: p.fim, valor: Number(p.valor), status: p.status, pago_em: p.pago_em });

// Meu financeiro: sempre da própria pessoa (ou de quem a administradora está vendo)
router.get('/financeiro', rota('Não foi possível carregar o financeiro', async (req, res) => {
  const f = req.alvo.funcionario;
  if (!f) return res.json({ cadastrado: false, combinado: null, pagamentos: [] });
  const [combinado, pagamentos] = await Promise.all([
    ler(supabase.from('colab_valores').select('unidade, valor').eq('funcionario_id', f.id).maybeSingle()),
    ler(supabase.from('colab_pagamentos').select(PG).eq('funcionario_id', f.id).order('inicio', { ascending: false }))
  ]);
  res.json({ cadastrado: true, combinado: combinado && { ...combinado, valor: Number(combinado.valor) }, pagamentos: pagamentos.map(paraTela) });
}));

router.get('/pagamentos', soAdmin, rota('Não foi possível carregar os pagamentos', async (req, res) => {
  const [pagamentos, pessoas, valores] = await Promise.all([
    ler(supabase.from('colab_pagamentos').select(PG).order('criado_em', { ascending: false })),
    ler(supabase.from('funcionarios').select('id, nome, cargo, status').order('nome')),
    ler(supabase.from('colab_valores').select('funcionario_id, unidade, valor'))
  ]);
  const v = new Map(valores.map(x => [x.funcionario_id, x]));
  res.json({
    pagamentos: pagamentos.map(paraTela),
    pessoas: pessoas.filter(p => p.status !== 'inativo').map(p => ({ id: p.id, nome: p.nome, cargo: p.cargo || '', funcao: R.funcaoDe(null, p.cargo),
      unidade: v.get(p.id)?.unidade || null, valor: v.has(p.id) ? Number(v.get(p.id).valor) : null }))
  });
}));

router.put('/valores/:funcionarioId', soAdmin, rota('Não foi possível salvar o valor', async (req, res) => {
  const { unidade } = req.body || {}, valor = Number(req.body?.valor);
  if (!['pauta', 'vídeo', 'cliente', 'mês'].includes(unidade)) return res.status(400).json({ erro: 'Escolha como a pessoa recebe' });
  if (!Number.isFinite(valor) || valor < 0) return res.status(400).json({ erro: 'Informe o valor' });
  const f = await ler(supabase.from('funcionarios').select('nome').eq('id', req.params.funcionarioId).maybeSingle());
  if (!f) return res.status(404).json({ erro: 'Pessoa não encontrada' });
  await ler(supabase.from('colab_valores').upsert([{ funcionario_id: req.params.funcionarioId, unidade, valor, atualizado_em: new Date().toISOString() }]).select('funcionario_id'));
  await registrar(req, 'atualizado', 'colab_valor', req.params.funcionarioId, `Alterou o valor combinado de ${f.nome}`);
  res.json({ ok: true });
}));

router.post('/pagamentos', soAdmin, rota('Não foi possível lançar', async (req, res) => {
  const { funcionario_id, cliente_id, tipo, inicio, fim } = req.body || {};
  const valor = Number(req.body?.valor), quantidade = Number(req.body?.quantidade ?? 1);
  if (!funcionario_id) return res.status(400).json({ erro: 'Escolha a pessoa' });
  if (!['pauta', 'trafego', 'videos', 'fixo', 'magic'].includes(tipo)) return res.status(400).json({ erro: 'Escolha o que será pago' });
  if (['pauta', 'trafego'].includes(tipo) && !cliente_id) return res.status(400).json({ erro: 'Escolha o cliente' });
  if (!dataValida(inicio) || !dataValida(fim) || fim < inicio) return res.status(400).json({ erro: 'Confira o período' });
  if (!Number.isFinite(valor) || valor <= 0) return res.status(400).json({ erro: 'Informe o valor' });
  if (!Number.isInteger(quantidade) || quantidade < 1) return res.status(400).json({ erro: 'Confira a quantidade' });
  const { data, error } = await supabase.from('colab_pagamentos').insert([{
    funcionario_id, tipo, inicio, fim, valor, quantidade: tipo === 'videos' ? quantidade : 1,
    cliente_id: ['fixo', 'magic'].includes(tipo) ? null : cliente_id || null,
    status: tipo === 'magic' ? 'em_andamento' : 'a_receber', criado_por: req.eu.id
  }]).select(PG).single();
  if (error?.message?.includes('PAUTA_DUPLICADA')) return res.status(409).json({ erro: 'Bloqueado: esta pessoa já tem um lançamento igual neste período. A mesma pauta não pode ser paga duas vezes.' });
  if (error) throw error;
  const p = paraTela(data);
  await registrar(req, 'criado', 'colab_pagamento', p.id, `Lançou: ${p.pessoa} · ${p.item}`);
  res.status(201).json(p);
}));

// Cada passo só vale a partir do anterior, para um clique repetido não mudar a data de um pagamento já feito
const PASSOS = { a_receber: 'em_andamento', pago: 'a_receber' };
router.patch('/pagamentos/:id', soAdmin, rota('Não foi possível registrar', async (req, res) => {
  const { status } = req.body || {};
  if (!PASSOS[status]) return res.status(400).json({ erro: 'Situação inválida' });
  const [d] = await ler(supabase.from('colab_pagamentos').update({ status, pago_em: status === 'pago' ? R.hojeISO() : null })
    .eq('id', req.params.id).eq('status', PASSOS[status]).select(PG));
  if (!d) return res.status(409).json({ erro: 'Este item já foi atualizado. Recarregue a página.' });
  const p = paraTela(d);
  await registrar(req, 'atualizado', 'colab_pagamento', p.id, `${status === 'pago' ? 'Marcou como pago' : 'Confirmou o Magic Number'}: ${p.pessoa} · ${p.item}`);
  res.json(p);
}));

// Só o que ainda não foi pago pode ser retirado, e fica no Histórico
router.delete('/pagamentos/:id', soAdmin, rota('Não foi possível excluir', async (req, res) => {
  const [d] = await ler(supabase.from('colab_pagamentos').delete().eq('id', req.params.id).neq('status', 'pago').select(PG));
  if (!d) return res.status(409).json({ erro: 'Um pagamento já feito não pode ser excluído.' });
  const p = paraTela(d);
  await registrar(req, 'excluido', 'colab_pagamento', p.id, `Excluiu o lançamento: ${p.pessoa} · ${p.item} · ${p.inicio} a ${p.fim}`);
  res.json({ ok: true });
}));

router.get('/historico', soAdmin, rota('Não foi possível carregar o histórico', async (req, res) => {
  res.json(await ler(supabase.from('historico').select('criado_em, usuario_nome, descricao').order('criado_em', { ascending: false }).limit(500)));
}));

module.exports = router;
