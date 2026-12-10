-- PLANO-BRIZU C11 (antes numerada 2260): quem agenda LOGADO vê, remarca e
-- cancela o próprio agendamento mesmo quando a ficha da loja não é da conta.
--
-- Antes: desde a 20261124002250 (R4, F23 D1) a ficha só nasce ligada à conta
-- com o telefone PROVADO da conta, e uma ficha que já existe não é tocada por
-- quem agenda. Quem agendava logado com um telefone sem prova (ou o de uma
-- ficha antiga sem conta) criava o agendamento, mas ele não aparecia no /app:
-- todas as leituras e ações do cliente olhavam só a ficha
-- (eh_cliente_do_usuario).
--
-- Agora:
--  1. appointments.agendado_por (uuid, auth.users, ON DELETE SET NULL): a conta
--     que fez o agendamento logada. Preenchida só pelo servidor
--     (book_appointment_guest, com a conta validada pela rota web em
--     brizu.agendamento_conta). O gatilho a0_brizu_agendado_por_protegido recusa
--     com 42501 ('agendado_por_so_pelo_servidor') qualquer gravação dela pela
--     API (authenticated/anon): quem a gravasse passaria a ver o agendamento de
--     outra pessoa. Exclusão da conta (LGPD, 20261124001460): vira NULL.
--  2. predicado único public.eh_agendamento_do_usuario(client_id, agendado_por)
--     = "dono da ficha (eh_cliente_do_usuario) OU agendado_por = auth.uid()",
--     reaproveitado pela RLS "customers read own appointments", pelas views
--     client_booked_*, por cancel_appointment, por
--     politica_de_cancelamento_do_agendamento e por
--     reschedule_appointment_authorized. Nada da FICHA passa a ser visível a
--     quem só agendou: a RLS de clients continua igual.
--  3. book_appointment_guest grava agendado_por com a conta logada (a da rota),
--     tanto na ficha nova quanto na que já existia; pelo WhatsApp e sem login,
--     fica NULL.
-- Push de confirmação e lembrete vão para a conta de agendado_por, não para a
-- ficha antiga (src/lib/realtime/channel-handlers.server.ts).
-- AMARRAÇÃO DE DEPLOY: a 20261124002250 só vai para produção junto com esta.
BEGIN;

-- 1. coluna e proteção. A chave estrangeira à parte: "ADD COLUMN IF NOT EXISTS
-- ... REFERENCES" não a cria quando a coluna já existe (reaplicação parcial), e
-- a conta apagada passaria a deixar um id órfão em vez de NULL. Uma restrição
-- com o mesmo nome e outra definição (outra tabela, coluna ou ação) não é
-- aceita em silêncio: a migração falha (achado MÉDIO do Codex, rodada 2).
ALTER TABLE public.appointments
  ADD COLUMN IF NOT EXISTS agendado_por uuid;
DO $$
DECLARE
  v_fk record;
  v_col smallint;
BEGIN
  SELECT a.attnum INTO v_col
    FROM pg_catalog.pg_attribute AS a
   WHERE a.attrelid = 'public.appointments'::regclass AND a.attname = 'agendado_por';
  SELECT k.contype, k.confrelid, k.confdeltype, k.conkey, k.confkey INTO v_fk
    FROM pg_catalog.pg_constraint AS k
   WHERE k.conrelid = 'public.appointments'::regclass
     AND k.conname = 'appointments_agendado_por_fkey';
  IF NOT FOUND THEN
    ALTER TABLE public.appointments
      ADD CONSTRAINT appointments_agendado_por_fkey
      FOREIGN KEY (agendado_por) REFERENCES auth.users(id) ON DELETE SET NULL;
  ELSIF v_fk.contype <> 'f'
     OR v_fk.confrelid <> 'auth.users'::regclass
     OR v_fk.confdeltype <> 'n'
     OR v_fk.conkey <> ARRAY[v_col]
     OR v_fk.confkey <> ARRAY[(SELECT a.attnum FROM pg_catalog.pg_attribute AS a
                               WHERE a.attrelid = 'auth.users'::regclass AND a.attname = 'id')] THEN
    RAISE EXCEPTION 'appointments_agendado_por_fkey existe com outra definição (esperado: agendado_por -> auth.users(id) ON DELETE SET NULL)';
  END IF;
END $$;

COMMENT ON COLUMN public.appointments.agendado_por IS
  'Conta que fez o agendamento logada (book_appointment_guest). Vê, remarca e cancela o agendamento pelo /app (eh_agendamento_do_usuario) sem ver a ficha. Só o servidor grava; a repetição de uma série da mesma ficha herda do pai (gatilho a0_brizu_agendado_por_protegido). NULL quando a conta é apagada.';

CREATE INDEX IF NOT EXISTS appt_agendado_por_idx
  ON public.appointments (agendado_por)
  WHERE agendado_por IS NOT NULL;

-- Um gatilho só para herança e proteção, para a proteção conferir o valor
-- FINAL (achado MÉDIO do Codex, rodada 2: com dois gatilhos, o da série
-- preenchia depois da conferência, e no UPDATE de recurrence_parent_id a
-- conferência nem disparava).
--  * série: brizu_criar_recorrencia cria cada repetição por
--    book_appointment_admin e depois liga recurrence_parent_id; a repetição da
--    MESMA loja, ficha, profissional e serviço, posterior ao pai, herda o
--    agendado_por do pai (achado MÉDIO do
--    Codex, rodada 1), para quem agendou logado ver, cancelar e remarcar as
--    repetições; de outra ficha ou loja não herda;
--  * proteção: gravar agendado_por (INSERT com valor, UPDATE que muda, inclusive
--    para NULL) só pelo servidor: funções SECURITY DEFINER do banco (dono
--    postgres), a ação ON DELETE SET NULL da chave estrangeira (roda como o dono
--    da tabela) e service_role. A única exceção é a cópia exata do pai da série.
-- SECURITY INVOKER de propósito: current_user tem de ser o de quem grava.
CREATE OR REPLACE FUNCTION private.brizu_agendado_por_protegido()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_herdado uuid;
BEGIN
  IF NEW.recurrence_parent_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.recurrence_parent_id IS DISTINCT FROM OLD.recurrence_parent_id) THEN
    SELECT p.agendado_por INTO v_herdado
      FROM public.appointments AS p
     WHERE p.id = NEW.recurrence_parent_id
       AND p.shop_id = NEW.shop_id
       AND p.client_id IS NOT DISTINCT FROM NEW.client_id
       -- só uma repetição de verdade (como brizu_criar_recorrencia cria): mesmo
       -- profissional e serviço do pai, depois dele (achado ALTO do Codex,
       -- rodada 6: religar um agendamento avulso não passa a conta adiante)
       AND p.professional_id IS NOT DISTINCT FROM NEW.professional_id
       AND p.service_id IS NOT DISTINCT FROM NEW.service_id
       AND NEW.starts_at > p.starts_at;
    IF NEW.agendado_por IS NULL THEN
      NEW.agendado_por := v_herdado;
    END IF;
  END IF;

  IF ((TG_OP = 'INSERT' AND NEW.agendado_por IS NOT NULL)
      OR (TG_OP = 'UPDATE' AND NEW.agendado_por IS DISTINCT FROM OLD.agendado_por))
     AND NOT (v_herdado IS NOT NULL AND NEW.agendado_por = v_herdado)
     AND current_user NOT IN ('postgres', 'supabase_admin')
     AND coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'agendado_por_so_pelo_servidor';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_agendado_por_protegido() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS a0_brizu_agendado_por_protegido ON public.appointments;
CREATE TRIGGER a0_brizu_agendado_por_protegido
  BEFORE INSERT OR UPDATE OF agendado_por, recurrence_parent_id ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION private.brizu_agendado_por_protegido();

-- 2. predicado único
CREATE OR REPLACE FUNCTION public.eh_agendamento_do_usuario(_client_id uuid, _agendado_por uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'pg_catalog'
AS $$
  SELECT auth.uid() IS NOT NULL
     AND (
       (_agendado_por IS NOT NULL AND _agendado_por = auth.uid())
       OR public.eh_cliente_do_usuario(_client_id)
     );
$$;
COMMENT ON FUNCTION public.eh_agendamento_do_usuario(uuid, uuid) IS
  'O agendamento é do usuário logado como cliente: dono da ficha (eh_cliente_do_usuario) OU quem agendou logado (appointments.agendado_por). Predicado único das leituras e ações do cliente sobre agendamentos (20261124002330).';
REVOKE ALL ON FUNCTION public.eh_agendamento_do_usuario(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.eh_agendamento_do_usuario(uuid, uuid) TO authenticated, service_role;

-- RLS: o cliente lê os agendamentos da própria ficha e os que fez logado
DROP POLICY IF EXISTS "customers read own appointments" ON public.appointments;
CREATE POLICY "customers read own appointments" ON public.appointments
  FOR SELECT TO authenticated
  USING (public.eh_agendamento_do_usuario(client_id, agendado_por));

-- views do /app: mesmo filtro da 20261124001870, mais os agendamentos feitos
-- logado (agendado_por, pelo índice appt_agendado_por_idx); colunas, opções e
-- privilégios iguais
CREATE OR REPLACE VIEW public.client_booked_services WITH (security_barrier='true', security_invoker='false') AS
 SELECT s.id,
    s.shop_id,
    s.name
   FROM public.services s
  WHERE (s.id, s.shop_id) IN (
     SELECT a.service_id, a.shop_id FROM public.appointments a
       JOIN public.clients c ON c.id = a.client_id AND c.shop_id = a.shop_id
      WHERE (c.auth_user_id = (SELECT auth.uid()) OR c.user_id = (SELECT auth.uid()))
        AND public.eh_cliente_do_usuario(c.id)
     UNION ALL
     SELECT a.service_id, a.shop_id FROM public.appointments a
      WHERE a.agendado_por = (SELECT auth.uid())
        AND public.eh_agendamento_do_usuario(a.client_id, a.agendado_por));

CREATE OR REPLACE VIEW public.client_booked_professionals WITH (security_barrier='true', security_invoker='false') AS
 SELECT p.id,
    p.shop_id,
    p.name
   FROM public.professionals p
  WHERE (p.id, p.shop_id) IN (
     SELECT a.professional_id, a.shop_id FROM public.appointments a
       JOIN public.clients c ON c.id = a.client_id AND c.shop_id = a.shop_id
      WHERE (c.auth_user_id = (SELECT auth.uid()) OR c.user_id = (SELECT auth.uid()))
        AND public.eh_cliente_do_usuario(c.id)
     UNION ALL
     SELECT a.professional_id, a.shop_id FROM public.appointments a
      WHERE a.agendado_por = (SELECT auth.uid())
        AND public.eh_agendamento_do_usuario(a.client_id, a.agendado_por));

CREATE OR REPLACE VIEW public.client_booked_shops WITH (security_barrier='true', security_invoker='false') AS
 SELECT s.id,
    s.name
   FROM public.shops s
  WHERE s.id IN (
     SELECT a.shop_id FROM public.appointments a
       JOIN public.clients c ON c.id = a.client_id AND c.shop_id = a.shop_id
      WHERE (c.auth_user_id = (SELECT auth.uid()) OR c.user_id = (SELECT auth.uid()))
        AND public.eh_cliente_do_usuario(c.id)
     UNION ALL
     SELECT a.shop_id FROM public.appointments a
      WHERE a.agendado_por = (SELECT auth.uid())
        AND public.eh_agendamento_do_usuario(a.client_id, a.agendado_por));

-- 3. cancelamento: a versão vigente (20261124001510), com o predicado único no
-- ramo do cliente
CREATE OR REPLACE FUNCTION public.cancel_appointment(_appointment_id uuid, _reason text DEFAULT NULL::text)
RETURNS TABLE(ok boolean, error text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
declare
  _shop uuid;
  _client uuid;
  _agendado_por uuid;
  _status text;
  _equipe boolean := false;
begin
  -- 1ª leitura sem trava, só para autorizar
  select a.shop_id, a.client_id, a.agendado_por into _shop, _client, _agendado_por
  from public.appointments a where a.id = _appointment_id;

  if _shop is null then
    return query select false, 'appointment_not_found'::text; return;
  end if;

  if coalesce(auth.role(), '') = 'service_role' then
    null; -- servidor (Sofia, WhatsApp, link com token): age a pedido do cliente
  elsif auth.uid() is not null and public.is_shop_member(_shop, auth.uid()) then
    _equipe := true; -- dono ou membro da loja
  elsif public.eh_agendamento_do_usuario(_client, _agendado_por) then
    null; -- o cliente (dono da ficha ou quem agendou logado) cancelando
  else
    return query select false, 'forbidden'::text; return;
  end if;

  select a.status::text, a.client_id, a.agendado_por into _status, _client, _agendado_por
  from public.appointments a where a.id = _appointment_id
  for update;

  -- o cliente é reconferido com a linha presa (a ficha ou quem agendou podem
  -- ter mudado entre a 1ª leitura e a trava), como na remarcação
  if coalesce(auth.role(), '') <> 'service_role' and not _equipe
     and not public.eh_agendamento_do_usuario(_client, _agendado_por) then
    return query select false, 'forbidden'::text; return;
  end if;

  if _status = 'canceled' then
    return query select true, 'already_canceled'::text; return;
  end if;
  if _status not in ('pending', 'confirmed') then
    return query select false, 'already_closed'::text; return;
  end if;

  -- o gatilho de status lê isto: aviso ao cliente só quando a equipe cancela
  perform set_config('brizu.avisar_cliente', case when _equipe then 'on' else 'off' end, true);

  update public.appointments
  set status = 'canceled',
      notes = coalesce(notes, '') || case when _reason is null then '' else E'\n[cancel] ' || _reason end,
      updated_at = now()
  where id = _appointment_id
    and status in ('pending', 'confirmed');
  if not found then
    return query select false, 'already_closed'::text; return;
  end if;
  return query select true, null::text;
exception when others then
  raise warning 'cancel_appointment falhou: %', sqlstate;
  return query select false, 'internal_error'::text;
end; $$;

REVOKE ALL ON FUNCTION public.cancel_appointment(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_appointment(uuid, text) TO authenticated, service_role;

-- 4. política de cancelamento: a versão vigente, com o predicado único
CREATE OR REPLACE FUNCTION public.politica_de_cancelamento_do_agendamento(_appointment_id uuid)
RETURNS TABLE(cobra boolean, percentual integer, valor numeric, horas_ate_o_horario integer, janela_gratuita_horas integer)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _shop uuid; _client uuid; _agendado_por uuid; _preco numeric; _inicio timestamptz;
  _uid uuid := auth.uid();
  _p record;
  _horas numeric;
  _pct integer := 0;
BEGIN
  SELECT shop_id, client_id, agendado_por, coalesce(price, 0), starts_at
    INTO _shop, _client, _agendado_por, _preco, _inicio
    FROM public.appointments WHERE id = _appointment_id;
  IF _shop IS NULL THEN RETURN; END IF;

  -- Mesma autorização de cancel_appointment: quem não pode cancelar não vê.
  IF coalesce(auth.role(), '') = 'service_role' THEN
    NULL;
  ELSIF _uid IS NOT NULL AND public.is_shop_member(_shop, _uid) THEN
    NULL;
  ELSIF public.eh_agendamento_do_usuario(_client, _agendado_por) THEN
    NULL;
  ELSE
    RETURN;
  END IF;

  _horas := extract(epoch FROM (_inicio - now())) / 3600.0;

  SELECT * INTO _p FROM public.barber_cancellation_policies
   WHERE shop_id = _shop LIMIT 1;

  IF _p IS NULL OR NOT coalesce(_p.enabled, false) THEN
    RETURN QUERY SELECT false, 0, 0::numeric, floor(_horas)::integer, NULL::integer;
    RETURN;
  END IF;

  IF _horas >= coalesce(_p.free_window_hours, 0) THEN
    _pct := 0;
  ELSIF _horas >= coalesce(_p.partial_window_hours, 0) THEN
    _pct := coalesce(_p.partial_percent, 0);
  ELSE
    _pct := coalesce(_p.no_show_percent, _p.partial_percent, 0);
  END IF;

  RETURN QUERY SELECT
    _pct > 0,
    _pct,
    round(_preco * _pct / 100.0, 2),
    floor(_horas)::integer,
    _p.free_window_hours;
END;
$$;

REVOKE ALL ON FUNCTION public.politica_de_cancelamento_do_agendamento(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.politica_de_cancelamento_do_agendamento(uuid) TO authenticated, service_role;

-- 5. book_appointment_guest: a versão vigente (20261124002250), com a conta
-- logada lida no início e gravada em agendado_por. Assinatura e dono não
-- mudam (CREATE OR REPLACE); os privilégios são reemitidos logo depois.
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
    AND c.phone = _guest_phone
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
          (_conta_logada IS NOT NULL AND c.phone = _guest_phone AND c.auth_user_id = _conta_logada)
          -- pela conversa: mesma forma canônica da prova (só dígitos, sem o 55)
          OR (_telefone_da_conversa
              AND regexp_replace(regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g'), '^55(?=[0-9]{10,11}$)', '')
                = regexp_replace(regexp_replace(coalesce(_guest_phone, ''), '[^0-9]', '', 'g'), '^55(?=[0-9]{10,11}$)', ''))
        )
      ORDER BY c.created_at
      LIMIT 1
      FOR UPDATE;
    END IF;

    IF _client IS NULL AND EXISTS (
      SELECT 1 FROM public.clients c
      WHERE c.shop_id = _shop_id AND c.phone = _guest_phone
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
  IF _client IS NULL THEN
    INSERT INTO public.clients (shop_id, name, phone, email, user_id, auth_user_id)
    VALUES (_shop_id, _guest_name, _guest_phone, _normalized_email, NULL,
            CASE WHEN _conta_logada IS NOT NULL
                  AND EXISTS (
                    SELECT 1 FROM auth.users u
                     WHERE u.id = _conta_logada
                       AND u.phone_confirmed_at IS NOT NULL
                       AND u.deleted_at IS NULL
                       AND NOT coalesce(u.is_anonymous, false)
                       AND u.is_sso_user IS NOT TRUE
                       AND private.brizu_cadastro_fone_nacional(u.phone)
                         = private.brizu_cadastro_fone_nacional(_guest_phone)
                       AND private.brizu_cadastro_tem_prova(u.id, 'phone',
                             private.brizu_cadastro_fone_nacional(_guest_phone)))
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
    IF _restricao IN ('clients_shop_id_phone_key', 'clients_shop_auth_user_uniq') THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'client_conflict'::text;
    ELSE
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'slot_taken'::text;
    END IF;
END;
$function$;

-- os mesmos da 20261124001760, reemitidos para não depender da ordem do
-- deploy (só o wrapper, como service_role, chama a função)
REVOKE ALL ON FUNCTION public.book_appointment_guest(
  uuid, uuid, uuid, timestamp with time zone, timestamp with time zone,
  text, text, text, text, text
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.book_appointment_guest(
  uuid, uuid, uuid, timestamp with time zone, timestamp with time zone,
  text, text, text, text, text
) TO service_role;

-- 6. reschedule_appointment_authorized: a versão vigente (20261124002310,
-- trava do profissional antes da linha), com o predicado único nas duas
-- autorizações (sem trava e com a linha presa). O resto não muda.
CREATE OR REPLACE FUNCTION public.reschedule_appointment_authorized(
  _appointment_id uuid,
  _starts_at timestamptz
) RETURNS TABLE(ok boolean, error text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _uid uuid := auth.uid();
  _shop uuid;
  _prof uuid;
  _apt record;
  _ends timestamptz;
  _p record;
  _horas numeric;
  _tz text;
  _dia date;
  _bh record;
  _abre timestamptz;
  _fecha timestamptz;
  _pi timestamptz;
  _pf timestamptz;
  _no_expediente boolean := false;
BEGIN
  IF _uid IS NULL THEN
    RETURN QUERY SELECT false, 'not_authorized'::text; RETURN;
  END IF;
  -- nulo ou valor especial (infinity/-infinity) não é horário de agenda
  IF _appointment_id IS NULL OR _starts_at IS NULL OR NOT isfinite(_starts_at) THEN
    RETURN QUERY SELECT false, 'invalid_date'::text; RETURN;
  END IF;

  -- autoriza sem trava (quem não é o cliente não trava a linha de ninguém);
  -- 20261124002330: dono da ficha OU quem agendou logado (agendado_por)
  SELECT a.shop_id, a.professional_id INTO _shop, _prof
    FROM public.appointments AS a
   WHERE a.id = _appointment_id
     AND public.eh_agendamento_do_usuario(a.client_id, a.agendado_por);
  IF _shop IS NULL THEN
    RETURN QUERY SELECT false, 'not_authorized'::text; RETURN;
  END IF;
  -- loja/plano somente leitura: nem o cliente grava (como a gerência)
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN QUERY SELECT false, 'shop_read_only'::text; RETURN;
  END IF;

  -- ORDEM DAS TRAVAS (F26, etapa 3a): a trava do profissional ANTES da linha
  -- do atendimento, como na remarcação da Sofia (reschedule_appointment_safe)
  -- e nas reservas. Com a linha primeiro, o cliente e a Sofia remarcando o
  -- mesmo atendimento se esperavam em cruz e o Postgres derrubava um deles
  -- (40P01). O profissional vem da leitura sem trava acima; conferido de novo
  -- com a linha presa logo abaixo.
  PERFORM private.trava_profissional(_prof);

  SELECT a.id, a.shop_id, a.client_id, a.agendado_por, a.professional_id, a.status, a.starts_at, a.ends_at
    INTO _apt
    FROM public.appointments AS a
   WHERE a.id = _appointment_id
     FOR UPDATE;
  -- autorização inteira de novo com a linha travada
  IF NOT FOUND OR _apt.shop_id IS DISTINCT FROM _shop
     OR NOT public.eh_agendamento_do_usuario(_apt.client_id, _apt.agendado_por) THEN
    RETURN QUERY SELECT false, 'not_authorized'::text; RETURN;
  END IF;
  IF public.dz23_can_write(_shop) IS NOT TRUE THEN
    RETURN QUERY SELECT false, 'shop_read_only'::text; RETURN;
  END IF;
  -- a equipe trocou o profissional entre a leitura e a trava: a trava pega não
  -- é a do profissional atual. Pegar a outra agora (com a linha presa) traria
  -- o impasse de volta; o cliente tenta de novo
  IF _apt.professional_id IS DISTINCT FROM _prof THEN
    RETURN QUERY SELECT false, 'try_again'::text; RETURN;
  END IF;
  -- só agendamento em aberto E ainda por acontecer (um atendimento que já
  -- passou não é "ressuscitado" para o futuro)
  IF _apt.status NOT IN ('pending', 'confirmed') OR _apt.starts_at <= now() THEN
    RETURN QUERY SELECT false, 'already_closed'::text; RETURN;
  END IF;

  -- a duração é a do agendamento (não vem da tela); agendamento gravado com
  -- duração zero ou negativa (dado torto) não é remarcado
  IF _apt.ends_at IS NULL OR _apt.ends_at <= _apt.starts_at THEN
    RETURN QUERY SELECT false, 'invalid_time'::text; RETURN;
  END IF;
  _ends := _starts_at + (_apt.ends_at - _apt.starts_at);
  -- sem tolerância: o novo início tem de estar no futuro (o horário atual
  -- passa: o status acima já garante que ele é futuro)
  IF _starts_at <= now() THEN
    RETURN QUERY SELECT false, 'invalid_date'::text; RETURN;
  END IF;

  -- expediente da loja (20261124002030): a MESMA regra do motor de
  -- disponibilidade; o cliente não remarca para fora dele
  SELECT nullif(btrim(s.timezone), '') INTO _tz FROM public.shops AS s WHERE s.id = _apt.shop_id;
  IF _tz IS NULL OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names AS z WHERE z.name = _tz) THEN
    RETURN QUERY SELECT false, 'outside_business_hours'::text; RETURN;
  END IF;
  -- o dia local do início e o anterior (expediente que passa da meia-noite)
  FOR _dia IN SELECT (_starts_at AT TIME ZONE _tz)::date - k FROM generate_series(0, 1) AS k LOOP
    SELECT h.opens_at, h.closes_at, h.break_start, h.break_end INTO _bh
      FROM public.business_hours AS h
     WHERE h.shop_id = _apt.shop_id
       AND h.weekday = extract(dow FROM _dia)::int
       AND h.closed = false
       AND h.opens_at IS NOT NULL
       AND h.closes_at IS NOT NULL;   -- uma linha por loja e dia (business_hours_shop_id_weekday_key)
    CONTINUE WHEN NOT FOUND;
    -- horário de parede que não existe no fuso (salto do horário de verão):
    -- o dia não vale, como no motor (zonedLocalEpoch devolve null). Hoje o
    -- fuso é único e sem horário de verão (shops_timezone_unico_chk); a regra
    -- fica igual dos dois lados mesmo assim (auditoria 002030, rodada 1)
    CONTINUE WHEN EXISTS (
      SELECT 1
        FROM (VALUES (_dia + _bh.opens_at), (_dia + _bh.closes_at), (_dia + 1 + _bh.closes_at),
                     (_dia + coalesce(_bh.break_start, _bh.opens_at)), (_dia + 1 + coalesce(_bh.break_start, _bh.opens_at)),
                     (_dia + coalesce(_bh.break_end, _bh.opens_at)), (_dia + 1 + coalesce(_bh.break_end, _bh.opens_at)),
                     ((_dia + 1)::timestamp)) AS t(parede)
       WHERE (t.parede AT TIME ZONE _tz) AT TIME ZONE _tz IS DISTINCT FROM t.parede
    );
    _abre := (_dia + _bh.opens_at) AT TIME ZONE _tz;
    _fecha := (_dia + _bh.closes_at) AT TIME ZONE _tz;
    IF _fecha <= _abre THEN
      _fecha := (_dia + 1 + _bh.closes_at) AT TIME ZONE _tz;
    END IF;
    CONTINUE WHEN _starts_at < _abre OR _ends > _fecha;
    IF _bh.break_start IS NOT NULL AND _bh.break_end IS NOT NULL THEN
      _pi := (_dia + _bh.break_start) AT TIME ZONE _tz;
      IF _fecha > ((_dia + 1)::timestamp AT TIME ZONE _tz) AND _pi < _abre THEN
        _pi := (_dia + 1 + _bh.break_start) AT TIME ZONE _tz;
      END IF;
      _pf := (_dia + _bh.break_end) AT TIME ZONE _tz;
      IF _pf <= _pi THEN
        _pf := (_dia + 1 + _bh.break_end) AT TIME ZONE _tz;
      END IF;
      CONTINUE WHEN tstzrange(_pi, _pf, '[)') && tstzrange(_starts_at, _ends, '[)');
    END IF;
    _no_expediente := true;
    EXIT;
  END LOOP;
  IF NOT _no_expediente THEN
    RETURN QUERY SELECT false, 'outside_business_hours'::text; RETURN;
  END IF;
  -- mesmo horário: nada muda (DEPOIS do expediente: a regra vale para todo
  -- horário que o cliente manda, auditoria 002030, rodada 1)
  IF _starts_at = _apt.starts_at THEN
    RETURN QUERY SELECT true, NULL::text; RETURN;
  END IF;

  -- prazo da política: dentro da janela gratuita antes do horário ATUAL, não
  -- remarca (a remarcação não pode fugir da taxa de cancelamento)
  -- (FOUND, não "_p IS NOT NULL": um registro com qualquer coluna nula daria
  -- falso e pularia o prazo)
  _horas := extract(epoch FROM (_apt.starts_at - now())) / 3600.0;
  SELECT * INTO _p FROM public.barber_cancellation_policies WHERE shop_id = _apt.shop_id LIMIT 1;
  IF FOUND AND coalesce(_p.enabled, false)
     AND _horas < coalesce(_p.free_window_hours, 0) THEN
    RETURN QUERY SELECT false, 'reschedule_window_closed'::text; RETURN;
  END IF;

  -- choque de horário: já sob a mesma trava consultiva do profissional da
  -- gerência e das reservas (pega antes da linha; movimentos e reservas se
  -- enfileiram)
  IF EXISTS (
    SELECT 1 FROM public.appointments AS o
     WHERE o.professional_id = _apt.professional_id
       AND o.id <> _appointment_id
       AND o.status NOT IN ('canceled', 'no_show')
       AND tstzrange(o.starts_at, o.ends_at, '[)') && tstzrange(_starts_at, _ends, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'slot_taken'::text; RETURN;
  END IF;
  -- horário segurado por uma reserva viva (hold_slot, sob a mesma trava do
  -- profissional), de QUALQUER pessoa, inclusive o próprio cliente: a reserva
  -- dele é de OUTRO agendamento que ele está pagando, e remarcar este por cima
  -- daria dois atendimentos no mesmo horário (decisão do orquestrador,
  -- 2026-12-10). Relógio de agora: a reserva pode ter vencido na espera da trava
  IF EXISTS (
    SELECT 1 FROM public.appointment_holds AS h
     WHERE h.professional_id = _apt.professional_id
       AND h.expires_at > clock_timestamp()
       AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'horario_reservado_pagamento'::text; RETURN;
  END IF;
  -- agenda externa do profissional (Google): o motor da lista conta como
  -- ocupado, o banco também (como book_appointment_safe, 20261124001610;
  -- auditoria 002030, rodada 3)
  IF EXISTS (
    SELECT 1 FROM public.calendar_busy_blocks AS g
     WHERE g.professional_id = _apt.professional_id
       AND g.start_time < _ends AND g.end_time > _starts_at
  ) THEN
    RETURN QUERY SELECT false, 'slot_taken'::text; RETURN;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks AS b
     WHERE b.shop_id = _apt.shop_id
       AND (b.professional_id IS NULL OR b.professional_id = _apt.professional_id)
       AND tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(_starts_at, _ends, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'blocked'::text; RETURN;
  END IF;

  BEGIN
    UPDATE public.appointments
       SET starts_at = _starts_at, ends_at = _ends, updated_at = now()
     WHERE id = _appointment_id;
  EXCEPTION
    -- última barreira: a restrição appointments_no_overlap
    WHEN exclusion_violation THEN
      RETURN QUERY SELECT false, 'slot_taken'::text; RETURN;
  END;

  INSERT INTO public.appointment_status_history
    (appointment_id, shop_id, evento, de, para, feito_por, origem, motivo, detalhes)
  VALUES
    (_appointment_id, _apt.shop_id, 'horario', _apt.status, _apt.status, _uid, 'cliente', NULL,
     jsonb_build_object(
       'de', jsonb_build_object('starts_at', _apt.starts_at, 'ends_at', _apt.ends_at),
       'para', jsonb_build_object('starts_at', _starts_at, 'ends_at', _ends)));

  RETURN QUERY SELECT true, NULL::text;
END;
$$;

REVOKE ALL ON FUNCTION public.reschedule_appointment_authorized(uuid, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reschedule_appointment_authorized(uuid, timestamptz) TO authenticated, service_role;

COMMIT;
