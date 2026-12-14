-- F27, fatia 2 (parte A): o cliente confirma que vai, respondendo ao lembrete.
--
-- client_confirmed_at é o que o CLIENTE disse; o status 'confirmed' continua
-- sendo a aprovação da loja. Só o servidor grava (a resposta chega pelo webhook
-- do WhatsApp). Remarcar zera: a presença era para o outro horário.
--
-- brizu_confirmar_presenca só confirma quando a resposta é mesmo ao lembrete:
-- horário futuro da ficha daquele telefone, com lembrete enviado nas últimas 48 h,
-- e nenhuma outra mensagem da loja àquele número depois dele (um "1" de outra
-- conversa segue para a Sofia). Havendo mais de um, o mais próximo. Uma segunda
-- resposta ao mesmo lembrete não confirma outro horário; ela só reenvia o aviso
-- quando o primeiro não saiu (falha no envio), passado um minuto.

BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.appointments ADD COLUMN IF NOT EXISTS client_confirmed_at timestamptz;
COMMENT ON COLUMN public.appointments.client_confirmed_at IS
  'Quando o cliente confirmou que vai (resposta ao lembrete). Não é o status da loja.';

CREATE OR REPLACE FUNCTION private.brizu_presenca_do_cliente()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.starts_at IS DISTINCT FROM OLD.starts_at THEN
    NEW.client_confirmed_at := NULL;
    RETURN NEW;
  END IF;
  IF NEW.client_confirmed_at IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.client_confirmed_at IS DISTINCT FROM OLD.client_confirmed_at)
     AND current_user NOT IN ('postgres', 'supabase_admin')
     AND coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'presenca_so_pelo_servidor';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.brizu_presenca_do_cliente() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS brizu_presenca_do_cliente ON public.appointments;
CREATE TRIGGER brizu_presenca_do_cliente
  BEFORE INSERT OR UPDATE OF client_confirmed_at, starts_at ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION private.brizu_presenca_do_cliente();

-- _telefone = o número da conversa, como o WhatsApp entrega (com 55)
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
     AND a.status IN ('pending', 'confirmed') AND a.starts_at > now();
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
REVOKE ALL ON FUNCTION public.brizu_confirmar_presenca(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_confirmar_presenca(uuid, text) TO service_role;

COMMIT;
