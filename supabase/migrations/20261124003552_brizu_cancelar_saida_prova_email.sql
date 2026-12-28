-- Item 1.289: quem ligou o aplicativo autenticador há mais de 30 dias cancelava a saída de 7 dias (20261124003538) sem provar o e-mail, a
-- cada pedido, e a dona da conta ficava trancada para sempre.
-- Regra: um cancelamento sem o código do e-mail, uma vez. Do pedido seguinte em diante, cancelar exige o código.
-- A exigência fica no pedido, em fator_recente.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE private.brizu_saidas_canceladas_sem_codigo (
  user_id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  cancelada_em timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.brizu_saidas_canceladas_sem_codigo ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_saidas_canceladas_sem_codigo FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_saidas_canceladas_sem_codigo IS
  'Brizu 3552: contas que já cancelaram uma saída do segundo fator sem o código do e-mail. A próxima exige o código.';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3552: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar(
  'public.brizu_pedir_saida_do_segundo_fator(uuid,uuid)',
  '  SELECT max(f.created_at) > pg_catalog.now() - interval ''30 days'' INTO v_recente
    FROM auth.mfa_factors f WHERE f.user_id = _user_id AND f.status::text = ''verified'';',
  '  -- ou um pedido já foi cancelado sem provar o e-mail (20261124003552): de novo, só com o código
  SELECT max(f.created_at) > pg_catalog.now() - interval ''30 days''
      OR EXISTS (SELECT 1 FROM private.brizu_saidas_canceladas_sem_codigo c WHERE c.user_id = _user_id)
    INTO v_recente
    FROM auth.mfa_factors f WHERE f.user_id = _user_id AND f.status::text = ''verified'';');
SELECT pg_temp.trocar(
  'public.brizu_cancelar_saida_do_segundo_fator(uuid,boolean)',
  '  DELETE FROM private.brizu_saidas_do_segundo_fator p WHERE p.user_id = _user_id;',
  '  DELETE FROM private.brizu_saidas_do_segundo_fator p WHERE p.user_id = _user_id;
  IF _provou_email IS NOT TRUE THEN
    INSERT INTO private.brizu_saidas_canceladas_sem_codigo (user_id) VALUES (_user_id) ON CONFLICT (user_id) DO NOTHING;
  END IF;');

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMENT ON COLUMN private.brizu_saidas_do_segundo_fator.fator_recente IS
  'Cancelar exige o código do e-mail: aplicativo ligado há menos de 30 dias, ou um pedido anterior cancelado sem ele (20261124003552).';
COMMIT;
