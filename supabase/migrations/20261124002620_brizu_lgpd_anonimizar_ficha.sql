-- PLANO-BRIZU LGPD fase 2, fatia F3 (migração 20261124002620): a loja atende
-- o pedido do titular anonimizando a ficha, e apagar a conta abre um pedido em
-- cada loja (D2, opção (a) aprovada pelo orquestrador em 15/12/2026).
--
-- Vai para produção JUNTO com a 20261124002610 (o pré-voo bloqueia uma sem a
-- outra). Rollback: docs/deploy/rollback/20261124002620-desfaz-lgpd-anonimizar-ficha.sql
-- (desfaz as funções e gatilhos; a anonimização já feita é irreversível).
--
-- O que muda:
--  1. clients.anonimizada_em: a ficha anonimizada fica "Cliente removido",
--     sem telefone (texto vazio: o telefone é NOT NULL e, vazio, sai do índice
--     único por telefone, que ignora NULL), sem conta e arquivada. Só o
--     servidor anonimiza, e a API não muda mais uma ficha anonimizada.
--  2. lgpd_pedidos_titular.origem: 'titular' (pedido feito pela pessoa) ou
--     'conta_excluida' (aberto sozinho quando a conta é apagada, sem titular
--     para acompanhar). Pedido de titular aberto nunca fica sem user_id.
--  3. public.lgpd_anonimizar_ficha(_ator_id, _pedido_id): dona, admin ou
--     gerente da loja atende o pedido aberto. Numa transação: o pedido vira
--     'anonimizado' (antes de limpar a conta da ficha, para o gatilho da F2 não
--     registrar "mudou de dono"); apaga o que é só dado pessoal; mantém o que é
--     registro fiscal ou de negócio, sem texto livre e sem identificação; os
--     arquivos (fotos de antes e depois e mídia do WhatsApp) entram numa fila
--     que o servidor apaga logo em seguida e que sobrevive a falhas.
--  4. private.lgpd_decisao_por_tabela(): a decisão para cada tabela que aponta
--     para a ficha. O teste tests/sql/lgpd-anonimizar-ficha.sql falha se
--     aparecer uma tabela nova com FK para clients sem decisão aqui.
--     Registros clínicos, técnicos e de consentimento são imutáveis desde o
--     schema inicial (guard_immutable) e FICAM, sem a identificação da ficha
--     (decisão (b) do orquestrador): ver "reter" na lista.
--  5. Gatilho BEFORE DELETE em auth.users: apagar a conta, por qualquer
--     caminho, encerra os pedidos abertos do titular (motivo conta_excluida) e
--     abre um pedido de origem conta_excluida em cada loja onde há ficha.
--  6. As listas da loja e da plataforma passam a dizer a origem do pedido.
--  7. A fila de arquivos anda sozinha: rotina brizu-lgpd-arquivos no pg_cron
--     (a cada 10 min), além da drenagem logo depois de cada anonimização.
--
-- Ordem das travas (a mesma das exclusões em cascata, sem deadlock): conta de
-- quem age, loja, ficha, pedido.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- 1. a ficha anonimizada
ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS anonimizada_em timestamptz;
COMMENT ON COLUMN public.clients.anonimizada_em IS
  'LGPD: quando a ficha foi anonimizada (lgpd_anonimizar_ficha). Irreversível; a API não muda ficha anonimizada.';

-- 2. a origem do pedido
ALTER TABLE public.lgpd_pedidos_titular
  ADD COLUMN IF NOT EXISTS origem text NOT NULL DEFAULT 'titular';
ALTER TABLE public.lgpd_pedidos_titular
  DROP CONSTRAINT IF EXISTS lgpd_pedidos_titular_origem_check;
ALTER TABLE public.lgpd_pedidos_titular
  ADD CONSTRAINT lgpd_pedidos_titular_origem_check CHECK (origem IN ('titular', 'conta_excluida'));
ALTER TABLE public.lgpd_pedidos_titular
  DROP CONSTRAINT IF EXISTS lgpd_pedidos_titular_aberto_tem_titular;
ALTER TABLE public.lgpd_pedidos_titular
  ADD CONSTRAINT lgpd_pedidos_titular_aberto_tem_titular
  CHECK (origem <> 'titular' OR status <> 'aberto' OR user_id IS NOT NULL);

-- 3. a fila dos arquivos a apagar (o servidor apaga e tira daqui; o que falhar
--    fica para a próxima tentativa)
CREATE TABLE IF NOT EXISTS private.lgpd_arquivos_a_apagar (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  bucket text NOT NULL CHECK (bucket IN ('before-after', 'whatsapp-media')),
  -- a mesma regra do servidor (src/lib/lgpd/arquivos-lgpd.server.ts)
  caminho text NOT NULL CHECK (caminho <> '' AND caminho !~ '\.\.' AND caminho !~ '^/'),
  -- true: apagar tudo que começa com o caminho (pasta de uma conversa)
  prefixo boolean NOT NULL DEFAULT false,
  pedido_id uuid,
  criado_em timestamptz NOT NULL DEFAULT now(),
  tentativas integer NOT NULL DEFAULT 0,
  UNIQUE (bucket, caminho)
);
REVOKE ALL ON TABLE private.lgpd_arquivos_a_apagar FROM PUBLIC, anon, authenticated;

-- 4. ficha anonimizada: só o servidor marca, a API não a muda mais e NINGUÉM
--    (nem função do servidor) volta a pôr nela nome, contato ou conta
CREATE OR REPLACE FUNCTION private.lgpd_ficha_anonimizada_so_servidor()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $$
BEGIN
  -- para todos os papéis: depois de anonimizada, a ficha não volta a ter
  -- identificação nem deixa de ser anonimizada (contadores e arquivo podem mudar)
  IF TG_OP = 'UPDATE' AND OLD.anonimizada_em IS NOT NULL
     AND (NEW.anonimizada_em IS DISTINCT FROM OLD.anonimizada_em
          OR NEW.name IS DISTINCT FROM OLD.name
          OR NEW.phone IS DISTINCT FROM OLD.phone
          OR NEW.email IS DISTINCT FROM OLD.email
          OR NEW.birthday IS DISTINCT FROM OLD.birthday
          OR NEW.notes IS DISTINCT FROM OLD.notes
          OR NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id
          OR NEW.user_id IS DISTINCT FROM OLD.user_id
          OR NEW.stripe_customer_id IS DISTINCT FROM OLD.stripe_customer_id
          OR NEW.default_payment_method_id IS DISTINCT FROM OLD.default_payment_method_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ficha_anonimizada';
  END IF;
  -- SECURITY INVOKER: current_user é quem escreve (a API entra como
  -- authenticated ou anon; as funções do servidor, como o dono delas)
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;
  IF (TG_OP = 'INSERT' AND NEW.anonimizada_em IS NOT NULL)
     OR (TG_OP = 'UPDATE' AND (OLD.anonimizada_em IS NOT NULL
                               OR NEW.anonimizada_em IS DISTINCT FROM OLD.anonimizada_em)) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ficha_anonimizada';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.lgpd_ficha_anonimizada_so_servidor() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS a000_lgpd_ficha_anonimizada ON public.clients;
CREATE TRIGGER a000_lgpd_ficha_anonimizada
  BEFORE INSERT OR UPDATE ON public.clients
  FOR EACH ROW
  EXECUTE FUNCTION private.lgpd_ficha_anonimizada_so_servidor();

-- o telefone canônico (20261124002390) com uma exceção: a ficha anonimizada
-- fica sem telefone (texto vazio)
CREATE OR REPLACE FUNCTION private.brizu_ficha_fone_canonico()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $function$
BEGIN
  IF NEW.anonimizada_em IS NOT NULL THEN
    NEW.phone := '';
    RETURN NEW;
  END IF;
  -- "o mesmo número" = o mesmo texto, ou os dois lados números válidos do
  -- Brasil com a mesma forma canônica. Estrangeiro "+7 991…" e brasileiro
  -- "79911…" têm os mesmos dígitos e NÃO são o mesmo número: trocar um pelo
  -- outro passa pela validação abaixo (achado MÉDIO do Codex, rodada 3)
  IF TG_OP = 'UPDATE'
     AND (NEW.phone IS NOT DISTINCT FROM OLD.phone
          OR (private.brizu_fone_nacional_valido(NEW.phone)
              AND private.brizu_fone_nacional_valido(OLD.phone)
              AND private.brizu_cadastro_fone_nacional(NEW.phone)
                  = private.brizu_cadastro_fone_nacional(OLD.phone))) THEN
    NEW.phone := OLD.phone;
    RETURN NEW;
  END IF;
  IF NOT private.brizu_fone_nacional_valido(NEW.phone) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'telefone_invalido',
      HINT = 'Use um telefone do Brasil com DDD';
  END IF;
  NEW.phone := private.brizu_cadastro_fone_nacional(NEW.phone);
  IF TG_OP = 'UPDATE' THEN
    NEW.telefone_em_conciliacao := false;
  END IF;
  RETURN NEW;
END;
$function$;

-- o gatilho da F2: troca de dono só encerra pedido de TITULAR (o de conta
-- excluída não tem titular para comparar)
CREATE OR REPLACE FUNCTION private.lgpd_encerra_pedidos_da_ficha()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  -- caminhos separados: no DELETE só OLD existe, no UPDATE só NEW interessa
  IF TG_OP = 'DELETE' THEN
    WITH fechados AS (
      UPDATE public.lgpd_pedidos_titular AS p
         SET status = 'encerrado', respondido_em = pg_catalog.now(), respondido_por = NULL
       WHERE p.client_id = OLD.id AND p.status = 'aberto'
      RETURNING p.id, p.user_id, p.shop_id)
    INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
    SELECT 'lgpd.pedido.encerrado', NULL, f.user_id, f.shop_id,
           pg_catalog.jsonb_build_object('pedido_id', f.id, 'motivo', 'ficha_apagada')
      FROM fechados AS f;
    RETURN OLD;
  END IF;
  WITH fechados AS (
    UPDATE public.lgpd_pedidos_titular AS p
       SET status = 'encerrado', respondido_em = pg_catalog.now(), respondido_por = NULL
     WHERE p.client_id = NEW.id AND p.status = 'aberto' AND p.origem = 'titular'
       AND p.user_id IS DISTINCT FROM NEW.auth_user_id
       AND p.user_id IS DISTINCT FROM NEW.user_id
    RETURNING p.id, p.user_id, p.shop_id)
  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
  SELECT 'lgpd.pedido.encerrado', NULL, f.user_id, f.shop_id,
         pg_catalog.jsonb_build_object('pedido_id', f.id, 'motivo', 'ficha_mudou_de_dono')
    FROM fechados AS f;
  RETURN NEW;
END;
$$;

-- 5. a decisão para cada tabela que aponta para a ficha (fonte do teste de
--    contrato). apagar = as linhas da ficha somem; manter = ficam, sem texto
--    livre nem identificação; reter = ficam como estão (imutáveis), ligados à
--    ficha sem identificação; desligar = ficam, sem o vínculo com a ficha;
--    ficha = a própria ficha anonimizada (ou registro sem dado pessoal).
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
REVOKE ALL ON FUNCTION private.lgpd_decisao_por_tabela() FROM PUBLIC, anon, authenticated;

-- 6. anonimizar a ficha do pedido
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

-- o servidor: lote de arquivos a apagar e baixa dos apagados
CREATE OR REPLACE FUNCTION public.lgpd_arquivos_a_apagar(_limite integer DEFAULT 200)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
  WITH lote AS (
    UPDATE private.lgpd_arquivos_a_apagar AS a
       SET tentativas = a.tentativas + 1
     WHERE a.id IN (SELECT x.id FROM private.lgpd_arquivos_a_apagar AS x
                     ORDER BY x.tentativas, x.id
                     LIMIT GREATEST(1, LEAST(COALESCE(_limite, 200), 500))
                     FOR UPDATE SKIP LOCKED)
    RETURNING a.id, a.bucket, a.caminho, a.prefixo)
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', l.id, 'bucket', l.bucket, 'caminho', l.caminho, 'prefixo', l.prefixo)
           ORDER BY l.id), '[]'::jsonb)
    FROM lote AS l;
$$;

CREATE OR REPLACE FUNCTION public.lgpd_arquivos_apagados(_ids bigint[])
RETURNS integer
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
  WITH apagados AS (
    DELETE FROM private.lgpd_arquivos_a_apagar WHERE id = ANY (COALESCE(_ids, '{}'))
    RETURNING 1)
  SELECT pg_catalog.count(*)::integer FROM apagados;
$$;

-- 7. apagar a conta (por qualquer caminho) encerra os pedidos abertos do
--    titular e abre um de origem conta_excluida em cada loja onde há ficha
CREATE OR REPLACE FUNCTION private.lgpd_pedidos_ao_excluir_conta()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  WITH fechados AS (
    UPDATE public.lgpd_pedidos_titular AS p
       SET status = 'encerrado', respondido_em = pg_catalog.now(), respondido_por = NULL
     WHERE p.user_id = OLD.id AND p.status = 'aberto' AND p.origem = 'titular'
    RETURNING p.id, p.shop_id)
  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
  SELECT 'lgpd.pedido.encerrado', NULL, OLD.id, f.shop_id,
         pg_catalog.jsonb_build_object('pedido_id', f.id, 'motivo', 'conta_excluida')
    FROM fechados AS f;

  WITH abertos AS (
    INSERT INTO public.lgpd_pedidos_titular (user_id, shop_id, loja_nome, client_id, prazo_em, origem)
    SELECT NULL, c.shop_id, s.name, c.id, pg_catalog.now() + interval '15 days', 'conta_excluida'
      FROM public.clients AS c
      JOIN public.shops AS s ON s.id = c.shop_id
     WHERE (c.auth_user_id = OLD.id OR c.user_id = OLD.id)
       AND c.anonimizada_em IS NULL
       AND NOT EXISTS (SELECT 1 FROM public.lgpd_pedidos_titular AS p
                        WHERE p.client_id = c.id AND p.status = 'aberto')
    RETURNING id, shop_id)
  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
  SELECT 'lgpd.pedido.criado', NULL, OLD.id, a.shop_id,
         pg_catalog.jsonb_build_object('pedido_id', a.id, 'tipo', 'exclusao_na_loja',
                                       'origem', 'conta_excluida')
    FROM abertos AS a;
  RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION private.lgpd_pedidos_ao_excluir_conta() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS brizu_lgpd_pedidos_ao_excluir_conta ON auth.users;
CREATE TRIGGER brizu_lgpd_pedidos_ao_excluir_conta
  BEFORE DELETE ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION private.lgpd_pedidos_ao_excluir_conta();

-- 8. as listas passam a dizer a origem (o resto igual à 20261124002610)
CREATE OR REPLACE FUNCTION public.lgpd_listar_pedidos_da_loja(_ator_id uuid, _shop_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF NOT private.lgpd_gerencia_loja(_shop_id, _ator_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao_na_loja';
  END IF;
  -- abertos primeiro, o de prazo mais curto antes; depois os respondidos,
  -- do mais recente; até 500, com o total para a tela avisar se cortou
  RETURN pg_catalog.jsonb_build_object(
    'total', (SELECT pg_catalog.count(*) FROM public.lgpd_pedidos_titular AS p WHERE p.shop_id = _shop_id),
    'pedidos', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'id', x.id, 'situacao', x.status, 'pedido_em', x.criado_em, 'prazo_em', x.prazo_em,
               'respondido_em', x.respondido_em, 'motivo_recusa', x.motivo_recusa,
               'ficha_id', x.client_id, 'cliente', x.nome, 'origem', x.origem)
               ORDER BY x.ordem), '[]'::jsonb)
        FROM (SELECT p.*, c.name AS nome,
                     pg_catalog.row_number() OVER (
                       ORDER BY (p.status = 'aberto') DESC,
                                CASE WHEN p.status = 'aberto' THEN p.prazo_em END ASC,
                                p.criado_em DESC, p.id) AS ordem
                FROM public.lgpd_pedidos_titular AS p
                LEFT JOIN public.clients AS c ON c.id = p.client_id AND c.shop_id = p.shop_id
               WHERE p.shop_id = _shop_id
               ORDER BY ordem
               LIMIT 500) AS x));
END;
$$;

CREATE OR REPLACE FUNCTION public.lgpd_listar_pedidos_plataforma(_ator_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  -- mesma fonte do assertSuperAdmin do servidor (has_role)
  IF _ator_id IS NULL OR NOT COALESCE(public.has_role(_ator_id, 'super_admin'::public.app_role), false) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'so_super_admin';
  END IF;
  -- loja excluída (shop_id NULL) não tem a quem cobrar, e ficha apagada
  -- (client_id NULL) já não tem dado a apagar: ficam de fora
  -- contagens sobre TODOS os abertos; a lista traz até 500, os mais antigos
  -- (os mais perto de vencer ou já vencidos) primeiro
  RETURN pg_catalog.jsonb_build_object(
    'abertos', (SELECT pg_catalog.count(*) FROM public.lgpd_pedidos_titular AS p WHERE p.status = 'aberto' AND p.shop_id IS NOT NULL AND p.client_id IS NOT NULL),
    'atrasados', (SELECT pg_catalog.count(*) FROM public.lgpd_pedidos_titular AS p
                   WHERE p.status = 'aberto' AND p.shop_id IS NOT NULL AND p.client_id IS NOT NULL AND p.criado_em <= pg_catalog.now() - interval '10 days'
                     AND p.prazo_em > pg_catalog.now()),
    'vencidos', (SELECT pg_catalog.count(*) FROM public.lgpd_pedidos_titular AS p
                  WHERE p.status = 'aberto' AND p.shop_id IS NOT NULL AND p.client_id IS NOT NULL AND p.prazo_em <= pg_catalog.now()),
    'pedidos', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'id', x.id, 'loja', x.loja_nome, 'situacao', x.status,
               'pedido_em', x.criado_em, 'prazo_em', x.prazo_em,
               'idade_dias', x.idade, 'origem', x.origem,
               -- atrasado e vencido não se sobrepõem (o mesmo das contagens)
               'atrasado', x.idade >= 10 AND pg_catalog.now() < x.prazo_em,
               'vencido', pg_catalog.now() >= x.prazo_em)
               ORDER BY x.criado_em, x.id), '[]'::jsonb)
        FROM (SELECT p.id, p.loja_nome, p.status, p.criado_em, p.prazo_em, p.origem,
                     EXTRACT(DAY FROM pg_catalog.now() - p.criado_em)::integer AS idade
                FROM public.lgpd_pedidos_titular AS p
               WHERE p.status = 'aberto' AND p.shop_id IS NOT NULL AND p.client_id IS NOT NULL
               ORDER BY p.criado_em, p.id
               LIMIT 500) AS x));
END;
$$;

-- 9. a fila de arquivos também anda sozinha: o pg_cron chama a rota
--    /api/public/hooks/lgpd-arquivos a cada 10 min (Bearer CRON_SECRET), que a
--    esvazia aos poucos. Agendamento repetível, como os outros (passo do
--    roteiro de deploy; a trava deploy-rotinas-agendadas.sql confere).
CREATE OR REPLACE FUNCTION public.brizu_agendar_lgpd_arquivos()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron')
     OR NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net')
     OR NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'CRON_SECRET')
     OR NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'BARBER_HOOK_BASE_URL')
  THEN
    RAISE WARNING 'brizu_agendar_lgpd_arquivos: pg_cron/pg_net ou segredos do Vault ausentes; NÃO agendada. Configure e chame de novo.';
    RETURN false;
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-lgpd-arquivos') THEN
    PERFORM cron.unschedule('brizu-lgpd-arquivos');
  END IF;

  PERFORM cron.schedule(
    'brizu-lgpd-arquivos',
    '*/10 * * * *',
    $job$
      SELECT net.http_post(
        url := rtrim((
          SELECT decrypted_secret FROM vault.decrypted_secrets
          WHERE name = 'BARBER_HOOK_BASE_URL' LIMIT 1
        ), '/') || '/api/public/hooks/lgpd-arquivos',
        headers := jsonb_build_object(
          'Content-Type', 'application/json',
          'Authorization', 'Bearer ' || (
            SELECT decrypted_secret FROM vault.decrypted_secrets
            WHERE name = 'CRON_SECRET' LIMIT 1
          )
        ),
        body := '{}'::jsonb
      );
    $job$
  );
  RETURN true;
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_agendar_lgpd_arquivos() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_lgpd_arquivos() TO service_role;

-- 10. ACL: só o servidor
DO $acl$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.lgpd_anonimizar_ficha(uuid, uuid)',
    'public.lgpd_arquivos_a_apagar(integer)',
    'public.lgpd_arquivos_apagados(bigint[])',
    'public.lgpd_listar_pedidos_da_loja(uuid, uuid)',
    'public.lgpd_listar_pedidos_plataforma(uuid)']
  LOOP
    EXECUTE pg_catalog.format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $acl$;

-- Banco com os segredos (PC e produção) já sai agendado; banco novo só avisa.
SELECT public.brizu_agendar_lgpd_arquivos();

COMMIT;
