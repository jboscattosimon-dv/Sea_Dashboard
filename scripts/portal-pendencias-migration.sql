-- ============================================================
-- HISTÓRICO DE PENDÊNCIAS DO CLIENTE - rodar no SQL Editor do Supabase
--
-- portal_pendencias: uma linha para cada coisa que a SEA pediu ao cliente
-- (aprovar, gravar, enviar...), com a data do pedido, o prazo e a data em
-- que ele respondeu. Serve de registro: nada é apagado, e o que já foi
-- registrado (pedido, prazo vencido, acontecimentos) não pode ser reescrito.
--   chave = de onde veio a pendência, para nunca registrar duas vezes
--   fim   = entregue   -> o cliente aprovou, pediu alteração ou enviou
--           retirada   -> a equipe tirou o pedido (arquivou, excluiu, publicou sem resposta)
--           dispensada -> a gestão dispensou o cliente, com motivo
-- portal_acessos: os dias em que o cliente entrou no portal.
-- Não altera nenhuma tabela existente.
-- ============================================================

CREATE TABLE IF NOT EXISTS portal_pendencias (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cliente_id    TEXT NOT NULL,          -- sem chave estrangeira: o registro fica mesmo se o cliente sair do cadastro
  cliente_nome  TEXT NOT NULL,
  chave         TEXT NOT NULL UNIQUE,
  base          TEXT NOT NULL,
  origem        TEXT NOT NULL CHECK (origem IN ('portal', 'manual')),
  tipo          TEXT NOT NULL,
  titulo        TEXT NOT NULL,
  detalhe       TEXT NOT NULL DEFAULT '',
  pauta         DATE,                   -- data da postagem do conteúdo
  pedido_em     TIMESTAMPTZ NOT NULL,
  prazo         DATE,                   -- vazio = pedido sem prazo válido
  prazo_padrao  DATE,                   -- o prazo normal do portal, quando o pedido saiu depois dele
  prazo_manual  BOOLEAN NOT NULL DEFAULT FALSE,
  recusa_em     DATE,                   -- o cliente avisou que não vai fazer
  fim           TEXT CHECK (fim IN ('entregue', 'retirada', 'dispensada')),
  fim_em        TIMESTAMPTZ,
  fim_como      TEXT,
  fim_por       TEXT,
  fim_manual    BOOLEAN NOT NULL DEFAULT FALSE,
  eventos       JSONB NOT NULL DEFAULT '[]'::jsonb,
  versao        INTEGER NOT NULL DEFAULT 1,
  criado_em     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  criado_por    TEXT NOT NULL,
  CHECK ((fim IS NULL) = (fim_em IS NULL))
);
CREATE INDEX IF NOT EXISTS portal_pendencias_cliente ON portal_pendencias (cliente_id, criado_em);

CREATE TABLE IF NOT EXISTS portal_acessos (
  cliente_id  TEXT NOT NULL,
  dia         DATE NOT NULL,
  primeiro_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (cliente_id, dia)
);

CREATE OR REPLACE FUNCTION portal_registro_protegido() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'REGISTRO_PROTEGIDO: o histórico de pendências não pode ser apagado';
  END IF;
  IF TG_TABLE_NAME = 'portal_acessos' THEN
    RAISE EXCEPTION 'REGISTRO_PROTEGIDO: os acessos do cliente não podem ser alterados';
  END IF;
  IF (NEW.id, NEW.cliente_id, NEW.cliente_nome, NEW.chave, NEW.base, NEW.origem, NEW.tipo, NEW.pedido_em, NEW.criado_em, NEW.criado_por)
     IS DISTINCT FROM
     (OLD.id, OLD.cliente_id, OLD.cliente_nome, OLD.chave, OLD.base, OLD.origem, OLD.tipo, OLD.pedido_em, OLD.criado_em, OLD.criado_por) THEN
    RAISE EXCEPTION 'REGISTRO_PROTEGIDO: o pedido registrado não pode ser alterado';
  END IF;
  IF OLD.prazo < (NOW() AT TIME ZONE 'America/Sao_Paulo')::date AND NEW.prazo IS DISTINCT FROM OLD.prazo THEN
    RAISE EXCEPTION 'REGISTRO_PROTEGIDO: um prazo vencido não pode ser alterado';
  END IF;
  -- os acontecimentos só podem ser acrescentados no fim da lista
  IF jsonb_array_length(NEW.eventos) < jsonb_array_length(OLD.eventos) OR EXISTS (
       SELECT 1 FROM generate_series(0, jsonb_array_length(OLD.eventos) - 1) i WHERE NEW.eventos -> i IS DISTINCT FROM OLD.eventos -> i) THEN
    RAISE EXCEPTION 'REGISTRO_PROTEGIDO: os acontecimentos registrados não podem ser alterados';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS portal_pendencias_protegidas ON portal_pendencias;
CREATE TRIGGER portal_pendencias_protegidas BEFORE UPDATE OR DELETE ON portal_pendencias
  FOR EACH ROW EXECUTE FUNCTION portal_registro_protegido();
DROP TRIGGER IF EXISTS portal_pendencias_sem_limpeza ON portal_pendencias;
CREATE TRIGGER portal_pendencias_sem_limpeza BEFORE TRUNCATE ON portal_pendencias
  FOR EACH STATEMENT EXECUTE FUNCTION portal_registro_protegido();
DROP TRIGGER IF EXISTS portal_acessos_protegidos ON portal_acessos;
CREATE TRIGGER portal_acessos_protegidos BEFORE UPDATE OR DELETE ON portal_acessos
  FOR EACH ROW EXECUTE FUNCTION portal_registro_protegido();
DROP TRIGGER IF EXISTS portal_acessos_sem_limpeza ON portal_acessos;
CREATE TRIGGER portal_acessos_sem_limpeza BEFORE TRUNCATE ON portal_acessos
  FOR EACH STATEMENT EXECUTE FUNCTION portal_registro_protegido();

ALTER TABLE portal_pendencias DISABLE ROW LEVEL SECURITY;
ALTER TABLE portal_acessos DISABLE ROW LEVEL SECURITY;
