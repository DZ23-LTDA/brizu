-- =============================================================================
-- R49: o nono dígito do celular. Sem o 9, o mesmo número virava dois.
--
-- 1) a canônica insere o 9 (10 dígitos com o 3º de 6 a 9); fixo só 2 a 5.
--    Regra (R49, decisão do orquestrador): com 8 dígitos depois do DDD, começando em
-- 2 a 5 é fixo; começando em 6 a 9 é celular, e todo celular ganhou o 9 na
-- frente. O rádio (SME) foi absorvido pelo celular (SMP) e também ganhou o 9:
-- um número antigo DD7xxxxxxx é celular sem o 9, igual aos de 6, 8 e 9.
-- 2) fichas que mudam são regravadas; as que colidem não são fundidas;
-- 3) a prova do canal e a ligação pendente passam para a forma nova;
-- 4) a conta cujo telefone está sem o 9 continua sendo reconhecida;
-- 5) o índice único é recriado na mesma migração (R30).
--
-- O login por WhatsApp (wa_<telefone>) não muda.
-- Antes: passo 26 do pré-voo (só contagens).
-- Rollback: docs/deploy/rollback/20261124002880-desfaz-nono-digito.sql
-- =============================================================================
BEGIN;
SET LOCAL lock_timeout = '15s';

LOCK TABLE public.clients IN SHARE ROW EXCLUSIVE MODE;
-- o índice guarda valores da regra antiga: sai antes de a função mudar
DROP INDEX IF EXISTS public.clients_shop_fone_nacional_uniq;

CREATE OR REPLACE FUNCTION private.brizu_cadastro_fone_nacional(_fone text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $$
  -- tira o que não é dígito e o 55; celular antigo sem o nono dígito (10 dígitos,
  -- o 3º de 6 a 9) ganha o 9 (R49). Fixo começa em 2 a 5 e fica como está. O
  -- rádio (SME, prefixo 7) foi absorvido pelo celular (SMP) e também ganhou o 9.
  -- "+" de outro país fica como está
  SELECT nullif(CASE WHEN x ~ '^[1-9]{2}[6-9][0-9]{7}$' AND NOT estrangeiro
                     THEN substr(x, 1, 2) || '9' || substr(x, 3)
                     ELSE x END, '')
    FROM (SELECT CASE WHEN d ~ '^55[0-9]{10,11}$' THEN substr(d, 3) ELSE d END AS x,
                 btrim(coalesce(_fone, '')) LIKE '+%' AND d !~ '^55' AS estrangeiro
            FROM (SELECT regexp_replace(coalesce(_fone, ''), '[^0-9]', '', 'g') AS d) AS t) AS u
$$;
COMMENT ON FUNCTION private.brizu_cadastro_fone_nacional(text) IS
  'Forma canônica (DDD + número, com o nono dígito). clients_shop_fone_nacional_uniq depende deste corpo: mudar exige recriar o índice (R30).';

CREATE OR REPLACE FUNCTION private.brizu_fone_nacional_valido(_fone text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $$
  -- DDD sem zero; celular 9 + 8 dígitos; fixo 2 a 5 + 7 dígitos (R49). "+" com DDI
  -- que não é o 55 é estrangeiro (ex.: "+7 999 123 4567"), nunca DDD 79: fora
  -- do padrão, mesmo que os dígitos tenham a forma de um número do Brasil
  -- (achado ALTO do Codex, rodada 2; decisão do orquestrador, 2026-12-10)
  SELECT coalesce(private.brizu_cadastro_fone_nacional(_fone)
                    ~ '^[1-9]{2}(9[0-9]{8}|[2-5][0-9]{7})$', false)
     AND NOT (btrim(coalesce(_fone, '')) LIKE '+%'
              AND regexp_replace(_fone, '[^0-9]', '', 'g') !~ '^55')
$$;

-- como o telefone da conta pode estar guardado: com 55, com ou sem o 9
CREATE OR REPLACE FUNCTION private.brizu_fone_na_conta(_nacional text)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $$
  SELECT CASE
           WHEN _nacional IS NULL THEN ARRAY[]::text[]
           WHEN _nacional ~ '^[1-9]{2}9[6-9][0-9]{7}$'
             THEN ARRAY['55' || _nacional, '55' || substr(_nacional, 1, 2) || substr(_nacional, 4)]
           ELSE ARRAY['55' || _nacional]
         END
$$;
REVOKE ALL ON FUNCTION private.brizu_fone_na_conta(text) FROM PUBLIC, anon, authenticated, service_role;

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
                  AND o.phone = ANY (private.brizu_fone_na_conta(private.brizu_cadastro_fone_nacional(c.phone)))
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
                  AND o.phone = ANY (private.brizu_fone_na_conta(private.brizu_cadastro_fone_nacional(c.phone)))
                  AND o.phone_confirmed_at IS NOT NULL)
              OR (nullif(lower(btrim(c.email)), '') IS NOT NULL
                  AND o.email = lower(btrim(c.email))
                  AND o.email_confirmed_at IS NOT NULL)))
  )
  UPDATE public.clients AS c
     SET auth_user_id = _user_id, updated_at = now()
    FROM candidatos AS k
   WHERE k.id = c.id AND k.na_loja = 1
     -- ficha parada não liga sozinha a prova por WhatsApp (20261124002870);
     -- a 2880 recria esta função e mantém a regra (o ensaio da F23 pegou a perda)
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
       WHERE u.phone = ANY (private.brizu_fone_na_conta(_fone))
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
              OR (_fone IS NOT NULL AND o.phone = ANY (private.brizu_fone_na_conta(_fone))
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

-- o telefone de antes, para o rollback (dado de pessoa: só o dono lê)
CREATE TABLE IF NOT EXISTS private.brizu_r49_antes (
  client_id uuid PRIMARY KEY REFERENCES public.clients(id) ON DELETE CASCADE,
  phone_antes text NOT NULL,
  marcada_agora boolean NOT NULL DEFAULT false,
  gravado_em timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON private.brizu_r49_antes FROM PUBLIC, anon, authenticated, service_role;

-- Só as fichas que a regra nova muda: 10 dígitos com o 3º de 6 a 9. Duas fichas
-- da loja que passam a ser o mesmo número NÃO são fundidas: a titular (conta,
-- mais horários, mais antiga) fica; as outras vão para conciliação, como na F23.
-- Ficha anonimizada não entra. Função para a prova rodar o mesmo código.
CREATE OR REPLACE FUNCTION private.brizu_r49_normalizar_fichas()
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_grupos int := 0;
  v_marcadas int := 0;
  v_regravadas int := 0;
BEGIN
  LOCK TABLE public.clients IN SHARE ROW EXCLUSIVE MODE;
  ALTER TABLE public.clients DISABLE TRIGGER USER;
  BEGIN
    DROP TABLE IF EXISTS pg_temp.r49_fichas;
    CREATE TEMP TABLE r49_fichas ON COMMIT DROP AS
    WITH base AS (
      SELECT c.id, c.shop_id, c.phone, c.auth_user_id, c.user_id, c.created_at,
             c.telefone_em_conciliacao,
             private.brizu_cadastro_fone_nacional(c.phone) AS nac,
             CASE WHEN d ~ '^55[0-9]{10,11}$' THEN substr(d, 3) ELSE d END AS antiga,
             btrim(coalesce(c.phone, '')) LIKE '+%' AND d !~ '^55' AS estrangeira,
             (SELECT count(*) FROM public.appointments a WHERE a.client_id = c.id) AS agendamentos
        FROM public.clients c
       CROSS JOIN LATERAL (SELECT regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g') AS d) x
       WHERE c.anonimizada_em IS NULL
    ), marcadas AS (
      SELECT b.*, NOT b.estrangeira AND b.antiga ~ '^[1-9]{2}[6-9][0-9]{7}$' AS afetada
        FROM base b
    ), alvo AS (
      SELECT DISTINCT shop_id, nac FROM marcadas WHERE afetada
    )
    SELECT m.*,
           count(*) OVER (PARTITION BY m.shop_id, m.nac) AS n,
           row_number() OVER (
             PARTITION BY m.shop_id, m.nac
             ORDER BY m.telefone_em_conciliacao, (m.auth_user_id IS NULL), (m.user_id IS NULL),
                      m.agendamentos DESC, m.created_at, m.id) AS ordem
      FROM marcadas m
      JOIN alvo a ON a.shop_id = m.shop_id AND a.nac = m.nac;

    INSERT INTO private.brizu_r49_antes (client_id, phone_antes, marcada_agora)
    SELECT f.id, f.phone,
           NOT f.telefone_em_conciliacao AND f.ordem > 1
      FROM r49_fichas f
     WHERE f.ordem > 1 OR f.phone IS DISTINCT FROM f.nac
    ON CONFLICT (client_id) DO NOTHING;

    INSERT INTO public.clientes_telefone_conciliacao (shop_id, motivo, client_ids, titular_id)
    SELECT f.shop_id, 'duplicada', array_agg(f.id ORDER BY f.ordem),
           (array_agg(f.id ORDER BY f.ordem))[1]
      FROM r49_fichas f
     WHERE f.n > 1
     GROUP BY f.shop_id, f.nac
    HAVING NOT EXISTS (
      SELECT 1 FROM public.clientes_telefone_conciliacao k
       WHERE k.motivo = 'duplicada' AND k.resolvido_em IS NULL
         AND k.shop_id = f.shop_id AND k.client_ids @> array_agg(f.id));
    GET DIAGNOSTICS v_grupos = ROW_COUNT;

    UPDATE public.clients c SET telefone_em_conciliacao = true
      FROM r49_fichas f
     WHERE f.id = c.id AND f.ordem > 1 AND NOT c.telefone_em_conciliacao;
    GET DIAGNOSTICS v_marcadas = ROW_COUNT;

    UPDATE public.clients c SET phone = f.nac, updated_at = now()
      FROM r49_fichas f
     WHERE f.id = c.id AND f.ordem = 1 AND c.phone IS DISTINCT FROM f.nac;
    GET DIAGNOSTICS v_regravadas = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN
    ALTER TABLE public.clients ENABLE TRIGGER USER;
    RAISE;
  END;
  ALTER TABLE public.clients ENABLE TRIGGER USER;
  RAISE NOTICE 'R49: % ficha(s) com o nono dígito; % grupo(s) duplicado(s), % marcada(s)',
    v_regravadas, v_grupos, v_marcadas;
END;
$$;
ALTER FUNCTION private.brizu_r49_normalizar_fichas() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_r49_normalizar_fichas()
  FROM PUBLIC, anon, authenticated, service_role;

SELECT private.brizu_r49_normalizar_fichas();

-- a prova e a ligação pendente guardam o número canônico. As duas tabelas ficam
-- travadas para escrita até o fim: nada entra com o número antigo depois da
-- cópia (achado do Codex, R49)
LOCK TABLE private.brizu_cadastro_prova_canal, private.brizu_cadastro_ligacao_pendente
  IN SHARE ROW EXCLUSIVE MODE;
CREATE TABLE IF NOT EXISTS private.brizu_r49_provas_antes (
  user_id uuid NOT NULL,
  tabela text NOT NULL,
  valor_antes text NOT NULL,
  valor_depois text NOT NULL,
  PRIMARY KEY (user_id, tabela)
);
REVOKE ALL ON private.brizu_r49_provas_antes FROM PUBLIC, anon, authenticated, service_role;
INSERT INTO private.brizu_r49_provas_antes (user_id, tabela, valor_antes, valor_depois)
SELECT user_id, 'prova', valor, private.brizu_cadastro_fone_nacional(valor) FROM private.brizu_cadastro_prova_canal
 WHERE canal = 'phone' AND valor IS DISTINCT FROM private.brizu_cadastro_fone_nacional(valor)
UNION ALL
SELECT user_id, 'pendente', valor, private.brizu_cadastro_fone_nacional(valor) FROM private.brizu_cadastro_ligacao_pendente
 WHERE canal = 'phone' AND valor IS DISTINCT FROM private.brizu_cadastro_fone_nacional(valor)
ON CONFLICT DO NOTHING;
UPDATE private.brizu_cadastro_prova_canal SET valor = private.brizu_cadastro_fone_nacional(valor)
 WHERE canal = 'phone' AND valor IS DISTINCT FROM private.brizu_cadastro_fone_nacional(valor);
UPDATE private.brizu_cadastro_ligacao_pendente SET valor = private.brizu_cadastro_fone_nacional(valor)
 WHERE canal = 'phone' AND valor IS DISTINCT FROM private.brizu_cadastro_fone_nacional(valor);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.brizu_cadastro_prova_canal
              WHERE canal = 'phone' AND valor IS DISTINCT FROM private.brizu_cadastro_fone_nacional(valor))
     OR EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente
                 WHERE canal = 'phone' AND valor IS DISTINCT FROM private.brizu_cadastro_fone_nacional(valor)) THEN
    RAISE EXCEPTION 'R49: sobrou prova ou ligação pendente com o telefone fora da forma canônica';
  END IF;
END;
$$;

CREATE UNIQUE INDEX clients_shop_fone_nacional_uniq
  ON public.clients (shop_id, private.brizu_cadastro_fone_nacional(phone))
  WHERE NOT telefone_em_conciliacao;

-- LGPD: a cópia do telefone de antes é apagada quando a ficha é anonimizada
-- (a anonimização grava clients.anonimizada_em; o gatilho apaga a cópia).
CREATE OR REPLACE FUNCTION private.brizu_r49_apagar_copia()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  DELETE FROM private.brizu_r49_antes WHERE client_id = NEW.id;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_r49_apagar_copia() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS brizu_r49_apagar_copia ON public.clients;
CREATE TRIGGER brizu_r49_apagar_copia
  AFTER UPDATE OF anonimizada_em ON public.clients
  FOR EACH ROW WHEN (OLD.anonimizada_em IS NULL AND NEW.anonimizada_em IS NOT NULL)
  EXECUTE FUNCTION private.brizu_r49_apagar_copia();
-- A decisão de anonimização lista a cópia como "apagar" (como
-- private.brizu_f23_telefone_antes). Corpo igual ao da
-- 20261124002620, mais a linha da cópia da R49.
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
REVOKE ALL ON FUNCTION private.lgpd_decisao_por_tabela() FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
