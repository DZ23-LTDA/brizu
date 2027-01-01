-- Claim "em andamento" do webhook da Woovi (B9).
--
-- O webhook grava a chave de idempotência ANTES de aplicar o pagamento, com
-- response_status nulo (em andamento) e o token do dono em response_body, e só
-- marca 200 depois de aplicado. As duas colunas já são anuláveis no esquema
-- inicial; esta migração só torna isso explícito e protegido: se um dia alguém
-- puser NOT NULL nelas, todo claim falharia com 23502 e nenhum Pix seria
-- ativado pelo webhook. Sem efeito quando as colunas já aceitam nulo.

ALTER TABLE public.idempotency_keys ALTER COLUMN response_status DROP NOT NULL;
ALTER TABLE public.idempotency_keys ALTER COLUMN response_body DROP NOT NULL;

COMMENT ON COLUMN public.idempotency_keys.response_status IS
  'Nulo = trabalho em andamento (claim); preenchido = concluído. Precisa aceitar nulo: o webhook da Woovi depende disso.';
