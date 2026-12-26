-- Seis registros internos fechados POR COMPLETO ao navegador (continuação da 20261124003142 e da 20261124003144).
--
--   tabela                  o que o navegador via/fazia antes
--   ai_usage_logs           qualquer conta autenticada lia as linhas SEM loja; todo membro lia as com loja; INSERT/UPDATE/DELETE
--   integration_logs        todo membro lia (plano, vencimento e ids da assinatura) e inseria; UPDATE/DELETE
--   audit_logs              todo membro lia (quem fez o quê: estorno etc.); INSERT/UPDATE/DELETE
--   error_logs              super_admin OU todo membro lia (pilha e contexto do servidor); INSERT/UPDATE/DELETE
--   whatsapp_message_logs   todo membro lia (telefone, nome e trecho da mensagem); estava na publicação supabase_realtime
--   whatsapp_audit_logs     todo membro lia; INSERT/UPDATE/DELETE
--
-- Levantamento (R62/M10): NENHUMA tela lê nem grava estas tabelas com a sessão da pessoa. As telas da plataforma (erros, centros,
-- operação do WhatsApp) leem por supabaseAdmin depois de assertSuperAdmin; não há .from() delas em componente ou hook do
-- navegador; nenhum canal realtime as assina; nenhuma view nem função INVOKER as lê; quem grava é o service_role ou função
-- SECURITY DEFINER (o estorno grava audit_logs). As gravações que o chat da Sofia (ai_usage_logs) e o envio de mídia
-- (whatsapp_message_logs) faziam pela sessão já eram negadas (sem política de INSERT / sem GRANT) e passaram a ser do servidor no
-- commit de aplicativo anterior a esta migração.
--
-- Por isso NENHUMA política nova: leitura sem leitor só exporia telefone, nome e trecho de mensagem pela API e viraria regra a
-- manter. As seis perdem as políticas antigas, perdem todo privilégio de PUBLIC, anon e authenticated (tabela e coluna) e ficam
-- com a RLS ligada e zero políticas (negado por padrão, mesmo que um GRANT volte por engano). O service_role e o dono ficam
-- inteiros. whatsapp_message_logs sai da publicação supabase_realtime (nada a assina).
-- Se um dia uma tela da dona precisar desse histórico, ela ganha uma RPC própria (SECURITY DEFINER, com a conferência de papel
-- dentro) ou a política nasce junto com a tela; não se reabre a tabela.
-- Desfazer: docs/deploy/rollback/20261124003159-desfaz-fecha-registros-internos.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP POLICY "Shop members can read their shop's AI usage" ON public.ai_usage_logs;
DROP POLICY intlogs_member_insert ON public.integration_logs;
DROP POLICY intlogs_member_select ON public.integration_logs;
DROP POLICY "audit_logs: members read" ON public.audit_logs;
DROP POLICY "error_logs admin read" ON public.error_logs;
DROP POLICY "shop members read wa logs" ON public.whatsapp_message_logs;
DROP POLICY whatsapp_audit_members_select ON public.whatsapp_audit_logs;

REVOKE ALL ON TABLE public.ai_usage_logs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.integration_logs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.audit_logs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.error_logs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.whatsapp_message_logs FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.whatsapp_audit_logs FROM PUBLIC, anon, authenticated;

ALTER TABLE public.ai_usage_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.integration_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.error_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_message_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_audit_logs ENABLE ROW LEVEL SECURITY;

-- nada assina esta tabela no realtime: sai da publicação (as outras cinco nunca estiveram nela)
DO $realtime$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication_tables
              WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'whatsapp_message_logs') THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.whatsapp_message_logs;
  END IF;
END $realtime$;

DO $prova$
DECLARE
  _t text;
  _regclass regclass;
  _n integer;
BEGIN
  FOREACH _t IN ARRAY ARRAY['ai_usage_logs', 'integration_logs', 'audit_logs', 'error_logs', 'whatsapp_message_logs', 'whatsapp_audit_logs'] LOOP
    _regclass := to_regclass('public.' || _t);
    IF _regclass IS NULL THEN
      RAISE EXCEPTION 'tabela public.% não existe', _t;
    END IF;
    -- RLS ligada e nenhuma política (negado por padrão)
    IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = _regclass) THEN
      RAISE EXCEPTION 'public.%: RLS desligada', _t;
    END IF;
    SELECT count(*) INTO _n FROM pg_policies WHERE schemaname = 'public' AND tablename = _t;
    IF _n <> 0 THEN
      RAISE EXCEPTION 'public.%: esperadas 0 políticas, achadas %', _t, _n;
    END IF;
    -- o navegador (anon e authenticated) sem NENHUM privilégio, de tabela ou de coluna
    IF has_any_column_privilege('authenticated', _regclass, 'SELECT, INSERT, UPDATE, REFERENCES')
       OR has_table_privilege('authenticated', _regclass, 'DELETE, TRUNCATE, TRIGGER')
       OR has_any_column_privilege('anon', _regclass, 'SELECT, INSERT, UPDATE, REFERENCES')
       OR has_table_privilege('anon', _regclass, 'DELETE, TRUNCATE, TRIGGER') THEN
      RAISE EXCEPTION 'public.%: o navegador ainda tem privilégio', _t;
    END IF;
    -- PUBLIC (grantee 0) sem nada, na tabela e em qualquer coluna
    IF EXISTS (SELECT 1 FROM pg_class c, aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
                WHERE c.oid = _regclass AND a.grantee = 0)
       OR EXISTS (SELECT 1 FROM pg_attribute at, aclexplode(at.attacl) a
                   WHERE at.attrelid = _regclass AND at.attacl IS NOT NULL AND a.grantee = 0) THEN
      RAISE EXCEPTION 'public.%: sobrou privilégio para PUBLIC', _t;
    END IF;
    -- o servidor continua inteiro (quatro chamadas com AND: a lista em uma só vale como OR)
    IF NOT (has_table_privilege('service_role', _regclass, 'SELECT')
            AND has_table_privilege('service_role', _regclass, 'INSERT')
            AND has_table_privilege('service_role', _regclass, 'UPDATE')
            AND has_table_privilege('service_role', _regclass, 'DELETE')) THEN
      RAISE EXCEPTION 'public.%: o service_role perdeu acesso', _t;
    END IF;
    -- fora de qualquer publicação (realtime)
    IF EXISTS (SELECT 1 FROM pg_publication_tables WHERE schemaname = 'public' AND tablename = _t) THEN
      RAISE EXCEPTION 'public.%: ainda está numa publicação (realtime)', _t;
    END IF;
  END LOOP;
END $prova$;

COMMIT;
