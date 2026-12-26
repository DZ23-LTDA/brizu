-- Sai a trava temporária de horário do banco: hold_slot, hold_slot_guest,
-- release_hold e release_hold_guest.
--
-- A tela Resumo saiu do agendamento e o app deixou de segurar horário. Nada em src,
-- scripts, services nem em outra função SQL chama as quatro. Ficar não era só sobra:
-- hold_slot seguia liberada a authenticated, então qualquer conta logada ainda
-- conseguia segurar horários de uma loja pela API.
--
-- A tabela appointment_holds FICA: as funções de reserva, a LGPD e a disponibilidade
-- ainda a leem. As travas que existirem NÃO são apagadas: vencem sozinhas (no
-- máximo 10 minutos) e quem lê ignora as vencidas.
--
-- Sem CASCADE de propósito: se algo passar a depender de uma delas, a migração para.
-- Rollback: docs/deploy/rollback/20261124002810-desfaz-sai-trava-de-horario.sql.

BEGIN;

DROP FUNCTION IF EXISTS public.hold_slot(uuid, uuid, uuid, uuid, timestamptz, timestamptz, integer);
DROP FUNCTION IF EXISTS public.hold_slot_guest(uuid, uuid, uuid, uuid, timestamptz, timestamptz, integer);
DROP FUNCTION IF EXISTS public.release_hold(uuid);
DROP FUNCTION IF EXISTS public.release_hold_guest(uuid, uuid);

-- o DROP acima é por assinatura: sobrando uma variante com outra, a porta seguiria
-- aberta sem ninguém notar. Falha aqui e desfaz tudo
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
              AND p.proname IN ('hold_slot', 'hold_slot_guest', 'release_hold', 'release_hold_guest')) THEN
    RAISE EXCEPTION 'sobrou função de trava de horário com outra assinatura';
  END IF;
END $$;

COMMIT;
