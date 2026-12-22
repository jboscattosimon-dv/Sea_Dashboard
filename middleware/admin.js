const supabase = require('../supabase');

// Só administradores. Usar depois de middleware/auth.js.
// Confere o papel no banco, e não no token: o token vale 8h e pode estar desatualizado.
module.exports = async (req, res, next) => {
  const { data, error } = await supabase
    .from('usuarios').select('papel').eq('id', req.usuario.id).maybeSingle();
  if (error) return res.status(500).json({ erro: 'Não foi possível conferir a sua permissão. Tente de novo.' });
  if (data?.papel !== 'admin') return res.status(403).json({ erro: 'Só administradores podem alterar contas da equipe.' });
  next();
};
