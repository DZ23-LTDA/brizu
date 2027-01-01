-- Junção da 20261124003165 (agendar para outra pessoa) com a 20261124003275 (canais de aviso): as duas
-- recriam private.lgpd_decisao_por_tabela e public.exportar_dados_do_titular, e a 3275 roda depois.
-- Prova: a exportação do titular traz, ao mesmo tempo, as pessoas que a ficha dele agenda
-- (pessoas_atendidas), o "atendido" de cada agendamento e as escolhas de aviso (canais.escolhas_de_aviso);
-- e a lista da anonimização tem as linhas "apagar" das duas migrações, cada uma uma vez. No horário que o
-- titular marcou logado na ficha de outra pessoa, o "atendido" não sai (é dado da ficha dela). Se uma
-- recriar a função a partir da versão antiga, um dos lados some calado e esta prova reprova.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;

DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_joao constant uuid := gen_random_uuid();
  v_loja uuid; v_prof uuid; v_serv uuid; v_ficha uuid; v_outra uuid; v_ag uuid; v_alheio uuid;
  v_j jsonb; v_arq jsonb; v_linhas integer; v_tupla record;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES
    (v_dona, 'prova-junta-dona-' || v_dona || '@teste.invalid', now()),
    (v_joao, 'prova-junta-joao-' || v_joao || '@teste.invalid', now());
  INSERT INTO public.shops (ramos, owner_id, name, slug)
  VALUES (ARRAY['barbearia'], v_dona, 'Estúdio Junção', 'prova-junta-' || replace(v_dona::text, '-', '')) RETURNING id INTO v_loja;
  INSERT INTO public.professionals (shop_id, name, user_id, active) VALUES (v_loja, 'Ana', v_dona, true)
  RETURNING id INTO v_prof;
  INSERT INTO public.services (shop_id, name, price, duration_minutes) VALUES (v_loja, 'Corte', 50, 30)
  RETURNING id INTO v_serv;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id)
  VALUES (v_loja, 'João Titular', '11924470001', v_joao) RETURNING id INTO v_ficha;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status,
                                   price, atendido_nome)
  VALUES (v_loja, v_prof, v_serv, v_ficha, now() + interval '3 days', now() + interval '3 days 30 minutes',
          'confirmed', 50, 'Pedro')
  RETURNING id INTO v_ag;
  -- o João marcou logado na ficha de outra pessoa, com o nome de quem seria atendido
  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja, 'Outra Pessoa', '11924470002') RETURNING id INTO v_outra;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status,
                                   price, agendado_por, atendido_nome)
  VALUES (v_loja, v_prof, v_serv, v_outra, now() + interval '4 days', now() + interval '4 days 30 minutes',
          'confirmed', 50, v_joao, 'Lianara')
  RETURNING id INTO v_alheio;
  SET LOCAL session_replication_role = origin;
  -- a lista da ficha, gravada com os gatilhos ligados (o caminho de verdade)
  INSERT INTO public.atendidos_da_ficha (shop_id, client_id, apelido) VALUES (v_loja, v_ficha, 'Pedro');
  -- e o João desliga o e-mail de lembrete pela conta
  PERFORM pg_temp.como(v_joao);
  PERFORM public.brizu_definir_canal_de_aviso('email', 'nunca');
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true);

  v_j := public.exportar_dados_do_titular(v_joao, '203.0.113.9', 'teste/1.0');
  IF v_j->>'situacao' IS DISTINCT FROM 'ok' THEN
    RAISE EXCEPTION 'FALHOU: a exportação não saiu: %', v_j->>'situacao';
  END IF;
  v_arq := v_j->'arquivo';

  -- lado da 3165
  IF jsonb_typeof(v_arq->'pessoas_atendidas') IS DISTINCT FROM 'array'
     OR jsonb_array_length(v_arq->'pessoas_atendidas') <> 1
     OR v_arq->'pessoas_atendidas'->0->>'apelido' IS DISTINCT FROM 'Pedro' THEN
    RAISE EXCEPTION 'FALHOU: a exportação perdeu pessoas_atendidas (20261124003165): %', v_arq->'pessoas_atendidas';
  END IF;
  SELECT count(*) INTO v_linhas
    FROM jsonb_array_elements(coalesce(v_arq->'agendamentos', '[]'::jsonb)) AS e
   WHERE e->>'atendido' = 'Pedro';
  IF v_linhas <> 1 THEN
    RAISE EXCEPTION 'FALHOU: a exportação perdeu o "atendido" do agendamento (20261124003165): %', v_arq->'agendamentos';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_arq->'agendamentos') AS e
                  WHERE e->>'agendamento_id' = v_alheio::text AND e->>'vinculo' = 'agendado_por_voce'
                    AND e->>'atendido' IS NULL)
     OR position('Lianara' IN v_arq::text) > 0 THEN
    RAISE EXCEPTION 'FALHOU: o horário na ficha de outra pessoa levou o nome do atendido para a exportação';
  END IF;

  -- lado da 3275
  IF jsonb_typeof(v_arq->'canais'->'escolhas_de_aviso') IS DISTINCT FROM 'array'
     OR jsonb_array_length(v_arq->'canais'->'escolhas_de_aviso') <> 1
     OR v_arq->'canais'->'escolhas_de_aviso'->0->>'canal' IS DISTINCT FROM 'email'
     OR v_arq->'canais'->'escolhas_de_aviso'->0->>'escolha' IS DISTINCT FROM 'nunca' THEN
    RAISE EXCEPTION 'FALHOU: a exportação perdeu as escolhas de aviso (20261124003275): %', v_arq->'canais';
  END IF;

  -- a lista da anonimização com as linhas das duas, cada uma exatamente uma vez
  FOR v_tupla IN SELECT * FROM (VALUES ('public.atendidos_da_ficha', '20261124003165'),
                                       ('private.brizu_canais_de_aviso', '20261124003275'),
                                       ('private.brizu_links_de_saida', '20261124003275')) AS t (tabela, migracao)
  LOOP
    SELECT count(*) INTO v_linhas
      FROM private.lgpd_decisao_por_tabela() d
     WHERE d.tabela = v_tupla.tabela AND d.coluna = 'client_id' AND d.decisao = 'apagar';
    IF v_linhas <> 1 THEN
      RAISE EXCEPTION 'FALHOU: a lista da anonimização tem % linha(s) de % (%), esperado 1',
        v_linhas, v_tupla.tabela, v_tupla.migracao;
    END IF;
  END LOOP;
END $$;

ROLLBACK;
