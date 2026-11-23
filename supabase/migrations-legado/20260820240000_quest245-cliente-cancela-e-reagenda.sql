-- quest245 — o cliente cancela mas NÃO consegue reagendar o próprio horário
--
-- `cancel_appointment` autoriza o cliente por `clients.user_id OR
-- clients.auth_user_id`. `reschedule_appointment` autoriza só por
-- `clients.user_id`.
--
-- Só que `link_clients_to_auth_user` — a função que vincula um cliente à conta
-- dele — preenche EXCLUSIVAMENTE `auth_user_id`. `user_id` fica NULL. E o app
-- inteiro concorda com isso: use-contexts, /app/perfil, /app/index, Sofia e
-- pacotes leem `auth_user_id`.
--
-- Resultado provado em ensaio, com cliente comum (não é dono, não é membro),
-- vinculado do jeito que a produção vincula:
--
--   is_shop_member                       = f
--   reagendar o PRÓPRIO agendamento      -> ok=f  erro=not_authorized
--   cancelar  o PRÓPRIO agendamento      -> ok=t
--
-- Ou seja: quem não pode remarcar, cancela. O produto empurra o cliente para a
-- ação destrutiva porque a construtiva está quebrada — e a loja perde a receita
-- de um horário que só precisava mudar de lugar.
--
-- A produção ainda não exibe o sintoma porque os 3 clientes existentes foram
-- criados à mão com `user_id`. O primeiro cliente que se vincular sozinho cai
-- nele.
--
-- Correção: mesma autorização das duas funções, na mesma ordem — fluxo servidor
-- > equipe da loja > o próprio cliente (por qualquer um dos dois vínculos).
-- O corpo da função não muda em mais nada.

CREATE OR REPLACE FUNCTION public.reschedule_appointment(
  _appointment_id uuid,
  _starts_at timestamptz,
  _ends_at timestamptz
) RETURNS TABLE(ok boolean, error text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  _prof uuid;
  _shop uuid;
  _client uuid;
  _uid uuid := auth.uid();
BEGIN
  SELECT professional_id, shop_id, client_id
    INTO _prof, _shop, _client
    FROM public.appointments WHERE id = _appointment_id;
  IF _prof IS NULL THEN
    RETURN QUERY SELECT false, 'appointment_not_found'::text; RETURN;
  END IF;

  -- coalesce porque auth.role()/auth.uid() são NULL sem claims JWT e comparação
  -- com NULL nunca é TRUE.
  IF coalesce(auth.role(), '') = 'service_role' THEN
    NULL;                                        -- backend confiável
  ELSIF _uid IS NOT NULL AND public.is_shop_member(_shop, _uid) THEN
    NULL;                                        -- dono ou membro da loja
  ELSIF _uid IS NOT NULL AND _client IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.clients c
       WHERE c.id = _client
         AND (c.user_id = _uid OR c.auth_user_id = _uid)
  ) THEN
    NULL;                                        -- o próprio cliente
  ELSE
    RETURN QUERY SELECT false, 'not_authorized'::text; RETURN;
  END IF;

  IF _starts_at IS NULL OR _ends_at IS NULL THEN
    RETURN QUERY SELECT false, 'invalid_date'::text; RETURN;
  END IF;
  IF _ends_at <= _starts_at THEN
    RETURN QUERY SELECT false, 'invalid_time'::text; RETURN;
  END IF;
  IF _starts_at < now() - interval '1 minute' THEN
    RETURN QUERY SELECT false, 'invalid_date'::text; RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(_prof::text, 0));

  IF EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks
     WHERE professional_id = _prof
       AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'blocked'::text; RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.appointments
     WHERE professional_id = _prof AND id <> _appointment_id
       AND status NOT IN ('canceled','no_show')
       AND tstzrange(starts_at, ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, 'slot_taken'::text; RETURN;
  END IF;

  UPDATE public.appointments
     SET starts_at = _starts_at, ends_at = _ends_at, updated_at = now()
   WHERE id = _appointment_id;

  RETURN QUERY SELECT true, NULL::text;
EXCEPTION
  WHEN unique_violation OR exclusion_violation THEN
    RETURN QUERY SELECT false, 'slot_taken'::text;
  WHEN OTHERS THEN
    RETURN QUERY SELECT false, 'internal_error'::text;
END;
$$;

REVOKE ALL ON FUNCTION public.reschedule_appointment(uuid, timestamptz, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reschedule_appointment(uuid, timestamptz, timestamptz)
  TO authenticated, service_role;

COMMENT ON FUNCTION public.reschedule_appointment(uuid, timestamptz, timestamptz) IS
  'Remarca um agendamento. Autoriza service_role, equipe da loja, ou o próprio '
  'cliente por clients.user_id OU clients.auth_user_id — os dois vínculos, '
  'porque link_clients_to_auth_user só preenche auth_user_id (quest245).';

-- ─────────────────────────────────────────────────────────────────────────────
-- B. O cliente precisa saber a política ANTES de cancelar.
--
-- `barber_cancellation_policies` é legível só por membro da loja
-- (policy "members read policies"). Então o cliente cancelava às cegas: a loja
-- podia cobrar 50% por cancelamento em cima da hora e ele descobria depois.
--
-- Esta função devolve, para UM agendamento que o chamador tem direito de
-- cancelar, só o que ele precisa ver: janela gratuita, percentual aplicável
-- agora e valor em reais. Não expõe a política de lojas alheias nem qualquer
-- outro campo da tabela.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.politica_de_cancelamento_do_agendamento(
  _appointment_id uuid
) RETURNS TABLE(
  cobra boolean,
  percentual integer,
  valor numeric,
  horas_ate_o_horario integer,
  janela_gratuita_horas integer
)
LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path = public, pg_temp
AS $$
DECLARE
  _shop uuid; _client uuid; _preco numeric; _inicio timestamptz;
  _uid uuid := auth.uid();
  _p record;
  _horas numeric;
  _pct integer := 0;
BEGIN
  SELECT shop_id, client_id, coalesce(price, 0), starts_at
    INTO _shop, _client, _preco, _inicio
    FROM public.appointments WHERE id = _appointment_id;
  IF _shop IS NULL THEN RETURN; END IF;

  -- Mesma autorização de cancel_appointment: quem não pode cancelar não vê.
  IF coalesce(auth.role(), '') = 'service_role' THEN
    NULL;
  ELSIF _uid IS NOT NULL AND public.is_shop_member(_shop, _uid) THEN
    NULL;
  ELSIF _uid IS NOT NULL AND _client IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.clients c
       WHERE c.id = _client AND (c.user_id = _uid OR c.auth_user_id = _uid)
  ) THEN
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
GRANT EXECUTE ON FUNCTION public.politica_de_cancelamento_do_agendamento(uuid)
  TO authenticated, service_role;
