-- Rollback da 20261124002480 (LGPD: exportação dos dados do titular).
-- Rodar como postgres (dono canônico), para o grantor dos GRANTs voltar a ser
-- postgres; o bloco abaixo recusa outro papel.
-- Desfaz:
--   * apaga public.exportar_dados_do_titular(uuid, text, text);
--   * devolve a escrita em public.platform_audit_log exatamente como estava antes
--     da 2480. ACL conferida no banco local na ponta antes da migração:
--       {postgres=arwdDxtm/postgres,service_role=arwd/postgres,authenticated=arwd/postgres}
--     (letras: a=INSERT r=SELECT w=UPDATE d=DELETE D=TRUNCATE; só o dono tinha D)
--     O REVOKE da 2480 tirou INSERT/UPDATE/DELETE de authenticated; o TRUNCATE
--     que ele também cita não estava concedido a authenticated nem a anon (anon
--     não tinha nada), então só volta INSERT/UPDATE/DELETE.
--     Por que devolver não reabre o log: a tabela tem RLS ligado e a única
--     política é de SELECT (super_admin); sem política de INSERT/UPDATE/DELETE,
--     authenticated não escreve mesmo com o GRANT. O REVOKE da 2480 era camada a
--     mais (defesa em profundidade); o rollback volta ao estado anterior, que já
--     era fechado pelo RLS. O bloco de checagem confere isso antes de mexer.
-- O que NÃO volta: as linhas de platform_audit_log gravadas pelos pedidos de
-- exportação (action 'lgpd.exportacao_dados') ficam, como registro de auditoria.
-- App junto: tirar o cartão "Baixar meus dados" ANTES (ou junto) deste SQL;
-- sem a função, o pedido falha com erro tratado na tela (estado "erro").
BEGIN;

-- checagens antes de qualquer mudança: papel certo, e o RLS ainda fecha a
-- tabela (RLS ligado e nenhuma política de INSERT/UPDATE/DELETE/ALL)
DO $$
BEGIN
  IF current_user <> 'postgres' THEN
    RAISE EXCEPTION 'rollback 2480: rode como postgres (agora: %)', current_user;
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_catalog.pg_class
           WHERE oid = 'public.platform_audit_log'::regclass) THEN
    RAISE EXCEPTION 'rollback 2480: platform_audit_log está sem RLS; não devolvo a escrita a authenticated';
  END IF;
  IF (SELECT rolbypassrls FROM pg_catalog.pg_roles WHERE rolname = 'authenticated') THEN
    RAISE EXCEPTION 'rollback 2480: authenticated tem BYPASSRLS; não devolvo a escrita';
  END IF;
  -- regra conservadora: QUALQUER política de escrita, para qualquer papel
  -- (inclusive papéis que authenticated herde), bloqueia o rollback
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_policies
              WHERE schemaname = 'public' AND tablename = 'platform_audit_log'
                AND cmd IN ('INSERT', 'UPDATE', 'DELETE', 'ALL')) THEN
    RAISE EXCEPTION 'rollback 2480: há política de escrita em platform_audit_log; não devolvo a escrita a authenticated';
  END IF;
END
$$;

DROP FUNCTION IF EXISTS public.exportar_dados_do_titular(uuid, text, text);

GRANT INSERT, UPDATE, DELETE ON TABLE public.platform_audit_log TO authenticated;

-- falha alto se sobrou alguma versão da função (assinatura diferente da esperada)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_proc
              WHERE proname = 'exportar_dados_do_titular'
                AND pronamespace = 'public'::regnamespace) THEN
    RAISE EXCEPTION 'rollback 2480: ainda existe public.exportar_dados_do_titular com outra assinatura';
  END IF;
END
$$;

COMMIT;
