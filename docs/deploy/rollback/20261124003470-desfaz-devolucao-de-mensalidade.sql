-- Desfaz a 20261124003470. Volte o app antes. Para se houver devolução em andamento: sem o registro, ninguém a acompanha, e o
-- app antigo encerraria o plano de quem recebeu tudo de volta com a escolha de manter. APAGA o histórico das devoluções feitas
-- pela plataforma (motivo, quem pediu e a escolha); a Stripe guarda os valores. Copie antes a public.brizu_devolucoes_do_plano.
BEGIN;
SET LOCAL lock_timeout = '10s';

LOCK TABLE public.brizu_devolucoes_do_plano IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.brizu_devolucoes_do_plano d
              WHERE d.situacao IN ('reservada', 'pendente') OR (d.situacao = 'devolvida' AND d.plano_em IS NULL)) THEN
    RAISE EXCEPTION 'há devolução em andamento em public.brizu_devolucoes_do_plano: espere terminar antes de voltar atrás';
  END IF;
END $$;

DROP FUNCTION public.brizu_reservar_devolucao_do_plano(uuid, uuid, text, text, text, text, text, timestamptz, timestamptz, integer, integer, integer, text, text, uuid);
DROP TABLE public.brizu_devolucoes_do_plano;

COMMIT;
