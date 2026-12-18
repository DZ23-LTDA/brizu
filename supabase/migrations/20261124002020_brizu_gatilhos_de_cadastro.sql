-- Gatilhos de cadastro em auth.users que a consolidada perdeu (decisão do
-- orquestrador, 2026-12-03).
--
-- A consolidada 20261124000000_brizu_schema_inicial.sql traz
-- public.handle_new_user(), public.link_clients_to_auth_user() e
-- public.link_newly_verified_auth_user() (:9468), mas o dump do schema public
-- não leva gatilho de tabela do schema auth. No legado
-- (supabase/migrations-legado/20260921130000_preserve_cloud_identity_hardening.sql:248-256)
-- existiam dois:
--   * on_auth_user_created (AFTER INSERT): cria profiles e user_roles e liga o
--     cliente já cadastrado na loja à conta nova;
--   * dz23_identity_verified (AFTER UPDATE OF email_confirmed_at,
--     phone_confirmed_at): liga o cliente quando o e-mail ou o telefone é
--     confirmado depois do cadastro.
-- Efeito: conta nova sem profiles, sem user_roles e sem a ligação ao cliente.
-- ATENÇÃO numa futura reconsolidação: os gatilhos em auth.users e a rotina do
-- pg_cron desta migração não saem num dump do schema public; esta migração
-- (ou o equivalente) precisa ser levada junto, senão o defeito volta.
--
-- Deploy (aval do orquestrador, r16): o retroativo trava public.user_roles
-- (SHARE ROW EXCLUSIVE) e as contas candidatas (FOR KEY SHARE). Um cadastro
-- concorrente não entra no ciclo (a conta nova, ainda não gravada, não está no
-- conjunto lido); o único ciclo possível é com a EXCLUSÃO concorrente de uma
-- conta sem papel durante o deploy, e o efeito é 40P01 em uma das duas. A
-- migração é idempotente (IF NOT EXISTS, CREATE OR REPLACE, ON CONFLICT; a
-- prova a aplica de novo sobre o banco já migrado) e pode ser rodada de novo.
--
-- is_sso_user = true é só da conta de SSO corporativo (SAML), que pode repetir
-- e-mail; o OAuth (google, apple) grava is_sso_user = false (a prova cria a
-- conta Google como o GoTrue grava, com a identidade em auth.identities).
--
-- Levantamento do legado contra a consolidada (auth e storage):
--   * gatilhos em auth.*: só os dois acima, e os dois voltam aqui;
--   * gatilhos em storage.*: nenhum do projeto (os que existem são do próprio
--     Storage);
--   * políticas de storage.objects no fim do legado: as nove "DZ23
--     shop-assets/before-after" já estão na consolidada; as de blog-covers e
--     whatsapp-media foram apagadas em 20260926190000 (buckets só do servidor);
--     as de "client-photos" ("Client/Shop Access client-photos" e
--     client_photos_member_*) apontam para um bucket que o legado nunca criou
--     e que foi substituído por fotos-clientes (20261124002010, foto de
--     perfil). Nenhuma volta.
--
-- Revisão de handle_new_user antes de religar (quem se cadastra controla
-- raw_user_meta_data):
--   * papel e loja NUNCA vêm do metadado: os papéis iniciais são fixos, 'user'
--     e 'customer' (os dois sem privilégio: nenhuma política nem função os
--     usa para liberar acesso; excluir_conta_de_cliente os trata como "não é
--     equipe"); role, shop_id, flow, shop_name e afins do metadado são
--     ignorados. A loja nasce pelo cadastro de negócio, não pelo gatilho;
--   * nome: sem caracteres de controle e sem marcação (<...>, < e > soltos),
--     espaços colapsados, no máximo 120;
--   * telefone: só dígitos, de 10 a 13; fora disso, nulo. Na ligação, os dois
--     lados vão para a forma nacional (o Auth grava 55 + DDD + número; a ficha
--     da loja, DDD + número);
--   * avatar_url: só do OAuth da lista (google, apple) e só do host de fotos do
--     Google (googleusercontent.com), https://, no máximo 2048; senão nulo (no
--     cadastro de e-mail quem preenche é a própria pessoa; a foto própria é a
--     do 20261124002010);
--   * SECURITY DEFINER com dono postgres, search_path fixo, ON CONFLICT DO
--     NOTHING; ninguém além do dono executa as funções.
--
-- Ligação ao cliente: "confirmado" em auth.users NÃO prova posse do canal
-- quando o Auth confirma sozinho (confirmação automática de e-mail ou SMS: o
-- padrão do Supabase local, e o banco não consegue garantir que a produção
-- está diferente). Com ela, um cadastro com o e-mail de um cliente, ou um
-- telefone acrescentado pelo updateUser, chega "confirmado" sem prova nenhuma.
-- E public.link_clients_to_auth_user liga e-mail e telefone juntos (um telefone
-- confirmado sozinho entraria junto). Então a ligação passa a ser POR CANAL
-- (private.brizu_cadastro_ligar_canal: a mesma regra estrita — só um cliente
-- compatível por loja, ainda sem conta, na mesma trava consultiva) e só com
-- evidência:
--   * no cadastro, só OAuth de lista fechada (google, apple: o provedor
--     verificou o e-mail) liga o e-mail; provedor desconhecido não liga;
--   * depois do cadastro (gatilho dz23_identity_verified, em UPDATE de
--     email_confirmed_at, phone_confirmed_at, email ou phone):
--       - e-mail liga só na PRIMEIRA confirmação, com confirmation_sent_at e o
--         mesmo e-mail de antes; TROCA de e-mail nunca liga (o link vai para o
--         e-mail novo e qualquer um que clica confirma: quem pediu a troca,
--         com a sessão, não prova nada) e deixa o canal "requer prova nova";
--       - telefone liga com código enviado por SMS para ESSE número e digitado
--         na sessão (confirmation_sent_at no cadastro por telefone, ou
--         phone_change_sent_at com phone_change igual ao novo); trocado sem
--         código, "requer prova nova";
--       - código enviado para um valor e confirmado em outro não liga.
--   * ficha em conflito (um canal dela pertence a OUTRA conta confirmada, por
--     exemplo e-mail de A e telefone de B) não liga por nenhum caminho
--     (gatilho da ficha, ligar_canal, rotina); fica para a conciliação manual.
--         Confirmação automática não preenche esses campos, então nunca liga;
--   * conta COM senha não liga sozinha nem com o link confirmado (decisão do
--     orquestrador, opção A): alguém pode cadastrar o e-mail da vítima com uma
--     senha própria e a vítima clicar no link (pré-sequestro). Fica pendente
--     com o motivo "requer prova nova", fora da rotina, até o lote "vincular
--     minha ficha" (código na hora, dentro da sessão, com limite de pedidos);
--   * ficha criada (ou com e-mail/telefone trocado) DEPOIS da conta: o
--     gatilho zz_brizu_ficha_liga_conta em public.clients liga a ficha à conta
--     confirmada SEM senha do mesmo e-mail/telefone, com as mesmas regras
--     (detalhes no próprio gatilho);
--   * public.link_clients_to_auth_user (a antiga, que junta os canais) fica só
--     para o dono: ninguém a chama, e a consolidada dava EXECUTE a service_role;
--   * dois ou mais clientes compatíveis na mesma loja: nenhum é ligado (regra
--     já existente) e a conta fica pendente com o motivo "ambiguo", até a loja
--     juntar o cadastro duplicado.
-- A ligação é de melhor esforço e durável: um erro nela não derruba o cadastro
-- nem a confirmação; vira pendência em private.brizu_cadastro_ligacao_pendente
-- (conta, canal, tentativas, SQLSTATE e mensagem), que a rotina
-- brizu-religar-cadastros tenta de novo a cada 10 minutos; com 50 falhas ela
-- desiste e marca desistiu_em (fila morta visível, com aviso; reabrir à mão,
-- ver o handoff). O caso "ambiguo" não gasta tentativa: segue até a loja
-- resolver. Pendência que liga (ou que não tem cliente a ligar) sai da tabela.
--
-- Retroativo, no fim desta mesma transação (atômico): quem já existe sem
-- profiles ganha a linha (com o mesmo saneamento); depois, os candidatos sem
-- papel são lidos fora da trava e, sob a trava SHARE ROW EXCLUSIVE de
-- user_roles (quem insere papel espera até o COMMIT), reconferidos e quem não
-- tem NENHUM papel ganha 'user' e 'customer'.
-- Nenhum papel existente é tocado e ninguém é promovido. Contas OAuth da lista
-- já confirmadas e ainda sem cliente ligado entram na fila de ligação (a
-- rotina liga fora da trava). Contas antigas de e-mail/telefone NÃO são
-- ligadas automaticamente (não há como saber, pelo banco, se a confirmação
-- delas foi real): conciliação manual, registrada como pendência do lote.
BEGIN;

-- ── saneamento do metadado ──────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION private.brizu_cadastro_nome(_meta jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $$
  -- sem caracteres de controle, sem marcação (<...> e < > soltos): o nome
  -- aparece para a equipe e em avisos
  SELECT left(btrim(regexp_replace(regexp_replace(regexp_replace(regexp_replace(
           coalesce(_meta ->> 'full_name', _meta ->> 'name', ''),
           '<[^>]*>', ' ', 'g'), '[<>]', ' ', 'g'),
           '[[:cntrl:]]', ' ', 'g'), '\s+', ' ', 'g')), 120)
$$;

-- telefone na forma NACIONAL (DDD + número): o Auth grava E.164 sem o + (55
-- na frente) e a ficha da loja guarda o nacional; os dois lados passam por aqui
CREATE OR REPLACE FUNCTION private.brizu_cadastro_fone_nacional(_fone text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $$
  SELECT nullif(CASE WHEN d ~ '^55[0-9]{10,11}$' THEN substr(d, 3) ELSE d END, '')
    FROM (SELECT regexp_replace(coalesce(_fone, ''), '[^0-9]', '', 'g') AS d) AS t
$$;

CREATE OR REPLACE FUNCTION private.brizu_cadastro_telefone(_meta jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $$
  SELECT CASE WHEN length(d) BETWEEN 10 AND 13 THEN d END
    FROM (SELECT regexp_replace(coalesce(_meta ->> 'phone', ''), '[^0-9]', '', 'g') AS d) AS t
$$;

CREATE OR REPLACE FUNCTION private.brizu_cadastro_avatar(_meta jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $$
  -- só a foto do próprio provedor (Google), nunca um endereço qualquer
  SELECT CASE WHEN a ~ '^https://([a-z0-9-]+\.)*googleusercontent\.com/[A-Za-z0-9._~/%+=:@-]*$'
               AND length(a) <= 2048 THEN a END
    FROM (SELECT _meta ->> 'avatar_url' AS a) AS t
$$;

-- OAuth que verifica o e-mail: lista FECHADA; provedor desconhecido não conta
CREATE OR REPLACE FUNCTION private.brizu_cadastro_oauth_confiavel(_app_meta jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $$
  SELECT coalesce(_app_meta ->> 'provider', '') IN ('google', 'apple')
$$;

-- evidência de posse do canal guardada pelo próprio Auth (a mesma regra do
-- gatilho dz23_identity_verified): e-mail = OAuth da lista ou confirmação de
-- um link enviado (confirmation_sent_at); telefone = código enviado no
-- cadastro por telefone (confirmation_sent_at, conta sem e-mail) ou na troca
-- (phone_change_sent_at). A confirmação automática não preenche *_sent_at,
-- então conta "confirmada" sozinha nunca conta como prova.
CREATE OR REPLACE FUNCTION private.brizu_cadastro_canal_provado(
  _canal text, _app_meta jsonb, _email text, _confirmation_sent_at timestamptz, _phone_change_sent_at timestamptz
) RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $$
  SELECT CASE _canal
    WHEN 'email' THEN private.brizu_cadastro_oauth_confiavel(_app_meta) OR _confirmation_sent_at IS NOT NULL
    WHEN 'phone' THEN (_confirmation_sent_at IS NOT NULL AND coalesce(_email, '') = '')
                      OR _phone_change_sent_at IS NOT NULL
    ELSE false END
$$;

-- ── ligação ao cliente por UM canal ─────────────────────────────────────────
-- devolve quantos clientes ligou e em quantas lojas havia MAIS DE UM cliente
-- compatível (ambíguo: não liga nenhum deles; vira pendência para a loja
-- resolver o cadastro duplicado)
-- (a assinatura de duas colunas, das rodadas anteriores, sai: um só ponto de ligação)
DROP FUNCTION IF EXISTS private.brizu_cadastro_ligar_canal(uuid, text);
-- _ate: só fichas criadas até esse instante (a rotina passa o momento da
-- prova; quem tem prova nova passa nulo). Ficha criada depois da prova por
-- anon ou pela equipe não é ligada pela rotina (decisão B do orquestrador).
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
              THEN private.brizu_cadastro_fone_nacional(u.phone) END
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
       AND (_ate IS NULL OR c.created_at <= _ate)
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
                  AND o.phone IN ('55' || private.brizu_cadastro_fone_nacional(c.phone),
                                  private.brizu_cadastro_fone_nacional(c.phone))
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
       AND (_ate IS NULL OR c.created_at <= _ate)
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
                  AND o.phone IN ('55' || private.brizu_cadastro_fone_nacional(c.phone),
                                  private.brizu_cadastro_fone_nacional(c.phone))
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

-- ── melhor esforço com pendência durável ────────────────────────────────────
CREATE TABLE IF NOT EXISTS private.brizu_cadastro_ligacao_pendente (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  canal text NOT NULL CHECK (canal IN ('email', 'phone')),
  tentativas integer NOT NULL DEFAULT 0,
  ultimo_erro text,
  criado_em timestamptz NOT NULL DEFAULT now(),
  atualizado_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, canal)
);
COMMENT ON TABLE private.brizu_cadastro_ligacao_pendente IS
  'Ligações conta-cliente que falharam ou ainda não rodaram; a rotina brizu-religar-cadastros tenta de novo, até 50 tentativas (20261124002020).';
-- desistência explícita: com 50 falhas a rotina para e marca desistiu_em (fila
-- morta visível; reabrir = zerar tentativas e desistiu_em, ver o handoff)
ALTER TABLE private.brizu_cadastro_ligacao_pendente ADD COLUMN IF NOT EXISTS desistiu_em timestamptz;
-- o valor provado (e-mail em minúsculas ou telefone nacional) no momento da
-- prova: se a conta trocar de e-mail/telefone sem nova prova, a pendência cai
-- e nada é ligado pelo valor novo
ALTER TABLE private.brizu_cadastro_ligacao_pendente ADD COLUMN IF NOT EXISTS valor text;
REVOKE ALL ON TABLE private.brizu_cadastro_ligacao_pendente FROM PUBLIC, anon, authenticated, service_role;
-- a rotina só olha as pendências vivas; as desistidas ("requer prova nova")
-- crescem com o tempo e ficam fora do índice
CREATE INDEX IF NOT EXISTS brizu_cadastro_ligacao_pendente_vivas_idx
  ON private.brizu_cadastro_ligacao_pendente (atualizado_em)
  WHERE desistiu_em IS NULL;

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
                ELSE private.brizu_cadastro_fone_nacional(u.phone) END
      INTO _valor
      FROM auth.users AS u WHERE u.id = _user_id;
    -- ordem única de travas, a MESMA da confirmação do Auth (que já entra
    -- segurando a linha da conta e depois grava a pendência): primeiro a
    -- conta (FOR SHARE: uma senha nova concorrente espera o fim desta
    -- transação), depois a consultiva da conta (a mesma de ligar_canal,
    -- ficha_decidir e link_clients_to_auth_user), por último a linha da
    -- pendência. Assim a rotina nunca segura a pendência esperando a conta
    -- (o impasse com a marca "requer prova nova" da confirmação some na origem)
    SELECT coalesce(u.encrypted_password, '') <> '',
           -- conta de SSO corporativo nunca é alvo da ligação (pode repetir
           -- e-mail), qualquer que seja o provedor no metadado
           u.deleted_at IS NOT NULL OR coalesce(u.is_anonymous, false) OR u.is_sso_user IS TRUE
      INTO _com_senha, _fora
      FROM auth.users AS u WHERE u.id = _user_id
       FOR SHARE OF u;
    _existe := FOUND;
    PERFORM pg_advisory_xact_lock(hashtextextended('dz23-client-link:' || _user_id::text, 0));
    SELECT p.criado_em INTO _criado FROM private.brizu_cadastro_ligacao_pendente AS p
      WHERE p.user_id = _user_id AND p.canal = _canal
      FOR UPDATE;
    _achou := FOUND;
    -- pela rotina (sem prova nova) só se a pendência ainda existe: se outra
    -- execução já a resolveu ou apagou, nada a fazer
    IF NOT coalesce(_com_prova, false) AND NOT _achou THEN
      PERFORM set_config('lock_timeout', _lt, true);
      RETURN 0;
    END IF;
    -- pendência desistida (50 falhas ou "requer prova nova") só volta pela
    -- reabertura manual: nenhum caminho (rotina, gatilho de Auth) tenta por conta
    IF EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente AS p
                WHERE p.user_id = _user_id AND p.canal = _canal AND p.desistiu_em IS NOT NULL) THEN
      PERFORM set_config('lock_timeout', _lt, true);
      RETURN 0;
    END IF;
    -- a conta conferida com a linha segura (lida acima): conta que ganhou
    -- senha depois da pendência não liga sozinha (opção A) e passa a "requer
    -- prova nova"; conta apagada ou anônima só perde a pendência
    IF NOT _existe OR _fora THEN
      DELETE FROM private.brizu_cadastro_ligacao_pendente WHERE user_id = _user_id AND canal = _canal;
      PERFORM set_config('lock_timeout', _lt, true);
      RETURN 0;
    END IF;
    IF _com_senha THEN
      PERFORM private.brizu_cadastro_requer_prova_nova(_user_id, _canal, 'conta com senha');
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
      -- até a loja juntar o cadastro duplicado (a rotina tenta de novo; não
      -- gasta tentativa e zera as falhas anteriores)
      INSERT INTO private.brizu_cadastro_ligacao_pendente AS p (user_id, canal, tentativas, ultimo_erro, valor)
      VALUES (_user_id, _canal, 0, format('ambiguo: %s loja(s) com mais de um cliente compatível', _amb), _valor)
      ON CONFLICT (user_id, canal) DO UPDATE
        SET tentativas = 0, ultimo_erro = EXCLUDED.ultimo_erro, atualizado_em = now(),
            valor = coalesce(p.valor, EXCLUDED.valor);
    ELSE
      -- ligou, ou não havia cliente a ligar: nada mais a tentar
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
      -- nem a pendência entrou: o cadastro/confirmação segue; sobra o aviso no
      -- log (a conciliação manual do handoff acha a conta)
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

CREATE OR REPLACE FUNCTION private.brizu_cadastro_religar_pendentes(_limite integer DEFAULT 200)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _lista jsonb;
  _p record;
  _total integer := 0;
BEGIN
  -- a lista é fixada antes do laço (o laço atualiza a própria fila)
  SELECT coalesce(jsonb_agg(jsonb_build_object('u', q.user_id, 'c', q.canal)), '[]'::jsonb) INTO _lista
    FROM (SELECT p.user_id, p.canal FROM private.brizu_cadastro_ligacao_pendente AS p
           WHERE p.desistiu_em IS NULL AND p.tentativas < 50
           ORDER BY p.atualizado_em, p.user_id, p.canal
           LIMIT greatest(coalesce(_limite, 200), 1)) AS q;
  FOR _p IN SELECT (e ->> 'u')::uuid AS user_id, e ->> 'c' AS canal FROM jsonb_array_elements(_lista) AS e
  LOOP
    -- cada pendência isolada: um erro numa não impede as outras da rodada
    BEGIN
      _total := _total + private.brizu_cadastro_ligar(_p.user_id, _p.canal);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'brizu_cadastro: rotina não conseguiu tratar a pendência (%) da conta % (%)', _p.canal, _p.user_id, SQLSTATE;
    END;
  END LOOP;
  RETURN _total;
END;
$$;

-- ── cadastro: perfil, papéis fixos e (só OAuth da lista) ligação ────────────
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  INSERT INTO public.profiles (id, full_name, phone, avatar_url)
  VALUES (NEW.id,
          private.brizu_cadastro_nome(NEW.raw_user_meta_data),
          private.brizu_cadastro_telefone(NEW.raw_user_meta_data),
          -- avatar só do OAuth da lista (no cadastro de e-mail, quem preenche é
          -- a própria pessoa; a foto própria é a do 20261124002010)
          CASE WHEN private.brizu_cadastro_oauth_confiavel(NEW.raw_app_meta_data)
               THEN private.brizu_cadastro_avatar(NEW.raw_user_meta_data) END)
  ON CONFLICT (id) DO NOTHING;

  -- papéis fixos e sem privilégio; NADA do metadado decide papel ou loja
  INSERT INTO public.user_roles (user_id, role)
  VALUES (NEW.id, 'user'::public.app_role), (NEW.id, 'customer'::public.app_role)
  ON CONFLICT (user_id, role) DO NOTHING;

  -- só OAuth da lista liga no cadastro, e só pelo e-mail (confirmação
  -- automática de e-mail/telefone não prova posse do canal)
  IF NEW.email_confirmed_at IS NOT NULL AND NEW.is_sso_user IS NOT TRUE
     AND private.brizu_cadastro_oauth_confiavel(NEW.raw_app_meta_data) THEN
    -- (OAuth com senha gravada, por exemplo criado pelo painel: a mesma regra
    -- da confirmação, requer prova nova)
    IF coalesce(NEW.encrypted_password, '') <> '' THEN
      PERFORM private.brizu_cadastro_requer_prova_nova(NEW.id, 'email', 'conta com senha');
    ELSE
      PERFORM private.brizu_cadastro_ligar(NEW.id, 'email', true);
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- conta COM senha: a confirmação não prova que quem conhece a senha é o dono
-- do e-mail/telefone (pré-sequestro: alguém cadastra o e-mail da vítima com
-- uma senha própria e a vítima clica no link). Não liga; fica pendente com o
-- motivo "requer prova nova", fora da rotina (desistiu_em preenchido), até o
-- fluxo "vincular minha ficha" (código na hora, dentro da sessão) existir.
-- A marca é a BARREIRA da ligação depois de uma troca (o carimbo de envio
-- antigo continua preenchido): não pode ser engolida. Falha transitória
-- (impasse, trava esgotada, serialização) tenta de novo, até 10 vezes, cada
-- uma num subbloco próprio; qualquer outro erro, ou as 10 esgotadas, propaga
-- e a confirmação falha fechada (decisão do orquestrador, r17, opção B).
CREATE OR REPLACE FUNCTION private.brizu_cadastro_requer_prova_nova(_user_id uuid, _canal text, _motivo text DEFAULT 'conta com senha')
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _vez integer := 0;
BEGIN
  LOOP
    _vez := _vez + 1;
    BEGIN
      INSERT INTO private.brizu_cadastro_ligacao_pendente AS p (user_id, canal, tentativas, ultimo_erro, desistiu_em)
      VALUES (_user_id, _canal, 0, 'requer prova nova: ' || coalesce(_motivo, 'conta com senha'), now())
      ON CONFLICT (user_id, canal) DO UPDATE
        SET ultimo_erro = EXCLUDED.ultimo_erro, desistiu_em = coalesce(p.desistiu_em, now()), atualizado_em = now();
      RETURN;
    EXCEPTION WHEN deadlock_detected OR lock_not_available OR serialization_failure THEN
      IF _vez >= 10 THEN
        RAISE;
      END IF;
      RAISE WARNING 'brizu_cadastro: marca "requer prova nova" (%) da conta % caiu em % na tentativa %; tentando de novo',
        _canal, _user_id, SQLSTATE, _vez;
    END;
    -- espera crescente (0,1 s a 0,9 s; 4,5 s no total): dá tempo de o outro
    -- lado (a rotina tem 3 s de trava) desistir e soltar a linha
    PERFORM pg_sleep(0.1 * _vez);
  END LOOP;
END;
$$;

-- confirmação depois do cadastro: só com evidência de que o Auth mandou um
-- link/código para aquele mesmo e-mail/telefone, e só para conta SEM senha
-- (código ou link mágico: só o dono do canal entra)
CREATE OR REPLACE FUNCTION public.link_newly_verified_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _com_senha boolean := coalesce(NEW.encrypted_password, '') <> '';
BEGIN
  -- troca de e-mail ou de telefone em QUALQUER passo (inclusive antes da
  -- confirmação, numa troca em duas etapas): o carimbo de envio antigo
  -- (confirmation_sent_at) era do valor antigo e não prova o novo. O canal fica
  -- "requer prova nova" já na troca, e toda ligação posterior o respeita. Só a
  -- troca de telefone confirmada no MESMO UPDATE com o código enviado para o
  -- número novo (phone_change_sent_at + phone_change) prova o telefone.
  IF nullif(OLD.email, '') IS NOT NULL
     AND lower(OLD.email) IS DISTINCT FROM lower(coalesce(NEW.email, '')) THEN
    PERFORM private.brizu_cadastro_requer_prova_nova(NEW.id, 'email', 'troca de e-mail');
  END IF;
  IF nullif(regexp_replace(coalesce(OLD.phone, ''), '[^0-9]', '', 'g'), '') IS NOT NULL
     AND regexp_replace(coalesce(OLD.phone, ''), '[^0-9]', '', 'g') IS DISTINCT FROM regexp_replace(coalesce(NEW.phone, ''), '[^0-9]', '', 'g')
     AND NOT (NEW.phone_confirmed_at IS NOT NULL
              AND OLD.phone_change_sent_at IS NOT NULL AND nullif(OLD.phone_change, '') IS NOT NULL
              AND regexp_replace(OLD.phone_change, '[^0-9]', '', 'g') = regexp_replace(coalesce(NEW.phone, ''), '[^0-9]', '', 'g')) THEN
    PERFORM private.brizu_cadastro_requer_prova_nova(NEW.id, 'phone', 'troca de telefone sem código');
  END IF;
  -- e-mail
  IF NEW.email_confirmed_at IS NOT NULL THEN
    IF OLD.email_confirmed_at IS NULL
       AND OLD.confirmation_sent_at IS NOT NULL AND OLD.email IS NOT NULL
       AND lower(OLD.email) = lower(NEW.email) THEN
      -- primeira confirmação do MESMO e-mail que recebeu o link do cadastro
      IF _com_senha THEN
        PERFORM private.brizu_cadastro_requer_prova_nova(NEW.id, 'email', 'conta com senha');
      ELSE
        PERFORM private.brizu_cadastro_ligar(NEW.id, 'email', true);
      END IF;
    ELSIF lower(coalesce(OLD.email, '')) IS DISTINCT FROM lower(coalesce(NEW.email, '')) THEN
      -- troca de e-mail: o link vai para o e-mail novo e QUALQUER UM que clica
      -- confirma; quem pediu a troca (e tem a sessão) não prova nada. Não liga;
      -- o canal fica "requer prova nova" (o gatilho da ficha respeita)
      PERFORM private.brizu_cadastro_requer_prova_nova(NEW.id, 'email', 'troca de e-mail');
    END IF;
  END IF;
  -- telefone
  IF NEW.phone_confirmed_at IS NOT NULL THEN
    IF (OLD.phone_confirmed_at IS NULL
        -- (confirmation_sent_at prova o telefone só no cadastro POR telefone:
        -- em conta com e-mail ele é o carimbo do link do e-mail)
        AND OLD.confirmation_sent_at IS NOT NULL AND coalesce(OLD.email, '') = ''
        AND OLD.phone IS NOT NULL
        AND regexp_replace(OLD.phone, '[^0-9]', '', 'g') = regexp_replace(coalesce(NEW.phone, ''), '[^0-9]', '', 'g'))
       OR (regexp_replace(coalesce(OLD.phone, ''), '[^0-9]', '', 'g') IS DISTINCT FROM regexp_replace(coalesce(NEW.phone, ''), '[^0-9]', '', 'g')
           AND OLD.phone_change_sent_at IS NOT NULL AND nullif(OLD.phone_change, '') IS NOT NULL
           AND regexp_replace(OLD.phone_change, '[^0-9]', '', 'g') = regexp_replace(coalesce(NEW.phone, ''), '[^0-9]', '', 'g')) THEN
      -- código enviado por SMS para ESSE telefone e digitado na sessão (no
      -- cadastro ou na troca): prova o telefone
      IF _com_senha THEN
        PERFORM private.brizu_cadastro_requer_prova_nova(NEW.id, 'phone', 'conta com senha');
      ELSE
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

-- ── ficha criada (ou com e-mail/telefone trocado) DEPOIS da conta ───────────
-- Decisão do orquestrador (opção 1, restrita pela decisão B da r15): só
-- quando quem grava a ficha é o PRÓPRIO titular logado (auth.uid() = a
-- conta); anon e equipe não ligam. A ficha nova procura a conta já
-- confirmada do mesmo e-mail/telefone e liga, com as mesmas regras:
--   * só conta confirmada SEM senha (código ou link mágico; OAuth não tem
--     senha), não anônima, não apagada; conta com senha continua pelo
--     "vincular minha ficha";
--   * ficha única por loja: outra ficha compatível sem conta na mesma loja =
--     ambígua (nenhuma liga; pendência "ambiguo"); a conta que já tem ficha na
--     loja não ganha outra;
--   * a mesma trava consultiva da ligação, lock_timeout curto;
--   * a busca da conta é por IGUALDADE nos índices únicos de auth.users
--     (users_email_partial_key, users_phone_key), sem função na coluna: este é
--     o caminho quente do agendamento público;
--   * é BEFORE e só preenche NEW.auth_user_id da própria linha (um UPDATE
--     depois seria desfeito por clients_self_update_guard quando quem agenda é
--     anon/authenticated); o nome "zz_" a põe por último entre os BEFORE;
--   * erro NUNCA derruba a gravação da ficha: vira pendência durável (quando a
--     conta já é conhecida) e WARNING.
-- A decisão (depois de achada a conta) fica numa função à parte.
CREATE OR REPLACE FUNCTION private.brizu_cadastro_ficha_decidir(
  _shop uuid, _ficha uuid, _ficha_user uuid, _uid uuid, _canal text, _email text, _fone text
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  -- a mesma trava consultiva de toda ligação desta conta
  PERFORM pg_advisory_xact_lock(hashtextextended('dz23-client-link:' || _uid::text, 0));
  -- depois da trava, a conta é conferida DE NOVO, com a linha segura (FOR
  -- SHARE: uma senha, troca ou exclusão concorrente espera o fim desta
  -- transação): troca de e-mail/telefone, senha nova, exclusão ou canal sem
  -- evidência de posse não ligam a ficha
  IF NOT EXISTS (
    SELECT 1 FROM auth.users AS u
     WHERE u.id = _uid
       AND coalesce(u.encrypted_password, '') = ''
       AND u.deleted_at IS NULL AND NOT coalesce(u.is_anonymous, false)
       AND private.brizu_cadastro_canal_provado(_canal, u.raw_app_meta_data, u.email,
             u.confirmation_sent_at, u.phone_change_sent_at)
       AND ((_canal = 'email' AND u.email_confirmed_at IS NOT NULL AND u.email = _email)
         OR (_canal = 'phone' AND u.phone_confirmed_at IS NOT NULL
             AND private.brizu_cadastro_fone_nacional(u.phone) = _fone))
       FOR SHARE OF u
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
    -- titular, logado (auth.uid() = a conta achada). Ficha criada por anon
    -- (agendamento público) ou pela equipe da loja não liga, nem depois pela
    -- rotina; fica para o fluxo "vincular minha ficha".
    _sessao := auth.uid();
    IF _sessao IS NULL THEN
      PERFORM set_config('lock_timeout', _lt, true);
      RETURN NEW;
    END IF;
    _email := nullif(lower(btrim(NEW.email)), '');
    _fone := private.brizu_cadastro_fone_nacional(NEW.phone);
    -- os DOIS canais são resolvidos: e-mail por igualdade em
    -- users_email_partial_key (o Auth grava em minúsculas); telefone por
    -- igualdade em users_phone_key nas duas formas (o Auth grava 55 + DDD +
    -- número; duas contas = nenhuma)
    IF _email IS NOT NULL THEN
      SELECT u.id INTO _uid_email
        FROM auth.users AS u
       WHERE u.email = _email AND u.is_sso_user = false
         AND u.email_confirmed_at IS NOT NULL
         AND coalesce(u.encrypted_password, '') = ''
         AND private.brizu_cadastro_canal_provado('email', u.raw_app_meta_data, u.email,
               u.confirmation_sent_at, u.phone_change_sent_at)
         AND u.deleted_at IS NULL AND NOT coalesce(u.is_anonymous, false);
    END IF;
    IF _fone IS NOT NULL THEN
      SELECT count(*), min(u.id::text)::uuid INTO _n, _uid_fone
        FROM auth.users AS u
       WHERE u.phone IN ('55' || _fone, _fone)
         AND u.phone_confirmed_at IS NOT NULL
         AND coalesce(u.encrypted_password, '') = ''
         AND private.brizu_cadastro_canal_provado('phone', u.raw_app_meta_data, u.email,
               u.confirmation_sent_at, u.phone_change_sent_at)
         AND u.deleted_at IS NULL AND NOT coalesce(u.is_anonymous, false);
      IF _n <> 1 THEN _uid_fone := NULL; END IF;
    END IF;
    IF _uid_email IS NOT NULL THEN
      _uid := _uid_email; _canal := 'email';
    ELSIF _uid_fone IS NOT NULL THEN
      _uid := _uid_fone; _canal := 'phone';
    END IF;
    -- identidade em conflito: um canal da ficha pertence a OUTRA conta
    -- confirmada, com ou sem senha, inclusive de SSO corporativo (SSO nunca é
    -- alvo da ligação, mas conta como dona do canal) (ex.: e-mail de A e
    -- telefone de B). Não
    -- liga ninguém; fica para a conciliação manual.
    IF _uid IS NOT NULL AND EXISTS (
         SELECT 1 FROM auth.users AS o
          WHERE o.id <> _uid AND o.deleted_at IS NULL
            AND ((_email IS NOT NULL AND o.email = _email
                  AND o.email_confirmed_at IS NOT NULL)
              OR (_fone IS NOT NULL AND o.phone IN ('55' || _fone, _fone)
                  AND o.phone_confirmed_at IS NOT NULL))) THEN
      RAISE WARNING 'brizu_cadastro: ficha % tem e-mail e telefone de contas diferentes; não ligada', NEW.id;
      _uid := NULL;
    END IF;
    -- a conta achada tem de ser a da sessão (a equipe logada não liga a ficha
    -- a outra pessoa)
    IF _uid IS DISTINCT FROM _sessao THEN
      _uid := NULL;
    END IF;
    IF _uid IS NOT NULL
       AND private.brizu_cadastro_ficha_decidir(NEW.shop_id, NEW.id, NEW.user_id, _uid, _canal, _email, _fone) = 'liga' THEN
      NEW.auth_user_id := _uid;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    -- a ficha é gravada de qualquer jeito; com a conta conhecida, fica pendente
    -- (falha transitória não gasta tentativa, como na rotina)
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

-- ── retroativo (também usado pelas provas) ──────────────────────────────────
CREATE OR REPLACE FUNCTION private.brizu_cadastro_completar_contas()
RETURNS TABLE(perfis_criados integer, contas_com_papel integer, ligacoes_enfileiradas integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _p integer;
  _r integer;
  _l integer;
  _cand uuid[];
BEGIN
  -- perfis primeiro, fora da trava de papéis
  INSERT INTO public.profiles (id, full_name, phone, avatar_url)
  SELECT u.id,
         private.brizu_cadastro_nome(u.raw_user_meta_data),
         private.brizu_cadastro_telefone(u.raw_user_meta_data),
         CASE WHEN private.brizu_cadastro_oauth_confiavel(u.raw_app_meta_data)
              THEN private.brizu_cadastro_avatar(u.raw_user_meta_data) END
    FROM auth.users AS u
   WHERE NOT EXISTS (SELECT 1 FROM public.profiles AS p WHERE p.id = u.id)
   -- a conta não some no meio (exclusão concorrente espera; a já apagada sai
   -- do conjunto): a FK não derruba a migração
     FOR KEY SHARE OF u
  ON CONFLICT (id) DO NOTHING;
  GET DIAGNOSTICS _p = ROW_COUNT;

  -- candidatos sem papel, lidos SEM trava (a varredura de auth.users fica fora
  -- dela); sob a trava, só a reconferência de cada um e o INSERT
  SELECT coalesce(array_agg(u.id), '{}') INTO _cand
    FROM auth.users AS u
   WHERE NOT EXISTS (SELECT 1 FROM public.user_roles AS r WHERE r.user_id = u.id);

  -- serializa com quem concede papel: nenhuma conta ganha papel entre a
  -- reconferência de "sem papel" e o INSERT (a trava vale até o COMMIT)
  LOCK TABLE public.user_roles IN SHARE ROW EXCLUSIVE MODE;
  WITH sem_papel AS (
    SELECT c.id FROM unnest(_cand) AS c(id)
    -- conta apagada no meio do caminho fica de fora (a FK não derruba nada)
    JOIN auth.users AS u ON u.id = c.id
     WHERE NOT EXISTS (SELECT 1 FROM public.user_roles AS r WHERE r.user_id = c.id)
       FOR KEY SHARE OF u
  ), ins AS (
    INSERT INTO public.user_roles (user_id, role)
    SELECT s.id, papel.role
      FROM sem_papel AS s
     CROSS JOIN (VALUES ('user'::public.app_role), ('customer'::public.app_role)) AS papel(role)
    ON CONFLICT (user_id, role) DO NOTHING
    RETURNING user_id
  )
  SELECT count(DISTINCT user_id) INTO _r FROM ins;

  -- contas OAuth da lista, confirmadas e ainda sem cliente ligado, vão para a
  -- fila (a rotina liga fora desta trava); e-mail/telefone não
  -- criado_em = o momento da prova (a confirmação do OAuth): a rotina só liga
  -- fichas que já existiam ali, não as gravadas depois por anon ou pela equipe
  INSERT INTO private.brizu_cadastro_ligacao_pendente (user_id, canal, valor, criado_em)
  SELECT u.id, 'email', nullif(lower(btrim(u.email)), ''), u.email_confirmed_at FROM auth.users AS u
   WHERE u.email_confirmed_at IS NOT NULL
     AND private.brizu_cadastro_oauth_confiavel(u.raw_app_meta_data)
     -- conta de SSO corporativo nunca é alvo, nem pelo retroativo
     AND u.is_sso_user IS NOT TRUE
     -- conta com senha não liga sem prova nova (opção A), nem pelo retroativo
     AND coalesce(u.encrypted_password, '') = ''
     AND NOT EXISTS (SELECT 1 FROM public.clients AS c WHERE c.auth_user_id = u.id)
     FOR KEY SHARE OF u
  ON CONFLICT (user_id, canal) DO NOTHING;
  GET DIAGNOSTICS _l = ROW_COUNT;

  RETURN QUERY SELECT _p, _r, _l;
END;
$$;

ALTER FUNCTION private.brizu_cadastro_nome(jsonb) OWNER TO postgres;
ALTER FUNCTION private.brizu_cadastro_telefone(jsonb) OWNER TO postgres;
ALTER FUNCTION private.brizu_cadastro_avatar(jsonb) OWNER TO postgres;
ALTER FUNCTION private.brizu_cadastro_fone_nacional(text) OWNER TO postgres;
ALTER FUNCTION private.brizu_cadastro_requer_prova_nova(uuid, text, text) OWNER TO postgres;
ALTER FUNCTION private.brizu_cadastro_ficha_decidir(uuid, uuid, uuid, uuid, text, text, text) OWNER TO postgres;
ALTER FUNCTION private.brizu_cadastro_ficha_liga_conta() OWNER TO postgres;
ALTER FUNCTION private.brizu_cadastro_oauth_confiavel(jsonb) OWNER TO postgres;
ALTER FUNCTION private.brizu_cadastro_canal_provado(text, jsonb, text, timestamptz, timestamptz) OWNER TO postgres;
ALTER FUNCTION private.brizu_cadastro_ligar_canal(uuid, text, timestamptz) OWNER TO postgres;
ALTER FUNCTION private.brizu_cadastro_ligar(uuid, text, boolean) OWNER TO postgres;
ALTER FUNCTION private.brizu_cadastro_religar_pendentes(integer) OWNER TO postgres;
ALTER FUNCTION public.handle_new_user() OWNER TO postgres;
ALTER FUNCTION public.link_newly_verified_auth_user() OWNER TO postgres;
ALTER FUNCTION private.brizu_cadastro_completar_contas() OWNER TO postgres;

REVOKE ALL ON FUNCTION private.brizu_cadastro_nome(jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_cadastro_telefone(jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_cadastro_avatar(jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_cadastro_fone_nacional(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_cadastro_requer_prova_nova(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_cadastro_ficha_decidir(uuid, uuid, uuid, uuid, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_cadastro_ficha_liga_conta() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_cadastro_oauth_confiavel(jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_cadastro_canal_provado(text, jsonb, text, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_cadastro_ligar_canal(uuid, text, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_cadastro_ligar(uuid, text, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_cadastro_religar_pendentes(integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.link_newly_verified_auth_user() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_cadastro_completar_contas() FROM PUBLIC, anon, authenticated, service_role;
-- a ligação antiga junta os canais e confia em qualquer *_confirmed_at (sem a
-- prova por canal): ninguém a chama (nem o app, nem o servidor); fica só para o
-- dono. A consolidada dava EXECUTE a service_role.
REVOKE ALL ON FUNCTION public.link_clients_to_auth_user(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;

-- ── os gatilhos, idempotentes ───────────────────────────────────────────────
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

DROP TRIGGER IF EXISTS dz23_identity_verified ON auth.users;
CREATE TRIGGER dz23_identity_verified
  AFTER UPDATE OF email_confirmed_at, phone_confirmed_at, email, phone ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.link_newly_verified_auth_user();

-- ficha criada ou com e-mail/telefone trocado depois da conta (BEFORE, só na
-- própria linha; o nome zz_ a põe depois de clients_self_update_guard)
DROP TRIGGER IF EXISTS zz_brizu_ficha_liga_conta ON public.clients;
CREATE TRIGGER zz_brizu_ficha_liga_conta
  BEFORE INSERT OR UPDATE OF email, phone ON public.clients
  FOR EACH ROW EXECUTE FUNCTION private.brizu_cadastro_ficha_liga_conta();

-- ── rotina que tenta de novo as ligações pendentes ──────────────────────────
DO $agenda$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-religar-cadastros') THEN
      PERFORM cron.unschedule('brizu-religar-cadastros');
    END IF;
    PERFORM cron.schedule(
      'brizu-religar-cadastros',
      '*/10 * * * *',
      'SELECT private.brizu_cadastro_religar_pendentes()'
    );
  END IF;
END
$agenda$;

-- ── retroativo de quem já existe, na MESMA transação (atômico: ou a migração
-- inteira entra, ou nada). Ele é curto: duas instruções de conjunto e o
-- enfileiramento; não liga ninguém (a rotina liga as contas enfileiradas
-- depois, fora da trava de user_roles)
SELECT * FROM private.brizu_cadastro_completar_contas();

COMMIT;
