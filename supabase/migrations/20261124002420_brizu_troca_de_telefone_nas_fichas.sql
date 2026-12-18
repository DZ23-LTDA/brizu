-- F23 passo 2, fatia 1 (G0-F23-2, decisões do orquestrador em 2026-12-11): a
-- troca de telefone da CONTA provada pelo código leva o número novo a TODAS as
-- fichas ligadas à conta (decisão D2).
--
-- Quando (tudo junto):
--   * o UPDATE vem da conexão do próprio Auth (session_user =
--     supabase_auth_admin): SQL do painel, manutenção ou outro serviço montando
--     os mesmos campos não muda ficha (achado ALTO do Codex, rodada 1);
--   * troca confirmada no MESMO UPDATE com o código enviado para o número novo:
--     phone_change_sent_at anterior à confirmação e phone_change igual ao número
--     novo (o critério de prova da 20261124002150), conta que não é SSO e prova
--     gravada para o número novo (o gatilho dz23_identity_verified roda antes);
--   * o número novo é do Brasil NO FORMATO DO AUTH: 55 + DDD + número. O Auth
--     guarda o telefone internacional só com dígitos; "79991234567" lá é +7, não
--     DDD 79, e não pode virar o número brasileiro das fichas (achado ALTO do
--     Codex, rodada 1).
-- Troca sem código (confirmação automática, SQL à mão) não muda ficha nenhuma.
--
-- Como, por ficha da conta (auth_user_id ou o legado user_id), com a ficha
-- travada e o número ATUAL da conta conferido de novo depois da trava (uma
-- troca mais nova vence; achado ALTO do Codex, rodada 2):
--   * já tem o número novo (forma canônica): nada muda;
--   * o número novo já é de OUTRA ficha sem marca na mesma loja, que não é da
--     conta: a ficha da conta fica como estava e o par vai para
--     public.clientes_telefone_conciliacao (motivo 'troca_conflito'; nada é
--     fundido; o cliente não vê nada, a equipe vê o par — decisão Q1);
--   * senão: o telefone passa para o número novo (o gatilho a01 grava a forma
--     canônica e tira a ficha da conciliação, se estava marcada).
--
-- A confirmação do Auth NUNCA falha nem espera sem limite por causa disto:
--   * toda espera por trava (fichas e fila) cabe num prazo TOTAL de 2 s
--     (lock_timeout com o que resta do prazo, devolvido ao valor de antes em
--     todos os caminhos; achados do Codex r1 e r2 e do DeepSeek r2);
--   * o que não chegou a todas as fichas (trava esgotada, impasse, erro numa
--     ficha, rodada cancelada) vira PENDÊNCIA durável em
--     private.brizu_troca_fichas_pendente, uma linha por confirmação (id
--     próprio); o gatilho só INSERE, nunca apaga nem disputa chave com a
--     rotina. A rotina de cadastro (private.brizu_cadastro_religar_pendentes)
--     refaz cada linha enquanto o número atual da conta for o dela, apaga só
--     a linha que processou e só a dá por velha quando a conta está
--     comprovadamente em outro número; não há teto de tentativas (a de mais
--     tempo sem tentar vai primeiro; achados do Codex r2 e r3 e do DeepSeek r3);
--   * cada ficha tem o próprio bloco de exceção e o passo todo tem um bloco
--     externo, que também captura o cancelamento.
-- Nenhum telefone em aviso: só contagens e ids.
BEGIN;

-- ── o motivo novo na conciliação ────────────────────────────────────────────
ALTER TABLE public.clientes_telefone_conciliacao
  DROP CONSTRAINT IF EXISTS clientes_telefone_conciliacao_motivo_check;
ALTER TABLE public.clientes_telefone_conciliacao
  ADD CONSTRAINT clientes_telefone_conciliacao_motivo_check
  CHECK (motivo IN ('duplicada', 'invalido', 'troca_conflito'));
COMMENT ON COLUMN public.clientes_telefone_conciliacao.motivo IS
  'duplicada: fichas da loja com o mesmo número (migração 2390); invalido: ficha antiga fora do padrão do Brasil; troca_conflito: a conta trocou o telefone com código e o número novo já era de outra ficha da loja (2420; client_ids = [ficha da conta, outra ficha]).';

-- ── a pendência durável, uma linha por confirmação ──────────────────────────
-- Cada confirmação que não chegou a todas as fichas ganha a PRÓPRIA linha (id
-- próprio, sem chave natural): o gatilho nunca disputa a chave de uma linha que
-- a rotina esteja apagando, e a rotina apaga só a linha que processou (achado
-- ALTO do Codex, rodada 3). Duas linhas da mesma conta e número são inofensivas:
-- a segunda encontra as fichas já trocadas e sai como 'completa'.
CREATE TABLE IF NOT EXISTS private.brizu_troca_fichas_pendente (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  -- o número novo na forma canônica (DDD + número); a linha some quando a
  -- troca chega a todas as fichas ou quando a conta já está em outro número
  novo text NOT NULL,
  criado_em timestamptz NOT NULL DEFAULT now(),
  tentado_em timestamptz,
  tentativas integer NOT NULL DEFAULT 0,
  ultimo_erro text
);
CREATE INDEX IF NOT EXISTS brizu_troca_fichas_pendente_fila_idx
  ON private.brizu_troca_fichas_pendente (tentado_em NULLS FIRST, criado_em);
COMMENT ON TABLE private.brizu_troca_fichas_pendente IS
  'Troca de telefone da conta que não chegou a todas as fichas (ficha travada, erro numa ficha ou rodada cancelada); a rotina de cadastro refaz enquanto o número atual da conta for o da linha (20261124002420).';
REVOKE ALL ON TABLE private.brizu_troca_fichas_pendente FROM PUBLIC, anon, authenticated, service_role;

-- o par vai para a conciliação uma vez só (o grupo aberto com as duas fichas)
CREATE OR REPLACE FUNCTION private.brizu_troca_de_telefone_conciliar(_shop_id uuid, _ficha uuid, _outra uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.clientes_telefone_conciliacao AS t
                  WHERE t.shop_id = _shop_id AND t.motivo = 'troca_conflito'
                    AND t.resolvido_em IS NULL
                    AND t.client_ids @> ARRAY[_ficha, _outra]) THEN
    INSERT INTO public.clientes_telefone_conciliacao (shop_id, motivo, client_ids, titular_id)
    VALUES (_shop_id, 'troca_conflito', ARRAY[_ficha, _outra], NULL);
  END IF;
END;
$$;

-- a outra ficha (sem marca, de fora da conta) que já tem o número na loja
CREATE OR REPLACE FUNCTION private.brizu_troca_de_telefone_outra(_user_id uuid, _shop_id uuid, _ficha uuid, _novo text)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT o.id
    FROM public.clients AS o
   WHERE o.shop_id = _shop_id
     AND o.id <> _ficha
     AND NOT o.telefone_em_conciliacao
     AND o.auth_user_id IS DISTINCT FROM _user_id
     AND o.user_id IS DISTINCT FROM _user_id
     AND private.brizu_cadastro_fone_nacional(o.phone) = _novo
   LIMIT 1
$$;

-- o número atual da conta, se for do Brasil no formato do Auth e com prova
-- (senão NULL): a referência de "a troca ainda vale"
CREATE OR REPLACE FUNCTION private.brizu_troca_de_telefone_numero_da_conta(_user_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT private.brizu_cadastro_fone_nacional(u.phone)
    FROM auth.users AS u
   WHERE u.id = _user_id AND u.deleted_at IS NULL AND u.is_sso_user IS NOT TRUE
     AND u.phone_confirmed_at IS NOT NULL
     AND regexp_replace(coalesce(u.phone, ''), '[^0-9]', '', 'g') ~ '^55[0-9]{10,11}$'
     AND private.brizu_fone_nacional_valido(u.phone)
     AND private.brizu_cadastro_tem_prova(u.id, 'phone', private.brizu_cadastro_fone_nacional(u.phone))
$$;

-- o número atual da conta na forma canônica, se estiver no formato do Brasil
-- do Auth (55 + DDD + número), mesmo sem prova (senão NULL): distingue "a
-- conta está em outro número" de "o mesmo número ainda não verificável"
CREATE OR REPLACE FUNCTION private.brizu_troca_de_telefone_numero_cru(_user_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  SELECT private.brizu_cadastro_fone_nacional(u.phone)
    FROM auth.users AS u
   WHERE u.id = _user_id AND u.deleted_at IS NULL
     AND regexp_replace(coalesce(u.phone, ''), '[^0-9]', '', 'g') ~ '^55[0-9]{10,11}$'
$$;

-- espera por trava com o que resta do prazo total (no mínimo 1 ms: lock_timeout
-- 0 seria "sem limite")
CREATE OR REPLACE FUNCTION private.brizu_troca_de_telefone_prazo(_ate timestamptz)
RETURNS boolean
LANGUAGE plpgsql
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  _ms integer := floor(extract(epoch FROM (_ate - clock_timestamp())) * 1000);
BEGIN
  IF _ms < 1 THEN
    RETURN false;
  END IF;
  PERFORM set_config('lock_timeout', _ms || 'ms', true);
  RETURN true;
END;
$$;

-- leva o número às fichas da conta, dentro do prazo total. Devolve:
--   'completa'  todas as fichas foram tratadas (mudou, já tinha, ou conflito);
--   'pendente'  alguma ficha ficou para depois (trava, impasse, erro, prazo);
--   'velha'     o número atual da conta já não é _novo (uma troca mais nova
--               vence): parou sem mexer em mais nada.
-- Não lança. Devolve o lock_timeout ao valor de antes.
CREATE OR REPLACE FUNCTION private.brizu_troca_de_telefone_aplicar(_user_id uuid, _novo text, _ate timestamptz)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _lt text := current_setting('lock_timeout');
  _ficha record;
  _outra uuid;
  _situacao text := 'completa';
  _mudou integer := 0;
  _conflito integer := 0;
  _falhou integer := 0;
BEGIN
  -- o prazo vale já para a leitura das fichas: uma trava de tabela em
  -- public.clients (manutenção) também não segura a confirmação (achado ALTO do
  -- Codex, rodada 3); esgotado, cai no tratamento do fim ('pendente')
  IF NOT private.brizu_troca_de_telefone_prazo(_ate) THEN
    RETURN 'pendente';
  END IF;
  FOR _ficha IN
    SELECT c.id, c.shop_id
      FROM public.clients AS c
     WHERE c.auth_user_id = _user_id OR c.user_id = _user_id
     ORDER BY c.id
  LOOP
    IF NOT private.brizu_troca_de_telefone_prazo(_ate) THEN
      _situacao := 'pendente';
      EXIT;
    END IF;
    BEGIN
      -- trava a ficha e, já com ela, confere que a conta ainda está no número
      -- (uma troca mais nova, de outra transação, vence)
      PERFORM 1 FROM public.clients WHERE id = _ficha.id FOR UPDATE;
      IF private.brizu_troca_de_telefone_numero_cru(_user_id) IS DISTINCT FROM _novo THEN
        _situacao := 'velha';
        EXIT;
      END IF;
      IF private.brizu_troca_de_telefone_numero_da_conta(_user_id) IS DISTINCT FROM _novo THEN
        -- o mesmo número, mas sem prova verificável agora: não mexe, fica pendente
        _situacao := 'pendente';
        EXIT;
      END IF;
      IF private.brizu_cadastro_fone_nacional((SELECT phone FROM public.clients WHERE id = _ficha.id))
         IS NOT DISTINCT FROM _novo THEN
        CONTINUE;
      END IF;
      _outra := private.brizu_troca_de_telefone_outra(_user_id, _ficha.shop_id, _ficha.id, _novo);
      IF _outra IS NULL THEN
        UPDATE public.clients SET phone = _novo, updated_at = now() WHERE id = _ficha.id;
        _mudou := _mudou + 1;
      ELSE
        PERFORM private.brizu_troca_de_telefone_conciliar(_ficha.shop_id, _ficha.id, _outra);
        _conflito := _conflito + 1;
      END IF;
    EXCEPTION
      WHEN lock_not_available OR deadlock_detected THEN
        _situacao := 'pendente';
      WHEN unique_violation THEN
        -- corrida: outra gravação tomou o número entre a conferência e o UPDATE
        _outra := private.brizu_troca_de_telefone_outra(_user_id, _ficha.shop_id, _ficha.id, _novo);
        IF _outra IS NOT NULL THEN
          PERFORM private.brizu_troca_de_telefone_conciliar(_ficha.shop_id, _ficha.id, _outra);
          _conflito := _conflito + 1;
        ELSE
          _falhou := _falhou + 1;
          _situacao := 'pendente';
        END IF;
      WHEN OTHERS THEN
        -- erro numa ficha: fica para a rotina tentar de novo (achado do DeepSeek r2)
        _falhou := _falhou + 1;
        _situacao := 'pendente';
        RAISE WARNING 'brizu_troca_de_telefone: ficha % da conta % não mudou (%)', _ficha.id, _user_id, SQLSTATE;
    END;
  END LOOP;
  PERFORM set_config('lock_timeout', _lt, true);
  IF _mudou + _conflito + _falhou > 0 OR _situacao <> 'completa' THEN
    RAISE NOTICE 'brizu_troca_de_telefone: conta %: % ficha(s) com o número novo, % para conciliação, % com falha, %',
      _user_id, _mudou, _conflito, _falhou, _situacao;
  END IF;
  RETURN _situacao;
EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('lock_timeout', _lt, true);
  RETURN 'pendente';
END;
$$;

-- registra a pendência sem esperar ninguém: uma linha nova, com id próprio
-- (não há chave natural para disputar com a rotina)
CREATE OR REPLACE FUNCTION private.brizu_troca_de_telefone_pendurar(_user_id uuid, _novo text, _erro text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  INSERT INTO private.brizu_troca_fichas_pendente (user_id, novo, ultimo_erro)
  VALUES (_user_id, _novo, _erro);
END;
$$;

-- o gatilho
CREATE OR REPLACE FUNCTION private.brizu_troca_de_telefone_nas_fichas()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _lt text := current_setting('lock_timeout');
  _ate timestamptz := clock_timestamp() + interval '2 seconds';
  _novo text;
  _situacao text;
BEGIN
  -- só a troca feita pelo Auth e provada pelo código enviado para o número novo
  IF session_user <> 'supabase_auth_admin'
     OR NEW.phone_confirmed_at IS NULL
     OR NEW.is_sso_user IS TRUE
     OR OLD.phone_change_sent_at IS NULL
     OR nullif(OLD.phone_change, '') IS NULL
     OR OLD.phone_change_sent_at > NEW.phone_confirmed_at
     OR regexp_replace(coalesce(OLD.phone, ''), '[^0-9]', '', 'g')
        IS NOT DISTINCT FROM regexp_replace(coalesce(NEW.phone, ''), '[^0-9]', '', 'g')
     OR regexp_replace(OLD.phone_change, '[^0-9]', '', 'g')
        IS DISTINCT FROM regexp_replace(coalesce(NEW.phone, ''), '[^0-9]', '', 'g') THEN
    RETURN NULL;
  END IF;

  BEGIN
    -- o Auth guarda o número internacional só com dígitos: do Brasil é 55 + DDD + número
    IF regexp_replace(coalesce(NEW.phone, ''), '[^0-9]', '', 'g') !~ '^55[0-9]{10,11}$'
       OR NOT private.brizu_fone_nacional_valido(NEW.phone) THEN
      RAISE WARNING 'brizu_troca_de_telefone: conta % trocou para um número fora do Brasil; nenhuma ficha mudou', NEW.id;
      RETURN NULL;
    END IF;
    _novo := private.brizu_cadastro_fone_nacional(NEW.phone);
    IF NOT private.brizu_cadastro_tem_prova(NEW.id, 'phone', _novo) THEN
      RETURN NULL;
    END IF;
    _situacao := private.brizu_troca_de_telefone_aplicar(NEW.id, _novo, _ate);
    IF _situacao = 'pendente' THEN
      PERFORM private.brizu_troca_de_telefone_prazo(_ate + interval '1 second');
      PERFORM private.brizu_troca_de_telefone_pendurar(NEW.id, _novo, 'ficha não chegou');
    END IF;
  EXCEPTION
    WHEN query_canceled OR OTHERS THEN
      -- a confirmação do Auth nunca falha por causa das fichas: fica para a rotina
      BEGIN
        IF _novo IS NOT NULL THEN
          PERFORM private.brizu_troca_de_telefone_prazo(clock_timestamp() + interval '1 second');
          PERFORM private.brizu_troca_de_telefone_pendurar(NEW.id, _novo, SQLSTATE);
        END IF;
      EXCEPTION WHEN query_canceled OR OTHERS THEN
        NULL;
      END;
      RAISE WARNING 'brizu_troca_de_telefone: conta % — fichas para a rotina (%)', NEW.id, SQLSTATE;
  END;
  PERFORM set_config('lock_timeout', _lt, true);
  RETURN NULL;
END;
$$;

-- a rotina refaz as pendências: uma por vez, a de mais tempo sem tentar
-- primeiro, sem teto de tentativas; a pendência cujo número não é mais o atual
-- da conta some sem mexer em ficha
CREATE OR REPLACE FUNCTION private.brizu_troca_de_telefone_reprocessar(_limite integer DEFAULT 100)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _p record;
  _situacao text;
  _feitas integer := 0;
  -- orçamento da rodada inteira: com a tabela travada, cada linha gasta o
  -- prazo dela; a rodada para a tempo de a rotina seguir para as ligações
  -- (achado MÉDIO do DeepSeek, rodada 4)
  _fim timestamptz := clock_timestamp() + interval '20 seconds';
  _vistas text[] := ARRAY[]::text[];
BEGIN
  FOR _p IN SELECT p.id, p.user_id, p.novo FROM private.brizu_troca_fichas_pendente AS p
             ORDER BY p.tentado_em NULLS FIRST, p.criado_em
             LIMIT greatest(coalesce(_limite, 100), 1)
  LOOP
    EXIT WHEN clock_timestamp() >= _fim;
    -- linhas repetidas da mesma (conta, número) nesta rodada: a primeira já
    -- tratou (achado BAIXO do DeepSeek, rodada 4); a repetida fica para a próxima
    CONTINUE WHEN (_p.user_id::text || '|' || _p.novo) = ANY (_vistas);
    _vistas := _vistas || (_p.user_id::text || '|' || _p.novo);
    BEGIN
      -- velha só quando a conta está comprovadamente em OUTRO número (ou não
      -- existe mais); o mesmo número ainda sem prova verificável fica na fila
      -- (achado MÉDIO do DeepSeek, rodada 3)
      IF private.brizu_troca_de_telefone_numero_cru(_p.user_id) IS DISTINCT FROM _p.novo THEN
        _situacao := 'velha';
      ELSIF private.brizu_troca_de_telefone_numero_da_conta(_p.user_id) IS DISTINCT FROM _p.novo THEN
        _situacao := 'pendente';
      ELSE
        _situacao := private.brizu_troca_de_telefone_aplicar(_p.user_id, _p.novo, clock_timestamp() + interval '2 seconds');
      END IF;
      -- só a linha processada (id próprio)
      IF _situacao IN ('completa', 'velha') THEN
        DELETE FROM private.brizu_troca_fichas_pendente WHERE id = _p.id;
        IF _situacao = 'completa' THEN
          _feitas := _feitas + 1;
        END IF;
      ELSE
        UPDATE private.brizu_troca_fichas_pendente
           SET tentativas = tentativas + 1, tentado_em = now(), ultimo_erro = 'ficha não chegou'
         WHERE id = _p.id;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      UPDATE private.brizu_troca_fichas_pendente
         SET tentativas = tentativas + 1, tentado_em = now(), ultimo_erro = SQLSTATE
       WHERE id = _p.id;
    END;
  END LOOP;
  RETURN _feitas;
END;
$$;

-- a rotina de cadastro (igual à 20261124002130, mais o reprocesso das trocas,
-- isolado como o dos desarmes)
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
  BEGIN
    PERFORM private.brizu_troca_de_telefone_reprocessar();
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'brizu_cadastro: rotina não conseguiu reprocessar as trocas de telefone pendentes (%)', SQLSTATE;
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

DROP TRIGGER IF EXISTS dz23_identity_verified_zz_fichas ON auth.users;
CREATE TRIGGER dz23_identity_verified_zz_fichas
  AFTER UPDATE OF phone, phone_confirmed_at ON auth.users
  FOR EACH ROW EXECUTE FUNCTION private.brizu_troca_de_telefone_nas_fichas();

ALTER TABLE private.brizu_troca_fichas_pendente OWNER TO postgres;
ALTER FUNCTION private.brizu_troca_de_telefone_nas_fichas() OWNER TO postgres;
ALTER FUNCTION private.brizu_troca_de_telefone_conciliar(uuid, uuid, uuid) OWNER TO postgres;
ALTER FUNCTION private.brizu_troca_de_telefone_outra(uuid, uuid, uuid, text) OWNER TO postgres;
ALTER FUNCTION private.brizu_troca_de_telefone_numero_da_conta(uuid) OWNER TO postgres;
ALTER FUNCTION private.brizu_troca_de_telefone_numero_cru(uuid) OWNER TO postgres;
ALTER FUNCTION private.brizu_troca_de_telefone_prazo(timestamptz) OWNER TO postgres;
ALTER FUNCTION private.brizu_troca_de_telefone_aplicar(uuid, text, timestamptz) OWNER TO postgres;
ALTER FUNCTION private.brizu_troca_de_telefone_pendurar(uuid, text, text) OWNER TO postgres;
ALTER FUNCTION private.brizu_troca_de_telefone_reprocessar(integer) OWNER TO postgres;
ALTER FUNCTION private.brizu_cadastro_religar_pendentes(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_troca_de_telefone_nas_fichas() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_troca_de_telefone_conciliar(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_troca_de_telefone_outra(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_troca_de_telefone_numero_da_conta(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_troca_de_telefone_numero_cru(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_troca_de_telefone_prazo(timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_troca_de_telefone_aplicar(uuid, text, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_troca_de_telefone_pendurar(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_troca_de_telefone_reprocessar(integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_cadastro_religar_pendentes(integer) FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
