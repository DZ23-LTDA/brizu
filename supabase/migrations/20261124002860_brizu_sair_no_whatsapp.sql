-- =============================================================================
-- F27-9: responder SAIR no WhatsApp revoga sozinho o consentimento de marketing.
--
-- 1) client_consents.origem ganha 'whatsapp';
-- 2) brizu_sair_das_ofertas: só o servidor (webhooks) chama. Recusa em TODAS as
--    fichas daquele número na loja (recusar é sempre o lado seguro), sem repetir
--    quando a última decisão já é recusa;
-- 3) brizu_confirmar_presenca: a confirmação do SAIR não engole o "1" seguinte.
--
-- Depende da 20261124002800. Rollback:
-- docs/deploy/rollback/20261124002860-desfaz-sair-no-whatsapp.sql
-- =============================================================================
BEGIN;
SET LOCAL lock_timeout = '15s';

ALTER TABLE public.client_consents DROP CONSTRAINT IF EXISTS client_consents_origem_check;
ALTER TABLE public.client_consents ADD CONSTRAINT client_consents_origem_check
  CHECK (origem IN ('app', 'link', 'equipe', 'whatsapp'));

-- _telefone = o número de quem escreveu, como o WhatsApp entrega
CREATE OR REPLACE FUNCTION public.brizu_sair_das_ofertas(_shop_id uuid, _telefone text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  _digitos text := regexp_replace(coalesce(_telefone, ''), '[^0-9]', '', 'g');
  _nacional text;
  _variantes text[] := '{}';
  _loja text;
  _versao text;
  _ficha record;
  _ultimo text;
  _agora timestamp with time zone;
  _achou boolean := false;
  _gravou boolean := false;
BEGIN
  SELECT s.name INTO _loja FROM public.shops s WHERE s.id = _shop_id;
  IF _loja IS NULL OR length(_digitos) < 8 THEN
    RAISE EXCEPTION 'sair_sem_loja_ou_numero' USING ERRCODE = '22023';
  END IF;
  -- só o número do Brasil tem forma canônica; os demais casam pelos dígitos
  IF _digitos ~ '^55[0-9]{10,11}$' THEN
    _nacional := private.brizu_cadastro_fone_nacional(_digitos);
    -- o WhatsApp entrega muitos celulares sem o nono dígito: casar com e sem ele
    -- (recusar a mais é o lado seguro; dizer "saiu" sem sair, não)
    _variantes := ARRAY[_nacional];
    IF _nacional ~ '^[0-9]{2}[6-9][0-9]{7}$' THEN
      _variantes := _variantes || (substr(_nacional, 1, 2) || '9' || substr(_nacional, 3));
    ELSIF _nacional ~ '^[0-9]{2}9[6-9][0-9]{7}$' THEN
      _variantes := _variantes || (substr(_nacional, 1, 2) || substr(_nacional, 4));
    END IF;
  END IF;
  SELECT t.versao INTO _versao FROM private.brizu_texto_do_aceite_de_marketing() t;

  FOR _ficha IN
    SELECT c.id FROM public.clients c
     WHERE c.shop_id = _shop_id
       AND (regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g') = _digitos
            OR private.brizu_cadastro_fone_nacional(c.phone) = ANY (_variantes))
     ORDER BY c.id
       FOR NO KEY UPDATE
  LOOP
    _achou := true;
    SELECT m.status INTO _ultimo
      FROM public.client_consents m
     WHERE m.shop_id = _shop_id AND m.client_id = _ficha.id AND m.consent_type = 'marketing'
     ORDER BY m.created_at DESC, (m.status = 'revoked') DESC, m.id DESC
     LIMIT 1;
    CONTINUE WHEN _ultimo = 'revoked';

    _agora := clock_timestamp();
    INSERT INTO public.client_consents
      (shop_id, client_id, consent_type, document_reference, document_version,
       status, revoked_at, notes, origem, created_at)
    VALUES
      (_shop_id, _ficha.id, 'marketing', 'pedido-por-whatsapp', _versao,
       'revoked', _agora, 'Pediu para sair respondendo no WhatsApp.', 'whatsapp', _agora);
    _gravou := true;
  END LOOP;

  RETURN jsonb_build_object(
    'resultado', CASE WHEN _gravou THEN 'registrado' WHEN _achou THEN 'ja_fora' ELSE 'sem_ficha' END,
    'loja', _loja);
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_sair_das_ofertas(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_sair_das_ofertas(uuid, text) TO service_role;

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

NOTIFY pgrst, 'reload schema';
COMMIT;
