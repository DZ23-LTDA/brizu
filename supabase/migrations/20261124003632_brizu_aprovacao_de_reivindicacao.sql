-- O pedido de /reivindicar/<slug> era gravado e ninguém o lia: nenhum caminho gravava ownership_verified_at, então o
-- pedido morria (e o convite do pré-cadastro parava em ownership_verification_required). Agora a plataforma lista os
-- pendentes e decide.
--
-- A aprovação não repete a concessão de posse: grava a verificação, emite um convite interno e chama
-- redeem_pre_registration_claim, a mesma porta do convite (estabelecimento, vínculo de dona, serviços, teste grátis e
-- auditoria da equipe), tudo na mesma transação. O ramo é o que a SOLICITANTE escolheu no pedido; nunca é chutado.
-- A verificação só é gravada junto com a concessão: um convite antigo nas mãos de outra pessoa não se aproveita dela.
--
-- Ordem: banco antes do app. Rollback: docs/deploy/rollback/20261124003632-desfaz-aprovacao-de-reivindicacao.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '180s';

ALTER TABLE public.pre_registration_claim_requests ADD COLUMN ramos text[];
COMMENT ON COLUMN public.pre_registration_claim_requests.ramos IS
  'Ramos que a solicitante escolheu; o primeiro é o principal. Sem eles o pedido não é aprovado.';

CREATE FUNCTION public.brizu_plataforma_pedidos_de_reivindicacao(_ator uuid)
RETURNS TABLE(
  id uuid, pre_registration_id uuid, criado_em timestamptz, mensagem text, ramos text[],
  email text, email_confirmado boolean, nome text, slug text, cidade text, uf text, telefone text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF _ator IS NULL OR NOT COALESCE(public.has_role(_ator, 'super_admin'::public.app_role), false) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'so_super_admin';
  END IF;
  RETURN QUERY
    SELECT r.id, r.pre_registration_id, r.created_at, r.message, r.ramos,
           u.email::text, u.email_confirmed_at IS NOT NULL,
           p.name, p.slug, p.city, p.state, coalesce(p.phone_e164, p.phone)
      FROM public.pre_registration_claim_requests AS r
      JOIN public.pre_registered_businesses AS p ON p.id = r.pre_registration_id
      JOIN auth.users AS u ON u.id = r.requester_id
     WHERE r.status IN ('PENDING', 'IN_REVIEW', 'VERIFIED')
       -- o próprio pedido de quem olha é decidido por outra pessoa da plataforma
       AND r.requester_id <> _ator
     ORDER BY r.created_at, r.id
     LIMIT 100;
END;
$$;

-- Respostas: aprovado, recusado, ja_decidido, nao_existe, ja_reivindicado, indisponivel, conta_nao_confirmada, sem_ramo
-- ou o código do resgate (ex.: slug_conflict). Só 'aprovado' e 'recusado' gravam.
CREATE FUNCTION public.brizu_plataforma_decidir_reivindicacao(
  _ator uuid, _pedido uuid, _decisao text, _metodo text, _motivo text,
  _ator_email text DEFAULT NULL, _ip text DEFAULT NULL, _navegador text DEFAULT NULL)
RETURNS TABLE(resultado text, shop_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_pedido public.pre_registration_claim_requests%ROWTYPE;
  v_pre public.pre_registered_businesses%ROWTYPE;
  v_motivo text := nullif(pg_catalog.btrim(coalesce(_motivo, '')), '');
  v_hash text := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.gen_random_uuid()::text || pg_catalog.gen_random_uuid()::text, 'UTF8')), 'hex');
  v_resgate record;
  v_ramos text[];
BEGIN
  IF _ator IS NULL OR NOT COALESCE(public.has_role(_ator, 'super_admin'::public.app_role), false) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'so_super_admin';
  END IF;
  IF _decisao IS NULL OR _decisao NOT IN ('aprovar', 'recusar') OR v_motivo IS NULL
     OR pg_catalog.length(v_motivo) > 1000
     OR (_decisao = 'aprovar'
         AND (_metodo IS NULL OR _metodo NOT IN ('telefone_do_estabelecimento', 'documento', 'visita', 'outro'))) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'pedido_invalido';
  END IF;

  -- sem trava: a aprovação trava na ordem do resgate (convite, pré-cadastro, pedido) e confere de novo
  SELECT r.* INTO v_pedido FROM public.pre_registration_claim_requests AS r WHERE r.id = _pedido;
  IF v_pedido.id IS NULL THEN
    RETURN QUERY SELECT 'nao_existe'::text, NULL::uuid; RETURN;
  END IF;
  IF v_pedido.requester_id = _ator THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'pedido_proprio';
  END IF;
  IF v_pedido.status NOT IN ('PENDING', 'IN_REVIEW', 'VERIFIED') THEN
    RETURN QUERY SELECT 'ja_decidido'::text, NULL::uuid; RETURN;
  END IF;

  IF _decisao = 'recusar' THEN
    SELECT r.status INTO v_pedido.status FROM public.pre_registration_claim_requests AS r
     WHERE r.id = v_pedido.id FOR UPDATE;
    IF v_pedido.status NOT IN ('PENDING', 'IN_REVIEW', 'VERIFIED') THEN
      RETURN QUERY SELECT 'ja_decidido'::text, NULL::uuid; RETURN;
    END IF;
    UPDATE public.pre_registration_claim_requests
       SET status = 'REJECTED', reviewed_by = _ator, reviewed_at = pg_catalog.now()
     WHERE id = v_pedido.id;
    INSERT INTO public.pre_registration_events(pre_registration_id, event_type, actor_id, metadata)
    VALUES (v_pedido.pre_registration_id, 'CLAIM_REJECTED', _ator,
            pg_catalog.jsonb_build_object('request_id', v_pedido.id));
    INSERT INTO public.platform_audit_log
      (action, actor_id, actor_email, target_user_id, reason, metadata, ip_address, user_agent)
    VALUES ('catalog_claim.reject', _ator, _ator_email, v_pedido.requester_id, v_motivo,
            pg_catalog.jsonb_build_object('request_id', v_pedido.id, 'pre_registration_id', v_pedido.pre_registration_id),
            _ip, _navegador);
    RETURN QUERY SELECT 'recusado'::text, NULL::uuid; RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM auth.users AS conta
     WHERE conta.id = v_pedido.requester_id
       AND conta.deleted_at IS NULL
       AND (conta.banned_until IS NULL OR conta.banned_until <= pg_catalog.statement_timestamp())
       AND nullif(pg_catalog.btrim(conta.email), '') IS NOT NULL
       AND conta.email !~* '@dz23\.local$'
       AND conta.email_confirmed_at IS NOT NULL
  ) THEN
    RETURN QUERY SELECT 'conta_nao_confirmada'::text, NULL::uuid; RETURN;
  END IF;
  v_ramos := private.brizu_ramos_escolhidos(v_pedido.ramos);
  IF v_ramos IS NULL THEN
    RETURN QUERY SELECT 'sem_ramo'::text, NULL::uuid; RETURN;
  END IF;

  -- o convite antes do pré-cadastro: a mesma ordem de travas do resgate
  UPDATE public.pre_registration_claim_invites AS i SET status = 'REVOKED'
   WHERE i.pre_registration_id = v_pedido.pre_registration_id AND i.status = 'ACTIVE';
  SELECT p.* INTO v_pre FROM public.pre_registered_businesses AS p
   WHERE p.id = v_pedido.pre_registration_id FOR UPDATE;
  SELECT r.status, r.ramos INTO v_pedido.status, v_pedido.ramos
    FROM public.pre_registration_claim_requests AS r WHERE r.id = v_pedido.id FOR UPDATE;
  IF v_pedido.status NOT IN ('PENDING', 'IN_REVIEW', 'VERIFIED') THEN
    RAISE EXCEPTION USING ERRCODE = 'BZ630', MESSAGE = 'ja_decidido';
  END IF;
  v_ramos := private.brizu_ramos_escolhidos(v_pedido.ramos);
  IF v_ramos IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'BZ630', MESSAGE = 'sem_ramo';
  END IF;
  IF v_pre.claimed_shop_id IS NOT NULL OR v_pre.status IN ('CLAIMED', 'ONBOARDING', 'ACTIVE', 'PUBLISHED') THEN
    RAISE EXCEPTION USING ERRCODE = 'BZ630', MESSAGE = 'ja_reivindicado';
  END IF;
  -- o mesmo que se exige para aceitar o pedido, conferido de novo na hora de conceder
  IF v_pre.status IN ('INVALID', 'DUPLICATE', 'OPTED_OUT', 'SUSPENDED') OR v_pre.removal_requested_at IS NOT NULL
     OR v_pre.catalog_visible IS NOT TRUE OR v_pre.catalog_classification <> 'READY_FOR_CATALOG'
     OR v_pre.provenance_status <> 'APPROVED' THEN
    RAISE EXCEPTION USING ERRCODE = 'BZ630', MESSAGE = 'indisponivel';
  END IF;

  -- o perfil do catálogo ainda não passou pelo convite: os passos que o banco exige antes do resgate
  UPDATE public.pre_registered_businesses SET status = 'READY_FOR_INVITE'
   WHERE id = v_pre.id AND status IN ('IMPORTED', 'EXPIRED');
  UPDATE public.pre_registered_businesses SET status = 'INVITED'
   WHERE id = v_pre.id AND status = 'READY_FOR_INVITE';

  UPDATE public.pre_registered_businesses
     SET ownership_verified_at = pg_catalog.now(),ownership_verified_by = _ator,
         ownership_verification_method = _metodo
   WHERE id = v_pre.id;
  INSERT INTO public.pre_registration_claim_invites (pre_registration_id, token_hash, status, expires_at, created_by)
  VALUES (v_pre.id, v_hash, 'ACTIVE', pg_catalog.now() + interval '5 minutes', _ator);
  SELECT g.* INTO v_resgate
    FROM public.redeem_pre_registration_claim(v_hash, v_pedido.requester_id, v_ramos) AS g;
  IF v_resgate.ok IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE = 'BZ630', MESSAGE = coalesce(v_resgate.error, 'resgate_recusado');
  END IF;

  WITH rivais AS (
    UPDATE public.pre_registration_claim_requests AS r
       SET status = 'REJECTED', reviewed_by = _ator, reviewed_at = pg_catalog.now()
     WHERE r.pre_registration_id = v_pre.id AND r.status IN ('PENDING', 'IN_REVIEW', 'VERIFIED')
    RETURNING r.id
  )
  INSERT INTO public.pre_registration_events(pre_registration_id, event_type, actor_id, metadata)
  SELECT v_pre.id, 'CLAIM_REJECTED', _ator,
         pg_catalog.jsonb_build_object('request_id', rivais.id, 'motivo', 'outro_pedido_aprovado')
    FROM rivais;
  UPDATE public.pre_registration_claim_requests SET reviewed_by = _ator WHERE id = v_pedido.id;
  INSERT INTO public.platform_audit_log
    (action, actor_id, actor_email, target_user_id, target_shop_id, reason, metadata, ip_address, user_agent)
  VALUES ('catalog_claim.approve', _ator, _ator_email, v_pedido.requester_id, v_resgate.shop_id, v_motivo,
          pg_catalog.jsonb_build_object('request_id', v_pedido.id, 'pre_registration_id', v_pre.id, 'method', _metodo,
                                        'ramos', v_ramos),
          _ip, _navegador);
  RETURN QUERY SELECT 'aprovado'::text, v_resgate.shop_id;
EXCEPTION WHEN SQLSTATE 'BZ630' THEN
  -- o bloco inteiro volta: nem verificação, nem convite, nem revogação
  RETURN QUERY SELECT SQLERRM::text, NULL::uuid;
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_plataforma_pedidos_de_reivindicacao(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_plataforma_pedidos_de_reivindicacao(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_plataforma_decidir_reivindicacao(uuid, uuid, text, text, text, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_plataforma_decidir_reivindicacao(uuid, uuid, text, text, text, text, text, text)
  TO service_role;
COMMENT ON FUNCTION public.brizu_plataforma_decidir_reivindicacao(uuid, uuid, text, text, text, text, text, text) IS
  'Só o servidor, depois do segundo fator: aprova (concede a posse pelo resgate do pré-cadastro) ou recusa o pedido de reivindicação, com auditoria na mesma transação (20261124003632).';

COMMIT;

NOTIFY pgrst, 'reload schema';
