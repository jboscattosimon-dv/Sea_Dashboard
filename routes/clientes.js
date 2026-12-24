const express = require('express');
const supabase = require('../supabase');
const authMiddleware = require('../middleware/auth');
const guardadas = require('../senhas-guardadas');
const router = express.Router();

router.use(authMiddleware);

// O senha_hash da entrada do cliente nunca sai do servidor.
const semSenha = ({ senha_hash, ...c }) => c;

router.get('/', async (req, res) => {
  const { data, error } = await supabase.from('clientes').select('*').order('nome');
  if (error) return res.status(500).json({ erro: error.message });
  res.json(data.map(semSenha));
});

router.post('/', async (req, res) => {
  const { nome, responsavel_id } = req.body;
  const { data, error } = await supabase.from('clientes').insert([{ nome, responsavel_id: responsavel_id || null }]).select().single();
  if (error) return res.status(400).json({ erro: error.message });
  res.status(201).json(semSenha(data));
});

router.put('/:id', async (req, res) => {
  const { nome, responsavel_id } = req.body;
  const updates = { nome };
  if (responsavel_id !== undefined) updates.responsavel_id = responsavel_id || null;
  const { data, error } = await supabase.from('clientes').update(updates).eq('id', req.params.id).select().single();
  if (error) return res.status(400).json({ erro: error.message });
  res.json(semSenha(data));
});

router.delete('/:id', async (req, res) => {
  const { error } = await supabase.from('clientes').delete().eq('id', req.params.id);
  if (error) return res.status(400).json({ erro: error.message });
  await guardadas.esquecer('cliente', req.params.id);
  res.json({ mensagem: 'Cliente removido' });
});

module.exports = router;
