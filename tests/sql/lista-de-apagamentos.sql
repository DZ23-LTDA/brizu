-- R64-C (003437): só o servidor lê a lista de apagamentos, e ela não leva nome, telefone, e-mail nem texto.
BEGIN;
DO $$
DECLARE
  v_loja uuid;
  v_conv uuid;
  v_lista jsonb;
BEGIN
  SELECT s.id INTO v_loja FROM public.shops s ORDER BY s.created_at LIMIT 1;
  INSERT INTO public.whatsapp_conversations (shop_id, phone, contact_name)
  VALUES (v_loja, '5561900003437', 'Nome-3437') RETURNING id INTO v_conv;
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, body, external_id)
  VALUES (v_conv, v_loja, 'inbound', 'SEGREDO-3437', 'prova3437');
  PERFORM public.brizu_apagar_mensagem_para_todos(v_loja, 'prova3437');
  -- a lista cobre 35 dias: a de 34 entra, a de 36 já saiu
  INSERT INTO public.whatsapp_messages (conversation_id, shop_id, direction, external_id, apagada_em)
  VALUES (v_conv, v_loja, 'inbound', 'prova3437-dentro', now() - interval '34 days'),
         (v_conv, v_loja, 'inbound', 'prova3437-fora', now() - interval '36 days');

  v_lista := public.brizu_lista_de_apagamentos();
  IF v_lista::text !~ 'prova3437' THEN
    RAISE EXCEPTION 'a mensagem apagada não entrou na lista (%)', v_lista;
  END IF;
  IF v_lista::text !~ 'prova3437-dentro' OR v_lista::text ~ 'prova3437-fora' THEN
    RAISE EXCEPTION 'o prazo da lista é de 35 dias (%)', v_lista;
  END IF;
  IF v_lista::text ~ 'SEGREDO-3437|5561900003437|Nome-3437|@' THEN
    RAISE EXCEPTION 'a lista leva dado pessoal';
  END IF;
  IF has_function_privilege('anon', 'public.brizu_lista_de_apagamentos()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_lista_de_apagamentos()', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.brizu_lista_de_apagamentos()', 'EXECUTE') THEN
    RAISE EXCEPTION 'só o servidor pode ler a lista';
  END IF;
END $$;
ROLLBACK;
