-- R64 (auditoria de segurança, itens 10 e 12; CRÍTICO): a API não cria nem apaga estabelecimento direto.
--
-- Antes, "Shops: owner insert" só conferia auth.uid() = owner_id e authenticated tinha INSERT em public.shops. O
-- guarda das colunas de plano (trg_shops_privileged_columns) só roda em UPDATE. Um POST em /rest/v1/shops com
-- plan = 'enterprise', plan_status = 'active' e sem vencimento nascia pago para sempre; com trial_ends_at em 2099, o
-- teste não acabava; e a exigência de e-mail ou telefone confirmado de brizu_criar_empresa não valia.
-- "Shops: owner delete" deixava apagar e recriar para ganhar outro teste, sem passar pela exclusão de conta.
--
-- Quem cria e apaga daqui em diante: brizu_criar_empresa, a reivindicação do pré-cadastro, o cadastro pela plataforma
-- (todas SECURITY DEFINER) e o servidor com a chave de serviço (importação do marketplace e /platform). O app desta
-- versão já importa e desfaz a importação com a chave de serviço: app primeiro ou junto, nunca depois.
--
-- O gatilho é a segunda camada: um GRANT ou uma política devolvidos por engano não reabrem a porta. Ele recusa a
-- gravação inteira, e não uma lista de colunas, para uma coluna de cobrança nova já nascer protegida.
-- Rollback: docs/deploy/rollback/20261124003330-desfaz-estabelecimento-so-pelo-servidor.sql (reabre o furo).
BEGIN;
SET LOCAL lock_timeout = '10s';

REVOKE INSERT, DELETE, TRUNCATE ON TABLE public.shops FROM PUBLIC, anon, authenticated;
DROP POLICY "Shops: owner insert" ON public.shops;
DROP POLICY "Shops: owner delete" ON public.shops;

-- SECURITY INVOKER de propósito: current_user separa a gravação que vem da API (anon ou authenticated) da que roda
-- dentro de uma função do banco, como a dona dela.
CREATE FUNCTION private.brizu_shops_so_pelo_servidor() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path TO ''
AS $$
BEGIN
  IF current_user IN ('anon', 'authenticated') THEN
    RAISE EXCEPTION 'forbidden: estabelecimento só é criado ou apagado pelo servidor'
      USING ERRCODE = '42501';
  END IF;
  RETURN NULL;
END
$$;
COMMENT ON FUNCTION private.brizu_shops_so_pelo_servidor() IS
  'Gatilho de public.shops: a API não insere nem apaga estabelecimento, mesmo com GRANT e política (R64, 20261124003330).';
ALTER FUNCTION private.brizu_shops_so_pelo_servidor() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_shops_so_pelo_servidor() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER shops_00_so_pelo_servidor
  BEFORE INSERT OR DELETE ON public.shops
  FOR EACH STATEMENT EXECUTE FUNCTION private.brizu_shops_so_pelo_servidor();

DO $$
BEGIN
  IF has_any_column_privilege('authenticated', 'public.shops', 'INSERT')
     OR has_any_column_privilege('anon', 'public.shops', 'INSERT')
     OR has_table_privilege('authenticated', 'public.shops', 'DELETE, TRUNCATE')
     OR has_table_privilege('anon', 'public.shops', 'DELETE, TRUNCATE') THEN
    RAISE EXCEPTION 'brizu_shops_so_pelo_servidor: a API ainda insere ou apaga em public.shops';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies
              WHERE schemaname = 'public' AND tablename = 'shops' AND cmd IN ('INSERT', 'DELETE', 'ALL')) THEN
    RAISE EXCEPTION 'brizu_shops_so_pelo_servidor: ainda há política de INSERT ou DELETE em public.shops';
  END IF;
  IF NOT (has_table_privilege('service_role', 'public.shops', 'INSERT')
      AND has_table_privilege('service_role', 'public.shops', 'DELETE')
      AND has_table_privilege('authenticated', 'public.shops', 'SELECT')
      AND has_table_privilege('authenticated', 'public.shops', 'UPDATE')) THEN
    RAISE EXCEPTION 'brizu_shops_so_pelo_servidor: o servidor ou o painel perdeu acesso a public.shops';
  END IF;
END $$;

COMMIT;
