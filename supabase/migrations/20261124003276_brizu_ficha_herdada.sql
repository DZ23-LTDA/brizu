-- Ficha herdada (número reciclado ou digitado errado): quem liga a conta só pelo telefone não recebe o que
-- entrou na ficha ANTES da ligação, até o estabelecimento confirmar quem é. Vale para "baixar meus dados"
-- (20261124003276); as telas são a 3278.
-- Data de ligação: não existia. Passa a ser gravada aqui; ficha já ligada só pelo telefone fica sem data e,
-- por isso, do lado restrito.
-- Prova: tests/sql/ficha-herdada.sql

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE private.brizu_ficha_ligada (
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  -- NULL = desconhecida (ligação anterior a esta migração)
  ligada_em timestamptz,
  so_telefone boolean NOT NULL DEFAULT true,
  confirmada_em timestamptz,
  confirmada_por uuid,
  PRIMARY KEY (client_id, user_id)
);
REVOKE ALL ON TABLE private.brizu_ficha_ligada FROM PUBLIC, anon, authenticated, service_role;

-- "só pelo telefone": a conta provou um telefone e o e-mail confirmado dela não é o que a própria pessoa tinha
-- informado na ficha ANTES de ligar. E-mail posto depois não conta.
CREATE OR REPLACE FUNCTION private.brizu_ligacao_so_por_telefone(
  _uid uuid, _email_da_ficha text, _informado boolean
) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM private.brizu_cadastro_prova_canal p WHERE p.user_id = _uid AND p.canal = 'phone')
     AND NOT EXISTS (
       SELECT 1 FROM auth.users u
        WHERE u.id = _uid AND u.email_confirmed_at IS NOT NULL AND COALESCE(_informado, false)
          AND lower(u.email) = lower(btrim(_email_da_ficha)))
$$;
REVOKE ALL ON FUNCTION private.brizu_ligacao_so_por_telefone(uuid, text, boolean) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.brizu_ficha_registrar_ligacao()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_uid uuid;
  v_so boolean;
BEGIN
  IF NEW.anonimizada_em IS NOT NULL THEN
    DELETE FROM private.brizu_ficha_ligada WHERE client_id = NEW.id;
    RETURN NULL;
  END IF;
  FOR v_uid IN
    SELECT DISTINCT x.uid FROM unnest(ARRAY[NEW.auth_user_id, NEW.user_id]) AS x(uid)
     WHERE x.uid IS NOT NULL
       AND (TG_OP = 'INSERT' OR (x.uid IS DISTINCT FROM OLD.auth_user_id AND x.uid IS DISTINCT FROM OLD.user_id))
       AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id = x.uid)
  LOOP
    -- ficha que já nasce ligada foi criada pela própria pessoa: não há histórico de outra
    v_so := TG_OP <> 'INSERT' AND (
      private.brizu_ligacao_so_por_telefone(v_uid, OLD.email, OLD.email_informado_pelo_cliente)
      -- outra conta já foi restrita nesta ficha e ninguém confirmou: a nova também é
      OR EXISTS (SELECT 1 FROM private.brizu_ficha_ligada l
                  WHERE l.client_id = NEW.id AND l.user_id <> v_uid AND l.so_telefone AND l.confirmada_em IS NULL));
    INSERT INTO private.brizu_ficha_ligada AS f (client_id, user_id, ligada_em, so_telefone)
    VALUES (NEW.id, v_uid, now(), v_so)
    -- desligar e ligar de novo: a data não recua e a restrição não some
    ON CONFLICT (client_id, user_id) DO UPDATE
      SET ligada_em = now(), so_telefone = f.so_telefone OR EXCLUDED.so_telefone;
  END LOOP;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_ficha_registrar_ligacao() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER zz_brizu_ficha_registrar_ligacao
  AFTER INSERT OR UPDATE ON public.clients
  FOR EACH ROW EXECUTE FUNCTION private.brizu_ficha_registrar_ligacao();

INSERT INTO private.brizu_ficha_ligada (client_id, user_id, ligada_em, so_telefone)
SELECT c.id, x.uid, NULL,
       private.brizu_ligacao_so_por_telefone(x.uid, c.email, c.email_informado_pelo_cliente)
  FROM public.clients c
  CROSS JOIN LATERAL (SELECT DISTINCT v FROM unnest(ARRAY[c.auth_user_id, c.user_id]) v) AS x(uid)
 WHERE x.uid IS NOT NULL AND c.anonimizada_em IS NULL
   AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id = x.uid)
ON CONFLICT DO NOTHING;

-- a partir de quando a conta enxerga o que está na ficha: -infinity = tudo; infinity = nada do que já existe
CREATE OR REPLACE FUNCTION private.brizu_ficha_corte(_client uuid, _uid uuid)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT COALESCE(
    (SELECT CASE WHEN l.confirmada_em IS NOT NULL OR NOT l.so_telefone THEN '-infinity'::timestamptz
                 ELSE COALESCE(l.ligada_em, 'infinity'::timestamptz) END
       FROM private.brizu_ficha_ligada l WHERE l.client_id = _client AND l.user_id = _uid),
    -- sem registro: quem provou telefone fica do lado seguro
    CASE WHEN EXISTS (SELECT 1 FROM private.brizu_cadastro_prova_canal p WHERE p.user_id = _uid AND p.canal = 'phone')
         THEN 'infinity'::timestamptz ELSE '-infinity'::timestamptz END)
$$;
REVOKE ALL ON FUNCTION private.brizu_ficha_corte(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- a equipe (dona, sócia, gerência) confirma ou desfaz, para a conta ligada agora à ficha
CREATE OR REPLACE FUNCTION private.brizu_titular_marcar(_client uuid, _confirmar boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_loja uuid;
  v_contas uuid[];
BEGIN
  SELECT c.shop_id, ARRAY[c.auth_user_id, c.user_id] INTO v_loja, v_contas
    FROM public.clients c WHERE c.id = _client AND c.anonimizada_em IS NULL FOR UPDATE;
  IF auth.uid() IS NULL OR v_loja IS NULL OR public.is_shop_manager(v_loja, auth.uid()) IS NOT TRUE
     OR public.dz23_can_write(v_loja) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao';
  END IF;
  -- ninguém confirma a si mesmo
  IF auth.uid() = ANY (v_contas) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao';
  END IF;
  WITH mudadas AS (
    UPDATE private.brizu_ficha_ligada l
       SET confirmada_em = CASE WHEN _confirmar THEN now() END,
           confirmada_por = CASE WHEN _confirmar THEN auth.uid() END
     WHERE l.client_id = _client AND l.user_id = ANY (v_contas) AND l.so_telefone
       AND (l.confirmada_em IS NULL) = _confirmar
    RETURNING l.user_id)
  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
  SELECT CASE WHEN _confirmar THEN 'ficha.titular_confirmado' ELSE 'ficha.titular_confirmacao_desfeita' END,
         auth.uid(), m.user_id, v_loja, jsonb_build_object('ficha_id', _client)
    FROM mudadas m;
  RETURN private.brizu_titular_da_ficha(_client);
END;
$$;

CREATE OR REPLACE FUNCTION private.brizu_titular_da_ficha(_client uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'restrita', COALESCE(bool_or(l.so_telefone AND l.confirmada_em IS NULL), false),
    'confirmada_em', max(l.confirmada_em))
    FROM public.clients c
    LEFT JOIN private.brizu_ficha_ligada l
      ON l.client_id = c.id AND (l.user_id = c.auth_user_id OR l.user_id = c.user_id)
   WHERE c.id = _client
$$;
REVOKE ALL ON FUNCTION private.brizu_titular_marcar(uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_titular_da_ficha(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.brizu_confirmar_titular_da_ficha(_client uuid)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$ SELECT private.brizu_titular_marcar(_client, true) $$;

CREATE OR REPLACE FUNCTION public.brizu_desfazer_confirmacao_do_titular(_client uuid)
RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$ SELECT private.brizu_titular_marcar(_client, false) $$;

-- o botão da ficha: só para quem pode usá-lo; NULL para os demais
CREATE OR REPLACE FUNCTION public.brizu_titular_da_ficha(_client uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT private.brizu_titular_da_ficha(c.id) FROM public.clients c
   WHERE c.id = _client AND auth.uid() IS NOT NULL AND public.is_shop_manager(c.shop_id, auth.uid()) IS TRUE
$$;

-- a própria pessoa vê onde foi confirmada, e quando
CREATE OR REPLACE FUNCTION public.brizu_minhas_confirmacoes()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('loja', s.name, 'confirmada_em', l.confirmada_em)
                            ORDER BY l.confirmada_em DESC), '[]'::jsonb)
    FROM private.brizu_ficha_ligada l
    JOIN public.clients c ON c.id = l.client_id
    JOIN public.shops s ON s.id = c.shop_id
   WHERE l.user_id = auth.uid() AND l.confirmada_em IS NOT NULL
$$;

REVOKE ALL ON FUNCTION public.brizu_confirmar_titular_da_ficha(uuid),
  public.brizu_desfazer_confirmacao_do_titular(uuid), public.brizu_titular_da_ficha(uuid),
  public.brizu_minhas_confirmacoes() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_confirmar_titular_da_ficha(uuid),
  public.brizu_desfazer_confirmacao_do_titular(uuid), public.brizu_titular_da_ficha(uuid),
  public.brizu_minhas_confirmacoes() TO authenticated;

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

CREATE OR REPLACE FUNCTION public.exportar_dados_do_titular(
  _user_id uuid,
  _ip text DEFAULT NULL,
  _user_agent text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_limite constant integer := 3;
  v_janela constant interval := interval '1 hour';
  v_recentes integer;
  v_mais_antigo timestamptz;
  v_email text;
  v_fichas uuid[];
  v_conta jsonb;
  v_lojas jsonb;
  v_fichas_json jsonb;
  v_agendamentos jsonb;
  v_atendidos jsonb;
  v_consentimentos jsonb;
  v_nps jsonb;
  v_avaliacoes jsonb;
  v_pagamentos jsonb;
  v_pacotes jsonb;
  v_assinaturas jsonb;
  v_fidelidade jsonb;
  v_fila jsonb;
  v_canais jsonb;
  v_equipe jsonb;
  v_exclusao jsonb;
  v_anamnese jsonb;
  v_fichas_tecnicas jsonb;
  v_fotos jsonb;
  v_conversas jsonb;
  v_qtd_mensagens integer;
  v_sofia jsonb;
  v_pedidos_lgpd jsonb;
  -- teto por conversa: as mais recentes; o total vem junto (o resto, peça à loja)
  v_teto_de_mensagens constant integer := 2000;
  v_arquivo jsonb;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'titular_obrigatorio';
  END IF;

  SELECT u.email INTO v_email FROM auth.users AS u WHERE u.id = _user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'titular_inexistente';
  END IF;

  -- limite, sem corrida: dois pedidos da mesma conta esperam um pelo outro
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('lgpd.exportacao_dados:' || _user_id::text, 0));
  SELECT pg_catalog.count(*), pg_catalog.min(l.created_at)
    INTO v_recentes, v_mais_antigo
    FROM public.platform_audit_log AS l
   WHERE l.action = 'lgpd.exportacao_dados'
     AND l.target_user_id = _user_id
     AND l.created_at > pg_catalog.now() - v_janela;
  IF v_recentes >= v_limite THEN
    RETURN pg_catalog.jsonb_build_object(
      'situacao', 'limite',
      'tentar_em_segundos', GREATEST(1, pg_catalog.ceil(EXTRACT(EPOCH FROM
        (v_mais_antigo + v_janela) - pg_catalog.now())))::integer);
  END IF;

  -- fichas do titular (mesmo predicado de public.eh_cliente_do_usuario)
  SELECT COALESCE(pg_catalog.array_agg(c.id), ARRAY[]::uuid[]) INTO v_fichas
    FROM public.clients AS c
   WHERE c.auth_user_id = _user_id OR c.user_id = _user_id;

  -- conta
  SELECT pg_catalog.jsonb_build_object(
           'email', u.email,
           'email_confirmado_em', u.email_confirmed_at,
           'telefone', u.phone,
           'telefone_confirmado_em', u.phone_confirmed_at,
           'criada_em', u.created_at,
           'ultimo_acesso_em', u.last_sign_in_at,
           'nome', p.full_name,
           'telefone_do_perfil', p.phone,
           'idioma', p.locale,
           'preferencias_de_aviso', p.notification_preferences,
           'tem_foto_de_perfil', (p.avatar_url IS NOT NULL
                                  OR p.foto_cliente_caminho IS NOT NULL
                                  OR p.foto_profissional_caminho IS NOT NULL),
           'papeis_na_plataforma', (SELECT COALESCE(pg_catalog.jsonb_agg(r.role::text ORDER BY r.role::text), '[]'::jsonb)
                                      FROM public.user_roles AS r WHERE r.user_id = _user_id))
    INTO v_conta
    FROM auth.users AS u
    LEFT JOIN public.profiles AS p ON p.id = u.id
   WHERE u.id = _user_id;

  -- lojas onde há ficha, com o contato público (para pedir o que fica de fora)
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'endereco', NULLIF(pg_catalog.concat_ws(', ', s.address, s.neighborhood, s.city, s.state), ''),
           'telefone', s.phone,
           'whatsapp', s.whatsapp,
           'email', s.email) ORDER BY s.name), '[]'::jsonb)
    INTO v_lojas
    FROM public.shops AS s
   WHERE s.id IN (SELECT c.shop_id FROM public.clients AS c WHERE c.id = ANY (v_fichas));

  -- fichas
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'ficha_id', c.id,
           'loja', s.name,
           'nome_cadastrado', CASE WHEN private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz THEN c.name END,
           'telefone_cadastrado', CASE WHEN private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz THEN c.phone END,
           'email_cadastrado', CASE WHEN private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz THEN c.email END,
           -- 1904 = ano não informado (convenção da coluna): o titular nunca recebe o ano cru
           'confirmada_pelo_estabelecimento_em', (SELECT l.confirmada_em FROM private.brizu_ficha_ligada AS l
                                                   WHERE l.client_id = c.id AND l.user_id = _user_id),
           'aniversario', CASE WHEN NOT (private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz) THEN NULL WHEN pg_catalog.date_part('year', c.birthday) = 1904
                               THEN pg_catalog.to_char(c.birthday, 'DD/MM') || ' (ano não informado)'
                               ELSE pg_catalog.to_char(c.birthday, 'YYYY-MM-DD') END,
           'cadastrada_em', CASE WHEN private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz THEN c.created_at END,
           'pontos_de_fidelidade', CASE WHEN private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz THEN c.loyalty_points END,
           'saldo_de_cashback', CASE WHEN private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz THEN c.cashback_balance END,
           'pontuacao_de_confiabilidade', CASE WHEN private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz THEN c.reliability_score END,
           'atendimentos_concluidos', CASE WHEN private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz THEN c.total_completed END,
           'cancelamentos', CASE WHEN private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz THEN c.total_canceled END,
           'faltas', CASE WHEN private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz THEN c.total_no_shows END,
           'profissional_preferido', CASE WHEN private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz THEN pp.name END,
           'situacao', CASE WHEN private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz THEN CASE WHEN c.archived_at IS NULL THEN 'ativa' ELSE 'arquivada' END END,
           'arquivada_em', CASE WHEN private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz THEN c.archived_at END) ORDER BY s.name, c.created_at), '[]'::jsonb)
    INTO v_fichas_json
    FROM public.clients AS c
    JOIN public.shops AS s ON s.id = c.shop_id
    LEFT JOIN public.professionals AS pp ON pp.id = c.preferred_professional_id AND pp.shop_id = c.shop_id
   WHERE c.id = ANY (v_fichas);

  -- agendamentos: os das fichas e os que o titular fez logado (agendado_por);
  -- nenhum dado da ficha sai aqui (a de outra pessoa nunca aparece)
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'agendamento_id', a.id,
           'vinculo', CASE WHEN a.client_id = ANY (v_fichas) THEN 'sua_ficha' ELSE 'agendado_por_voce' END,
           'ficha_id', CASE WHEN a.client_id = ANY (v_fichas) THEN a.client_id END,
           'loja', s.name,
           'inicio', a.starts_at,
           'fim', a.ends_at,
           'duracao_minutos', (EXTRACT(EPOCH FROM (a.ends_at - a.starts_at)) / 60)::integer,
           'servico', sv.name,
           'profissional', pr.name,
           -- 20261124003165: de quem era o horário, quando não era de quem agendou; só
           -- nas fichas do titular (na ficha de outra pessoa o nome é dado dela)
           'atendido', CASE WHEN a.client_id = ANY (v_fichas) THEN a.atendido_nome END,
           -- R61, fatia 2: a prova da confirmação de quem agendou, pela mesma regra do nome
           'atendido_confirmacao_em', CASE WHEN a.client_id = ANY (v_fichas) THEN a.atendido_declaracao_em END,
           'atendido_confirmacao_versao', CASE WHEN a.client_id = ANY (v_fichas) THEN a.atendido_declaracao_versao END,
           'preco', a.price,
           'preco_a_confirmar', a.preco_a_confirmar,
           'situacao', a.status::text,
           'origem', a.source,
           'criado_em', a.created_at,
           'cancelado_em', a.cancelled_at,
           'cancelado_por', CASE WHEN a.cancelled_by IS NULL THEN NULL
                                 WHEN a.cancelled_by = _user_id THEN 'voce' ELSE 'a_loja' END,
           'remarcado_em', a.rescheduled_at,
           'remarcado_por', CASE WHEN a.rescheduled_by IS NULL THEN NULL
                                 WHEN a.rescheduled_by = _user_id THEN 'voce' ELSE 'a_loja' END,
           'check_in_em', a.checked_in_at,
           'repeticao_de', a.recurrence_parent_id) ORDER BY a.starts_at), '[]'::jsonb)
    INTO v_agendamentos
    FROM public.appointments AS a
    JOIN public.shops AS s ON s.id = a.shop_id
    LEFT JOIN public.services AS sv ON sv.id = a.service_id
    LEFT JOIN public.professionals AS pr ON pr.id = a.professional_id
   WHERE (a.client_id = ANY (v_fichas) AND a.created_at >= private.brizu_ficha_corte(a.client_id, _user_id)) OR a.agendado_por = _user_id;

  -- 20261124003165: as pessoas que as fichas do titular agendam (só o apelido), com o corte
  -- desta migração: quem herdou o número não recebe os apelidos de quem o usava antes
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'ficha_id', t.client_id,
           'apelido', t.apelido,
           'criado_em', t.created_at,
           'arquivado_em', t.archived_at) ORDER BY t.created_at), '[]'::jsonb)
    INTO v_atendidos
    FROM public.atendidos_da_ficha AS t
    JOIN public.shops AS s ON s.id = t.shop_id
   WHERE t.client_id = ANY (v_fichas) AND t.created_at >= private.brizu_ficha_corte(t.client_id, _user_id);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'ficha_id', cc.client_id,
           'tipo', cc.consent_type,
           'documento', cc.document_reference,
           'versao', cc.document_version,
           'situacao', cc.status,
           'aceito_em', cc.accepted_at,
           'revogado_em', cc.revoked_at,
           'expira_em', cc.expires_at,
           'origem', cc.origem,
           'texto_aceito', CASE WHEN cc.status = 'accepted' THEN cc.texto_apresentado END,
           'registrado_em', cc.created_at) ORDER BY cc.created_at, cc.id), '[]'::jsonb)
    INTO v_consentimentos
    FROM public.client_consents AS cc
    JOIN public.shops AS s ON s.id = cc.shop_id
   WHERE cc.client_id = ANY (v_fichas) AND cc.created_at >= private.brizu_ficha_corte(cc.client_id, _user_id);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'agendamento_id', n.appointment_id,
           'nota', n.score,
           'comentario', n.comment,
           'respondida_em', n.created_at) ORDER BY n.created_at), '[]'::jsonb)
    INTO v_nps
    FROM public.nps_responses AS n
    JOIN public.shops AS s ON s.id = n.shop_id
   WHERE n.client_id = ANY (v_fichas) AND n.created_at >= private.brizu_ficha_corte(n.client_id, _user_id);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'nome_exibido', r.author_name,
           'nota', r.rating,
           'comentario', r.comment,
           'escrita_em', r.created_at,
           'atualizada_em', r.updated_at,
           'resposta_publica_da_loja', r.owner_reply,
           'loja_respondeu_em', r.owner_replied_at,
           'sua_resposta', r.customer_reply,
           'voce_respondeu_em', r.customer_replied_at) ORDER BY r.created_at), '[]'::jsonb)
    INTO v_avaliacoes
    FROM public.shop_reviews AS r
    JOIN public.shops AS s ON s.id = r.shop_id
   WHERE r.user_id = _user_id;

  -- pagamentos: só valores e datas; nenhum id, URL ou código do provedor
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'agendamento_id', cp.appointment_id,
           'servico', cp.service_name,
           'valor_centavos', cp.amount_cents,
           'sinal_centavos', cp.deposit_amount_cents,
           'estornado_centavos', cp.refunded_cents,
           'moeda', cp.currency,
           'forma', cp.method,
           'situacao', cp.status,
           'criado_em', cp.created_at,
           'pago_em', cp.paid_at) ORDER BY cp.created_at), '[]'::jsonb)
    INTO v_pagamentos
    FROM public.customer_payments AS cp
    JOIN public.shops AS s ON s.id = cp.shop_id
    LEFT JOIN public.appointments AS ap ON ap.id = cp.appointment_id
   WHERE ap.agendado_por = _user_id
      OR (ap.agendado_por IS NULL AND cp.client_id = ANY (v_fichas)
          AND cp.created_at >= private.brizu_ficha_corte(cp.client_id, _user_id));

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'pacote', sp.name,
           'sessoes_total', k.total_sessions,
           'sessoes_usadas', k.sessions_used,
           'valor_pago_centavos', k.price_paid_cents,
           'comprado_em', k.purchased_at,
           'expira_em', k.expires_at,
           'situacao', k.status) ORDER BY k.purchased_at), '[]'::jsonb)
    INTO v_pacotes
    FROM public.client_packages AS k
    JOIN public.shops AS s ON s.id = k.shop_id
    LEFT JOIN public.service_packages AS sp ON sp.id = k.package_id
   WHERE k.client_id = ANY (v_fichas) AND k.purchased_at >= private.brizu_ficha_corte(k.client_id, _user_id);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'plano', sb.plan_name,
           'valor_centavos', sb.price_cents,
           'ciclo', sb.cycle,
           'situacao', sb.status,
           'beneficios', sb.benefits_snapshot,
           'iniciada_em', sb.started_at,
           'proxima_cobranca_em', sb.next_billing_at,
           'cancelada_em', sb.canceled_at) ORDER BY sb.started_at), '[]'::jsonb)
    INTO v_assinaturas
    FROM public.subscriptions AS sb
    JOIN public.shops AS s ON s.id = sb.shop_id
   WHERE sb.client_id = ANY (v_fichas) AND sb.started_at >= private.brizu_ficha_corte(sb.client_id, _user_id);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'tipo', lt.kind,
           'pontos', lt.points_delta,
           'cashback_centavos', lt.cashback_delta_cents,
           'agendamento_id', lt.appointment_id,
           'em', lt.created_at) ORDER BY lt.created_at), '[]'::jsonb)
    INTO v_fidelidade
    FROM public.loyalty_transactions AS lt
    JOIN public.shops AS s ON s.id = lt.shop_id
   WHERE lt.client_id = ANY (v_fichas) AND lt.created_at >= private.brizu_ficha_corte(lt.client_id, _user_id);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'servico', sv.name,
           'profissional', pr.name,
           'janela_inicio', w.window_start,
           'janela_fim', w.window_end,
           'situacao', w.status,
           'oferecido_em', w.offered_at,
           'entrou_em', w.created_at) ORDER BY w.created_at), '[]'::jsonb)
    INTO v_fila
    FROM public.barber_waiting_list AS w
    JOIN public.shops AS s ON s.id = w.shop_id
    LEFT JOIN public.services AS sv ON sv.id = w.service_id
    LEFT JOIN public.professionals AS pr ON pr.id = w.professional_id
   WHERE w.client_id = ANY (v_fichas) AND w.created_at >= private.brizu_ficha_corte(w.client_id, _user_id);

  -- canais: nenhum endpoint, chave ou token (são credenciais de entrega)
  SELECT pg_catalog.jsonb_build_object(
           'navegadores_com_aviso', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'navegador', ps.user_agent,
                      'loja', s.name,
                      'cadastrado_em', ps.created_at,
                      'visto_por_ultimo_em', ps.last_seen_at) ORDER BY ps.created_at), '[]'::jsonb)
               FROM public.push_subscriptions AS ps
               LEFT JOIN public.shops AS s ON s.id = ps.shop_id
              WHERE ps.user_id = _user_id),
           'aparelhos_com_aviso', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'plataforma', d.platform,
                      'ativo', d.is_active,
                      'cadastrado_em', d.created_at,
                      'atualizado_em', d.updated_at) ORDER BY d.created_at), '[]'::jsonb)
               FROM public.device_tokens AS d
              WHERE d.user_id = _user_id),
           'chaves_de_acesso', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'aparelho', k.device_name,
                      'criada_em', k.created_at,
                      'usada_por_ultimo_em', k.last_used_at) ORDER BY k.created_at), '[]'::jsonb)
               FROM public.user_passkeys AS k
              WHERE k.user_id = _user_id),
           'escolhas_de_aviso', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'loja', s.name,
                      'canal', a.canal,
                      'escolha', a.modo,
                      'atualizada_em', a.atualizado_em) ORDER BY s.name, a.canal), '[]'::jsonb)
               FROM private.brizu_canais_de_aviso AS a
               LEFT JOIN public.clients AS c ON c.id = a.client_id
               LEFT JOIN public.shops AS s ON s.id = c.shop_id
              WHERE a.user_id = _user_id OR (a.client_id = ANY (v_fichas) AND private.brizu_ficha_corte(a.client_id, _user_id) = '-infinity'::timestamptz)))
    INTO v_canais;

  -- equipe: só o vínculo do titular; nenhum dado de clientes da loja
  SELECT pg_catalog.jsonb_build_object(
           'vinculos', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'loja', s.name,
                      'papel', m.role::text,
                      'desde', m.created_at) ORDER BY m.created_at), '[]'::jsonb)
               FROM public.shop_members AS m
               JOIN public.shops AS s ON s.id = m.shop_id
              WHERE m.user_id = _user_id),
           'cadastros_de_profissional', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'loja', s.name,
                      'nome', pr.name,
                      'especialidade', pr.specialty,
                      'comissao_percentual', pr.commission_pct,
                      'ativo', pr.active,
                      'cadastrado_em', pr.created_at) ORDER BY pr.created_at), '[]'::jsonb)
               FROM public.professionals AS pr
               JOIN public.shops AS s ON s.id = pr.shop_id
              WHERE pr.user_id = _user_id),
           'lojas_de_que_e_dono', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'loja', s.name,
                      'criada_em', s.created_at) ORDER BY s.created_at), '[]'::jsonb)
               FROM public.shops AS s
              WHERE s.owner_id = _user_id))
    INTO v_equipe;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'tipo', x.tipo,
           'situacao', x.status,
           'motivo', x.motivo,
           'pedido_em', x.requested_at,
           'concluido_em', x.completed_at,
           'desistencia', x.desistencia) ORDER BY x.requested_at), '[]'::jsonb)
    INTO v_exclusao
    FROM public.account_deletion_requests AS x
   WHERE x.user_id = _user_id;


  -- ===== formato 2: dado sensível, fotos, conversas e análises =====
  -- Em todas: a ficha é do titular E a loja da linha é a loja da ficha.

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'ficha_id', x.client_id,
           'respostas', x.answers,
           'preenchida_em', x.performed_at,
           'registrada_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
    INTO v_anamnese
    FROM public.aesthetic_anamnesis AS x
    JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
    JOIN public.shops AS s ON s.id = x.shop_id
   WHERE c.id = ANY (v_fichas) AND x.created_at >= private.brizu_ficha_corte(c.id, _user_id);

  SELECT pg_catalog.jsonb_build_object(
    'cabelo', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'tipo', x.hair_type, 'textura', x.texture, 'porosidade', x.porosity,
               'densidade', x.density, 'couro_cabeludo', x.scalp_condition,
               'alergias', x.allergies, 'observacoes', x.notes,
               'criado_em', x.created_at, 'atualizado_em', x.updated_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.hair_profiles AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas) AND x.created_at >= private.brizu_ficha_corte(c.id, _user_id)),
    'cilios', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'condicao', x.lash_condition, 'alergias', x.allergies, 'observacoes', x.notes,
               'criado_em', x.created_at, 'atualizado_em', x.updated_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.lash_profiles AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas) AND x.created_at >= private.brizu_ficha_corte(c.id, _user_id)),
    'mapeamentos_de_cilios', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'mapeamento', x.mapping, 'versao', x.version,
               'criado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.lash_mappings AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas) AND x.created_at >= private.brizu_ficha_corte(c.id, _user_id)),
    'atendimentos_de_cilios', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id, 'agendamento_id', x.appointment_id,
               'detalhes', x.metadata, 'observacoes', x.notes,
               'registrado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.lash_service_records AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas) AND x.created_at >= private.brizu_ficha_corte(c.id, _user_id)),
    'sobrancelha', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'condicao', x.brow_condition, 'alergias', x.allergies, 'observacoes', x.notes,
               'criado_em', x.created_at, 'atualizado_em', x.updated_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.brow_profiles AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas) AND x.created_at >= private.brizu_ficha_corte(c.id, _user_id)),
    'mapeamentos_de_sobrancelha', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'mapeamento', x.mapping, 'versao', x.version,
               'criado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.brow_mappings AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas) AND x.created_at >= private.brizu_ficha_corte(c.id, _user_id)),
    'atendimentos_de_sobrancelha', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id, 'agendamento_id', x.appointment_id,
               'detalhes', x.metadata, 'observacoes', x.notes,
               'registrado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.brow_service_records AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas) AND x.created_at >= private.brizu_ficha_corte(c.id, _user_id)),
    'unhas', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'condicao', x.nail_condition, 'formato', x.shape,
               'alergias', x.allergies, 'observacoes', x.notes,
               'criado_em', x.created_at, 'atualizado_em', x.updated_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.nail_profiles AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas) AND x.created_at >= private.brizu_ficha_corte(c.id, _user_id)),
    'atendimentos_de_unhas', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id, 'agendamento_id', x.appointment_id,
               'servico', sv.name, 'detalhes', x.metadata, 'manutencao_em', x.maintenance_due_at,
               'observacoes', x.notes, 'registrado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.nail_service_records AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
        LEFT JOIN public.services AS sv ON sv.id = x.service_id AND sv.shop_id = x.shop_id
       WHERE c.id = ANY (v_fichas) AND x.created_at >= private.brizu_ficha_corte(c.id, _user_id)),
    'alongamentos_de_unhas', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'tipo', x.extension_type, 'detalhes', x.metadata,
               'aplicado_em', x.applied_at, 'registrado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.nail_extension_records AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas) AND x.created_at >= private.brizu_ficha_corte(c.id, _user_id)),
    'historico_quimico', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'categoria', x.category, 'produto', x.product_name, 'observacoes', x.notes,
               'feito_em', x.performed_at, 'registrado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.chemical_history AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas) AND x.created_at >= private.brizu_ficha_corte(c.id, _user_id)),
    'formulas_de_cor', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'nome', x.name, 'componentes', x.components, 'versao', x.version,
               'observacoes', x.notes, 'criada_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.color_formulas AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas) AND x.created_at >= private.brizu_ficha_corte(c.id, _user_id)),
    'procedimentos', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id, 'agendamento_id', x.appointment_id,
               'servico', sv.name, 'profissional', pr.name, 'sessao', x.session_number,
               'detalhes', x.metadata, 'observacoes', x.notes,
               'feito_em', x.performed_at, 'registrado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.procedure_records AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
        LEFT JOIN public.services AS sv ON sv.id = x.service_id AND sv.shop_id = x.shop_id
        LEFT JOIN public.professionals AS pr ON pr.id = x.professional_id AND pr.shop_id = x.shop_id
       WHERE c.id = ANY (v_fichas) AND x.created_at >= private.brizu_ficha_corte(c.id, _user_id)))
    INTO v_fichas_tecnicas;

  -- fotos: o caminho só vai em "arquivo_interno" (a server fn troca por link
  -- assinado e o apaga) e só quando o arquivo está no bucket before-after
  -- na pasta <loja da foto>/<ficha da foto>/
  SELECT COALESCE(pg_catalog.jsonb_agg(f.foto ORDER BY f.em), '[]'::jsonb)
    INTO v_fotos
    FROM (
      SELECT x.created_at AS em, pg_catalog.jsonb_build_object(
               'origem', 'ficha',
               'loja', s.name, 'ficha_id', x.client_id, 'agendamento_id', x.appointment_id,
               'tipo', x.kind, 'legenda', x.caption,
               'tirada_em', x.taken_at, 'registrada_em', x.created_at,
               'arquivo', 'A loja registrou esta foto fora do Brizu: peça o arquivo à loja.') AS foto
        FROM public.client_photos AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas) AND x.created_at >= private.brizu_ficha_corte(c.id, _user_id)
      UNION ALL
      SELECT x.created_at, pg_catalog.jsonb_build_object(
               'origem', 'antes_e_depois',
               'loja', s.name, 'ficha_id', x.client_id, 'agendamento_id', x.appointment_id,
               'fase', x.phase, 'tipo_de_arquivo', x.mime_type, 'tamanho_bytes', x.size_bytes,
               'registrada_em', x.created_at,
               'arquivo_interno', CASE
                 WHEN x.storage_path IS NOT NULL
                  AND pg_catalog.split_part(x.storage_path, '/', 1) = x.shop_id::text
                  AND pg_catalog.split_part(x.storage_path, '/', 2) = x.client_id::text
                  AND pg_catalog.split_part(x.storage_path, '/', 3) <> ''
                  AND pg_catalog.strpos(x.storage_path, '..') = 0
                  AND pg_catalog.strpos(x.storage_path, '//') = 0
                  AND x.storage_path ~ '^[A-Za-z0-9._/-]+$'
                 THEN pg_catalog.jsonb_build_object('bucket', 'before-after', 'caminho', x.storage_path)
               END)
        FROM public.before_after_photos AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas) AND x.created_at >= private.brizu_ficha_corte(c.id, _user_id)
    ) AS f;

  -- conversas do WhatsApp: texto dos dois lados e a análise automática
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'ficha_id', w.client_id,
           'telefone', CASE WHEN private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz THEN w.phone END,
           'nome_do_contato', CASE WHEN private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz THEN w.contact_name END,
           'situacao', CASE WHEN private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz THEN w.status END,
           'iniciada_em', CASE WHEN private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz THEN w.created_at END,
           'ultima_mensagem_em', CASE WHEN private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz THEN w.last_message_at END,
           'encerrada_em', CASE WHEN private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz THEN w.closed_at END,
           'analise_automatica', CASE WHEN private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz THEN pg_catalog.jsonb_build_object(
             'pontuacao', w.ai_score,
             'temperatura', w.ai_temperature,
             'faixa', w.ai_tier,
             'resumo', w.ai_memory_summary,
             'analisada_em', w.ai_last_analyzed_at) END,
           'mensagens_no_total', (
             SELECT pg_catalog.count(*) FROM public.whatsapp_messages AS m
              WHERE m.conversation_id = w.id AND m.shop_id = w.shop_id
              AND m.created_at >= private.brizu_ficha_corte(c.id, _user_id)),
           'mensagens', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'em', u.created_at,
                      'de', CASE u.direction WHEN 'inbound' THEN 'voce' ELSE 'loja' END,
                      'texto', u.body,
                      'tipo_de_midia', u.media_type,
                      'situacao', u.status,
                      'entregue_em', u.delivered_at,
                      'lida_em', u.read_at) ORDER BY u.created_at, u.id), '[]'::jsonb)
               FROM (SELECT m.* FROM public.whatsapp_messages AS m
                      WHERE m.conversation_id = w.id AND m.shop_id = w.shop_id
                        AND m.created_at >= private.brizu_ficha_corte(c.id, _user_id)
                      ORDER BY m.created_at DESC, m.id DESC
                      LIMIT v_teto_de_mensagens) AS u))
           ORDER BY w.created_at), '[]'::jsonb)
    INTO v_conversas
    FROM public.whatsapp_conversations AS w
    JOIN public.clients AS c ON c.id = w.client_id AND c.shop_id = w.shop_id
    JOIN public.shops AS s ON s.id = w.shop_id
   WHERE c.id = ANY (v_fichas)
     AND (private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz OR EXISTS (
           SELECT 1 FROM public.whatsapp_messages AS m
            WHERE m.conversation_id = w.id AND m.shop_id = w.shop_id AND m.created_at >= private.brizu_ficha_corte(c.id, _user_id)));

  SELECT COALESCE(pg_catalog.sum(pg_catalog.jsonb_array_length(e->'mensagens')), 0)::integer
    INTO v_qtd_mensagens
    FROM pg_catalog.jsonb_array_elements(v_conversas) AS e;

  -- análises da Sofia (customer_id é o id da ficha, sem chave estrangeira)
  SELECT pg_catalog.jsonb_build_object(
    'perfis', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.customer_id,
               'tipo_de_cliente', x.customer_type, 'perfil_de_compra', x.sales_profile,
               'perfil_de_recomendacao', x.recommendation_profile,
               'participa_da_fidelidade', x.loyalty_member, 'candidato_a_vip', x.vip_candidate,
               'vip', x.vip, 'primeira_visita', x.first_visit, 'cliente_que_volta', x.returning_customer,
               'frequencia_de_agendamentos', x.appointment_frequency,
               'media_de_dias_entre_visitas', x.average_days_between_visits,
               'servico_preferido', sv.name, 'profissional_preferido', pr.name,
               'faixa_de_valor_estimada', x.estimated_ltv_band, 'confianca', x.confidence,
               'calculado_em', x.created_at, 'atualizado_em', x.updated_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.sofia_customer_profiles AS x
        JOIN public.clients AS c ON c.id = x.customer_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
        LEFT JOIN public.services AS sv ON sv.id = x.preferred_service_id AND sv.shop_id = x.shop_id
        LEFT JOIN public.professionals AS pr ON pr.id = x.preferred_professional_id AND pr.shop_id = x.shop_id
       WHERE c.id = ANY (v_fichas) AND private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz),
    'saude_do_relacionamento', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.customer_id,
               'pontuacao', x.relationship_score, 'faixa', x.relationship_band,
               'forca_da_fidelidade', x.loyalty_strength, 'engajamento', x.engagement_level,
               'recorrencia', x.recurrence_level, 'risco_de_inatividade', x.inactivity_risk,
               'risco_de_nao_voltar', x.churn_risk, 'prioridade_de_retorno', x.recovery_priority,
               'recomendacao', x.recommendation, 'confianca', x.confidence,
               'calculada_em', x.created_at, 'atualizada_em', x.updated_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.sofia_relationship_health AS x
        JOIN public.clients AS c ON c.id = x.customer_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas) AND private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz),
    'previsoes_de_retorno', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.customer_id,
               'data_prevista', x.predicted_return_date,
               'janela_inicio', x.return_window_start, 'janela_fim', x.return_window_end,
               'confianca', x.prediction_confidence, 'padrao', x.recurrence_pattern,
               'urgencia', x.urgency, 'atrasado', x.overdue, 'recomendacao', x.recommendation,
               'calculada_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.sofia_return_predictions AS x
        JOIN public.clients AS c ON c.id = x.customer_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas) AND private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz),
    'oportunidades', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.customer_id,
               'tipo', x.opportunity_type, 'prioridade', x.priority, 'pontuacao', x.score,
               'faixa', x.band, 'confianca', x.confidence, 'motivo', x.reason_code,
               'situacao', x.status, 'criada_em', x.created_at, 'atualizada_em', x.updated_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.sofia_opportunities AS x
        JOIN public.clients AS c ON c.id = x.customer_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas) AND private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz),
    'recomendacoes', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.customer_id,
               'acao', x.action_type, 'prioridade', x.priority, 'confianca', x.confidence,
               'pontuacao_do_relacionamento', x.relationship_score, 'risco_de_nao_voltar', x.churn_risk,
               'urgencia', x.urgency, 'motivo', x.recommendation_reason, 'quando', x.suggested_timing,
               'precisa_de_pessoa', x.requires_human, 'situacao', x.status,
               'expira_em', x.expires_at, 'criada_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.sofia_action_recommendations AS x
        JOIN public.clients AS c ON c.id = x.customer_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas) AND private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz),
    'retornos_recomendados', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id, 'agendamento_id', x.appointment_id,
               'para', x.recommended_for, 'motivo', x.reason, 'situacao', x.status,
               'criado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.recommended_returns AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas) AND x.created_at >= private.brizu_ficha_corte(c.id, _user_id)))
    INTO v_sofia;

  -- pedidos do titular às lojas (20261124002610): situação, prazo e resposta
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', p.loja_nome,
           'tipo', p.tipo,
           'situacao', p.status,
           'pedido_em', p.criado_em,
           'prazo_em', p.prazo_em,
           'respondido_em', p.respondido_em,
           'motivo_da_recusa', p.motivo_recusa) ORDER BY p.criado_em), '[]'::jsonb)
    INTO v_pedidos_lgpd
    FROM public.lgpd_pedidos_titular AS p
   WHERE p.user_id = _user_id;

  v_arquivo := pg_catalog.jsonb_build_object(
    'avisos', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name,
               'aviso', 'Há registros anteriores à ligação da sua conta. Peça ao estabelecimento, que confere quem você é.')
             ORDER BY s.name), '[]'::jsonb)
        FROM public.clients AS c
        JOIN public.shops AS s ON s.id = c.shop_id
       WHERE c.id = ANY (v_fichas) AND NOT (private.brizu_ficha_corte(c.id, _user_id) = '-infinity'::timestamptz)),
    'sobre', pg_catalog.jsonb_build_object(
      'formato', 'brizu-dados-do-titular',
      'versao', 2,
      'gerado_em', pg_catalog.now(),
      'o_que_e', 'Cópia dos dados pessoais que o Brizu guarda sobre a sua conta (LGPD, art. 18). Datas em UTC (ISO 8601). Valores "_centavos" estão em centavos de real.',
      'aviso_dado_sensivel', 'As seções "anamnese", "fichas_tecnicas" e "fotos" podem ter dados de saúde e imagens suas. Guarde este arquivo com cuidado e não o envie a quem você não confia.',
      'secoes', pg_catalog.jsonb_build_object(
        'conta', 'Sua conta no Brizu: e-mail, telefone, datas de acesso, nome, idioma e preferências de aviso.',
        'fichas', 'Seu cadastro em cada loja (ficha), como a loja o mantém. Uma ficha por loja.',
        'agendamentos', 'Agendamentos das suas fichas e os que você fez logado. "agendado_por_voce" = você marcou na ficha de outra pessoa: só os fatos do horário aparecem, nada da ficha dela. "atendido" = o nome de quem foi atendido, quando o horário de uma ficha sua foi marcado para outra pessoa; "atendido_confirmacao_em" e "atendido_confirmacao_versao" = quando foi confirmado que se podia agendar para essa pessoa, e a versão do texto.',
        'pessoas_atendidas', 'Outras pessoas que você agenda pelas suas fichas: só o nome ou apelido que você ou a loja informou.',
        'consentimentos', 'Autorizações e recusas registradas (tipo, documento, versão e datas), de onde veio cada decisão (origem: app, link, equipe ou whatsapp; vazio nos registros mais antigos) e, no aceite feito por você, o texto exato que você viu (texto_aceito).',
        'avaliacoes_nps', 'Suas notas e comentários nas pesquisas de satisfação.',
        'avaliacoes_das_lojas', 'Avaliações públicas que você escreveu.',
        'pagamentos', 'Pagamentos ligados às suas fichas: valores, forma, situação e datas.',
        'pacotes', 'Pacotes de sessões comprados.',
        'assinaturas', 'Planos de assinatura com as lojas.',
        'fidelidade', 'Movimentos de pontos e cashback.',
        'fila_de_espera', 'Pedidos de encaixe na fila de espera.',
        'canais', 'Onde você recebe avisos, o que você escolheu receber (lembretes por WhatsApp, aviso no navegador e e-mail) e suas chaves de acesso (sem credenciais).',
        'equipe', 'Seus vínculos como dona ou equipe de uma loja (sem dados de clientes da loja).',
        'pedidos_de_exclusao', 'Pedidos de exclusão da conta.',
        'anamnese', 'Respostas da sua ficha de saúde e estética, como cada loja registrou.',
        'fichas_tecnicas', 'Perfis, mapeamentos e atendimentos de cabelo, cílios, sobrancelha e unhas, alongamentos, histórico químico, fórmulas de cor e registros de procedimento, com as observações da loja sobre cada um.',
        'fotos', 'Fotos registradas pelas lojas. As de antes e depois guardadas no Brizu vêm com um link para baixar o arquivo, que vale por 24 horas a partir de "gerado_em"; depois disso, gere um arquivo novo.',
        'conversas_whatsapp', 'Suas conversas de WhatsApp com cada loja, com o texto das mensagens dos dois lados ("de": "voce" ou "loja"). Cada conversa traz as 2.000 mensagens mais recentes e o total ("mensagens_no_total"); para as mais antigas, peça à loja. As respostas automáticas da assistente Sofia aparecem como mensagens da loja. "analise_automatica" é a avaliação que o sistema faz da conversa para a loja.',
        'analises_da_sofia', 'O que a assistente Sofia calculou sobre você para a loja: perfil, saúde do relacionamento, previsões de retorno, oportunidades, recomendações e retornos recomendados.',
        'pedidos_lgpd', 'Pedidos que você fez a uma loja para apagar seus dados nela: situação, prazo de resposta e, se a loja recusou, o motivo.'),
      'pontuacao_de_confiabilidade', 'Número calculado automaticamente a partir de comparecimentos, cancelamentos e faltas na loja. Pode influenciar regras de agendamento da loja (por exemplo, exigir sinal). Você pode pedir revisão à loja (LGPD, art. 20).',
      'analises_automaticas', 'A "analise_automatica" das conversas e as "analises_da_sofia" são calculadas por sistema, a partir dos seus agendamentos e conversas, para ajudar a loja a lembrar você de voltar e a priorizar o atendimento. Não decidem sozinhas se você pode agendar. Você pode pedir à loja que explique ou revise qualquer uma (LGPD, art. 20).',
      'nao_incluido', pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('categoria', 'Notas internas da loja',
          'motivo', 'Anotações que a equipe faz para uso interno (na ficha, no agendamento, no consentimento, na fila de espera e na fidelidade), os motivos de cancelamento escritos pela loja e as etiquetas, o responsável, a prioridade e o setor das conversas.'),
        pg_catalog.jsonb_build_object('categoria', 'Dados de outras pessoas',
          'motivo', 'Fichas de terceiros, inclusive a de quem você agendou (de quem você agenda pela sua ficha sai só o nome ou apelido informado, em pessoas_atendidas), e quem da equipe fez cada registro.'),
        pg_catalog.jsonb_build_object('categoria', 'Credenciais e identificadores técnicos',
          'motivo', 'Chaves de aviso (push), tokens de aparelho, links de saída dos e-mails, chaves de acesso, códigos de check-in e identificadores do provedor de pagamento e do WhatsApp: são segredos de entrega e cobrança, não dados sobre você.'),
        pg_catalog.jsonb_build_object('categoria', 'Arquivos de mídia das conversas',
          'motivo', 'Fotos, áudios e documentos trocados no WhatsApp. O arquivo recebido fica com o WhatsApp, cifrado e por pouco tempo; o enviado pela loja fica guardado por tempo limitado (de 14 a 90 dias, conforme o tipo). O tipo de cada mídia aparece na mensagem.',
          'como_pedir', 'Peça à loja, pelos contatos em "lojas".'),
        pg_catalog.jsonb_build_object('categoria', 'Arquivos das fotos que não estão no Brizu',
          'motivo', 'Fotos da ficha registradas pela loja e fotos de antes e depois cujo arquivo não está guardado na sua pasta, dentro da pasta da loja no Brizu: o registro aparece em "fotos", sem link.',
          'como_pedir', 'Peça à loja, pelos contatos em "lojas".'),
        pg_catalog.jsonb_build_object('categoria', 'Ações operacionais da assistente',
          'motivo', 'Tarefas que a Sofia executa no painel da loja (por exemplo, rascunhos e lembretes da equipe). O que ela calcula sobre você está em "analises_da_sofia" e o que ela respondeu está em "conversas_whatsapp".')),
      'lojas', v_lojas),
    'conta', v_conta,
    'fichas', v_fichas_json,
    'agendamentos', v_agendamentos,
    'pessoas_atendidas', v_atendidos,
    'consentimentos', v_consentimentos,
    'avaliacoes_nps', v_nps,
    'avaliacoes_das_lojas', v_avaliacoes,
    'pagamentos', v_pagamentos,
    'pacotes', v_pacotes,
    'assinaturas', v_assinaturas,
    'fidelidade', v_fidelidade,
    'fila_de_espera', v_fila,
    'canais', v_canais,
    'equipe', v_equipe,
    'pedidos_de_exclusao', v_exclusao,
    'anamnese', v_anamnese,
    'fichas_tecnicas', v_fichas_tecnicas,
    'fotos', v_fotos,
    'conversas_whatsapp', v_conversas,
    'analises_da_sofia', v_sofia,
    'pedidos_lgpd', v_pedidos_lgpd);

  -- registro do pedido: tamanho e contagens, nunca o conteúdo
  INSERT INTO public.platform_audit_log
    (action, actor_id, actor_email, target_user_id, metadata, ip_address, user_agent)
  VALUES (
    'lgpd.exportacao_dados', _user_id, v_email, _user_id,
    pg_catalog.jsonb_build_object(
      'versao', 2,
      'bytes', pg_catalog.octet_length(v_arquivo::text),
      'contagens', pg_catalog.jsonb_build_object(
        'fichas', pg_catalog.jsonb_array_length(v_fichas_json),
        'agendamentos', pg_catalog.jsonb_array_length(v_agendamentos),
        'pessoas_atendidas', pg_catalog.jsonb_array_length(v_atendidos),
        'consentimentos', pg_catalog.jsonb_array_length(v_consentimentos),
        'avaliacoes_nps', pg_catalog.jsonb_array_length(v_nps),
        'avaliacoes_das_lojas', pg_catalog.jsonb_array_length(v_avaliacoes),
        'pagamentos', pg_catalog.jsonb_array_length(v_pagamentos),
        'pacotes', pg_catalog.jsonb_array_length(v_pacotes),
        'assinaturas', pg_catalog.jsonb_array_length(v_assinaturas),
        'fidelidade', pg_catalog.jsonb_array_length(v_fidelidade),
        'fila_de_espera', pg_catalog.jsonb_array_length(v_fila),
        'anamnese', pg_catalog.jsonb_array_length(v_anamnese),
        'fotos', pg_catalog.jsonb_array_length(v_fotos),
        'conversas_whatsapp', pg_catalog.jsonb_array_length(v_conversas),
        'mensagens_whatsapp', v_qtd_mensagens,
        'pedidos_lgpd', pg_catalog.jsonb_array_length(v_pedidos_lgpd))),
    pg_catalog.left(_ip, 64),
    pg_catalog.left(_user_agent, 512));

  RETURN pg_catalog.jsonb_build_object('situacao', 'ok', 'arquivo', v_arquivo);
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
