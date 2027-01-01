-- Desfaz a 20261124003399. Volte o app antes. Apaga o registro dos avisos de fim de teste já enviados (a lista antiga de
-- tipos não os aceita): se a migração voltar depois, quem ainda estiver no prazo recebe de novo.
BEGIN;
SET LOCAL lock_timeout = '10s';

DELETE FROM public.brizu_lembretes_cobranca WHERE tipo IN ('teste_em_3_dias', 'teste_em_1_dia', 'teste_terminou');
ALTER TABLE public.brizu_lembretes_cobranca DROP CONSTRAINT brizu_lembretes_cobranca_tipo_check;
ALTER TABLE public.brizu_lembretes_cobranca ADD CONSTRAINT brizu_lembretes_cobranca_tipo_check CHECK (tipo IN (
  'vence_em_2_dias', 'atrasado_dia_1', 'atrasado_dia_2', 'atrasado_dia_3'
));
COMMENT ON TABLE public.brizu_lembretes_cobranca IS
  'Lembretes de cobrança já enviados ao dono (2 dias antes e 1º, 2º e 3º dia de atraso). Só o servidor lê e grava.';

COMMIT;
