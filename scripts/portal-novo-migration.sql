-- ============================================================
-- PORTAL DO CLIENTE (NOVO) - rodar no SQL Editor do Supabase
--
-- Guarda o estado do portal novo (/portal-novo) de cada cliente:
-- quadros (calendário, tráfego, perfil), cartões, comentários,
-- notas, avaliações, indicações etc., num documento JSON por cliente.
--   chave = id do cliente (tabela clientes)
--   chave = '_global' -> configurações gerais (link do vídeo do tour,
--                        link da página de agendamento do Google Agenda)
-- "versao" evita que uma pessoa sobrescreva o que outra acabou de salvar.
-- Os arquivos vão para o bucket "Portal" que já existe, na pasta portal-novo/.
-- Não altera nenhuma tabela do portal atual.
-- ============================================================

CREATE TABLE IF NOT EXISTS portal_novo_docs (
  chave         TEXT PRIMARY KEY,
  dados         JSONB NOT NULL DEFAULT '{}'::jsonb,
  versao        INTEGER NOT NULL DEFAULT 1,
  atualizado_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  atualizado_por TEXT
);

ALTER TABLE portal_novo_docs DISABLE ROW LEVEL SECURITY;
