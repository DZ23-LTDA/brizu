-- R64 (auditoria independente, A2; ALTO): a fila de eventos é só do servidor.
--
--   tabela               o que qualquer membro do estabelecimento fazia pela API antes
--   outbox_events        punha mensagem na fila com destino, texto e created_at à escolha, e lia telefone e texto dos
--                        clientes; também alterava e apagava
--   domain_events        inseria e lia: guarda o mesmo payload
--   dead_letter_events   inseria e lia: o consumidor copia para cá o payload do que falhou (outbox-consumer.server.ts)
--
-- Uma mensagem posta direto na fila saía pelo WhatsApp do estabelecimento sem passar por enqueue_whatsapp_reply: sem
-- conferência de papel, sem conversa atribuída, sem limite, e na frente dos outros com um created_at antigo.
--
-- Levantamento: nenhuma tela lê nem grava estas tabelas com a sessão da pessoa e nenhum canal realtime as assina. Quem
-- grava é o servidor ou função SECURITY DEFINER; emit_domain_event e enqueue_system_whatsapp_reply só rodam pelo
-- service_role. Por isso, como na 20261124003159, nenhuma política nova: as três ficam com RLS ligada, zero políticas e
-- nenhum privilégio para PUBLIC, anon e authenticated. As três fecham juntas porque guardam o mesmo dado.
-- O consumidor desta versão também deixa de confiar no evento: o destino sai da conversa gravada, e o texto só vai se for o
-- da mensagem gravada.
-- Rollback: docs/deploy/rollback/20261124003332-desfaz-fila-de-eventos-so-pelo-servidor.sql (reabre o furo).
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP POLICY outbox_insert_tenant ON public.outbox_events;
DROP POLICY outbox_select_tenant ON public.outbox_events;
DROP POLICY outbox_update_tenant ON public.outbox_events;
DROP POLICY domain_events_insert_tenant ON public.domain_events;
DROP POLICY domain_events_select_tenant ON public.domain_events;
DROP POLICY dead_letter_insert_tenant ON public.dead_letter_events;
DROP POLICY dead_letter_select_tenant ON public.dead_letter_events;

REVOKE ALL ON TABLE public.outbox_events, public.domain_events, public.dead_letter_events
  FROM PUBLIC, anon, authenticated;

DO $prova$
DECLARE
  _t regclass;
BEGIN
  FOREACH _t IN ARRAY ARRAY['public.outbox_events', 'public.domain_events', 'public.dead_letter_events']::regclass[] LOOP
    IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = _t) THEN
      RAISE EXCEPTION '%: RLS desligada', _t;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = _t) THEN
      RAISE EXCEPTION '%: sobrou política', _t;
    END IF;
    IF EXISTS (
      SELECT 1 FROM unnest(ARRAY['anon', 'authenticated']) AS r(papel)
       WHERE has_any_column_privilege(r.papel, _t, 'SELECT, INSERT, UPDATE, REFERENCES')
          OR has_table_privilege(r.papel, _t, 'DELETE, TRUNCATE, TRIGGER')
    ) THEN
      RAISE EXCEPTION '%: a API ainda tem privilégio', _t;
    END IF;
    -- uma chamada por privilégio: a lista em uma só vale como OR
    IF NOT (has_table_privilege('service_role', _t, 'SELECT') AND has_table_privilege('service_role', _t, 'INSERT')
        AND has_table_privilege('service_role', _t, 'UPDATE') AND has_table_privilege('service_role', _t, 'DELETE')) THEN
      RAISE EXCEPTION '%: o servidor perdeu acesso', _t;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_publication_rel pr WHERE pr.prrelid = _t) THEN
      RAISE EXCEPTION '%: está numa publicação (realtime)', _t;
    END IF;
  END LOOP;
END $prova$;

COMMIT;
