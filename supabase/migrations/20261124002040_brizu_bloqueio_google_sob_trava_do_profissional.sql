-- O bloqueio vindo do Google Agenda passa a ser gravado sob a trava por
-- profissional (pendência ALTA da auditoria da 20261124002030; decisão do
-- orquestrador, 2026-12-07).
--
-- Quem grava a agenda externa: o sincronizador (src/lib/google-calendar.server.ts)
-- lê o Google FORA de qualquer trava e grava cada evento como bloqueio do
-- profissional em barber_schedule_blocks (motivo 'gcal:...') por
-- brizu_aplicar_bloqueio_google (20261124001330). A tabela calendar_busy_blocks
-- não tem gravador no repositório (só leitura e a limpeza ao desconectar).
--
-- Antes, a gravação não usava trava nenhuma do profissional. Uma reserva ou
-- remarcação que conferia os bloqueios enquanto a transação do bloqueio estava
-- aberta não o via e gravava o horário por cima.
--
-- Agora brizu_aplicar_bloqueio_google pega, ANTES de gravar, as DUAS travas
-- consultivas do profissional que os caminhos de agenda usam:
--   1. hashtextextended(professional_id::text, 0): book_appointment_safe,
--      reschedule_appointment_safe, brizu_mover_atendimento e a remarcação do
--      cliente (reschedule_appointment_authorized);
--   2. hashtextextended('booking-professional:' || professional_id, 0): a
--      reserva pública e a do WhatsApp (book_appointment_guest*,
--      book_appointment_whatsapp).
-- A ordem é sempre esta (1 depois 2), a mesma de brizu_definir_feriados_fechados,
-- a única outra função que pega as duas. As demais pegam só uma. As chamadas
-- aninhadas (book_appointment_guest_com_reserva e book_appointment_whatsapp ->
-- book_appointment_guest) só pegam a 2, então nenhum caminho pega a ordem
-- inversa e não há impasse.
--
-- O resultado:
--   * o bloqueio gravado no meio de uma reserva ou remarcação faz a outra
--     ESPERAR; ela vê o bloqueio e recusa: 'slot_taken' na reserva pública,
--     'blocked' na remarcação do cliente;
--   * a reserva que pegou a trava primeiro grava; o bloqueio entra depois por
--     cima.
-- Nenhuma consulta ao Google acontece dentro da trava: só a ESCRITA fica
-- serializada. Continua possível, por desenho, que um evento já lido do
-- Google, mas ainda não gravado, perca para uma reserva que grava antes dele.
-- Isso é o mesmo que um evento criado no Google depois da reserva: a agenda
-- externa é eventual. O que esta migração fecha é a reserva que conferia os
-- bloqueios sem enxergar um bloqueio já em gravação.
--
-- O contrato não muda: assinatura, retorno, conferência da trava de releitura,
-- validações e grants são IGUAIS aos da 20261124001330.
BEGIN;

CREATE OR REPLACE FUNCTION public.brizu_aplicar_bloqueio_google(
  _professional_id uuid,
  _trava uuid,
  _id uuid,
  _shop_id uuid,
  _starts_at timestamptz,
  _ends_at timestamptz,
  _title text,
  _reason text,
  _existente boolean
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_id uuid;
BEGIN
  -- as travas do profissional ANTES de gravar (e antes da conferência da trava
  -- de releitura, que trava a linha do token): reservas e remarcações em curso
  -- terminam primeiro, e as que chegarem esperam este bloqueio
  PERFORM pg_advisory_xact_lock(hashtextextended(_professional_id::text, 0));
  PERFORM pg_advisory_xact_lock(hashtextextended('booking-professional:' || _professional_id::text, 0));
  PERFORM private.brizu_conferir_trava_releitura_google(_professional_id, _trava);
  IF _reason IS NULL OR left(_reason, 5) <> 'gcal:' THEN
    RAISE EXCEPTION 'calendar_bloqueio_invalido' USING ERRCODE = 'P0001';
  END IF;
  IF _existente THEN
    UPDATE public.barber_schedule_blocks
       SET starts_at = _starts_at,
           ends_at = _ends_at,
           title = _title
     WHERE id = _id
       AND shop_id = _shop_id
       AND professional_id = _professional_id
       AND reason = _reason
    RETURNING id INTO v_id;
  ELSE
    INSERT INTO public.barber_schedule_blocks (id, shop_id, professional_id, starts_at, ends_at, title, reason)
    VALUES (_id, _shop_id, _professional_id, _starts_at, _ends_at, _title, _reason)
    ON CONFLICT (id) DO UPDATE
       SET starts_at = EXCLUDED.starts_at,
           ends_at = EXCLUDED.ends_at,
           title = EXCLUDED.title
     WHERE barber_schedule_blocks.shop_id = EXCLUDED.shop_id
       AND barber_schedule_blocks.professional_id = EXCLUDED.professional_id
       AND barber_schedule_blocks.reason = EXCLUDED.reason
    RETURNING id INTO v_id;
  END IF;
  RETURN v_id;
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_aplicar_bloqueio_google(uuid, uuid, uuid, uuid, timestamptz, timestamptz, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_aplicar_bloqueio_google(uuid, uuid, uuid, uuid, timestamptz, timestamptz, text, text, boolean) TO service_role;

COMMIT;
