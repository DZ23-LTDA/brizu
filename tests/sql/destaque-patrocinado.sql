-- Destaque patrocinado (20261124003640), por papel e no relógio:
--   * venda desligada não cobra nem vende, e a tela da responsável não recebe preço;
--   * só a super administração (com segundo fator) concede, encerra e configura; a loja só lê o próprio;
--   * só perfil assumido, na vitrine, com o ramo dele; um destaque por loja; grupo cheio diz "sem vaga";
--   * rodízio: em todas as horas, em N dias seguidos cada participante aparece em K, em cada posição uma vez;
--   * vencido, encerrado, fora da vitrine, mudado de cidade ou não assumido sai do topo sem rotina nenhuma;
--   * a vitrine lida por anon mostra o selo e a posição só de quem está no ar.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid, _aal text DEFAULT 'aal2') RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated', 'aal', _aal)::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;

CREATE FUNCTION pg_temp.voltar() RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  EXECUTE 'RESET ROLE';
  PERFORM set_config('request.jwt.claims', '', true);
END $f$;

-- loja pronta para aparecer na vitrine: assumida, com serviço, profissional e expediente
CREATE FUNCTION pg_temp.loja(_dona uuid, _n int, _cidade text DEFAULT 'Cidade Destaque Prova') RETURNS uuid
LANGUAGE plpgsql AS $f$
DECLARE v_id uuid := gen_random_uuid(); v_svc uuid := gen_random_uuid(); v_pro uuid := gen_random_uuid();
BEGIN
  INSERT INTO public.shops (id, owner_id, name, slug, timezone, business_type, marketplace_visible, plan_status,
                            bookings_enabled, trial_ends_at, city, state, ramos, claim_status)
  VALUES (v_id, _dona, 'Destaque Prova ' || _n, 'destaque-prova-' || _n, 'America/Sao_Paulo', 'barbearia', true,
          'active', true, now() + interval '30 days', _cidade, 'SP', ARRAY['barbearia', 'salao'], 'claimed');
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active, public_visible)
  VALUES (v_svc, v_id, 'Corte', 50, 30, true, true);
  INSERT INTO public.professionals (id, shop_id, name, active) VALUES (v_pro, v_id, 'Pro', true);
  INSERT INTO public.professional_services (professional_id, service_id, shop_id) VALUES (v_pro, v_svc, v_id);
  INSERT INTO public.business_hours (shop_id, weekday, opens_at, closes_at, closed)
  VALUES (v_id, 1, '09:00', '18:00', false);
  RETURN v_id;
END $f$;

-- a recusa esperada, pelo texto do erro
CREATE FUNCTION pg_temp.recusa(_sql text, _erro text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  BEGIN
    EXECUTE _sql;
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> _erro THEN
      RAISE EXCEPTION 'esperava "%", veio "%" em %', _erro, SQLERRM, _sql;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'devia recusar com "%": %', _erro, _sql;
END $f$;

CREATE FUNCTION pg_temp.falha_na_marca() RETURNS trigger LANGUAGE plpgsql AS $f$
BEGIN
  RAISE EXCEPTION 'falha simulada na marca';
END $f$;

DO $$
DECLARE
  v_super constant uuid := gen_random_uuid();
  v_dona constant uuid := gen_random_uuid();
  v_socia constant uuid := gen_random_uuid();
  v_adm constant uuid := gen_random_uuid();
  v_gerencia constant uuid := gen_random_uuid();
  v_recepcao constant uuid := gen_random_uuid();
  v_profissional constant uuid := gen_random_uuid();
  v_estranho constant uuid := gen_random_uuid();
  v_lojas uuid[] := '{}';
  v_quem uuid; v_loja uuid; v_fora uuid; v_outra_cidade uuid; v_id uuid; v_compra uuid; v_j jsonb;
  v_hora int; v_dia int; v_n int; v_inicio timestamptz; v_nomes text;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email)
  SELECT u, 'dst-' || u || '@teste.invalid'
    FROM unnest(ARRAY[v_super, v_dona, v_socia, v_adm, v_gerencia, v_recepcao, v_profissional, v_estranho]) u;
  INSERT INTO public.user_roles (user_id, role) VALUES (v_super, 'super_admin');
  FOR i IN 1..10 LOOP
    v_lojas := v_lojas || pg_temp.loja(v_dona, i);
  END LOOP;
  v_loja := v_lojas[1];
  v_outra_cidade := pg_temp.loja(v_dona, 11, 'Outra Cidade Prova');
  v_fora := pg_temp.loja(v_dona, 12);
  UPDATE public.shops SET marketplace_visible = false WHERE id = v_fora;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_socia, 'owner'), (v_loja, v_adm, 'admin'), (v_loja, v_gerencia, 'manager'),
    (v_loja, v_recepcao, 'reception'), (v_loja, v_profissional, 'professional');
  SET LOCAL session_replication_role = origin;

  -- ninguém lê as tabelas; quem executa o quê
  IF has_table_privilege('authenticated', 'private.brizu_destaques', 'SELECT')
     OR has_table_privilege('service_role', 'private.brizu_destaques', 'INSERT')
     OR has_table_privilege('authenticated', 'private.brizu_destaque_config', 'UPDATE')
     OR has_table_privilege('service_role', 'private.brizu_destaque_marcas', 'INSERT')
     OR has_table_privilege('service_role', 'private.brizu_destaque_config', 'UPDATE')
     OR has_function_privilege('service_role', 'public.brizu_destaque_conceder(uuid,text,integer)', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.brizu_destaque_configurar(boolean,integer,integer,integer,integer,integer)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.brizu_destaque_ativar_compra(uuid,text,integer,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_destaque_conceder(uuid,text,integer)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_destaque_painel()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_destaque_da_loja(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_destaque_ativar_compra(uuid,text,integer,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_destaque_ativar_compra(uuid,text,integer,text)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.brizu_destaque_criar(uuid,text,integer,text,text,integer,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('anon', 'public.brizu_destaques_no_ar()', 'EXECUTE') THEN
    RAISE EXCEPTION 'permissões do destaque fora do combinado';
  END IF;

  -- venda desligada: a compra é recusada, nada é gravado, nenhum preço vai para a tela
  PERFORM pg_temp.recusa(format(
    'SELECT public.brizu_destaque_ativar_compra(%L, %L, 7, %L)', v_loja, 'barbearia', 'pagamento-prova-1'),
    'cobranca_online_sem_conciliacao');
  -- o único papel que executa a compra também é recusado
  SET LOCAL ROLE service_role;
  PERFORM pg_temp.recusa(format(
    'SELECT public.brizu_destaque_ativar_compra(%L, %L, 30, %L)', v_loja, 'barbearia', 'pagamento-do-servidor-1'),
    'cobranca_online_sem_conciliacao');
  RESET ROLE;
  IF EXISTS (SELECT 1 FROM private.brizu_destaques) OR EXISTS (SELECT 1 FROM public.shops
       WHERE id = v_loja AND (marketplace_premium OR marketplace_premium_until IS NOT NULL)) THEN
    RAISE EXCEPTION 'venda desligada gravou alguma coisa';
  END IF;
  PERFORM pg_temp.como(v_dona);
  v_j := public.brizu_destaque_da_loja(v_loja);
  IF (v_j->>'venda_ligada')::boolean OR v_j->'pacotes' <> 'null'::jsonb OR v_j->'atual' <> 'null'::jsonb
     OR NOT (v_j->>'assumido')::boolean OR NOT (v_j->>'na_vitrine')::boolean THEN
    RAISE EXCEPTION 'tela da responsável com a venda desligada: %', v_j;
  END IF;
  PERFORM pg_temp.voltar();

  -- quem lê o da loja: responsável, sócia e administração; os outros não
  FOREACH v_quem IN ARRAY ARRAY[v_socia, v_adm] LOOP
    PERFORM pg_temp.como(v_quem);
    PERFORM public.brizu_destaque_da_loja(v_loja);
    PERFORM pg_temp.voltar();
  END LOOP;
  FOREACH v_quem IN ARRAY ARRAY[v_gerencia, v_recepcao, v_profissional, v_estranho] LOOP
    PERFORM pg_temp.como(v_quem);
    PERFORM pg_temp.recusa(format('SELECT public.brizu_destaque_da_loja(%L)', v_loja), 'so_responsavel');
    PERFORM pg_temp.voltar();
  END LOOP;

  -- conceder, encerrar, configurar, buscar e o painel: só a super administração com o segundo fator
  FOREACH v_quem IN ARRAY ARRAY[v_dona, v_socia, v_adm, v_gerencia, v_recepcao, v_profissional, v_estranho] LOOP
    PERFORM pg_temp.como(v_quem);
    PERFORM pg_temp.recusa(format('SELECT public.brizu_destaque_conceder(%L, %L, 7)', v_loja, 'barbearia'), 'so_super_admin');
    PERFORM pg_temp.recusa('SELECT public.brizu_destaque_painel()', 'so_super_admin');
    PERFORM pg_temp.recusa('SELECT public.brizu_destaque_buscar(''destaque-prova-1'')', 'so_super_admin');
    PERFORM pg_temp.recusa('SELECT public.brizu_destaque_configurar(true, 3, 9, 1, 1, 1)', 'so_super_admin');
    PERFORM pg_temp.recusa(format('SELECT public.brizu_destaque_encerrar(%L, %L)', gen_random_uuid(), 'motivo comprido'), 'so_super_admin');
    PERFORM pg_temp.voltar();
  END LOOP;
  PERFORM pg_temp.como(v_super, 'aal1');
  PERFORM pg_temp.recusa(format('SELECT public.brizu_destaque_conceder(%L, %L, 7)', v_loja, 'barbearia'), 'so_super_admin');
  PERFORM pg_temp.voltar();

  PERFORM pg_temp.como(v_super);
  v_j := public.brizu_destaque_buscar('  DESTAQUE-PROVA-1 ');
  IF v_j->>'shop_id' <> v_loja::text OR NOT (v_j->>'assumido')::boolean OR NOT (v_j->>'na_vitrine')::boolean THEN
    RAISE EXCEPTION 'busca pelo link: %', v_j;
  END IF;

  -- quem não pode ser destacado
  PERFORM pg_temp.recusa(format('SELECT public.brizu_destaque_conceder(%L, %L, 10)', v_loja, 'barbearia'), 'pacote_invalido');
  PERFORM pg_temp.recusa(format('SELECT public.brizu_destaque_conceder(%L, %L, 7)', v_loja, 'tattoo'), 'ramo_invalido');
  PERFORM pg_temp.recusa(format('SELECT public.brizu_destaque_conceder(%L, %L, 7)', v_fora, 'barbearia'), 'fora_da_vitrine');
  PERFORM pg_temp.voltar();
  UPDATE public.shops SET claim_status = 'imported' WHERE id = v_lojas[10];
  PERFORM pg_temp.como(v_super);
  PERFORM pg_temp.recusa(format('SELECT public.brizu_destaque_conceder(%L, %L, 7)', v_lojas[10], 'barbearia'), 'perfil_nao_assumido');
  PERFORM pg_temp.voltar();
  UPDATE public.shops SET claim_status = 'claimed' WHERE id = v_lojas[10];

  -- se a marca falhar, a concessão inteira volta: nem destaque, nem premium, nem registro na auditoria
  CREATE TRIGGER prova_marca_falha BEFORE INSERT ON private.brizu_destaque_marcas
    FOR EACH ROW EXECUTE FUNCTION pg_temp.falha_na_marca();
  PERFORM pg_temp.como(v_super);
  PERFORM pg_temp.recusa(format('SELECT public.brizu_destaque_conceder(%L, %L, 7)', v_loja, 'barbearia'),
    'falha simulada na marca');
  PERFORM pg_temp.voltar();
  DROP TRIGGER prova_marca_falha ON private.brizu_destaque_marcas;
  IF EXISTS (SELECT 1 FROM private.brizu_destaques WHERE shop_id = v_loja)
     OR EXISTS (SELECT 1 FROM public.shops
                 WHERE id = v_loja AND (marketplace_premium OR marketplace_premium_until IS NOT NULL))
     OR EXISTS (SELECT 1 FROM public.platform_audit_log
                 WHERE action = 'destaque.conceder' AND metadata->>'shop_id' = v_loja::text) THEN
    RAISE EXCEPTION 'a falha na marca deixou resto';
  END IF;

  -- nove no mesmo grupo cabem; a décima não; outro ramo e outra cidade são outra fila
  PERFORM pg_temp.como(v_super);
  FOR i IN 1..9 LOOP
    PERFORM public.brizu_destaque_conceder(v_lojas[i], 'barbearia', 30);
  END LOOP;
  PERFORM pg_temp.recusa(format('SELECT public.brizu_destaque_conceder(%L, %L, 7)', v_lojas[10], 'barbearia'), 'sem_vaga');
  PERFORM pg_temp.recusa(format('SELECT public.brizu_destaque_conceder(%L, %L, 7)', v_loja, 'salao'), 'ja_tem_destaque');
  PERFORM public.brizu_destaque_conceder(v_lojas[10], 'salao', 7);
  PERFORM public.brizu_destaque_conceder(v_outra_cidade, 'barbearia', 7);
  v_j := public.brizu_destaque_painel();
  IF jsonb_array_length(v_j->'grupos') <> 3 OR (v_j->>'venda_ligada')::boolean
     OR (SELECT max((g->>'participantes')::int) FROM jsonb_array_elements(v_j->'grupos') g) <> 9
     OR (SELECT count(*) FROM jsonb_array_elements(v_j->'grupos') g, jsonb_array_elements(g->'itens') i
          WHERE g->>'participantes' = '9' AND i->>'posicao' IS NOT NULL) <> 3 THEN
    RAISE EXCEPTION 'painel: %', v_j;
  END IF;
  PERFORM pg_temp.voltar();
  IF NOT (SELECT marketplace_premium AND marketplace_premium_until > now() + interval '29 days'
            FROM public.shops WHERE id = v_loja) THEN
    RAISE EXCEPTION 'a concessão não gravou o vencimento no estabelecimento';
  END IF;

  -- a vitrine lida por anon: 3 do grupo cheio, 1 do salão, 1 da outra cidade
  SET LOCAL ROLE anon;
  SELECT count(*), string_agg(destaque_posicao::text, ',' ORDER BY destaque_posicao) INTO v_n, v_nomes
    FROM public.marketplace_shops
   WHERE city_slug = 'cidade-destaque-prova' AND marketplace_premium AND id <> v_lojas[10];
  RESET ROLE;
  IF v_n <> 3 OR v_nomes <> '0,1,2' THEN
    RAISE EXCEPTION 'vitrine: % em destaque, posições %', v_n, v_nomes;
  END IF;
  IF EXISTS (SELECT 1 FROM public.marketplace_shops
              WHERE slug LIKE 'destaque-prova-%' AND marketplace_premium IS DISTINCT FROM (destaque_posicao IS NOT NULL)) THEN
    RAISE EXCEPTION 'selo e posição discordam';
  END IF;

  -- rodízio: cinco no grupo (as outras quatro saem), três vagas
  UPDATE private.brizu_destaques SET encerrado_em = now() WHERE shop_id = ANY (v_lojas[6:9]);
  v_inicio := date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + interval '1 day';
  FOR v_hora IN 0..23 LOOP
    CREATE TEMP TABLE vistos (loja uuid, posicao int) ON COMMIT DROP;
    FOR v_dia IN 0..4 LOOP
      INSERT INTO vistos
      SELECT d.shop_id, d.posicao FROM private.brizu_destaques_em(v_inicio + make_interval(days => v_dia, hours => v_hora)) d
       WHERE d.shop_id = ANY (v_lojas[1:5]);
    END LOOP;
    -- cada uma em 3 dos 5 dias, uma vez em cada posição
    IF (SELECT count(*) FROM (SELECT loja FROM vistos GROUP BY loja HAVING count(*) = 3 AND count(DISTINCT posicao) = 3) x) <> 5 THEN
      RAISE EXCEPTION 'rodízio injusto na hora %: %', v_hora,
        (SELECT jsonb_object_agg(loja, n) FROM (SELECT loja, count(*) n FROM vistos GROUP BY loja) y);
    END IF;
    DROP TABLE vistos;
  END LOOP;
  -- participantes e posições com divisor comum (6/3, 9/3, 4/2): na mesma hora, em N dias, cada um aparece K vezes
  DECLARE
    v_caso record;
  BEGIN
    FOR v_caso IN SELECT * FROM (VALUES (6, 3), (9, 3), (4, 2)) AS c(n, k) LOOP
      UPDATE private.brizu_destaques d SET encerrado_em = CASE WHEN array_position(v_lojas, d.shop_id) <= v_caso.n
             THEN NULL ELSE now() END
       WHERE d.shop_id = ANY (v_lojas[1:9]) AND d.ramo = 'barbearia';
      UPDATE private.brizu_destaque_config SET vagas = v_caso.k;
      FOR v_hora IN 0..23 LOOP
        IF (SELECT count(*) FROM (
              SELECT d.shop_id
                FROM generate_series(0, v_caso.n - 1) g(dia)
               CROSS JOIN LATERAL private.brizu_destaques_em(v_inicio + make_interval(days => g.dia, hours => v_hora)) d
               WHERE d.shop_id = ANY (v_lojas[1:9])
               GROUP BY d.shop_id
              HAVING count(*) = v_caso.k AND count(DISTINCT d.posicao) = v_caso.k) x) <> v_caso.n THEN
          RAISE EXCEPTION 'rodízio injusto com % participantes e % posições na hora %', v_caso.n, v_caso.k, v_hora;
        END IF;
      END LOOP;
    END LOOP;
    UPDATE private.brizu_destaque_config SET vagas = 3;
    UPDATE private.brizu_destaques d SET encerrado_em = CASE WHEN array_position(v_lojas, d.shop_id) <= 5
           THEN NULL ELSE now() END
     WHERE d.shop_id = ANY (v_lojas[1:9]) AND d.ramo = 'barbearia';
  END;
  -- determinístico: o mesmo instante dá o mesmo resultado; dentro da mesma hora nada troca
  IF EXISTS (
    SELECT * FROM private.brizu_destaques_em(v_inicio + interval '5 hours')
    EXCEPT SELECT * FROM private.brizu_destaques_em(v_inicio + interval '5 hours 59 minutes')) THEN
    RAISE EXCEPTION 'o topo trocou dentro da mesma hora';
  END IF;
  -- com folga de vaga (N <= K) todos aparecem o tempo todo
  IF (SELECT count(*) FROM private.brizu_destaques_em(v_inicio) WHERE shop_id = v_outra_cidade) <> 1 THEN
    RAISE EXCEPTION 'grupo com vaga sobrando escondeu o único participante';
  END IF;

  -- quem saiu do ar não entra na conta do revezamento que a responsável vê, mas segue dono do lugar
  UPDATE public.shops SET marketplace_visible = false WHERE id = v_lojas[2];
  PERFORM pg_temp.como(v_dona);
  v_j := public.brizu_destaque_da_loja(v_loja);
  IF (v_j->'atual'->>'participantes')::int <> 4 THEN
    RAISE EXCEPTION 'participantes conta quem está fora do ar: %', v_j;
  END IF;
  PERFORM pg_temp.voltar();
  IF NOT EXISTS (SELECT 1 FROM private.brizu_destaques WHERE shop_id = v_lojas[2] AND encerrado_em IS NULL) THEN
    RAISE EXCEPTION 'quem saiu do ar perdeu o lugar';
  END IF;
  UPDATE public.shops SET marketplace_visible = true WHERE id = v_lojas[2];

  -- vencimento: passou do fim, sai na própria consulta, sem rotina
  IF EXISTS (SELECT 1 FROM private.brizu_destaques_em(now() + interval '31 days')) THEN
    RAISE EXCEPTION 'destaque vencido continua no topo';
  END IF;
  UPDATE private.brizu_destaques SET inicio = now() - interval '8 days', fim = now() - interval '1 second'
   WHERE shop_id = v_outra_cidade;
  IF EXISTS (SELECT 1 FROM public.marketplace_shops WHERE id = v_outra_cidade AND marketplace_premium) THEN
    RAISE EXCEPTION 'vitrine mostra destaque vencido';
  END IF;
  PERFORM pg_temp.como(v_dona);
  v_j := public.brizu_destaque_da_loja(v_outra_cidade);
  IF v_j->'atual' <> 'null'::jsonb OR (v_j->>'ultimo_fim')::timestamptz IS DISTINCT FROM now() - interval '1 second' THEN
    RAISE EXCEPTION 'a tela não diz quando o destaque venceu: %', v_j;
  END IF;
  PERFORM pg_temp.voltar();
  -- vencido libera a vaga e a loja pode ser destacada de novo
  PERFORM pg_temp.como(v_super);
  PERFORM public.brizu_destaque_conceder(v_outra_cidade, 'barbearia', 7);
  PERFORM pg_temp.voltar();

  -- mudou de cidade, saiu da vitrine ou deixou de ser assumido: não aparece
  UPDATE public.shops SET city = 'Cidade Nova Prova' WHERE id = v_outra_cidade;
  IF EXISTS (SELECT 1 FROM private.brizu_destaques_em(now()) WHERE shop_id = v_outra_cidade) THEN
    RAISE EXCEPTION 'vaga levada para outra cidade';
  END IF;
  PERFORM pg_temp.como(v_dona);
  v_j := public.brizu_destaque_da_loja(v_outra_cidade);
  IF NOT (v_j->'atual'->>'mudou_de_lugar')::boolean OR (v_j->'atual'->>'no_ar')::boolean THEN
    RAISE EXCEPTION 'a tela não avisa da mudança de cidade: %', v_j;
  END IF;
  PERFORM pg_temp.voltar();
  UPDATE public.shops SET city = 'Outra Cidade Prova', claim_status = 'imported' WHERE id = v_outra_cidade;
  IF EXISTS (SELECT 1 FROM private.brizu_destaques_em(now()) WHERE shop_id = v_outra_cidade) THEN
    RAISE EXCEPTION 'perfil não assumido em destaque';
  END IF;

  -- encerrar: com motivo, sai na hora e limpa o registro da loja
  SELECT id INTO v_id FROM private.brizu_destaques WHERE shop_id = v_loja AND encerrado_em IS NULL;
  PERFORM pg_temp.como(v_super);
  PERFORM pg_temp.recusa(format('SELECT public.brizu_destaque_encerrar(%L, %L)', v_id, 'curto'), 'motivo_invalido');
  PERFORM public.brizu_destaque_encerrar(v_id, 'pedido do estabelecimento');
  PERFORM pg_temp.recusa(format('SELECT public.brizu_destaque_encerrar(%L, %L)', v_id, 'pedido do estabelecimento'), 'destaque_indisponivel');
  PERFORM pg_temp.voltar();
  IF EXISTS (SELECT 1 FROM public.shops WHERE id = v_loja AND (marketplace_premium OR marketplace_premium_until IS NOT NULL))
     OR EXISTS (SELECT 1 FROM public.marketplace_shops WHERE id = v_loja AND marketplace_premium) THEN
    RAISE EXCEPTION 'encerrado continua no topo';
  END IF;

  -- ligar a venda exige os três preços; só então a compra vale, uma vez por referência
  PERFORM pg_temp.como(v_super);
  PERFORM pg_temp.recusa('SELECT public.brizu_destaque_configurar(true, 3, 9, 100, NULL, 300)', 'sem_preco');
  PERFORM pg_temp.recusa('SELECT public.brizu_destaque_configurar(false, 3, 2, NULL, NULL, NULL)', 'vagas_invalidas');
  PERFORM pg_temp.recusa('SELECT public.brizu_destaque_configurar(false, 3, 9, 0, NULL, NULL)', 'preco_invalido');
  PERFORM public.brizu_destaque_configurar(true, 3, 9, 111, 222, 333);
  PERFORM pg_temp.voltar();
  -- venda ligada e com preço: a cobrança online continua travada e nada é gravado
  SET LOCAL ROLE service_role;
  PERFORM pg_temp.recusa(format('SELECT public.brizu_destaque_ativar_compra(%L, %L, 15, %L)', v_loja, 'barbearia', 'pagamento-travado-1'),
    'cobranca_online_sem_conciliacao');
  RESET ROLE;
  IF EXISTS (SELECT 1 FROM private.brizu_destaques WHERE origem = 'compra') THEN
    RAISE EXCEPTION 'a trava deixou passar uma compra';
  END IF;
  -- só nesta transação (desfeita no fim): com a trava aberta, o que a frente "ligar a venda" vai usar
  CREATE OR REPLACE FUNCTION private.brizu_destaque_conciliacao_pronta() RETURNS boolean
    LANGUAGE sql STABLE AS 'SELECT true';
  PERFORM pg_temp.como(v_super);
  PERFORM public.brizu_destaque_configurar(false, 3, 9, 111, 222, 333);
  PERFORM pg_temp.voltar();
  PERFORM pg_temp.recusa(format('SELECT public.brizu_destaque_ativar_compra(%L, %L, 15, %L)', v_loja, 'barbearia', 'pagamento-travado-2'),
    'venda_desligada');
  PERFORM pg_temp.como(v_super);
  PERFORM public.brizu_destaque_configurar(true, 3, 9, 111, 222, 333);
  PERFORM pg_temp.voltar();
  PERFORM pg_temp.recusa(format('SELECT public.brizu_destaque_ativar_compra(%L, %L, 15, %L)', v_loja, 'barbearia', 'curta'), 'referencia_invalida');
  v_compra := public.brizu_destaque_ativar_compra(v_loja, 'barbearia', 15, 'pagamento-prova-2');
  IF public.brizu_destaque_ativar_compra(v_loja, 'barbearia', 15, 'pagamento-prova-2') <> v_compra
     OR (SELECT count(*) FROM private.brizu_destaques WHERE referencia_pagamento = 'pagamento-prova-2') <> 1
     OR (SELECT preco_cents FROM private.brizu_destaques WHERE id = v_compra) <> 222 THEN
    RAISE EXCEPTION 'aviso de pagamento repetido criou outro destaque ou o preço veio errado';
  END IF;
  PERFORM pg_temp.recusa(format('SELECT public.brizu_destaque_ativar_compra(%L, %L, 15, %L)', v_lojas[2], 'barbearia', 'pagamento-prova-2'), 'referencia_reutilizada');
  PERFORM pg_temp.recusa('SELECT public.brizu_destaque_ativar_compra(NULL, NULL, NULL, ''pagamento-prova-2'')', 'referencia_reutilizada');
  PERFORM pg_temp.como(v_dona);
  v_j := public.brizu_destaque_da_loja(v_loja);
  IF jsonb_array_length(v_j->'pacotes') <> 3 OR v_j->'atual' = 'null'::jsonb THEN
    RAISE EXCEPTION 'tela com a venda ligada: %', v_j;
  END IF;
  PERFORM pg_temp.voltar();

  -- premium posto por fora: o destaque devolve o que havia; gravado por cima dele, não é mais tocado
  UPDATE public.shops SET marketplace_premium = true, marketplace_premium_until = '2031-01-01' WHERE id = v_lojas[8];
  PERFORM pg_temp.como(v_super);
  v_id := public.brizu_destaque_conceder(v_lojas[8], 'barbearia', 7);
  PERFORM public.brizu_destaque_encerrar(v_id, 'pedido do estabelecimento');
  PERFORM pg_temp.voltar();
  IF NOT (SELECT marketplace_premium AND marketplace_premium_until = '2031-01-01' FROM public.shops WHERE id = v_lojas[8])
     OR EXISTS (SELECT 1 FROM private.brizu_destaque_marcas WHERE shop_id = v_lojas[8]) THEN
    RAISE EXCEPTION 'encerrar não devolveu o premium que havia antes';
  END IF;
  PERFORM pg_temp.como(v_super);
  v_id := public.brizu_destaque_conceder(v_lojas[8], 'barbearia', 7);
  PERFORM pg_temp.voltar();
  IF NOT EXISTS (SELECT 1 FROM private.brizu_destaque_marcas WHERE shop_id = v_lojas[8] AND destaque_id = v_id) THEN
    RAISE EXCEPTION 'a concessão não marcou o que gravou';
  END IF;
  UPDATE public.shops SET marketplace_premium_until = '2032-02-02' WHERE id = v_lojas[8];
  IF EXISTS (SELECT 1 FROM private.brizu_destaque_marcas WHERE shop_id = v_lojas[8]) THEN
    RAISE EXCEPTION 'escrita por fora não tirou a marca';
  END IF;
  PERFORM pg_temp.como(v_super);
  PERFORM public.brizu_destaque_encerrar(v_id, 'pedido do estabelecimento');
  PERFORM pg_temp.voltar();
  IF NOT (SELECT marketplace_premium AND marketplace_premium_until = '2032-02-02' FROM public.shops WHERE id = v_lojas[8]) THEN
    RAISE EXCEPTION 'encerrar tocou em valor posto por fora';
  END IF;
  -- encerrado sai do rodízio; o premium posto por fora e válido continua honrado, sem posição
  IF EXISTS (SELECT 1 FROM private.brizu_destaques_em(now()) WHERE shop_id = v_lojas[8])
     OR NOT EXISTS (SELECT 1 FROM public.marketplace_shops
                     WHERE id = v_lojas[8] AND marketplace_premium AND destaque_posicao IS NULL) THEN
    RAISE EXCEPTION 'premium por fora depois do encerramento: fora da vitrine ou ainda no rodízio';
  END IF;

  -- premium só das colunas antigas: aparece sem prazo ou com prazo futuro, sai vencido ou desligado
  FOR v_j IN SELECT * FROM jsonb_array_elements(
      '[{"p":true,"ate":null,"ver":true},{"p":true,"ate":"2099-01-01","ver":true},
        {"p":true,"ate":"2020-01-01","ver":false},{"p":false,"ate":"2099-01-01","ver":false}]'::jsonb) LOOP
    UPDATE public.shops SET marketplace_premium = (v_j->>'p')::boolean,
                            marketplace_premium_until = (v_j->>'ate')::timestamptz WHERE id = v_lojas[7];
    IF (SELECT marketplace_premium FROM public.marketplace_shops WHERE id = v_lojas[7])
       IS DISTINCT FROM (v_j->>'ver')::boolean THEN
      RAISE EXCEPTION 'premium antigo errado na vitrine: %', v_j;
    END IF;
  END LOOP;

  -- durante um destaque, vale o anterior: válido segue com selo mesmo fora da vez; o gravado pelo destaque, não
  UPDATE public.shops SET marketplace_premium = true, marketplace_premium_until = '2099-01-01' WHERE id = v_lojas[7];
  PERFORM pg_temp.como(v_super);
  PERFORM public.brizu_destaque_conceder(v_lojas[7], 'barbearia', 7);
  PERFORM pg_temp.voltar();
  -- tira do rodízio sem encerrar (venceu): as colunas seguem como o destaque gravou
  UPDATE private.brizu_destaques SET inicio = now() - interval '8 days', fim = now() - interval '1 second'
   WHERE shop_id = v_lojas[7] AND encerrado_em IS NULL AND fim > now();
  IF NOT EXISTS (SELECT 1 FROM public.marketplace_shops
                  WHERE id = v_lojas[7] AND marketplace_premium AND destaque_posicao IS NULL) THEN
    RAISE EXCEPTION 'perdeu o premium anterior por causa do destaque';
  END IF;
  UPDATE private.brizu_destaque_marcas SET anterior_premium = false WHERE shop_id = v_lojas[7];
  IF (SELECT marketplace_premium FROM public.marketplace_shops WHERE id = v_lojas[7]) THEN
    RAISE EXCEPTION 'o que o destaque gravou virou premium antigo';
  END IF;

  -- anterior já vencido não é religado
  UPDATE public.shops SET marketplace_premium = true, marketplace_premium_until = '2020-01-01' WHERE id = v_lojas[9];
  PERFORM pg_temp.como(v_super);
  v_id := public.brizu_destaque_conceder(v_lojas[9], 'barbearia', 7);
  PERFORM public.brizu_destaque_encerrar(v_id, 'pedido do estabelecimento');
  PERFORM pg_temp.voltar();
  IF NOT (SELECT NOT marketplace_premium AND marketplace_premium_until = '2020-01-01' FROM public.shops WHERE id = v_lojas[9]) THEN
    RAISE EXCEPTION 'encerrar religou um premium anterior já vencido';
  END IF;

  -- apagar o estabelecimento leva os destaques junto
  DELETE FROM public.shops WHERE id = v_outra_cidade;
  IF EXISTS (SELECT 1 FROM private.brizu_destaques WHERE shop_id = v_outra_cidade) THEN
    RAISE EXCEPTION 'destaque órfão';
  END IF;
END $$;

ROLLBACK;
