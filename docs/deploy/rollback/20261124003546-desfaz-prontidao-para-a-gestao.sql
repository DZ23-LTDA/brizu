-- Desfaz a 20261124003546: a leitura volta a ser só da dona. Primeiro o app, depois este arquivo
-- (o app novo chama a função como sócia e gerente, que passariam a ler o erro de antes).

DO $troca$
DECLARE
  v_def text := pg_get_functiondef('public.barber_onboarding_readiness(uuid)'::regprocedure);
  v_de text := E'     AND public.is_shop_manager(s.id, _uid)\n     AND s.business_type = ''barbearia'';';
  v_para text := E'     AND s.owner_id = _uid\n     AND s.business_type = ''barbearia'';';
BEGIN
  IF strpos(v_def, v_para) > 0 AND strpos(v_def, v_de) = 0 THEN
    RETURN; -- já aplicado
  END IF;
  IF strpos(v_def, v_de) = 0 OR strpos(substr(v_def, strpos(v_def, v_de) + 1), v_de) > 0 THEN
    RAISE EXCEPTION '3546 (volta): o corpo de barber_onboarding_readiness não é o esperado';
  END IF;
  EXECUTE replace(v_def, v_de, v_para);
END
$troca$;

COMMENT ON FUNCTION public.barber_onboarding_readiness(uuid) IS
  'Returns booking readiness only to the authenticated primary owner of a Barber shop.';
