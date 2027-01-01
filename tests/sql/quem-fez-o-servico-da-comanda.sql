-- Prova da 20261124003558: quem fez o serviço incluído na comanda, e a comissão dele. Pela API de verdade (supabase_admin; ver scripts/test-db-local.mjs).
--   P  todos os papéis em cada rotina, e em conexão nova; profissional de outro estabelecimento, inativo e inexistente;
--   F  fechar cria uma comissão por item marcado, pelo valor recebido, com a parte dela no desconto da conta (20261124003627); o do agendamento, o sem dono e o produto não geram;
--   Z  percentual: o do serviço, mesmo zero; sem ele, o do profissional. Mudar depois não muda a que nasceu;
--   D  dizer depois: comanda igual, uma vez só, 90 dias, sem percentual avisa;
--   L  a lista diz de onde veio; o devolvido da comanda só aparece para a gestão; excluir quem tem item é recusado.
-- Roda numa transação e DESFAZ tudo (ROLLBACK): npm run test:db-local
BEGIN;
DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'prova so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;

CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid NOT NULL DEFAULT gen_random_uuid()) ON COMMIT DROP;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER AS $f$ SELECT id FROM ids WHERE nome = _n $f$;
CREATE FUNCTION pg_temp.igual(_msg text, _veio text, _certo text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _veio IS DISTINCT FROM _certo THEN RAISE EXCEPTION 'FALHOU (%): esperado %, veio %', _msg, _certo, coalesce(_veio, 'nulo'); END IF;
END $f$;
-- roda _sql como a API roda para _quem; devolve o texto, o código da resposta ou a recusa
CREATE FUNCTION pg_temp.api(_quem text, _sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  BEGIN
    SET SESSION AUTHORIZATION authenticator;
    IF _quem = 'anon' THEN
      PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true); SET LOCAL ROLE anon;
    ELSE
      PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.id(_quem), 'role', 'authenticated')::text, true);
      SET LOCAL ROLE authenticated;
    END IF;
    EXECUTE _sql INTO v;
  EXCEPTION WHEN OTHERS THEN v := SQLSTATE || ':' || split_part(SQLERRM, ' for ', 1);
  END;
  RESET ROLE; RESET SESSION AUTHORIZATION;
  RETURN CASE WHEN v LIKE '{"ok"%' OR v LIKE '{"code"%' THEN coalesce(v::jsonb ->> 'code', 'ok') ELSE v END;
END $f$;

INSERT INTO ids (nome) VALUES ('dona'), ('socia'), ('admin'), ('gerente'), ('recepcao'), ('ana'), ('cliente'), ('estranho'), ('exmembro'), ('dona2'),
  ('loja'), ('loja2'), ('p:ana'), ('p:bia'), ('p:zero'), ('p:inativa'), ('p:fora'), ('c'), ('corte'), ('barba'), ('gratis'), ('atendimento'), ('comanda'), ('avulsa');

DO $$
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) SELECT id, '3558-' || id || '@teste.invalid', now() FROM ids
   WHERE nome IN ('dona', 'socia', 'admin', 'gerente', 'recepcao', 'ana', 'cliente', 'estranho', 'exmembro', 'dona2');
  INSERT INTO public.profiles (id, full_name) SELECT u.id, 'Prova' FROM auth.users u JOIN ids ON ids.id = u.id ON CONFLICT (id) DO NOTHING;
  INSERT INTO public.shops (id, owner_id, name, slug, timezone, trial_ends_at, ramos)
  SELECT pg_temp.id(l), pg_temp.id(d), 'Prova 3558', 'prova-3558-' || pg_temp.id(l), 'America/Sao_Paulo', now() + interval '20 days', '{barbearia}'
    FROM (VALUES ('loja', 'dona'), ('loja2', 'dona2')) v(l, d);
  INSERT INTO public.shop_members (shop_id, user_id, role)
  SELECT pg_temp.id('loja'), pg_temp.id(q), p::public.member_role
    FROM (VALUES ('dona', 'owner'), ('socia', 'owner'), ('admin', 'admin'), ('gerente', 'manager'), ('recepcao', 'reception'), ('ana', 'professional')) v(q, p);
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (pg_temp.id('loja2'), pg_temp.id('dona2'), 'owner');
  INSERT INTO public.professionals (id, shop_id, name, user_id, active, commission_pct)
  VALUES (pg_temp.id('p:ana'), pg_temp.id('loja'), 'Ana', pg_temp.id('ana'), true, 40), (pg_temp.id('p:bia'), pg_temp.id('loja'), 'Bia', NULL, true, 50),
         (pg_temp.id('p:zero'), pg_temp.id('loja'), 'Zero', NULL, true, 0), (pg_temp.id('p:inativa'), pg_temp.id('loja'), 'Inativa', NULL, false, 40),
         (pg_temp.id('p:fora'), pg_temp.id('loja2'), 'De Fora', NULL, true, 40);
  INSERT INTO public.clients (id, shop_id, name, phone, user_id) VALUES (pg_temp.id('c'), pg_temp.id('loja'), 'Cliente', '61900003558', pg_temp.id('cliente'));
  INSERT INTO public.services (id, shop_id, name, price, duration_minutes, commission_pct)
  VALUES (pg_temp.id('corte'), pg_temp.id('loja'), 'Corte', 100, 30, NULL), (pg_temp.id('barba'), pg_temp.id('loja'), 'Barba', 50, 30, NULL),
         (pg_temp.id('gratis'), pg_temp.id('loja'), 'Sem comissão', 50, 30, 0);
  INSERT INTO public.appointments (id, shop_id, professional_id, client_id, service_id, starts_at, ends_at, status, price)
  VALUES (pg_temp.id('atendimento'), pg_temp.id('loja'), pg_temp.id('p:ana'), pg_temp.id('c'), pg_temp.id('corte'), now() - interval '2 hours', now() - interval '1 hour', 'confirmed', 100);
  INSERT INTO public.comandas (id, shop_id, client_id, professional_id, appointment_id, status)
  VALUES (pg_temp.id('comanda'), pg_temp.id('loja'), pg_temp.id('c'), pg_temp.id('p:ana'), pg_temp.id('atendimento'), 'open'),
         (pg_temp.id('avulsa'), pg_temp.id('loja'), NULL, NULL, NULL, 'open');
  SET LOCAL session_replication_role = origin;
  -- o que veio do agendamento: gravado pelo banco, sem incluido_por
  INSERT INTO public.comanda_items (comanda_id, shop_id, kind, service_id, name, unit_price_cents, quantity, total_cents)
  VALUES (pg_temp.id('comanda'), pg_temp.id('loja'), 'service', pg_temp.id('corte'), 'Corte', 10000, 1, 10000);
END $$;

-- inclui pela API; guarda o item com o nome dado
CREATE FUNCTION pg_temp.inclui(_nome text, _quem text, _comanda text, _servico text, _centavos integer, _prof text DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE r text; v uuid := gen_random_uuid();
BEGIN
  r := pg_temp.api(_quem, format('INSERT INTO public.comanda_items (id, comanda_id, shop_id, kind, service_id, name, unit_price_cents, quantity, total_cents, professional_id)
    VALUES (%L, %L, %L, %L, %L, ''x'', %L, 1, %L, %L) RETURNING ''ok''', v, pg_temp.id(_comanda), pg_temp.id('loja'), CASE WHEN _servico IS NULL THEN 'product' ELSE 'service' END,
    pg_temp.id(_servico), _centavos, _centavos, pg_temp.id(_prof)));
  IF r = 'ok' THEN INSERT INTO ids VALUES (_nome, v); END IF;
  RETURN r;
END $f$;
CREATE FUNCTION pg_temp.marca(_quem text, _item text, _prof text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.api(_quem, format('SELECT public.brizu_marcar_quem_fez(%L, %L)::text', pg_temp.id(_item), pg_temp.id(_prof))) $f$;
CREATE FUNCTION pg_temp.diz(_quem text, _item text, _prof text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.api(_quem, format('SELECT public.brizu_dizer_quem_fez(%L, %L)::text', pg_temp.id(_item), pg_temp.id(_prof))) $f$;
CREATE FUNCTION pg_temp.fecha(_comanda text, _desconto integer DEFAULT 0) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.api('recepcao', format('SELECT ok::text || coalesce('':'' || reason, '''') FROM public.dz23_close_comanda(%L, %L, ''pix'', %L)', pg_temp.id('loja'), pg_temp.id(_comanda), _desconto)) $f$;
-- profissional:reais:situação:base:percentual do item, ou 'nada'
CREATE FUNCTION pg_temp.comissao(_item text) RETURNS text LANGUAGE sql VOLATILE AS $f$
  SELECT coalesce((SELECT string_agg(concat_ws(':', p.name, round(c.amount, 2), c.status, c.base_centavos, c.percentual::float8, c.appointment_id), ',')
                     FROM public.commissions c JOIN public.professionals p ON p.id = c.professional_id WHERE c.comanda_item_id = pg_temp.id(_item)), 'nada') $f$;
CREATE FUNCTION pg_temp.sem_dono(_quem text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.api(_quem, format('SELECT concat_ws('':'', r ->> ''total'', jsonb_array_length(r -> ''itens'')) FROM public.brizu_servicos_sem_quem_fez(%L) AS r', pg_temp.id('loja'))) $f$;

-- P e inclusão
DO $$
DECLARE q text;
BEGIN
  PERFORM pg_temp.igual('incluir dizendo quem fez', pg_temp.inclui('i:barba', 'recepcao', 'comanda', 'barba', 5000, 'p:bia'), 'ok');
  PERFORM pg_temp.igual('incluir sem dizer', pg_temp.inclui('i:sem', 'recepcao', 'comanda', 'barba', 3000), 'ok');
  PERFORM pg_temp.igual('serviço em zero', pg_temp.inclui('i:gratis', 'recepcao', 'comanda', 'gratis', 5000, 'p:ana'), 'ok');
  PERFORM pg_temp.igual('profissional em zero', pg_temp.inclui('i:zero', 'recepcao', 'comanda', 'barba', 5000, 'p:zero'), 'ok');
  PERFORM pg_temp.igual('a mesma pessoa duas vezes', pg_temp.inclui('i:dois', 'recepcao', 'comanda', 'barba', 3333, 'p:ana'), 'ok');
  FOREACH q IN ARRAY ARRAY['p:fora', 'p:inativa', 'dona'] LOOP
    PERFORM pg_temp.igual('incluir com ' || q, pg_temp.inclui('i:x', 'recepcao', 'comanda', 'barba', 5000, q), '23503:profissional_invalido');
    PERFORM pg_temp.igual('marcar ' || q, pg_temp.marca('recepcao', 'i:sem', q), 'PROFISSIONAL_INVALIDO');
  END LOOP;
  PERFORM pg_temp.igual('produto com quem fez', pg_temp.inclui('i:x', 'recepcao', 'comanda', NULL, 500, 'p:ana'), '23503:profissional_invalido');
  FOREACH q IN ARRAY ARRAY['dona', 'socia', 'admin', 'gerente', 'recepcao'] LOOP
    PERFORM pg_temp.igual(q || ' marca, troca e apaga', concat_ws('|', pg_temp.marca(q, 'i:sem', 'p:ana'), pg_temp.marca(q, 'i:sem', 'p:bia'), pg_temp.marca(q, 'i:sem', NULL)), 'ok|ok|ok');
  END LOOP;
  FOREACH q IN ARRAY ARRAY['ana', 'cliente', 'estranho', 'exmembro', 'dona2'] LOOP
    PERFORM pg_temp.igual(q || ' não marca', pg_temp.marca(q, 'i:sem', 'p:ana'), '42501:forbidden');
  END LOOP;
  PERFORM pg_temp.igual('sem conta', pg_temp.marca('anon', 'i:sem', 'p:ana'), '42501:permission denied');
  PERFORM pg_temp.igual('item que não existe', pg_temp.marca('dona', 'p:ana', 'p:ana'), '42501:forbidden');
  PERFORM pg_temp.igual('o do agendamento não se marca', pg_temp.api('dona', format('SELECT public.brizu_marcar_quem_fez(i.id, %L)::text FROM public.comanda_items i WHERE i.comanda_id = %L AND i.incluido_por IS NULL',
    pg_temp.id('p:ana'), pg_temp.id('comanda'))), 'ITEM_INVALIDO');
  FOREACH q IN ARRAY ARRAY['admin', 'gerente', 'recepcao', 'ana', 'cliente', 'estranho', 'exmembro', 'dona2'] LOOP
    PERFORM pg_temp.igual(q || ' não vê nem diz depois', pg_temp.sem_dono(q) || '|' || pg_temp.diz(q, 'i:sem', 'p:ana'), '42501:forbidden|42501:forbidden');
  END LOOP;
  PERFORM pg_temp.igual('a API não chama as de dentro', (SELECT count(*)::text FROM unnest(ARRAY['anon', 'authenticated', 'service_role']) AS r,
    unnest(ARRAY['private.brizu_criar_comissao_do_item(uuid,uuid)', 'private.brizu_comissoes_da_comanda(uuid)', 'private.brizu_servicos_sem_dono(uuid,uuid)',
                 'private.brizu_faz_servico_aqui(uuid,uuid)', 'private.brizu_devolvido_da_comissao_do_item(uuid,uuid)']) AS f WHERE has_function_privilege(r, f, 'EXECUTE')), '0');
END $$;

-- F e Z: a conta soma 100 + 50 + 30 + 50 + 50 + 33,33; o desconto de 20 se divide entre os 213,33 que a equipe incluiu (20261124003627)
DO $$
DECLARE v_foto text;
BEGIN
  PERFORM pg_temp.igual('aberta, nada nasce', pg_temp.comissao('i:barba') || '|' || pg_temp.sem_dono('dona'), 'nada|0:0');
  PERFORM pg_temp.igual('fecha com desconto', pg_temp.fecha('comanda', 2000), 'true');
  PERFORM pg_temp.igual('a de Bia, pelo percentual dela', pg_temp.comissao('i:barba'), 'Bia:22.66:pending:4531:50');
  PERFORM pg_temp.igual('a de Ana, com centavo', pg_temp.comissao('i:dois'), 'Ana:12.08:pending:3021:40');
  PERFORM pg_temp.igual('zero no serviço, zero na pessoa e sem dono', concat_ws('|', pg_temp.comissao('i:gratis'), pg_temp.comissao('i:zero'), pg_temp.comissao('i:sem')), 'nada|nada|nada');
  PERFORM pg_temp.igual('fechar de novo', pg_temp.fecha('comanda') || '|' || pg_temp.comissao('i:barba'), 'false:comanda_nao_esta_aberta|Bia:22.66:pending:4531:50');
  -- a do agendamento continua nascendo da conclusão, uma só
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
  PERFORM public.complete_appointment_with_consumption(pg_temp.id('atendimento'), pg_temp.id('dona'));
  PERFORM pg_temp.igual('a do atendimento', (SELECT string_agg(round(amount, 2) || ':' || coalesce(comanda_item_id::text, 'sem item'), ',') FROM public.commissions WHERE appointment_id = pg_temp.id('atendimento')), '40.00:sem item');
  UPDATE public.professionals SET commission_pct = 10 WHERE id = pg_temp.id('p:bia');
  PERFORM pg_temp.igual('mudar o percentual não muda a que nasceu', pg_temp.comissao('i:barba'), 'Bia:22.66:pending:4531:50');
  PERFORM pg_temp.igual('fechada não se marca', pg_temp.marca('dona', 'i:sem', 'p:ana'), 'COMANDA_FECHADA');

  -- D
  v_foto := (SELECT md5(c::text || (SELECT string_agg(i::text, ',' ORDER BY i.id) FROM public.comanda_items i WHERE i.comanda_id = c.id)) FROM public.comandas c WHERE c.id = pg_temp.id('comanda'));
  PERFORM pg_temp.igual('a dona e a sócia veem um', pg_temp.sem_dono('dona') || '|' || pg_temp.sem_dono('socia'), '1:1|1:1');
  PERFORM pg_temp.igual('dizer com quem não pode', concat_ws('|', pg_temp.diz('dona', 'i:sem', 'p:fora'), pg_temp.diz('dona', 'i:sem', 'p:inativa'), pg_temp.diz('dona', 'i:sem', NULL)),
    'PROFISSIONAL_INVALIDO|PROFISSIONAL_INVALIDO|PROFISSIONAL_INVALIDO');
  PERFORM pg_temp.igual('sem percentual avisa e continua na lista', pg_temp.diz('dona', 'i:sem', 'p:zero') || '|' || pg_temp.sem_dono('dona'), 'SEM_PERCENTUAL|1:1');
  PERFORM pg_temp.igual('o que já tem dono não entra', pg_temp.diz('dona', 'i:barba', 'p:ana') || '|' || pg_temp.diz('dona', 'i:gratis', 'p:ana'), 'FORA_DA_LISTA|FORA_DA_LISTA');
  UPDATE public.shops SET trial_ends_at = now() - interval '400 days', plan_status = 'canceled' WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.igual('plano vencido não cria', pg_temp.diz('dona', 'i:sem', 'p:ana'), '42501:shop_is_read_only');
  UPDATE public.shops SET trial_ends_at = now() + interval '20 days', plan_status = 'trialing' WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.igual('a sócia diz; de novo, não', pg_temp.diz('socia', 'i:sem', 'p:ana') || '|' || pg_temp.diz('dona', 'i:sem', 'p:bia'), 'ok|FORA_DA_LISTA');
  PERFORM pg_temp.igual('nasceu uma', pg_temp.comissao('i:sem') || '|' || pg_temp.sem_dono('dona'), 'Ana:10.88:pending:2719:40|0:0');
  PERFORM pg_temp.igual('a comanda ficou igual', (SELECT md5(c::text || (SELECT string_agg(i::text, ',' ORDER BY i.id) FROM public.comanda_items i WHERE i.comanda_id = c.id)) FROM public.comandas c WHERE c.id = pg_temp.id('comanda')), v_foto);
  UPDATE public.commissions SET status = 'canceled' WHERE comanda_item_id = pg_temp.id('i:sem');
  PERFORM pg_temp.igual('a cancelada não volta à lista', pg_temp.sem_dono('dona'), '0:0');
END $$;

-- avulsa, com desconto de metade, e o prazo; e a de 100%, que não pergunta nem gera
DO $$
BEGIN
  PERFORM pg_temp.igual('avulsa', concat_ws('|', pg_temp.inclui('i:av1', 'dona', 'avulsa', 'corte', 10000, 'p:ana'), pg_temp.inclui('i:av2', 'dona', 'avulsa', 'barba', 0, 'p:ana'), pg_temp.inclui('i:av3', 'dona', 'avulsa', 'barba', 5000),
    pg_temp.inclui('i:av4', 'dona', 'avulsa', 'gratis', 5000)), 'ok|ok|ok|ok');
  PERFORM pg_temp.igual('desconto de metade', pg_temp.fecha('avulsa', 10000), 'true');
  PERFORM pg_temp.igual('a comissão é sobre a metade recebida; a R$ 0,00 não gera', pg_temp.comissao('i:av1') || '|' || pg_temp.comissao('i:av2'), 'Ana:20.00:pending:5000:40|nada');
  PERFORM pg_temp.igual('uma na lista: a de 0% não pede resposta', pg_temp.sem_dono('dona'), '1:1');
  PERFORM pg_temp.igual('a lista mostra a base recebida', (SELECT base_centavos::text FROM private.brizu_servicos_sem_dono(pg_temp.id('loja'))), '2500');
  SET LOCAL session_replication_role = replica;
  UPDATE public.comandas SET discount_cents = 20000 WHERE id = pg_temp.id('avulsa');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.igual('com 100% de desconto não há o que perguntar', pg_temp.sem_dono('dona'), '0:0');
  SET LOCAL session_replication_role = replica;
  UPDATE public.comandas SET discount_cents = 10000 WHERE id = pg_temp.id('avulsa');
  SET LOCAL session_replication_role = origin;
  SET LOCAL session_replication_role = replica;
  UPDATE public.comandas SET closed_at = now() - interval '91 days' WHERE id = pg_temp.id('avulsa');
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.igual('depois de 90 dias', pg_temp.sem_dono('dona') || '|' || pg_temp.diz('dona', 'i:av3', 'p:ana'), '0:0|FORA_DA_LISTA');
END $$;

-- L
CREATE FUNCTION pg_temp.na_lista(_quem text, _prof text, _item text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.api(_quem, format('SELECT concat_ws('':'', i #>> ''{servico_da_comanda,nome}'', i #>> ''{servico_da_comanda,percentual}'', i #>> ''{servico_da_comanda,base_centavos}'', coalesce(i ->> ''devolvido_centavos'', ''-''))
    FROM jsonb_array_elements(public.brizu_comissoes_lista(%L, %L) -> ''itens'') AS i WHERE i ->> ''id'' = %L', pg_temp.id('loja'), pg_temp.id(_prof),
    (SELECT c.id FROM public.commissions c WHERE c.comanda_item_id = pg_temp.id(_item)))) $f$;
DO $$
BEGIN
  PERFORM pg_temp.igual('de onde veio, para a dona e para quem fez', pg_temp.na_lista('dona', 'p:ana', 'i:av1') || '|' || pg_temp.na_lista('ana', NULL, 'i:av1'), 'Corte:40:5000:0|Corte:40:5000:-');
  SET LOCAL session_replication_role = replica;
  INSERT INTO private.brizu_devolucoes_de_balcao (id, shop_id, comanda_id, receita_id, lancamento_id, valor_cents, forma, motivo, feita_por, feita_em)
  VALUES (gen_random_uuid(), pg_temp.id('loja'), pg_temp.id('avulsa'), gen_random_uuid(), gen_random_uuid(), 700, 'pix', 'prova', pg_temp.id('dona'), now());
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.igual('o devolvido, só para a gestão', pg_temp.na_lista('dona', 'p:ana', 'i:av1') || '|' || pg_temp.na_lista('ana', NULL, 'i:av1'), 'Corte:40:5000:700|Corte:40:5000:-');
  DELETE FROM public.commissions WHERE professional_id = pg_temp.id('p:zero');
  BEGIN
    DELETE FROM public.professionals WHERE id = pg_temp.id('p:zero');
    RAISE EXCEPTION 'FALHOU: excluiu quem tem serviço na comanda';
  EXCEPTION WHEN foreign_key_violation THEN
    PERFORM pg_temp.igual('desative em vez de excluir', (SQLERRM LIKE '%Desative em vez de excluir.')::text, 'true');
  END;
  -- o estabelecimento inteiro sai, com comandas, itens e comissões
  DELETE FROM public.shops WHERE id = pg_temp.id('loja');
  PERFORM pg_temp.igual('excluir o estabelecimento', (SELECT count(*)::text FROM public.comanda_items WHERE shop_id = pg_temp.id('loja')), '0');
END $$;
ROLLBACK;
