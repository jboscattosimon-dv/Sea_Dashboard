const express = require('express');
const supabase = require('../supabase');
const authMiddleware = require('../middleware/auth');
const adminAuth = require('../middleware/admin');
const router = express.Router();

router.use(authMiddleware);

// Só a administradora vê e limpa o Histórico (conferido no banco). Registrar continua aberto à equipe.
router.get('/', adminAuth, async (req, res) => {
  const { data, error } = await supabase
    .from('historico')
    .select('*')
    .order('criado_em', { ascending: false })
    .limit(500);
  if (error) return res.status(500).json({ erro: error.message });
  res.json(data);
});

router.delete('/', adminAuth, async (req, res) => {
  const { error } = await supabase.from('historico').delete().neq('id', '');
  if (error) return res.status(400).json({ erro: error.message });
  res.json({ mensagem: 'Histórico limpo' });
});

router.post('/', async (req, res) => {
  const { tipo, entidade, entidade_id, descricao } = req.body;
  const id = 'h_' + Math.random().toString(36).slice(2, 10);
  const { data, error } = await supabase
    .from('historico')
    .insert([{
      id,
      tipo,
      entidade,
      entidade_id: entidade_id || null,
      descricao: descricao || null,
      usuario_nome: req.usuario.quem
    }])
    .select()
    .single();
  if (error) return res.status(400).json({ erro: error.message });
  res.status(201).json(data);
});

module.exports = router;
