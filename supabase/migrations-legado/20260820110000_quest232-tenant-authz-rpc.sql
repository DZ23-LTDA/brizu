-- Migration 232: exigir pertencimento a loja nas RPCs SECURITY DEFINER que
-- gravam em um tenant escolhido pelo chamador.
--
-- Achados reproduzidos no rehearsal (2026-08-20). Um usuario autenticado que
-- NAO e membro da loja B, com claims {"sub":<atacante>,"role":"authenticated"}:
--   book_appointment_admin(B,...)                  -> ok=true  (agendamento gravado na loja B)
--   book_appointment_any_professional_admin(B,...) -> ok=true  (idem)
--   request_refund(B, NULL, 5000, ...)             -> devolveu uuid do reembolso
--     (grava payment_refunds + lancamento negativo no financial_ledger_entries
--      + audit_logs forjado, tudo no tenant da vitima)
--   record_stock_movement(B,...)                   -> sem verificacao de chamador
--
-- Causa raiz: SECURITY DEFINER ignora RLS por definicao. Estas funcoes recebem
-- _shop_id do cliente e nunca conferem se quem chama pertence aquela loja, de
-- modo que a verificacao ausente E o unico controle que existiria.
--
-- Correcao: preambulo de autorizacao injetado logo apos o BEGIN de cada corpo,
-- preservando o restante da logica intacta. Ordem: service_role (backend ja
-- autorizado) > membro/dono da loja > negado. coalesce() em auth.role() porque
-- NULL <> 'service_role' avalia NULL e nunca dispara a guarda.
--
-- Corretiva: apenas redefine corpos. Nenhuma tabela, coluna ou linha alterada.

DO $outer$
DECLARE
  r record;
  src text;
  guard text;
  newdef text;
  marker text;
  pos int;
BEGIN
  FOR r IN
    SELECT p.oid, p.proname, pg_get_function_result(p.oid) AS result
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prosecdef
      AND p.proname IN (
        'book_appointment_admin',
        'book_appointment_any_professional_admin',
        'book_appointment_any_professional',
        'request_refund',
        'record_stock_movement'
      )
  LOOP
    src := pg_get_functiondef(r.oid);

    -- ja corrigida? nao mexe (idempotencia)
    IF src ~ 'DZ23 TENANT AUTHZ' THEN
      RAISE NOTICE 'already hardened: %', r.proname;
      CONTINUE;
    END IF;

    -- resposta negativa compativel com a assinatura de cada funcao
    IF r.result LIKE 'TABLE(ok boolean, appointment_id uuid, error text)%' THEN
      guard := 'RETURN QUERY SELECT false, NULL::uuid, ''forbidden''::text; RETURN;';
    ELSIF r.result LIKE 'TABLE(ok boolean, appointment_id uuid, professional_id uuid, error text)%' THEN
      guard := 'RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, ''forbidden''::text; RETURN;';
    ELSE
      -- request_refund (uuid) e record_stock_movement (TABLE sem coluna de erro)
      guard := 'RAISE EXCEPTION ''forbidden: caller is not a member of shop %'', _shop_id USING ERRCODE = ''42501'';';
    END IF;

    guard := E'\n-- DZ23 TENANT AUTHZ (migration 232) --\n'
          || E'IF coalesce(auth.role(), '''') <> ''service_role''\n'
          || E'   AND NOT (auth.uid() IS NOT NULL AND public.is_shop_member(_shop_id, auth.uid())) THEN\n'
          || E'  ' || guard || E'\nEND IF;\n';

    -- injeta apos o primeiro BEGIN do corpo (todas usam DECLARE ... BEGIN)
    marker := substring(src from 'AS \$function\$');
    pos := position('AS $function$' in src) + length('AS $function$');
    pos := pos + coalesce(
             (SELECT p FROM (SELECT position(E'\nbegin\n' in lower(substr(src, pos))) AS p) s WHERE p > 0),
             0);
    IF pos <= length('AS $function$') THEN
      RAISE EXCEPTION 'could not locate BEGIN in %', r.proname;
    END IF;
    pos := pos + length(E'\nbegin\n') - 1;

    newdef := substr(src, 1, pos) || guard || substr(src, pos + 1);
    EXECUTE newdef;
    RAISE NOTICE 'tenant authz added: %', r.proname;
  END LOOP;
END $outer$;
