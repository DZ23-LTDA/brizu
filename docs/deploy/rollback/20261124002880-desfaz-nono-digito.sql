-- Desfaz a 20261124002880 (nono dígito, R49). Devolve a regra antiga, os
-- telefones e as provas como estavam e recria o índice.
--
-- SÓ ATÉ 30 DIAS depois do deploy: a 20261124003382 apaga a cópia do telefone antigo
-- (LGPD). Depois disso este rollback devolve a regra, mas NÃO o telefone: ficha e prova
-- ficam com o número de hoje. Com a 3382 aplicada, desfaça-a antes desta.
--
-- DEPOIS, para o próximo push não reaplicar enquanto o arquivo estiver no
-- repositório (sempre com a versão escrita):
--   supabase migration repair --status applied 20261124002880
BEGIN;
SET LOCAL lock_timeout = '15s';

LOCK TABLE public.clients IN SHARE ROW EXCLUSIVE MODE;
DROP INDEX IF EXISTS public.clients_shop_fone_nacional_uniq;

CREATE OR REPLACE FUNCTION private.brizu_cadastro_fone_nacional(_fone text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $$
  SELECT nullif(CASE WHEN d ~ '^55[0-9]{10,11}$' THEN substr(d, 3) ELSE d END, '')
    FROM (SELECT regexp_replace(coalesce(_fone, ''), '[^0-9]', '', 'g') AS d) AS t
$$;

CREATE OR REPLACE FUNCTION private.brizu_fone_nacional_valido(_fone text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $$
  -- DDD sem zero; celular 9 + 8 dígitos; fixo 2 a 8 + 7 dígitos. "+" com DDI
  -- que não é o 55 é estrangeiro (ex.: "+7 999 123 4567"), nunca DDD 79: fora
  -- do padrão, mesmo que os dígitos tenham a forma de um número do Brasil
  -- (achado ALTO do Codex, rodada 2; decisão do orquestrador, 2026-12-10)
  SELECT coalesce(private.brizu_cadastro_fone_nacional(_fone)
                    ~ '^[1-9]{2}(9[0-9]{8}|[2-8][0-9]{7})$', false)
     AND NOT (btrim(coalesce(_fone, '')) LIKE '+%'
              AND regexp_replace(_fone, '[^0-9]', '', 'g') !~ '^55')
$$;

CREATE OR REPLACE FUNCTION private.brizu_cadastro_ligar_canal(_user_id uuid, _canal text, _ate timestamptz DEFAULT NULL)
RETURNS TABLE(ligados integer, lojas_ambiguas integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _email text;
  _fone text;
  _n integer;
  _amb integer;
BEGIN
  IF _canal IS NULL OR _canal NOT IN ('email', 'phone') THEN
    RAISE EXCEPTION 'canal de ligação inválido: %', _canal USING ERRCODE = '22023';
  END IF;
  -- a mesma trava consultiva de public.link_clients_to_auth_user; o valor do
  -- canal é lido DEPOIS dela (uma troca concorrente já terminou)
  PERFORM pg_advisory_xact_lock(hashtextextended('dz23-client-link:' || _user_id::text, 0));
  SELECT CASE WHEN _canal = 'email' AND u.email_confirmed_at IS NOT NULL
              THEN nullif(lower(btrim(u.email)), '') END,
         CASE WHEN _canal = 'phone' AND u.phone_confirmed_at IS NOT NULL
              THEN private.brizu_cadastro_fone_da_conta(u.phone) END
    INTO _email, _fone
    FROM auth.users AS u
   -- conta de SSO corporativo nunca é alvo (a guarda de cada caminho repete)
   WHERE u.id = _user_id AND u.is_sso_user IS NOT TRUE;
  IF _email IS NULL AND _fone IS NULL THEN
    RETURN QUERY SELECT 0, 0; RETURN;
  END IF;

  SELECT count(*) INTO _amb FROM (
    SELECT c.shop_id
      FROM public.clients AS c
     WHERE c.auth_user_id IS NULL
       AND (c.user_id IS NULL OR c.user_id = _user_id)
       -- o corte pelo carimbo do banco (o created_at da ficha é de quem a cria)
       AND (_ate IS NULL OR EXISTS (SELECT 1 FROM private.brizu_ficha_criada AS f
                                     WHERE f.client_id = c.id AND f.criado_em <= _ate))
       AND ((_email IS NOT NULL AND lower(btrim(c.email)) = _email)
         OR (_fone IS NOT NULL AND private.brizu_cadastro_fone_nacional(c.phone) = _fone))
       AND NOT EXISTS (
         SELECT 1 FROM public.clients AS ja
          WHERE ja.shop_id = c.shop_id AND ja.auth_user_id = _user_id)
       -- identidade em conflito: um canal da ficha pertence a OUTRA conta
       -- confirmada (com ou sem senha, inclusive SSO); essa ficha não liga por aqui
       AND NOT EXISTS (
         SELECT 1 FROM auth.users AS o
          WHERE o.id <> _user_id AND o.deleted_at IS NULL
            AND ((private.brizu_cadastro_fone_nacional(c.phone) IS NOT NULL
                  AND o.phone = '55' || private.brizu_cadastro_fone_nacional(c.phone)
                  AND o.phone_confirmed_at IS NOT NULL)
              OR (nullif(lower(btrim(c.email)), '') IS NOT NULL
                  AND o.email = lower(btrim(c.email))
                  AND o.email_confirmed_at IS NOT NULL)))
     GROUP BY c.shop_id
    HAVING count(*) > 1
  ) AS ambiguas;
  WITH candidatos AS (
    SELECT c.id, count(*) OVER (PARTITION BY c.shop_id) AS na_loja
      FROM public.clients AS c
     WHERE c.auth_user_id IS NULL
       AND (c.user_id IS NULL OR c.user_id = _user_id)
       AND (_ate IS NULL OR EXISTS (SELECT 1 FROM private.brizu_ficha_criada AS f
                                     WHERE f.client_id = c.id AND f.criado_em <= _ate))
       AND ((_email IS NOT NULL AND lower(btrim(c.email)) = _email)
         OR (_fone IS NOT NULL AND private.brizu_cadastro_fone_nacional(c.phone) = _fone))
       AND NOT EXISTS (
         SELECT 1 FROM public.clients AS ja
          WHERE ja.shop_id = c.shop_id AND ja.auth_user_id = _user_id)
       -- identidade em conflito: um canal da ficha pertence a OUTRA conta
       -- confirmada (com ou sem senha); essa ficha não liga por aqui
       AND NOT EXISTS (
         SELECT 1 FROM auth.users AS o
          WHERE o.id <> _user_id AND o.deleted_at IS NULL
            AND ((private.brizu_cadastro_fone_nacional(c.phone) IS NOT NULL
                  AND o.phone = '55' || private.brizu_cadastro_fone_nacional(c.phone)
                  AND o.phone_confirmed_at IS NOT NULL)
              OR (nullif(lower(btrim(c.email)), '') IS NOT NULL
                  AND o.email = lower(btrim(c.email))
                  AND o.email_confirmed_at IS NOT NULL)))
  )
  UPDATE public.clients AS c
     SET auth_user_id = _user_id, updated_at = now()
    FROM candidatos AS k
   WHERE k.id = c.id AND k.na_loja = 1
     -- ficha parada não liga sozinha a prova por WhatsApp (20261124002870)
     AND (_fone IS NULL OR private.brizu_ficha_liga_sozinha(c.id, _user_id))
     AND c.auth_user_id IS NULL
     AND (c.user_id IS NULL OR c.user_id = _user_id);
  GET DIAGNOSTICS _n = ROW_COUNT;
  RETURN QUERY SELECT _n, _amb;
END;
$$;

CREATE OR REPLACE FUNCTION private.brizu_cadastro_ficha_liga_conta()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _lt text;
  _email text;
  _fone text;
  _uid uuid;
  _uid_email uuid;
  _uid_fone uuid;
  _canal text;
  _n integer;
  _sessao uuid;
  _passo integer;
BEGIN
  IF NEW.auth_user_id IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.email IS NOT DISTINCT FROM OLD.email
     AND NEW.phone IS NOT DISTINCT FROM OLD.phone THEN
    RETURN NEW;
  END IF;
  _lt := current_setting('lock_timeout');
  PERFORM set_config('lock_timeout', '3s', true);
  BEGIN
    -- decisão B do orquestrador: só liga quando quem grava a ficha é o próprio
    -- titular, logado (auth.uid() = a conta achada)
    _sessao := auth.uid();
    IF _sessao IS NULL THEN
      PERFORM set_config('lock_timeout', _lt, true);
      RETURN NEW;
    END IF;
    _email := nullif(lower(btrim(NEW.email)), '');
    _fone := private.brizu_cadastro_fone_nacional(NEW.phone);
    -- os DOIS canais por igualdade nos índices únicos de auth.users; só conta
    -- com evidência de posse do valor atual (prova de envio gravada ou, no
    -- e-mail, OAuth da lista sem senha)
    IF _email IS NOT NULL THEN
      SELECT u.id INTO _uid_email
        FROM auth.users AS u
       WHERE u.email = _email AND u.is_sso_user = false
         AND u.email_confirmed_at IS NOT NULL
         AND ((private.brizu_cadastro_oauth_confiavel(u.raw_app_meta_data)
               AND coalesce(u.encrypted_password, '') = '')
              OR private.brizu_cadastro_tem_prova(u.id, 'email', _email))
         AND u.deleted_at IS NULL AND NOT coalesce(u.is_anonymous, false);
    END IF;
    IF _fone IS NOT NULL THEN
      SELECT count(*), min(u.id::text)::uuid INTO _n, _uid_fone
        FROM auth.users AS u
       WHERE u.phone = '55' || _fone
         AND u.phone_confirmed_at IS NOT NULL AND u.is_sso_user IS NOT TRUE
         AND private.brizu_cadastro_tem_prova(u.id, 'phone', _fone)
         AND u.deleted_at IS NULL AND NOT coalesce(u.is_anonymous, false);
      IF _n <> 1 THEN _uid_fone := NULL; END IF;
    END IF;
    IF _uid_email IS NOT NULL THEN
      _uid := _uid_email; _canal := 'email';
    ELSIF _uid_fone IS NOT NULL THEN
      _uid := _uid_fone; _canal := 'phone';
    END IF;
    -- identidade em conflito: um canal da ficha pertence a OUTRA conta
    -- confirmada, com ou sem senha, inclusive de SSO corporativo. Não liga
    -- ninguém; fica para a conciliação manual.
    IF _uid IS NOT NULL AND EXISTS (
         SELECT 1 FROM auth.users AS o
          WHERE o.id <> _uid AND o.deleted_at IS NULL
            AND ((_email IS NOT NULL AND o.email = _email
                  AND o.email_confirmed_at IS NOT NULL)
              OR (_fone IS NOT NULL AND o.phone = '55' || _fone
                  AND o.phone_confirmed_at IS NOT NULL))) THEN
      RAISE WARNING 'brizu_cadastro: ficha % tem e-mail e telefone de contas diferentes; não ligada', NEW.id;
      _uid := NULL;
    END IF;
    -- a conta achada tem de ser a da sessão
    IF _uid IS DISTINCT FROM _sessao THEN
      _uid := NULL;
    END IF;
    IF _uid IS NOT NULL
       AND private.brizu_cadastro_ficha_decidir(NEW.shop_id, NEW.id, NEW.user_id, _uid, _canal, _email, _fone) = 'liga' THEN
      NEW.auth_user_id := _uid;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    _passo := CASE WHEN SQLSTATE IN ('55P03', '40001', '40P01') THEN 0 ELSE 1 END;
    IF _uid IS NOT NULL THEN
      BEGIN
        INSERT INTO private.brizu_cadastro_ligacao_pendente AS p (user_id, canal, tentativas, ultimo_erro, valor)
        VALUES (_uid, _canal, _passo, SQLSTATE || ': ' || left(SQLERRM, 200),
                CASE WHEN _canal = 'email' THEN _email ELSE _fone END)
        ON CONFLICT (user_id, canal) DO UPDATE
          SET tentativas = least(p.tentativas + _passo, 50), ultimo_erro = EXCLUDED.ultimo_erro, atualizado_em = now(),
              valor = coalesce(p.valor, EXCLUDED.valor),
              desistiu_em = coalesce(p.desistiu_em, CASE WHEN p.tentativas + _passo >= 50 THEN now() END);
      EXCEPTION WHEN OTHERS THEN
        NULL;
      END;
    END IF;
    RAISE WARNING 'brizu_cadastro: ligação da ficha % à conta falhou (%); a ficha foi gravada', NEW.id, SQLSTATE;
  END;
  PERFORM set_config('lock_timeout', _lt, true);
  RETURN NEW;
END;
$$;

-- As conciliações "duplicada" abertas pela migração FICAM: são pares que de fato
-- têm o mesmo número com e sem o 9; a dona decide o que fazer com cada um.
COMMENT ON FUNCTION private.brizu_cadastro_fone_nacional(text) IS
  'Brizu: telefone na forma nacional (só dígitos; tira o 55 quando sobram 10 ou 11). '
  'É a forma canônica da ficha (F23, 20261124002390) e a expressão do índice único '
  'clients_shop_fone_nacional_uniq: mudar o corpo exige REINDEX desse índice e a '
  'conferência de duplicatas antes (risco de deploy no PLANO-BRIZU).';
DROP TRIGGER IF EXISTS brizu_r49_apagar_copia ON public.clients;
DROP FUNCTION IF EXISTS private.brizu_r49_apagar_copia();
DROP FUNCTION IF EXISTS private.brizu_fone_na_conta(text);
DROP FUNCTION IF EXISTS private.brizu_r49_normalizar_fichas();

ALTER TABLE public.clients DISABLE TRIGGER USER;
-- só a ficha que ainda está como a migração deixou volta ao número antigo
UPDATE public.clients c
   SET phone = a.phone_antes,
       telefone_em_conciliacao = c.telefone_em_conciliacao AND NOT a.marcada_agora,
       updated_at = now()
  FROM private.brizu_r49_antes a
 CROSS JOIN LATERAL (
   -- o número de antes pode ter vindo com o 55: a canônica nova não tem
   SELECT CASE WHEN d ~ '^55[0-9]{10,11}$' THEN substr(d, 3) ELSE d END AS n
     FROM (SELECT regexp_replace(a.phone_antes, '[^0-9]', '', 'g') AS d) x
 ) AS antes
 WHERE a.client_id = c.id AND c.anonimizada_em IS NULL
   AND (SELECT CASE WHEN d ~ '^55[0-9]{10,11}$' THEN substr(d, 3) ELSE d END
          FROM (SELECT regexp_replace(c.phone, '[^0-9]', '', 'g') AS d) y) IN (
         antes.n, substr(antes.n, 1, 2) || '9' || substr(antes.n, 3));
ALTER TABLE public.clients ENABLE TRIGGER USER;

-- só volta a prova que ainda está como a migração deixou: o que mudou depois
-- (prova nova) não é sobrescrito
LOCK TABLE private.brizu_cadastro_prova_canal, private.brizu_cadastro_ligacao_pendente
  IN SHARE ROW EXCLUSIVE MODE;
UPDATE private.brizu_cadastro_prova_canal p SET valor = a.valor_antes
  FROM private.brizu_r49_provas_antes a
 WHERE a.tabela = 'prova' AND p.user_id = a.user_id AND p.canal = 'phone'
   AND p.valor = a.valor_depois;
UPDATE private.brizu_cadastro_ligacao_pendente p SET valor = a.valor_antes
  FROM private.brizu_r49_provas_antes a
 WHERE a.tabela = 'pendente' AND p.user_id = a.user_id AND p.canal = 'phone'
   AND p.valor = a.valor_depois;
DROP TABLE IF EXISTS private.brizu_r49_antes;
DROP TABLE IF EXISTS private.brizu_r49_provas_antes;

CREATE UNIQUE INDEX clients_shop_fone_nacional_uniq
  ON public.clients (shop_id, private.brizu_cadastro_fone_nacional(phone))
  WHERE NOT telefone_em_conciliacao;

DO $$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124002880';
  END IF;
END $$;

-- a cópia some, então sai da decisão de anonimização (corpo da 20261124002620)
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

NOTIFY pgrst, 'reload schema';
COMMIT;
