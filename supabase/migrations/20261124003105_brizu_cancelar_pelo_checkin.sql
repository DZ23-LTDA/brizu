-- Cancelar pelo QR do check-in passa pela MESMA regra do link do /horario
-- (achado ALTO C da pré-homologação, 23/12).
--
-- O caminho do QR (cancelByToken, src/lib/agenda-v2.functions.ts) chamava
-- cancel_appointment como service_role depois de conferir só o status. O
-- service_role passa direto por cancel_appointment (20261124002330:226), então
-- pelo QR dava para cancelar depois de o horário começar, dentro da janela em
-- que a loja cobra e com pagamento online aberto ou pago, coisas que o /horario
-- recusa (brizu_link_cancelar, 20261124002540:136).
--
-- Agora o QR chama esta função, que faz o mesmo que brizu_link_cancelar:
--  - prende o horário (FOR UPDATE) e reconfere token e status com ele preso;
--  - aplica private.brizu_motivo_para_nao_cancelar (iniciado, loja sem plano,
--    pago online, janela de cobrança);
--  - cancela pelo mesmo cancel_appointment (pacote devolvido, eventos para a
--    equipe e o Google), marca cancellation_reason = 'cliente_link' (a agenda
--    mostra "Cancelado pelo cliente (link)") e revoga os links do /horario.
-- Uma regra, um lugar: as duas portas anônimas (link e QR) param no banco.
--
-- Só o servidor chama (service_role). Desfazer:
-- docs/deploy/rollback/20261124003105-desfaz-cancelar-pelo-checkin.sql
BEGIN;

CREATE OR REPLACE FUNCTION public.brizu_cancelar_pelo_checkin(_token text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  _id uuid;
  _status text;
  _motivo text;
  _r record;
BEGIN
  -- o token tem 64 caracteres; fora disso nem consulta
  IF _token IS NULL OR length(_token) NOT BETWEEN 8 AND 64 THEN
    RETURN 'invalido';
  END IF;
  -- com o horário preso, token e status relidos: a equipe, o app, o link ou
  -- outro toque podem ter mudado o horário entre abrir a página e agora
  SELECT a.id, a.status::text INTO _id, _status
    FROM public.appointments a
   WHERE a.check_in_token = _token
     FOR UPDATE;
  IF _id IS NULL THEN
    RETURN 'invalido';
  END IF;
  IF _status = 'canceled' THEN
    RETURN 'ja_cancelado';
  END IF;
  IF _status NOT IN ('pending', 'confirmed') THEN
    RETURN 'encerrado';
  END IF;
  -- a mesma regra do link do /horario
  _motivo := private.brizu_motivo_para_nao_cancelar(_id);
  IF _motivo IS NOT NULL THEN
    RETURN _motivo;
  END IF;

  -- a mesma nota que o caminho antigo do QR deixava no horário (cancelByToken)
  SELECT * INTO _r FROM public.cancel_appointment(_id, 'Cancelado pelo cliente pelo link do agendamento');
  IF NOT coalesce(_r.ok, false) THEN
    RETURN 'falhou';
  END IF;
  UPDATE public.appointments SET cancellation_reason = 'cliente_link' WHERE id = _id;
  UPDATE private.brizu_links_do_horario SET revogado_em = now()
   WHERE appointment_id = _id AND revogado_em IS NULL;
  RETURN 'cancelado';
END $$;

COMMENT ON FUNCTION public.brizu_cancelar_pelo_checkin(text) IS
  'Cancelamento pelo QR do check-in: mesma regra do link do /horario (private.brizu_motivo_para_nao_cancelar). Devolve cancelado, ja_cancelado, encerrado, invalido, falhou ou o motivo da recusa (iniciado, loja_indisponivel, pago_online, janela). Só service_role.';

REVOKE ALL ON FUNCTION public.brizu_cancelar_pelo_checkin(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_cancelar_pelo_checkin(text) TO service_role;

COMMIT;
