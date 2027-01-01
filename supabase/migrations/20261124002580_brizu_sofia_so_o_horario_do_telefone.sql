-- F27, fatia 4A: pelo WhatsApp só se remarca e cancela o horário do próprio
-- telefone.
--
-- Antes, a Sofia agia por um identificador vindo do modelo conferindo só a
-- loja. Agora a posse é conferida e a mudança gravada NA MESMA transação, com o
-- horário preso: ninguém troca o cliente dele entre uma coisa e outra. As
-- regras (expediente, janela, pagamento online, plano, limite) são as do link
-- sem conta (20261124002540 e 2550), chamadas com um código que nasce e morre
-- aqui dentro.

BEGIN;
SET LOCAL lock_timeout = '10s';

-- 'ok:<hash>' quando o horário é da ficha do telefone; senão o motivo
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

CREATE OR REPLACE FUNCTION public.brizu_whatsapp_cancelar(
  _shop_id uuid,
  _telefone text,
  _appointment_id uuid,
  _motivo text DEFAULT NULL
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  _aberto text := private.brizu_whatsapp_abrir(_shop_id, _telefone, _appointment_id);
  _r text;
BEGIN
  IF _aberto NOT LIKE 'ok:%' THEN
    RETURN _aberto;
  END IF;
  _r := public.brizu_link_cancelar(substr(_aberto, 4));
  IF _r = 'cancelado' THEN
    -- na agenda: foi o cliente, pelo WhatsApp (e não pelo link); o que ele
    -- disse vai para as observações do horário, como antes
    UPDATE public.appointments
       SET cancellation_reason = 'cliente_whatsapp',
           notes = coalesce(notes, '') ||
             coalesce(E'\n[cancel] Sofia: ' || left(nullif(btrim(_motivo), ''), 300), '')
     WHERE id = _appointment_id;
  END IF;
  RETURN _r;
END $$;

CREATE OR REPLACE FUNCTION public.brizu_whatsapp_remarcar(
  _shop_id uuid,
  _telefone text,
  _appointment_id uuid,
  _starts_at timestamptz
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  _aberto text := private.brizu_whatsapp_abrir(_shop_id, _telefone, _appointment_id);
BEGIN
  IF _aberto NOT LIKE 'ok:%' THEN
    -- remarcar um cancelado não é "já cancelado" para quem pediu
    RETURN CASE WHEN _aberto = 'ja_cancelado' THEN 'already_closed' ELSE _aberto END;
  END IF;
  RETURN public.brizu_link_remarcar(substr(_aberto, 4), _starts_at);
END $$;

REVOKE ALL ON FUNCTION private.brizu_whatsapp_abrir(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_whatsapp_cancelar(uuid, text, uuid, text)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_whatsapp_remarcar(uuid, text, uuid, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_whatsapp_cancelar(uuid, text, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_whatsapp_remarcar(uuid, text, uuid, timestamptz) TO service_role;

COMMIT;
