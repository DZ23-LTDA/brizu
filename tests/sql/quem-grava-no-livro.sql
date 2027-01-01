-- Quem grava no livro (finance_entries). As guardas do livro confiam em quem é função do banco (20261124003156:
-- brizu_referencia_externa_so_servidor e brizu_receita_do_atendimento_so_servidor), então função nova que grava
-- ali não pode entrar sem alguém olhar. Esta prova compara o banco com a lista abaixo: função a mais, a menos ou
-- com EXECUTE para outro papel falha.
-- Apareceu uma nova? Confira que ela decide o valor sozinha (nunca o que o navegador mandou), que confere o papel
-- de quem chama e que não aceita external_ref, appointment_id nem devolve_receita_id de fora. Só então, liste.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste: npm run test:db-local
BEGIN;

DO $$
DECLARE
  -- INSERT, UPDATE, DELETE, MERGE, TRUNCATE ou COPY na tabela, com ou sem esquema, aspas e ONLY; vale também
  -- para o texto de um EXECUTE. Comentário no meio do comando conta como espaço
  v_grava constant text := '\m(insert\s+into|merge\s+into|update|delete\s+from|truncate(\s+table)?|copy)\s+(only\s+)?("?public"?\s*\.\s*)?"?finance_entries"?(\W|$)';
  v_lista constant text[] := ARRAY[
    -- fecha a comanda: confere is_shop_staff e soma os itens no banco; a receita é a da comanda
    'public.dz23_close_comanda(uuid,uuid,text,integer,text,uuid,integer,jsonb,jsonb) authenticated,service_role',
    -- 003156: a dona ou a sócia fica com o valor de uma devolução que falhou; o valor é calculado no banco
    'public.brizu_ficar_com_o_valor(uuid) authenticated',
    -- 003157: a venda de pacote, só pela gestão, uma receita por venda. O valor pode ser informado por quem vende, como no
    -- balcão, e fica gravado também no pacote; negativo é recusado
    'public.brizu_vender_pacote(uuid,uuid,uuid,text,uuid,integer,jsonb) authenticated',
    -- 003494: troca só a FORMA da receita de um pacote vendido, e a liga ao caixa da venda quando entra dinheiro; o valor não muda
    'public.brizu_corrigir_formas_do_pacote(uuid,jsonb) authenticated',
    -- 003555: pagar comissão vira despesa. Só dona e sócia; o valor é a soma das comissões pendentes, conferida no banco
    'public.brizu_pagar_comissoes(uuid,uuid,bigint,bigint,bigint,uuid,bigint,text,timestamp with time zone,uuid[]) authenticated',
    -- 003556: o lançamento manual. Só de dentro do banco: quem confere o papel é brizu_lancar (dona e sócia) ou
    -- brizu_despesa_do_caixa (equipe do caixa, só despesa em dinheiro e hoje). O valor é digitado, como no balcão
    'private.brizu_gravar_lancamento(uuid,text,integer,date,text,uuid,text,uuid,uuid) ninguém',
    -- 003556: corrige ou cancela só o que nasceu na de cima; confere dona ou sócia e guarda o que havia
    'private.brizu_mudar_lancamento(uuid,integer,date,text,uuid,text,text) ninguém',
    -- sangria, reforço e despesa do caixa: só o servidor chama, depois de conferir quem pede
    'public.dz23_record_cash_entry(uuid,uuid,text,integer,text,text) service_role',
    -- gatilho da conclusão do atendimento: preço e sinal lidos do banco
    'public.on_appointment_completed() ninguém',
    -- 003161: a devolução de balcão. Quem chama é brizu_devolver_no_balcao, que confere dona ou sócia; o limite é o da
    -- receita gravada. Desfazer passa por brizu_tirar_do_livro
    'private.brizu_devolver_da_receita(uuid,integer,text,text,uuid,boolean) ninguém',
    -- a mensalidade do clube (3486); quem chama já conferiu papel, plano e repetição
    'private.brizu_receber_periodo(subscriptions,text,uuid) ninguém',
    -- 003465: troca só a FORMA (e a descrição) da receita de uma comanda fechada; o valor não muda, e a soma é conferida no banco
    'public.brizu_corrigir_formas(uuid,jsonb) authenticated',
    -- 003311: só troca a DESCRIÇÃO da linha de uma devolução que falhou; o valor é de brizu_acertar_devolucoes
    'public.brizu_aplicar_estorno(uuid,text,text,integer,text,text) service_role',
    -- 003156: a devolução confirmada, o valor que ficou e a correção com histórico. Só de dentro do banco
    'private.brizu_acertar_devolucoes(uuid,uuid) ninguém',
    'private.brizu_reter_pago_online(uuid) ninguém',
    -- 003396: o repasse que saiu por contestação perdida, ou que voltou; o valor é o do movimento que a Stripe confirmou
    'private.brizu_lancar_contestacao(uuid,uuid) ninguém',
    'private.brizu_tirar_do_livro(uuid,uuid,uuid,integer,text) ninguém'
  ];
  v_banco text[];
  v_amostra text;
BEGIN
  -- a expressão acha as formas que importam, e não confunde leitura nem outra tabela
  FOREACH v_amostra IN ARRAY ARRAY['insert into finance_entries (', 'INSERT INTO public.finance_entries', 'update only "public"."finance_entries" set',
    'DELETE FROM public . finance_entries;', 'merge into finance_entries as f', 'truncate table public.finance_entries', 'UPDATE finance_entries'] LOOP
    IF v_amostra !~* v_grava THEN RAISE EXCEPTION 'FALHOU: a prova não reconhece "%"', v_amostra; END IF;
  END LOOP;
  FOREACH v_amostra IN ARRAY ARRAY['select 1 from public.finance_entries', 'insert into public.finance_entries_antigo (', 'for update of finance_entries'] LOOP
    IF v_amostra ~* v_grava THEN RAISE EXCEPTION 'FALHOU: a prova confunde "%"', v_amostra; END IF;
  END LOOP;

  -- pg_get_functiondef traz também o corpo das funções SQL com BEGIN ATOMIC, que prosrc deixa vazio
  SELECT array_agg(n.nspname || '.' || p.proname || '('
           || coalesce((SELECT string_agg(format_type(t.o, NULL), ',' ORDER BY t.i) FROM unnest(p.proargtypes) WITH ORDINALITY AS t(o, i)), '')
           || ') ' || coalesce((SELECT string_agg(r, ',' ORDER BY r) FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r
                                 WHERE has_function_privilege(r, p.oid, 'EXECUTE')), 'ninguém'))
    INTO v_banco
    FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
   WHERE p.prokind IN ('f', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname !~ '^pg_t'
     AND regexp_replace(regexp_replace(pg_get_functiondef(p.oid), '--[^\n]*', ' ', 'g'), '/\*.*?\*/', ' ', 'g') ~* v_grava;

  IF ARRAY(SELECT unnest(v_banco) EXCEPT SELECT unnest(v_lista)) <> '{}' THEN
    RAISE EXCEPTION 'FALHOU: função que grava em finance_entries e não está na lista (ou mudou de EXECUTE): %',
      ARRAY(SELECT unnest(v_banco) EXCEPT SELECT unnest(v_lista) ORDER BY 1);
  END IF;
  IF ARRAY(SELECT unnest(v_lista) EXCEPT SELECT unnest(v_banco)) <> '{}' THEN
    RAISE EXCEPTION 'FALHOU: a lista tem função que não grava mais em finance_entries: %',
      ARRAY(SELECT unnest(v_lista) EXCEPT SELECT unnest(v_banco) ORDER BY 1);
  END IF;
END $$;

ROLLBACK;
