// Portal do Cliente (novo) - servido em /portal-novo, não substitui o /portal atual.
// Cada cliente tem um documento JSON em portal_novo_docs (ver scripts/portal-novo-migration.sql).
// A equipe (login da dashboard) vê e edita todos; o cliente (login do portal) só o próprio,
// sem rascunhos nem anotações internas, e o servidor protege os campos que só a equipe altera.
const express = require('express');
const supabase = require('../supabase');
const authMiddleware = require('../middleware/auth');
const portalAuth = require('../middleware/portal-auth');

const BUCKET = 'Portal';
const GLOBAL = '_global';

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

// ---------- o que o cliente não vê / não altera ----------
const QUADROS = [d => d, d => d.pf, d => d.tf];

function paraCliente(dados) {
  if (!dados) return dados;
  const d = JSON.parse(JSON.stringify(dados));
  QUADROS.forEach(q => {
    const b = q(d);
    if (!b || !Array.isArray(b.cs)) return;
    b.cs = b.cs.filter(c => !c.rasc).map(c => { const { an, oi, ...resto } = c; return resto; });
  });
  return d;
}

function mesclarDoCliente(guardado, novo) {
  if (!guardado) return null; // a equipe cria o portal antes do cliente salvar
  const d = JSON.parse(JSON.stringify(novo || {}));
  const g = guardado;
  // campos que só a equipe altera
  ['ls', 'st', 'ini', 'vto', 'pg', 'av', 'tf2', 'ini2'].forEach(k => { if (k in g) d[k] = g[k]; else delete d[k]; });
  d.pr = { ...(g.pr || {}), refs: Array.isArray(d.pr?.refs) ? d.pr.refs : (g.pr?.refs || []) };
  d.ind = (Array.isArray(d.ind) ? d.ind : []).map((x, i) => ({ n: String(x?.n || ''), ok: g.ind?.[i]?.ok ? 1 : 0 }));
  d.nt = (Array.isArray(d.nt) ? d.nt : []).map(n => {
    const v = (g.nt || []).find(o => o.id === n.id);
    return { ...n, ok: v ? v.ok : 0 };
  });
  [null, 'pf', 'tf'].forEach(k => {
    const bg = k ? g[k] : g;
    if (!bg) return;
    if (k && (!d[k] || typeof d[k] !== 'object')) d[k] = { cs: [] };
    const bn = k ? d[k] : d;
    if (k) bn.ls = bg.ls;
    const porId = new Map((bg.cs || []).map(c => [c.id, c]));
    const vistos = new Set();
    const cs = [];
    (Array.isArray(bn.cs) ? bn.cs : []).forEach(c => {
      const o = porId.get(c.id);
      if (!o || o.rasc || vistos.has(c.id)) return; // cliente não cria cartões nem mexe em rascunhos
      vistos.add(c.id);
      cs.push({ ...c, an: o.an || [], oi: o.oi || '', rasc: 0 });
    });
    (bg.cs || []).forEach(c => { if (!vistos.has(c.id)) cs.push(c); });
    bn.cs = cs;
  });
  return d;
}

async function urlDeEnvio(pasta, nome) {
  const limpo = String(nome || 'arquivo').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(-80);
  const caminho = `portal-novo/${pasta}/${Date.now()}_${Math.random().toString(36).slice(2, 8)}_${limpo}`;
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUploadUrl(caminho);
  if (error) throw error;
  const { data: pub } = supabase.storage.from(BUCKET).getPublicUrl(caminho);
  return { envio: data.signedUrl, url: pub.publicUrl };
}

const falha = (res, e, msg) => { console.error('[portal-novo]', msg, e?.message || e); res.status(500).json({ erro: msg }); };

// ---------- equipe ----------
const equipe = express.Router();
equipe.use(authMiddleware);
equipe.use((req, res, next) => {
  if (req.usuario?.tipo === 'cliente') return res.status(403).json({ erro: 'Acesso restrito à equipe' });
  next();
});

equipe.get('/', async (req, res) => {
  try {
    const { data: clientes, error } = await supabase.from('clientes').select('id, nome').order('nome');
    if (error) throw error;
    const docs = await lerDocs([GLOBAL, ...clientes.map(c => c.id)]);
    res.json({
      usuario: { nome: req.usuario.nome, papel: req.usuario.papel },
      global: docs[GLOBAL] ? { dados: docs[GLOBAL].dados, versao: docs[GLOBAL].versao } : { dados: {}, versao: 0 },
      clientes: clientes.map(c => ({ id: c.id, nome: c.nome, dados: docs[c.id]?.dados || null, versao: docs[c.id]?.versao || 0 }))
    });
  } catch (e) { falha(res, e, 'Erro ao carregar o portal'); }
});

equipe.put('/docs/:chave', async (req, res) => {
  const { chave } = req.params;
  const { dados, versao } = req.body || {};
  if (!dados || typeof dados !== 'object') return res.status(400).json({ erro: 'Dados inválidos' });
  try {
    if (chave !== GLOBAL) {
      const { data: c } = await supabase.from('clientes').select('id').eq('id', chave).maybeSingle();
      if (!c) return res.status(404).json({ erro: 'Cliente não encontrado' });
    }
    const r = await salvarDoc(chave, dados, +versao || 0, req.usuario.nome || 'equipe');
    if (r.conflito) return res.status(409).json({ erro: 'Atualizado por outra pessoa', atual: r.atual });
    res.json({ versao: r.versao });
  } catch (e) { falha(res, e, 'Erro ao salvar'); }
});

equipe.post('/upload-url', async (req, res) => {
  try { res.json(await urlDeEnvio(String(req.body?.cliente || 'geral').replace(/[^a-zA-Z0-9_-]/g, ''), req.body?.nome)); }
  catch (e) { falha(res, e, 'Erro ao preparar o envio do arquivo'); }
});

// ---------- cliente ----------
const cliente = express.Router();
cliente.use(portalAuth);

cliente.get('/', async (req, res) => {
  try {
    const id = req.cliente.cliente_id;
    const { data: c, error } = await supabase.from('clientes').select('id, nome').eq('id', id).maybeSingle();
    if (error) throw error;
    if (!c) return res.status(404).json({ erro: 'Cliente não encontrado' });
    const docs = await lerDocs([GLOBAL, id]);
    res.json({
      global: { dados: docs[GLOBAL]?.dados || {}, versao: 0 },
      cliente: { id: c.id, nome: c.nome, dados: paraCliente(docs[id]?.dados || null), versao: docs[id]?.versao || 0 }
    });
  } catch (e) { falha(res, e, 'Erro ao carregar o portal'); }
});

cliente.put('/', async (req, res) => {
  const id = req.cliente.cliente_id;
  const { dados, versao } = req.body || {};
  if (!dados || typeof dados !== 'object') return res.status(400).json({ erro: 'Dados inválidos' });
  try {
    const atual = (await lerDocs([id]))[id];
    if (!atual) return res.status(409).json({ erro: 'O portal ainda está sendo preparado pela equipe' });
    if (atual.versao !== +versao) return res.status(409).json({ erro: 'Atualizado por outra pessoa', atual: { ...atual, dados: paraCliente(atual.dados) } });
    const r = await salvarDoc(id, mesclarDoCliente(atual.dados, dados), atual.versao, 'cliente: ' + (req.cliente.nome || id));
    if (r.conflito) return res.status(409).json({ erro: 'Atualizado por outra pessoa', atual: r.atual && { ...r.atual, dados: paraCliente(r.atual.dados) } });
    res.json({ versao: r.versao });
  } catch (e) { falha(res, e, 'Erro ao salvar'); }
});

cliente.post('/upload-url', async (req, res) => {
  try { res.json(await urlDeEnvio(req.cliente.cliente_id, req.body?.nome)); }
  catch (e) { falha(res, e, 'Erro ao preparar o envio do arquivo'); }
});

module.exports = { equipe, cliente, paraCliente, mesclarDoCliente };
