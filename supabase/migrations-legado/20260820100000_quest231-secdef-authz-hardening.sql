-- Migration 231: correcao de autorizacao na camada SECURITY DEFINER.
--
-- Achados da auditoria adversarial de multitenancy (2026-08-20), reproduzidos
-- no rehearsal dz23-drtest-db:
--
-- [P0] public.cancel_appointment(uuid, text) nao fazia NENHUMA verificacao de
--      autorizacao: confirmava apenas que o agendamento existia e cancelava.
--      Sendo SECURITY DEFINER, ignora RLS por definicao, e o EXECUTE estava
--      concedido a PUBLIC/anon. Prova executada com role=anon e claims
--      {"role":"anon"} (exatamente o que uma requisicao HTTP portando a chave
--      publicavel produz): cancel_ok=true, STATUS_AFTER=canceled.
--      => qualquer pessoa na internet cancelava qualquer agendamento da
--      plataforma sabendo o UUID, sem login.
--
-- [P1] 11 funcoes usam a guarda `IF auth.role() <> 'service_role' THEN RAISE`.
--      Sem claims JWT, auth.role() e NULL e `NULL <> 'service_role'` avalia
--      NULL, que nao e TRUE: a guarda nao dispara e a funcao executa. Prova:
--      quest_get_tenant_credential devolveu o segredo Stripe descriptografado
--      do vault para role=anon sem claims. Nao e alcancavel pelo PostgREST
--      (que exige apikey e sempre define claims), mas e fail-open e qualquer
--      outro caminho de acesso ao banco o expoe. Corrigido com coalesce.
--
-- Aditiva/corretiva: apenas redefine corpos de funcao e ajusta GRANTs.
-- Nenhuma tabela, coluna ou linha e alterada.

-- ============================================================
-- 1. [P0] cancel_appointment: exigir autorizacao real
-- ============================================================
CREATE OR REPLACE FUNCTION public.cancel_appointment(
  _appointment_id uuid,
  _reason text DEFAULT NULL::text
)
RETURNS TABLE(ok boolean, error text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  _shop uuid;
  _client uuid;
BEGIN
  SELECT shop_id, client_id INTO _shop, _client
  FROM public.appointments WHERE id = _appointment_id;

  IF _shop IS NULL THEN
    RETURN QUERY SELECT false, 'appointment_not_found'::text; RETURN;
  END IF;

  -- Autorizacao. Ordem: fluxo servidor > equipe da loja > o proprio cliente.
  -- coalesce porque auth.role()/auth.uid() sao NULL sem claims JWT e uma
  -- comparacao com NULL nunca e TRUE (era exatamente essa a falha em outras
  -- funcoes desta base).
  IF coalesce(auth.role(), '') = 'service_role' THEN
    NULL; -- backend confiavel (Sofia, WhatsApp, cron): ja autorizou antes
  ELSIF auth.uid() IS NOT NULL AND public.is_shop_member(_shop, auth.uid()) THEN
    NULL; -- dono ou membro da loja
  ELSIF auth.uid() IS NOT NULL AND _client IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.clients c
      WHERE c.id = _client
        AND (c.user_id = auth.uid() OR c.auth_user_id = auth.uid())
  ) THEN
    NULL; -- o cliente cancelando o proprio agendamento
  ELSE
    RETURN QUERY SELECT false, 'forbidden'::text; RETURN;
  END IF;

  UPDATE public.appointments
  SET status = 'canceled',
      notes = COALESCE(notes,'') || CASE WHEN _reason IS NULL THEN '' ELSE E'\n[cancel] '||_reason END,
      updated_at = now()
  WHERE id = _appointment_id;
  RETURN QUERY SELECT true, NULL::text;
EXCEPTION WHEN OTHERS THEN
  RETURN QUERY SELECT false, 'internal_error'::text;
END; $function$;

-- Cancelar nunca e uma operacao anonima: exige sessao ou backend.
REVOKE EXECUTE ON FUNCTION public.cancel_appointment(uuid, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.cancel_appointment(uuid, text) FROM anon;
GRANT  EXECUTE ON FUNCTION public.cancel_appointment(uuid, text) TO authenticated, service_role;

-- ============================================================
-- 2. [P1] fechar a guarda NULL-bypassable nas 11 funcoes service_role-only
-- ============================================================
DO $$
DECLARE
  r record;
  src text;
  newdef text;
BEGIN
  FOR r IN
    SELECT p.oid, p.proname
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prosecdef
      AND pg_get_functiondef(p.oid) ~ 'auth\.role\(\) *<> *''service_role'''
      AND pg_get_functiondef(p.oid) !~ 'coalesce\( *auth\.role'
  LOOP
    src := pg_get_functiondef(r.oid);
    newdef := regexp_replace(
      src,
      'auth\.role\(\) *<> *''service_role''',
      'coalesce(auth.role(), '''') <> ''service_role''',
      'g'
    );
    IF newdef <> src THEN
      EXECUTE newdef;
      RAISE NOTICE 'hardened service_role guard: %', r.proname;
    END IF;
  END LOOP;
END $$;
