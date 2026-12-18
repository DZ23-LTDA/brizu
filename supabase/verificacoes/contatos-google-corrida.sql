BEGIN;
-- SÓ NO BANCO LOCAL: este roteiro grava dados de teste (desfeitos no fim) e
-- pode criar gatilhos temporários; nunca rode em produção. O banco local é
-- marcado só no PC com: CREATE TABLE private.ambiente_local ();
DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'verificacao so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;
DO $t$
DECLARE v_shop uuid; v_prof uuid; v_cli uuid; ra text; rb text; n int;
BEGIN
  SELECT s.id, p.id INTO v_shop, v_prof FROM public.shops s JOIN public.professionals p ON p.shop_id=s.id AND p.user_id=s.owner_id LIMIT 1;
  INSERT INTO public.clients(shop_id,name,phone) VALUES (v_shop,'Corrida','11911112222') RETURNING id INTO v_cli;
  ra := public.brizu_reservar_contato_google(v_cli, v_shop, v_prof, 'a@gmail.com');
  rb := public.brizu_reservar_contato_google(v_cli, v_shop, v_prof, 'b@gmail.com');
  RAISE NOTICE 'conta A: % | conta B: %', split_part(ra,':',1), split_part(rb,':',1);
  -- resposta atrasada da conta A tenta apagar/gravar com a senha antiga
  DELETE FROM public.client_google_contacts WHERE client_id=v_cli AND reserva=split_part(ra,':',2)::uuid AND resource_name IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT; IF n IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'FALHOU: apagar com senha antiga afetou: % (esperado 0)', n; END IF;
  RAISE NOTICE 'apagar com senha antiga afetou: % (esperado 0)', n;
  UPDATE public.client_google_contacts SET resource_name='people/velho' WHERE client_id=v_cli AND reserva=split_part(ra,':',2)::uuid;
  GET DIAGNOSTICS n = ROW_COUNT; IF n IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'FALHOU: gravar com senha antiga afetou: % (esperado 0)', n; END IF;
  RAISE NOTICE 'gravar com senha antiga afetou: % (esperado 0)', n;
  UPDATE public.client_google_contacts SET resource_name='people/novo' WHERE client_id=v_cli AND reserva=split_part(rb,':',2)::uuid AND conta_google='b@gmail.com';
  GET DIAGNOSTICS n = ROW_COUNT; IF n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'FALHOU: gravar com senha da conta B afetou: % (esperado 1)', n; END IF;
  RAISE NOTICE 'gravar com senha da conta B afetou: % (esperado 1)', n;
  -- atualização de etag (caminho atualizar()) com senha atual mas conta antiga
  UPDATE public.client_google_contacts SET etag='e-velho' WHERE client_id=v_cli AND reserva=split_part(rb,':',2)::uuid AND professional_id=v_prof AND conta_google='a@gmail.com' AND resource_name='people/novo';
  GET DIAGNOSTICS n = ROW_COUNT; IF n IS DISTINCT FROM 0 THEN RAISE EXCEPTION 'FALHOU: etag com conta antiga afetou: % (esperado 0)', n; END IF;
  RAISE NOTICE 'etag com conta antiga afetou: % (esperado 0)', n;
  UPDATE public.client_google_contacts SET etag='e-novo' WHERE client_id=v_cli AND reserva=split_part(rb,':',2)::uuid AND professional_id=v_prof AND conta_google='b@gmail.com' AND resource_name='people/novo';
  GET DIAGNOSTICS n = ROW_COUNT; IF n IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'FALHOU: etag com conta B afetou: % (esperado 1)', n; END IF;
  RAISE NOTICE 'etag com conta B afetou: % (esperado 1)', n;
END $t$;
ROLLBACK;
