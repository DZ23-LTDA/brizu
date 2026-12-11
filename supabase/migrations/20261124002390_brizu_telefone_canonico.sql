-- 20261124002390 — F23 passo 1: forma canônica do telefone da ficha.
--
-- Regra (PLANO-BRIZU, F23; desenho aprovado pelo orquestrador em 2026-12-10):
--   * a forma canônica do telefone da ficha (public.clients.phone) são os
--     DÍGITOS NACIONAIS: DDD + número, 10 ou 11 dígitos, sem 55 nem "+";
--     calculada por private.brizu_cadastro_fone_nacional (já existia; o corpo
--     NÃO muda aqui) e conferida por private.brizu_fone_nacional_valido (nova);
--   * o espelho no servidor é telefoneNacional (src/lib/phone.ts), testado
--     contra a mesma lista de casos (tests/fixtures/telefones-canonicos.json);
--   * o gatilho a01_brizu_ficha_fone_canonico grava a forma canônica em toda
--     escrita e recusa ficha NOVA (ou telefone trocado) fora do padrão do
--     Brasil; ficha antiga fora do padrão fica como está e é listada;
--   * o único (shop_id, phone) por texto vira (shop_id, forma canônica);
--   * as fichas que já existem são normalizadas; as duplicadas (mesma loja,
--     mesmo número em formatos diferentes) NÃO são fundidas: uma fica como
--     titular e as demais ficam marcadas para conciliação, com o telefone como
--     estava (public.clientes_telefone_conciliacao);
--   * book_appointment_guest (da 20261124002330) e book_appointment_whatsapp
--     (da 20261124001620) procuram a ficha pela forma canônica (achado MÉDIO
--     do Codex no R4: "5511…" e "11…" não se reconheciam); ficha nova criada
--     por conta logada com telefone sem prova nasce sem e-mail;
--   * saem as funções sem chamador que ligavam ficha à conta sem prova ou por
--     texto (upsert_public_booking_client, link_clients_to_auth_user,
--     link_current_auth_user_clients, link_my_client_records).
-- O envio de mensagem põe o 55 (src/lib/phone.ts, paraEnvioWhatsApp): um
-- lugar só.
BEGIN;
-- A tabela de fichas é travada de uma vez, no modo mais forte que a migração
-- vai precisar (ADD COLUMN, troca do único, gatilhos): sem subir de trava no
-- meio, não há impasse com o app gravando fichas e agendamentos. Se a trava não
-- vier em 15 s, a migração falha inteira (nada muda) e é só rodar de novo.
SET LOCAL lock_timeout = '15s';
LOCK TABLE public.clients IN ACCESS EXCLUSIVE MODE;

-- 1. A função canônica fica congelada: o índice único abaixo depende dela.
COMMENT ON FUNCTION private.brizu_cadastro_fone_nacional(text) IS
  'Brizu: telefone na forma nacional (só dígitos; tira o 55 quando sobram 10 ou 11). '
  'É a forma canônica da ficha (F23, 20261124002390) e a expressão do índice único '
  'clients_shop_fone_nacional_uniq: mudar o corpo exige REINDEX desse índice e a '
  'conferência de duplicatas antes (risco de deploy no PLANO-BRIZU).';
-- A expressão de um índice roda com o papel de quem grava a linha: a equipe
-- (authenticated, pela API) e o servidor (service_role) precisam de EXECUTE
-- nesta função pura (só transforma o texto recebido; não lê tabela nenhuma).
GRANT EXECUTE ON FUNCTION private.brizu_cadastro_fone_nacional(text) TO authenticated, service_role;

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

COMMENT ON FUNCTION private.brizu_fone_nacional_valido(text) IS
  'Brizu: o telefone, na forma canônica, é do Brasil (DDD + 8 ou 9 dígitos)? Espelho: telefoneNacional em src/lib/phone.ts.';

ALTER FUNCTION private.brizu_fone_nacional_valido(text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_fone_nacional_valido(text) FROM PUBLIC, anon, authenticated, service_role;

-- 2. Conciliação (sem fundir nada): a marca na ficha e a lista para a dona.
ALTER TABLE public.clients
  ADD COLUMN IF NOT EXISTS telefone_em_conciliacao boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.clients.telefone_em_conciliacao IS
  'Brizu F23: ficha com o mesmo telefone (forma canônica) de outra ficha da loja, '
  'deixada de fora do único até a conciliação. Só o servidor grava.';

CREATE TABLE IF NOT EXISTS public.clientes_telefone_conciliacao (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  -- duplicada: fichas da loja com o mesmo número; invalido: ficha antiga com
  -- telefone fora do padrão do Brasil
  motivo text NOT NULL CHECK (motivo IN ('duplicada', 'invalido')),
  -- só ids (o telefone fica na ficha; apagar a ficha apaga o dado pessoal)
  client_ids uuid[] NOT NULL CHECK (cardinality(client_ids) >= 1),
  titular_id uuid REFERENCES public.clients(id) ON DELETE SET NULL,
  criado_em timestamptz NOT NULL DEFAULT now(),
  resolvido_em timestamptz,
  resolvido_por uuid REFERENCES auth.users(id) ON DELETE SET NULL
);

COMMENT ON TABLE public.clientes_telefone_conciliacao IS
  'Brizu F23: fichas apontadas para conciliação pela migração da forma canônica do telefone. A tela é da F24 (passo 3 da F23).';

CREATE INDEX IF NOT EXISTS clientes_telefone_conciliacao_loja_idx
  ON public.clientes_telefone_conciliacao (shop_id) WHERE resolvido_em IS NULL;

ALTER TABLE public.clientes_telefone_conciliacao ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.clientes_telefone_conciliacao FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.clientes_telefone_conciliacao TO authenticated;
GRANT ALL ON public.clientes_telefone_conciliacao TO service_role;

DROP POLICY IF EXISTS "Conciliação: gestão da loja lê" ON public.clientes_telefone_conciliacao;
CREATE POLICY "Conciliação: gestão da loja lê"
  ON public.clientes_telefone_conciliacao
  FOR SELECT TO authenticated
  USING (public.is_shop_manager(shop_id, auth.uid()));

-- Para o ROLLBACK (docs/deploy/rollback/20261124002390-desfaz-telefone-canonico.sql):
-- o telefone de cada ficha que a normalização mudar, como estava. Dado de
-- pessoa: só o dono lê; some com a ficha (LGPD); a tabela inteira sai numa
-- migração depois da janela de rollback (PLANO-BRIZU, R30).
CREATE TABLE IF NOT EXISTS private.brizu_f23_telefone_antes (
  client_id uuid PRIMARY KEY REFERENCES public.clients(id) ON DELETE CASCADE,
  phone_antes text NOT NULL,
  gravado_em timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON private.brizu_f23_telefone_antes FROM PUBLIC, anon, authenticated, service_role;

-- 3. As fichas que já existem (dado de pessoa: nenhum telefone sai daqui;
-- só contagens no aviso). Os gatilhos de usuário de clients ficam desligados
-- durante a normalização: ela não pode ligar conta (zz_brizu_ficha_liga_conta),
-- mexer no vínculo de aparelho, mandar contato ao Google nem passar pelas
-- guardas da API. O ENABLE vem também no caminho de erro (a transação já
-- desfaria o DISABLE; fica explícito).
-- A normalização é uma função (só o dono executa) para a prova
-- (tests/sql/telefone-canonico.sql) rodar exatamente o mesmo código sobre fichas
-- de teste, dentro da transação dela. Repetir é seguro: grupo e ficha já
-- apontados não são apontados de novo, e a titular continua a mesma.
CREATE OR REPLACE FUNCTION private.brizu_f23_normalizar_fichas()
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_gatilhos int;
  v_desligados int;
  v_grupos int := 0;
  v_marcadas int := 0;
  v_invalidas int := 0;
  v_normalizadas int := 0;
BEGIN
  LOCK TABLE public.clients IN SHARE ROW EXCLUSIVE MODE;
  SELECT count(*) FILTER (WHERE t.tgenabled <> 'O'), count(*)
    INTO v_desligados, v_gatilhos
    FROM pg_trigger t
   WHERE t.tgrelid = 'public.clients'::regclass AND NOT t.tgisinternal;
  IF v_desligados > 0 THEN
    RAISE EXCEPTION 'F23: % gatilho(s) de public.clients já desligado(s) antes da migração', v_desligados;
  END IF;

  -- o único antigo (texto exato) sai ANTES de normalizar: a titular que vira
  -- "11…" bateria no texto de uma irmã já gravada "11…" (achado CRÍTICO do
  -- DeepSeek, rodada 1); o único novo entra logo depois desta função
  ALTER TABLE public.clients DROP CONSTRAINT IF EXISTS clients_shop_id_phone_key;
  ALTER TABLE public.clients DISABLE TRIGGER USER;
  BEGIN
    DROP TABLE IF EXISTS pg_temp.f23_fichas;
    -- só número VÁLIDO forma grupo de duplicadas: ficha fora do padrão
    -- (estrangeira com "+", sem dígito, malformada) fica num grupo só dela (o
    -- id) e nunca se funde nem se marca junto com um número do Brasil de
    -- mesmos dígitos (decisão do orquestrador, 2026-12-10)
    CREATE TEMP TABLE f23_fichas ON COMMIT DROP AS
    SELECT x.*,
           count(*) OVER (PARTITION BY x.shop_id, CASE WHEN x.valido THEN x.nac ELSE x.id::text END) AS n,
           row_number() OVER (
             PARTITION BY x.shop_id, CASE WHEN x.valido THEN x.nac ELSE x.id::text END
             -- titular (decisão Q4): a que já está fora da conciliação (numa
             -- segunda execução), com conta, com vínculo legado, com mais
             -- agendamentos, a mais antiga, o menor id
             ORDER BY x.telefone_em_conciliacao, (x.auth_user_id IS NULL), (x.user_id IS NULL),
                      x.agendamentos DESC, x.created_at, x.id
           ) AS ordem
      FROM (
        SELECT c.id, c.shop_id, c.phone, c.auth_user_id, c.user_id, c.created_at,
               c.telefone_em_conciliacao,
               private.brizu_cadastro_fone_nacional(c.phone) AS nac,
               private.brizu_fone_nacional_valido(c.phone) AS valido,
               (SELECT count(*) FROM public.appointments a WHERE a.client_id = c.id) AS agendamentos
          FROM public.clients c
      ) AS x;

    -- duplicadas: um registro por grupo ainda não apontado
    INSERT INTO public.clientes_telefone_conciliacao (shop_id, motivo, client_ids, titular_id)
    SELECT f.shop_id, 'duplicada',
           array_agg(f.id ORDER BY f.ordem),
           (array_agg(f.id ORDER BY f.ordem))[1]
      FROM f23_fichas f
     WHERE f.n > 1 AND f.valido
     GROUP BY f.shop_id, f.nac
    HAVING NOT EXISTS (
      SELECT 1 FROM public.clientes_telefone_conciliacao k
       WHERE k.motivo = 'duplicada' AND k.resolvido_em IS NULL
         AND k.shop_id = f.shop_id
         AND k.client_ids @> array_agg(f.id));
    GET DIAGNOSTICS v_grupos = ROW_COUNT;

    UPDATE public.clients c
       SET telefone_em_conciliacao = true
      FROM f23_fichas f
     WHERE f.id = c.id AND f.n > 1 AND f.ordem > 1 AND NOT c.telefone_em_conciliacao;
    GET DIAGNOSTICS v_marcadas = ROW_COUNT;

    -- fora do padrão do Brasil: ficam como estão, apontadas uma a uma e
    -- MARCADAS (fora do único: a estrangeira "+7 999…" não bloqueia nem toma o
    -- número brasileiro "79…" de mesmos dígitos); sem titular
    INSERT INTO public.clientes_telefone_conciliacao (shop_id, motivo, client_ids, titular_id)
    SELECT f.shop_id, 'invalido', ARRAY[f.id], NULL
      FROM f23_fichas f
     WHERE NOT f.valido
       AND NOT EXISTS (
         SELECT 1 FROM public.clientes_telefone_conciliacao k
          WHERE k.motivo = 'invalido' AND k.resolvido_em IS NULL
            AND k.client_ids @> ARRAY[f.id]);
    GET DIAGNOSTICS v_invalidas = ROW_COUNT;
    UPDATE public.clients c
       SET telefone_em_conciliacao = true
      FROM f23_fichas f
     WHERE f.id = c.id AND NOT f.valido AND NOT c.telefone_em_conciliacao;

    -- titular e ficha única com número válido: forma canônica (updated_at
    -- carimbado à mão, com os gatilhos desligados, para os caches renovarem);
    -- antes, o telefone como estava, para o rollback
    INSERT INTO private.brizu_f23_telefone_antes (client_id, phone_antes)
    SELECT c.id, c.phone
      FROM public.clients c
      JOIN f23_fichas f ON f.id = c.id
     WHERE f.valido AND f.ordem = 1 AND c.phone IS DISTINCT FROM f.nac
    ON CONFLICT (client_id) DO NOTHING;
    UPDATE public.clients c
       SET phone = f.nac, updated_at = now()
      FROM f23_fichas f
     WHERE f.id = c.id AND f.valido AND f.ordem = 1 AND c.phone IS DISTINCT FROM f.nac;
    GET DIAGNOSTICS v_normalizadas = ROW_COUNT;
  EXCEPTION WHEN OTHERS THEN
    ALTER TABLE public.clients ENABLE TRIGGER USER;
    RAISE;
  END;
  ALTER TABLE public.clients ENABLE TRIGGER USER;

  SELECT count(*) INTO v_desligados
    FROM pg_trigger t
   WHERE t.tgrelid = 'public.clients'::regclass AND NOT t.tgisinternal AND t.tgenabled <> 'O';
  IF v_desligados > 0 THEN
    RAISE EXCEPTION 'F23: % gatilho(s) de public.clients ficaram desligados', v_desligados;
  END IF;

  RAISE NOTICE 'F23: % ficha(s) normalizada(s); % grupo(s) duplicado(s) novo(s), % ficha(s) marcada(s) para conciliação; % ficha(s) fora do padrão listada(s); % gatilho(s) de clients ligados',
    v_normalizadas, v_grupos, v_marcadas, v_invalidas, v_gatilhos;
END;
$$;

COMMENT ON FUNCTION private.brizu_f23_normalizar_fichas() IS
  'Brizu F23 (20261124002390): normaliza o telefone das fichas e aponta duplicadas/inválidas para conciliação, sem fundir e sem disparar os gatilhos de clients. Só a migração e a prova chamam.';
ALTER FUNCTION private.brizu_f23_normalizar_fichas() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_f23_normalizar_fichas() FROM PUBLIC, anon, authenticated, service_role;

SELECT private.brizu_f23_normalizar_fichas();

-- 4. O único passa a ser pela forma canônica (fora as marcadas para conciliação).
ALTER TABLE public.clients DROP CONSTRAINT IF EXISTS clients_shop_id_phone_key;
CREATE UNIQUE INDEX IF NOT EXISTS clients_shop_fone_nacional_uniq
  ON public.clients (shop_id, private.brizu_cadastro_fone_nacional(phone))
  WHERE NOT telefone_em_conciliacao;
-- as buscas por igualdade (.eq('phone', …)) continuam com índice
CREATE INDEX IF NOT EXISTS clients_shop_phone_idx ON public.clients (shop_id, phone);

-- 5. Gatilhos novos (ordem alfabética: antes de a0_brizu_ficha_telefone_e_conta).
-- a00: a marca de conciliação só o servidor grava. SECURITY INVOKER, como o
-- a0 da 20261124002250: current_user aqui é quem escreve.
CREATE OR REPLACE FUNCTION private.brizu_ficha_conciliacao_so_servidor()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;
  IF (TG_OP = 'INSERT' AND NEW.telefone_em_conciliacao)
     OR (TG_OP = 'UPDATE' AND NEW.telefone_em_conciliacao IS DISTINCT FROM OLD.telefone_em_conciliacao) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'conciliacao_so_pelo_servidor';
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION private.brizu_ficha_conciliacao_so_servidor() IS
  'Brizu F23: pela API ninguém marca nem desmarca clients.telefone_em_conciliacao.';
ALTER FUNCTION private.brizu_ficha_conciliacao_so_servidor() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_ficha_conciliacao_so_servidor() FROM PUBLIC, anon, authenticated;

-- a01: grava a forma canônica. SECURITY DEFINER: a função canônica é privada
-- (sem EXECUTE para os papéis da API); vale para todo papel, inclusive o
-- servidor. No UPDATE, o mesmo número em outro formato não muda o que está
-- gravado (as guardas seguintes não veem "troca de telefone"); número novo é
-- gravado na forma canônica, recusado fora do padrão, e tira a ficha da
-- conciliação (ela volta a valer no único).
CREATE OR REPLACE FUNCTION private.brizu_ficha_fone_canonico()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  -- "o mesmo número" = o mesmo texto, ou os dois lados números válidos do
  -- Brasil com a mesma forma canônica. Estrangeiro "+7 991…" e brasileiro
  -- "79911…" têm os mesmos dígitos e NÃO são o mesmo número: trocar um pelo
  -- outro passa pela validação abaixo (achado MÉDIO do Codex, rodada 3)
  IF TG_OP = 'UPDATE'
     AND (NEW.phone IS NOT DISTINCT FROM OLD.phone
          OR (private.brizu_fone_nacional_valido(NEW.phone)
              AND private.brizu_fone_nacional_valido(OLD.phone)
              AND private.brizu_cadastro_fone_nacional(NEW.phone)
                  = private.brizu_cadastro_fone_nacional(OLD.phone))) THEN
    NEW.phone := OLD.phone;
    RETURN NEW;
  END IF;
  IF NOT private.brizu_fone_nacional_valido(NEW.phone) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'telefone_invalido',
      HINT = 'Use um telefone do Brasil com DDD';
  END IF;
  NEW.phone := private.brizu_cadastro_fone_nacional(NEW.phone);
  IF TG_OP = 'UPDATE' THEN
    NEW.telefone_em_conciliacao := false;
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION private.brizu_ficha_fone_canonico() IS
  'Brizu F23: clients.phone sempre na forma canônica (DDD + número); número novo fora do padrão do Brasil é recusado.';
ALTER FUNCTION private.brizu_ficha_fone_canonico() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_ficha_fone_canonico() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS a00_brizu_ficha_conciliacao_so_servidor ON public.clients;
CREATE TRIGGER a00_brizu_ficha_conciliacao_so_servidor
  BEFORE INSERT OR UPDATE ON public.clients
  FOR EACH ROW EXECUTE FUNCTION private.brizu_ficha_conciliacao_so_servidor();

DROP TRIGGER IF EXISTS a01_brizu_ficha_fone_canonico ON public.clients;
CREATE TRIGGER a01_brizu_ficha_fone_canonico
  BEFORE INSERT OR UPDATE OF phone ON public.clients
  FOR EACH ROW EXECUTE FUNCTION private.brizu_ficha_fone_canonico();

-- 5b. Ambiguidade com ficha estrangeira (decisão do orquestrador, 2026-12-10):
-- conversa antiga do WhatsApp pode ter um 55 posto por tamanho na frente de um
-- estrangeiro de 11 dígitos ("+7 999 123 4567" gravado "5579991234567"). Se na
-- mesma loja existe uma ficha FORA do padrão cujos dígitos são esse número, a
-- conversa não prova nem liga ficha nenhuma: fica para a equipe.
CREATE INDEX IF NOT EXISTS clients_conciliacao_loja_idx
  ON public.clients (shop_id) WHERE telefone_em_conciliacao;

CREATE OR REPLACE FUNCTION private.brizu_fone_ambiguo(_shop_id uuid, _nacional text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'pg_catalog'
AS $$
  -- só as marcadas da loja (índice parcial): toda ficha fora do padrão fica
  -- marcada pela normalização e nenhuma nova nasce assim
  SELECT EXISTS (
    SELECT 1 FROM public.clients c
     WHERE c.shop_id = _shop_id
       AND c.telefone_em_conciliacao
       AND NOT private.brizu_fone_nacional_valido(c.phone)
       AND regexp_replace(c.phone, '[^0-9]', '', 'g') = _nacional)
$$;
ALTER FUNCTION private.brizu_fone_ambiguo(uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_fone_ambiguo(uuid, text) FROM PUBLIC, anon, authenticated, service_role;

-- A ficha de um remetente do WhatsApp, a regra num lugar só (entrada e Sofia):
-- só "55" + número do Brasil; a ficha valendo (fora da conciliação) pela forma
-- canônica; nada quando é ambíguo. Devolve sempre uma linha: a ficha (ou nulo),
-- o nacional e o motivo de não ter ficha, para quem chama registrar.
CREATE OR REPLACE FUNCTION public.brizu_ficha_pelo_whatsapp(_shop_id uuid, _telefone text)
RETURNS TABLE(client_id uuid, client_name text, nacional text, motivo text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_digitos text := regexp_replace(coalesce(_telefone, ''), '[^0-9]', '', 'g');
  v_nacional text;
BEGIN
  IF v_digitos !~ '^55[0-9]{10,11}$'
     OR NOT private.brizu_fone_nacional_valido(v_digitos) THEN
    RETURN QUERY SELECT NULL::uuid, NULL::text, NULL::text, 'remetente_fora_do_padrao'::text;
    RETURN;
  END IF;
  v_nacional := private.brizu_cadastro_fone_nacional(v_digitos);
  IF private.brizu_fone_ambiguo(_shop_id, v_nacional) THEN
    RETURN QUERY SELECT NULL::uuid, NULL::text, v_nacional, 'ambiguo_com_ficha_estrangeira'::text;
    RETURN;
  END IF;
  RETURN QUERY
    SELECT c.id, c.name, v_nacional, NULL::text
      FROM public.clients c
     -- pela forma canônica (o índice único clients_shop_fone_nacional_uniq), a
     -- mesma comparação do agendamento (achado BAIXO do DeepSeek, rodada 4)
     WHERE c.shop_id = _shop_id
       AND private.brizu_cadastro_fone_nacional(c.phone) = v_nacional
       AND NOT c.telefone_em_conciliacao
     LIMIT 1;
  IF NOT FOUND THEN
    RETURN QUERY SELECT NULL::uuid, NULL::text, v_nacional, 'sem_ficha'::text;
  END IF;
END;
$$;

COMMENT ON FUNCTION public.brizu_ficha_pelo_whatsapp(uuid, text) IS
  'Brizu F23 (20261124002390): ficha da loja para um remetente do WhatsApp (só 55 + número do Brasil; nada se ambíguo com ficha estrangeira). Só o servidor (service_role).';
ALTER FUNCTION public.brizu_ficha_pelo_whatsapp(uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.brizu_ficha_pelo_whatsapp(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_ficha_pelo_whatsapp(uuid, text) TO service_role;

-- 6. book_appointment_guest: a versão vigente (20261124002330) com a forma
-- canônica. Assinatura e dono não mudam; privilégios reemitidos.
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
                       AND private.brizu_cadastro_fone_nacional(u.phone) = _fone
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

REVOKE ALL ON FUNCTION public.book_appointment_guest(
  uuid, uuid, uuid, timestamp with time zone, timestamp with time zone,
  text, text, text, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.book_appointment_guest(
  uuid, uuid, uuid, timestamp with time zone, timestamp with time zone,
  text, text, text, text, text
) TO service_role;

-- 7. book_appointment_whatsapp: a versão vigente (20261124001620) com a forma
-- canônica na prova pela conversa.
CREATE OR REPLACE FUNCTION public.book_appointment_whatsapp(
  _shop_id uuid,
  _professional_id uuid,
  _service_id uuid,
  _starts_at timestamp with time zone,
  _ends_at timestamp with time zone,
  _guest_name text,
  _guest_phone text,
  _conversation_id text,
  _guest_email text DEFAULT NULL::text,
  _notes text DEFAULT NULL::text,
  _idempotency_key text DEFAULT NULL::text,
  _correlation_id uuid DEFAULT NULL::uuid,
  _request_id uuid DEFAULT NULL::uuid
)
 RETURNS TABLE(ok boolean, appointment_id uuid, client_id uuid, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  _r record;
  _ag record;
BEGIN
  IF _conversation_id IS NULL OR length(trim(_conversation_id)) = 0 THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'conversation_id_required'::text;
    RETURN;
  END IF;

  -- 20261124002390: na dúvida, falha fechada (decisão do orquestrador,
  -- 2026-12-10). Telefone ambíguo com uma ficha estrangeira de mesmos
  -- dígitos (conversa antiga com 55 posto por tamanho) não agenda, não
  -- reaproveita nem cria ficha: a conversa vai para o atendimento humano e
  -- quem chamou responde ao cliente de forma neutra (achado ALTO do Codex,
  -- rodada 5)
  IF private.brizu_fone_nacional_valido(_guest_phone)
     AND private.brizu_fone_ambiguo(_shop_id, private.brizu_cadastro_fone_nacional(_guest_phone)) THEN
    UPDATE public.whatsapp_conversations w
       SET human_requested = true, human_requested_at = now()
     WHERE w.id::text = trim(_conversation_id) AND w.shop_id = _shop_id;
    -- sem a conversa marcada (apagada, de outra loja), quem chamou não
    -- pode prometer a equipe (achado ALTO do DeepSeek, rodada 7)
    IF NOT FOUND THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'telefone_ambiguo_sem_conversa'::text;
      RETURN;
    END IF;
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'telefone_ambiguo'::text;
    RETURN;
  END IF;

  -- telefone comprovado pela conversa: ela é desta loja e o número do remetente
  -- (whatsapp_conversations.phone, do webhook de entrada) é o do pedido. Compara
  -- só dígitos, sem o 55 do país. Marca só nesta chamada; limpa logo depois.
  -- 20261124002390: a forma canônica da ficha (a função, no lugar do regex
  -- equivalente) e só número do Brasil válido.
  IF EXISTS (
    SELECT 1 FROM public.whatsapp_conversations w
     WHERE w.id::text = trim(_conversation_id)
       AND w.shop_id = _shop_id
       AND private.brizu_fone_nacional_valido(_guest_phone)
       -- o remetente do WhatsApp vem sempre com o DDI: só o 55 (Brasil) prova
       -- um telefone de ficha; estrangeiro de 11 dígitos (+7 999…) não vira
       -- DDD 79 (achado ALTO do DeepSeek, rodada 1)
       AND regexp_replace(coalesce(w.phone, ''), '[^0-9]', '', 'g') ~ '^55[0-9]{10,11}$'
       AND private.brizu_cadastro_fone_nacional(w.phone)
           = private.brizu_cadastro_fone_nacional(_guest_phone)
       -- ambíguo com ficha estrangeira de mesmos dígitos: não prova
       -- (conversa antiga com 55 posto por tamanho; decisão do orquestrador)
       AND NOT private.brizu_fone_ambiguo(_shop_id, private.brizu_cadastro_fone_nacional(_guest_phone))
       -- e o remetente escreveu de fato: mensagem recebida com id do provedor
       -- (o webhook exige external_id; telas internas não o gravam)
       AND EXISTS (
         SELECT 1 FROM public.whatsapp_messages m
          WHERE m.conversation_id = w.id
            AND m.direction = 'inbound'
            AND m.external_id IS NOT NULL
       )
  ) THEN
    PERFORM set_config('brizu.telefone_da_conversa', 'sim', true);
  END IF;

  SELECT * INTO _r
  -- parâmetros nomeados: uma troca de ordem nunca grava um valor no campo errado
  FROM public.book_appointment_guest(
    _shop_id => _shop_id,
    _professional_id => _professional_id,
    _service_id => _service_id,
    _starts_at => _starts_at,
    _ends_at => _ends_at,
    _guest_name => _guest_name,
    _guest_phone => _guest_phone,
    _guest_email => _guest_email,
    _notes => _notes,
    _idempotency_key => _idempotency_key
  );
  PERFORM set_config('brizu.telefone_da_conversa', '', true);

  IF coalesce(_r.ok, false) AND _r.appointment_id IS NOT NULL THEN
    -- dados da própria reserva gravada (numa repetição, a original)
    SELECT a.shop_id, a.professional_id, a.service_id, a.starts_at, a.ends_at
      INTO _ag
      FROM public.appointments a
     WHERE a.id = _r.appointment_id
       AND a.shop_id = _shop_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'whatsapp_booking_marker_without_appointment'
        USING ERRCODE = 'P0001';
    END IF;

    INSERT INTO public.domain_events (
      tenant_id, aggregate_type, aggregate_id, event_type, source,
      correlation_id, request_id, idempotency_key, payload
    ) VALUES (
      _shop_id,
      'appointment',
      _r.appointment_id,
      'WHATSAPP_BOOKING_CREATED'::public.domain_event_type,
      'whatsapp',
      _correlation_id,
      _request_id,
      _idempotency_key,
      jsonb_build_object(
        'appointment_id', _r.appointment_id,
        'shop_id', _ag.shop_id,
        'professional_id', _ag.professional_id,
        'service_id', _ag.service_id,
        'starts_at', _ag.starts_at,
        'ends_at', _ag.ends_at,
        -- forma canônica (a mesma que a checagem durável procura)
        'conversation_id', trim(_conversation_id)
      )
    )
    ON CONFLICT (aggregate_id, event_type)
      WHERE event_type = 'WHATSAPP_BOOKING_CREATED'::public.domain_event_type
      DO NOTHING;
  END IF;

  RETURN QUERY SELECT _r.ok, _r.appointment_id, _r.client_id, _r.error;
END;
$function$;

REVOKE ALL ON FUNCTION public.book_appointment_whatsapp(
  uuid, uuid, uuid, timestamp with time zone, timestamp with time zone,
  text, text, text, text, text, text, uuid, uuid
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.book_appointment_whatsapp(
  uuid, uuid, uuid, timestamp with time zone, timestamp with time zone,
  text, text, text, text, text, text, uuid, uuid
) TO service_role;

-- 8. Funções sem chamador que ligavam ficha à conta sem prova ou comparando o
-- texto do telefone (decisões D3 e Q3 da F23). Prova de que nada as chama:
-- grep em src/, supabase/ (migrações e funções), scripts/ e tests/ e, no banco,
-- nenhuma outra função as cita (só link_current_auth_user_clients e
-- link_my_client_records chamavam link_clients_to_auth_user, e saem juntas).
DROP FUNCTION IF EXISTS public.upsert_public_booking_client(uuid, text, text, text);
DROP FUNCTION IF EXISTS public.link_current_auth_user_clients();
DROP FUNCTION IF EXISTS public.link_my_client_records();
DROP FUNCTION IF EXISTS public.link_clients_to_auth_user(uuid, text, text);

COMMIT;
