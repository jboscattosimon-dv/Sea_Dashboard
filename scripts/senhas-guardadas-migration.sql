-- Cópia cifrada das senhas de entrada (equipe e clientes), para a administradora consultar no Cadastro.
-- Rodar uma vez no SQL Editor do Supabase, antes de publicar. Pode ser repetido sem problema.
-- Precisa da variável ACESSOS_CHAVE no servidor. Sem ela, a senha pode ser trocada, mas não consultada.
CREATE TABLE IF NOT EXISTS senhas_guardadas (
  chave         TEXT PRIMARY KEY,          -- 'usuario:<id>' ou 'cliente:<id>'
  cifra         TEXT NOT NULL,             -- AES-256-GCM (cofre.js)
  marca         TEXT NOT NULL,             -- sha256 do senha_hash da época; se não bater, a senha mudou
  atualizada_em TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE senhas_guardadas DISABLE ROW LEVEL SECURITY;
