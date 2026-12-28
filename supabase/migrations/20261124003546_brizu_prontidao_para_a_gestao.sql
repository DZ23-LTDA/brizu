-- Item 1.285: o aviso "o que falta para receber agendamento" (cartão do Início) passa a responder à
-- gestão. A função exigia owner_id = quem chama, e sócia e gerente liam "Não foi possível conferir".
-- Agora vale a mesma régua da gerência (is_shop_manager, 001730): dona, sócia (papel owner),
-- admin e gerente daquele estabelecimento. Recepção, profissional, ex-membro, cliente, estranho e super_admin sem vínculo
-- continuam recusados (42501). Muda SÓ a linha de quem pode; o diagnóstico é o mesmo.
-- O filtro business_type = 'barbearia' fica: a constraint shops_motor_brizu (000400) o garante
-- em todo estabelecimento, de qualquer ramo.
-- Troca de trecho: se o corpo em vigor não for o esperado, a migração para. CREATE OR REPLACE
-- mantém o dono e os grants.
BEGIN;

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3546: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar(
  'public.barber_onboarding_readiness(uuid)',
  'AND s.owner_id = _uid',
  'AND public.is_shop_manager(s.id, _uid)');

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMENT ON FUNCTION public.barber_onboarding_readiness(uuid) IS
  'O que falta para o estabelecimento receber agendamento online. Responde à gestão dele (dona, sócia, administração e gerência).';

COMMIT;
