BEGIN;

GRANT SELECT, INSERT, UPDATE, DELETE
ON TABLE public.barber_schedule_blocks
TO authenticated;

GRANT ALL
ON TABLE public.barber_schedule_blocks
TO service_role;

COMMIT;
