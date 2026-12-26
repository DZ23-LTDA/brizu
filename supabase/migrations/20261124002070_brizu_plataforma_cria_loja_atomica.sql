-- Criação de loja pela plataforma atômica e idempotente (achado ALTO do Codex;
-- tarefa do orquestrador, 2026-12-07).
--
-- Antes: platformCreateShopWizard (src/lib/platform-ops.functions.ts)
-- convidava o dono por e-mail e depois gravava perfil, papel, loja, membro,
-- regra de falta, módulos e auditoria em passos soltos, ignorando quase todos
-- os erros. O resultado:
--   * uma falha no meio deixava a loja pela metade (sem membro, sem regras);
--   * repetir o envio criava OUTRA loja (slug com -1);
--   * o convite (efeito externo) saía antes de qualquer registro durável;
--   * o dono era procurado em listUsers(1000), que falha com mais de 1000 usuários.
--
-- Agora, em duas funções (só service_role), sob uma CHAVE DE IDEMPOTÊNCIA que
-- a tela gera por envio:
--   1. brizu_plataforma_iniciar_loja(chave, ator, dados): confere super_admin;
--      grava a INTENÇÃO (platform_shop_creations) antes de qualquer efeito
--      externo; a mesma chave com outros dados ou outro ator recusa
--      (idempotency_key_reused); criação já concluída devolve o resultado
--      gravado; procura o dono por e-mail em auth.users.
--   2. o servidor convida por e-mail (efeito externo) quando não há dono, ou
--      REENVIA quando o dono é uma conta convidada que ainda não aceitou
--      (convite_pendente). Qualquer erro de envio para tudo, sem concluir: a
--      loja só nasce depois que o convite saiu. Dono só com prova de posse do
--      e-mail: e-mail confirmado, ou conta convidada SEM senha (invited_at é
--      carimbado por quem convida; conta de cadastro com senha própria não
--      passa). Conta de cadastro não confirmada com o e-mail:
--      conta_nao_verificada, sem convite.
--   3. brizu_plataforma_concluir_loja(chave, ator, dono): numa transação,
--      confere que o dono é o do e-mail da intenção, grava perfil (sem
--      sobrescrever nome/telefone existentes), papel owner, loja (slug único
--      sob a unicidade do banco), membro owner, regra de falta, módulos e
--      auditoria, e marca a intenção CONCLUIDA. Falha no meio: nada fica
--      gravado (a intenção continua PENDENTE e a nova tentativa refaz). Já
--      concluída: devolve a mesma loja (não duplica).
BEGIN;

CREATE TABLE IF NOT EXISTS public.platform_shop_creations (
  chave uuid PRIMARY KEY,
  -- quem pediu (super_admin); SET NULL: apagar a conta não trava (a chave
  -- dele deixa de casar e não é retomada por outro)
  criado_por uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  dados jsonb NOT NULL,
  dados_hash text NOT NULL,
  owner_email text NOT NULL,
  owner_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  shop_id uuid REFERENCES public.shops(id) ON DELETE SET NULL,
  slug text,
  status text NOT NULL DEFAULT 'PENDENTE' CHECK (status IN ('PENDENTE', 'CONCLUIDA')),
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  concluida_em timestamptz,
  -- concluída tem data; loja e dono podem ser apagados depois (SET NULL) sem
  -- travar a exclusão (auditoria 002070, rodada 1)
  CONSTRAINT platform_shop_creations_concluida_tem_data
    CHECK (status <> 'CONCLUIDA' OR concluida_em IS NOT NULL)
);

COMMENT ON TABLE public.platform_shop_creations IS
  'Intenção durável de cada criação de loja pela plataforma (chave de idempotência por envio). Escrita só pelas funções brizu_plataforma_iniciar_loja e brizu_plataforma_concluir_loja.';

ALTER TABLE public.platform_shop_creations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.platform_shop_creations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.platform_shop_creations TO service_role;

-- 1) intenção durável e dono por e-mail
CREATE OR REPLACE FUNCTION public.brizu_plataforma_iniciar_loja(
  _chave uuid,
  _ator uuid,
  _dados jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_hash text;
  v_email text;
  v_reg record;
  v_dono uuid;
  v_pendente boolean;
BEGIN
  IF _ator IS NULL OR NOT coalesce(public.is_super_admin(_ator), false) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _chave IS NULL OR _dados IS NULL OR jsonb_typeof(_dados) <> 'object' THEN
    RAISE EXCEPTION 'dados_invalidos' USING ERRCODE = '22023';
  END IF;
  v_email := lower(btrim(_dados ->> 'owner_email'));
  IF v_email IS NULL OR v_email = '' OR position('@' IN v_email) = 0 THEN
    RAISE EXCEPTION 'dados_invalidos' USING ERRCODE = '22023';
  END IF;
  -- o texto do jsonb é canônico (chaves ordenadas): mesmo pedido, mesmo hash
  v_hash := encode(extensions.digest(_dados::text, 'sha256'), 'hex');

  PERFORM pg_advisory_xact_lock(hashtextextended('plataforma-cria-loja:' || _chave::text, 0));
  SELECT * INTO v_reg FROM public.platform_shop_creations WHERE chave = _chave FOR UPDATE;
  IF FOUND THEN
    IF v_reg.dados_hash IS DISTINCT FROM v_hash OR v_reg.criado_por IS DISTINCT FROM _ator THEN
      RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE = 'P0001';
    END IF;
    IF v_reg.status = 'CONCLUIDA' THEN
      RETURN jsonb_build_object('ok', true, 'status', 'CONCLUIDA', 'shop_id', v_reg.shop_id,
        'slug', v_reg.slug, 'owner_id', v_reg.owner_id);
    END IF;
  ELSE
    INSERT INTO public.platform_shop_creations (chave, criado_por, dados, dados_hash, owner_email)
    VALUES (_chave, _ator, _dados, v_hash, v_email);
  END IF;

  -- o dono pelo e-mail: só conta viva com prova de posse do e-mail (e-mail
  -- confirmado, ou conta criada por CONVITE: quem aceita o convite é quem lê o
  -- e-mail e define a senha). Conta de cadastro NÃO confirmada com esse e-mail
  -- pode ser de outra pessoa (pré-cadastro para sequestrar a loja): não vira
  -- dono nem recebe convite (auditoria 002070, rodada 1)
  -- convidada SEM senha (rodada 2): invited_at é carimbado por quem envia o
  -- convite; uma conta de cadastro com senha própria que recebesse um convite
  -- não pode passar por convidada
  SELECT u.id, (u.email_confirmed_at IS NULL) INTO v_dono, v_pendente
    FROM auth.users AS u
   WHERE lower(u.email) = v_email AND u.deleted_at IS NULL
     AND (u.email_confirmed_at IS NOT NULL
          OR (u.invited_at IS NOT NULL AND coalesce(u.encrypted_password, '') = ''))
   ORDER BY u.created_at
   LIMIT 1;
  IF v_dono IS NULL AND EXISTS (
    SELECT 1 FROM auth.users AS u WHERE lower(u.email) = v_email AND u.deleted_at IS NULL
  ) THEN
    RETURN jsonb_build_object('ok', false, 'status', 'PENDENTE', 'error', 'conta_nao_verificada');
  END IF;
  UPDATE public.platform_shop_creations
     SET owner_id = v_dono, atualizado_em = now()
   WHERE chave = _chave AND owner_id IS DISTINCT FROM v_dono;

  -- convite_pendente: a conta é convidada e ainda não aceitou; o servidor
  -- (re)envia o convite ANTES de concluir, e não conclui se o envio falhar
  -- (auditoria 002070, rodada 2)
  RETURN jsonb_build_object('ok', true, 'status', 'PENDENTE', 'owner_id', v_dono,
    'convite_pendente', coalesce(v_pendente, false));
END;
$fn$;

COMMENT ON FUNCTION public.brizu_plataforma_iniciar_loja(uuid, uuid, jsonb) IS
  'Grava (ou retoma) a intenção de criar loja pela plataforma sob a chave de idempotência, antes de qualquer efeito externo; confere super_admin; devolve o dono achado por e-mail ou o resultado já concluído. Só service_role.';

REVOKE ALL ON FUNCTION public.brizu_plataforma_iniciar_loja(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_plataforma_iniciar_loja(uuid, uuid, jsonb) TO service_role;

-- 2) as escritas no banco numa transação
CREATE OR REPLACE FUNCTION public.brizu_plataforma_concluir_loja(
  _chave uuid,
  _ator uuid,
  _dono uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_reg record;
  d jsonb;
  v_base text;
  v_slug text;
  v_shop uuid;
  v_tentativa integer;
  v_trial integer;
  v_flag text;
  v_restricao text;
BEGIN
  IF _ator IS NULL OR NOT coalesce(public.is_super_admin(_ator), false) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('plataforma-cria-loja:' || _chave::text, 0));
  SELECT * INTO v_reg FROM public.platform_shop_creations WHERE chave = _chave FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'creation_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF v_reg.criado_por IS DISTINCT FROM _ator THEN
    RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE = 'P0001';
  END IF;
  -- já concluída: a mesma loja, sem duplicar
  IF v_reg.status = 'CONCLUIDA' THEN
    RETURN jsonb_build_object('ok', true, 'shop_id', v_reg.shop_id, 'slug', v_reg.slug,
      'owner_id', v_reg.owner_id, 'repetida', true);
  END IF;
  -- o dono tem de ser a conta viva do e-mail da intenção, com prova de posse
  -- (e-mail confirmado ou conta criada por convite), como no início
  IF _dono IS NULL OR NOT EXISTS (
    SELECT 1 FROM auth.users AS u
     WHERE u.id = _dono AND u.deleted_at IS NULL AND lower(u.email) = v_reg.owner_email
       AND (u.email_confirmed_at IS NOT NULL
            OR (u.invited_at IS NOT NULL AND coalesce(u.encrypted_password, '') = ''))
  ) THEN
    RAISE EXCEPTION 'dono_invalido' USING ERRCODE = '22023';
  END IF;

  d := v_reg.dados;
  v_trial := coalesce((d ->> 'trial_days')::integer, 0);
  IF v_trial < 0 OR v_trial > 90 THEN
    RAISE EXCEPTION 'dados_invalidos' USING ERRCODE = '22023';
  END IF;

  -- perfil: cria; o nome e o telefone de quem já tem perfil não são trocados
  INSERT INTO public.profiles (id, full_name, phone)
  VALUES (_dono, nullif(btrim(d ->> 'owner_name'), ''), nullif(btrim(d ->> 'owner_phone'), ''))
  ON CONFLICT (id) DO UPDATE
     SET full_name = coalesce(nullif(btrim(profiles.full_name), ''), EXCLUDED.full_name),
         phone = coalesce(nullif(btrim(profiles.phone), ''), EXCLUDED.phone);

  INSERT INTO public.user_roles (user_id, role) VALUES (_dono, 'owner'::public.app_role)
  ON CONFLICT DO NOTHING;

  -- slug único sob a unicidade do banco (shops_vertical_slug_key)
  -- base com folga para o sufixo (-50)
  v_base := nullif(rtrim(left(regexp_replace(lower(coalesce(d ->> 'slug_base', '')), '[^a-z0-9-]+', '', 'g'), 46), '-'), '');
  IF v_base IS NULL THEN
    v_base := 'loja-' || left(replace(_chave::text, '-', ''), 8);
  END IF;
  FOR v_tentativa IN 0..50 LOOP
    v_slug := CASE WHEN v_tentativa = 0 THEN v_base ELSE v_base || '-' || v_tentativa END;
    BEGIN
    INSERT INTO public.shops (
      owner_id, name, slug, cnpj, city, state, zip, address, email, phone,
      plan, plan_cycle, plan_status, trial_ends_at, marketplace_visible
    ) VALUES (
      _dono,
      btrim(d ->> 'name'),
      v_slug,
      nullif(d ->> 'cnpj', ''),
      nullif(d ->> 'city', ''),
      nullif(d ->> 'state', ''),
      nullif(d ->> 'zip', ''),
      nullif(d ->> 'address', ''),
      v_reg.owner_email,
      nullif(d ->> 'owner_phone', ''),
      d ->> 'plan',
      d ->> 'plan_cycle',
      CASE WHEN v_trial > 0 THEN 'trialing' ELSE 'active' END,
      CASE WHEN v_trial > 0 THEN now() + make_interval(days => v_trial) END,
      true
    )
    ON CONFLICT ((CASE WHEN business_type = 'barbearia' THEN 'BARBER' ELSE 'BEAUTY' END), slug)
      WHERE slug IS NOT NULL DO NOTHING
    RETURNING id INTO v_shop;
    EXCEPTION WHEN check_violation THEN
      -- slug reservado (admin, app, ...): tenta o próximo candidato; qualquer
      -- outra restrição sobe
      GET STACKED DIAGNOSTICS v_restricao = CONSTRAINT_NAME;
      IF v_restricao IS DISTINCT FROM 'shops_slug_nao_reservado' THEN
        RAISE;
      END IF;
      v_shop := NULL;
    END;
    EXIT WHEN v_shop IS NOT NULL;
  END LOOP;
  IF v_shop IS NULL THEN
    RAISE EXCEPTION 'slug_unavailable' USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_shop, _dono, 'owner')
  ON CONFLICT (shop_id, user_id) DO NOTHING;
  INSERT INTO public.no_show_rules (shop_id) VALUES (v_shop);
  FOR v_flag IN SELECT DISTINCT f FROM jsonb_array_elements_text(coalesce(d -> 'flags', '[]'::jsonb)) AS t(f) LOOP
    INSERT INTO public.feature_flags (shop_id, flag_key, enabled) VALUES (v_shop, v_flag, true)
    ON CONFLICT (shop_id, flag_key) DO NOTHING;
  END LOOP;

  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
  VALUES ('shop.create_wizard', _ator, _dono, v_shop,
    jsonb_build_object('plan', d ->> 'plan', 'cycle', d ->> 'plan_cycle', 'trial_days', v_trial,
      'flags', coalesce(d -> 'flags', '[]'::jsonb), 'chave', _chave));

  UPDATE public.platform_shop_creations
     SET status = 'CONCLUIDA', owner_id = _dono, shop_id = v_shop, slug = v_slug,
         concluida_em = now(), atualizado_em = now()
   WHERE chave = _chave;

  RETURN jsonb_build_object('ok', true, 'shop_id', v_shop, 'slug', v_slug, 'owner_id', _dono,
    'repetida', false);
END;
$fn$;

COMMENT ON FUNCTION public.brizu_plataforma_concluir_loja(uuid, uuid, uuid) IS
  'Grava numa transação a loja criada pela plataforma (perfil, papel, loja, membro, regra de falta, módulos, auditoria) e marca a intenção CONCLUIDA; repetida devolve a mesma loja. Confere super_admin e que o dono é a conta do e-mail da intenção. Só service_role.';

REVOKE ALL ON FUNCTION public.brizu_plataforma_concluir_loja(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_plataforma_concluir_loja(uuid, uuid, uuid) TO service_role;

COMMIT;
