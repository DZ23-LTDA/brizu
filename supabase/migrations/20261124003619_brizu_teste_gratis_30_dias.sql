-- Teste grátis de 30 dias (decisão da dona, 30/12/2026): a empresa usa o sistema num ciclo mensal inteiro antes de
-- decidir. O resto da estratégia não muda: sem cartão na entrada; no fim, modo de leitura com os dados intactos e os
-- avisos por e-mail e push. O preço não muda.
--
-- Os três lugares que dão o prazo padrão passam de 7 para 30 dias: o padrão da coluna (cadastro comum), a
-- reivindicação de pré-cadastro e o teste concedido pelo painel sem data. Quem já está em teste mantém o fim que tem.
-- A constante do app é TRIAL_DAYS (src/lib/financeiro/billing/trial.ts).
--
-- Anti-abuso (20261124003340 e 20261124003446), DE PROPÓSITO sem mudança:
--   * mesma conta ou mesma caixa de e-mail confirmada: continua nascendo SEM período grátis;
--   * documento (CNPJ pela raiz, ou CPF) já usado em outro teste: o teste continua caindo para 3 DIAS, e não 30. O teto
--     é um número fixo, não uma fração do prazo: se acompanhasse os 30, bastaria uma conta nova por mês para usar o
--     sistema de graça para sempre, e o prazo maior tornaria isso mais atraente.
--
-- Entra também o aviso do meio do teste (15 dias antes do fim), na mesma tabela de lembretes.
--
-- Ordem: banco antes do app (sem o tipo novo, o app não consegue reservar o aviso do meio).
-- Rollback: docs/deploy/rollback/20261124003619-desfaz-teste-gratis-30-dias.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '180s';

ALTER TABLE public.shops
  ALTER COLUMN trial_ends_at SET DEFAULT (now() + '30 days'::interval);

-- a troca é na definição que estiver no banco, e falha se o trecho não aparecer exatamente uma vez
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '20261124003619: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar('public.redeem_pre_registration_claim(text, uuid, text[])',
  $de$now()+interval '7 days'$de$,
  $para$now()+interval '30 days'$para$);

SELECT pg_temp.trocar('public.brizu_criar_override(uuid, text, text, text, text, integer, timestamp with time zone, uuid)',
  $de$coalesce(_expires_at, now() + interval '7 days')$de$,
  $para$coalesce(_expires_at, now() + interval '30 days')$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

ALTER TABLE public.brizu_lembretes_cobranca DROP CONSTRAINT brizu_lembretes_cobranca_tipo_check;
ALTER TABLE public.brizu_lembretes_cobranca ADD CONSTRAINT brizu_lembretes_cobranca_tipo_check CHECK (tipo IN (
  'vence_em_2_dias', 'atrasado_dia_1', 'atrasado_dia_2', 'atrasado_dia_3',
  'teste_em_3_dias', 'teste_em_1_dia', 'teste_terminou', 'teste_na_metade'
));
COMMENT ON TABLE public.brizu_lembretes_cobranca IS
  'Lembretes já enviados à responsável: cobrança (2 dias antes e 1º, 2º e 3º dia de atraso) e teste grátis (meio do período, 3 dias antes, véspera e o dia). Só o servidor lê e grava.';

COMMIT;
