-- Rollback da 20261124003180 (bloqueio semanal e bloqueio pela gerência).
-- Ordem OBRIGATÓRIA: primeiro volte o app; só então rode este SQL. Depois,
-- regere a ACL do corte (scripts/cutover/gerar-reconciliar-acl-funcoes.sql).
-- As ocorrências já criadas FICAM como bloqueios avulsos (até 12 meses à
-- frente): ninguém passa a receber cliente no dia de folga por causa da volta.
-- O que se perde é a repetição: depois desse prazo a folga precisa ser lançada
-- de novo.
BEGIN;

LOCK TABLE public.brizu_bloqueios_semanais, public.barber_schedule_blocks IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobname) FROM cron.job WHERE jobname = 'brizu-bloqueios-semanais';
  END IF;
END $$;

DROP FUNCTION public.brizu_agendar_bloqueios_semanais();
DROP FUNCTION public.brizu_estender_bloqueios_semanais();
DROP FUNCTION public.brizu_atendimentos_no_bloqueio_semanal(uuid, integer, date, uuid, time, time, date);
DROP FUNCTION public.brizu_encerrar_bloqueio_semanal(uuid);
DROP FUNCTION public.brizu_criar_bloqueio_semanal(uuid, integer, text, date, uuid, time, time, text, date);
DROP FUNCTION private.brizu_estender_bloqueio_semanal(uuid);
DROP FUNCTION private.brizu_datas_do_bloqueio_semanal(text, smallint, time, time, date, date);
DROP TRIGGER brizu_bloqueio_pela_api ON public.barber_schedule_blocks;
DROP FUNCTION private.brizu_bloqueio_pela_api();

DROP POLICY "gerencia escreve bloqueios" ON public.barber_schedule_blocks;
CREATE POLICY "owners write blocks" ON public.barber_schedule_blocks TO authenticated
  USING (public.is_shop_owner(shop_id, auth.uid())) WITH CHECK (public.is_shop_owner(shop_id, auth.uid()));

ALTER TABLE public.barber_schedule_blocks DROP COLUMN serie_id;
DROP TABLE public.brizu_bloqueios_semanais;

COMMIT;
