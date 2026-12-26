-- Prazo do que a 20261124003378 guarda. Fica aqui, e não lá, porque a lista única dos prazos (private.brizu_descartar_vencidos)
-- só nasce na 20261124003382.
--   private.brizu_conta_guardada    o telefone de quem perdeu o número: 12 meses
--   private.brizu_email_a_confirmar o pedido de e-mail com o código: 1 hora depois de vencer
-- Prova: tests/sql/conta-parada-e-email-na-conta.sql e tests/sql/descarte-do-que-venceu.sql. Roteiro: item 1.172.
-- Rollback: docs/deploy/rollback/20261124003432-desfaz-prazo-da-conta-guardada.sql.
BEGIN;

-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '20261124003432: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
  '(''public.device_tokens'', ''NOT is_active''),',
  '(''public.device_tokens'', ''NOT is_active''),
      (''private.brizu_conta_guardada'', ''guardada_em < pg_catalog.now() - interval ''''12 months''''''),
      (''private.brizu_email_a_confirmar'', ''expira_em < pg_catalog.now() - interval ''''1 hour''''''),');

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
