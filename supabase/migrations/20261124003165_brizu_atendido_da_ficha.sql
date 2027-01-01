-- Agendar para outra pessoa, fatia 1: o banco (G0 aprovado pelo orquestrador em
-- 24/12; modelo A; decisões da dona em 24/12).
--
-- Quem agenda (o responsável) e quem é atendido podem ser pessoas diferentes: João
-- marca o corte do Pedro, Ana marca a sessão da Lúcia. O horário continua na
-- ficha, no telefone e na conta do responsável, que recebe os avisos e responde por
-- falta e sinal; a agenda mostra de quem é o atendimento ("Pedro, por João").
-- Antes desta migração o nome digitado no segundo agendamento com o mesmo telefone
-- se perdia: a ficha que já existe não recebe dado de quem agenda (R4,
-- 20261124002250) e o agendamento não tinha onde guardá-lo.
--
-- Nomes neutros de propósito ("atendido", "apelido"): vale para qualquer pessoa que
-- alguém agende; nada aqui supõe parentesco nem idade.
--
--  1. private.brizu_apelido_normalizar / private.brizu_apelido_valido: o apelido vai
--     para o lembrete do WhatsApp e para o cartão da agenda. Só letras (latinas, com
--     acento), espaço simples, apóstrofo e hífen; de 2 a 40 caracteres; pelo menos
--     uma letra. Sem dígito (não carrega telefone nem código), sem quebra de linha,
--     sem marcação do WhatsApp (* _ ~ `), sem ponto (não vira link).
--  2. public.atendidos_da_ficha: as pessoas que a ficha agenda (só o apelido). Até 6
--     ativas por ficha (barreira contra abuso, decisão do orquestrador), apelido
--     único por ficha. Ficha anonimizada não recebe atendido. Leitura: a equipe da
--     loja (is_shop_staff, a mesma régua de "Cli: staff read"). O profissional não lê
--     a lista: vê só o nome nos próprios horários (appointments.atendido_nome).
--     Ninguém grava pela API: as fatias seguintes trazem as RPCs da agenda da equipe
--     e de "Minha conta".
--  3. appointments.atendido_nome (retrato do nome no momento) e
--     appointments.atendido_id (a pessoa da lista, quando houver; ON DELETE SET NULL).
--     O atendido ligado tem de ser da MESMA ficha e loja do agendamento: os pontos
--     de fidelidade (on_appointment_completed credita appointments.client_id) vão
--     sempre para o dono da ficha usada para agendar (decisão da dona, 24/12), e o
--     pacote, a falta e o sinal também ficam com ele.
--  4. Ficha anonimizada (LGPD): os atendidos dela somem e os horários dela perdem o
--     nome do atendido, pelo mesmo gatilho de clients.anonimizada_em da R49.
--  5. As três reservas (book_appointment_guest, _com_reserva e _whatsapp) recebem
--     _atendido_nome: só o retrato no agendamento. Nenhuma delas cria, lista, liga
--     nem devolve atendidos (R4: saber o telefone de uma ficha não abre o que ela
--     guarda). O nome entra no hash do pedido (idempotência).
--  6. private.lgpd_decisao_por_tabela: a tabela nova é "apagar".
--  7. public.exportar_dados_do_titular: "atendido" em cada agendamento e a seção
--     "pessoas_atendidas".
--
-- Rollback: docs/deploy/rollback/20261124003165-desfaz-atendido-da-ficha.sql
-- Prova: tests/sql/atendido-da-ficha.sql; tests/sql/matriz-de-papeis.sql
BEGIN;
-- ALTER TABLE em appointments e clients prende as tabelas; não esperar atrás de
-- uma transação longa
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------- 1. apelido
CREATE FUNCTION private.brizu_apelido_normalizar(_apelido text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO ''
AS $$
  -- apóstrofo tipográfico (teclado do celular) vira o simples; espaços (inclusive
  -- quebra de linha e tabulação) viram um espaço só; nas pontas, nenhum
  SELECT nullif(pg_catalog.btrim(pg_catalog.regexp_replace(
           pg_catalog.replace(_apelido, '’', ''''), '\s+', ' ', 'g')), '')
$$;
COMMENT ON FUNCTION private.brizu_apelido_normalizar(text) IS
  'Apelido de quem é atendido (20261124003165): apóstrofo tipográfico vira simples, espaços em branco viram um só, sem espaço nas pontas; vazio vira NULL.';

CREATE FUNCTION private.brizu_apelido_valido(_apelido text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO ''
AS $$
  SELECT _apelido IS NOT NULL
     AND pg_catalog.char_length(_apelido) BETWEEN 2 AND 40
     AND _apelido ~ '^[A-Za-zÀ-ÖØ-öø-ÿĀ-ž'' -]+$'
     AND _apelido ~ '[A-Za-zÀ-ÖØ-öø-ÿĀ-ž]'
     AND _apelido !~ '  '
     AND _apelido = pg_catalog.btrim(_apelido)
$$;
COMMENT ON FUNCTION private.brizu_apelido_valido(text) IS
  'Apelido de quem é atendido (20261124003165), já normalizado: 2 a 40 caracteres, só letras latinas (com acento), espaço simples, apóstrofo e hífen, ao menos uma letra. Vai para o lembrete do WhatsApp e o cartão da agenda: sem dígito, quebra de linha, marcação ou ponto.';

REVOKE ALL ON FUNCTION private.brizu_apelido_normalizar(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.brizu_apelido_valido(text) FROM PUBLIC, anon, authenticated;
-- as checagens de appointments.atendido_nome e de atendidos_da_ficha.apelido rodam com o papel de quem
-- grava: a equipe muda o horário pela API (authenticated) e o CHECK é avaliado em todo UPDATE da linha.
-- Função pura, sem leitura de tabela (mesmo caso da private.brizu_cadastro_fone_nacional). anon não grava.
GRANT EXECUTE ON FUNCTION private.brizu_apelido_valido(text) TO authenticated, service_role;

-- ---------------------------------------------------------------- 2. atendidos da ficha
CREATE TABLE public.atendidos_da_ficha (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  apelido text NOT NULL CONSTRAINT atendidos_da_ficha_apelido_valido CHECK (private.brizu_apelido_valido(apelido)),
  created_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
COMMENT ON TABLE public.atendidos_da_ficha IS
  'Pessoas que a ficha agenda além do titular (20261124003165): só o apelido. O horário fica na ficha do responsável (appointments.client_id) e aponta para a pessoa em appointments.atendido_id. Até 6 ativas por ficha. Lida pela equipe da loja; gravada só por funções do servidor.';
CREATE UNIQUE INDEX atendidos_da_ficha_apelido_uniq
  ON public.atendidos_da_ficha (client_id, lower(apelido)) WHERE archived_at IS NULL;
CREATE INDEX atendidos_da_ficha_shop_idx ON public.atendidos_da_ficha (shop_id);

CREATE FUNCTION private.brizu_atendido_confere()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_loja uuid;
  v_anonimizada timestamptz;
  v_ativos integer;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.client_id IS DISTINCT FROM OLD.client_id OR NEW.shop_id IS DISTINCT FROM OLD.shop_id) THEN
    RAISE EXCEPTION 'atendido_nao_muda_de_ficha' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- FOR SHARE conflita com o UPDATE que grava clients.anonimizada_em: ou a
    -- anonimização espera este cadastro terminar (e o DELETE dela já o vê), ou
    -- este espera a anonimização e lê a data gravada. Sem a trava, um cadastro
    -- ainda não confirmado escapava do DELETE e o apelido sobrava na ficha
    -- anonimizada. Só no INSERT: no UPDATE a linha já existe e o DELETE da
    -- anonimização espera por ela e a apaga (sem ciclo de travas). Ordem: a
    -- ficha primeiro, depois a trava do limite (a mesma em todo caminho).
    SELECT c.shop_id, c.anonimizada_em INTO v_loja, v_anonimizada
      FROM public.clients c WHERE c.id = NEW.client_id
       FOR SHARE;
    IF v_loja IS DISTINCT FROM NEW.shop_id THEN
      RAISE EXCEPTION 'atendido_de_outra_loja' USING ERRCODE = '23514';
    END IF;
    IF v_anonimizada IS NOT NULL THEN
      RAISE EXCEPTION 'ficha_anonimizada' USING ERRCODE = '23514';
    END IF;
  END IF;
  -- o limite conta as ativas; vale ao criar e ao desarquivar. A trava por ficha
  -- serializa dois cadastros simultâneos (sem ela, os dois contariam 5)
  IF NEW.archived_at IS NULL AND (TG_OP = 'INSERT' OR OLD.archived_at IS NOT NULL) THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('brizu-atendidos:' || NEW.client_id::text, 0));
    SELECT count(*) INTO v_ativos
      FROM public.atendidos_da_ficha t
     WHERE t.client_id = NEW.client_id AND t.archived_at IS NULL AND t.id <> NEW.id;
    IF v_ativos >= 6 THEN
      RAISE EXCEPTION 'limite_de_atendidos' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_atendido_confere() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER brizu_atendido_confere
  BEFORE INSERT OR UPDATE ON public.atendidos_da_ficha
  FOR EACH ROW EXECUTE FUNCTION private.brizu_atendido_confere();

ALTER TABLE public.atendidos_da_ficha ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.atendidos_da_ficha FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.atendidos_da_ficha TO authenticated;
GRANT ALL ON public.atendidos_da_ficha TO service_role;
-- a equipe da loja (dona, administração, gerência, recepção): a mesma régua da
-- leitura das fichas ("Cli: staff read"); o profissional e outra loja não leem
CREATE POLICY "Atendidos: equipe le" ON public.atendidos_da_ficha
  FOR SELECT TO authenticated
  USING (public.is_shop_staff(shop_id, (SELECT auth.uid())));

-- ---------------------------------------------------------------- 3. no agendamento
ALTER TABLE public.appointments
  ADD COLUMN atendido_nome text,
  ADD COLUMN atendido_id uuid REFERENCES public.atendidos_da_ficha(id) ON DELETE SET NULL,
  -- a prova da confirmação de quem agendou para outra pessoa (R61, fatia 2):
  -- quando foi aceita e a versão do texto; nenhum dado a mais da pessoa atendida
  ADD COLUMN atendido_declaracao_em timestamptz,
  ADD COLUMN atendido_declaracao_versao text;
-- colunas novas, todas NULL: NOT VALID + VALIDATE não segura a tabela enquanto confere
ALTER TABLE public.appointments
  ADD CONSTRAINT appointments_atendido_nome_valido
    CHECK (atendido_nome IS NULL OR private.brizu_apelido_valido(atendido_nome)) NOT VALID,
  ADD CONSTRAINT appointments_atendido_com_nome
    CHECK (atendido_id IS NULL OR atendido_nome IS NOT NULL) NOT VALID,
  -- data e versão andam juntas, e só existem com o nome de quem é atendido
  ADD CONSTRAINT appointments_atendido_declaracao_coerente
    CHECK ((atendido_declaracao_em IS NULL) = (atendido_declaracao_versao IS NULL)
           AND (atendido_declaracao_em IS NULL OR atendido_nome IS NOT NULL)) NOT VALID;
ALTER TABLE public.appointments VALIDATE CONSTRAINT appointments_atendido_nome_valido;
ALTER TABLE public.appointments VALIDATE CONSTRAINT appointments_atendido_com_nome;
ALTER TABLE public.appointments VALIDATE CONSTRAINT appointments_atendido_declaracao_coerente;
CREATE INDEX appointments_atendido_idx ON public.appointments (atendido_id) WHERE atendido_id IS NOT NULL;
COMMENT ON COLUMN public.appointments.atendido_nome IS
  'Quem é atendido, quando não é o dono da ficha (20261124003165): retrato do nome no momento do agendamento. NULL = o próprio dono da ficha.';
COMMENT ON COLUMN public.appointments.atendido_declaracao_em IS
  'Quando quem agendou confirmou que pode agendar para essa pessoa (responsável ou autorizado, se menor de idade). NULL = sem confirmação: horário para o próprio dono da ficha, marcado pela equipe, ou nome trocado depois. Some junto com o nome.';
COMMENT ON COLUMN public.appointments.atendido_declaracao_versao IS
  'A versão do texto confirmado (private.brizu_declaracao_versao_aceita); junto com atendido_declaracao_em.';

-- As versões do texto da confirmação que as reservas aceitam. Trocar o texto:
-- 1) migração que acrescenta a versão nova aqui (as duas valem); 2) deploy do app
-- com o texto novo; 3) migração que tira a antiga. Página aberta com a antiga
-- recebe declaracao_desatualizada, e a rota devolve o texto vigente.
CREATE FUNCTION private.brizu_declaracao_versao_aceita(_versao text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $$
  SELECT _versao IS NOT NULL AND _versao = ANY (ARRAY['r61-v1']);
$$;
REVOKE ALL ON FUNCTION private.brizu_declaracao_versao_aceita(text) FROM PUBLIC, anon, authenticated;

COMMENT ON COLUMN public.appointments.atendido_id IS
  'A pessoa de atendidos_da_ficha, quando o horário foi ligado a ela (só da MESMA ficha e loja). Os pontos, o pacote, a falta e o sinal continuam com a ficha (client_id).';

CREATE FUNCTION private.brizu_atendido_da_mesma_ficha()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_anonimizada timestamptz;
BEGIN
  -- R61, fatia 2: a confirmação vale para o nome confirmado. Sem nome, some; nome
  -- trocado sem confirmação nova (data igual à de antes), some também: mudar quem
  -- será atendido pede a caixa de novo. Remarcar não mexe no nome e a mantém.
  IF NEW.atendido_nome IS NULL
     OR (TG_OP = 'UPDATE'
         AND NEW.atendido_nome IS DISTINCT FROM OLD.atendido_nome
         AND NEW.atendido_declaracao_em IS NOT DISTINCT FROM OLD.atendido_declaracao_em) THEN
    NEW.atendido_declaracao_em := NULL;
    NEW.atendido_declaracao_versao := NULL;
  END IF;
  -- o nome passa a existir neste horário (novo, nome antes vazio ou outra
  -- ficha): a ficha é lida com FOR SHARE, que conflita com o UPDATE da
  -- anonimização, e a ficha anonimizada recusa. Quando o nome já existia, o
  -- UPDATE da anonimização casa a linha, espera esta transação e limpa a versão
  -- nova; travar aí só criaria ciclo (linha do horário x ficha). A limpeza da
  -- própria anonimização grava nome NULL e não entra aqui.
  IF NEW.atendido_nome IS NOT NULL
     AND (TG_OP = 'INSERT'
          OR OLD.atendido_nome IS NULL
          OR NEW.client_id IS DISTINCT FROM OLD.client_id) THEN
    SELECT c.anonimizada_em INTO v_anonimizada
      FROM public.clients c WHERE c.id = NEW.client_id
       FOR SHARE;
    IF v_anonimizada IS NOT NULL THEN
      RAISE EXCEPTION 'ficha_anonimizada' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.atendido_id IS NOT NULL
     AND (TG_OP = 'INSERT'
          OR NEW.atendido_id IS DISTINCT FROM OLD.atendido_id
          OR NEW.client_id IS DISTINCT FROM OLD.client_id
          OR NEW.shop_id IS DISTINCT FROM OLD.shop_id)
     AND NOT EXISTS (
       SELECT 1 FROM public.atendidos_da_ficha t
        WHERE t.id = NEW.atendido_id
          AND t.client_id = NEW.client_id
          AND t.shop_id = NEW.shop_id
          -- arquivado não recebe horário novo; o que já apontava para ele fica
          AND (t.archived_at IS NULL OR (TG_OP = 'UPDATE' AND NEW.atendido_id = OLD.atendido_id))
     ) THEN
    RAISE EXCEPTION 'atendido_de_outra_ficha' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_atendido_da_mesma_ficha() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER brizu_atendido_da_mesma_ficha
  BEFORE INSERT OR UPDATE OF atendido_id, atendido_nome, client_id, shop_id ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION private.brizu_atendido_da_mesma_ficha();

-- ---------------------------------------------------------------- 4. anonimização
-- O mesmo ponto da R49 (brizu_r49_apagar_copia): lgpd_anonimizar_ficha grava
-- clients.anonimizada_em e este gatilho apaga os atendidos e o nome deles nos
-- horários da ficha, na mesma transação.
CREATE FUNCTION private.brizu_atendidos_da_ficha_anonimizada()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  UPDATE public.appointments
     SET atendido_id = NULL, atendido_nome = NULL,
         atendido_declaracao_em = NULL, atendido_declaracao_versao = NULL
   WHERE client_id = NEW.id AND (atendido_id IS NOT NULL OR atendido_nome IS NOT NULL);
  DELETE FROM public.atendidos_da_ficha WHERE client_id = NEW.id;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_atendidos_da_ficha_anonimizada() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER brizu_atendidos_da_ficha_anonimizada
  AFTER UPDATE OF anonimizada_em ON public.clients
  FOR EACH ROW WHEN (OLD.anonimizada_em IS NULL AND NEW.anonimizada_em IS NOT NULL)
  EXECUTE FUNCTION private.brizu_atendidos_da_ficha_anonimizada();

-- ---------------------------------------------------------------- 5. reservas
-- As três recebem _atendido_nome e _declaracao_versao no FIM (DEFAULT NULL: quem
-- chama sem eles não muda). Com o nome, a confirmação é obrigatória (fatia 2).
-- DROP + CREATE: CREATE OR REPLACE com argumento novo criaria uma SEGUNDA função
-- (sobrecarga) ao lado da antiga. Os GRANT de antes (só service_role) são
-- repetidos logo abaixo. Corpo igual ao vigente, fora as linhas marcadas 3165.
DROP FUNCTION public.book_appointment_guest_com_reserva(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text, uuid);
DROP FUNCTION public.book_appointment_whatsapp(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text, text, uuid, uuid);
DROP FUNCTION public.book_appointment_guest(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text);

CREATE FUNCTION public.book_appointment_guest(_shop_id uuid, _professional_id uuid, _service_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone, _guest_name text, _guest_phone text, _guest_email text DEFAULT NULL::text, _notes text DEFAULT NULL::text, _idempotency_key text DEFAULT NULL::text, _atendido_nome text DEFAULT NULL::text, _declaracao_versao text DEFAULT NULL::text)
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
  -- 20261124003165: quem vai ser atendido, quando não é quem agenda. Só o
  -- retrato do nome no agendamento: esta função NUNCA cria, lista nem liga
  -- atendidos da ficha (R4: saber o telefone não dá acesso ao que a ficha guarda)
  _atendido_nome := private.brizu_apelido_normalizar(_atendido_nome);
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
  IF _atendido_nome IS NOT NULL AND NOT private.brizu_apelido_valido(_atendido_nome) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'atendido_nome_invalid'::text;
    RETURN;
  END IF;
  -- R61, fatia 2: para outra pessoa, só com a confirmação de quem agenda (o banco
  -- confere; a tela não basta). Sem atendido, a versão não se aplica e é ignorada.
  -- Se a versão é a vigente, é conferido DEPOIS da chave de idempotência: a
  -- repetição de um pedido já gravado recebe a resposta gravada, mesmo que a
  -- versão tenha saído das aceitas no meio
  IF _atendido_nome IS NULL THEN
    _declaracao_versao := NULL;
  ELSIF _declaracao_versao IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'declaracao_obrigatoria'::text;
    RETURN;
  END IF;

  _request_hash := encode(
    extensions.digest(
      concat_ws(chr(31), _shop_id::text, _professional_id::text, _service_id::text,
        _starts_at::text, _ends_at::text, _guest_name, _guest_phone,
        coalesce(_normalized_email, ''), coalesce(_notes, ''),
        -- 20261124003165: o atendido entra no pedido; concat_ws pula o NULL, então o
        -- hash de quem não informa atendido é o mesmo de antes desta migração
        _atendido_nome, _declaracao_versao),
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
    -- loja). O preenchimento no fim da 20261124001760 gravou o shop_id das
    -- chaves antigas cuja reserva ainda existia.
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
  -- R61, fatia 2: a versão da confirmação tem de ser uma das aceitas (depois da chave)
  IF _declaracao_versao IS NOT NULL AND NOT private.brizu_declaracao_versao_aceita(_declaracao_versao) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'declaracao_desatualizada'::text;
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
        -- 20261124002930 (F23, rodadas 5 a 8): a irmã marcada para conciliação,
        -- sem conta, não recusa o número (a titular trocou de número e ela
        -- ficou com o antigo); a ficha nova entra e a conciliação a revê
        AND (NOT c.telefone_em_conciliacao OR c.auth_user_id IS NOT NULL OR c.user_id IS NOT NULL)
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
    INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente,
                                user_id, auth_user_id)
    VALUES (_shop_id, _guest_name, _fone,
            CASE WHEN _conta_logada IS NOT NULL AND NOT _fone_provado THEN NULL
                 ELSE _normalized_email END,
            -- 20261124003143: aqui quem digita o e-mail é quem agenda
            _normalized_email IS NOT NULL AND (_conta_logada IS NULL OR _fone_provado),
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
    starts_at, ends_at, status, price, notes, agendado_por, atendido_nome,
    atendido_declaracao_em, atendido_declaracao_versao
  ) VALUES (
    _shop_id, _professional_id, _service_id, _client,
    _starts_at, _ends_at, 'pending', _validation.authoritative_price,
    nullif(left(trim(coalesce(_notes, '')), 500), ''),
    -- 20261124002330: quem agendou logado vê, remarca e cancela pelo /app
    -- (eh_agendamento_do_usuario) sem ganhar a ficha; WhatsApp e visitante: NULL
    _agendado_por,
    _atendido_nome,
    CASE WHEN _declaracao_versao IS NOT NULL THEN now() END,
    _declaracao_versao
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

CREATE FUNCTION public.book_appointment_whatsapp(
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
  _request_id uuid DEFAULT NULL::uuid,
  _atendido_nome text DEFAULT NULL::text,
  _declaracao_versao text DEFAULT NULL::text
)
 RETURNS TABLE(ok boolean, appointment_id uuid, client_id uuid, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  _r record;
  _ag record;
  _repeticao_viva boolean := false;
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
  -- 20261124002930 (F23, rodadas 5 a 8): a repetição de uma reserva já
  -- gravada com esta chave, nesta loja e ainda viva (não cancelada nem falta),
  -- vai para a guest, que devolve a gravada (ou idempotency_key_reused); a
  -- recusa por ambiguidade fica para pedido novo. Na mesma ordem de travas da
  -- guest (a da chave, depois a linha da reserva FOR SHARE): um cancelamento
  -- concorrente espera, e a guest vê a reserva viva e não reserva de novo
  IF _idempotency_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('public_booking:' || _idempotency_key, 0));
    PERFORM 1
       FROM public.idempotency_keys i
       JOIN public.appointments a ON a.id = nullif(i.response_body ->> 'appointment_id', '')::uuid
      WHERE i.key = _idempotency_key
        AND i.scope = 'public_booking'
        AND i.expires_at > now()
        AND coalesce((i.response_body ->> 'ok')::boolean, false)
        AND i.response_body ->> 'shop_id' = _shop_id::text
        AND a.shop_id = _shop_id
        AND a.status NOT IN ('canceled', 'no_show')
        FOR SHARE OF a;
    _repeticao_viva := FOUND;
  END IF;
  IF private.brizu_fone_nacional_valido(_guest_phone)
     AND private.brizu_fone_ambiguo(_shop_id, private.brizu_cadastro_fone_nacional(_guest_phone))
     AND NOT _repeticao_viva THEN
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
    _idempotency_key => _idempotency_key,
    _atendido_nome => _atendido_nome,
    _declaracao_versao => _declaracao_versao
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

CREATE FUNCTION public.book_appointment_guest_com_reserva(
  _shop_id uuid,
  _professional_id uuid,
  _service_id uuid,
  _starts_at timestamptz,
  _ends_at timestamptz,
  _guest_name text,
  _guest_phone text,
  _guest_email text DEFAULT NULL,
  _notes text DEFAULT NULL,
  _idempotency_key text DEFAULT NULL,
  _auth_user_id uuid DEFAULT NULL,
  _atendido_nome text DEFAULT NULL,
  _declaracao_versao text DEFAULT NULL
)
RETURNS TABLE(ok boolean, appointment_id uuid, client_id uuid, error text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $fn$
DECLARE
  _r record;
  _repeticao boolean := false;
  _preco_centavos bigint;
  _valor bigint;
  _conta record;
BEGIN
  -- sinal de "reserva criada nesta chamada" (book_appointment_guest o liga só
  -- no INSERT): limpo antes, para nada de uma chamada anterior valer aqui
  PERFORM set_config('brizu.reserva_criada', '', true);
  -- conta logada (token validado pela rota web): só nesta transação, e limpa
  -- logo depois, para nenhuma outra chamada da mesma transação herdar
  PERFORM set_config('brizu.agendamento_conta', coalesce(_auth_user_id::text, ''), true);
  SELECT b.ok, b.appointment_id, b.client_id, b.error INTO _r
    FROM public.book_appointment_guest(
      _shop_id, _professional_id, _service_id, _starts_at, _ends_at,
      _guest_name, _guest_phone, _guest_email, _notes, _idempotency_key,
      _atendido_nome => _atendido_nome,
      _declaracao_versao => _declaracao_versao
    ) AS b;
  PERFORM set_config('brizu.agendamento_conta', '', true);

  -- repetição = a reserva devolvida NÃO foi criada nesta chamada (resposta
  -- gravada de uma reserva viva), pelo sinal explícito da função interna — nem
  -- pela existência da chave (com a 001760 a chave de uma reserva encerrada é
  -- rebindada para uma reserva NOVA, que tem de receber a retenção) nem por
  -- created_at = now() (igual para tudo criado na mesma transação)
  _repeticao := _r.appointment_id IS NULL
    OR coalesce(current_setting('brizu.reserva_criada', true), '') IS DISTINCT FROM _r.appointment_id::text;
  PERFORM set_config('brizu.reserva_criada', '', true);

  IF _r.ok IS TRUE AND _r.appointment_id IS NOT NULL AND NOT _repeticao THEN
    SELECT t.policy_type, t.deposit_type, t.deposit_value INTO _conta
      FROM public.tenant_payment_accounts t
     WHERE t.shop_id = _shop_id
       AND t.policy_type IN ('FULL', 'DEPOSIT')
       AND t.stripe_status = 'ACTIVE'
       AND t.stripe_connected_account_id IS NOT NULL
       AND (t.card_enabled OR t.pix_enabled);

    IF FOUND THEN
      SELECT round(coalesce(a.price, 0) * 100) INTO _preco_centavos
        FROM public.appointments a WHERE a.id = _r.appointment_id;

      _valor := 0;
      IF _preco_centavos > 0 THEN
        IF _conta.policy_type = 'FULL' THEN
          _valor := _preco_centavos;
        ELSIF _conta.deposit_type IN ('PERCENTAGE', 'FIXED') AND _conta.deposit_value > 0 THEN
          _valor := CASE _conta.deposit_type
                      WHEN 'PERCENTAGE' THEN round(_preco_centavos * least(_conta.deposit_value, 100) / 100)
                      ELSE round(_conta.deposit_value * 100)
                    END;
          _valor := least(_valor, _preco_centavos);
        END IF;
      END IF;

      IF _valor >= 50 THEN
        UPDATE public.appointments a
           SET payment_hold_until = greatest(coalesce(a.payment_hold_until, now()),
                                             now() + interval '33 minutes')
         WHERE a.id = _r.appointment_id
           AND a.shop_id = _shop_id
           AND a.status = 'pending';
      END IF;
    END IF;
  END IF;

  RETURN QUERY SELECT _r.ok, _r.appointment_id, _r.client_id, _r.error;
END;
$fn$;

COMMENT ON FUNCTION public.book_appointment_guest_com_reserva(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text, uuid, text, text) IS
  'Agendamento público pela web: book_appointment_guest + reserva do horário (payment_hold_until) na mesma transação, quando a loja vai cobrar online. _auth_user_id = conta logada (token validado pela rota). _atendido_nome = quem vai ser atendido, quando não é quem agenda (20261124003165); com ele, _declaracao_versao (a confirmação de quem agenda, versão vigente) é obrigatória. Só service_role.';

-- o DROP levou os comentários de guest e whatsapp; repostos (com a nota do argumento novo)
COMMENT ON FUNCTION public.book_appointment_guest(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text, text, text) IS
  'Internal service-role mutation for public booking; HTTP routes enforce rate limits and vertical boundaries. _atendido_nome = quem vai ser atendido, quando não é quem agenda (20261124003165); com ele, _declaracao_versao (a confirmação de quem agenda, versão vigente) é obrigatória.';
COMMENT ON FUNCTION public.book_appointment_whatsapp(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text, text, uuid, uuid, text, text) IS
  'Reserva pelo WhatsApp: book_appointment_guest + marcador WHATSAPP_BOOKING_CREATED na mesma transação. _atendido_nome = quem vai ser atendido, quando não é quem agenda (20261124003165); com ele, _declaracao_versao (a confirmação de quem agenda, versão vigente) é obrigatória.';

-- a mesma ACL de antes da troca (só service_role executa as três)
REVOKE ALL ON FUNCTION public.book_appointment_guest(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.book_appointment_guest(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text, text, text)
  TO service_role;
REVOKE ALL ON FUNCTION public.book_appointment_whatsapp(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text, text, uuid, uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.book_appointment_whatsapp(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text, text, uuid, uuid, text, text)
  TO service_role;
REVOKE ALL ON FUNCTION public.book_appointment_guest_com_reserva(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text, uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.book_appointment_guest_com_reserva(uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text, uuid, text, text)
  TO service_role;

-- 20261124003165 (R61): a reserva do cliente logado (o pai na própria conta,
-- marcando para o filho) ganha o nome de quem será atendido e a confirmação, como
-- as reservas do convidado. DROP + CREATE pelo mesmo motivo das três de cima; o
-- corpo é o vigente (20261124002300), fora as linhas marcadas 3165.
DROP FUNCTION public.book_appointment_customer(uuid, uuid, uuid, uuid, timestamptz, timestamptz, text, text);

CREATE FUNCTION public.book_appointment_customer(_shop_id uuid, _professional_id uuid, _service_id uuid, _client_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone, _notes text DEFAULT NULL::text, _idempotency_key text DEFAULT NULL::text, _atendido_nome text DEFAULT NULL::text, _declaracao_versao text DEFAULT NULL::text)
 RETURNS TABLE(ok boolean, appointment_id uuid, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  _user_id uuid := auth.uid();
  _validation record;
  _appointment uuid;
  _stored record;
  _request_hash text;
BEGIN
  IF _user_id IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, 'not_authenticated'::text;
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.clients c
    WHERE c.id = _client_id
      AND c.shop_id = _shop_id
      AND (c.auth_user_id = _user_id OR c.user_id = _user_id)
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'client_not_allowed'::text;
    RETURN;
  END IF;

  -- 20261124003165 (R61): o pai logado marca para o filho na mesma conta. Só o
  -- retrato do nome, na regra do banco, e com a confirmação de quem agenda
  -- (fatia 2); sem nome, a versão é ignorada. A versão aceita é conferida depois
  -- da chave de idempotência, como na reserva do convidado
  _atendido_nome := private.brizu_apelido_normalizar(_atendido_nome);
  IF _atendido_nome IS NOT NULL AND NOT private.brizu_apelido_valido(_atendido_nome) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'atendido_nome_invalid'::text;
    RETURN;
  END IF;
  IF _atendido_nome IS NULL THEN
    _declaracao_versao := NULL;
  ELSIF _declaracao_versao IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, 'declaracao_obrigatoria'::text;
    RETURN;
  END IF;

  _request_hash := encode(
    extensions.digest(
      concat_ws(chr(31), _user_id::text, _shop_id::text, _professional_id::text,
        _service_id::text, _client_id::text, _starts_at::text, _ends_at::text,
        coalesce(_notes, ''),
        -- 20261124003165: concat_ws pula NULL, então sem atendido o hash é o de antes
        _atendido_nome, _declaracao_versao),
      'sha256'
    ),
    'hex'
  );

  IF _idempotency_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('customer_booking:' || _idempotency_key, 0));
    SELECT i.scope, i.response_body, i.expires_at
    INTO _stored
    FROM public.idempotency_keys i
    WHERE i.key = _idempotency_key
    FOR UPDATE;
    IF FOUND AND _stored.expires_at > now() THEN
      IF _stored.scope <> 'customer_booking'
         OR _stored.response_body ->> 'request_hash' IS DISTINCT FROM _request_hash THEN
        RETURN QUERY SELECT false, NULL::uuid, 'idempotency_key_reused'::text;
        RETURN;
      END IF;
      RETURN QUERY SELECT
        coalesce((_stored.response_body ->> 'ok')::boolean, false),
        nullif(_stored.response_body ->> 'appointment_id', '')::uuid,
        _stored.response_body ->> 'error';
      RETURN;
    END IF;
    IF FOUND THEN
      DELETE FROM public.idempotency_keys WHERE key = _idempotency_key;
    END IF;
  END IF;

  -- R61, fatia 2: a versão da confirmação tem de ser uma das aceitas (depois da chave)
  IF _declaracao_versao IS NOT NULL AND NOT private.brizu_declaracao_versao_aceita(_declaracao_versao) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'declaracao_desatualizada'::text;
    RETURN;
  END IF;

  SELECT * INTO _validation
  FROM public.dz23_validate_public_booking(
    _shop_id, _professional_id, _service_id, _starts_at, _ends_at
  );
  IF _validation.reason IS NOT NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, _validation.reason;
    RETURN;
  END IF;

  PERFORM private.trava_profissional(_professional_id);

  IF EXISTS (
    SELECT 1 FROM public.appointments a
    WHERE a.professional_id = _professional_id
      AND a.status NOT IN ('canceled', 'no_show')
      AND tstzrange(a.starts_at, a.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) OR EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks b
    WHERE b.shop_id = _shop_id
      AND (b.professional_id IS NULL OR b.professional_id = _professional_id)
      AND tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) OR EXISTS (
    SELECT 1 FROM public.appointment_holds h
    WHERE h.professional_id = _professional_id
      AND h.expires_at > now()
      AND h.held_by <> _user_id
      AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.calendar_busy_blocks c
    WHERE c.professional_id = _professional_id
      AND c.start_time < _ends_at AND c.end_time > _starts_at
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'professional_busy_google_calendar'::text;
    RETURN;
  END IF;

  INSERT INTO public.appointments (
    shop_id, professional_id, service_id, client_id,
    starts_at, ends_at, status, price, notes,
    atendido_nome, atendido_declaracao_em, atendido_declaracao_versao
  ) VALUES (
    _shop_id, _professional_id, _service_id, _client_id,
    _starts_at, _ends_at, 'pending', _validation.authoritative_price,
    nullif(left(trim(coalesce(_notes, '')), 500), ''),
    _atendido_nome,
    CASE WHEN _declaracao_versao IS NOT NULL THEN now() END,
    _declaracao_versao
  ) RETURNING id INTO _appointment;

  IF _idempotency_key IS NOT NULL THEN
    INSERT INTO public.idempotency_keys (
      key, scope, response_status, response_body, expires_at
    ) VALUES (
      _idempotency_key,
      'customer_booking',
      201,
      jsonb_build_object(
        'ok', true,
        'appointment_id', _appointment,
        'error', NULL,
        'request_hash', _request_hash
      ),
      now() + interval '24 hours'
    );
  END IF;

  RETURN QUERY SELECT true, _appointment, NULL::text;
EXCEPTION
  WHEN unique_violation OR exclusion_violation THEN
    RETURN QUERY SELECT false, NULL::uuid, 'slot_taken'::text;
END;
$function$;

COMMENT ON FUNCTION public.book_appointment_customer(uuid, uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text) IS
  'Authenticated customer booking with tenant ownership and server-authoritative price, service, professional and schedule validation. _atendido_nome = quem vai ser atendido, quando não é quem agenda (20261124003165); com ele, _declaracao_versao (a confirmação de quem agenda, versão vigente) é obrigatória.';
-- a mesma ACL de antes da troca (a pessoa logada executa; o banco confere a ficha)
REVOKE ALL ON FUNCTION public.book_appointment_customer(uuid, uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.book_appointment_customer(uuid, uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text)
  TO authenticated, service_role;

-- ---------------------------------------------------------------- 6. decisão da anonimização
-- Corpo igual ao da 20261124002880, mais a linha da tabela nova.
CREATE OR REPLACE FUNCTION private.lgpd_decisao_por_tabela()
RETURNS TABLE (tabela text, coluna text, decisao text)
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $$
  VALUES
    -- dado pessoal sem obrigação legal: apagado
    ('public.appointment_holds', 'client_id', 'apagar'),
    -- 20261124003165: quem a ficha agenda além do titular (só o apelido)
    ('public.atendidos_da_ficha', 'client_id', 'apagar'),
    ('public.barber_waiting_list', 'client_id', 'apagar'),
    ('public.before_after_photos', 'client_id', 'apagar'),
    ('public.brizu_observacoes_da_ficha', 'client_id', 'apagar'),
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

-- ---------------------------------------------------------------- 7. exportação do titular
-- Corpo igual ao da 20261124002910, mais o atendido de cada agendamento e a seção
-- "pessoas_atendidas" (com a contagem no registro do pedido).
CREATE OR REPLACE FUNCTION public.exportar_dados_do_titular(
  _user_id uuid,
  _ip text DEFAULT NULL,
  _user_agent text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_limite constant integer := 3;
  v_janela constant interval := interval '1 hour';
  v_recentes integer;
  v_mais_antigo timestamptz;
  v_email text;
  v_fichas uuid[];
  v_conta jsonb;
  v_lojas jsonb;
  v_fichas_json jsonb;
  v_agendamentos jsonb;
  v_atendidos jsonb;
  v_consentimentos jsonb;
  v_nps jsonb;
  v_avaliacoes jsonb;
  v_pagamentos jsonb;
  v_pacotes jsonb;
  v_assinaturas jsonb;
  v_fidelidade jsonb;
  v_fila jsonb;
  v_canais jsonb;
  v_equipe jsonb;
  v_exclusao jsonb;
  v_anamnese jsonb;
  v_fichas_tecnicas jsonb;
  v_fotos jsonb;
  v_conversas jsonb;
  v_qtd_mensagens integer;
  v_sofia jsonb;
  v_pedidos_lgpd jsonb;
  -- teto por conversa: as mais recentes; o total vem junto (o resto, peça à loja)
  v_teto_de_mensagens constant integer := 2000;
  v_arquivo jsonb;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'titular_obrigatorio';
  END IF;

  SELECT u.email INTO v_email FROM auth.users AS u WHERE u.id = _user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'titular_inexistente';
  END IF;

  -- limite, sem corrida: dois pedidos da mesma conta esperam um pelo outro
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('lgpd.exportacao_dados:' || _user_id::text, 0));
  SELECT pg_catalog.count(*), pg_catalog.min(l.created_at)
    INTO v_recentes, v_mais_antigo
    FROM public.platform_audit_log AS l
   WHERE l.action = 'lgpd.exportacao_dados'
     AND l.target_user_id = _user_id
     AND l.created_at > pg_catalog.now() - v_janela;
  IF v_recentes >= v_limite THEN
    RETURN pg_catalog.jsonb_build_object(
      'situacao', 'limite',
      'tentar_em_segundos', GREATEST(1, pg_catalog.ceil(EXTRACT(EPOCH FROM
        (v_mais_antigo + v_janela) - pg_catalog.now())))::integer);
  END IF;

  -- fichas do titular (mesmo predicado de public.eh_cliente_do_usuario)
  SELECT COALESCE(pg_catalog.array_agg(c.id), ARRAY[]::uuid[]) INTO v_fichas
    FROM public.clients AS c
   WHERE c.auth_user_id = _user_id OR c.user_id = _user_id;

  -- conta
  SELECT pg_catalog.jsonb_build_object(
           'email', u.email,
           'email_confirmado_em', u.email_confirmed_at,
           'telefone', u.phone,
           'telefone_confirmado_em', u.phone_confirmed_at,
           'criada_em', u.created_at,
           'ultimo_acesso_em', u.last_sign_in_at,
           'nome', p.full_name,
           'telefone_do_perfil', p.phone,
           'idioma', p.locale,
           'preferencias_de_aviso', p.notification_preferences,
           'tem_foto_de_perfil', (p.avatar_url IS NOT NULL
                                  OR p.foto_cliente_caminho IS NOT NULL
                                  OR p.foto_profissional_caminho IS NOT NULL),
           'papeis_na_plataforma', (SELECT COALESCE(pg_catalog.jsonb_agg(r.role::text ORDER BY r.role::text), '[]'::jsonb)
                                      FROM public.user_roles AS r WHERE r.user_id = _user_id))
    INTO v_conta
    FROM auth.users AS u
    LEFT JOIN public.profiles AS p ON p.id = u.id
   WHERE u.id = _user_id;

  -- lojas onde há ficha, com o contato público (para pedir o que fica de fora)
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'endereco', NULLIF(pg_catalog.concat_ws(', ', s.address, s.neighborhood, s.city, s.state), ''),
           'telefone', s.phone,
           'whatsapp', s.whatsapp,
           'email', s.email) ORDER BY s.name), '[]'::jsonb)
    INTO v_lojas
    FROM public.shops AS s
   WHERE s.id IN (SELECT c.shop_id FROM public.clients AS c WHERE c.id = ANY (v_fichas));

  -- fichas
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'ficha_id', c.id,
           'loja', s.name,
           'nome_cadastrado', c.name,
           'telefone_cadastrado', c.phone,
           'email_cadastrado', c.email,
           -- 1904 = ano não informado (convenção da coluna): o titular nunca recebe o ano cru
           'aniversario', CASE WHEN pg_catalog.date_part('year', c.birthday) = 1904
                               THEN pg_catalog.to_char(c.birthday, 'DD/MM') || ' (ano não informado)'
                               ELSE pg_catalog.to_char(c.birthday, 'YYYY-MM-DD') END,
           'cadastrada_em', c.created_at,
           'pontos_de_fidelidade', c.loyalty_points,
           'saldo_de_cashback', c.cashback_balance,
           'pontuacao_de_confiabilidade', c.reliability_score,
           'atendimentos_concluidos', c.total_completed,
           'cancelamentos', c.total_canceled,
           'faltas', c.total_no_shows,
           'profissional_preferido', pp.name,
           'situacao', CASE WHEN c.archived_at IS NULL THEN 'ativa' ELSE 'arquivada' END,
           'arquivada_em', c.archived_at) ORDER BY s.name, c.created_at), '[]'::jsonb)
    INTO v_fichas_json
    FROM public.clients AS c
    JOIN public.shops AS s ON s.id = c.shop_id
    LEFT JOIN public.professionals AS pp ON pp.id = c.preferred_professional_id AND pp.shop_id = c.shop_id
   WHERE c.id = ANY (v_fichas);

  -- agendamentos: os das fichas e os que o titular fez logado (agendado_por);
  -- nenhum dado da ficha sai aqui (a de outra pessoa nunca aparece)
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'agendamento_id', a.id,
           'vinculo', CASE WHEN a.client_id = ANY (v_fichas) THEN 'sua_ficha' ELSE 'agendado_por_voce' END,
           'ficha_id', CASE WHEN a.client_id = ANY (v_fichas) THEN a.client_id END,
           'loja', s.name,
           'inicio', a.starts_at,
           'fim', a.ends_at,
           'duracao_minutos', (EXTRACT(EPOCH FROM (a.ends_at - a.starts_at)) / 60)::integer,
           'servico', sv.name,
           'profissional', pr.name,
           -- 20261124003165: de quem era o horário, quando não era de quem agendou; só
           -- nas fichas do titular (na ficha de outra pessoa o nome é dado dela)
           'atendido', CASE WHEN a.client_id = ANY (v_fichas) THEN a.atendido_nome END,
           -- R61, fatia 2: a prova da confirmação de quem agendou, pela mesma regra do nome
           'atendido_confirmacao_em', CASE WHEN a.client_id = ANY (v_fichas) THEN a.atendido_declaracao_em END,
           'atendido_confirmacao_versao', CASE WHEN a.client_id = ANY (v_fichas) THEN a.atendido_declaracao_versao END,
           'preco', a.price,
           'situacao', a.status::text,
           'origem', a.source,
           'criado_em', a.created_at,
           'cancelado_em', a.cancelled_at,
           'cancelado_por', CASE WHEN a.cancelled_by IS NULL THEN NULL
                                 WHEN a.cancelled_by = _user_id THEN 'voce' ELSE 'a_loja' END,
           'remarcado_em', a.rescheduled_at,
           'remarcado_por', CASE WHEN a.rescheduled_by IS NULL THEN NULL
                                 WHEN a.rescheduled_by = _user_id THEN 'voce' ELSE 'a_loja' END,
           'check_in_em', a.checked_in_at,
           'repeticao_de', a.recurrence_parent_id) ORDER BY a.starts_at), '[]'::jsonb)
    INTO v_agendamentos
    FROM public.appointments AS a
    JOIN public.shops AS s ON s.id = a.shop_id
    LEFT JOIN public.services AS sv ON sv.id = a.service_id
    LEFT JOIN public.professionals AS pr ON pr.id = a.professional_id
   WHERE a.client_id = ANY (v_fichas) OR a.agendado_por = _user_id;

  -- 20261124003165: as pessoas que as fichas do titular agendam (só o apelido)
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'ficha_id', t.client_id,
           'apelido', t.apelido,
           'criado_em', t.created_at,
           'arquivado_em', t.archived_at) ORDER BY t.created_at), '[]'::jsonb)
    INTO v_atendidos
    FROM public.atendidos_da_ficha AS t
    JOIN public.shops AS s ON s.id = t.shop_id
   WHERE t.client_id = ANY (v_fichas);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'ficha_id', cc.client_id,
           'tipo', cc.consent_type,
           'documento', cc.document_reference,
           'versao', cc.document_version,
           'situacao', cc.status,
           'aceito_em', cc.accepted_at,
           'revogado_em', cc.revoked_at,
           'expira_em', cc.expires_at,
           'origem', cc.origem,
           'texto_aceito', CASE WHEN cc.status = 'accepted' THEN cc.texto_apresentado END,
           'registrado_em', cc.created_at) ORDER BY cc.created_at, cc.id), '[]'::jsonb)
    INTO v_consentimentos
    FROM public.client_consents AS cc
    JOIN public.shops AS s ON s.id = cc.shop_id
   WHERE cc.client_id = ANY (v_fichas);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'agendamento_id', n.appointment_id,
           'nota', n.score,
           'comentario', n.comment,
           'respondida_em', n.created_at) ORDER BY n.created_at), '[]'::jsonb)
    INTO v_nps
    FROM public.nps_responses AS n
    JOIN public.shops AS s ON s.id = n.shop_id
   WHERE n.client_id = ANY (v_fichas);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'nome_exibido', r.author_name,
           'nota', r.rating,
           'comentario', r.comment,
           'escrita_em', r.created_at,
           'atualizada_em', r.updated_at,
           'resposta_publica_da_loja', r.owner_reply,
           'loja_respondeu_em', r.owner_replied_at,
           'sua_resposta', r.customer_reply,
           'voce_respondeu_em', r.customer_replied_at) ORDER BY r.created_at), '[]'::jsonb)
    INTO v_avaliacoes
    FROM public.shop_reviews AS r
    JOIN public.shops AS s ON s.id = r.shop_id
   WHERE r.user_id = _user_id;

  -- pagamentos: só valores e datas; nenhum id, URL ou código do provedor
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'agendamento_id', cp.appointment_id,
           'servico', cp.service_name,
           'valor_centavos', cp.amount_cents,
           'sinal_centavos', cp.deposit_amount_cents,
           'estornado_centavos', cp.refunded_cents,
           'moeda', cp.currency,
           'forma', cp.method,
           'situacao', cp.status,
           'criado_em', cp.created_at,
           'pago_em', cp.paid_at) ORDER BY cp.created_at), '[]'::jsonb)
    INTO v_pagamentos
    FROM public.customer_payments AS cp
    JOIN public.shops AS s ON s.id = cp.shop_id
   WHERE cp.client_id = ANY (v_fichas);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'pacote', sp.name,
           'sessoes_total', k.total_sessions,
           'sessoes_usadas', k.sessions_used,
           'valor_pago_centavos', k.price_paid_cents,
           'comprado_em', k.purchased_at,
           'expira_em', k.expires_at,
           'situacao', k.status) ORDER BY k.purchased_at), '[]'::jsonb)
    INTO v_pacotes
    FROM public.client_packages AS k
    JOIN public.shops AS s ON s.id = k.shop_id
    LEFT JOIN public.service_packages AS sp ON sp.id = k.package_id
   WHERE k.client_id = ANY (v_fichas);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'plano', sb.plan_name,
           'valor_centavos', sb.price_cents,
           'ciclo', sb.cycle,
           'situacao', sb.status,
           'beneficios', sb.benefits_snapshot,
           'iniciada_em', sb.started_at,
           'proxima_cobranca_em', sb.next_billing_at,
           'cancelada_em', sb.canceled_at) ORDER BY sb.started_at), '[]'::jsonb)
    INTO v_assinaturas
    FROM public.subscriptions AS sb
    JOIN public.shops AS s ON s.id = sb.shop_id
   WHERE sb.client_id = ANY (v_fichas);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'tipo', lt.kind,
           'pontos', lt.points_delta,
           'cashback_centavos', lt.cashback_delta_cents,
           'agendamento_id', lt.appointment_id,
           'em', lt.created_at) ORDER BY lt.created_at), '[]'::jsonb)
    INTO v_fidelidade
    FROM public.loyalty_transactions AS lt
    JOIN public.shops AS s ON s.id = lt.shop_id
   WHERE lt.client_id = ANY (v_fichas);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'servico', sv.name,
           'profissional', pr.name,
           'janela_inicio', w.window_start,
           'janela_fim', w.window_end,
           'situacao', w.status,
           'oferecido_em', w.offered_at,
           'entrou_em', w.created_at) ORDER BY w.created_at), '[]'::jsonb)
    INTO v_fila
    FROM public.barber_waiting_list AS w
    JOIN public.shops AS s ON s.id = w.shop_id
    LEFT JOIN public.services AS sv ON sv.id = w.service_id
    LEFT JOIN public.professionals AS pr ON pr.id = w.professional_id
   WHERE w.client_id = ANY (v_fichas);

  -- canais: nenhum endpoint, chave ou token (são credenciais de entrega)
  SELECT pg_catalog.jsonb_build_object(
           'navegadores_com_aviso', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'navegador', ps.user_agent,
                      'loja', s.name,
                      'cadastrado_em', ps.created_at,
                      'visto_por_ultimo_em', ps.last_seen_at) ORDER BY ps.created_at), '[]'::jsonb)
               FROM public.push_subscriptions AS ps
               LEFT JOIN public.shops AS s ON s.id = ps.shop_id
              WHERE ps.user_id = _user_id),
           'aparelhos_com_aviso', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'plataforma', d.platform,
                      'ativo', d.is_active,
                      'cadastrado_em', d.created_at,
                      'atualizado_em', d.updated_at) ORDER BY d.created_at), '[]'::jsonb)
               FROM public.device_tokens AS d
              WHERE d.user_id = _user_id),
           'chaves_de_acesso', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'aparelho', k.device_name,
                      'criada_em', k.created_at,
                      'usada_por_ultimo_em', k.last_used_at) ORDER BY k.created_at), '[]'::jsonb)
               FROM public.user_passkeys AS k
              WHERE k.user_id = _user_id))
    INTO v_canais;

  -- equipe: só o vínculo do titular; nenhum dado de clientes da loja
  SELECT pg_catalog.jsonb_build_object(
           'vinculos', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'loja', s.name,
                      'papel', m.role::text,
                      'desde', m.created_at) ORDER BY m.created_at), '[]'::jsonb)
               FROM public.shop_members AS m
               JOIN public.shops AS s ON s.id = m.shop_id
              WHERE m.user_id = _user_id),
           'cadastros_de_profissional', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'loja', s.name,
                      'nome', pr.name,
                      'especialidade', pr.specialty,
                      'comissao_percentual', pr.commission_pct,
                      'ativo', pr.active,
                      'cadastrado_em', pr.created_at) ORDER BY pr.created_at), '[]'::jsonb)
               FROM public.professionals AS pr
               JOIN public.shops AS s ON s.id = pr.shop_id
              WHERE pr.user_id = _user_id),
           'lojas_de_que_e_dono', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'loja', s.name,
                      'criada_em', s.created_at) ORDER BY s.created_at), '[]'::jsonb)
               FROM public.shops AS s
              WHERE s.owner_id = _user_id))
    INTO v_equipe;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'tipo', x.tipo,
           'situacao', x.status,
           'motivo', x.motivo,
           'pedido_em', x.requested_at,
           'concluido_em', x.completed_at,
           'desistencia', x.desistencia) ORDER BY x.requested_at), '[]'::jsonb)
    INTO v_exclusao
    FROM public.account_deletion_requests AS x
   WHERE x.user_id = _user_id;


  -- ===== formato 2: dado sensível, fotos, conversas e análises =====
  -- Em todas: a ficha é do titular E a loja da linha é a loja da ficha.

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'ficha_id', x.client_id,
           'respostas', x.answers,
           'preenchida_em', x.performed_at,
           'registrada_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
    INTO v_anamnese
    FROM public.aesthetic_anamnesis AS x
    JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
    JOIN public.shops AS s ON s.id = x.shop_id
   WHERE c.id = ANY (v_fichas);

  SELECT pg_catalog.jsonb_build_object(
    'cabelo', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'tipo', x.hair_type, 'textura', x.texture, 'porosidade', x.porosity,
               'densidade', x.density, 'couro_cabeludo', x.scalp_condition,
               'alergias', x.allergies, 'observacoes', x.notes,
               'criado_em', x.created_at, 'atualizado_em', x.updated_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.hair_profiles AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'cilios', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'condicao', x.lash_condition, 'alergias', x.allergies, 'observacoes', x.notes,
               'criado_em', x.created_at, 'atualizado_em', x.updated_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.lash_profiles AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'mapeamentos_de_cilios', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'mapeamento', x.mapping, 'versao', x.version,
               'criado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.lash_mappings AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'atendimentos_de_cilios', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id, 'agendamento_id', x.appointment_id,
               'detalhes', x.metadata, 'observacoes', x.notes,
               'registrado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.lash_service_records AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'sobrancelha', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'condicao', x.brow_condition, 'alergias', x.allergies, 'observacoes', x.notes,
               'criado_em', x.created_at, 'atualizado_em', x.updated_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.brow_profiles AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'mapeamentos_de_sobrancelha', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'mapeamento', x.mapping, 'versao', x.version,
               'criado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.brow_mappings AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'atendimentos_de_sobrancelha', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id, 'agendamento_id', x.appointment_id,
               'detalhes', x.metadata, 'observacoes', x.notes,
               'registrado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.brow_service_records AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'unhas', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'condicao', x.nail_condition, 'formato', x.shape,
               'alergias', x.allergies, 'observacoes', x.notes,
               'criado_em', x.created_at, 'atualizado_em', x.updated_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.nail_profiles AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'atendimentos_de_unhas', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id, 'agendamento_id', x.appointment_id,
               'servico', sv.name, 'detalhes', x.metadata, 'manutencao_em', x.maintenance_due_at,
               'observacoes', x.notes, 'registrado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.nail_service_records AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
        LEFT JOIN public.services AS sv ON sv.id = x.service_id AND sv.shop_id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'alongamentos_de_unhas', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'tipo', x.extension_type, 'detalhes', x.metadata,
               'aplicado_em', x.applied_at, 'registrado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.nail_extension_records AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'historico_quimico', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'categoria', x.category, 'produto', x.product_name, 'observacoes', x.notes,
               'feito_em', x.performed_at, 'registrado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.chemical_history AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'formulas_de_cor', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'nome', x.name, 'componentes', x.components, 'versao', x.version,
               'observacoes', x.notes, 'criada_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.color_formulas AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'procedimentos', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id, 'agendamento_id', x.appointment_id,
               'servico', sv.name, 'profissional', pr.name, 'sessao', x.session_number,
               'detalhes', x.metadata, 'observacoes', x.notes,
               'feito_em', x.performed_at, 'registrado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.procedure_records AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
        LEFT JOIN public.services AS sv ON sv.id = x.service_id AND sv.shop_id = x.shop_id
        LEFT JOIN public.professionals AS pr ON pr.id = x.professional_id AND pr.shop_id = x.shop_id
       WHERE c.id = ANY (v_fichas)))
    INTO v_fichas_tecnicas;

  -- fotos: o caminho só vai em "arquivo_interno" (a server fn troca por link
  -- assinado e o apaga) e só quando o arquivo está no bucket before-after
  -- na pasta <loja da foto>/<ficha da foto>/
  SELECT COALESCE(pg_catalog.jsonb_agg(f.foto ORDER BY f.em), '[]'::jsonb)
    INTO v_fotos
    FROM (
      SELECT x.created_at AS em, pg_catalog.jsonb_build_object(
               'origem', 'ficha',
               'loja', s.name, 'ficha_id', x.client_id, 'agendamento_id', x.appointment_id,
               'tipo', x.kind, 'legenda', x.caption,
               'tirada_em', x.taken_at, 'registrada_em', x.created_at,
               'arquivo', 'A loja registrou esta foto fora do Brizu: peça o arquivo à loja.') AS foto
        FROM public.client_photos AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)
      UNION ALL
      SELECT x.created_at, pg_catalog.jsonb_build_object(
               'origem', 'antes_e_depois',
               'loja', s.name, 'ficha_id', x.client_id, 'agendamento_id', x.appointment_id,
               'fase', x.phase, 'tipo_de_arquivo', x.mime_type, 'tamanho_bytes', x.size_bytes,
               'registrada_em', x.created_at,
               'arquivo_interno', CASE
                 WHEN x.storage_path IS NOT NULL
                  AND pg_catalog.split_part(x.storage_path, '/', 1) = x.shop_id::text
                  AND pg_catalog.split_part(x.storage_path, '/', 2) = x.client_id::text
                  AND pg_catalog.split_part(x.storage_path, '/', 3) <> ''
                  AND pg_catalog.strpos(x.storage_path, '..') = 0
                  AND pg_catalog.strpos(x.storage_path, '//') = 0
                  AND x.storage_path ~ '^[A-Za-z0-9._/-]+$'
                 THEN pg_catalog.jsonb_build_object('bucket', 'before-after', 'caminho', x.storage_path)
               END)
        FROM public.before_after_photos AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)
    ) AS f;

  -- conversas do WhatsApp: texto dos dois lados e a análise automática
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'ficha_id', w.client_id,
           'telefone', w.phone,
           'nome_do_contato', w.contact_name,
           'situacao', w.status,
           'iniciada_em', w.created_at,
           'ultima_mensagem_em', w.last_message_at,
           'encerrada_em', w.closed_at,
           'analise_automatica', pg_catalog.jsonb_build_object(
             'pontuacao', w.ai_score,
             'temperatura', w.ai_temperature,
             'faixa', w.ai_tier,
             'resumo', w.ai_memory_summary,
             'analisada_em', w.ai_last_analyzed_at),
           'mensagens_no_total', (
             SELECT pg_catalog.count(*) FROM public.whatsapp_messages AS m
              WHERE m.conversation_id = w.id AND m.shop_id = w.shop_id),
           'mensagens', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'em', u.created_at,
                      'de', CASE u.direction WHEN 'inbound' THEN 'voce' ELSE 'loja' END,
                      'texto', u.body,
                      'tipo_de_midia', u.media_type,
                      'situacao', u.status,
                      'entregue_em', u.delivered_at,
                      'lida_em', u.read_at) ORDER BY u.created_at, u.id), '[]'::jsonb)
               FROM (SELECT m.* FROM public.whatsapp_messages AS m
                      WHERE m.conversation_id = w.id AND m.shop_id = w.shop_id
                      ORDER BY m.created_at DESC, m.id DESC
                      LIMIT v_teto_de_mensagens) AS u))
           ORDER BY w.created_at), '[]'::jsonb)
    INTO v_conversas
    FROM public.whatsapp_conversations AS w
    JOIN public.clients AS c ON c.id = w.client_id AND c.shop_id = w.shop_id
    JOIN public.shops AS s ON s.id = w.shop_id
   WHERE c.id = ANY (v_fichas);

  SELECT COALESCE(pg_catalog.sum(pg_catalog.jsonb_array_length(e->'mensagens')), 0)::integer
    INTO v_qtd_mensagens
    FROM pg_catalog.jsonb_array_elements(v_conversas) AS e;

  -- análises da Sofia (customer_id é o id da ficha, sem chave estrangeira)
  SELECT pg_catalog.jsonb_build_object(
    'perfis', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.customer_id,
               'tipo_de_cliente', x.customer_type, 'perfil_de_compra', x.sales_profile,
               'perfil_de_recomendacao', x.recommendation_profile,
               'participa_da_fidelidade', x.loyalty_member, 'candidato_a_vip', x.vip_candidate,
               'vip', x.vip, 'primeira_visita', x.first_visit, 'cliente_que_volta', x.returning_customer,
               'frequencia_de_agendamentos', x.appointment_frequency,
               'media_de_dias_entre_visitas', x.average_days_between_visits,
               'servico_preferido', sv.name, 'profissional_preferido', pr.name,
               'faixa_de_valor_estimada', x.estimated_ltv_band, 'confianca', x.confidence,
               'calculado_em', x.created_at, 'atualizado_em', x.updated_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.sofia_customer_profiles AS x
        JOIN public.clients AS c ON c.id = x.customer_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
        LEFT JOIN public.services AS sv ON sv.id = x.preferred_service_id AND sv.shop_id = x.shop_id
        LEFT JOIN public.professionals AS pr ON pr.id = x.preferred_professional_id AND pr.shop_id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'saude_do_relacionamento', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.customer_id,
               'pontuacao', x.relationship_score, 'faixa', x.relationship_band,
               'forca_da_fidelidade', x.loyalty_strength, 'engajamento', x.engagement_level,
               'recorrencia', x.recurrence_level, 'risco_de_inatividade', x.inactivity_risk,
               'risco_de_nao_voltar', x.churn_risk, 'prioridade_de_retorno', x.recovery_priority,
               'recomendacao', x.recommendation, 'confianca', x.confidence,
               'calculada_em', x.created_at, 'atualizada_em', x.updated_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.sofia_relationship_health AS x
        JOIN public.clients AS c ON c.id = x.customer_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'previsoes_de_retorno', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.customer_id,
               'data_prevista', x.predicted_return_date,
               'janela_inicio', x.return_window_start, 'janela_fim', x.return_window_end,
               'confianca', x.prediction_confidence, 'padrao', x.recurrence_pattern,
               'urgencia', x.urgency, 'atrasado', x.overdue, 'recomendacao', x.recommendation,
               'calculada_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.sofia_return_predictions AS x
        JOIN public.clients AS c ON c.id = x.customer_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'oportunidades', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.customer_id,
               'tipo', x.opportunity_type, 'prioridade', x.priority, 'pontuacao', x.score,
               'faixa', x.band, 'confianca', x.confidence, 'motivo', x.reason_code,
               'situacao', x.status, 'criada_em', x.created_at, 'atualizada_em', x.updated_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.sofia_opportunities AS x
        JOIN public.clients AS c ON c.id = x.customer_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'recomendacoes', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.customer_id,
               'acao', x.action_type, 'prioridade', x.priority, 'confianca', x.confidence,
               'pontuacao_do_relacionamento', x.relationship_score, 'risco_de_nao_voltar', x.churn_risk,
               'urgencia', x.urgency, 'motivo', x.recommendation_reason, 'quando', x.suggested_timing,
               'precisa_de_pessoa', x.requires_human, 'situacao', x.status,
               'expira_em', x.expires_at, 'criada_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.sofia_action_recommendations AS x
        JOIN public.clients AS c ON c.id = x.customer_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'retornos_recomendados', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id, 'agendamento_id', x.appointment_id,
               'para', x.recommended_for, 'motivo', x.reason, 'situacao', x.status,
               'criado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.recommended_returns AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)))
    INTO v_sofia;

  -- pedidos do titular às lojas (20261124002610): situação, prazo e resposta
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', p.loja_nome,
           'tipo', p.tipo,
           'situacao', p.status,
           'pedido_em', p.criado_em,
           'prazo_em', p.prazo_em,
           'respondido_em', p.respondido_em,
           'motivo_da_recusa', p.motivo_recusa) ORDER BY p.criado_em), '[]'::jsonb)
    INTO v_pedidos_lgpd
    FROM public.lgpd_pedidos_titular AS p
   WHERE p.user_id = _user_id;

  v_arquivo := pg_catalog.jsonb_build_object(
    'sobre', pg_catalog.jsonb_build_object(
      'formato', 'brizu-dados-do-titular',
      'versao', 2,
      'gerado_em', pg_catalog.now(),
      'o_que_e', 'Cópia dos dados pessoais que o Brizu guarda sobre a sua conta (LGPD, art. 18). Datas em UTC (ISO 8601). Valores "_centavos" estão em centavos de real.',
      'aviso_dado_sensivel', 'As seções "anamnese", "fichas_tecnicas" e "fotos" podem ter dados de saúde e imagens suas. Guarde este arquivo com cuidado e não o envie a quem você não confia.',
      'secoes', pg_catalog.jsonb_build_object(
        'conta', 'Sua conta no Brizu: e-mail, telefone, datas de acesso, nome, idioma e preferências de aviso.',
        'fichas', 'Seu cadastro em cada loja (ficha), como a loja o mantém. Uma ficha por loja.',
        'agendamentos', 'Agendamentos das suas fichas e os que você fez logado. "agendado_por_voce" = você marcou na ficha de outra pessoa: só os fatos do horário aparecem, nada da ficha dela. "atendido" = o nome de quem foi atendido, quando o horário de uma ficha sua foi marcado para outra pessoa; "atendido_confirmacao_em" e "atendido_confirmacao_versao" = quando foi confirmado que se podia agendar para essa pessoa, e a versão do texto.',
        'pessoas_atendidas', 'Outras pessoas que você agenda pelas suas fichas: só o nome ou apelido que você ou a loja informou.',
        'consentimentos', 'Autorizações e recusas registradas (tipo, documento, versão e datas), de onde veio cada decisão (origem: app, link, equipe ou whatsapp; vazio nos registros mais antigos) e, no aceite feito por você, o texto exato que você viu (texto_aceito).',
        'avaliacoes_nps', 'Suas notas e comentários nas pesquisas de satisfação.',
        'avaliacoes_das_lojas', 'Avaliações públicas que você escreveu.',
        'pagamentos', 'Pagamentos ligados às suas fichas: valores, forma, situação e datas.',
        'pacotes', 'Pacotes de sessões comprados.',
        'assinaturas', 'Planos de assinatura com as lojas.',
        'fidelidade', 'Movimentos de pontos e cashback.',
        'fila_de_espera', 'Pedidos de encaixe na fila de espera.',
        'canais', 'Onde você recebe avisos e suas chaves de acesso (sem credenciais).',
        'equipe', 'Seus vínculos como dona ou equipe de uma loja (sem dados de clientes da loja).',
        'pedidos_de_exclusao', 'Pedidos de exclusão da conta.',
        'anamnese', 'Respostas da sua ficha de saúde e estética, como cada loja registrou.',
        'fichas_tecnicas', 'Perfis, mapeamentos e atendimentos de cabelo, cílios, sobrancelha e unhas, alongamentos, histórico químico, fórmulas de cor e registros de procedimento, com as observações da loja sobre cada um.',
        'fotos', 'Fotos registradas pelas lojas. As de antes e depois guardadas no Brizu vêm com um link para baixar o arquivo, que vale por 24 horas a partir de "gerado_em"; depois disso, gere um arquivo novo.',
        'conversas_whatsapp', 'Suas conversas de WhatsApp com cada loja, com o texto das mensagens dos dois lados ("de": "voce" ou "loja"). Cada conversa traz as 2.000 mensagens mais recentes e o total ("mensagens_no_total"); para as mais antigas, peça à loja. As respostas automáticas da assistente Sofia aparecem como mensagens da loja. "analise_automatica" é a avaliação que o sistema faz da conversa para a loja.',
        'analises_da_sofia', 'O que a assistente Sofia calculou sobre você para a loja: perfil, saúde do relacionamento, previsões de retorno, oportunidades, recomendações e retornos recomendados.',
        'pedidos_lgpd', 'Pedidos que você fez a uma loja para apagar seus dados nela: situação, prazo de resposta e, se a loja recusou, o motivo.'),
      'pontuacao_de_confiabilidade', 'Número calculado automaticamente a partir de comparecimentos, cancelamentos e faltas na loja. Pode influenciar regras de agendamento da loja (por exemplo, exigir sinal). Você pode pedir revisão à loja (LGPD, art. 20).',
      'analises_automaticas', 'A "analise_automatica" das conversas e as "analises_da_sofia" são calculadas por sistema, a partir dos seus agendamentos e conversas, para ajudar a loja a lembrar você de voltar e a priorizar o atendimento. Não decidem sozinhas se você pode agendar. Você pode pedir à loja que explique ou revise qualquer uma (LGPD, art. 20).',
      'nao_incluido', pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('categoria', 'Notas internas da loja',
          'motivo', 'Anotações que a equipe faz para uso interno (na ficha, no agendamento, no consentimento, na fila de espera e na fidelidade), os motivos de cancelamento escritos pela loja e as etiquetas, o responsável, a prioridade e o setor das conversas.'),
        pg_catalog.jsonb_build_object('categoria', 'Dados de outras pessoas',
          'motivo', 'Fichas de terceiros, inclusive a de quem você agendou (de quem você agenda pela sua ficha sai só o nome ou apelido informado, em pessoas_atendidas), e quem da equipe fez cada registro.'),
        pg_catalog.jsonb_build_object('categoria', 'Credenciais e identificadores técnicos',
          'motivo', 'Chaves de aviso (push), tokens de aparelho, chaves de acesso, códigos de check-in e identificadores do provedor de pagamento e do WhatsApp: são segredos de entrega e cobrança, não dados sobre você.'),
        pg_catalog.jsonb_build_object('categoria', 'Arquivos de mídia das conversas',
          'motivo', 'Fotos, áudios e documentos trocados no WhatsApp. O arquivo recebido fica com o WhatsApp, cifrado e por pouco tempo; o enviado pela loja fica guardado por tempo limitado (de 14 a 90 dias, conforme o tipo). O tipo de cada mídia aparece na mensagem.',
          'como_pedir', 'Peça à loja, pelos contatos em "lojas".'),
        pg_catalog.jsonb_build_object('categoria', 'Arquivos das fotos que não estão no Brizu',
          'motivo', 'Fotos da ficha registradas pela loja e fotos de antes e depois cujo arquivo não está guardado na sua pasta, dentro da pasta da loja no Brizu: o registro aparece em "fotos", sem link.',
          'como_pedir', 'Peça à loja, pelos contatos em "lojas".'),
        pg_catalog.jsonb_build_object('categoria', 'Ações operacionais da assistente',
          'motivo', 'Tarefas que a Sofia executa no painel da loja (por exemplo, rascunhos e lembretes da equipe). O que ela calcula sobre você está em "analises_da_sofia" e o que ela respondeu está em "conversas_whatsapp".')),
      'lojas', v_lojas),
    'conta', v_conta,
    'fichas', v_fichas_json,
    'agendamentos', v_agendamentos,
    'pessoas_atendidas', v_atendidos,
    'consentimentos', v_consentimentos,
    'avaliacoes_nps', v_nps,
    'avaliacoes_das_lojas', v_avaliacoes,
    'pagamentos', v_pagamentos,
    'pacotes', v_pacotes,
    'assinaturas', v_assinaturas,
    'fidelidade', v_fidelidade,
    'fila_de_espera', v_fila,
    'canais', v_canais,
    'equipe', v_equipe,
    'pedidos_de_exclusao', v_exclusao,
    'anamnese', v_anamnese,
    'fichas_tecnicas', v_fichas_tecnicas,
    'fotos', v_fotos,
    'conversas_whatsapp', v_conversas,
    'analises_da_sofia', v_sofia,
    'pedidos_lgpd', v_pedidos_lgpd);

  -- registro do pedido: tamanho e contagens, nunca o conteúdo
  INSERT INTO public.platform_audit_log
    (action, actor_id, actor_email, target_user_id, metadata, ip_address, user_agent)
  VALUES (
    'lgpd.exportacao_dados', _user_id, v_email, _user_id,
    pg_catalog.jsonb_build_object(
      'versao', 2,
      'bytes', pg_catalog.octet_length(v_arquivo::text),
      'contagens', pg_catalog.jsonb_build_object(
        'fichas', pg_catalog.jsonb_array_length(v_fichas_json),
        'agendamentos', pg_catalog.jsonb_array_length(v_agendamentos),
        'pessoas_atendidas', pg_catalog.jsonb_array_length(v_atendidos),
        'consentimentos', pg_catalog.jsonb_array_length(v_consentimentos),
        'avaliacoes_nps', pg_catalog.jsonb_array_length(v_nps),
        'avaliacoes_das_lojas', pg_catalog.jsonb_array_length(v_avaliacoes),
        'pagamentos', pg_catalog.jsonb_array_length(v_pagamentos),
        'pacotes', pg_catalog.jsonb_array_length(v_pacotes),
        'assinaturas', pg_catalog.jsonb_array_length(v_assinaturas),
        'fidelidade', pg_catalog.jsonb_array_length(v_fidelidade),
        'fila_de_espera', pg_catalog.jsonb_array_length(v_fila),
        'anamnese', pg_catalog.jsonb_array_length(v_anamnese),
        'fotos', pg_catalog.jsonb_array_length(v_fotos),
        'conversas_whatsapp', pg_catalog.jsonb_array_length(v_conversas),
        'mensagens_whatsapp', v_qtd_mensagens,
        'pedidos_lgpd', pg_catalog.jsonb_array_length(v_pedidos_lgpd))),
    pg_catalog.left(_ip, 64),
    pg_catalog.left(_user_agent, 512));

  RETURN pg_catalog.jsonb_build_object('situacao', 'ok', 'arquivo', v_arquivo);
END;
$$;

COMMENT ON FUNCTION public.exportar_dados_do_titular(uuid, text, text) IS
  'Pessoas atendidas pelas fichas e atendido de cada agendamento (20261124003165). Origem e texto aceito dos consentimentos (20261124002910). LGPD art. 18 (formato 2, 20261124002590; pedidos às lojas desde 20261124002610): arquivo com os dados do titular _user_id, inclusive anamnese, fichas técnicas, fotos, conversas do WhatsApp e análises da Sofia (só os dele, só da loja da própria ficha; sem nota interna da ficha, credencial, id de provedor ou ficha alheia). Foto de antes e depois sai com "arquivo_interno" para a server fn trocar por link assinado. Limite de 3 por hora e registro em platform_audit_log (sem conteúdo) na mesma transação. Só service_role (server fn baixarMeusDados, id do JWT).';

-- CREATE OR REPLACE mantém a ACL; repetida aqui para o arquivo valer sozinho
REVOKE ALL ON FUNCTION public.exportar_dados_do_titular(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.exportar_dados_do_titular(uuid, text, text) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.exportar_dados_do_titular(uuid, text, text) TO service_role;

COMMIT;
