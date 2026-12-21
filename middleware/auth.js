const jwt = require('jsonwebtoken');

module.exports = (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ erro: 'Token não fornecido' });

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET || 'segredo');
    // o login do Portal do Cliente usa o mesmo segredo; o token de cliente não pode abrir as rotas da equipe
    if (decoded.tipo === 'cliente') return res.status(403).json({ erro: 'Acesso restrito à equipe' });
    req.usuario = decoded;
    next();
  } catch {
    res.status(401).json({ erro: 'Token inválido' });
  }
};
