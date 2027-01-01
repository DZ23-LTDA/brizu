-- R094 (fatia 1): o Storage também recusa o token de uma sessão apagada.
--
-- A 20261124002830 (R18) barrou o token de sessão apagada no PostgREST (gancho
-- pre-request) e nas funções logadas do servidor, mas o storage-api não passa
-- pelo gancho: com o token antigo ainda dava para ler, enviar e assinar arquivos
-- até o JWT expirar (600 s em produção). O storage-api aplica o papel e os claims
-- do token (request.jwt.claims) antes de consultar storage.objects e
-- storage.buckets, então uma política RESTRICTIVE para authenticated com
-- public.brizu_sessao_viva() entra em AND com todas as políticas que já existem,
-- sem reescrever nenhuma:
--   sessão viva, token sem session_id (só forjável com o segredo do JWT):
--     passa, e as outras políticas decidem como antes;
--   sessão apagada, vencida ou de outra pessoa: nenhuma linha, nenhuma escrita.
-- anon e service_role ficam de fora (a política é só TO authenticated; o
-- service_role ignora RLS e o servidor segue gravando).
-- Custo: a mesma consulta por chave primária em auth.sessions da 2830, por
-- operação de arquivo logada.
--
-- Sem permissão para criar política nas tabelas do Storage, a migração avisa e
-- segue: o pré-voo (passo 32) mostra se as duas políticas existem.
-- Rollback: docs/deploy/rollback/20261124003080-desfaz-storage-barra-sessao.sql.

BEGIN;

DO $politicas$
BEGIN
  IF to_regclass('storage.objects') IS NULL OR to_regclass('storage.buckets') IS NULL THEN
    RAISE WARNING 'brizu: Storage ausente; nada a fazer (roteiro de deploy, 1.28)';
    RETURN;
  END IF;

  DROP POLICY IF EXISTS "Sessão encerrada não usa arquivos" ON storage.objects;
  CREATE POLICY "Sessão encerrada não usa arquivos"
    ON storage.objects AS RESTRICTIVE
    FOR ALL TO authenticated
    USING (public.brizu_sessao_viva())
    WITH CHECK (public.brizu_sessao_viva());

  DROP POLICY IF EXISTS "Sessão encerrada não vê os buckets" ON storage.buckets;
  CREATE POLICY "Sessão encerrada não vê os buckets"
    ON storage.buckets AS RESTRICTIVE
    FOR ALL TO authenticated
    USING (public.brizu_sessao_viva())
    WITH CHECK (public.brizu_sessao_viva());
EXCEPTION WHEN insufficient_privilege THEN
  RAISE WARNING 'brizu: sem permissão para criar política no Storage; o token de sessão apagada continua valendo nos arquivos até expirar (roteiro de deploy, 1.28)';
END
$politicas$;

COMMIT;
