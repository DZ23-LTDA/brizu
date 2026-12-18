-- Cadastro: a senha deixa de barrar a ligação conta-cliente quando há PROVA DE
-- ENVIO (decisão do orquestrador, opção 1, depois da prova real no GoTrue).
--
-- Por quê: o GoTrue grava uma senha aleatória em toda conta criada por código
-- (/otp de telefone) e por link mágico (/otp de e-mail). A regra da opção A da
-- 20261124002020 ("conta com senha não liga sozinha") barrava justamente quem
-- provou o canal com o código ou o link. Prova real em
-- scripts/verificar-cadastro-gotrue.mjs --telefone: a conta do /otp confirmada
-- pelo código ficava "requer prova nova: conta com senha".
--
-- A regra nova:
--   * PROVA DE ENVIO = o Auth mandou um código/link para AQUELE e-mail/telefone
--     e ele foi confirmado: na transição da confirmação, com o carimbo de envio
--     (confirmation_sent_at no cadastro, phone_change_sent_at na troca de
--     telefone) preenchido e anterior à confirmação. O gatilho de confirmação
--     grava a prova em private.brizu_cadastro_prova_canal (conta, canal, o
--     valor provado, quando), no mesmo instante;
--   * com prova de envio para o valor ATUAL do canal, a senha não é barreira:
--     o gatilho de confirmação, a rotina e o gatilho da ficha ligam;
--   * confirmação automática (carimbo de envio nulo, confirmado sem envio) NÃO
--     é prova: nada é gravado e vale a regra de antes (sem senha e com carimbo,
--     liga; com senha, "requer prova nova");
--   * troca de e-mail/telefone sem código continua "requer prova nova", e a
--     prova antiga não vale para o valor novo (o valor gravado não bate);
--   * SSO corporativo nunca é alvo (inalterado);
--   * uma prova nova supera a marca "requer prova nova" do mesmo canal (a marca
--     pedia justamente uma prova nova); a troca de e-mail não tem prova nova
--     automática e nunca liga sozinha (decisão da 20261124002020);
--   * provas retroativas só para contas sem senha (o que a 002020 já ligava) e
--     a rotina refaz sozinha os desarmes que falharam.
-- Pré-sequestro (alguém cria a conta com o e-mail/telefone de outra pessoa e uma
-- senha própria; a dona do canal confirma pelo código/link): mitigado na mesma
-- transação da prova (decisão m2): a senha vira '' e as sessões e refresh
-- tokens anteriores à confirmação são revogados; o app avisa quem tinha senha
-- legítima (public.aviso_senha_redefinida). O desarme roda só na PRIMEIRA
-- confirmação da conta (o cadastro); a troca de telefone com código grava a
-- prova e liga SEM desarme (decisão do orquestrador, rodada 4).
BEGIN;

-- ── a prova de envio, gravada no momento em que acontece ────────────────────
CREATE TABLE IF NOT EXISTS private.brizu_cadastro_prova_canal (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  canal text NOT NULL CHECK (canal IN ('email', 'phone')),
  -- e-mail em minúsculas ou telefone nacional (DDD + número)
  valor text NOT NULL,
  provado_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, canal)
);
COMMENT ON TABLE private.brizu_cadastro_prova_canal IS
  'Prova de envio por canal: código/link enviado pelo Auth para o valor e confirmado; tira a barreira de senha da ligação conta-cliente para esse valor (20261124002130).';
-- a senha que existia foi apagada pela prova (mitigação do pré-sequestro) e o
-- aviso "crie uma nova" já foi mostrado?
ALTER TABLE private.brizu_cadastro_prova_canal ADD COLUMN IF NOT EXISTS senha_redefinida_em timestamptz;
ALTER TABLE private.brizu_cadastro_prova_canal ADD COLUMN IF NOT EXISTS aviso_visto_em timestamptz;
REVOKE ALL ON TABLE private.brizu_cadastro_prova_canal FROM PUBLIC, anon, authenticated, service_role;

-- ── a marca "requer prova nova" em coluna própria ───────────────────────────
-- Antes, o motivo da marca só existia no texto de ultimo_erro, que os handlers
-- de falha transitória sobrescrevem (SQLSTATE: mensagem): a marca de TROCA,
-- que decide se o carimbo de envio do cadastro ainda prova o valor atual, se
-- perdia. Agora o motivo fica em "marca", que só requer_prova_nova escreve e
-- que uma prova nova apaga junto com a linha.
ALTER TABLE private.brizu_cadastro_ligacao_pendente ADD COLUMN IF NOT EXISTS marca text;
-- desarme que falhou: QUANDO (o reprocesso só liga fichas que já existiam
-- nesse instante, como a rotina) e QUAL senha havia (md5 do hash gravado; se a
-- senha mudou depois, o reprocesso não a apaga nem liga: reconciliação manual)
ALTER TABLE private.brizu_cadastro_ligacao_pendente ADD COLUMN IF NOT EXISTS desarme_falhou_em timestamptz;
ALTER TABLE private.brizu_cadastro_ligacao_pendente ADD COLUMN IF NOT EXISTS senha_na_falha text;
UPDATE private.brizu_cadastro_ligacao_pendente
   SET marca = substring(ultimo_erro FROM '^requer prova nova: (.*)$')
 WHERE marca IS NULL AND desistiu_em IS NOT NULL AND ultimo_erro LIKE 'requer prova nova: %';

CREATE OR REPLACE FUNCTION private.brizu_cadastro_requer_prova_nova(_user_id uuid, _canal text, _motivo text DEFAULT 'conta com senha')
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _vez integer := 0;
  _m text := coalesce(_motivo, 'conta com senha');
BEGIN
  LOOP
    _vez := _vez + 1;
    BEGIN
      INSERT INTO private.brizu_cadastro_ligacao_pendente AS p (user_id, canal, tentativas, ultimo_erro, desistiu_em, marca)
      VALUES (_user_id, _canal, 0, 'requer prova nova: ' || _m, now(), _m)
      ON CONFLICT (user_id, canal) DO UPDATE
        SET ultimo_erro = EXCLUDED.ultimo_erro, desistiu_em = coalesce(p.desistiu_em, now()), atualizado_em = now(),
            -- a marca de TROCA é a mais restritiva e nunca é trocada por outra
            marca = CASE WHEN p.marca LIKE 'troca%' THEN p.marca ELSE EXCLUDED.marca END;
      RETURN;
    EXCEPTION WHEN deadlock_detected OR lock_not_available OR serialization_failure THEN
      IF _vez >= 10 THEN
        RAISE;
      END IF;
      RAISE WARNING 'brizu_cadastro: marca "requer prova nova" (%) da conta % caiu em % na tentativa %; tentando de novo',
        _canal, _user_id, SQLSTATE, _vez;
    END;
    PERFORM pg_sleep(0.1 * _vez);
  END LOOP;
END;
$$;

-- ── mitigação do pré-sequestro (decisão do orquestrador, m2) ────────────────
-- Ataque: alguém cria a conta com o e-mail/telefone de outra pessoa e uma senha
-- própria (e, com confirmação automática, até uma sessão); a dona do canal entra
-- depois por código/link, o GoTrue reaproveita a conta e a confirmação vira
-- prova de envio. Isso só acontece na PRIMEIRA confirmação (o cadastro): numa
-- troca, quem digita o código é o titular da sessão, e o desarme ali só
-- ajudaria quem roubou uma sessão (apagaria a senha e o MFA do dono). Na
-- MESMA transação da prova do cadastro, a conta com senha é desarmada:
-- a senha vira '' e as sessões e refresh tokens criados ANTES da confirmação
-- são revogados. A sessão nova, que o /verify cria depois, continua valendo.
-- Custo para quem tinha senha legítima: perde a senha e as outras sessões; o app
-- avisa uma vez (public.aviso_senha_redefinida) com o link para criar outra.
-- Roda DENTRO do UPDATE de confirmação (gatilho dz23_identity_verified): tudo
-- que existe neste instante é anterior à confirmação — o /verify só cria a
-- sessão nova DEPOIS de gravar a confirmação. Por isso nada é filtrado por
-- horário (um carimbo igual ao da confirmação escaparia de um "<"): todas as
-- sessões e refresh tokens da conta (inclusive os sem sessão) caem. Caem também
-- as credenciais que o atacante pode ter posto com a sessão anterior: fatores
-- MFA e identidades vinculadas de OAuth/SSO (ficam só as de e-mail e telefone,
-- que são os próprios canais da conta).
CREATE OR REPLACE FUNCTION private.brizu_cadastro_desarmar_conta(_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  UPDATE auth.users SET encrypted_password = '' WHERE id = _user_id AND coalesce(encrypted_password, '') <> '';
  IF NOT FOUND THEN
    RETURN;
  END IF;
  DELETE FROM auth.refresh_tokens WHERE user_id = _user_id::text;
  DELETE FROM auth.sessions WHERE user_id = _user_id;
  DELETE FROM auth.mfa_factors WHERE user_id = _user_id;
  DELETE FROM auth.identities WHERE user_id = _user_id AND provider NOT IN ('email', 'phone');
  UPDATE private.brizu_cadastro_prova_canal
     SET senha_redefinida_em = now(), aviso_visto_em = NULL
   WHERE user_id = _user_id;
END;
$$;

-- grava a prova de envio e, se a conta tem senha, desarma-a. O desarme roda
-- num subbloco com espera curta por trava: se falhar (privilégio, trava,
-- impasse), a prova é desfeita e o canal fica "requer prova nova" — a
-- confirmação do Auth segue, mas NADA liga (falha fechada: sem desarme, sem
-- ligação). Devolve se a ligação pode seguir.
CREATE OR REPLACE FUNCTION private.brizu_cadastro_provar(
  _user_id uuid, _canal text, _valor text, _com_senha boolean
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _lt text := current_setting('lock_timeout');
BEGIN
  PERFORM private.brizu_cadastro_registrar_prova(_user_id, _canal, _valor);
  IF coalesce(_com_senha, false) THEN
    BEGIN
      PERFORM set_config('lock_timeout', '3s', true);
      PERFORM private.brizu_cadastro_desarmar_conta(_user_id);
      -- de volta à espera da transação do Auth (no erro, o subbloco desfaz o set)
      PERFORM set_config('lock_timeout', _lt, true);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'brizu_cadastro: desarme da conta % falhou (%); a prova foi desfeita e nada foi ligado', _user_id, SQLSTATE;
      DELETE FROM private.brizu_cadastro_prova_canal WHERE user_id = _user_id AND canal = _canal;
      PERFORM private.brizu_cadastro_requer_prova_nova(_user_id, _canal, 'desarme falhou');
      -- o valor provado fica guardado: depois de corrigida a causa (por exemplo
      -- o privilégio no schema auth), private.brizu_cadastro_reprocessar_desarme
      -- refaz desarme, prova e ligação, se o valor ainda for o atual da conta
      UPDATE private.brizu_cadastro_ligacao_pendente AS p
         SET valor = _valor, desarme_falhou_em = now(),
             senha_na_falha = (SELECT md5(coalesce(u.encrypted_password, '')) FROM auth.users AS u WHERE u.id = _user_id)
       WHERE p.user_id = _user_id AND p.canal = _canal;
      RETURN false;
    END;
  END IF;
  RETURN true;
END;
$$;

-- reprocesso das provas cujo desarme falhou (a rotina brizu-religar-cadastros o
-- chama a cada rodada; o dono também pode chamá-lo à mão): para cada pendência
-- "desarme falhou" cujo valor ainda é o ATUAL da conta e cuja senha ainda é a
-- MESMA da falha, grava a prova, desarma e liga, tudo ou nada por conta. A
-- ligação vai pelo caminho da rotina, com a pendência reaberta com o instante da
-- falha: só liga fichas que já existiam naquele momento (as criadas depois só
-- ligam pelo gatilho da ficha, que confere a titularidade). Se o valor mudou, a
-- pendência é apagada: a prova era do valor antigo e o valor novo segue as
-- regras normais (sem isso, a linha "desistida" bloquearia o canal para sempre).
-- Se a senha mudou depois da falha (o titular pode ter criado uma com a sessão
-- da confirmação — ou quem conhecia a senha antiga a trocou), nada é apagado
-- nem ligado: fica "requer prova nova" (senha mudou depois da falha), para
-- reconciliação. Devolve quantas fichas ligou.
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
                  ELSE private.brizu_cadastro_fone_nacional(u.phone) END,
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

-- o aviso do app: true enquanto a senha apagada pela prova não foi trocada por
-- outra e a pessoa não fechou o aviso. LER não marca nada (uma leitura dupla,
-- como no StrictMode do React, não consome o aviso); _marcar_visto = true é
-- chamado ao fechar.
CREATE OR REPLACE FUNCTION public.aviso_senha_redefinida(_marcar_visto boolean DEFAULT false)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _uid uuid := auth.uid();
BEGIN
  IF _uid IS NULL THEN
    RETURN false;
  END IF;
  IF coalesce(_marcar_visto, false) THEN
    UPDATE private.brizu_cadastro_prova_canal
       SET aviso_visto_em = now()
     WHERE user_id = _uid AND senha_redefinida_em IS NOT NULL AND aviso_visto_em IS NULL;
    RETURN false;
  END IF;
  RETURN EXISTS (SELECT 1 FROM private.brizu_cadastro_prova_canal AS p
                  WHERE p.user_id = _uid AND p.senha_redefinida_em IS NOT NULL AND p.aviso_visto_em IS NULL)
     AND EXISTS (SELECT 1 FROM auth.users AS u
                  WHERE u.id = _uid AND coalesce(u.encrypted_password, '') = '');
END;
$$;

CREATE OR REPLACE FUNCTION private.brizu_cadastro_registrar_prova(_user_id uuid, _canal text, _valor text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF _valor IS NULL OR _canal NOT IN ('email', 'phone') THEN
    RETURN;
  END IF;
  INSERT INTO private.brizu_cadastro_prova_canal AS p (user_id, canal, valor, provado_em)
  VALUES (_user_id, _canal, _valor, now())
  ON CONFLICT (user_id, canal) DO UPDATE SET valor = EXCLUDED.valor, provado_em = EXCLUDED.provado_em;
  -- a prova nova supera a marca "requer prova nova" (e a desistência por
  -- falhas) do mesmo canal: a ligação que vem em seguida decide de novo
  DELETE FROM private.brizu_cadastro_ligacao_pendente
   WHERE user_id = _user_id AND canal = _canal AND desistiu_em IS NOT NULL;
END;
$$;

-- há prova de envio para o valor ATUAL do canal?
CREATE OR REPLACE FUNCTION private.brizu_cadastro_tem_prova(_user_id uuid, _canal text, _valor text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT _valor IS NOT NULL AND EXISTS (
    SELECT 1 FROM private.brizu_cadastro_prova_canal AS p
     WHERE p.user_id = _user_id AND p.canal = _canal AND p.valor = _valor)
$$;

-- ── ligação com pendência durável: a barreira de senha cede à prova ─────────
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
                ELSE private.brizu_cadastro_fone_nacional(u.phone) END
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
                ELSE private.brizu_cadastro_fone_nacional(u.phone) END,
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

-- ── confirmação depois do cadastro: a prova de envio é gravada e liga ───────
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
    ELSIF regexp_replace(coalesce(OLD.phone, ''), '[^0-9]', '', 'g') IS DISTINCT FROM regexp_replace(coalesce(NEW.phone, ''), '[^0-9]', '', 'g') THEN
      -- telefone trocado sem código para ele (confirmação automática): não liga
      PERFORM private.brizu_cadastro_requer_prova_nova(NEW.id, 'phone', 'troca de telefone sem código');
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- ── ficha criada depois da conta: conta sem senha OU com prova de envio ─────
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
             AND private.brizu_cadastro_fone_nacional(u.phone) = _fone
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
       WHERE u.phone IN ('55' || _fone, _fone)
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
              OR (_fone IS NOT NULL AND o.phone IN ('55' || _fone, _fone)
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

-- ── rotina: também refaz os desarmes que falharam ──────────────────────────
-- A falha do desarme (trava de 3 s esgotada no meio de um lote de confirmações,
-- por exemplo) deixa a pendência "desarme falhou" fora da fila normal; a rotina
-- passa a chamar o reprocesso a cada rodada, isolado num subbloco: uma falha
-- nele não impede as pendências normais.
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
  BEGIN
    _total := _total + private.brizu_cadastro_reprocessar_desarme();
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'brizu_cadastro: rotina não conseguiu reprocessar os desarmes que falharam (%)', SQLSTATE;
  END;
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

-- ── provas das confirmações de antes desta migração ────────────────────────
-- A tabela nasce vazia e a rotina passou a exigir a evidência gravada: sem isto,
-- as pendências já existentes cairiam em "sem prova gravada". Só contas SEM
-- senha, com a confirmação depois do envio para o valor atual e sem marca de
-- troca: é exatamente o que a regra da 20261124002020 já ligava (sem senha e com
-- carimbo de envio). Conta com senha não ganha prova retroativa: a prova dela
-- exigiria o desarme, e a confirmação já passou (segue "requer prova nova").
-- Conta com troca de canal registrada ou pendente também fica de fora (o valor
-- atual pode não ser o que recebeu o envio). Limite: o Auth não guarda o valor
-- que recebeu o envio; uma troca feita direto pelo painel/admin numa conta
-- ainda não confirmada não deixa rastro e não é detectada.
-- Função (chamada uma vez aqui) para a suíte SQL poder exercitá-la; devolve
-- quantas provas gravou.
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
SELECT u.id, 'phone', private.brizu_cadastro_fone_nacional(u.phone), u.phone_confirmed_at
  FROM auth.users AS u
 WHERE u.deleted_at IS NULL AND u.is_sso_user IS NOT TRUE
   AND coalesce(u.encrypted_password, '') = ''
   AND coalesce(u.email, '') = ''
   AND private.brizu_cadastro_fone_nacional(u.phone) IS NOT NULL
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
SELECT private.brizu_cadastro_provas_retroativas();

ALTER TABLE private.brizu_cadastro_prova_canal OWNER TO postgres;
ALTER FUNCTION private.brizu_cadastro_religar_pendentes(integer) OWNER TO postgres;
ALTER FUNCTION private.brizu_cadastro_provas_retroativas() OWNER TO postgres;
ALTER FUNCTION private.brizu_cadastro_registrar_prova(uuid, text, text) OWNER TO postgres;
ALTER FUNCTION private.brizu_cadastro_desarmar_conta(uuid) OWNER TO postgres;
ALTER FUNCTION private.brizu_cadastro_provar(uuid, text, text, boolean) OWNER TO postgres;
ALTER FUNCTION private.brizu_cadastro_reprocessar_desarme() OWNER TO postgres;
ALTER FUNCTION private.brizu_cadastro_requer_prova_nova(uuid, text, text) OWNER TO postgres;
ALTER FUNCTION public.aviso_senha_redefinida(boolean) OWNER TO postgres;
ALTER FUNCTION private.brizu_cadastro_tem_prova(uuid, text, text) OWNER TO postgres;
ALTER FUNCTION private.brizu_cadastro_ligar(uuid, text, boolean) OWNER TO postgres;
ALTER FUNCTION public.link_newly_verified_auth_user() OWNER TO postgres;
ALTER FUNCTION private.brizu_cadastro_ficha_decidir(uuid, uuid, uuid, uuid, text, text, text) OWNER TO postgres;
ALTER FUNCTION private.brizu_cadastro_ficha_liga_conta() OWNER TO postgres;

REVOKE ALL ON FUNCTION private.brizu_cadastro_registrar_prova(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_cadastro_desarmar_conta(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_cadastro_provar(uuid, text, text, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_cadastro_reprocessar_desarme() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_cadastro_religar_pendentes(integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_cadastro_provas_retroativas() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_cadastro_requer_prova_nova(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
-- o aviso: só a própria pessoa logada (lê e marca só a linha de auth.uid())
REVOKE ALL ON FUNCTION public.aviso_senha_redefinida(boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.aviso_senha_redefinida(boolean) TO authenticated;
REVOKE ALL ON FUNCTION private.brizu_cadastro_tem_prova(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_cadastro_ligar(uuid, text, boolean) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.link_newly_verified_auth_user() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_cadastro_ficha_decidir(uuid, uuid, uuid, uuid, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_cadastro_ficha_liga_conta() FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
