-- As comissões do profissional em "Baixar meus dados" (migração 20261124003511), no banco EM VIGOR:
--   1) sai cada comissão dele, nos dois estabelecimentos, com valor em centavos, situação e datas;
--   2) não sai a do colega, nem o cliente, o atendimento ou o pacote;
--   3) quem não é profissional recebe a lista vazia; quem saiu da equipe ainda leva, até a ficha passar a outra conta.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;
DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_ana constant uuid := gen_random_uuid();
  v_bia constant uuid := gen_random_uuid();
  v_cliente constant uuid := gen_random_uuid();
  v_loja uuid; v_loja2 uuid; v_pa uuid; v_pa2 uuid; v_pb uuid; v_cli uuid; v_serv uuid; v_at uuid;
  v jsonb;
  v_lista jsonb;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at)
  SELECT u, 'prova-comissao-lgpd-' || u || '@teste.invalid', now() FROM unnest(ARRAY[v_dona, v_ana, v_bia, v_cliente]) AS u;
  INSERT INTO public.shops (ramos, owner_id, name, slug) VALUES ('{barbearia}', v_dona, 'Prova Um', 'prova-lgpd-com-' || v_dona) RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug) VALUES ('{barbearia}', v_dona, 'Prova Dois', 'prova-lgpd-com-2-' || v_dona) RETURNING id INTO v_loja2;
  INSERT INTO public.professionals (shop_id, user_id, name) VALUES (v_loja, v_ana, 'Ana Prova') RETURNING id INTO v_pa;
  INSERT INTO public.professionals (shop_id, user_id, name) VALUES (v_loja2, v_ana, 'Ana Prova') RETURNING id INTO v_pa2;
  INSERT INTO public.professionals (shop_id, user_id, name) VALUES (v_loja, v_bia, 'Bia Prova') RETURNING id INTO v_pb;
  INSERT INTO public.clients (shop_id, name, phone) VALUES (v_loja, 'Cliente Secreto', '61900000511') RETURNING id INTO v_cli;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 50, 30) RETURNING id INTO v_serv;
  INSERT INTO public.appointments (shop_id, client_id, professional_id, service_id, starts_at, ends_at, price, status)
  VALUES (v_loja, v_cli, v_pa, v_serv, now() - interval '2 hours', now() - interval '1 hour', 50, 'completed') RETURNING id INTO v_at;
  INSERT INTO public.commissions (shop_id, professional_id, appointment_id, amount, status, paid_at, sessao_do_pacote, created_at) VALUES
    (v_loja, v_pa, v_at, 12.34, 'paid', now(), NULL, now() - interval '3 days'),
    (v_loja, v_pa, NULL, 5.5, 'pending', NULL, 2, now() - interval '2 days'),
    (v_loja2, v_pa2, NULL, 7, 'canceled', NULL, NULL, now() - interval '1 day'),
    (v_loja, v_pb, NULL, 99, 'paid', now(), NULL, now());
  SET LOCAL session_replication_role = origin;

  SET LOCAL ROLE service_role;
  v := public.exportar_dados_do_titular(v_ana, '203.0.113.9', 'teste/1.0');
  RESET ROLE;
  SELECT jsonb_path_query_first(v, '$.**.comissoes') INTO v_lista;
  IF (SELECT string_agg(concat_ws(' ', c ->> 'loja', c ->> 'valor_centavos', c ->> 'situacao', c ->> 'de_pacote', (c ->> 'paga_em' IS NOT NULL)::text), '; ' ORDER BY n)
        FROM jsonb_array_elements(v_lista) WITH ORDINALITY AS x(c, n))
     IS DISTINCT FROM 'Prova Um 1234 paga false true; Prova Um 550 a pagar true false; Prova Dois 700 cancelada false false' THEN
    RAISE EXCEPTION '1) as comissões da Ana saíram erradas: %', v_lista;
  END IF;
  IF v::text LIKE '%Cliente Secreto%' OR v::text LIKE '%' || v_at || '%' OR v_lista::text LIKE '%9900%' THEN
    RAISE EXCEPTION '2) saiu dado de outra pessoa: %', v_lista;
  END IF;
  IF v::text NOT LIKE '%as suas comissões, os seus adiantamentos e as suas gorjetas%' THEN
    RAISE EXCEPTION '2) faltou a explicação das comissões';
  END IF;

  SET LOCAL ROLE service_role;
  v := public.exportar_dados_do_titular(v_cliente, '203.0.113.9', 'teste/1.0');
  RESET ROLE;
  IF jsonb_path_query_first(v, '$.**.comissoes') IS DISTINCT FROM '[]'::jsonb THEN
    RAISE EXCEPTION '3) quem não é profissional deveria receber a lista vazia: %', jsonb_path_query_first(v, '$.**.comissoes');
  END IF;
  UPDATE public.professionals SET user_id = NULL WHERE id = v_pa2;
  SET LOCAL ROLE service_role;
  v := public.exportar_dados_do_titular(v_ana, '203.0.113.9', 'teste/1.0');
  RESET ROLE;
  IF jsonb_array_length(jsonb_path_query_first(v, '$.**.comissoes')) <> 3 THEN
    RAISE EXCEPTION '3) quem saiu da equipe ainda leva as comissões da ficha que era dela (20261124003521)';
  END IF;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja2, v_bia, 'professional');
  UPDATE public.professionals SET user_id = v_bia WHERE id = v_pa2;
  SET LOCAL ROLE service_role;
  v := public.exportar_dados_do_titular(v_ana, '203.0.113.9', 'teste/1.0');
  RESET ROLE;
  IF jsonb_array_length(jsonb_path_query_first(v, '$.**.comissoes')) <> 2 THEN
    RAISE EXCEPTION '3) a ficha que passou a outra conta não sai mais para a Ana';
  END IF;
  RAISE NOTICE 'ok: comissões do profissional em Baixar meus dados';
END $$;
ROLLBACK;
