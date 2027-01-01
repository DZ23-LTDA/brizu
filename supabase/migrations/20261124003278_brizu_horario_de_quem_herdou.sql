-- Horário de quem herdou o número (R62 F6, item 3278). O telefone muda de dono; o
-- lembrete vai para o número. O horário fica "a conferir" quando:
--   (a) a ficha está restrita (ligada só pelo telefone, sem confirmação, 003276) e ele
--       foi marcado mais de 90 dias antes da ligação; ou
--   (b) a ficha não tem conta e ele foi marcado há mais de 90 dias (único sinal que
--       existe para quem herdou o número sem criar conta).
-- 90 dias: a quarentena mínima do número (Anatel, Ato 12712/2024, item 4.4.1.1).
-- Horário a conferir não ganha link (nem o já enviado abre), não se confirma pelo "1",
-- a Sofia não o mostra nem mexe nele, e a resposta vai para a equipe.

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION private.brizu_horario_a_conferir(_appointment_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT coalesce((
    SELECT CASE
             WHEN x.conta IS NULL THEN a.created_at < now() - interval '90 days'
             -- o que a própria conta marcou é dela
             WHEN a.agendado_por = x.conta THEN false
             ELSE x.corte <> '-infinity'
                  -- corte sem data ('infinity'): conta de hoje para trás
                  AND a.created_at < coalesce(nullif(x.corte, 'infinity'), now()) - interval '90 days'
           END
      FROM public.appointments a
      JOIN public.clients c ON c.id = a.client_id
     CROSS JOIN LATERAL (
       SELECT coalesce(c.auth_user_id, c.user_id) AS conta,
              private.brizu_ficha_corte(c.id, coalesce(c.auth_user_id, c.user_id)) AS corte
     ) x
     WHERE a.id = _appointment_id
  ), false)
$$;
REVOKE ALL ON FUNCTION private.brizu_horario_a_conferir(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- para o servidor: o lembrete tira o nome, a Sofia tira o horário da lista
CREATE OR REPLACE FUNCTION public.brizu_horarios_a_conferir(_appointment_ids uuid[])
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT id FROM unnest(_appointment_ids) AS id WHERE private.brizu_horario_a_conferir(id)
$$;
COMMENT ON FUNCTION public.brizu_horarios_a_conferir(uuid[]) IS
  'Brizu 3278: quais destes horários podem ser de quem usava o número antes. Só o servidor.';
REVOKE ALL ON FUNCTION public.brizu_horarios_a_conferir(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_horarios_a_conferir(uuid[]) TO service_role;

-- resposta a um lembrete de horário a conferir: vai para a equipe, com o aviso
CREATE OR REPLACE FUNCTION public.brizu_resposta_a_conferir(
  _shop_id uuid,
  _telefone text,
  _conversation_id uuid
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  _ficha uuid;
BEGIN
  SELECT f.client_id INTO _ficha FROM public.brizu_ficha_pelo_whatsapp(_shop_id, _telefone) f;
  IF _ficha IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.appointments a
     WHERE a.shop_id = _shop_id AND a.client_id = _ficha
       AND a.status IN ('pending', 'confirmed') AND a.starts_at > now()
       AND greatest(a.reminder_24h_sent_at, a.reminder_2h_sent_at) >= now() - interval '48 hours'
       AND private.brizu_horario_a_conferir(a.id)
  ) THEN
    RETURN false;
  END IF;
  UPDATE public.whatsapp_conversations
     SET human_requested = true,
         human_requested_at = coalesce(CASE WHEN human_requested THEN human_requested_at END, now()),
         aviso_para_equipe = 'Conferir identidade: confirme quem é antes de mexer no horário.',
         aviso_para_equipe_em = now()
   WHERE id = _conversation_id AND shop_id = _shop_id AND phone = _telefone;
  RETURN FOUND;
END $$;
COMMENT ON FUNCTION public.brizu_resposta_a_conferir(uuid, text, uuid) IS
  'Brizu 3278: passa para a equipe a resposta de quem pode ter herdado o número. Só o servidor.';
REVOKE ALL ON FUNCTION public.brizu_resposta_a_conferir(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_resposta_a_conferir(uuid, text, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.brizu_criar_link_do_horario(_appointment_id uuid, _hash text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF _hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'hash inválido' USING ERRCODE = '22023';
  END IF;
  INSERT INTO private.brizu_links_do_horario (token_hash, appointment_id)
  SELECT decode(_hash, 'hex'), a.id
    FROM public.appointments a
   WHERE a.id = _appointment_id AND a.status IN ('pending', 'confirmed') AND a.ends_at > now()
     AND NOT private.brizu_horario_a_conferir(a.id);
  RETURN FOUND;
END $$;

CREATE OR REPLACE FUNCTION private.brizu_horario_do_hash(_hash text)
RETURNS uuid
LANGUAGE sql
-- VOLATILE de propósito: quem cancela confere de novo depois de prender o horário
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT a.id
    FROM private.brizu_links_do_horario l
    JOIN public.appointments a ON a.id = l.appointment_id
   WHERE l.token_hash = CASE WHEN _hash ~ '^[0-9a-f]{64}$' THEN decode(_hash, 'hex') END
     AND l.revogado_em IS NULL
     AND a.status IN ('pending', 'confirmed')
     AND a.ends_at > now()
     AND NOT private.brizu_horario_a_conferir(a.id);
$$;

CREATE OR REPLACE FUNCTION private.brizu_whatsapp_abrir(
  _shop_id uuid,
  _telefone text,
  _appointment_id uuid
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  _prof uuid;
  _a record;
  _ficha record;
  _hash text;
BEGIN
  SELECT a.professional_id INTO _prof
    FROM public.appointments a
   WHERE a.id = _appointment_id AND a.shop_id = _shop_id;
  IF NOT FOUND THEN
    RETURN 'nao_encontrado';
  END IF;
  -- mesma ordem de travas da agenda: profissional antes da linha
  PERFORM private.trava_profissional(_prof);
  SELECT a.client_id, a.professional_id, a.status::text AS status INTO _a
    FROM public.appointments a
   WHERE a.id = _appointment_id AND a.shop_id = _shop_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'nao_encontrado';
  END IF;

  -- prende a ficha antes de conferir: trocar o telefone dela espera o fim desta
  -- transação (e quem trocou antes já aparece na leitura abaixo)
  PERFORM 1 FROM public.clients c
   WHERE c.id = _a.client_id AND c.shop_id = _shop_id
     FOR SHARE;

  SELECT f.client_id, f.motivo INTO _ficha
    FROM public.brizu_ficha_pelo_whatsapp(_shop_id, _telefone) f;
  IF _ficha.motivo = 'ambiguo_com_ficha_estrangeira' THEN
    RETURN 'telefone_ambiguo';
  END IF;
  -- alheio e inexistente respondem igual
  IF _ficha.client_id IS NULL OR _a.client_id IS DISTINCT FROM _ficha.client_id THEN
    RETURN 'nao_encontrado';
  END IF;

  -- quem herdou o número não age por aqui: a equipe confere quem é (003278)
  IF private.brizu_horario_a_conferir(_appointment_id) THEN
    RETURN 'nao_encontrado';
  END IF;

  IF _a.status = 'canceled' THEN
    RETURN 'ja_cancelado';
  END IF;
  -- a equipe trocou o profissional entre a leitura e a trava
  IF _a.professional_id IS DISTINCT FROM _prof THEN
    RETURN 'try_again';
  END IF;

  _hash := encode(sha256(convert_to(
    gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')), 'hex');
  IF NOT public.brizu_criar_link_do_horario(_appointment_id, _hash) THEN
    RETURN 'already_closed';
  END IF;
  RETURN 'ok:' || _hash;
END $$;

CREATE OR REPLACE FUNCTION public.brizu_confirmar_presenca(_shop_id uuid, _telefone text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  _ficha uuid;
  _ultimo_lembrete timestamptz;
  _ultima_confirmacao timestamptz;
  _alvo record;
  _nada constant jsonb := jsonb_build_object('resultado', 'nada');
BEGIN
  SELECT f.client_id INTO _ficha FROM public.brizu_ficha_pelo_whatsapp(_shop_id, _telefone) f;
  IF _ficha IS NULL THEN
    RETURN _nada;
  END IF;

  -- trava a ficha: duas respostas ao mesmo tempo confirmam uma vez só
  PERFORM 1 FROM public.clients c WHERE c.id = _ficha FOR NO KEY UPDATE;

  SELECT max(greatest(a.reminder_24h_sent_at, a.reminder_2h_sent_at)) INTO _ultimo_lembrete
    FROM public.appointments a
   WHERE a.shop_id = _shop_id AND a.client_id = _ficha
     AND a.status IN ('pending', 'confirmed') AND a.starts_at > now()
     AND NOT private.brizu_horario_a_conferir(a.id);
  IF _ultimo_lembrete IS NULL OR _ultimo_lembrete < now() - interval '48 hours' THEN
    RETURN _nada;
  END IF;

  -- a loja (ou a Sofia) falou de outra coisa depois: a resposta não é ao lembrete.
  -- Os próprios lembretes e o "Presença confirmada" não contam.
  IF EXISTS (
    SELECT 1
      FROM public.whatsapp_conversations k
      JOIN public.whatsapp_messages m ON m.conversation_id = k.id
     WHERE k.shop_id = _shop_id AND k.phone = _telefone
       AND m.direction = 'outbound' AND m.created_at > _ultimo_lembrete
       AND coalesce(m.body, '') NOT LIKE '%Lembrete: você tem horário%'
       AND coalesce(m.body, '') NOT LIKE 'Presença confirmada%'
       -- a confirmação do SAIR (F27-9) também não é "outra conversa"
       AND coalesce(m.body, '') NOT LIKE 'Pronto. % não vai mais te mandar ofertas.%'
  ) THEN
    RETURN _nada;
  END IF;

  SELECT max(a.client_confirmed_at) INTO _ultima_confirmacao
    FROM public.appointments a
   WHERE a.shop_id = _shop_id AND a.client_id = _ficha;

  SELECT a.id, a.starts_at, s.timezone INTO _alvo
    FROM public.appointments a
    JOIN public.shops s ON s.id = a.shop_id
   WHERE a.shop_id = _shop_id AND a.client_id = _ficha
     AND a.status IN ('pending', 'confirmed') AND a.starts_at > now()
     AND a.client_confirmed_at IS NULL
     AND NOT private.brizu_horario_a_conferir(a.id)
     AND greatest(a.reminder_24h_sent_at, a.reminder_2h_sent_at) >= now() - interval '48 hours'
     -- o lembrete DESTE horário chegou depois da última confirmação
     AND (_ultima_confirmacao IS NULL
          OR greatest(a.reminder_24h_sent_at, a.reminder_2h_sent_at) > _ultima_confirmacao)
   ORDER BY a.starts_at, a.id
   LIMIT 1
     FOR UPDATE OF a;

  IF NOT FOUND THEN
    IF _ultima_confirmacao IS NULL OR _ultima_confirmacao < now() - interval '48 hours' THEN
      RETURN _nada;
    END IF;
    -- já confirmou. Se o aviso não saiu (sem registro de envio), a repetição o
    -- reenvia; o minuto de folga evita dois avisos em entregas simultâneas
    SELECT a.id, a.starts_at, s.timezone INTO _alvo
      FROM public.appointments a
      JOIN public.shops s ON s.id = a.shop_id
     WHERE a.shop_id = _shop_id AND a.client_id = _ficha
       AND a.status IN ('pending', 'confirmed') AND a.starts_at > now()
       AND a.client_confirmed_at = _ultima_confirmacao
       AND NOT private.brizu_horario_a_conferir(a.id)
       AND _ultima_confirmacao < now() - interval '1 minute'
       AND NOT EXISTS (
         SELECT 1
           FROM public.whatsapp_conversations k
           JOIN public.whatsapp_messages m ON m.conversation_id = k.id
          WHERE k.shop_id = _shop_id AND k.phone = _telefone
            AND m.direction = 'outbound' AND m.status IS DISTINCT FROM 'failed'
            AND m.created_at >= _ultima_confirmacao
            AND m.body LIKE 'Presença confirmada%'
       )
     ORDER BY a.starts_at, a.id
     LIMIT 1;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('resultado', 'ja_confirmado');
    END IF;
  ELSE
    UPDATE public.appointments SET client_confirmed_at = now() WHERE id = _alvo.id;
  END IF;
  RETURN jsonb_build_object(
    'resultado', 'confirmado',
    'inicio', _alvo.starts_at,
    'fuso', coalesce(nullif(btrim(_alvo.timezone), ''), 'America/Sao_Paulo')
  );
END $$;

NOTIFY pgrst, 'reload schema';
COMMIT;
