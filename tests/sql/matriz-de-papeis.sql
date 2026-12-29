-- Matriz de permissão por papel na loja, pela API de verdade (PLANO-BRIZU R59
-- itens 11 a 15, R24; R62 como item 62 e R64 como item 64). A fonte do esperado é tests/fixtures/matriz-de-papeis.json:
-- a tabela "matriz" abaixo é a cópia das ações de camada 'api' (as de camada
-- 'tela' são provadas no unit), e tests/unit/matriz-de-papeis.test.ts reprova se
-- as duas divergirem. Cada célula (ação x papel) roda numa sessão
-- authenticator com o papel e o JWT da pessoa (por isso roda como supabase_admin;
-- ver scripts/test-db-local.mjs) e anota se a ação passou. No fim, TODAS as
-- células que divergem do esperado saem numa mensagem só.
-- Papéis: dona (shops.owner_id), sócia (membro owner), admin, gerente (manager), recepção (reception),
-- profissional da loja, profissional de OUTRA loja, ex-dona (a loja trocou de dona), conta sem papel nenhum e anon.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

CREATE FUNCTION pg_temp.como(_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  -- sem a pessoa (nome trocado em ids), a célula viraria "negou" para tudo
  IF _uid IS NULL THEN
    RAISE EXCEPTION 'FALHOU: pessoa sem id na montagem';
  END IF;
  PERFORM set_config('request.jwt.claims',
    json_build_object('sub', _uid, 'role', 'authenticated')::text, true);
  EXECUTE 'SET LOCAL ROLE authenticated';
END $f$;
CREATE FUNCTION pg_temp.anonimo() RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', '{"role":"anon"}', true);
  EXECUTE 'SET LOCAL ROLE anon';
END $f$;
CREATE TEMP TABLE ids (nome text PRIMARY KEY, id uuid) ON COMMIT DROP;
GRANT SELECT ON ids TO PUBLIC;
CREATE FUNCTION pg_temp.id(_n text) RETURNS uuid LANGUAGE sql STABLE AS $f$
  SELECT id FROM ids WHERE nome = _n
$f$;
CREATE TEMP TABLE resultado (acao text, papel text, passou boolean, PRIMARY KEY (acao, papel)) ON COMMIT DROP;
GRANT SELECT, INSERT ON resultado TO PUBLIC;

-- a matriz: cópia de tests/fixtures/matriz-de-papeis.json (o unit confere
-- o trecho entre "início da matriz" e "fim da matriz")
CREATE TEMP TABLE matriz (acao text, item int, papel text, permitido boolean) ON COMMIT DROP;
INSERT INTO matriz (acao, item, papel, permitido)
SELECT a.acao, a.item, p.papel, p.papel = ANY (a.permitido)
  -- início da matriz
  FROM (VALUES
    ('ver_preco_de_outro_dia', 11, ARRAY['dona', 'dona_socia', 'admin', 'gerente', 'recepcao']),
    ('ver_preco_de_hoje', 11, ARRAY['dona', 'dona_socia', 'admin', 'gerente', 'recepcao']),
    ('ler_eventos_de_falta', 12, ARRAY['dona', 'dona_socia']),
    ('vender_pacote', 13, ARRAY['dona', 'dona_socia', 'admin', 'gerente', 'recepcao']),
    ('cancelar_pacote_vendido', 13, ARRAY['dona', 'dona_socia', 'admin', 'gerente']),
    ('alterar_sessoes_usadas_direto', 13, ARRAY[]::text[]),
    ('apagar_pacote_vendido', 13, ARRAY[]::text[]),
    ('editar_catalogo_de_pacotes', 13, ARRAY['dona', 'dona_socia', 'admin', 'gerente']),
    ('previa_do_esperado_em_caixa_confere', 14, ARRAY['dona', 'dona_socia', 'admin', 'gerente', 'recepcao']),
    ('fechar_caixa', 14, ARRAY['dona', 'dona_socia', 'admin', 'gerente', 'recepcao']),
    ('ler_comissoes_de_outro_profissional', 15, ARRAY['dona', 'dona_socia']),
    ('pagar_comissoes', 15, ARRAY['dona', 'dona_socia']),
    ('apagar_profissional_com_historico', 15, ARRAY[]::text[]),
    ('ler_lancamentos_financeiros', 15, ARRAY['dona', 'dona_socia']),
    ('ler_recebimentos', 15, ARRAY['dona', 'dona_socia']),
    ('ler_receita_pela_sofia', 15, ARRAY['dona', 'dona_socia']),
    ('ler_financeiro_do_mes', 15, ARRAY['dona', 'dona_socia']),
    ('lancar_corrigir_e_cancelar', 15, ARRAY['dona', 'dona_socia']),
    ('lancar_a_sangria_como_despesa', 14, ARRAY['dona', 'dona_socia', 'admin', 'gerente', 'recepcao']),
    ('ler_relatorio', 15, ARRAY['dona', 'dona_socia']),
    ('ler_observacao_da_ficha', 62, ARRAY['dona', 'dona_socia', 'admin', 'gerente', 'recepcao']),
    ('salvar_ficha_com_observacao', 62, ARRAY['dona', 'dona_socia', 'admin', 'gerente', 'recepcao']),
    ('lancar_bloqueio', 62, ARRAY['dona', 'dona_socia', 'admin', 'gerente']),
    ('remover_bloqueio', 62, ARRAY['dona', 'dona_socia', 'admin', 'gerente']),
    ('lancar_bloqueio_avulso', 62, ARRAY['dona', 'dona_socia', 'admin', 'gerente']),
    ('lancar_bloqueio_semanal', 62, ARRAY['dona', 'dona_socia', 'admin', 'gerente']),
    ('encerrar_bloqueio_semanal', 62, ARRAY['dona', 'dona_socia', 'admin', 'gerente']),
    ('bloquear_a_propria_agenda', 62, ARRAY['profissional']),
    ('tirar_a_propria_folga', 62, ARRAY[]::text[]),
    ('bloquear_agenda_de_colega', 62, ARRAY[]::text[]),
    ('ver_bloqueios_lancados_pela_equipe', 62, ARRAY['dona', 'dona_socia', 'admin', 'gerente']),
    ('criar_estabelecimento_direto', 64, ARRAY[]::text[]),
    ('apagar_estabelecimento_direto', 64, ARRAY[]::text[]),
    ('apontar_conexao_do_whatsapp_direto', 64, ARRAY[]::text[]),
    ('ler_fila_de_eventos', 64, ARRAY[]::text[]),
    ('por_mensagem_na_fila_direto', 64, ARRAY[]::text[]),
    ('ler_concessao_de_plano', 64, ARRAY[]::text[]),
    ('conceder_plano_direto', 64, ARRAY[]::text[]),
    ('desfazer_suspensao_direto', 64, ARRAY[]::text[]),
    ('incluir_membro_direto', 64, ARRAY[]::text[]),
    ('trocar_papel_direto', 64, ARRAY[]::text[]),
    ('remover_membro', 64, ARRAY['dona']),
    ('ler_convites_de_equipe', 64, ARRAY[]::text[]),
    ('gravar_fotos_do_estabelecimento', 64, ARRAY['dona', 'dona_socia', 'admin', 'gerente']),
    ('gravar_no_bucket_de_fotos', 64, ARRAY[]::text[]),
    ('gravar_tabela_interna', 64, ARRAY[]::text[]),
    ('ler_tabela_interna', 64, ARRAY[]::text[]),
    ('ler_percentual_de_comissao_do_colega', 64, ARRAY['dona', 'dona_socia', 'admin']),
    ('ler_a_propria_comissao', 64, ARRAY['dona', 'dona_socia', 'admin', 'profissional']),
    ('cancelar_atendimento_do_colega', 64, ARRAY['dona', 'dona_socia', 'admin', 'gerente', 'recepcao']),
    ('cancelar_o_proprio_atendimento', 64, ARRAY['dona', 'dona_socia', 'admin', 'gerente', 'recepcao', 'profissional']),
    ('ler_atendidos_da_ficha', 16, ARRAY['dona', 'dona_socia', 'admin', 'gerente', 'recepcao']),
    ('ver_atendido_no_proprio_horario', 16, ARRAY['dona', 'dona_socia', 'admin', 'gerente', 'recepcao', 'profissional']),
    ('gravar_atendido_direto', 16, ARRAY[]::text[]),
    ('ficha_ler_conteudo', 16, ARRAY['dona', 'dona_socia', 'admin', 'gerente']),
    ('ficha_gravar', 16, ARRAY['dona', 'dona_socia', 'admin', 'gerente']),
    ('ficha_ver_sinal_de_alerta', 16, ARRAY['dona', 'dona_socia', 'admin', 'gerente', 'recepcao']),
    ('ficha_liberar_leitura_da_recepcao', 16, ARRAY['dona', 'dona_socia']),
    ('registro_ler', 16, ARRAY['dona', 'dona_socia', 'admin', 'gerente']),
    ('registro_gravar', 16, ARRAY['dona', 'dona_socia', 'admin']),
    ('ler_cartao_do_cliente', 62, ARRAY[]::text[]),
    ('ler_dado_interno_do_estabelecimento', 62, ARRAY[]::text[]),
    ('ler_dado_fiscal', 62, ARRAY['dona', 'dona_socia']),
    ('gravar_dado_fiscal', 62, ARRAY['dona'])
  ) AS a(acao, item, permitido)
 CROSS JOIN (VALUES ('dona'), ('dona_socia'), ('admin'), ('gerente'), ('recepcao'), ('profissional'),
                    ('profissional_outra_loja'), ('ex_dona'), ('sem_papel'), ('anonimo')) AS p(papel);
  -- fim da matriz
GRANT SELECT ON matriz TO PUBLIC;

-- montagem: loja A com dona, admin, gerente, recepção, o profissional e um colega
-- (dono dos atendimentos e da comissão); loja B com o seu profissional
DO $$
DECLARE
  v_dona uuid := gen_random_uuid(); v_socia uuid := gen_random_uuid(); v_admin uuid := gen_random_uuid();
  v_gerente uuid := gen_random_uuid(); v_recep uuid := gen_random_uuid();
  v_prof uuid := gen_random_uuid(); v_colega uuid := gen_random_uuid();
  v_dona_b uuid := gen_random_uuid(); v_prof_b uuid := gen_random_uuid();
  v_solto uuid := gen_random_uuid(); v_ex uuid := gen_random_uuid();
  v_loja uuid; v_loja_b uuid; v_srv uuid; v_cli uuid; v_ficha_prof uuid; v_ficha_colega uuid;
  v_ontem uuid; v_hoje uuid; v_pacote uuid; v_vendido uuid; v_caixa uuid; v_comissao uuid; v_ini timestamptz;
  v_bloqueio uuid; v_serie uuid; v_do_colega uuid; v_do_prof uuid; v_do_atendido uuid;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at)
  SELECT u, 'prova-matriz-' || u || '@teste.invalid', now()
    FROM unnest(ARRAY[v_dona, v_socia, v_admin, v_gerente, v_recep, v_prof, v_colega, v_dona_b, v_prof_b, v_solto, v_ex]) AS u;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_ex, 'Prova Matriz A', 'prova-matriz-a-' || replace(v_dona::text, '-', ''),
          now() + interval '10 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja;
  INSERT INTO public.shops (ramos, owner_id, name, slug, trial_ends_at, timezone)
  VALUES (ARRAY['barbearia'], v_dona_b, 'Prova Matriz B', 'prova-matriz-b-' || replace(v_dona_b::text, '-', ''),
          now() + interval '10 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja_b;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_ex, 'owner'), (v_loja, v_dona, 'owner'), (v_loja, v_socia, 'owner'), (v_loja, v_admin, 'admin'), (v_loja, v_gerente, 'manager'),
    (v_loja, v_recep, 'reception'), (v_loja, v_prof, 'professional'), (v_loja, v_colega, 'professional'),
    (v_loja_b, v_dona_b, 'owner'), (v_loja_b, v_prof_b, 'professional')
  ON CONFLICT DO NOTHING;
  INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja, 'Profissional Prova', v_prof)
    RETURNING id INTO v_ficha_prof;
  INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja, 'Colega Prova', v_colega)
    RETURNING id INTO v_ficha_colega;
  INSERT INTO public.professionals (shop_id, name, user_id) VALUES (v_loja_b, 'Profissional B', v_prof_b);
  INSERT INTO public.services (shop_id, name) VALUES (v_loja, 'Corte Prova') RETURNING id INTO v_srv;
  INSERT INTO public.clients (shop_id, name, phone, stripe_customer_id, default_payment_method_id, archived_by)
  VALUES (v_loja, 'Cliente Prova', '+5511900000001', 'cus_matriz', 'pm_matriz', v_dona)
    RETURNING id INTO v_cli;
  INSERT INTO public.brizu_observacoes_da_ficha (client_id, shop_id, texto) VALUES (v_cli, v_loja, 'Prefere manhã');

  -- atendimentos do colega: um de 3 dias atrás e um de hoje, os dois com preço
  v_ini := date_trunc('day', statement_timestamp() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo';
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_ficha_colega, v_srv, v_cli, v_ini - interval '3 days' + interval '10 hours',
          v_ini - interval '3 days' + interval '11 hours', 'completed', 100)
  RETURNING id INTO v_ontem;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_ficha_colega, v_srv, v_cli, v_ini + interval '10 hours', v_ini + interval '11 hours',
          'completed', 50)
  RETURNING id INTO v_hoje;
  -- marcados para daqui a dias: um do colega e um do profissional
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_ficha_colega, v_srv, v_cli, v_ini + interval '30 days 10 hours', v_ini + interval '30 days 11 hours',
          'confirmed', 50)
  RETURNING id INTO v_do_colega;
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price)
  VALUES (v_loja, v_ficha_prof, v_srv, v_cli, v_ini + interval '30 days 12 hours', v_ini + interval '30 days 13 hours',
          'confirmed', 50)
  RETURNING id INTO v_do_prof;
  -- comissão do colega; falta registrada no atendimento antigo
  INSERT INTO public.commissions (shop_id, professional_id, appointment_id, amount, status)
  VALUES (v_loja, v_ficha_colega, v_ontem, 30, 'pending') RETURNING id INTO v_comissao;
  INSERT INTO public.barber_no_show_events (shop_id, appointment_id, scheduled_at, client_id, professional_id, charge_status)
  VALUES (v_loja, v_ontem, v_ini - interval '3 days' + interval '10 hours', v_cli, v_ficha_colega, 'pending');
  -- catálogo e pacote vendido
  INSERT INTO public.service_packages (shop_id, name, price_cents) VALUES (v_loja, 'Pacote Prova', 20000) RETURNING id INTO v_pacote;
  INSERT INTO public.client_packages (shop_id, client_id, package_id, total_sessions)
  VALUES (v_loja, v_cli, v_pacote, 5) RETURNING id INTO v_vendido;
  -- caixa aberto: abertura 1000, venda em dinheiro 500, suprimento 200 = esperado
  -- 1700 (a venda no pix, 900, fica fora dos dois cálculos)
  INSERT INTO public.cash_register_sessions (shop_id, opened_by, opening_amount_cents, status)
  VALUES (v_loja, v_recep, 1000, 'open') RETURNING id INTO v_caixa;
  INSERT INTO public.finance_entries (shop_id, kind, amount_cents, payment_method, cash_session_id, entry_date)
  VALUES (v_loja, 'income', 500, 'cash', v_caixa, (v_ini AT TIME ZONE 'America/Sao_Paulo')::date),
         (v_loja, 'income', 900, 'pix', v_caixa, (v_ini AT TIME ZONE 'America/Sao_Paulo')::date);
  INSERT INTO public.cash_movements (shop_id, session_id, kind, amount_cents)
  VALUES (v_loja, v_caixa, 'suprimento', 200);
  -- um bloqueio avulso e um que repete toda semana
  INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at)
  VALUES (v_loja, v_ficha_colega, v_ini + interval '20 days', v_ini + interval '21 days') RETURNING id INTO v_bloqueio;
  -- e um que o próprio colega lançou
  INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at, pelo_profissional)
  VALUES (v_loja, v_ficha_colega, v_ini + interval '22 days', v_ini + interval '23 days', true);
  INSERT INTO public.brizu_bloqueios_semanais (shop_id, professional_id, dia_da_semana, titulo, vale_de)
  VALUES (v_loja, v_ficha_colega, 3, 'Folga', v_ini::date) RETURNING id INTO v_serie;
  -- item 16: a ficha agenda o Pedro, e o horário do profissional é dele
  INSERT INTO public.atendidos_da_ficha (shop_id, client_id, apelido) VALUES (v_loja, v_cli, 'Pedro');
  INSERT INTO public.appointments (shop_id, professional_id, service_id, client_id, starts_at, ends_at, status, price, atendido_nome)
  VALUES (v_loja, v_ficha_prof, v_srv, v_cli, v_ini + interval '14 hours', v_ini + interval '15 hours', 'confirmed', 40, 'Pedro')
  RETURNING id INTO v_do_atendido;

  INSERT INTO public.shop_photos (shop_id, url, sort_order) VALUES (v_loja, 'https://exemplo.invalid/foto.webp', 0);
  INSERT INTO storage.objects (bucket_id, name) VALUES ('shop-assets', v_loja || '/logotipo.webp');
  INSERT INTO public.convites_de_equipe (shop_id, email, papel, token_hash, criado_por, expira_em)
  VALUES (v_loja, 'convidada@teste.invalid', 'reception', 'matriz-' || v_loja, v_dona, now() + interval '7 days');

  INSERT INTO public.aesthetic_anamnesis (shop_id, client_id, answers)
  VALUES (v_loja, v_cli, '{"versao_formulario":1,"blocos":{"saude":{"diabetes":true}}}'::jsonb);

  -- a venda no pix acima: para a matriz basta que a rotina responda, e não que mude
  INSERT INTO ids SELECT 'lancamento', f.id FROM public.finance_entries AS f WHERE f.shop_id = v_loja AND f.amount_cents = 900;
  INSERT INTO ids VALUES
    ('bloqueio', v_bloqueio), ('serie', v_serie), ('dona', v_dona), ('dona_socia', v_socia), ('admin', v_admin), ('gerente', v_gerente), ('recepcao', v_recep),
    ('profissional', v_prof), ('profissional_outra_loja', v_prof_b), ('ex_dona', v_ex), ('sem_papel', v_solto),
    ('loja', v_loja), ('ontem', v_ontem), ('hoje', v_hoje), ('pacote', v_pacote),
    ('vendido', v_vendido), ('caixa', v_caixa), ('ficha_colega', v_ficha_colega), ('comissao', v_comissao), ('cliente', v_cli),
    ('ficha_prof', v_ficha_prof), ('do_colega', v_do_colega), ('do_prof', v_do_prof), ('do_atendido', v_do_atendido);
  INSERT INTO public.user_roles (user_id, role) VALUES (v_ex, 'owner') ON CONFLICT DO NOTHING;
  SET LOCAL session_replication_role = origin;
  -- a loja troca de dona com os gatilhos ligados: a ex-dona sai da equipe (20261124003158)
  UPDATE public.shops SET owner_id = v_dona WHERE id = v_loja;
END $$;

-- authenticated tem os GRANTs de tudo o que a matriz mede: assim, para quem
-- tem papel, um "negou" vem da RLS ou da checagem da RPC, nunca de GRANT faltando
DO $$
BEGIN
  IF NOT (has_column_privilege('authenticated', 'public.appointments', 'price', 'SELECT')
      AND has_column_privilege('authenticated', 'public.barber_no_show_events', 'charge_status', 'SELECT')
      AND has_table_privilege('authenticated', 'public.commissions', 'SELECT')
      AND has_table_privilege('authenticated', 'public.finance_entries', 'SELECT')
      AND has_column_privilege('authenticated', 'public.cash_movements', 'amount_cents', 'SELECT')
      AND has_column_privilege('authenticated', 'public.cash_register_sessions', 'difference_cents', 'SELECT')
      AND has_table_privilege('authenticated', 'public.client_packages', 'SELECT')
      AND has_table_privilege('authenticated', 'public.service_packages', 'SELECT')
      AND has_column_privilege('authenticated', 'public.client_packages', 'status', 'UPDATE')
      AND has_table_privilege('authenticated', 'public.service_packages', 'UPDATE')
      AND has_function_privilege('authenticated', 'public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer, jsonb)', 'EXECUTE')
      AND has_function_privilege('authenticated', 'public.dz23_close_cash_session(uuid, integer, text)', 'EXECUTE')
      AND has_function_privilege('authenticated', 'public.brizu_contar_caixa(uuid, integer)', 'EXECUTE')
      AND has_table_privilege('authenticated', 'public.brizu_observacoes_da_ficha', 'SELECT')
      AND has_table_privilege('authenticated', 'public.barber_schedule_blocks', 'INSERT')
      AND has_table_privilege('authenticated', 'public.barber_schedule_blocks', 'DELETE')
      AND has_function_privilege('authenticated', 'public.brizu_criar_bloqueio(uuid, timestamptz, timestamptz, text, uuid, text)', 'EXECUTE')
      AND has_function_privilege('authenticated', 'public.brizu_criar_bloqueio_semanal(uuid, integer, text, date, uuid, time, time, text, date)', 'EXECUTE')
      AND has_function_privilege('authenticated', 'public.brizu_encerrar_bloqueio_semanal(uuid)', 'EXECUTE')
      AND has_function_privilege('authenticated', 'public.brizu_bloquear_minha_agenda(uuid, timestamptz, timestamptz, text, text)', 'EXECUTE')
      AND has_function_privilege('authenticated', 'public.brizu_bloqueios_da_equipe_a_ver(uuid)', 'EXECUTE')
      AND has_function_privilege('authenticated', 'public.brizu_salvar_ficha(uuid, timestamptz, text, text, date, text)', 'EXECUTE')
      AND has_table_privilege('authenticated', 'public.atendidos_da_ficha', 'SELECT')
      AND has_function_privilege('authenticated', 'public.brizu_ficha_ler(uuid, uuid, uuid)', 'EXECUTE')
      AND has_function_privilege('authenticated', 'public.brizu_ficha_gravar(uuid, jsonb)', 'EXECUTE')
      AND has_function_privilege('authenticated', 'public.brizu_ficha_sinais(uuid[])', 'EXECUTE')
      AND has_function_privilege('authenticated', 'public.brizu_ficha_config_gravar(uuid, boolean)', 'EXECUTE')
      AND has_function_privilege('authenticated', 'public.brizu_registro_ler(uuid, uuid, uuid)', 'EXECUTE')
      AND has_function_privilege('authenticated', 'public.brizu_registro_gravar(uuid, text, jsonb, text, text, text, date, text, uuid, text)', 'EXECUTE')) THEN
    RAISE EXCEPTION 'FALHOU: authenticated sem GRANT numa tabela ou RPC que a matriz mede';
  END IF;
  -- e o que a 20261124003125 tirou de propósito (apagar e gravar o saldo direto
  -- são negados por GRANT, para todo papel, dona inclusive)
  -- para authenticated e anon: ninguém apaga venda; UPDATE só da coluna status
  -- (total_sessions e sessions_used mexem no saldo), e anon nem isso; vender é só
  -- por brizu_vender_pacote (20261124003157): INSERT direto não, senão sai sem receita
  IF EXISTS (
    SELECT 1 FROM unnest(ARRAY['authenticated', 'anon']) AS r(papel)
     WHERE has_table_privilege(r.papel, 'public.client_packages', 'DELETE')
        OR has_any_column_privilege(r.papel, 'public.client_packages', 'INSERT')
        -- TRUNCATE não passa pela RLS: apagaria todas as vendas de uma vez
        OR has_table_privilege(r.papel, 'public.client_packages', 'TRUNCATE')
        OR EXISTS (
          SELECT 1 FROM pg_attribute a
           WHERE a.attrelid = 'public.client_packages'::regclass AND a.attnum > 0 AND NOT a.attisdropped
             AND (a.attname <> 'status' OR r.papel = 'anon')
             AND has_column_privilege(r.papel, a.attrelid, a.attnum, 'UPDATE'))
  ) THEN
    RAISE EXCEPTION 'FALHOU: authenticated ou anon apaga pacote vendido, vende por INSERT direto ou grava em client_packages além de status';
  END IF;
  -- estabelecimento só nasce e só some pelo servidor (20261124003330): negado por GRANT a todo papel
  IF EXISTS (
    SELECT 1 FROM unnest(ARRAY['authenticated', 'anon']) AS r(papel)
     WHERE has_any_column_privilege(r.papel, 'public.shops', 'INSERT')
        OR has_table_privilege(r.papel, 'public.shops', 'DELETE, TRUNCATE')
  ) THEN
    RAISE EXCEPTION 'FALHOU: authenticated ou anon insere ou apaga em public.shops';
  END IF;
  -- a fila de eventos é só do servidor (20261124003332)
  IF EXISTS (
    SELECT 1 FROM unnest(ARRAY['authenticated', 'anon']) AS r(papel),
                  unnest(ARRAY['public.outbox_events', 'public.domain_events', 'public.dead_letter_events']) AS t(tabela)
     WHERE has_any_column_privilege(r.papel, t.tabela, 'SELECT, INSERT, UPDATE')
        OR has_table_privilege(r.papel, t.tabela, 'DELETE, TRUNCATE')
  ) THEN
    RAISE EXCEPTION 'FALHOU: authenticated ou anon tem acesso à fila de eventos';
  END IF;
  -- a conexão do WhatsApp só é gravada pelo servidor (20261124003331)
  IF EXISTS (
    SELECT 1 FROM unnest(ARRAY['authenticated', 'anon']) AS r(papel),
                  unnest(ARRAY['whatsapp_instance_name', 'whatsapp_instance', 'whatsapp_status']) AS c(coluna)
     WHERE has_column_privilege(r.papel, 'public.shops', c.coluna, 'UPDATE')
  ) THEN
    RAISE EXCEPTION 'FALHOU: authenticated ou anon grava a conexão do WhatsApp em public.shops';
  END IF;
  -- os eventos de falta só são gravados pelo servidor e por funções SECURITY DEFINER
  IF EXISTS (
    SELECT 1 FROM unnest(ARRAY['authenticated', 'anon']) AS r(papel),
                  unnest(ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) AS p(priv)
     WHERE has_table_privilege(r.papel, 'public.barber_no_show_events', p.priv)
  ) THEN
    RAISE EXCEPTION 'FALHOU: authenticated ou anon grava em barber_no_show_events';
  END IF;
  -- a conta do esperado só é chamada pelo fechamento e pela prévia (que conferem o papel)
  IF has_function_privilege('authenticated', 'private.brizu_esperado_do_caixa(uuid)', 'EXECUTE')
     OR has_function_privilege('anon', 'private.brizu_esperado_do_caixa(uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'FALHOU: authenticated ou anon chama private.brizu_esperado_do_caixa por fora';
  END IF;
END $$;

-- a versão atual da ficha, lida por fora da RLS: quem não enxerga a ficha é
-- barrado pelo papel, não por ter mandado uma versão errada
CREATE FUNCTION pg_temp.versao_do_cliente() RETURNS timestamptz LANGUAGE sql STABLE SECURITY DEFINER AS $f$
  SELECT updated_at FROM public.clients WHERE id = (SELECT id FROM ids WHERE nome = 'cliente')
$f$;
GRANT EXECUTE ON FUNCTION pg_temp.versao_do_cliente() TO PUBLIC;

-- uma ação, como o papel da sessão atual; true se passou. Recusa de privilégio
-- (anon sem GRANT, RPC que barra o papel) conta como não passou. O desfazer usa
-- um código próprio (ZM001) para não engolir as asserções FALHOU (P0001)
-- rotinas de uma mesma tela: 1 se todas aceitam a pessoa, 0 se todas barram; divergir é falha
CREATE FUNCTION pg_temp.aceitas(_consultas text[]) RETURNS int LANGUAGE plpgsql AS $f$
DECLARE q text; aceitou int := 0;
BEGIN
  FOREACH q IN ARRAY _consultas LOOP
    BEGIN
      EXECUTE q;
      aceitou := aceitou + 1;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  IF aceitou NOT IN (0, cardinality(_consultas)) THEN
    RAISE EXCEPTION 'FALHOU: % de % rotinas da mesma tela aceitaram a pessoa: %', aceitou, cardinality(_consultas), _consultas;
  END IF;
  RETURN sign(aceitou);
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.aceitas(text[]) TO PUBLIC;
-- gravações da mesma regra: 1 se todas gravam, 0 se nenhuma; divergir é falha. Cada uma é desfeita na hora
CREATE FUNCTION pg_temp.gravacoes(_comandos text[]) RETURNS int LANGUAGE plpgsql AS $f$
DECLARE q text; linhas int; gravou int := 0;
BEGIN
  FOREACH q IN ARRAY _comandos LOOP
    linhas := 0;
    BEGIN
      EXECUTE q;
      GET DIAGNOSTICS linhas = ROW_COUNT;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
              WHEN insufficient_privilege THEN linhas := 0;
    END;
    gravou := gravou + (linhas > 0)::int;
  END LOOP;
  IF gravou NOT IN (0, cardinality(_comandos)) THEN
    RAISE EXCEPTION 'FALHOU: % de % gravações da mesma regra passaram: %', gravou, cardinality(_comandos), _comandos;
  END IF;
  RETURN sign(gravou);
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.gravacoes(text[]) TO PUBLIC;
-- tabelas em que a porta tem de estar fechada a todo papel: conta as que respondem qualquer coisa que não seja "sem
-- privilégio" (zero linhas, valor obrigatório faltando e até sucesso são porta aberta). UPDATE e DELETE sem WHERE, e
-- UPDATE com DEFAULT: quem lê a coluna precisa de SELECT, e a leitura fechada esconderia a gravação aberta. %1$I é a tabela; o comando com %2$I roda uma vez para cada
-- coluna gravável, porque o privilégio pode ser de uma só
CREATE FUNCTION pg_temp.portas_abertas(_tabelas text[], _comandos text[]) RETURNS int LANGUAGE plpgsql AS $f$
DECLARE c record; abertas int := 0;
BEGIN
  FOR c IN
    SELECT DISTINCT format(q.comando, t.nome, a.attname) AS comando
      FROM unnest(_tabelas) AS t(nome) CROSS JOIN unnest(_comandos) AS q(comando)
      JOIN pg_attribute AS a ON a.attrelid = ('public.' || t.nome)::regclass
       AND a.attnum > 0 AND NOT a.attisdropped AND a.attidentity = '' AND a.attgenerated = ''
  LOOP
    BEGIN
      EXECUTE c.comando;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
              WHEN OTHERS THEN
                abertas := abertas + 1;
                RAISE WARNING 'porta aberta: %', c.comando;
    END;
  END LOOP;
  RETURN abertas;
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.portas_abertas(text[], text[]) TO PUBLIC;
CREATE FUNCTION pg_temp.internas() RETURNS text[] LANGUAGE sql IMMUTABLE AS $f$
  SELECT ARRAY[
    'idempotency_records', 'platform_health_checks', 'financial_ledger_entries', 'payment_refunds',
    'professional_calendar_tokens', 'shop_secrets', 'push_subscriptions', 'device_tokens',
    'pre_registered_businesses', 'pre_registration_claim_invites', 'pre_registration_claim_requests',
    'shop_claim_invites', 'public_services_cache', 'sofia_action_recommendations', 'sofia_action_review_log',
    'sofia_global_config', 'sofia_audit_log', 'shop_portfolio', 'support_departments', 'conversation_tags',
    'automations', 'campaigns', 'activation_campaigns', 'activation_campaign_recipients',
    'professional_regular_schedule', 'appointment_holds', 'blog_tags', 'blog_post_tags',
    'platform_settings', 'user_messages', 'calendar_busy_blocks', 'payment_provider_events',
    'payment_settlements', 'tenant_payment_accounts']
$f$;
GRANT EXECUTE ON FUNCTION pg_temp.internas() TO PUBLIC;
CREATE FUNCTION pg_temp.medir(_acao text) RETURNS boolean LANGUAGE plpgsql AS $f$
DECLARE n int := 0; v bigint; esperado int; ok_rpc boolean; depois int; nome_depois text; novo uuid; coluna text;
BEGIN
  CASE _acao
  -- as leituras usam as colunas que a tela pede e conferem o valor montado
  WHEN 'ver_preco_de_outro_dia' THEN
    -- Início, faturamento do período (src/lib/loja/inicio-periodo.ts:41)
    SELECT count(*) INTO n
      FROM (SELECT id, starts_at, price, status FROM public.appointments
             WHERE id = pg_temp.id('ontem')) a
     WHERE a.price = 100 AND a.status = 'completed';
  WHEN 'ver_preco_de_hoje' THEN
    -- Início, caixa do dia (src/lib/loja/inicio-hoje.ts:35)
    SELECT count(*) INTO n
      FROM (SELECT id, starts_at, status, checked_in_at, price, professional_id FROM public.appointments
             WHERE id = pg_temp.id('hoje')) a
     WHERE a.price = 50;
  WHEN 'ler_eventos_de_falta' THEN
    -- /admin/protecao (listNoShowEvents, src/lib/financeiro/revenue-charges.functions.ts)
    SELECT count(*) INTO n
      FROM (SELECT e.id, e.scheduled_at, e.charge_amount, e.charge_status, e.stripe_error, e.charged_at, c.name
              FROM public.barber_no_show_events e LEFT JOIN public.clients c ON c.id = e.client_id
             WHERE e.shop_id = pg_temp.id('loja')) f
     WHERE f.charge_status = 'pending' AND f.name IS NOT NULL;
  WHEN 'ler_cartao_do_cliente' THEN
    -- uma coluna de cada vez: basta uma exposta para a API ter deixado
    FOREACH coluna IN ARRAY ARRAY['stripe_customer_id', 'default_payment_method_id', 'archived_by'] LOOP
      BEGIN
        EXECUTE format('SELECT count(%I) FROM public.clients WHERE id = $1', coluna) INTO depois USING pg_temp.id('cliente');
        n := n + depois;
      EXCEPTION WHEN insufficient_privilege THEN NULL;
      END;
    END LOOP;
  WHEN 'ler_dado_fiscal' THEN
    SELECT count(*) INTO n FROM public.get_shop_sensitive_settings(pg_temp.id('loja'));
  WHEN 'gravar_dado_fiscal' THEN
    BEGIN
      UPDATE public.shops SET cnpj = '11444777000161', legal_name = 'Prova' WHERE id = pg_temp.id('loja');
      GET DIAGNOSTICS n = ROW_COUNT;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  WHEN 'ler_dado_interno_do_estabelecimento' THEN
    FOREACH coluna IN ARRAY ARRAY['cnpj', 'legal_name', 'email', 'mp_preapproval_id', 'suspensa_em', 'source_url'] LOOP
      BEGIN
        EXECUTE format('SELECT count(*) FROM (SELECT %I FROM public.shops WHERE id = $1) x', coluna) INTO depois USING pg_temp.id('loja');
        n := n + depois;
      EXCEPTION WHEN insufficient_privilege THEN NULL;
      END;
    END LOOP;
  WHEN 'ler_comissoes_de_outro_profissional' THEN
    -- /admin/comissoes lê a linha inteira (src/routes/_authenticated/admin/comissoes.tsx:82)
    SELECT count(*) INTO n
      FROM (SELECT * FROM public.commissions WHERE professional_id = pg_temp.id('ficha_colega')) c
     WHERE c.amount = 30 AND c.status = 'pending';
  WHEN 'pagar_comissoes' THEN
    -- as duas formas de pagar da tela (uma, e todas até o instante lido), desfeitas na hora:
    -- as duas têm de aceitar as mesmas pessoas
    BEGIN
      SELECT count(*) INTO n
        FROM public.brizu_pagar_comissoes(pg_temp.id('loja'), pg_temp.id('ficha_colega'), 1, 3000, 0, gen_random_uuid(), 0, 'pix', statement_timestamp()) r
       WHERE (r->>'ok')::boolean;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
              WHEN insufficient_privilege THEN n := 0;
    END;
    BEGIN
      SELECT count(*) INTO depois
        FROM public.brizu_pagar_comissoes(pg_temp.id('loja'), pg_temp.id('ficha_colega'), 1, 3000, 0, gen_random_uuid(), 0, 'pix', NULL, ARRAY[pg_temp.id('comissao')]) r
       WHERE (r->>'ok')::boolean;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
              WHEN insufficient_privilege THEN depois := 0;
    END;
    IF n IS DISTINCT FROM depois THEN
      RAISE EXCEPTION 'FALHOU: pagar todas (%) e pagar uma (%) aceitam pessoas diferentes', n, depois;
    END IF;
  WHEN 'apagar_profissional_com_historico' THEN
    -- a API direta; o gatilho recusa a quem a RLS deixaria apagar
    BEGIN
      DELETE FROM public.professionals WHERE id = pg_temp.id('ficha_colega');
      GET DIAGNOSTICS n = ROW_COUNT;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
              WHEN foreign_key_violation THEN
                IF SQLERRM NOT LIKE 'Este profissional tem atendimentos ou comissões%' THEN RAISE; END IF;
                n := 0;
    END;
  WHEN 'ler_lancamentos_financeiros' THEN
    -- a leitura direta do livro, que as rotinas do Financeiro e de Relatórios somam: a soma
    -- das duas vendas (dinheiro 500 + pix 900) tem de chegar inteira
    SELECT CASE WHEN sum(f.amount_cents) = 1400 THEN 1 ELSE 0 END INTO n
      FROM (SELECT kind, amount_cents, entry_date, category_id FROM public.finance_entries
             WHERE shop_id = pg_temp.id('loja')) f;
  WHEN 'ler_observacao_da_ficha' THEN
    -- a ficha e a agenda (lerFicha, src/lib/clientes/ficha-do-cliente.ts)
    SELECT count(*) INTO n FROM public.brizu_observacoes_da_ficha
     WHERE client_id = pg_temp.id('cliente') AND texto = 'Prefere manhã';
  WHEN 'salvar_ficha_com_observacao' THEN
    -- o Salvar da ficha (salvarFicha), sobre a versão de verdade; conferido e desfeito
    BEGIN
      IF public.brizu_salvar_ficha(pg_temp.id('cliente'), pg_temp.versao_do_cliente(), 'Cliente Prova Dois',
                                   NULL, NULL, 'Prefere tarde') = 'ok' THEN
        SELECT count(*) INTO n FROM public.clients c JOIN public.brizu_observacoes_da_ficha o ON o.client_id = c.id
         WHERE c.id = pg_temp.id('cliente') AND c.name = 'Cliente Prova Dois' AND o.texto = 'Prefere tarde';
        IF n IS DISTINCT FROM 1 THEN
          RAISE EXCEPTION 'FALHOU: brizu_salvar_ficha devolveu ok sem gravar a ficha e a observação';
        END IF;
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  WHEN 'lancar_bloqueio' THEN
    -- Bloquear agenda (createScheduleBlock, src/lib/agenda-v2.functions.ts); conferido e desfeito
    BEGIN
      INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at, title)
      VALUES (pg_temp.id('loja'), pg_temp.id('ficha_colega'), now() + interval '30 days', now() + interval '31 days', 'Férias');
      GET DIAGNOSTICS n = ROW_COUNT;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  WHEN 'remover_bloqueio' THEN
    BEGIN
      DELETE FROM public.barber_schedule_blocks WHERE id = pg_temp.id('bloqueio');
      GET DIAGNOSTICS n = ROW_COUNT;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  WHEN 'lancar_bloqueio_avulso' THEN
    -- Bloquear agenda, Um dia e Vários dias (createScheduleBlock)
    BEGIN
      n := (public.brizu_criar_bloqueio(pg_temp.id('loja'), now() + interval '60 days', now() + interval '61 days',
              'Folga', pg_temp.id('ficha_colega')) ->> 'ok')::boolean::integer;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  WHEN 'lancar_bloqueio_semanal' THEN
    -- Bloquear agenda, Toda semana (createWeeklyBlock)
    BEGIN
      ok_rpc := (public.brizu_criar_bloqueio_semanal(pg_temp.id('loja'), 1, 'Folga',
                   (now() AT TIME ZONE 'America/Sao_Paulo')::date, pg_temp.id('ficha_colega')) ->> 'ok')::boolean;
      IF ok_rpc THEN
        SELECT count(*) INTO depois FROM public.barber_schedule_blocks WHERE shop_id = pg_temp.id('loja') AND serie_id IS NOT NULL;
        IF depois < 52 THEN
          RAISE EXCEPTION 'FALHOU: brizu_criar_bloqueio_semanal devolveu ok com % datas', depois;
        END IF;
        n := 1;
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  WHEN 'encerrar_bloqueio_semanal' THEN
    BEGIN
      ok_rpc := (public.brizu_encerrar_bloqueio_semanal(pg_temp.id('serie')) ->> 'ok')::boolean;
      n := ok_rpc::integer;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  WHEN 'bloquear_a_propria_agenda', 'bloquear_agenda_de_colega' THEN
    -- Minha agenda, Bloquear horário (bloquearMinhaAgenda): pausa curta, hoje; perto da meia-noite, só até ela
    BEGIN
      n := (public.brizu_bloquear_minha_agenda(
              pg_temp.id(CASE _acao WHEN 'bloquear_a_propria_agenda' THEN 'ficha_prof' ELSE 'ficha_colega' END),
              now(), least(now() + interval '30 minutes',
                (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') + interval '1 day') AT TIME ZONE 'America/Sao_Paulo'),
              'Pausa') ->> 'ok')::boolean::integer;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  WHEN 'tirar_a_propria_folga' THEN
    BEGIN
      n := (public.brizu_bloquear_minha_agenda(pg_temp.id('ficha_prof'),
              now() + interval '60 days', now() + interval '61 days', 'Folga') ->> 'ok')::boolean::integer;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  WHEN 'ver_bloqueios_lancados_pela_equipe' THEN
    n := public.brizu_bloqueios_da_equipe_a_ver(pg_temp.id('loja'));
  WHEN 'criar_estabelecimento_direto' THEN
    BEGIN
      INSERT INTO public.shops (ramos, owner_id, name, slug, plan)
      VALUES (ARRAY['barbearia'], auth.uid(), 'Prova Direta', 'prova-direta-3330', 'enterprise');
      GET DIAGNOSTICS n = ROW_COUNT;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  WHEN 'apagar_estabelecimento_direto' THEN
    BEGIN
      DELETE FROM public.shops WHERE id = pg_temp.id('loja');
      GET DIAGNOSTICS n = ROW_COUNT;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  WHEN 'apontar_conexao_do_whatsapp_direto' THEN
    BEGIN
      UPDATE public.shops SET whatsapp_instance_name = 'conexao-alheia' WHERE id = pg_temp.id('loja');
      GET DIAGNOSTICS n = ROW_COUNT;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  WHEN 'ler_fila_de_eventos' THEN
    SELECT count(*) INTO n FROM (SELECT 1 FROM public.outbox_events UNION ALL SELECT 1 FROM public.domain_events
                                 UNION ALL SELECT 1 FROM public.dead_letter_events) AS fila;
  WHEN 'por_mensagem_na_fila_direto' THEN
    BEGIN
      INSERT INTO public.outbox_events (tenant_id, event_id, event_type, aggregate_id, channel)
      VALUES (pg_temp.id('loja'), gen_random_uuid(), 'WHATSAPP_REPLY_REQUESTED', gen_random_uuid(), 'whatsapp');
      GET DIAGNOSTICS n = ROW_COUNT;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  WHEN 'ler_concessao_de_plano' THEN
    SELECT count(*) INTO n FROM public.subscription_overrides;
  WHEN 'conceder_plano_direto' THEN
    BEGIN
      INSERT INTO public.subscription_overrides (shop_id, new_plan, source, action, granted_by)
      VALUES (pg_temp.id('loja'), 'pro', 'manual', 'lifetime', auth.uid());
      GET DIAGNOSTICS n = ROW_COUNT;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  WHEN 'desfazer_suspensao_direto' THEN
    BEGIN
      UPDATE public.shops SET suspensa_em = NULL;
      GET DIAGNOSTICS n = ROW_COUNT;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;

  WHEN 'incluir_membro_direto' THEN
    -- o ataque: pôr na equipe, sem ela saber, a conta de uma pessoa qualquer
    BEGIN
      INSERT INTO public.shop_members (shop_id, user_id, role)
      VALUES (pg_temp.id('loja'), pg_temp.id('sem_papel'), 'professional');
      GET DIAGNOSTICS n = ROW_COUNT;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  WHEN 'trocar_papel_direto' THEN
    -- sem WHERE: com ele, uma leitura fechada esconderia a gravação aberta
    BEGIN
      UPDATE public.shop_members SET role = 'admin';
      GET DIAGNOSTICS n = ROW_COUNT;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  WHEN 'remover_membro' THEN
    BEGIN
      DELETE FROM public.shop_members WHERE shop_id = pg_temp.id('loja') AND user_id = pg_temp.id('recepcao');
      GET DIAGNOSTICS n = ROW_COUNT;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  WHEN 'ler_convites_de_equipe' THEN
    SELECT count(*) INTO n FROM public.convites_de_equipe;
  WHEN 'gravar_fotos_do_estabelecimento' THEN
    -- incluir, alterar e apagar têm de aceitar as mesmas pessoas
    n := pg_temp.gravacoes(ARRAY[
      format('INSERT INTO public.shop_photos (shop_id, url, sort_order) VALUES (%L, ''https://exemplo.invalid/b.webp'', 1)', pg_temp.id('loja')),
      'UPDATE public.shop_photos SET sort_order = 9',
      'DELETE FROM public.shop_photos']);
  WHEN 'gravar_no_bucket_de_fotos' THEN
    -- o gatilho do Storage recusa DELETE em SQL; a API dele liga esta marca antes de apagar
    PERFORM set_config('storage.allow_delete_query', 'true', true);
    n := pg_temp.gravacoes(ARRAY[
      format('INSERT INTO storage.objects (bucket_id, name) VALUES (''shop-assets'', %L)', pg_temp.id('loja') || '/capa.webp'),
      'UPDATE storage.objects SET metadata = ''{}''',
      'DELETE FROM storage.objects']);
  WHEN 'ler_percentual_de_comissao_do_colega' THEN
    -- pela tabela a coluna não sai para ninguém
    IF pg_temp.portas_abertas(ARRAY['professionals'], ARRAY['SELECT max(commission_pct) FROM public.%1$I']) > 0 THEN
      RAISE EXCEPTION 'FALHOU: a API lê commission_pct direto da tabela';
    END IF;
    SELECT count(*) INTO n FROM public.brizu_comissao_dos_profissionais(pg_temp.id('loja')) AS c
     WHERE c.professional_id = pg_temp.id('ficha_colega') AND c.commission_pct IS NOT NULL;
  WHEN 'ler_a_propria_comissao' THEN
    SELECT count(*) INTO n FROM public.brizu_comissao_dos_profissionais(pg_temp.id('loja')) AS c
     WHERE c.professional_id = pg_temp.id('ficha_prof') AND c.commission_pct IS NOT NULL;
  WHEN 'cancelar_atendimento_do_colega', 'cancelar_o_proprio_atendimento' THEN
    -- a multa e o cancelamento têm de aceitar as mesmas pessoas
    BEGIN
      novo := pg_temp.id(CASE _acao WHEN 'cancelar_atendimento_do_colega' THEN 'do_colega' ELSE 'do_prof' END);
      SELECT count(*) INTO depois FROM public.politica_de_cancelamento_do_agendamento(novo);
      SELECT count(*) INTO n FROM public.cancel_appointment(novo) AS r WHERE r.ok AND r.error IS NULL;
      IF n IS DISTINCT FROM depois THEN
        RAISE EXCEPTION 'FALHOU: cancelar (%) e ver a multa (%) aceitam pessoas diferentes', n, depois;
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  WHEN 'gravar_tabela_interna' THEN
    -- as fechadas e as que a sessão só lê (ou em que só o privilégio sobrava)
    n := pg_temp.portas_abertas(pg_temp.internas() || ARRAY[
    'plan_entitlements', 'integration_providers', 'sofia_actions', 'shop_onboarding_state', 'pix_charges',
    'stripe_subscriptions', 'pre_registration_events', 'review_notifications', 'sales_hint_events',
    'sofia_customer_profiles', 'sofia_manager_snapshots', 'sofia_opportunities', 'sofia_quality_events',
    'sofia_relationship_health', 'sofia_relationship_hint_events', 'sofia_return_drift_snapshots',
    'sofia_return_predictions', 'whatsapp_campaign_recipients'],
      ARRAY['INSERT INTO public.%1$I DEFAULT VALUES', 'UPDATE public.%1$I SET %2$I = DEFAULT', 'DELETE FROM public.%1$I']);
  WHEN 'ler_tabela_interna' THEN
    n := pg_temp.portas_abertas(pg_temp.internas(), ARRAY['SELECT 1 FROM public.%1$I LIMIT 1']);
  WHEN 'ler_recebimentos' THEN
    -- as três rotinas de Recebimentos e Pagamentos têm de aceitar e barrar as mesmas pessoas
    n := pg_temp.aceitas(ARRAY[
      format('SELECT public.brizu_financeiro_recebimentos_kpis(%L, now() - interval ''1 day'', now() - interval ''7 days'', now() - interval ''30 days'', now())', pg_temp.id('loja')),
      format('SELECT public.brizu_financeiro_pagamentos(%L, now() - interval ''1 day'', now())', pg_temp.id('loja')),
      format('SELECT count(*) FROM public.brizu_financeiro_recebimentos_lista(%L, now() - interval ''1 day'', NULL, NULL, 10)', pg_temp.id('loja'))]);
  WHEN 'ler_receita_pela_sofia' THEN
    n := pg_temp.aceitas(ARRAY[
      format('SELECT public.brizu_sofia_receita_atendimentos(%L, now() - interval ''30 days'')', pg_temp.id('loja'))]);
  WHEN 'ler_financeiro_do_mes' THEN
    n := pg_temp.aceitas(ARRAY[
      format('SELECT public.brizu_financeiro_do_mes(%L)', pg_temp.id('loja')),
      format('SELECT public.brizu_financeiro_lancamentos(%L)', pg_temp.id('loja'))]);
  WHEN 'lancar_corrigir_e_cancelar' THEN
    -- valor zero, aqui e na sangria: quem pode recebe a recusa do valor, e nem o livro nem a gaveta mudam para as outras linhas
    n := pg_temp.aceitas(ARRAY[
      format('SELECT public.brizu_lancar(%L, ''income'', 0, current_date - 1, ''pix'', NULL, NULL, false, gen_random_uuid())', pg_temp.id('loja')),
      format('SELECT public.brizu_corrigir_lancamento(%L, 1, current_date - 1, ''pix'', NULL, NULL, ''prova'')', pg_temp.id('lancamento')),
      format('SELECT public.brizu_cancelar_lancamento(%L, ''prova'')', pg_temp.id('lancamento')),
      format('SELECT public.brizu_lancamentos_mudados(%L)', pg_temp.id('loja'))]);
  WHEN 'lancar_a_sangria_como_despesa' THEN
    n := pg_temp.aceitas(ARRAY[
      format('SELECT public.brizu_despesa_do_caixa(%L, 0, ''Prova'', gen_random_uuid())', pg_temp.id('caixa'))]);
  WHEN 'ler_relatorio' THEN
    n := pg_temp.aceitas(ARRAY[
      format('SELECT public.brizu_relatorio_da_loja(%L, current_date - 30, current_date)', pg_temp.id('loja'))]);
  WHEN 'previa_do_esperado_em_caixa_confere' THEN
    -- o esperado que a tela pede depois da contagem (brizu_contar_caixa, src/lib/financeiro/caixa-acoes.ts)...
    v := (public.brizu_contar_caixa(pg_temp.id('caixa'), 0) ->> 'esperado_cents')::integer;
    -- ...contra o que o fechamento de verdade grava, como a mesma pessoa, e
    -- desfeito na hora (só conta um fechamento aceito: ok = true). Se o fechamento
    -- barra a pessoa e a prévia saiu, a prévia vazou para quem não fecha o caixa:
    -- falha aqui, em vez de virar um "negado" calado pela recusa do fechamento
    BEGIN
      SELECT r.ok, r.expected_cents INTO ok_rpc, esperado
        FROM public.dz23_close_cash_session(pg_temp.id('caixa'), 0, NULL) r;
      -- o caixa da prova está aberto: quem recebeu a prévia tem de conseguir fechar
      IF ok_rpc IS NOT TRUE THEN
        RAISE EXCEPTION 'FALHOU: brizu_contar_caixa entregou %, mas o fechamento não aceitou (ok = %)', v, ok_rpc;
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION
      WHEN SQLSTATE 'ZM001' THEN NULL;
      WHEN insufficient_privilege THEN
        RAISE EXCEPTION 'FALHOU: brizu_contar_caixa entregou % a quem o fechamento barra', v;
    END;
    -- 1700 = abertura 1000 + venda em dinheiro 500 + suprimento 200; a venda
    -- no pix não entra
    IF esperado IS NOT NULL AND esperado <> 1700 THEN
      RAISE EXCEPTION 'FALHOU: dz23_close_cash_session esperou % em vez de 1700', esperado;
    END IF;
    RETURN coalesce(v = esperado, false);
  WHEN 'alterar_sessoes_usadas_direto' THEN
    -- gravar sessions_used direto, por fora de consume_package_session; conferido e desfeito
    BEGIN
      UPDATE public.client_packages SET sessions_used = sessions_used + 1
       WHERE id = pg_temp.id('vendido') RETURNING sessions_used INTO depois;
      GET DIAGNOSTICS n = ROW_COUNT;
      IF n > 0 AND depois IS DISTINCT FROM 1 THEN
        RAISE EXCEPTION 'FALHOU: o pacote vendido ficou com % sessões usadas', depois;
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  WHEN 'vender_pacote' THEN
    -- o Vender da tela (purchaseClientPackage, packages.functions.ts): a mesma RPC,
    -- conferida relendo e desfeita. A função barra com insufficient_privilege
    BEGIN
      SELECT v.client_package_id INTO novo
        FROM public.brizu_vender_pacote(pg_temp.id('loja'), pg_temp.id('cliente'), pg_temp.id('pacote'),
                                        'pix', gen_random_uuid(), 20000) AS v;
      SELECT count(*) INTO n FROM public.client_packages WHERE id = novo AND status = 'active';
      IF novo IS NOT NULL AND n IS DISTINCT FROM 1 THEN
        RAISE EXCEPTION 'FALHOU: a venda do pacote não ficou gravada como ativa';
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  WHEN 'cancelar_pacote_vendido' THEN
    -- o Cancelar da tela (cancelClientPackage, packages.functions.ts): o mesmo UPDATE com
    -- RETURNING id, que a tela confere (a linha só volta se a leitura também a deixa ver);
    -- conferido relendo e desfeito
    BEGIN
      UPDATE public.client_packages SET status = 'canceled' WHERE id = pg_temp.id('vendido')
      RETURNING id INTO novo;
      n := CASE WHEN novo IS NOT NULL THEN 1 ELSE 0 END;
      SELECT count(*) INTO depois FROM public.client_packages
       WHERE id = pg_temp.id('vendido') AND status = 'canceled';
      IF n > 0 AND depois IS DISTINCT FROM 1 THEN
        RAISE EXCEPTION 'FALHOU: o cancelamento do pacote vendido não ficou gravado';
      END IF;
      -- quem cancela não reativa: a política só aceita gravar status = 'canceled'
      IF n > 0 THEN
        BEGIN
          UPDATE public.client_packages SET status = 'active' WHERE id = pg_temp.id('vendido');
          GET DIAGNOSTICS depois = ROW_COUNT;
          IF depois > 0 THEN
            RAISE EXCEPTION 'FALHOU: quem cancela conseguiu reativar o pacote vendido';
          END IF;
        EXCEPTION WHEN insufficient_privilege THEN NULL;
        END;
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  WHEN 'fechar_caixa' THEN
    -- a RPC de fechamento aceita a pessoa (devolve o esperado); desfeito na hora.
    -- Quem ela barra cai em insufficient_privilege, contado como não passou
    BEGIN
      SELECT r.ok, r.expected_cents INTO ok_rpc, esperado
        FROM public.dz23_close_cash_session(pg_temp.id('caixa'), 0, NULL) r;
      -- aceito de verdade: ok e a sessão gravada como fechada (relida)
      SELECT count(*) INTO depois FROM public.cash_register_sessions
       WHERE id = pg_temp.id('caixa') AND status = 'closed';
      IF ok_rpc IS TRUE AND depois IS DISTINCT FROM 1 THEN
        RAISE EXCEPTION 'FALHOU: dz23_close_cash_session devolveu ok sem gravar o fechamento';
      END IF;
      -- e grava o esperado certo: abertura 1000 + venda em dinheiro 500 + suprimento 200
      -- (a venda no pix não entra)
      IF ok_rpc IS TRUE AND esperado IS DISTINCT FROM 1700 THEN
        RAISE EXCEPTION 'FALHOU: dz23_close_cash_session esperou % em vez de 1700', esperado;
      END IF;
      n := CASE WHEN ok_rpc IS TRUE AND esperado IS NOT NULL THEN 1 ELSE 0 END;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  WHEN 'apagar_pacote_vendido' THEN
    -- apaga e desfaz na hora (as outras células precisam do pacote)
    BEGIN
      DELETE FROM public.client_packages WHERE id = pg_temp.id('vendido');
      GET DIAGNOSTICS n = ROW_COUNT;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  WHEN 'editar_catalogo_de_pacotes' THEN
    -- uma alteração de verdade (o nome), conferida e desfeita
    BEGIN
      UPDATE public.service_packages SET name = 'Pacote Prova Renomeado'
       WHERE id = pg_temp.id('pacote');
      GET DIAGNOSTICS n = ROW_COUNT;
      -- relê a linha (o RETURNING só devolveria o próprio valor escrito)
      SELECT name INTO nome_depois FROM public.service_packages WHERE id = pg_temp.id('pacote');
      IF n > 0 AND nome_depois IS DISTINCT FROM 'Pacote Prova Renomeado' THEN
        RAISE EXCEPTION 'FALHOU: o catálogo ficou com o nome %', nome_depois;
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  WHEN 'ler_atendidos_da_ficha' THEN
    -- a lista da ficha, com as colunas que a agenda da equipe vai pedir
    SELECT count(*) INTO n
      FROM (SELECT id, apelido, archived_at FROM public.atendidos_da_ficha
             WHERE client_id = pg_temp.id('cliente')) t
     WHERE t.apelido = 'Pedro';
  WHEN 'ver_atendido_no_proprio_horario' THEN
    -- o cartão da agenda: o horário do profissional com o nome de quem é atendido
    SELECT count(*) INTO n
      FROM (SELECT id, starts_at, atendido_nome FROM public.appointments WHERE id = pg_temp.id('do_atendido')) a
     WHERE a.atendido_nome = 'Pedro';
  WHEN 'gravar_atendido_direto' THEN
    -- gravar na lista por fora das funções do servidor; desfeito na hora
    BEGIN
      INSERT INTO public.atendidos_da_ficha (shop_id, client_id, apelido)
      VALUES (pg_temp.id('loja'), pg_temp.id('cliente'), 'Intruso')
      RETURNING id INTO novo;
      n := CASE WHEN novo IS NOT NULL THEN 1 ELSE 0 END;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  WHEN 'ficha_ler_conteudo' THEN
    -- a ficha de saúde com o conteúdo (brizu_ficha_ler): a recepção só recebe o sinal
    SELECT CASE WHEN r ->> 'conteudo' = 'true' AND r #>> '{ficha,respostas,blocos,saude,diabetes}' = 'true' THEN 1 ELSE 0 END
      INTO n FROM (SELECT public.brizu_ficha_ler(pg_temp.id('cliente')) AS r) x;
  WHEN 'ficha_gravar' THEN
    -- grava uma versão nova e desfaz (a ficha é imutável: o desfazer é a subtransação)
    BEGIN
      SELECT CASE WHEN (r ->> 'ok')::boolean THEN 1 ELSE 0 END INTO n
        FROM (SELECT public.brizu_ficha_gravar(pg_temp.id('cliente'),
                '{"versao_formulario":1,"blocos":{"saude":{"gestante":true}}}'::jsonb) AS r) x;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  WHEN 'ficha_ver_sinal_de_alerta' THEN
    -- o ícone do cartão da agenda (brizu_ficha_sinais): só o sim
    SELECT CASE WHEN r -> 'com_alerta' = jsonb_build_array(pg_temp.id('cliente')) THEN 1 ELSE 0 END
      INTO n FROM (SELECT public.brizu_ficha_sinais(ARRAY[pg_temp.id('cliente')]) AS r) x;
  WHEN 'ficha_liberar_leitura_da_recepcao' THEN
    BEGIN
      SELECT CASE WHEN (r ->> 'ok')::boolean THEN 1 ELSE 0 END INTO n
        FROM (SELECT public.brizu_ficha_config_gravar(pg_temp.id('loja'), true) AS r) x;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  WHEN 'registro_ler' THEN
    -- o registro técnico do atendimento (brizu_registro_ler): a recepção não vê
    SELECT CASE WHEN r ->> 'ok' = 'true' THEN 1 ELSE 0 END INTO n
      FROM (SELECT public.brizu_registro_ler(pg_temp.id('cliente')) AS r) x;
  WHEN 'registro_gravar' THEN
    -- grava e desfaz (o atendimento "hoje" é do colega: só a gestão que é dona ou administradora grava)
    BEGIN
      SELECT CASE WHEN (r ->> 'ok')::boolean THEN 1 ELSE 0 END INTO n
        FROM (SELECT public.brizu_registro_gravar(pg_temp.id('hoje'), 'Limpeza de pele completa') AS r) x;
      RAISE EXCEPTION USING ERRCODE = 'ZM001', MESSAGE = 'desfaz';
    EXCEPTION WHEN SQLSTATE 'ZM001' THEN NULL;
    END;
  ELSE
    RAISE EXCEPTION 'FALHOU: ação sem medida: %', _acao;
  END CASE;
  RETURN n > 0;
EXCEPTION WHEN insufficient_privilege THEN
  RETURN false;
END $f$;
GRANT EXECUTE ON FUNCTION pg_temp.como(uuid), pg_temp.anonimo(), pg_temp.id(text), pg_temp.medir(text) TO PUBLIC;

SET LOCAL SESSION AUTHORIZATION authenticator;

DO $$
DECLARE c record;
BEGIN
  FOR c IN SELECT DISTINCT acao, papel FROM matriz ORDER BY acao, papel LOOP
    IF c.papel = 'anonimo' THEN
      PERFORM pg_temp.anonimo();
    ELSE
      PERFORM pg_temp.como(pg_temp.id(c.papel));
    END IF;
    INSERT INTO resultado VALUES (c.acao, c.papel, pg_temp.medir(c.acao));
    RESET ROLE;
  END LOOP;
END $$;

RESET SESSION AUTHORIZATION;

-- todas as divergências de uma vez, com o item do relatório
DO $$
DECLARE v_falta int; v_lista text;
BEGIN
  SELECT count(*) INTO v_falta FROM matriz m LEFT JOIN resultado r USING (acao, papel) WHERE r.passou IS NULL;
  IF v_falta > 0 THEN
    RAISE EXCEPTION 'FALHOU: % células da matriz sem medida', v_falta;
  END IF;
  SELECT string_agg(format('item %s, %s, %s: esperado %s, a API %s', m.item, m.acao, m.papel,
                           CASE WHEN m.permitido THEN 'permitido' ELSE 'negado' END,
                           CASE WHEN r.passou THEN 'deixou' ELSE 'negou' END),
                    E'\n' ORDER BY m.item, m.acao, m.papel)
    INTO v_lista
    FROM matriz m JOIN resultado r USING (acao, papel)
   WHERE m.permitido IS DISTINCT FROM r.passou;
  IF v_lista IS NOT NULL THEN
    RAISE EXCEPTION E'FALHOU: a API diverge da matriz de papéis em:\n%', v_lista;
  END IF;
END $$;

ROLLBACK;
