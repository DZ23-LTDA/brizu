-- Item 1.308: o código do QR de chegada (appointments.check_in_token) deixa de sair pela leitura da tabela.
-- O que era: quem lê a linha do horário lia o código. Com ele, sem sessão, /checkin marca a chegada ou cancela o horário. Assim a
-- sessão de suporte (20261124003453), que só lê, gravava, e o registro não dizia que tinha sido ela.
-- O que passa a ser: o código sai por public.brizu_codigo_do_checkin, só para a equipe do estabelecimento e, no caso do
-- profissional, só dos horários dele. Suporte, cliente e super_admin fora da equipe não recebem.
-- Depois da 20261124003460. App e migração na mesma janela, com o app parado: o app anterior pede a coluna, e a agenda dele falharia
-- inteira (roteiro, item 1.308).
-- Prova: tests/sql/codigo-do-checkin.sql e tests/sql/anotacao-do-horario.sql.
-- Rollback: docs/deploy/rollback/20261124003580-desfaz-codigo-do-checkin-so-da-equipe.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION public.brizu_codigo_do_checkin(_appointment_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  v_loja uuid;
  v_profissional uuid;
  v_codigo text;
BEGIN
  SELECT a.shop_id, a.professional_id, a.check_in_token INTO v_loja, v_profissional, v_codigo
    FROM public.appointments AS a
   WHERE a.id = _appointment_id;
  -- horário que não existe recebe a mesma recusa: a resposta não diz se ele existe
  IF v_loja IS NULL OR private.brizu_em_suporte()
     OR NOT (public.is_shop_staff(v_loja, auth.uid())
             -- a regra da política "professionals read own appointments"
             OR EXISTS (SELECT 1
                          FROM public.shop_members AS m
                          JOIN public.professionals AS p ON p.shop_id = m.shop_id AND p.user_id = m.user_id
                         WHERE m.shop_id = v_loja AND m.user_id = auth.uid() AND m.role = 'professional'
                           AND p.id = v_profissional AND p.active)) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN v_codigo;
END;
$fn$;
COMMENT ON FUNCTION public.brizu_codigo_do_checkin(uuid) IS
  'O código do QR de chegada, para a equipe do estabelecimento; o profissional, só dos horários dele. Recusa a sessão de suporte: com o código se marca a chegada ou se cancela sem sessão.';
REVOKE ALL ON FUNCTION public.brizu_codigo_do_checkin(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_codigo_do_checkin(uuid) TO authenticated;

REVOKE SELECT (check_in_token) ON TABLE public.appointments FROM authenticated;
DO $$
BEGIN
  IF pg_catalog.has_column_privilege('authenticated', 'public.appointments', 'check_in_token', 'SELECT') THEN
    RAISE EXCEPTION 'o código de chegada continua aberto à API: a 20261124003460 está aplicada?';
  END IF;
END $$;
COMMENT ON COLUMN public.appointments.check_in_token IS
  'O código do QR de chegada: marca a chegada ou cancela sem sessão. Fora da API: sai em brizu_codigo_do_checkin.';
COMMIT;

NOTIFY pgrst, 'reload schema';
