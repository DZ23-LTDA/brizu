-- Rollback da 20261124003619 (teste grátis de 30 dias): o prazo padrão volta a 7 dias.
-- Ordem: primeiro volte o app. Quem já ganhou 30 dias mantém o fim gravado; nenhum estabelecimento é alterado.
-- Os registros do aviso do meio do teste FICAM: apagá-los faria o aviso sair de novo se a migração voltasse. Havendo algum, a
-- restrição antiga entra sem revalidar as linhas existentes (NOT VALID): nenhum registro novo desse tipo é aceito.
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.shops
  ALTER COLUMN trial_ends_at SET DEFAULT (now() + '7 days'::interval);

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION 'rollback 20261124003619: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar('public.redeem_pre_registration_claim(text, uuid, text[])',
  $de$now()+interval '30 days'$de$,
  $para$now()+interval '7 days'$para$);

SELECT pg_temp.trocar('public.brizu_criar_override(uuid, text, text, text, text, integer, timestamp with time zone, uuid)',
  $de$coalesce(_expires_at, now() + interval '30 days')$de$,
  $para$coalesce(_expires_at, now() + interval '7 days')$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

ALTER TABLE public.brizu_lembretes_cobranca DROP CONSTRAINT brizu_lembretes_cobranca_tipo_check;
ALTER TABLE public.brizu_lembretes_cobranca ADD CONSTRAINT brizu_lembretes_cobranca_tipo_check CHECK (tipo IN (
  'vence_em_2_dias', 'atrasado_dia_1', 'atrasado_dia_2', 'atrasado_dia_3',
  'teste_em_3_dias', 'teste_em_1_dia', 'teste_terminou'
)) NOT VALID;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.brizu_lembretes_cobranca WHERE tipo = 'teste_na_metade') THEN
    ALTER TABLE public.brizu_lembretes_cobranca VALIDATE CONSTRAINT brizu_lembretes_cobranca_tipo_check;
  END IF;
END $$;
COMMENT ON TABLE public.brizu_lembretes_cobranca IS
  'Lembretes já enviados à responsável: cobrança (2 dias antes e 1º, 2º e 3º dia de atraso) e fim do teste grátis (3 dias antes, véspera e o dia). Só o servidor lê e grava.';

COMMIT;
