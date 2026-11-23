-- Schema validation for migration rehearsal
\echo '=== TABLES ==='
SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename IN ('domain_events','outbox_events','dead_letter_events','idempotency_records','device_tokens') ORDER BY tablename;

\echo '=== POLICIES ==='
SELECT policyname, tablename FROM pg_policies WHERE schemaname = 'public' ORDER BY tablename, policyname;

\echo '=== FUNCTIONS ==='
SELECT proname FROM pg_proc WHERE pronamespace = (SELECT oid FROM pg_namespace WHERE nspname = 'public') AND proname IN ('emit_appointment_event','emit_domain_event','check_idempotency','save_idempotency','cleanup_idempotency_records','bump_appointment_version','increment_sync_version','get_outbox_stats') ORDER BY proname;

\echo '=== TRIGGERS ==='
SELECT tgname FROM pg_trigger WHERE tgrelid = 'public.appointments'::regclass AND NOT tgisinternal;

\echo '=== COLUMNS ON appointments ==='
SELECT column_name FROM information_schema.columns WHERE table_name = 'appointments' AND column_name IN ('version','sync_version','source','sync_status','updated_at') ORDER BY column_name;

\echo '=== INDEXES ==='
SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename IN ('domain_events','outbox_events','dead_letter_events','idempotency_records','device_tokens') ORDER BY indexname;

\echo '=== RLS ENABLED ==='
SELECT relname, relrowsecurity FROM pg_class WHERE relname IN ('domain_events','outbox_events','dead_letter_events','idempotency_records','device_tokens') ORDER BY relname;

\echo '=== ENUMS ==='
SELECT typname FROM pg_type WHERE typnamespace = (SELECT oid FROM pg_namespace WHERE nspname = 'public') AND typname IN ('domain_event_type','outbox_status','sync_status_type') ORDER BY typname;
