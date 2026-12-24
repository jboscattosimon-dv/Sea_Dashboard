// Cifra o que precisa ser lido depois (senhas), com AES-256-GCM.
// A chave ACESSOS_CHAVE só existe no servidor. Se ela mudar, o que foi guardado antes não abre mais.
const crypto = require('crypto');

const chave = () => (process.env.ACESSOS_CHAVE ? crypto.createHash('sha256').update(process.env.ACESSOS_CHAVE).digest() : null);
const ligado = () => !!chave();

function cifrar(x) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', chave(), iv);
  const t = Buffer.concat([c.update(String(x), 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), t].map(b => b.toString('base64')).join('.');
}

function decifrar(x) {
  const [iv, tag, t] = String(x).split('.').map(b => Buffer.from(b, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', chave(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(t), d.final()]).toString('utf8');
}

module.exports = { ligado, cifrar, decifrar };
