-- Item 1.285: o aviso "o que falta para receber agendamento" (cartão do Início) passa a responder à
-- gestão. A função exigia owner_id = quem chama, e sócia e gerente liam "Não foi possível conferir".
-- Agora vale a mesma régua da gerência (is_shop_manager, 001730): dona, sócia (papel owner),
-- admin e gerente daquele estabelecimento. Recepção, profissional, ex-membro, cliente, estranho e super_admin sem vínculo
-- continuam recusados (42501). Muda SÓ a linha de quem pode; o diagnóstico é o mesmo.
-- O filtro business_type = 'barbearia' fica: a constraint shops_motor_brizu (000400) o garante
-- em todo estabelecimento, de qualquer ramo.
-- Troca de trecho: se o corpo em vigor não for o esperado, a migração para. CREATE OR REPLACE
-- mantém o dono e os grants.

DO $troca$
DECLARE
  v_def text := pg_get_functiondef('public.barber_onboarding_readiness(uuid)'::regprocedure);
  v_de text := E'     AND s.owner_id = _uid\n     AND s.business_type = ''barbearia'';';
  v_para text := E'     AND public.is_shop_manager(s.id, _uid)\n     AND s.business_type = ''barbearia'';';
BEGIN
  IF strpos(v_def, v_para) > 0 AND strpos(v_def, v_de) = 0 THEN
    RETURN; -- já aplicado
  END IF;
  IF strpos(v_def, v_de) = 0 OR strpos(substr(v_def, strpos(v_def, v_de) + 1), v_de) > 0 THEN
    RAISE EXCEPTION '3546: o corpo de barber_onboarding_readiness não é o esperado';
  END IF;
  EXECUTE replace(v_def, v_de, v_para);
END
$troca$;

COMMENT ON FUNCTION public.barber_onboarding_readiness(uuid) IS
  'O que falta para o estabelecimento receber agendamento online. Responde à gestão dele (dona, sócia, administração e gerência).';
