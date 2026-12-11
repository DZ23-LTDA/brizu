-- R19 (itens de código, aval do orquestrador, 2026-12-08), parte 1: o corte
-- "só fichas criadas até a prova/falha" da ligação conta-cliente
-- (private.brizu_cadastro_ligar_canal, 20261124002020; usado pela rotina e pelo
-- reprocesso da 20261124002130) comparava com public.clients.created_at, que
-- quem cria a ficha pode fornecer e depois alterar: uma ficha retrodatada
-- passava no corte. Agora o corte usa um carimbo próprio, gravado pelo banco no
-- INSERT da ficha, numa tabela privada que ninguém da API lê nem escreve.
BEGIN;

-- ── o carimbo de criação da ficha, do banco ─────────────────────────────────
CREATE TABLE IF NOT EXISTS private.brizu_ficha_criada (
  client_id uuid PRIMARY KEY REFERENCES public.clients(id) ON DELETE CASCADE,
  criado_em timestamptz NOT NULL
);
COMMENT ON TABLE private.brizu_ficha_criada IS
  'Carimbo de criação da ficha (public.clients), gravado pelo banco no INSERT; é o corte "só fichas criadas até a prova" da ligação conta-cliente (20261124002150).';
REVOKE ALL ON TABLE private.brizu_ficha_criada FROM PUBLIC, anon, authenticated, service_role;

-- o horário da transação do INSERT (o mesmo relógio do now() que marca a
-- pendência e a falha do desarme, como o DEFAULT do created_at), mas posto pelo
-- banco: o valor que quem cria a ficha manda não entra. Um INSERT com o mesmo id
-- de uma ficha apagada é uma ficha nova
CREATE OR REPLACE FUNCTION private.brizu_ficha_carimbar()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  INSERT INTO private.brizu_ficha_criada (client_id, criado_em)
  VALUES (NEW.id, now())
  ON CONFLICT (client_id) DO UPDATE SET criado_em = EXCLUDED.criado_em;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS brizu_ficha_carimbo ON public.clients;
CREATE TRIGGER brizu_ficha_carimbo
  AFTER INSERT ON public.clients
  FOR EACH ROW EXECUTE FUNCTION private.brizu_ficha_carimbar();

-- fichas que já existem: o melhor dado que há é o created_at (nunca depois de
-- agora). Elas existem antes de qualquer corte futuro; para as pendências de
-- antes desta migração, o created_at é o que o corte já usava.
INSERT INTO private.brizu_ficha_criada (client_id, criado_em)
SELECT c.id, least(coalesce(c.created_at, now()), now())
  FROM public.clients AS c
ON CONFLICT (client_id) DO NOTHING;

-- ── o corte passa a usar o carimbo do banco ─────────────────────────────────
-- (igual à 20261124002020, só o corte muda). Ficha SEM carimbo não passa no
-- corte (falha fechada, achado do Codex): toda ficha de antes desta migração
-- ganha o carimbo aqui e toda ficha nova ganha pelo gatilho; só uma gravação
-- com os gatilhos desligados (importação por superusuário) fica sem ele, e
-- essa ficha não liga pela rotina — liga pelo gatilho da ficha ou por uma
-- prova nova da conta (sem corte). Uma restauração de backup traz junto a
-- tabela do carimbo.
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

-- ── parte 2: a próxima entrada por código libera a conta antiga ─────────────
-- Contas criadas por código ANTES da 20261124002130 (o GoTrue grava senha
-- aleatória no /otp) ficaram "requer prova nova: conta com senha" ou sem prova
-- gravada, e nada as liberava. No GoTrue (provado no local, 2026-12-08), cada
-- entrada por código numa conta de telefone já confirmada faz: o /otp grava
-- confirmation_sent_at e o código; o /verify grava phone_confirmed_at e apaga o
-- código NO MESMO UPDATE. Isso só acontece com o código enviado para AQUELE
-- número: é prova de envio. Se a conta ainda não tem prova do número atual,
-- ela é gravada agora, com o mesmo tratamento do cadastro (conta com senha é
-- desarmada: quem digita o código é o dono do número, não o titular de uma
-- sessão; uma vez só, porque depois há prova) e a ligação segue. Exige:
-- mesmo número, conta sem e-mail (em conta com e-mail confirmation_sent_at é do
-- link do e-mail), código enviado DEPOIS da última confirmação e consumido
-- neste UPDATE, feito pela conexão do próprio GoTrue (supabase_auth_admin; o
-- SQL do painel e a manutenção entram como postgres ou supabase_admin e não
-- disparam nada). O link mágico de uma conta de e-mail já confirmada não passa por
-- aqui (o GoTrue usa recovery_token e não regrava email_confirmed_at):
-- pendência registrada no PLANO-BRIZU.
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
       AND regexp_replace(OLD.phone_change, '[^0-9]', '', 'g') = regexp_replace(coalesce(NEW.phone, ''), '[^0-9]', '', 'g') THEN
      -- troca com o código enviado para o número NOVO: prova o número novo
      -- (supera inclusive uma marca de troca anterior). SEM desarme (decisão do
      -- orquestrador, rodada 4): na troca, quem digita o código é o próprio
      -- titular da sessão — não há pré-sequestro — e apagar senha, MFA e
      -- vínculos aqui ajudaria quem tem uma sessão roubada a tomar a conta
      IF NEW.is_sso_user IS NOT TRUE
         AND private.brizu_cadastro_provar(NEW.id, 'phone', private.brizu_cadastro_fone_nacional(NEW.phone),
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
         AND private.brizu_cadastro_provar(NEW.id, 'phone', private.brizu_cadastro_fone_nacional(NEW.phone),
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
         AND NOT private.brizu_cadastro_tem_prova(NEW.id, 'phone', private.brizu_cadastro_fone_nacional(NEW.phone))
         AND private.brizu_cadastro_provar(NEW.id, 'phone', private.brizu_cadastro_fone_nacional(NEW.phone),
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

ALTER TABLE private.brizu_ficha_criada OWNER TO postgres;
ALTER FUNCTION private.brizu_ficha_carimbar() OWNER TO postgres;
ALTER FUNCTION private.brizu_cadastro_ligar_canal(uuid, text, timestamptz) OWNER TO postgres;
ALTER FUNCTION public.link_newly_verified_auth_user() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.link_newly_verified_auth_user() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_ficha_carimbar() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_cadastro_ligar_canal(uuid, text, timestamptz) FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
