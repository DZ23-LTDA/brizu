-- ============================================================
-- Rollback quest219 — PUBLIC GUEST BOOKING
-- Reverte 20260818100000_quest219-public-guest-booking.sql
-- Idempotente: pode ser executado mais de uma vez.
-- NÃO remove dados criados (appointments/clients guest permanecem;
-- integridade referencial preservada — §53).
-- ============================================================

drop function if exists public.book_appointment_guest(
  uuid, uuid, uuid, timestamptz, timestamptz, text, text, text, text, text
);

-- Verificação pós-rollback (esperado: 0 linhas)
-- select proname from pg_proc where proname='book_appointment_guest';
