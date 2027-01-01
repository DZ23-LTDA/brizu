-- Contrato: ler o status da Evolution não cria lease nem muda o estado desejado.
--
-- Prepara uma loja da semente com instância e SEM linha de lease, lê o status e confere que
-- nenhuma linha nasceu. Aplicar o status dessa loja grava só o status (sem criar lease). Depois,
-- com um lease 'present' de geração 7, confere que a leitura não mexe nele. Tudo volta no
-- ROLLBACK do fim.

BEGIN;

DO $contract$
DECLARE
  loja uuid;
  resposta jsonb;
  linhas integer;
  geracao bigint;
  estado text;
BEGIN
  SELECT id INTO loja FROM public.shops ORDER BY id LIMIT 1;
  IF loja IS NULL THEN
    RAISE EXCEPTION 'contrato de leitura sem lease: a semente precisa de ao menos uma loja';
  END IF;

  -- caso 1: instância e nenhum lease
  DELETE FROM public.evolution_instance_operation_leases WHERE shop_id = loja;
  UPDATE public.shops SET whatsapp_instance_name = 'contrato-sem-lease' WHERE id = loja;

  resposta := public.capture_evolution_status_probe(loja);
  SELECT count(*) INTO linhas FROM public.evolution_instance_operation_leases WHERE shop_id = loja;
  IF linhas <> 0 THEN
    RAISE EXCEPTION 'ler o status criou lease (% linha(s)): a leitura não pode criar operação', linhas;
  END IF;
  IF resposta->>'generation' IS NOT NULL OR resposta->>'desired_state' IS NOT NULL THEN
    RAISE EXCEPTION 'captura sem lease devolveu geração ou estado desejado: %', resposta;
  END IF;

  -- aplicar o status sem lease grava só o status, e não cria lease
  resposta := public.apply_evolution_status_probe(loja, 'contrato-sem-lease', NULL, 'connected');
  IF NOT (resposta->>'applied')::boolean THEN
    RAISE EXCEPTION 'aplicar o status de loja sem lease precisava valer: %', resposta;
  END IF;
  SELECT count(*) INTO linhas FROM public.evolution_instance_operation_leases WHERE shop_id = loja;
  IF linhas <> 0 THEN
    RAISE EXCEPTION 'aplicar o status criou lease: %', linhas;
  END IF;
  IF (SELECT whatsapp_status FROM public.shops WHERE id = loja) IS DISTINCT FROM 'connected' THEN
    RAISE EXCEPTION 'o status aplicado não foi gravado na loja sem lease';
  END IF;

  -- caso 2: lease existente (geração 7, present): a leitura não o altera
  INSERT INTO public.evolution_instance_operation_leases (shop_id, generation, desired_state, instance_name)
  VALUES (loja, 7, 'present', 'contrato-sem-lease');

  resposta := public.capture_evolution_status_probe(loja);
  SELECT generation, desired_state INTO geracao, estado
  FROM public.evolution_instance_operation_leases WHERE shop_id = loja;
  IF geracao <> 7 OR estado <> 'present' THEN
    RAISE EXCEPTION 'ler o status mudou o lease: geração % estado %', geracao, estado;
  END IF;
  IF (resposta->>'generation')::bigint <> 7 OR resposta->>'desired_state' <> 'present' THEN
    RAISE EXCEPTION 'captura com lease devolveu valores errados: %', resposta;
  END IF;
END;
$contract$;

ROLLBACK;
