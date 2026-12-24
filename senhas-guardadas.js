// Cópia cifrada das senhas de entrada (equipe e clientes), para a administradora poder consultar.
// O login continua conferindo só o senha_hash (bcrypt). Tabela: scripts/senhas-guardadas-migration.sql.
// Junto da cópia fica uma marca do senha_hash daquele momento: se a senha for trocada por qualquer
// outro caminho ("Esqueci minha senha", banco), a marca deixa de bater e a cópia antiga não é mostrada.
const crypto = require('crypto');
const supabase = require('./supabase');
const cofre = require('./cofre');

const chave = (tipo, id) => `${tipo}:${id}`;
const marca = hash => crypto.createHash('sha256').update(String(hash)).digest('hex');

// Nunca impede a troca da senha: sem a chave ou sem a tabela, a senha muda e só não fica guardada.
async function guardar(tipo, id, senha, hash) {
  if (!cofre.ligado()) return false;
  const { error } = await supabase.from('senhas_guardadas').upsert([{
    chave: chave(tipo, id), cifra: cofre.cifrar(senha), marca: marca(hash), atualizada_em: new Date().toISOString()
  }], { onConflict: 'chave' });
  if (error) console.error('[senhas guardadas]', error.message);
  return !error;
}

// { estado: 'sem_senha' | 'desligado' | 'nao_guardada' | 'mudou' | 'guardada', senha? }
async function consultar(tipo, id, hash) {
  if (!hash) return { estado: 'sem_senha' };
  if (!cofre.ligado()) return { estado: 'desligado' };
  const { data, error } = await supabase.from('senhas_guardadas').select('cifra, marca').eq('chave', chave(tipo, id)).maybeSingle();
  if (error) { console.error('[senhas guardadas]', error.message); return { estado: 'desligado' }; }
  if (!data) return { estado: 'nao_guardada' };
  if (data.marca !== marca(hash)) return { estado: 'mudou' };
  try { return { estado: 'guardada', senha: cofre.decifrar(data.cifra) }; } catch { return { estado: 'nao_guardada' }; }
}

async function esquecer(tipo, id) {
  const { error } = await supabase.from('senhas_guardadas').delete().eq('chave', chave(tipo, id));
  if (error) console.error('[senhas guardadas]', error.message);
}

module.exports = { guardar, consultar, esquecer };
