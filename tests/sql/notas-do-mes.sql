-- R66 (20261124003606): as comandas do mês e a nota de cada uma, a marca "resolvi fora do Brizu" e o arquivo do contador.
--
-- Prova: só dona, sócia e administração; cada comanda fechada do mês num grupo só, no relógio do estabelecimento; nota de
-- teste não conta; a marca impede nota em dobro, não esconde nota do emissor e se desfaz com o registro guardado; o mês
-- escolhido pelo dia do contador; 2.000 comandas em páginas, sem repetir nem faltar; e o arquivo do contador com o número e a
-- situação da nota sem mudar valor, linha nem total.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
-- Contraprova: sem a recusa em private.brizu_nota_conta(), com is_shop_staff na leitura, contando nota de teste ou com o mês em
-- UTC, este arquivo REPROVA.
BEGIN;

CREATE FUNCTION pg_temp.linha(_res jsonb, _comanda uuid) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT x FROM jsonb_array_elements(_res -> 'linhas') x WHERE x ->> 'comanda_id' = _comanda::text;
$f$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_socia constant uuid := gen_random_uuid();
  v_admin constant uuid := gen_random_uuid();
  v_gerente constant uuid := gen_random_uuid();
  v_recepcao constant uuid := gen_random_uuid();
  v_prof constant uuid := gen_random_uuid();
  v_cliente constant uuid := gen_random_uuid();
  v_estranho constant uuid := gen_random_uuid();
  v_outra constant uuid := gen_random_uuid();
  v_loja uuid; v_loja2 uuid; v_corte uuid; v_ficha uuid; v_c uuid; v_alheia uuid; v_receita uuid; v_marca uuid;
  k uuid[] := '{}'; v_grupos text[]; v_vistas uuid[] := '{}'; v_j jsonb; v_x jsonb; v_antes jsonb; v_g text; v_hoje date; p record;
  v_de timestamptz; v_id uuid; v_inicio timestamptz; v_barrou boolean; v_f text;
  v_tela interval;
  v_arquivo interval;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'mes-' || u || '@teste.invalid'
    FROM unnest(ARRAY[v_dona, v_socia, v_admin, v_gerente, v_recepcao, v_prof, v_cliente, v_estranho, v_outra]) AS u;
  INSERT INTO public.profiles (id, full_name) VALUES (v_admin, 'Ana Administra') ON CONFLICT (id) DO UPDATE SET full_name = excluded.full_name;
  INSERT INTO public.shops (owner_id, name, slug, cnpj, ramos, timezone)
  VALUES (v_dona, 'Estúdio Mês', 'prova-mes-' || replace(v_dona::text, '-', ''), '11222333000181', ARRAY['salao'], 'America/Sao_Paulo')
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (owner_id, name, slug, ramos, timezone)
  VALUES (v_outra, 'Outro', 'prova-mes-' || replace(v_outra::text, '-', ''), ARRAY['salao'], 'America/Sao_Paulo') RETURNING id INTO v_loja2;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_socia, 'owner'), (v_loja, v_admin, 'admin'), (v_loja, v_gerente, 'manager'),
    (v_loja, v_recepcao, 'reception'), (v_loja, v_prof, 'professional');
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 80, 60) RETURNING id INTO v_corte;
  INSERT INTO public.clients (shop_id, user_id, name, phone) VALUES (v_loja, v_cliente, 'Fulana Secreta', '11955553561') RETURNING id INTO v_ficha;
  -- 1 sem nota; 2 só produto; 3 só nota de teste; 4 emitida; 5 emitida com devolução; 6 conferindo; 7 conferindo há dois dias;
  -- 8 recusada; 9 cancelada; 10 cancelada e emitida de novo; 11 devolução parcial sem nota; 12 parada por configuração;
  -- 13 às 23h30 de 30/11 (entra); 14 à 0h30 de 1º/12 (não entra)
  FOR i IN 1..14 LOOP
    INSERT INTO public.comandas (shop_id, client_id, status, total_cents, closed_at)
    VALUES (v_loja, v_ficha, 'closed', 8000, CASE i WHEN 13 THEN '2026-12-01 02:30:00+00' WHEN 14 THEN '2026-12-01 03:30:00+00'
                                             ELSE '2026-11-10 15:00:00+00'::timestamptz + make_interval(mins => i) END) RETURNING id INTO v_c;
    k := k || v_c;
    INSERT INTO public.comanda_items (comanda_id, shop_id, kind, service_id, name, unit_price_cents, total_cents)
    VALUES (v_c, v_loja, CASE WHEN i = 2 THEN 'product' ELSE 'service' END, CASE WHEN i <> 2 THEN v_corte END, 'Corte', 8000, 8000);
    INSERT INTO public.finance_entries (shop_id, kind, amount_cents, entry_date, payment_method, comanda_id)
    VALUES (v_loja, 'income', 8000, CASE WHEN i = 14 THEN '2026-12-01'::date WHEN i = 13 THEN '2026-11-30' ELSE '2026-11-10' END, 'pix', v_c);
  END LOOP;
  -- aberta e cancelada não entram; a do outro estabelecimento também não
  INSERT INTO public.comandas (shop_id, status, total_cents) VALUES (v_loja, 'open', 8000);
  INSERT INTO public.comandas (shop_id, status, total_cents, closed_at) VALUES (v_loja, 'canceled', 8000, '2026-11-10 15:00:00+00');
  INSERT INTO public.comandas (shop_id, status, total_cents, closed_at) VALUES (v_loja2, 'closed', 8000, '2026-11-10 15:00:00+00') RETURNING id INTO v_alheia;
  INSERT INTO private.brizu_notas (shop_id, comanda_id, emissor, ambiente, estado, cnpj_prestador, valor_centavos, descricao, dia_do_servico,
                                   id_no_emissor, motivo, primeira_em, emitida_em, pedida_em)
  SELECT v_loja, k[t.i], 'motor_brizu', t.ambiente, t.estado, '11222333000181', 8000, 'Corte', '2026-11-10',
         CASE WHEN t.estado NOT IN ('falta_configurar', 'recusada') THEN gen_random_uuid() END, t.motivo, now() - t.ha,
         CASE WHEN t.estado IN ('emitida', 'cancelada') THEN now() END, now() - t.ha
    FROM (VALUES (3, 'homologacao', 'emitida', NULL, interval '1 hour'), (4, 'producao', 'emitida', NULL, interval '1 hour'),
                 (5, 'producao', 'emitida', NULL, interval '1 hour'), (6, 'producao', 'conferindo', 'sem_resposta', interval '1 hour'),
                 (7, 'producao', 'conferindo', 'sem_resposta', interval '2 days'), (8, 'producao', 'recusada', 'dado_recusado', interval '1 hour'),
                 (9, 'producao', 'cancelada', NULL, interval '1 hour'), (10, 'producao', 'cancelada', NULL, interval '3 hours'),
                 (10, 'producao', 'emitida', NULL, interval '1 hour'), (12, 'producao', 'falta_configurar', 'emissor_mudou', interval '1 hour')
         ) AS t(i, ambiente, estado, motivo, ha);
  INSERT INTO private.brizu_nota_arquivos (nota_id, numero, xml)
  SELECT n.id, CASE WHEN n.comanda_id = k[4] THEN '104' WHEN n.comanda_id = k[9] THEN '109' WHEN n.estado = 'cancelada' THEN '110' ELSE '111' END, '<a/>'
    FROM private.brizu_notas n WHERE n.comanda_id IN (k[3], k[4], k[9], k[10]) AND n.estado IN ('emitida', 'cancelada');
  FOREACH v_c IN ARRAY ARRAY[k[5], k[11]] LOOP
    SELECT f.id INTO v_receita FROM public.finance_entries f WHERE f.comanda_id = v_c;
    INSERT INTO public.finance_entries (id, shop_id, kind, amount_cents, entry_date, payment_method, devolve_receita_id)
    VALUES (gen_random_uuid(), v_loja, 'expense', 3000, '2026-11-12', 'pix', v_receita) RETURNING id INTO v_id;
    INSERT INTO private.brizu_devolucoes_de_balcao (id, shop_id, comanda_id, receita_id, lancamento_id, valor_cents, forma, feita_em)
    VALUES (gen_random_uuid(), v_loja, v_c, v_receita, v_id, 3000, 'pix', now());
  END LOOP;
  SET LOCAL session_replication_role = origin;

  -- cada papel, em cada função
  FOR p IN
    SELECT * FROM (VALUES
      ('dona', v_dona, true), ('sócia', v_socia, true), ('administração', v_admin, true), ('gerência', v_gerente, false),
      ('recepção', v_recepcao, false), ('profissional', v_prof, false), ('cliente', v_cliente, false),
      ('estranho', v_estranho, false), ('dona de outro estabelecimento', v_outra, false), ('sem conta', NULL::uuid, false)
    ) AS t(papel, conta, pode) LOOP
    IF (public.brizu_notas_do_mes(v_loja, p.conta, '2026-11-01', NULL, NULL, NULL) IS NOT NULL) IS DISTINCT FROM p.pode
       OR public.brizu_nota_dia_do_contador_gravar(v_loja, p.conta, 5) IS DISTINCT FROM p.pode THEN
      RAISE EXCEPTION 'FALHOU: ler ou gravar o dia, %', p.papel;
    END IF;
    IF public.brizu_nota_resolver_fora(v_loja, k[1], p.conta, 'contador_dispensou', NULL)
       IS DISTINCT FROM (CASE WHEN p.pode THEN 'ok' ELSE 'nao_encontrada' END) THEN
      RAISE EXCEPTION 'FALHOU: marcar, %', p.papel;
    END IF;
    SELECT f.id INTO v_marca FROM private.brizu_nota_resolvida_fora f WHERE f.comanda_id = k[1] AND f.desfeita_em IS NULL;
    IF (v_marca IS NOT NULL) IS DISTINCT FROM p.pode THEN RAISE EXCEPTION 'FALHOU: ficou marca, %', p.papel; END IF;
    IF p.pode THEN
      IF public.brizu_nota_resolver_fora_desfazer(v_loja, v_marca, v_gerente) IS DISTINCT FROM 'nao_encontrada'
         OR public.brizu_nota_resolver_fora_desfazer(v_loja2, v_marca, v_outra) IS DISTINCT FROM 'nao_encontrada'
         OR public.brizu_nota_resolver_fora_desfazer(v_loja, v_marca, p.conta) IS DISTINCT FROM 'ok'
         OR public.brizu_nota_resolver_fora_desfazer(v_loja, v_marca, p.conta) IS DISTINCT FROM 'nao_encontrada' THEN
        RAISE EXCEPTION 'FALHOU: desfazer, %', p.papel;
      END IF;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM private.brizu_nota_resolvida_fora f WHERE f.comanda_id = k[1] AND f.desfeita_por IS NOT NULL) IS DISTINCT FROM 3 THEN
    RAISE EXCEPTION 'FALHOU: o registro de quem desfez não ficou';
  END IF;
  IF public.brizu_nota_resolver_fora(v_loja, v_alheia, v_dona, 'contador_dispensou', NULL) IS DISTINCT FROM 'nao_encontrada'
     OR public.brizu_nota_resolver_fora(v_loja2, k[1], v_outra, 'contador_dispensou', NULL) IS DISTINCT FROM 'nao_encontrada' THEN
    RAISE EXCEPTION 'FALHOU: marcou comanda de outro estabelecimento';
  END IF;

  -- os grupos: cada comanda fechada do mês num só, no relógio do estabelecimento
  v_j := public.brizu_notas_do_mes(v_loja, v_dona, '2026-11-15', NULL, NULL, NULL);
  IF v_j ->> 'mes' IS DISTINCT FROM '2026-11-01' OR v_j ->> 'grupo' IS DISTINCT FROM 'atencao'
     OR v_j -> 'contagens' IS DISTINCT FROM
        '{"atencao": 4, "sem_nota": 4, "a_caminho": 1, "emitida": 2, "cancelada": 1, "sem_valor": 1}'::jsonb THEN
    RAISE EXCEPTION 'FALHOU: os grupos: %', v_j - 'linhas';
  END IF;
  FOR p IN SELECT * FROM (VALUES
      ('atencao', ARRAY[5, 7, 8, 12]), ('sem_nota', ARRAY[1, 3, 11, 13]), ('a_caminho', ARRAY[6]), ('emitida', ARRAY[4, 10]),
      ('cancelada', ARRAY[9]), ('fora', ARRAY[]::int[])) AS t(grupo, quais) LOOP
    v_x := public.brizu_notas_do_mes(v_loja, v_dona, '2026-11-01', p.grupo, NULL, NULL);
    IF (SELECT coalesce(array_agg(array_position(k, (x ->> 'comanda_id')::uuid) ORDER BY array_position(k, (x ->> 'comanda_id')::uuid)), '{}')
          FROM jsonb_array_elements(v_x -> 'linhas') x) IS DISTINCT FROM p.quais THEN
      RAISE EXCEPTION 'FALHOU: grupo %: %', p.grupo, v_x -> 'linhas';
    END IF;
  END LOOP;
  IF v_j::text ~ 'Fulana|Secreta|11955553561' THEN RAISE EXCEPTION 'FALHOU: saiu dado de cliente'; END IF;

  -- o que cada linha diz
  v_x := pg_temp.linha(v_j, k[5]);
  IF v_x -> 'dinheiro' IS DISTINCT FROM '{"pago": 8000, "voltou": 3000}'::jsonb OR v_x ->> 'estado' IS DISTINCT FROM 'emitida' THEN
    RAISE EXCEPTION 'FALHOU: emitida com devolução: %', v_x;
  END IF;
  v_j := public.brizu_notas_do_mes(v_loja, v_dona, '2026-11-01', 'sem_nota', NULL, NULL);
  IF pg_temp.linha(v_j, k[11]) -> 'dinheiro' IS DISTINCT FROM '{"pago": 8000, "voltou": 3000}'::jsonb
     OR (pg_temp.linha(v_j, k[3]) ->> 'so_teste')::boolean IS NOT TRUE OR pg_temp.linha(v_j, k[3]) ->> 'numero' IS NOT NULL
     OR (pg_temp.linha(v_j, k[1]) ->> 'so_teste')::boolean IS NOT FALSE THEN
    RAISE EXCEPTION 'FALHOU: sem nota: %', v_j -> 'linhas';
  END IF;
  v_x := pg_temp.linha(public.brizu_notas_do_mes(v_loja, v_dona, '2026-11-01', 'emitida', NULL, NULL), k[10]);
  IF v_x ->> 'numero' IS DISTINCT FROM '111' OR v_x -> 'canceladas' IS DISTINCT FROM '["110"]'::jsonb THEN
    RAISE EXCEPTION 'FALHOU: cancelada e emitida de novo: %', v_x;
  END IF;

  -- a marca: com nota que o emissor pode ter, não; a parada sai da fila; marcada, a comanda não aceita pedido
  FOREACH v_c IN ARRAY ARRAY[k[4], k[5], k[6], k[7], k[10]] LOOP
    IF public.brizu_nota_resolver_fora(v_loja, v_c, v_dona, 'direto_no_emissor', '9') IS DISTINCT FROM 'nota_no_emissor' THEN
      RAISE EXCEPTION 'FALHOU: marcou comanda com nota no emissor';
    END IF;
  END LOOP;
  IF public.brizu_nota_resolver_fora(v_loja, k[12], v_admin, 'direto_no_emissor', '777') IS DISTINCT FROM 'ok'
     OR public.brizu_nota_resolver_fora(v_loja, k[12], v_dona, 'contador_dispensou', NULL) IS DISTINCT FROM 'ja_marcada'
     OR public.brizu_nota_resolver_fora(v_loja, k[11], v_socia, 'contador_dispensou', NULL) IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'FALHOU: marcar';
  END IF;
  IF (SELECT n.estado FROM private.brizu_notas n WHERE n.comanda_id = k[12]) IS DISTINCT FROM 'recusada' THEN
    RAISE EXCEPTION 'FALHOU: a nota parada continuou podendo sair';
  END IF;
  -- a cancelada marcada sai de "canceladas" e entra em "resolvidas fora"; desfeita, volta. Um comando por vez: a leitura é
  -- STABLE e não enxerga o que o próprio comando acabou de gravar
  IF public.brizu_nota_resolver_fora(v_loja, k[9], v_dona, 'direto_no_emissor', NULL) IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'FALHOU: marcar a cancelada';
  END IF;
  IF public.brizu_notas_do_mes(v_loja, v_dona, '2026-11-01', NULL, NULL, NULL) -> 'contagens' IS DISTINCT FROM
        '{"atencao": 3, "sem_nota": 3, "a_caminho": 1, "emitida": 2, "fora": 3, "sem_valor": 1}'::jsonb
     OR public.brizu_nota_resolver_fora_desfazer(v_loja, (SELECT f.id FROM private.brizu_nota_resolvida_fora f
          WHERE f.comanda_id = k[9] AND f.desfeita_em IS NULL), v_dona) IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'FALHOU: a comanda marcada ficou em outro grupo';
  END IF;
  PERFORM public.brizu_emissor_gravar(v_loja, v_dona, 'motor_brizu', 'enc1:chave', '1111', NULL);
  PERFORM public.brizu_emissor_testado(v_loja, v_dona, (public.brizu_emissor_ver(v_loja, v_dona)->'emissor'->>'versao')::uuid,
                                       NULL, '11222333000181', '060101');
  IF public.brizu_nota_pedir(v_loja, k[12], v_recepcao, NULL, NULL) IS DISTINCT FROM 'resolvida_fora' THEN
    RAISE EXCEPTION 'FALHOU: a comanda marcada aceitou nota';
  END IF;
  v_x := pg_temp.linha(public.brizu_notas_do_mes(v_loja, v_dona, '2026-11-01', 'fora', NULL, NULL), k[12]) -> 'fora';
  IF v_x ->> 'por' IS DISTINCT FROM 'Ana Administra' OR v_x ->> 'numero' IS DISTINCT FROM '777' OR v_x ->> 'em' IS NULL THEN
    RAISE EXCEPTION 'FALHOU: quem marcou: %', v_x;
  END IF;
  IF public.brizu_nota_resolver_fora_desfazer(v_loja, (v_x ->> 'id')::uuid, v_socia) IS DISTINCT FROM 'ok'
     OR public.brizu_nota_pedir(v_loja, k[12], v_recepcao, NULL, NULL) IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'FALHOU: desfeita, a comanda não voltou a aceitar nota';
  END IF;
  -- a devolução continua impedindo a nota pelo app
  IF public.brizu_nota_resolver_fora_desfazer(v_loja, (SELECT f.id FROM private.brizu_nota_resolvida_fora f
        WHERE f.comanda_id = k[11] AND f.desfeita_em IS NULL), v_dona) IS DISTINCT FROM 'ok'
     OR public.brizu_nota_pedir(v_loja, k[11], v_dona, NULL, NULL) IS DISTINCT FROM 'houve_devolucao' THEN
    RAISE EXCEPTION 'FALHOU: a comanda com devolução aceitou nota';
  END IF;
  -- jeito inventado, número com letra e número em "dispensou"
  FOR p IN SELECT * FROM (VALUES ('inventado', NULL), ('direto_no_emissor', '12a'), ('contador_dispensou', '12')) AS t(como, numero) LOOP
    v_barrou := false;
    BEGIN
      PERFORM public.brizu_nota_resolver_fora(v_loja, k[1], v_dona, p.como, p.numero);
    EXCEPTION WHEN check_violation THEN v_barrou := true;
    END;
    IF NOT v_barrou THEN RAISE EXCEPTION 'FALHOU: aceitou % %', p.como, p.numero; END IF;
  END LOOP;

  -- o dia do contador: escolhe o mês, não apaga as outras respostas e só vai de 1 a 28
  v_hoje := private.brizu_dia_da_loja(v_loja, now());
  PERFORM public.brizu_nota_resposta_gravar(v_loja, v_dona, 'ja_emito', false);
  PERFORM public.brizu_nota_dia_do_contador_gravar(v_loja, v_dona, NULL);
  IF (public.brizu_notas_do_mes(v_loja, v_dona, NULL, NULL, NULL, NULL) ->> 'mes')::date IS DISTINCT FROM date_trunc('month', v_hoje)::date THEN
    RAISE EXCEPTION 'FALHOU: sem o dia, o mês é o de hoje';
  END IF;
  PERFORM public.brizu_nota_dia_do_contador_gravar(v_loja, v_dona, 28);
  v_j := public.brizu_notas_do_mes(v_loja, v_dona, NULL, NULL, NULL, NULL);
  IF (v_j ->> 'mes')::date IS DISTINCT FROM (date_trunc('month', v_hoje)
       - CASE WHEN extract(day FROM v_hoje) <= 28 THEN interval '1 month' ELSE interval '0' END)::date
     OR v_j ->> 'situacao' IS DISTINCT FROM 'ja_emito' OR (v_j ->> 'dia_do_contador')::int IS DISTINCT FROM 28
     OR (public.brizu_nota_resposta_ver(v_loja, v_dona) ->> 'parceiro')::boolean IS NOT FALSE THEN
    RAISE EXCEPTION 'FALHOU: o dia do contador: %', v_j - 'linhas';
  END IF;
  v_barrou := false;
  BEGIN
    PERFORM public.brizu_nota_dia_do_contador_gravar(v_loja, v_dona, 29);
  EXCEPTION WHEN check_violation THEN v_barrou := true;
  END;
  IF NOT v_barrou THEN RAISE EXCEPTION 'FALHOU: aceitou o dia 29'; END IF;
  FOREACH v_g IN ARRAY ARRAY['sem_valor', 'inventado'] LOOP
    v_barrou := false;
    BEGIN
      PERFORM public.brizu_notas_do_mes(v_loja, v_dona, NULL, v_g, NULL, NULL);
    EXCEPTION WHEN invalid_parameter_value THEN v_barrou := true;
    END;
    IF NOT v_barrou THEN RAISE EXCEPTION 'FALHOU: aceitou o grupo %', v_g; END IF;
  END LOOP;

  -- o arquivo do contador: a nota só na receita de comanda, e as mesmas linhas e os mesmos totais sem ela
  PERFORM public.brizu_nota_resolver_fora(v_loja, k[1], v_dona, 'direto_no_emissor', '555');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_dona, 'role', 'authenticated', 'amr',
    json_build_array(json_build_object('method', 'password', 'timestamp', extract(epoch FROM clock_timestamp())::bigint)))::text, true);
  v_j := public.brizu_exportar_para_o_contador(v_loja, '2026-11-01', '2026-11-30');
  PERFORM set_config('request.jwt.claims', '', true);
  IF v_j -> 'totais' IS DISTINCT FROM
       '{"receitas_centavos": 104000, "despesas_centavos": 6000, "devolucoes_centavos": 6000, "comissoes_centavos": 0, "comissoes_pagas_centavos": 0, "descontos_dados_centavos": 0}'::jsonb
     OR jsonb_array_length(v_j -> 'lancamentos') IS DISTINCT FROM 15
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_j -> 'lancamentos') x WHERE (x ? 'nota') IS DISTINCT FROM (x ->> 'tipo' = 'receita')) THEN
    RAISE EXCEPTION 'FALHOU: o arquivo do contador mudou: %', v_j -> 'totais';
  END IF;
  FOR p IN SELECT * FROM (VALUES (4, 'emitida', '104', NULL), (1, 'fora', NULL, '555'), (3, 'sem_nota', NULL, NULL), (2, 'sem_valor', NULL, NULL),
                                 (9, 'cancelada', '109', NULL), (10, 'emitida', '111', NULL)) AS t(i, grupo, numero, fora) LOOP
    SELECT x -> 'nota' INTO v_x FROM jsonb_array_elements(v_j -> 'lancamentos') x
     WHERE x ->> 'comanda' = left(k[p.i]::text, 8) AND x ->> 'tipo' = 'receita';
    IF v_x ->> 'grupo' IS DISTINCT FROM p.grupo OR v_x ->> 'numero' IS DISTINCT FROM p.numero OR v_x ->> 'fora_numero' IS DISTINCT FROM p.fora THEN
      RAISE EXCEPTION 'FALHOU: a nota no arquivo, comanda %: %', p.i, v_x;
    END IF;
  END LOOP;

  -- 2.000 comandas no mês: as páginas trazem todas, uma vez cada, em tempo de tela
  SET LOCAL session_replication_role = replica;
  WITH nova AS (
    INSERT INTO public.comandas (shop_id, status, total_cents, closed_at)
    -- quatro por instante: o desempate é o id
    SELECT v_loja, 'closed', 8000, '2026-09-10 12:00:00+00'::timestamptz + make_interval(mins => i / 4) FROM generate_series(1, 2000) i RETURNING id)
  INSERT INTO public.comanda_items (comanda_id, shop_id, kind, service_id, name, unit_price_cents, total_cents)
  SELECT n.id, v_loja, 'service', v_corte, 'Corte', 8000, 8000 FROM nova n;
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents, entry_date, payment_method, comanda_id)
  SELECT v_loja, 'income', 8000, '2026-09-10', 'pix', c.id FROM public.comandas c
   WHERE c.shop_id = v_loja AND c.closed_at BETWEEN '2026-09-01' AND '2026-10-01';
  SET LOCAL session_replication_role = origin;
  -- em produção o autovacuum faz isto; sem estatística, o livro seria cruzado com ele mesmo linha a linha
  ANALYZE public.comandas;
  ANALYZE public.comanda_items;
  ANALYZE public.finance_entries;
  v_de := NULL; v_id := NULL; v_inicio := clock_timestamp();
  v_antes := public.brizu_notas_do_mes(v_loja, v_dona, '2026-09-01', 'sem_nota', NULL, NULL);
  RAISE NOTICE 'notas-do-mes: 2.000 comandas em % ms', round(extract(epoch FROM clock_timestamp() - v_inicio) * 1000);
  v_tela := clock_timestamp() - v_inicio;
  IF v_tela > interval '8 seconds' THEN RAISE EXCEPTION 'FALHOU: 2.000 comandas demoram demais'; END IF;
  -- e o arquivo do contador dessas 2.000: quem está no app tem 8 segundos. A mesma conta por comanda da tela, medida na mesma
  -- hora: passar de três vezes o tempo dela é o arquivo refazendo trabalho, e não o computador ocupado
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_dona, 'role', 'authenticated', 'amr',
    json_build_array(json_build_object('method', 'password', 'timestamp', extract(epoch FROM clock_timestamp())::bigint)))::text, true);
  v_inicio := clock_timestamp();
  v_j := public.brizu_exportar_para_o_contador(v_loja, '2026-09-01', '2026-09-30');
  PERFORM set_config('request.jwt.claims', '', true);
  RAISE NOTICE 'notas-do-mes: arquivo do contador com 2.000 vendas em % ms', round(extract(epoch FROM clock_timestamp() - v_inicio) * 1000);
  v_arquivo := clock_timestamp() - v_inicio;
  IF v_arquivo > least(interval '8 seconds', greatest(interval '2 seconds', v_tela * 3)) THEN
    RAISE EXCEPTION 'FALHOU: o arquivo de 2.000 vendas demora demais: %, e a tela %', v_arquivo, v_tela;
  END IF;
  IF jsonb_array_length(v_j -> 'lancamentos') IS DISTINCT FROM 2000 THEN
    RAISE EXCEPTION 'FALHOU: o arquivo de 2.000 vendas veio com % linhas', jsonb_array_length(v_j -> 'lancamentos');
  END IF;
  LOOP
    v_vistas := v_vistas || (SELECT array_agg((x ->> 'comanda_id')::uuid) FROM jsonb_array_elements(v_antes -> 'linhas') x);
    EXIT WHEN (v_antes ->> 'tem_mais')::boolean IS NOT TRUE OR cardinality(v_vistas) > 500;
    v_de := (v_antes -> 'linhas' -> 49 ->> 'fechada_em')::timestamptz;
    v_id := (v_antes -> 'linhas' -> 49 ->> 'comanda_id')::uuid;
    v_antes := public.brizu_notas_do_mes(v_loja, v_dona, '2026-09-01', 'sem_nota', v_de, v_id);
  END LOOP;
  -- onze páginas bastam para ver se repete ou pula
  IF v_vistas IS DISTINCT FROM (SELECT array_agg(c.id ORDER BY c.closed_at DESC, c.id DESC) FROM (
       SELECT c.id, c.closed_at FROM public.comandas c WHERE c.shop_id = v_loja AND c.closed_at BETWEEN '2026-09-01' AND '2026-10-01'
        ORDER BY c.closed_at DESC, c.id DESC LIMIT 550) c) THEN
    RAISE EXCEPTION 'FALHOU: as páginas repetem ou pulam comanda (% lidas)', cardinality(v_vistas);
  END IF;

  FOREACH v_f IN ARRAY ARRAY['public.brizu_notas_do_mes(uuid, uuid, date, text, timestamptz, uuid)',
      'public.brizu_nota_resolver_fora(uuid, uuid, uuid, text, text)', 'public.brizu_nota_resolver_fora_desfazer(uuid, uuid, uuid)',
      'public.brizu_nota_dia_do_contador_gravar(uuid, uuid, integer)'] LOOP
    IF has_function_privilege('anon', v_f, 'EXECUTE') OR has_function_privilege('authenticated', v_f, 'EXECUTE') THEN
      RAISE EXCEPTION 'FALHOU: a API executa %', v_f;
    END IF;
  END LOOP;
  RAISE NOTICE 'notas-do-mes OK';
END $$;

ROLLBACK;
