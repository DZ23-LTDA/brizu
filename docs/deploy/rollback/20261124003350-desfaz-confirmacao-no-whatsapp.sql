-- Rollback da 20261124003350 (confirmação no WhatsApp pelo programa).
-- Primeiro o app, depois este SQL: o app novo sem estas funções não marca nada pelo WhatsApp (o "sim" fica sem resposta).
-- ATENÇÃO: o app anterior deixa o MODELO marcar, remarcar e cancelar sozinho. As propostas abertas se perdem; o cliente
-- só precisa pedir de novo. As três funções abaixo voltam ao texto das 20261124002990, 20261124003143 e
-- 20261124003276 (a lista da anonimização).
BEGIN;
SET LOCAL lock_timeout = '10s';

-- As três funções recriadas abaixo têm de ser as da 20261124003350: se uma migração posterior as mudou, este SQL
-- apagaria a mudança dela em silêncio (por exemplo, uma tabela nova que a exclusão de dados pessoais limpa).
DO $guarda$
DECLARE
  v_outras text;
BEGIN
  SELECT pg_catalog.string_agg(f.nome, ', ') INTO v_outras
    FROM (VALUES ('private.brizu_limpar_sofia_itens()', 'ad52779b4f285f282f7a354a475efee0'),
                 ('private.lgpd_decisao_por_tabela()', '866535c679f564d28c313015c8dec100'),
                 ('public.lgpd_anonimizar_ficha(uuid,uuid)', '3eeeb7b92dd6a72be2f9a69d6774682f')) AS f(nome, resumo)
   WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p
                      WHERE p.oid = pg_catalog.to_regprocedure(f.nome) AND pg_catalog.md5(p.prosrc) = f.resumo);
  IF v_outras IS NOT NULL THEN
    RAISE EXCEPTION 'mudaram depois da 20261124003350: %. Desfaça antes a migração que as mudou', v_outras;
  END IF;
END
$guarda$;

DROP TRIGGER brizu_sofia_proposta_cai ON public.whatsapp_conversations;
DROP TRIGGER brizu_sofia_proposta_cai ON public.shops;
DROP FUNCTION private.brizu_sofia_proposta_cai();
DROP FUNCTION public.brizu_sofia_proposta_reservar(uuid, uuid, uuid, integer, uuid, text, text);
DROP FUNCTION public.brizu_sofia_proposta_agir(uuid, uuid, uuid, integer);
DROP FUNCTION public.brizu_sofia_proposta_consumir(uuid, uuid, uuid, uuid[], uuid[]);
DROP FUNCTION private.brizu_sofia_na_conversa(public.whatsapp_conversations, public.shops);
DROP FUNCTION public.brizu_sofia_proposta_enviada(uuid, text[]);
DROP FUNCTION public.brizu_sofia_proposta_emitir(uuid, uuid, uuid, jsonb);

CREATE OR REPLACE FUNCTION private.brizu_limpar_sofia_itens()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  v_res jsonb := '{}'::jsonb;
  v_item record;
  v_corte timestamptz;
  v_n integer;
  v_m integer;
  v_lote integer;
  v_inicio timestamptz;
BEGIN
  -- sempre, ligado ou não o item fila_payload: com a fila parada (nenhum
  -- claim rodando), a resposta velha morre por idade pelo menos aqui; em
  -- passagens de até 5000, até esvaziar ou até 2 min
  v_inicio := clock_timestamp();
  LOOP
    EXIT WHEN private.brizu_expirar_fila_da_sofia_por_idade() = 0
      OR clock_timestamp() - v_inicio > interval '2 minutes';
  END LOOP;
  FOR v_item IN
    SELECT item, dias FROM private.brizu_retencao_sofia WHERE ligado ORDER BY item
  LOOP
    v_corte := now() - make_interval(days => v_item.dias);
    v_n := 0;
    CASE v_item.item
      WHEN 'fila_payload' THEN
        -- pela data de RECEBIMENTO: nada sai depois de 15 min, então entregue
        -- ou morta há mais de 7 dias da chegada. Em lotes de 50000, mais
        -- antigas primeiro, até esvaziar ou até 2 min de orçamento por
        -- execução (mais de 1 milhão por dia; só um acúmulo acima disso fica
        -- para o dia seguinte). As linhas tocadas são só as já encerradas.
        v_inicio := clock_timestamp();
        LOOP
          -- linha travada por outra transação fica para a próxima passagem;
          -- ANY (ARRAY(...)): a seleção roda uma vez e a atualização vai pela pkey
          UPDATE public.sofia_dispatch_outbox o
             SET payload = '{}'::jsonb
           WHERE o.id = ANY (ARRAY(
             SELECT x.id FROM public.sofia_dispatch_outbox x
              WHERE x.status IN ('succeeded', 'dead')
                AND x.payload <> '{}'::jsonb
                AND x.created_at < v_corte
              ORDER BY x.created_at
              LIMIT 50000
              FOR UPDATE SKIP LOCKED));
          GET DIAGNOSTICS v_lote = ROW_COUNT;
          v_n := v_n + v_lote;
          EXIT WHEN v_lote < 50000 OR clock_timestamp() - v_inicio > interval '2 minutes';
        END LOOP;
      WHEN 'confirmacoes' THEN
        DELETE FROM private.sofia_confirmacoes_envio
         WHERE coalesce(consumido_em, vence_em) < v_corte;
        GET DIAGNOSTICS v_n = ROW_COUNT;
        DELETE FROM private.sofia_confirmacoes_acao
         WHERE coalesce(consumido_em, vence_em) < v_corte;
        GET DIAGNOSTICS v_m = ROW_COUNT;
        v_n := v_n + v_m;
      WHEN 'action_recommendations' THEN
        v_n := public.cleanup_sofia_action_recommendations(v_item.dias);
      WHEN 'audit_log' THEN
        v_n := public.cleanup_sofia_audit_log(v_item.dias);
      WHEN 'customer_profiles' THEN
        v_n := public.cleanup_sofia_customer_profiles();
      WHEN 'manager_snapshots' THEN
        v_n := public.cleanup_sofia_manager_snapshots(v_item.dias);
      WHEN 'opportunities' THEN
        v_n := public.cleanup_sofia_opportunities(v_item.dias);
      WHEN 'quality_events' THEN
        v_n := public.cleanup_sofia_quality_events(v_item.dias);
      WHEN 'relationship_health' THEN
        v_n := public.cleanup_sofia_relationship_health(v_item.dias);
      WHEN 'relationship_hint_events' THEN
        v_n := public.cleanup_sofia_relationship_hint_events(v_item.dias);
      WHEN 'return_drift_snapshots' THEN
        v_n := public.cleanup_sofia_return_drift_snapshots(v_item.dias);
      WHEN 'return_predictions' THEN
        v_n := public.cleanup_sofia_return_predictions(v_item.dias);
      WHEN 'threads_equipe' THEN
        -- sem mensagem nova no prazo (updated_at da conversa não acompanha as
        -- mensagens); mensagens e confirmações saem junto (CASCADE)
        DELETE FROM public.sofia_threads t
         WHERE t.created_at < v_corte
           AND NOT EXISTS (
             SELECT 1 FROM public.sofia_messages m
              WHERE m.thread_id = t.id AND m.created_at >= v_corte);
        GET DIAGNOSTICS v_n = ROW_COUNT;
      WHEN 'sofia_actions' THEN
        -- só as terminadas; as pendentes e em execução ficam
        DELETE FROM public.sofia_actions a
         WHERE a.status IN ('succeeded', 'failed', 'canceled')
           AND coalesce(a.executed_at, a.updated_at) < v_corte;
        GET DIAGNOSTICS v_n = ROW_COUNT;
    END CASE;
    v_res := v_res || jsonb_build_object(v_item.item, coalesce(v_n, 0));
  END LOOP;
  RETURN v_res;
END;
$fn$;

CREATE OR REPLACE FUNCTION private.lgpd_decisao_por_tabela()
RETURNS TABLE (tabela text, coluna text, decisao text)
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $$
  VALUES
    -- dado pessoal sem obrigação legal: apagado
    ('public.appointment_holds', 'client_id', 'apagar'),
    ('public.barber_waiting_list', 'client_id', 'apagar'),
    ('public.before_after_photos', 'client_id', 'apagar'),
    ('public.brizu_observacoes_da_ficha', 'client_id', 'apagar'),
    ('public.brow_profiles', 'client_id', 'apagar'),
    ('public.client_google_contacts', 'client_id', 'apagar'),
    ('public.client_group_members', 'client_id', 'apagar'),
    ('public.client_photos', 'client_id', 'apagar'),
    ('public.hair_profiles', 'client_id', 'apagar'),
    ('public.lash_profiles', 'client_id', 'apagar'),
    ('public.loyalty_accounts', 'client_id', 'apagar'),
    ('public.loyalty_redemptions', 'client_id', 'apagar'),
    ('public.loyalty_transactions', 'client_id', 'apagar'),
    ('public.nail_profiles', 'client_id', 'apagar'),
    ('public.recommended_returns', 'client_id', 'apagar'),
    ('public.recovery_log', 'client_id', 'apagar'),
    ('public.referrals', 'referrer_client_id', 'apagar'),
    ('public.sofia_actions', 'customer_id', 'apagar'),
    ('public.whatsapp_campaign_recipients', 'client_id', 'apagar'),
    ('public.whatsapp_conversations', 'client_id', 'apagar'),
    ('private.brizu_f23_telefone_antes', 'client_id', 'apagar'),
    ('private.brizu_canais_de_aviso', 'client_id', 'apagar'),
    ('private.brizu_links_de_saida', 'client_id', 'apagar'),
    ('private.brizu_comprovantes_por_email', 'client_id', 'apagar'),
    ('private.brizu_ficha_ligada', 'client_id', 'apagar'),
    ('private.brizu_r49_antes', 'client_id', 'apagar'),
    -- registro clínico, técnico ou de consentimento: imutável (guard_immutable),
    -- fica como está, ligado à ficha sem identificação (decisão (b) do
    -- orquestrador, 15/12/2026). Base: LGPD art. 16, I e art. 7, VI (prova em
    -- eventual ação; CDC art. 27, 5 anos) e art. 8, §2 (prova do consentimento).
    -- Textos livres dentro deles podem conter dado identificador e ficam pela
    -- mesma base. Prazo proposto: 5 anos (pendente de aprovação da dona; a F4 o
    -- usa como parâmetro).
    ('public.aesthetic_anamnesis', 'client_id', 'reter'),
    ('public.brow_mappings', 'client_id', 'reter'),
    ('public.brow_service_records', 'client_id', 'reter'),
    ('public.chemical_history', 'client_id', 'reter'),
    ('public.client_consents', 'client_id', 'reter'),
    ('public.color_formulas', 'client_id', 'reter'),
    ('public.lash_mappings', 'client_id', 'reter'),
    ('public.lash_service_records', 'client_id', 'reter'),
    ('public.nail_extension_records', 'client_id', 'reter'),
    ('public.nail_service_records', 'client_id', 'reter'),
    -- não é imutável, mas apagá-lo levaria junto protocol_executions, que é
    ('public.procedure_records', 'client_id', 'reter'),
    -- registro fiscal ou de negócio: mantido sem texto livre e sem identificação
    ('public.appointments', 'client_id', 'manter'),
    ('public.barber_no_show_events', 'client_id', 'manter'),
    ('public.client_packages', 'client_id', 'manter'),
    ('public.comandas', 'client_id', 'manter'),
    ('public.coupon_redemptions', 'client_id', 'manter'),
    ('public.nps_responses', 'client_id', 'manter'),
    ('public.subscriptions', 'client_id', 'manter'),
    -- ficam, sem o vínculo com a ficha
    ('public.clientes_telefone_conciliacao', 'titular_id', 'desligar'),
    ('public.marketplace_leads', 'client_id', 'desligar'),
    ('public.referrals', 'referred_client_id', 'desligar'),
    -- registro sem dado pessoal (carimbos e marcas internas) ou o próprio pedido
    ('private.brizu_ficha_criada', 'client_id', 'ficha'),
    ('private.brizu_fichas_com_pedido_de_exclusao', 'client_id', 'ficha'),
    ('public.lgpd_pedidos_titular', 'client_id', 'ficha');
$$;

CREATE OR REPLACE FUNCTION public.lgpd_anonimizar_ficha(_ator_id uuid, _pedido_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_loja uuid;
  v_titular_pedido uuid;
  v_titular_conta uuid;
  v_titular_user uuid;
  v_contas uuid[];
  v_ficha public.clients;
  v_pedido record;
  v_fone text;
  v_conversas uuid[];
  v_arquivos integer := 0;
  v_n integer;
BEGIN
  IF _ator_id IS NULL OR _pedido_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'parametros_obrigatorios';
  END IF;
  -- travas na ordem das exclusões em cascata: contas, loja, ficha, pedido.
  -- Contas: a de quem age (respondido_por, archived_by e actor_id têm FK para
  -- ela) e as do titular (dono do pedido e as duas contas da ficha), em ordem de
  -- id. Excluir a conta do titular trava o pedido (gatilho BEFORE DELETE) antes
  -- da ficha (cascata); travando a conta dele primeiro, a anonimização e a
  -- exclusão nunca se cruzam (uma espera a outra, sem deadlock).
  SELECT p.shop_id, p.user_id, c.auth_user_id, c.user_id
    INTO v_loja, v_titular_pedido, v_titular_conta, v_titular_user
    FROM public.lgpd_pedidos_titular AS p
    LEFT JOIN public.clients AS c ON c.id = p.client_id
   WHERE p.id = _pedido_id;
  v_contas := ARRAY(SELECT DISTINCT x FROM pg_catalog.unnest(ARRAY[
                _ator_id, v_titular_pedido, v_titular_conta, v_titular_user]) AS x
                WHERE x IS NOT NULL ORDER BY x);
  PERFORM 1 FROM auth.users AS u WHERE u.id = ANY (v_contas) ORDER BY u.id FOR KEY SHARE;
  IF NOT EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = _ator_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao_na_loja';
  END IF;
  IF v_loja IS NULL OR NOT private.lgpd_gerencia_loja(v_loja, _ator_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao_na_loja';
  END IF;
  PERFORM 1 FROM public.shops AS s WHERE s.id = v_loja FOR KEY SHARE;
  SELECT c.* INTO v_ficha
    FROM public.clients AS c
   WHERE c.id = (SELECT p.client_id FROM public.lgpd_pedidos_titular AS p WHERE p.id = _pedido_id)
     AND c.shop_id = v_loja
     FOR UPDATE;
  SELECT p.id, p.user_id, p.shop_id, p.client_id, p.status INTO v_pedido
    FROM public.lgpd_pedidos_titular AS p WHERE p.id = _pedido_id FOR UPDATE;
  -- releitura com as travas: o pedido pode ter mudado de loja (loja apagada) ou
  -- de situação (respondido, cancelado ou encerrado por outra transação)
  IF v_pedido.shop_id IS DISTINCT FROM v_loja THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao_na_loja';
  END IF;
  IF v_pedido.status <> 'aberto' OR v_ficha.id IS NULL
     OR v_pedido.client_id IS DISTINCT FROM v_ficha.id THEN
    RETURN pg_catalog.jsonb_build_object('situacao', 'ja_respondido');
  END IF;
  -- conta ligada à ficha ou ao pedido entre a leitura e a trava: sem a trava da
  -- conta nova, a ordem não vale; a transação desiste e o pedido segue aberto
  IF (v_ficha.auth_user_id IS NOT NULL AND NOT v_ficha.auth_user_id = ANY (v_contas))
     OR (v_ficha.user_id IS NOT NULL AND NOT v_ficha.user_id = ANY (v_contas))
     OR (v_pedido.user_id IS NOT NULL AND NOT v_pedido.user_id = ANY (v_contas)) THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'tente_de_novo';
  END IF;

  -- o pedido primeiro: limpar a conta da ficha dispara o gatilho de troca de
  -- dono, que encerraria um pedido ainda aberto
  UPDATE public.lgpd_pedidos_titular
     SET status = 'anonimizado', respondido_em = pg_catalog.now(), respondido_por = _ator_id
   WHERE id = _pedido_id;

  -- ficha já anonimizada (por outro pedido): o atendimento fica registrado e
  -- nada mais é apagado
  IF v_ficha.anonimizada_em IS NULL THEN
    v_fone := private.brizu_cadastro_fone_nacional(v_ficha.phone);

    -- arquivos: entram na fila ANTES de as linhas sumirem
    INSERT INTO private.lgpd_arquivos_a_apagar (bucket, caminho, prefixo, pedido_id)
    SELECT 'before-after', b.storage_path, false, _pedido_id
      FROM public.before_after_photos AS b
     WHERE b.client_id = v_ficha.id AND COALESCE(b.storage_path, '') <> ''
       AND b.storage_path !~ '\.\.' AND b.storage_path !~ '^/'
    ON CONFLICT (bucket, caminho) DO NOTHING;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_arquivos := v_arquivos + v_n;

    -- WhatsApp (D3): a conversa inteira, pela ficha ou pelo telefone dela na
    -- loja; pelo telefone só a conversa SEM ficha (a ligada a outra ficha, numa
    -- conciliação de telefone repetido, é da outra pessoa e fica)
    SELECT pg_catalog.array_agg(w.id) INTO v_conversas
      FROM public.whatsapp_conversations AS w
     WHERE w.shop_id = v_ficha.shop_id
       AND (w.client_id = v_ficha.id
            OR (w.client_id IS NULL AND v_fone IS NOT NULL
                AND private.brizu_cadastro_fone_nacional(w.phone) = v_fone));
    IF v_conversas IS NOT NULL THEN
      INSERT INTO private.lgpd_arquivos_a_apagar (bucket, caminho, prefixo, pedido_id)
      SELECT 'whatsapp-media', v_ficha.shop_id::text || '/' || c::text || '/', true, _pedido_id
        FROM pg_catalog.unnest(v_conversas) AS c
      ON CONFLICT (bucket, caminho) DO NOTHING;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_arquivos := v_arquivos + v_n;
      -- mensagens, registros, mídia e filas de envio saem pelo CASCADE
      DELETE FROM public.whatsapp_conversations WHERE id = ANY (v_conversas);
    END IF;
    DELETE FROM public.whatsapp_campaign_recipients WHERE client_id = v_ficha.id;

    -- Sofia: perfis, previsões, oportunidades, sinais e ações sobre a pessoa
    DELETE FROM public.sales_hint_events WHERE customer_id = v_ficha.id;
    DELETE FROM public.sofia_action_recommendations WHERE customer_id = v_ficha.id;
    DELETE FROM public.sofia_actions WHERE customer_id = v_ficha.id;
    DELETE FROM public.sofia_customer_profiles WHERE customer_id = v_ficha.id;
    DELETE FROM public.sofia_opportunities WHERE customer_id = v_ficha.id;
    DELETE FROM public.sofia_relationship_health WHERE customer_id = v_ficha.id;
    DELETE FROM public.sofia_relationship_hint_events WHERE customer_id = v_ficha.id;
    DELETE FROM public.sofia_return_predictions WHERE customer_id = v_ficha.id;

    -- dado pessoal sem obrigação legal (os registros clínicos, técnicos e de
    -- consentimento ficam: são imutáveis, ver "reter" em lgpd_decisao_por_tabela)
    DELETE FROM public.appointment_holds WHERE client_id = v_ficha.id;
    DELETE FROM public.barber_waiting_list WHERE client_id = v_ficha.id;
    DELETE FROM public.before_after_photos WHERE client_id = v_ficha.id;
    DELETE FROM public.brizu_observacoes_da_ficha WHERE client_id = v_ficha.id;
    DELETE FROM public.brow_profiles WHERE client_id = v_ficha.id;
    DELETE FROM public.client_google_contacts WHERE client_id = v_ficha.id;
    DELETE FROM public.client_group_members WHERE client_id = v_ficha.id;
    -- client_photos não tem bucket no Brizu (20261124002020, 20261124002590):
    -- o storage_path é de fora; sai o registro, não há arquivo nosso para apagar
    DELETE FROM public.client_photos WHERE client_id = v_ficha.id;
    DELETE FROM public.hair_profiles WHERE client_id = v_ficha.id;
    DELETE FROM public.lash_profiles WHERE client_id = v_ficha.id;
    DELETE FROM public.loyalty_redemptions WHERE client_id = v_ficha.id;
    DELETE FROM public.loyalty_transactions WHERE client_id = v_ficha.id;
    DELETE FROM public.loyalty_accounts WHERE client_id = v_ficha.id;
    DELETE FROM public.nail_profiles WHERE client_id = v_ficha.id;
    DELETE FROM public.recommended_returns WHERE client_id = v_ficha.id;
    DELETE FROM public.recovery_log WHERE client_id = v_ficha.id;
    DELETE FROM public.referrals WHERE referrer_client_id = v_ficha.id;
    DELETE FROM private.brizu_f23_telefone_antes WHERE client_id = v_ficha.id;

    -- ficam, sem o vínculo
    UPDATE public.referrals SET referred_client_id = NULL WHERE referred_client_id = v_ficha.id;
    -- lead do marketplace: fica a contagem (cidade, serviço, origem), sem nada
    -- que ligue à pessoa (metadata, utm e sessão aceitam qualquer coisa do anon)
    UPDATE public.marketplace_leads
       SET client_id = NULL, session_id = NULL, metadata = NULL, utm = NULL
     WHERE client_id = v_ficha.id;
    UPDATE public.clientes_telefone_conciliacao
       SET titular_id = NULL WHERE titular_id = v_ficha.id;
    UPDATE public.clientes_telefone_conciliacao
       SET client_ids = pg_catalog.array_remove(client_ids, v_ficha.id)
     WHERE v_ficha.id = ANY (client_ids);

    -- registro fiscal ou de negócio: fica, sem texto livre e sem nome
    UPDATE public.appointments SET notes = NULL, cancellation_reason = NULL
     WHERE client_id = v_ficha.id AND (notes IS NOT NULL OR cancellation_reason IS NOT NULL);
    UPDATE public.comandas SET notes = NULL WHERE client_id = v_ficha.id AND notes IS NOT NULL;
    UPDATE public.nps_responses SET comment = NULL WHERE client_id = v_ficha.id AND comment IS NOT NULL;
    UPDATE public.barber_no_show_events SET notes = NULL WHERE client_id = v_ficha.id AND notes IS NOT NULL;
    UPDATE public.customer_payments SET customer_name = 'Cliente removido'
     WHERE client_id = v_ficha.id AND customer_name IS DISTINCT FROM 'Cliente removido';

    -- a ficha
    UPDATE public.clients
       SET name = 'Cliente removido', phone = '', email = NULL, birthday = NULL, notes = NULL,
           stripe_customer_id = NULL, default_payment_method_id = NULL,
           preferred_professional_id = NULL, auth_user_id = NULL, user_id = NULL,
           loyalty_points = 0, cashback_balance = 0,
           archived_at = COALESCE(archived_at, pg_catalog.now()),
           archived_by = COALESCE(archived_by, _ator_id),
           anonimizada_em = pg_catalog.now()
     WHERE id = v_ficha.id;
  END IF;

  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
  VALUES ('lgpd.pedido.anonimizado', _ator_id, v_pedido.user_id, v_loja,
          pg_catalog.jsonb_build_object('pedido_id', _pedido_id, 'arquivos', v_arquivos));
  RETURN pg_catalog.jsonb_build_object('situacao', 'anonimizado', 'arquivos', v_arquivos);
END;
$$;

DROP TABLE private.sofia_propostas_whatsapp;

COMMIT;
