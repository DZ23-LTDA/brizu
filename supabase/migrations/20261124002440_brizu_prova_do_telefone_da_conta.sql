-- R43 (ALTO aberto, achado do Codex na rodada 1 da 20261124002420; decisão do
-- orquestrador em 2026-12-11): a prova e a ligação conta-ficha pelo TELEFONE DA
-- CONTA passam a exigir o formato do Brasil do Auth e a troca com código passa
-- a exigir a conexão do Auth.
--
--   (b) o Auth guarda o telefone internacional só com dígitos: "+7 999 123 4567"
--       fica "79991234567", que private.brizu_cadastro_fone_nacional lia como
--       DDD 79 — uma conta russa confirmada provava e ligava a ficha brasileira
--       de mesmos dígitos (tomada de ficha). Agora o telefone da conta passa por
--       private.brizu_cadastro_fone_da_conta: forma canônica só quando é 55 +
--       DDD + número válido; senão NULL (não prova, não liga, não bloqueia
--       agendamento). O telefone da FICHA segue na forma canônica de sempre (o
--       índice único depende dela, que não muda).
--   (a) o ramo da troca de telefone com código (phone_change_sent_at +
--       phone_change) só vale vindo da conexão do GoTrue (session_user =
--       supabase_auth_admin): o SQL do painel, a manutenção ou outro serviço
--       montando o mesmo padrão não grava prova nem liga ficha; o canal fica
--       "requer prova nova" (troca de telefone sem código).
--
-- As funções abaixo são as versões vigentes (20261124002130, 20261124002150 e
-- 20261124002390) com só estas trocas; o rollback
-- (docs/deploy/rollback/20261124002440-...) recria as versões vigentes.
--
-- Dado de antes (decisão do orquestrador, 2026-12-11, opção A com aviso da B),
-- em private.brizu_r43_desligar_fichas(), chamada uma vez aqui:
--   * a ficha ligada a uma conta de OUTRO país (código do país no Auth não é
--     55) é DESLIGADA só quando o vínculo não pode ter vindo do e-mail: a conta
--     tem prova do número lido como brasileiro, a ficha tem essa mesma forma
--     canônica e a ficha NÃO TEM e-mail (o e-mail atual da conta não prova a
--     origem: ela pode ter trocado de e-mail depois de ligar). Os ids
--     (ficha, conta, data; sem telefone nem e-mail) ficam em
--     private.brizu_r43_fichas_desligadas. O ROLLBACK NÃO RELIGA;
--   * as provas de telefone dessas contas são apagadas (eram do número lido
--     como brasileiro);
--   * os vínculos de conta de fora do Brasil que ficam (o caso do e-mail, ou
--     sem prova) são contados no aviso e no pré-voo (passo 10) para a dona; não
--     travam o deploy.
BEGIN;

-- ── o telefone da conta, pela regra da conta ────────────────────────────────
CREATE OR REPLACE FUNCTION private.brizu_cadastro_fone_da_conta(_fone text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $$
  SELECT CASE
           WHEN regexp_replace(coalesce(_fone, ''), '[^0-9]', '', 'g') ~ '^55[0-9]{10,11}$'
                AND private.brizu_fone_nacional_valido(_fone)
             THEN private.brizu_cadastro_fone_nacional(_fone)
         END
$$;
COMMENT ON FUNCTION private.brizu_cadastro_fone_da_conta(text) IS
  'Telefone de auth.users na forma canônica (DDD + número) só quando é do Brasil no formato do Auth (55 + DDD + número válido); senão NULL. Prova e ligação conta-ficha usam esta, não a canônica da ficha (R43, 20261124002440).';
ALTER FUNCTION private.brizu_cadastro_fone_da_conta(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_cadastro_fone_da_conta(text) FROM PUBLIC, anon, authenticated, service_role;

-- ── dado de antes: fichas tomadas por conta de fora do Brasil ───────────────
CREATE TABLE IF NOT EXISTS private.brizu_r43_fichas_desligadas (
  client_id uuid NOT NULL,
  user_id uuid NOT NULL,
  desligada_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (client_id, user_id)
);
COMMENT ON TABLE private.brizu_r43_fichas_desligadas IS
  'Fichas desligadas pela 20261124002440 (R43): ligadas a conta de outro país pelo número lido como brasileiro, sem caminho possível pelo e-mail. Só ids e data (sem telefone nem e-mail). O rollback não religa.';
ALTER TABLE private.brizu_r43_fichas_desligadas OWNER TO postgres;
REVOKE ALL ON TABLE private.brizu_r43_fichas_desligadas FROM PUBLIC, anon, authenticated, service_role;

-- devolve {desligadas, ficam, provas}
CREATE OR REPLACE FUNCTION private.brizu_r43_desligar_fichas()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _desligadas integer;
  _ficam integer;
  _provas integer;
BEGIN
  -- contas de OUTRO país (código do país no Auth não é 55) com prova do número
  -- lido como brasileiro
  -- (só ids e o número; nome qualificado em pg_temp: nada em public sombreia)
  CREATE TEMP TABLE IF NOT EXISTS _r43_contas (id uuid PRIMARY KEY, provado text) ON COMMIT DROP;
  TRUNCATE pg_temp._r43_contas;
  INSERT INTO pg_temp._r43_contas (id, provado)
  SELECT u.id, p.valor
    FROM auth.users AS u
    JOIN private.brizu_cadastro_prova_canal AS p ON p.user_id = u.id AND p.canal = 'phone'
   WHERE regexp_replace(coalesce(u.phone, ''), '[^0-9]', '', 'g') ~ '^[1-9]'
     AND regexp_replace(coalesce(u.phone, ''), '[^0-9]', '', 'g') !~ '^55'
     AND p.valor = private.brizu_cadastro_fone_nacional(u.phone);

  -- desliga só o vínculo que não pode ter vindo do e-mail: a ficha tem o número
  -- "provado" e NÃO TEM e-mail nenhum. Comparar com o e-mail atual da conta não
  -- basta: a ficha pode ter sido ligada por um e-mail que a conta trocou depois
  -- (achado ALTO do Codex, rodada 3); ficha com qualquer e-mail fica para a dona
  WITH alvo AS (
    SELECT c.id AS client_id, k.id AS user_id
      FROM public.clients AS c
      JOIN pg_temp._r43_contas AS k ON k.id = c.auth_user_id
     WHERE private.brizu_cadastro_fone_nacional(c.phone) = k.provado
       AND nullif(btrim(c.email), '') IS NULL
  ), desliga AS (
    UPDATE public.clients AS c
       SET auth_user_id = NULL,
           user_id = CASE WHEN c.user_id = a.user_id THEN NULL ELSE c.user_id END,
           updated_at = now()
      FROM alvo AS a
     WHERE c.id = a.client_id
       -- ainda é a mesma conta (uma gravação concorrente não é sobrescrita)
       AND c.auth_user_id = a.user_id
    RETURNING c.id AS client_id, a.user_id
  )
  INSERT INTO private.brizu_r43_fichas_desligadas (client_id, user_id)
  SELECT client_id, user_id FROM desliga
  ON CONFLICT (client_id, user_id) DO NOTHING;
  GET DIAGNOSTICS _desligadas = ROW_COUNT;

  -- as provas erradas saem
  DELETE FROM private.brizu_cadastro_prova_canal AS p
   USING pg_temp._r43_contas AS k
   WHERE p.user_id = k.id AND p.canal = 'phone' AND p.valor = k.provado;
  GET DIAGNOSTICS _provas = ROW_COUNT;

  -- o que fica para a dona: vínculos de conta de outro país (caso do e-mail ou
  -- sem prova)
  SELECT count(*) INTO _ficam
    FROM public.clients AS c
    JOIN auth.users AS u ON u.id = c.auth_user_id
   WHERE regexp_replace(coalesce(u.phone, ''), '[^0-9]', '', 'g') ~ '^[1-9]'
     AND regexp_replace(coalesce(u.phone, ''), '[^0-9]', '', 'g') !~ '^55';
  RETURN jsonb_build_object('desligadas', _desligadas, 'ficam', _ficam, 'provas', _provas);
END;
$$;
ALTER FUNCTION private.brizu_r43_desligar_fichas() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_r43_desligar_fichas() FROM PUBLIC, anon, authenticated, service_role;

DO $$
DECLARE
  _r jsonb := private.brizu_r43_desligar_fichas();
BEGIN
  RAISE NOTICE 'R43: % ficha(s) desligada(s) de conta de fora do Brasil (ids em private.brizu_r43_fichas_desligadas); % prova(s) de telefone apagada(s); % vínculo(s) de conta de fora do Brasil ficam para a dona conferir (pré-voo, passo 10)',
    _r ->> 'desligadas', _r ->> 'provas', _r ->> 'ficam';
END;
$$;

-- ── public.link_newly_verified_auth_user() (versão vigente + 2440) ──────────
CREATE OR REPLACE FUNCTION public.link_newly_verified_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _troca_email boolean;
  _troca_fone boolean;
BEGIN
  -- troca de e-mail ou de telefone em QUALQUER passo: o carimbo de envio
  -- antigo era do valor antigo e não prova o novo ("requer prova nova"). Só a
  -- troca de telefone confirmada no MESMO UPDATE com o código enviado para o
  -- número novo (phone_change_sent_at + phone_change) prova o telefone.
  IF nullif(OLD.email, '') IS NOT NULL
     AND lower(OLD.email) IS DISTINCT FROM lower(coalesce(NEW.email, '')) THEN
    PERFORM private.brizu_cadastro_requer_prova_nova(NEW.id, 'email', 'troca de e-mail');
  END IF;
  IF nullif(regexp_replace(coalesce(OLD.phone, ''), '[^0-9]', '', 'g'), '') IS NOT NULL
     AND regexp_replace(coalesce(OLD.phone, ''), '[^0-9]', '', 'g') IS DISTINCT FROM regexp_replace(coalesce(NEW.phone, ''), '[^0-9]', '', 'g')
     AND NOT (NEW.phone_confirmed_at IS NOT NULL
              -- 20261124002440 (R43): só a conexão do Auth prova pela troca
              AND session_user = 'supabase_auth_admin'
              AND OLD.phone_change_sent_at IS NOT NULL AND nullif(OLD.phone_change, '') IS NOT NULL
              AND OLD.phone_change_sent_at <= NEW.phone_confirmed_at
              AND regexp_replace(OLD.phone_change, '[^0-9]', '', 'g') = regexp_replace(coalesce(NEW.phone, ''), '[^0-9]', '', 'g')) THEN
    PERFORM private.brizu_cadastro_requer_prova_nova(NEW.id, 'phone', 'troca de telefone sem código');
  END IF;
  -- o carimbo de envio do CADASTRO (confirmation_sent_at) foi para o valor de
  -- antes de uma troca: com a marca de troca no canal (inclusive de um UPDATE
  -- anterior, numa troca em duas etapas), ele não prova o valor atual. Só o
  -- código da troca de telefone (phone_change_sent_at) supera essa marca.
  -- (a marca fica na coluna própria, que nenhum handler de falha sobrescreve)
  _troca_email := EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente AS p
                           WHERE p.user_id = NEW.id AND p.canal = 'email' AND p.marca LIKE 'troca%'
                             AND p.desistiu_em IS NOT NULL);
  _troca_fone := EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente AS p
                          WHERE p.user_id = NEW.id AND p.canal = 'phone' AND p.marca LIKE 'troca%'
                            AND p.desistiu_em IS NOT NULL);
  -- e-mail: a PRIMEIRA confirmação do MESMO e-mail que recebeu o link, com o
  -- envio anterior à confirmação (prova de envio)
  IF NEW.email_confirmed_at IS NOT NULL THEN
    IF OLD.email_confirmed_at IS NULL
       AND OLD.confirmation_sent_at IS NOT NULL AND OLD.email IS NOT NULL
       AND OLD.confirmation_sent_at <= NEW.email_confirmed_at
       AND lower(OLD.email) = lower(NEW.email) THEN
      -- prova gravada e, com senha, conta desarmada (pré-sequestro); só então liga
      IF NEW.is_sso_user IS NOT TRUE AND NOT _troca_email
         AND private.brizu_cadastro_provar(NEW.id, 'email', nullif(lower(btrim(NEW.email)), ''),
                                           coalesce(NEW.encrypted_password, '') <> '') THEN
        PERFORM private.brizu_cadastro_ligar(NEW.id, 'email', true);
      END IF;
    ELSIF lower(coalesce(OLD.email, '')) IS DISTINCT FROM lower(coalesce(NEW.email, '')) THEN
      -- troca de e-mail: o link vai para o e-mail novo e QUALQUER UM que clica
      -- confirma; quem pediu a troca (e tem a sessão) não prova nada
      PERFORM private.brizu_cadastro_requer_prova_nova(NEW.id, 'email', 'troca de e-mail');
    END IF;
  END IF;
  -- telefone: código enviado por SMS para ESSE número e digitado na sessão, com
  -- o envio anterior à confirmação (no cadastro por telefone ou na troca)
  IF NEW.phone_confirmed_at IS NOT NULL THEN
    IF regexp_replace(coalesce(OLD.phone, ''), '[^0-9]', '', 'g') IS DISTINCT FROM regexp_replace(coalesce(NEW.phone, ''), '[^0-9]', '', 'g')
       AND OLD.phone_change_sent_at IS NOT NULL AND nullif(OLD.phone_change, '') IS NOT NULL
       AND OLD.phone_change_sent_at <= NEW.phone_confirmed_at
       AND regexp_replace(OLD.phone_change, '[^0-9]', '', 'g') = regexp_replace(coalesce(NEW.phone, ''), '[^0-9]', '', 'g')
       -- 20261124002440 (R43): só a conexão do Auth (SQL de administrador
       -- montando o mesmo padrão não prova nem liga)
       AND session_user = 'supabase_auth_admin' THEN
      -- troca com o código enviado para o número NOVO: prova o número novo
      -- (supera inclusive uma marca de troca anterior). SEM desarme (decisão do
      -- orquestrador, rodada 4): na troca, quem digita o código é o próprio
      -- titular da sessão — não há pré-sequestro — e apagar senha, MFA e
      -- vínculos aqui ajudaria quem tem uma sessão roubada a tomar a conta
      IF NEW.is_sso_user IS NOT TRUE
         AND private.brizu_cadastro_fone_da_conta(NEW.phone) IS NOT NULL
         AND private.brizu_cadastro_provar(NEW.id, 'phone', private.brizu_cadastro_fone_da_conta(NEW.phone),
                                           false) THEN
        PERFORM private.brizu_cadastro_ligar(NEW.id, 'phone', true);
      END IF;
    ELSIF OLD.phone_confirmed_at IS NULL
          -- (confirmation_sent_at prova o telefone só no cadastro POR telefone:
          -- em conta com e-mail ele é o carimbo do link do e-mail)
          AND OLD.confirmation_sent_at IS NOT NULL AND coalesce(OLD.email, '') = ''
          AND OLD.confirmation_sent_at <= NEW.phone_confirmed_at
          AND OLD.phone IS NOT NULL
          AND regexp_replace(OLD.phone, '[^0-9]', '', 'g') = regexp_replace(coalesce(NEW.phone, ''), '[^0-9]', '', 'g') THEN
      -- código do cadastro, digitado: prova, a não ser que o número tenha sido
      -- trocado depois do envio (marca de troca)
      IF NEW.is_sso_user IS NOT TRUE AND NOT _troca_fone
         AND private.brizu_cadastro_fone_da_conta(NEW.phone) IS NOT NULL
         AND private.brizu_cadastro_provar(NEW.id, 'phone', private.brizu_cadastro_fone_da_conta(NEW.phone),
                                           coalesce(NEW.encrypted_password, '') <> '') THEN
        PERFORM private.brizu_cadastro_ligar(NEW.id, 'phone', true);
      END IF;
    ELSIF OLD.phone_confirmed_at IS NOT NULL
          AND NEW.phone_confirmed_at > OLD.phone_confirmed_at
          AND coalesce(OLD.email, '') = ''
          AND OLD.phone IS NOT NULL
          AND regexp_replace(OLD.phone, '[^0-9]', '', 'g') = regexp_replace(coalesce(NEW.phone, ''), '[^0-9]', '', 'g')
          -- código enviado DEPOIS da última confirmação e consumido neste UPDATE
          AND OLD.confirmation_sent_at IS NOT NULL
          AND OLD.confirmation_sent_at > OLD.phone_confirmed_at
          AND OLD.confirmation_sent_at <= NEW.phone_confirmed_at
          AND coalesce(OLD.confirmation_token, '') <> '' AND coalesce(NEW.confirmation_token, '') = ''
          -- só o próprio GoTrue (a conexão do Auth): o mesmo padrão de campos
          -- montado pelo SQL do painel, por manutenção ou por outro serviço não
          -- vale como prova (achado do Codex)
          AND session_user = 'supabase_auth_admin' THEN
      -- entrada por código numa conta já confirmada: só age se ainda não há
      -- prova do número atual (contas de antes da 002130); o código enviado
      -- agora para o número atual supera inclusive uma marca de troca
      IF NEW.is_sso_user IS NOT TRUE
         AND private.brizu_cadastro_fone_da_conta(NEW.phone) IS NOT NULL
         AND NOT private.brizu_cadastro_tem_prova(NEW.id, 'phone', private.brizu_cadastro_fone_da_conta(NEW.phone))
         AND private.brizu_cadastro_provar(NEW.id, 'phone', private.brizu_cadastro_fone_da_conta(NEW.phone),
                                           coalesce(NEW.encrypted_password, '') <> '') THEN
        PERFORM private.brizu_cadastro_ligar(NEW.id, 'phone', true);
      END IF;
    ELSIF regexp_replace(coalesce(OLD.phone, ''), '[^0-9]', '', 'g') IS DISTINCT FROM regexp_replace(coalesce(NEW.phone, ''), '[^0-9]', '', 'g') THEN
      -- telefone trocado sem código para ele (confirmação automática): não liga
      PERFORM private.brizu_cadastro_requer_prova_nova(NEW.id, 'phone', 'troca de telefone sem código');
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- ── private.brizu_cadastro_ligar_canal( (versão vigente + 2440) ──────────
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
     AND c.auth_user_id IS NULL
     AND (c.user_id IS NULL OR c.user_id = _user_id);
  GET DIAGNOSTICS _n = ROW_COUNT;
  RETURN QUERY SELECT _n, _amb;
END;
$$;

-- ── private.brizu_cadastro_ligar( (versão vigente + 2440) ──────────
CREATE OR REPLACE FUNCTION private.brizu_cadastro_ligar(_user_id uuid, _canal text, _com_prova boolean DEFAULT false)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _n integer;
  _amb integer;
  _valor text;
  _lt text;
  _achou boolean;
  _com_senha boolean;
  _fora boolean;
  _existe boolean;
  _passo integer;
  _criado timestamptz;
  _app_meta jsonb;
BEGIN
  -- espera curta por trava em TODO o corpo: a ligação roda dentro do
  -- cadastro/confirmação do Auth e não pode prendê-los atrás de uma transação
  -- longa (rotina, loja); o tempo esgotado cai no EXCEPTION e vira pendência
  _lt := current_setting('lock_timeout');
  PERFORM set_config('lock_timeout', '3s', true);
  BEGIN
    -- o valor ATUAL do canal, lido primeiro (antes de qualquer trava): a
    -- pendência gravada em caso de erro sempre leva o valor provado
    SELECT CASE WHEN _canal = 'email' THEN nullif(lower(btrim(u.email)), '')
                ELSE private.brizu_cadastro_fone_da_conta(u.phone) END
      INTO _valor
      FROM auth.users AS u WHERE u.id = _user_id;
    -- ordem única de travas, a MESMA da confirmação do Auth: primeiro a conta
    -- (FOR SHARE), depois a consultiva da conta, por último a pendência
    -- o valor é relido AQUI, com a linha segura: uma troca concorrente
    -- commitada entre as duas leituras não deixa senha e valor de versões
    -- diferentes da conta (a primeira leitura só serve para a pendência de erro)
    SELECT coalesce(u.encrypted_password, '') <> '',
           -- conta de SSO corporativo nunca é alvo da ligação (pode repetir
           -- e-mail), qualquer que seja o provedor no metadado
           u.deleted_at IS NOT NULL OR coalesce(u.is_anonymous, false) OR u.is_sso_user IS TRUE,
           CASE WHEN _canal = 'email' THEN nullif(lower(btrim(u.email)), '')
                ELSE private.brizu_cadastro_fone_da_conta(u.phone) END,
           u.raw_app_meta_data
      INTO _com_senha, _fora, _valor, _app_meta
      FROM auth.users AS u WHERE u.id = _user_id
       FOR SHARE OF u;
    _existe := FOUND;
    PERFORM pg_advisory_xact_lock(hashtextextended('dz23-client-link:' || _user_id::text, 0));
    SELECT p.criado_em INTO _criado FROM private.brizu_cadastro_ligacao_pendente AS p
      WHERE p.user_id = _user_id AND p.canal = _canal
      FOR UPDATE;
    _achou := FOUND;
    IF NOT coalesce(_com_prova, false) AND NOT _achou THEN
      PERFORM set_config('lock_timeout', _lt, true);
      RETURN 0;
    END IF;
    -- pendência desistida (50 falhas ou "requer prova nova") só volta pela
    -- reabertura manual ou por uma PROVA NOVA (que a apaga ao ser gravada)
    IF EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente AS p
                WHERE p.user_id = _user_id AND p.canal = _canal AND p.desistiu_em IS NOT NULL) THEN
      PERFORM set_config('lock_timeout', _lt, true);
      RETURN 0;
    END IF;
    IF NOT _existe OR _fora THEN
      DELETE FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = _user_id AND canal = _canal;
      PERFORM set_config('lock_timeout', _lt, true);
      RETURN 0;
    END IF;
    -- conta com senha: só com PROVA DE ENVIO para o valor atual (código ou
    -- link confirmado; a confirmação automática não grava prova). Sem ela,
    -- "requer prova nova", como antes
    IF _com_senha AND NOT private.brizu_cadastro_tem_prova(_user_id, _canal, _valor) THEN
      PERFORM private.brizu_cadastro_requer_prova_nova(_user_id, _canal, 'conta com senha');
      PERFORM set_config('lock_timeout', _lt, true);
      RETURN 0;
    END IF;
    -- pela rotina (sem prova nova agora), toda ligação exige a evidência
    -- GRAVADA do valor atual, com ou sem senha: prova de envio ou, no e-mail,
    -- OAuth da lista sem senha. Pendência sem evidência (por exemplo, de um
    -- estado anterior a esta migração) não liga e cai para "requer prova nova"
    IF NOT coalesce(_com_prova, false)
       AND NOT private.brizu_cadastro_tem_prova(_user_id, _canal, _valor)
       AND NOT (_canal = 'email' AND NOT _com_senha AND private.brizu_cadastro_oauth_confiavel(_app_meta)) THEN
      PERFORM private.brizu_cadastro_requer_prova_nova(_user_id, _canal, 'sem prova gravada');
      PERFORM set_config('lock_timeout', _lt, true);
      RETURN 0;
    END IF;
    -- se a pendência foi aberta para outro valor, ela cai: pela rotina (sem
    -- prova nova) nada é ligado; pelo gatilho (com prova nova do valor atual)
    -- segue a ligação pelo valor novo
    IF EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente AS p
                WHERE p.user_id = _user_id AND p.canal = _canal
                  AND p.valor IS NOT NULL AND p.valor IS DISTINCT FROM _valor) THEN
      DELETE FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = _user_id AND canal = _canal;
      IF NOT coalesce(_com_prova, false) THEN
        PERFORM set_config('lock_timeout', _lt, true);
        RETURN 0;
      END IF;
    END IF;
    SELECT coalesce(l.ligados, 0), coalesce(l.lojas_ambiguas, 0) INTO _n, _amb
      -- pela rotina (sem prova nova), só fichas criadas até a prova
      FROM private.brizu_cadastro_ligar_canal(_user_id, _canal,
             CASE WHEN coalesce(_com_prova, false) THEN NULL ELSE _criado END) AS l;
    IF coalesce(_amb, 0) > 0 THEN
      -- mais de um cliente compatível na mesma loja: não liga; fica pendente
      -- até a loja juntar o cadastro duplicado
      INSERT INTO private.brizu_cadastro_ligacao_pendente AS p (user_id, canal, tentativas, ultimo_erro, valor)
      VALUES (_user_id, _canal, 0, format('ambiguo: %s loja(s) com mais de um cliente compatível', _amb), _valor)
      ON CONFLICT (user_id, canal) DO UPDATE
        SET tentativas = 0, ultimo_erro = EXCLUDED.ultimo_erro, atualizado_em = now(),
            valor = coalesce(p.valor, EXCLUDED.valor);
    ELSE
      DELETE FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = _user_id AND canal = _canal;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    PERFORM set_config('lock_timeout', _lt, true);
    -- falha transitória (tempo de trava esgotado, serialização, impasse) fica
    -- pendente sem gastar tentativa: contenção longa não leva à desistência
    _passo := CASE WHEN SQLSTATE IN ('55P03', '40001', '40P01') THEN 0 ELSE 1 END;
    BEGIN
      INSERT INTO private.brizu_cadastro_ligacao_pendente AS p (user_id, canal, tentativas, ultimo_erro, valor)
      VALUES (_user_id, _canal, _passo, SQLSTATE || ': ' || left(SQLERRM, 200), _valor)
      ON CONFLICT (user_id, canal) DO UPDATE
        SET tentativas = least(p.tentativas + _passo, 50), ultimo_erro = EXCLUDED.ultimo_erro, atualizado_em = now(),
            valor = coalesce(p.valor, EXCLUDED.valor),
            -- um marcador já posto (inclusive "requer prova nova") nunca é zerado
            desistiu_em = coalesce(p.desistiu_em, CASE WHEN p.tentativas + _passo >= 50 THEN now() END);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'brizu_cadastro: ligação (%) da conta % falhou e a pendência NÃO foi registrada (%)', _canal, _user_id, SQLSTATE;
      RETURN 0;
    END;
    IF (SELECT p.desistiu_em IS NOT NULL FROM private.brizu_cadastro_ligacao_pendente AS p
         WHERE p.user_id = _user_id AND p.canal = _canal) THEN
      RAISE WARNING 'brizu_cadastro: ligação (%) da conta % desistida após 50 falhas (%); reabrir à mão', _canal, _user_id, SQLSTATE;
    ELSE
      RAISE WARNING 'brizu_cadastro: ligação (%) ao cliente falhou para a conta % (%); fica pendente', _canal, _user_id, SQLSTATE;
    END IF;
    RETURN 0;
  END;
  PERFORM set_config('lock_timeout', _lt, true);
  RETURN coalesce(_n, 0);
END;
$$;

-- ── private.brizu_cadastro_ficha_decidir( (versão vigente + 2440) ──────────
CREATE OR REPLACE FUNCTION private.brizu_cadastro_ficha_decidir(
  _shop uuid, _ficha uuid, _ficha_user uuid, _uid uuid, _canal text, _email text, _fone text
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  -- a MESMA ordem de travas da ligação e da confirmação do Auth: primeiro a
  -- linha da conta (FOR SHARE: uma senha, troca ou exclusão concorrente espera
  -- o fim desta transação), depois a consultiva da conta
  PERFORM 1 FROM auth.users AS u WHERE u.id = _uid FOR SHARE OF u;
  PERFORM pg_advisory_xact_lock(hashtextextended('dz23-client-link:' || _uid::text, 0));
  -- depois das travas, a conta é conferida DE NOVO: só liga com evidência de
  -- posse do valor ATUAL do canal — prova de envio gravada (código/link enviado
  -- e confirmado, com o envio antes da confirmação) ou, no e-mail, OAuth da
  -- lista sem senha. Carimbo de envio sozinho (por exemplo um reenvio depois
  -- de uma confirmação automática) não basta
  IF NOT EXISTS (
    SELECT 1 FROM auth.users AS u
     WHERE u.id = _uid
       AND u.deleted_at IS NULL AND NOT coalesce(u.is_anonymous, false) AND u.is_sso_user IS NOT TRUE
       AND ((_canal = 'email' AND u.email_confirmed_at IS NOT NULL AND u.email = _email
             AND ((private.brizu_cadastro_oauth_confiavel(u.raw_app_meta_data)
                   AND coalesce(u.encrypted_password, '') = '')
                  OR private.brizu_cadastro_tem_prova(u.id, 'email', _email)))
         OR (_canal = 'phone' AND u.phone_confirmed_at IS NOT NULL
             AND private.brizu_cadastro_fone_da_conta(u.phone) = _fone
             AND private.brizu_cadastro_tem_prova(u.id, 'phone', _fone)))
  ) THEN
    RETURN 'conta mudou';
  END IF;
  -- pendência desistida (requer prova nova / 50 falhas) não liga por aqui
  IF EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente AS p
              WHERE p.user_id = _uid AND p.canal = _canal AND p.desistiu_em IS NOT NULL) THEN
    RETURN 'desistida';
  END IF;
  IF _ficha_user IS NOT NULL AND _ficha_user IS DISTINCT FROM _uid THEN
    RETURN 'ficha de outra pessoa';
  END IF;
  IF EXISTS (SELECT 1 FROM public.clients AS ja
              WHERE ja.shop_id = _shop AND ja.auth_user_id = _uid) THEN
    RETURN 'conta já tem ficha na loja';
  END IF;
  IF EXISTS (SELECT 1 FROM public.clients AS c
              WHERE c.shop_id = _shop AND c.id IS DISTINCT FROM _ficha
                AND c.auth_user_id IS NULL
                AND (c.user_id IS NULL OR c.user_id = _uid)
                AND ((_canal = 'email' AND lower(btrim(c.email)) = _email)
                  OR (_canal = 'phone' AND private.brizu_cadastro_fone_nacional(c.phone) = _fone))) THEN
    INSERT INTO private.brizu_cadastro_ligacao_pendente AS p (user_id, canal, tentativas, ultimo_erro, valor)
    VALUES (_uid, _canal, 0, 'ambiguo: 1 loja(s) com mais de um cliente compatível',
            CASE WHEN _canal = 'email' THEN _email ELSE _fone END)
    ON CONFLICT (user_id, canal) DO UPDATE
      SET tentativas = 0, ultimo_erro = EXCLUDED.ultimo_erro, atualizado_em = now(),
          valor = coalesce(p.valor, EXCLUDED.valor);
    RETURN 'ambiguo';
  END IF;
  RETURN 'liga';
END;
$$;

-- ── private.brizu_cadastro_reprocessar_desarme() (versão vigente + 2440) ──────────
CREATE OR REPLACE FUNCTION private.brizu_cadastro_reprocessar_desarme()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _p record;
  _atual text;
  _senha text;
  _total integer := 0;
BEGIN
  FOR _p IN SELECT p.user_id, p.canal, p.valor, p.desarme_falhou_em, p.senha_na_falha
              FROM private.brizu_cadastro_ligacao_pendente AS p
             WHERE p.marca = 'desarme falhou' AND p.desistiu_em IS NOT NULL AND p.valor IS NOT NULL
             ORDER BY p.atualizado_em
  LOOP
    BEGIN
      _atual := NULL;
      _senha := NULL;
      SELECT CASE WHEN _p.canal = 'email' THEN nullif(lower(btrim(u.email)), '')
                  ELSE private.brizu_cadastro_fone_da_conta(u.phone) END,
             md5(coalesce(u.encrypted_password, ''))
        INTO _atual, _senha
        FROM auth.users AS u
       WHERE u.id = _p.user_id AND u.deleted_at IS NULL AND u.is_sso_user IS NOT TRUE
         AND ((_p.canal = 'email' AND u.email_confirmed_at IS NOT NULL)
           OR (_p.canal = 'phone' AND u.phone_confirmed_at IS NOT NULL))
         FOR UPDATE OF u;
      -- o valor mudou (ou a conta sumiu): a prova antiga não vale mais
      IF _atual IS DISTINCT FROM _p.valor THEN
        DELETE FROM private.brizu_cadastro_ligacao_pendente
         WHERE user_id = _p.user_id AND canal = _p.canal AND marca = 'desarme falhou';
        CONTINUE;
      END IF;
      -- a senha não é mais a da falha (ou a falha não a registrou): não apaga
      -- nem liga; sai do reprocesso com uma marca própria
      IF _p.senha_na_falha IS NULL OR _p.desarme_falhou_em IS NULL OR _senha IS DISTINCT FROM _p.senha_na_falha THEN
        UPDATE private.brizu_cadastro_ligacao_pendente
           SET marca = 'senha mudou depois da falha do desarme',
               ultimo_erro = 'requer prova nova: senha mudou depois da falha do desarme', atualizado_em = now()
         WHERE user_id = _p.user_id AND canal = _p.canal AND marca = 'desarme falhou';
        CONTINUE;
      END IF;
      PERFORM private.brizu_cadastro_registrar_prova(_p.user_id, _p.canal, _p.valor);
      PERFORM private.brizu_cadastro_desarmar_conta(_p.user_id);
      -- pendência reaberta com o instante da falha: a ligação vai pela rotina,
      -- que só pega fichas criadas até aí
      INSERT INTO private.brizu_cadastro_ligacao_pendente AS p (user_id, canal, valor, criado_em)
      VALUES (_p.user_id, _p.canal, _p.valor, _p.desarme_falhou_em)
      ON CONFLICT (user_id, canal) DO UPDATE
        SET valor = EXCLUDED.valor, criado_em = EXCLUDED.criado_em, desistiu_em = NULL, marca = NULL,
            tentativas = 0, ultimo_erro = NULL, atualizado_em = now();
      _total := _total + private.brizu_cadastro_ligar(_p.user_id, _p.canal);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'brizu_cadastro: reprocesso do desarme da conta % (%) falhou de novo (%)', _p.user_id, _p.canal, SQLSTATE;
    END;
  END LOOP;
  RETURN _total;
END;
$$;

-- ── private.brizu_cadastro_provas_retroativas() (versão vigente + 2440) ──────────
CREATE OR REPLACE FUNCTION private.brizu_cadastro_provas_retroativas()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _e integer;
  _f integer;
BEGIN
INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor, provado_em)
SELECT u.id, 'email', lower(btrim(u.email)), u.email_confirmed_at
  FROM auth.users AS u
 WHERE u.deleted_at IS NULL AND u.is_sso_user IS NOT TRUE
   AND coalesce(u.encrypted_password, '') = ''
   AND nullif(btrim(u.email), '') IS NOT NULL
   AND u.email_confirmed_at IS NOT NULL AND u.confirmation_sent_at IS NOT NULL
   AND u.confirmation_sent_at <= u.email_confirmed_at
   -- sem troca de e-mail registrada ou pendente: o valor atual é o que recebeu
   -- o link do cadastro
   AND coalesce(u.email_change, '') = '' AND u.email_change_sent_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente AS p
                    WHERE p.user_id = u.id AND p.canal = 'email' AND p.marca LIKE 'troca%')
ON CONFLICT (user_id, canal) DO NOTHING;
GET DIAGNOSTICS _e = ROW_COUNT;
INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor, provado_em)
SELECT u.id, 'phone', private.brizu_cadastro_fone_da_conta(u.phone), u.phone_confirmed_at
  FROM auth.users AS u
 WHERE u.deleted_at IS NULL AND u.is_sso_user IS NOT TRUE
   AND coalesce(u.encrypted_password, '') = ''
   AND coalesce(u.email, '') = ''
   AND private.brizu_cadastro_fone_da_conta(u.phone) IS NOT NULL
   AND u.phone_confirmed_at IS NOT NULL AND u.confirmation_sent_at IS NOT NULL
   AND u.confirmation_sent_at <= u.phone_confirmed_at
   -- sem troca de telefone registrada ou pendente
   AND coalesce(u.phone_change, '') = '' AND u.phone_change_sent_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente AS p
                    WHERE p.user_id = u.id AND p.canal = 'phone' AND p.marca LIKE 'troca%')
ON CONFLICT (user_id, canal) DO NOTHING;
GET DIAGNOSTICS _f = ROW_COUNT;
RETURN _e + _f;
END;
$$;

-- ── private.brizu_cadastro_ficha_liga_conta() (versão vigente + 2440) ──────────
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

-- ── public.book_appointment_guest( (versão vigente + 2440) ──────────
CREATE OR REPLACE FUNCTION public.book_appointment_guest(_shop_id uuid, _professional_id uuid, _service_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone, _guest_name text, _guest_phone text, _guest_email text DEFAULT NULL::text, _notes text DEFAULT NULL::text, _idempotency_key text DEFAULT NULL::text)
 RETURNS TABLE(ok boolean, appointment_id uuid, client_id uuid, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  _validation record;
  _client uuid;
  _appointment uuid;
  _stored record;
  _request_hash text;
  _normalized_email text;
  -- 20261124002390: forma canônica do telefone (DDD + número)
  _fone text;
  _fone_provado boolean := false;
  _conta_logada uuid;
  _agendado_por uuid;
  _telefone_da_conversa boolean := false;
  _restricao text;
  _gravada uuid;
  -- NULL = não se aplica (sem chave, vencida, outro escopo, resposta de erro
  -- ou reserva de outra loja)
  _viva boolean;
  _da_loja boolean;
  _achou boolean := false;
BEGIN
  _guest_name := nullif(trim(coalesce(_guest_name, '')), '');
  _guest_phone := nullif(regexp_replace(coalesce(_guest_phone, ''), '[^0-9+]', '', 'g'), '');
  _normalized_email := nullif(lower(trim(coalesce(_guest_email, ''))), '');
  -- 20261124002390: a ficha é procurada e gravada na forma canônica. O
  -- _guest_phone acima (dígitos e "+") continua no hash da chave de
  -- idempotência, como antes: repetição de pedido feito antes do deploy
  -- não vira idempotency_key_reused.
  _fone := private.brizu_cadastro_fone_nacional(_guest_phone);
  -- 20261124002330: a conta logada (validada pela rota web, marcada por
  -- book_appointment_guest_com_reserva só nesta transação) é lida logo no
  -- início: vira agendado_por do agendamento, também quando a ficha já existia
  _conta_logada := nullif(current_setting('brizu.agendamento_conta', true), '')::uuid;
  -- agendado_por só com conta que existe e não foi apagada. Quem garante que a
  -- conta é a de quem chama é a rota web (valida o Bearer com auth.getUser antes
  -- de book_appointment_guest_com_reserva, que só service_role executa); aqui o
  -- banco recusa ao menos id inexistente ou de conta apagada (achado MÉDIO do
  -- Codex, rodada 1)
  SELECT u.id INTO _agendado_por
    FROM auth.users AS u
   WHERE u.id = _conta_logada
     AND u.deleted_at IS NULL;

  IF _guest_name IS NULL OR length(_guest_name) < 2 THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'guest_name_invalid'::text;
    RETURN;
  END IF;
  IF _guest_phone IS NULL OR length(_guest_phone) < 8 THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'guest_phone_invalid'::text;
    RETURN;
  END IF;

  _request_hash := encode(
    extensions.digest(
      concat_ws(chr(31), _shop_id::text, _professional_id::text, _service_id::text,
        _starts_at::text, _ends_at::text, _guest_name, _guest_phone,
        coalesce(_normalized_email, ''), coalesce(_notes, '')),
      'sha256'
    ),
    'hex'
  );

  IF _idempotency_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('public_booking:' || _idempotency_key, 0));

    SELECT i.scope, i.response_body, i.expires_at
    INTO _stored
    FROM public.idempotency_keys i
    WHERE i.key = _idempotency_key
    FOR UPDATE;
    -- guardado: a leitura da reserva abaixo muda FOUND
    _achou := FOUND;

    -- 20261124001760: a chave de uma reserva DESTA loja que foi ENCERRADA
    -- (cancelada, com falta) ou APAGADA não segura mais nada — conferido ANTES
    -- do hash: no WhatsApp, "qualquer profissional" usa a mesma chave para todos
    -- os candidatos e o hash leva o profissional resolvido; a recompra depois do
    -- cancelamento pode cair noutro profissional e não pode virar
    -- idempotency_key_reused. A chave é GLOBAL (sem loja): chave de OUTRA loja
    -- nunca é apagada nem reaproveitada (_viva NULL -> a regra de sempre: hash
    -- diferente = idempotency_key_reused). Só chaves de reserva (escopo
    -- public_booking) com resposta de sucesso.
    --   true  = reserva desta loja, fora de canceled/no_show;
    --   false = reserva desta loja encerrada, ou apagada e comprovadamente
    --           desta loja (shop_id gravado na chave a partir desta migração;
    --           nas chaves antigas, só se o pedido for o mesmo: o hash leva a loja);
    --   NULL  = de outra loja, ou apagada sem prova de ser desta.
    IF _achou AND _stored.expires_at > now() AND _stored.scope = 'public_booking'
       AND coalesce((_stored.response_body ->> 'ok')::boolean, false) THEN
      _gravada := nullif(_stored.response_body ->> 'appointment_id', '')::uuid;
      SELECT a.shop_id = _shop_id, a.status NOT IN ('canceled', 'no_show')
        INTO _da_loja, _viva
        FROM public.appointments a
       WHERE a.id = _gravada
         -- trava a reserva até o fim desta transação: um cancelamento
         -- concorrente espera, e a decisão "viva" não fica velha antes da resposta
         FOR SHARE;
      IF _da_loja IS NULL THEN
        -- reserva apagada (a leitura acima não achou linha)
        _viva := CASE
          WHEN _stored.response_body ->> 'shop_id' = _shop_id::text THEN false
          WHEN _stored.response_body ->> 'shop_id' IS NULL
               AND _stored.response_body ->> 'request_hash' = _request_hash THEN false
          ELSE NULL
        END;
      ELSIF NOT _da_loja THEN
        _viva := NULL;
      END IF;
    END IF;

    IF _achou AND _stored.expires_at > now() AND _viva IS DISTINCT FROM false THEN
      IF _stored.scope <> 'public_booking'
         OR _stored.response_body ->> 'request_hash' IS DISTINCT FROM _request_hash THEN
        RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'idempotency_key_reused'::text;
        RETURN;
      END IF;
      RETURN QUERY SELECT
        coalesce((_stored.response_body ->> 'ok')::boolean, false),
        nullif(_stored.response_body ->> 'appointment_id', '')::uuid,
        nullif(_stored.response_body ->> 'client_id', '')::uuid,
        _stored.response_body ->> 'error';
      RETURN;
    END IF;

    -- chave VENCIDA sem prova de ser desta loja: não é apagada nem
    -- reaproveitada (a chave é global; o contrato vale mesmo depois do
    -- vencimento). Prova = shop_id registrado igual a esta loja, ou, nas chaves
    -- de reserva (public_booking) sem shop_id, as antigas, o MESMO pedido (o hash leva a
    -- loja). O preenchimento no fim desta migração grava o shop_id das chaves
    -- antigas cuja reserva ainda existe.
    IF _achou AND _stored.expires_at <= now()
       AND NOT (
         coalesce(_stored.scope = 'public_booking'
                  AND _stored.response_body ->> 'shop_id' = _shop_id::text, false)
         OR coalesce(_stored.scope = 'public_booking'
                     AND _stored.response_body ->> 'shop_id' IS NULL
             AND _stored.response_body ->> 'request_hash' = _request_hash, false)
       ) THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'idempotency_key_reused'::text;
      RETURN;
    END IF;

    -- chave vencida (desta loja, ou antiga sem loja registrada), ou de reserva
    -- encerrada/apagada desta loja: sai (sob a trava da chave e o FOR UPDATE)
    -- e a reserva nova grava a chave de novo no fim
    IF _achou THEN
      DELETE FROM public.idempotency_keys WHERE key = _idempotency_key;
    END IF;
  END IF;

  -- 20261124002390: só telefone do Brasil com DDD (decisão Q1 da F23).
  -- Conferido DEPOIS da chave de idempotência: a repetição de um pedido
  -- gravado antes do deploy recebe a resposta gravada (achado MÉDIO do
  -- DeepSeek, rodada 1)
  IF NOT private.brizu_fone_nacional_valido(_guest_phone) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'guest_phone_invalid'::text;
    RETURN;
  END IF;

  SELECT * INTO _validation
  FROM public.dz23_validate_public_booking(
    _shop_id, _professional_id, _service_id, _starts_at, _ends_at
  );
  IF _validation.reason IS NOT NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, _validation.reason;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('booking-professional:' || _professional_id::text, 0));

  IF EXISTS (
    SELECT 1 FROM public.appointments a
    WHERE a.professional_id = _professional_id
      AND a.status NOT IN ('canceled', 'no_show')
      AND tstzrange(a.starts_at, a.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) OR EXISTS (
    SELECT 1 FROM public.appointment_holds h
    WHERE h.professional_id = _professional_id
      AND h.expires_at > now()
      AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) OR EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks b
    WHERE b.shop_id = _shop_id
      AND (b.professional_id IS NULL OR b.professional_id = _professional_id)
      AND tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'slot_taken'::text;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.calendar_busy_blocks c
    WHERE c.professional_id = _professional_id
      AND c.start_time < _ends_at AND c.end_time > _starts_at
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'professional_busy_google_calendar'::text;
    RETURN;
  END IF;

  SELECT c.id INTO _client
  FROM public.clients c
  WHERE c.shop_id = _shop_id
    -- 20261124002390: pela forma canônica (índice clients_shop_fone_nacional_uniq);
    -- ficha marcada para conciliação não é reaproveitada (a titular é)
    AND private.brizu_cadastro_fone_nacional(c.phone) = _fone
    AND NOT c.telefone_em_conciliacao
    AND c.auth_user_id IS NULL
  ORDER BY c.created_at
  LIMIT 1
  FOR UPDATE;

  -- O telefone já é de uma ficha com conta (vinculada por link_clients_to_auth_user).
  -- Ela só é usada quando quem agenda ESTÁ LOGADO nessa conta: a rota web valida
  -- o token e book_appointment_guest_com_reserva põe o id da conta em
  -- brizu.agendamento_conta, só nesta transação. Saber o telefone (ou o e-mail)
  -- não basta para agendar em nome de uma conta. Nome e e-mail dela não mudam.
  -- WhatsApp (20261124001620): book_appointment_whatsapp marca
  -- brizu.telefone_da_conversa SÓ quando a conversa informada é desta loja e o
  -- telefone dela (gravado pelo webhook de entrada, número do remetente) é o do
  -- pedido; aí a ficha desse telefone é da pessoa que está conversando.
  IF _client IS NULL THEN
    _telefone_da_conversa := coalesce(current_setting('brizu.telefone_da_conversa', true), '') = 'sim';
    IF _conta_logada IS NOT NULL OR _telefone_da_conversa THEN
      SELECT c.id INTO _client
      FROM public.clients c
      WHERE c.shop_id = _shop_id
        AND (
          (_conta_logada IS NOT NULL
           AND private.brizu_cadastro_fone_nacional(c.phone) = _fone
           AND private.brizu_fone_nacional_valido(c.phone)
           AND c.auth_user_id = _conta_logada)
          -- pela conversa: a mesma forma canônica da prova (20261124002390:
          -- a função no lugar do regex equivalente)
          OR (_telefone_da_conversa
              AND private.brizu_cadastro_fone_nacional(c.phone) = _fone
              AND NOT c.telefone_em_conciliacao)
        )
      ORDER BY c.created_at
      LIMIT 1
      FOR UPDATE;
    END IF;

    IF _client IS NULL AND EXISTS (
      SELECT 1 FROM public.clients c
      -- 20261124002390: qualquer ficha da loja com o número, em qualquer
      -- formato gravado (trocar "11…" por "5511…" não contorna a recusa)
      -- Só fichas com número válido: a estrangeira "+7 999…" não bloqueia o
      -- brasileiro "79…" de mesmos dígitos (decisão do orquestrador)
      WHERE c.shop_id = _shop_id
        AND private.brizu_cadastro_fone_nacional(c.phone) = _fone
        AND private.brizu_fone_nacional_valido(c.phone)
    ) THEN
      -- antes: o INSERT abaixo batia em clients_shop_id_phone_key e virava
      -- 'slot_taken' ("esse horário acabou de ser ocupado") com o horário livre
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'phone_linked_to_account'::text;
      RETURN;
    END IF;
  END IF;

  -- 20261124002250 (R4, F23 D1): ficha que JÁ existe não recebe nome,
  -- telefone nem e-mail de quem agenda. Antes o e-mail entrava quando a ficha
  -- não tinha: quem agendava com o telefone de outra pessoa e o próprio
  -- e-mail punha esse e-mail na ficha dela, e a ligação por canal
  -- (brizu_cadastro_ligar_canal, ao confirmar o e-mail) a ligava à conta de
  -- quem agendou. Só a ficha nova nasce com os dados do pedido.
  -- Ficha CRIADA aqui com quem agenda logado (a rota validou o token e
  -- book_appointment_guest_com_reserva marcou brizu.agendamento_conta) nasce
  -- ligada à conta SÓ quando o telefone do pedido é o telefone PROVADO da
  -- própria conta: prova de envio gravada para o valor ATUAL
  -- (private.brizu_cadastro_tem_prova, a mesma regra da ligação vigente,
  -- 20261124002130: carimbo *_sent_at sozinho não basta), comparado na forma
  -- nacional (brizu_cadastro_fone_nacional). Sem essa prova a ficha nasce sem conta: o token
  -- prova a conta, não o telefone digitado, e ligar sem prova deixava um
  -- usuário logado tomar o telefone de outra pessoa nesta loja (ela passava a
  -- receber phone_linked_to_account, e a reserva dela pelo WhatsApp caía na
  -- ficha ligada a ele). Achado ALTO do DeepSeek, rodada r4-2; decisão do
  -- orquestrador, 2026-12-09. Se a conta já tem ficha NESTA loja (outro
  -- telefone), a nova nasce sem conta, como antes (clients_shop_auth_user_uniq).
  -- O gatilho zz_brizu_ficha_liga_conta (ligação pelo e-mail do pedido) não
  -- liga esta ficha: só age com auth.uid() igual à conta achada, e esta função
  -- só é executável por service_role (a rota chama pelo supabaseAdmin, sem
  -- sessão de usuário: auth.uid() nulo). Rodada r4-3, achado do Codex; a
  -- verificação agendamento-cliente-com-conta cobre (caso 8d).
  -- 20261124002390 (decisão Q2 da F23): a ficha NOVA criada por conta logada
  -- com telefone SEM prova nasce sem e-mail: o e-mail da conta não vai para a
  -- ficha de um número que ela não provou ser dela (e a ligação por canal não
  -- tem por onde religá-la depois). Sem login, o e-mail digitado entra, como
  -- antes.
  IF _client IS NULL THEN
    _fone_provado := _conta_logada IS NOT NULL
                  AND EXISTS (
                    SELECT 1 FROM auth.users u
                     WHERE u.id = _conta_logada
                       AND u.phone_confirmed_at IS NOT NULL
                       AND u.deleted_at IS NULL
                       AND NOT coalesce(u.is_anonymous, false)
                       AND u.is_sso_user IS NOT TRUE
                       AND private.brizu_cadastro_fone_da_conta(u.phone) = _fone
                       AND private.brizu_cadastro_tem_prova(u.id, 'phone', _fone));
    INSERT INTO public.clients (shop_id, name, phone, email, user_id, auth_user_id)
    VALUES (_shop_id, _guest_name, _fone,
            CASE WHEN _conta_logada IS NOT NULL AND NOT _fone_provado THEN NULL
                 ELSE _normalized_email END,
            NULL,
            CASE WHEN _fone_provado
                  AND NOT EXISTS (
                    SELECT 1 FROM public.clients c
                     WHERE c.shop_id = _shop_id AND c.auth_user_id = _conta_logada)
                 THEN _conta_logada END)
    RETURNING id INTO _client;
  END IF;

  INSERT INTO public.appointments (
    shop_id, professional_id, service_id, client_id,
    starts_at, ends_at, status, price, notes, agendado_por
  ) VALUES (
    _shop_id, _professional_id, _service_id, _client,
    _starts_at, _ends_at, 'pending', _validation.authoritative_price,
    nullif(left(trim(coalesce(_notes, '')), 500), ''),
    -- 20261124002330: quem agendou logado vê, remarca e cancela pelo /app
    -- (eh_agendamento_do_usuario) sem ganhar a ficha; WhatsApp e visitante: NULL
    _agendado_por
  ) RETURNING id INTO _appointment;
  -- 20261124001760: sinal explícito de "reserva criada NESTA chamada" para quem
  -- envolve esta função (book_appointment_guest_com_reserva), só nesta
  -- transação; desfeito junto se o bloco abaixo cair na exceção
  PERFORM set_config('brizu.reserva_criada', _appointment::text, true);

  IF _idempotency_key IS NOT NULL THEN
    INSERT INTO public.idempotency_keys (
      key, scope, response_status, response_body, expires_at
    ) VALUES (
      _idempotency_key,
      'public_booking',
      201,
      jsonb_build_object(
        'ok', true,
        'appointment_id', _appointment,
        'client_id', _client,
        'error', NULL,
        'request_hash', _request_hash,
        -- 20261124001760: a loja da reserva (a chave é global)
        'shop_id', _shop_id
      ),
      now() + interval '24 hours'
    );
  END IF;

  RETURN QUERY SELECT true, _appointment, _client, NULL::text;
EXCEPTION
  WHEN unique_violation OR exclusion_violation THEN
    -- duas primeiras reservas simultâneas com o mesmo telefone novo: a segunda
    -- bate no índice do telefone; isso não é horário ocupado, é tentar de novo
    GET STACKED DIAGNOSTICS _restricao = CONSTRAINT_NAME;
    -- clients_shop_auth_user_uniq: duas fichas novas da mesma conta ao mesmo
    -- tempo nesta loja; também é tentar de novo
    -- 20261124002390: o único do telefone passou a ser clients_shop_fone_nacional_uniq
    IF _restricao IN ('clients_shop_fone_nacional_uniq', 'clients_shop_auth_user_uniq') THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'client_conflict'::text;
    ELSE
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'slot_taken'::text;
    END IF;
END;
$function$;

COMMIT;
