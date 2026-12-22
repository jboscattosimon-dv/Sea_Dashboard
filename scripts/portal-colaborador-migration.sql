-- ============================================================
-- PORTAL DO COLABORADOR (/colaborador) - rodar no SQL Editor do Supabase
-- ANTES de publicar o código. Pode rodar mais de uma vez.
--
-- Não apaga nem altera nenhum dado que já existe: só acrescenta
-- colunas em demandas_internas e cria tabelas novas (colab_*).
-- ============================================================

-- ------------------------------------------------------------
-- 1. DEMANDAS: usa a mesma tabela das Demandas Internas da dashboard
-- ------------------------------------------------------------
ALTER TABLE demandas_internas ADD COLUMN IF NOT EXISTS titulo TEXT;
-- demandas criadas sozinhas pelo sistema (ex.: 'reuniao-mensal:2026-12'); evita criar duas vezes
ALTER TABLE demandas_internas ADD COLUMN IF NOT EXISTS auto_chave TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_demandas_internas_auto ON demandas_internas(auto_chave);
-- demanda sem cliente ("Outros")
ALTER TABLE demandas_internas ALTER COLUMN cliente_id DROP NOT NULL;

-- ------------------------------------------------------------
-- 2. LEMBRETES PESSOAIS (cada pessoa só vê os próprios)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS colab_lembretes (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  usuario_id UUID NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  texto VARCHAR(500) NOT NULL,
  data DATE NOT NULL,
  concluido BOOLEAN NOT NULL DEFAULT false,
  criado_em TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE colab_lembretes DISABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS idx_colab_lembretes_usuario ON colab_lembretes(usuario_id);

-- ------------------------------------------------------------
-- 3. VALOR COMBINADO COM CADA PESSOA (por pauta, vídeo, cliente ou mês)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS colab_valores (
  funcionario_id UUID PRIMARY KEY REFERENCES funcionarios(id) ON DELETE CASCADE,
  unidade VARCHAR(20) NOT NULL DEFAULT 'pauta' CHECK (unidade IN ('pauta', 'vídeo', 'cliente', 'mês')),
  valor NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (valor >= 0),
  atualizado_em TIMESTAMPTZ DEFAULT NOW()
);
ALTER TABLE colab_valores DISABLE ROW LEVEL SECURITY;

-- ------------------------------------------------------------
-- 4. PAGAMENTOS POR PAUTA
-- Os pagamentos antigos (funcionarios_pagamentos) continuam guardados, sem mudança.
-- Funcionária e cliente com lançamento não podem ser excluídos: o registro de pagamento não se perde.
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS colab_pagamentos (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  funcionario_id UUID NOT NULL REFERENCES funcionarios(id) ON DELETE RESTRICT,
  cliente_id TEXT REFERENCES clientes(id) ON DELETE RESTRICT,
  tipo VARCHAR(20) NOT NULL CHECK (tipo IN ('pauta', 'trafego', 'videos', 'fixo', 'magic')),
  quantidade INTEGER NOT NULL DEFAULT 1 CHECK (quantidade > 0),
  inicio DATE NOT NULL,
  fim DATE NOT NULL,
  valor NUMERIC(10,2) NOT NULL CHECK (valor > 0),
  status VARCHAR(20) NOT NULL DEFAULT 'a_receber' CHECK (status IN ('em_andamento', 'a_receber', 'pago')),
  pago_em DATE,
  criado_por UUID REFERENCES usuarios(id) ON DELETE SET NULL,
  criado_em TIMESTAMPTZ DEFAULT NOW(),
  CHECK (fim >= inicio)
);
ALTER TABLE colab_pagamentos DISABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS idx_colab_pagamentos_func ON colab_pagamentos(funcionario_id);

-- Trava contra pagar a mesma pauta duas vezes (mesma pessoa + cliente + tipo, com
-- período que se cruza). Encostar um dia é permitido: 20/11 a 20/12 e 20/12 a 20/01.
CREATE OR REPLACE FUNCTION colab_pagamentos_sem_duplicidade() RETURNS trigger AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('colab_pagamentos:' || NEW.funcionario_id::text));
  IF EXISTS (
    SELECT 1 FROM colab_pagamentos p
    WHERE p.id <> NEW.id
      AND p.funcionario_id = NEW.funcionario_id
      AND p.cliente_id IS NOT DISTINCT FROM NEW.cliente_id
      AND p.tipo = NEW.tipo
      AND ((p.inicio < NEW.fim AND NEW.inicio < p.fim) OR (p.inicio = NEW.inicio AND p.fim = NEW.fim))
  ) THEN
    RAISE EXCEPTION 'PAUTA_DUPLICADA';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_colab_pagamentos_dup ON colab_pagamentos;
CREATE TRIGGER trg_colab_pagamentos_dup
  BEFORE INSERT OR UPDATE OF funcionario_id, cliente_id, tipo, inicio, fim ON colab_pagamentos
  FOR EACH ROW EXECUTE FUNCTION colab_pagamentos_sem_duplicidade();
