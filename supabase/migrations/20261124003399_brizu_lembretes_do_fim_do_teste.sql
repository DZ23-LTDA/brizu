-- R64: três avisos de fim do teste grátis (3 dias antes, na véspera e no dia), na tabela de lembretes que já existe. Só a
-- lista de tipos cresce; "vencimento" passa a ser, neles, o fim do teste. Teste prorrogado tem outro fim: avisa de novo.
-- Banco antes do app: sem isto, o app novo não consegue reservar o aviso, e a rotina de cobrança acusa falha.
-- Rollback: docs/deploy/rollback/20261124003399-desfaz-lembretes-do-fim-do-teste.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.brizu_lembretes_cobranca DROP CONSTRAINT brizu_lembretes_cobranca_tipo_check;
ALTER TABLE public.brizu_lembretes_cobranca ADD CONSTRAINT brizu_lembretes_cobranca_tipo_check CHECK (tipo IN (
  'vence_em_2_dias', 'atrasado_dia_1', 'atrasado_dia_2', 'atrasado_dia_3',
  'teste_em_3_dias', 'teste_em_1_dia', 'teste_terminou'
));
COMMENT ON TABLE public.brizu_lembretes_cobranca IS
  'Lembretes já enviados à responsável: cobrança (2 dias antes e 1º, 2º e 3º dia de atraso) e fim do teste grátis (3 dias antes, véspera e o dia). Só o servidor lê e grava.';

COMMIT;
