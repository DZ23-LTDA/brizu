-- Fichas e dados de saúde do protótipo: a API direta deixa de ser porta (levantamento M10, 24/12).
--
-- 19 tabelas de ficha e de saúde (anamnese, alergias, histórico químico, fotos antes e depois, mapas
-- de cílios e sobrancelhas, unhas, fórmulas de cor, protocolos) tinham GRANT de SELECT, INSERT, UPDATE e
-- DELETE para `authenticated` e políticas RLS "members" por is_shop_member, que inclui o PROFISSIONAL e a
-- RECEPÇÃO. Pela API direta (PostgREST), qualquer membro da loja lia e gravava a ficha de saúde de TODOS os
-- clientes da loja. É dado sensível (LGPD, art. 11). Nenhuma tela nem função do servidor usa essas tabelas
-- (em src só types.ts e a exportação LGPD, que roda como service_role). O bucket privado `before-after`
-- tinha a mesma regra nas quatro políticas de storage.objects.
--
-- Esta migração só FECHA A PORTA, sem apagar nada:
--   1. REVOKE ALL das 19 tabelas de PUBLIC, anon e authenticated (o service_role e o dono ficam: a
--      exportação, a anonimização e o descarte da LGPD seguem como antes);
--   2. as quatro políticas do bucket before-after passam a USING/WITH CHECK (false) (ALTER POLICY, sem DROP):
--      ninguém, pela API do navegador, lê, grava, troca ou apaga arquivo dele; o servidor (service_role) segue.
-- As telas de ficha virão depois, por RPC com regra de papel própria (outra sessão), e devolverão o que
-- precisarem num GRANT ou numa função, com o chamador registrado.
--
-- Fora, de propósito: client_consents (escrita só por RPC, migração 2800, e tem uso).
-- Desfazer: docs/deploy/rollback/20261124003142-desfaz-fecha-fichas-de-saude.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

REVOKE ALL ON TABLE public.aesthetic_anamnesis FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.before_after_photos FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.brow_mappings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.brow_profiles FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.brow_service_records FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.chemical_history FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.client_photos FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.color_formulas FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.hair_profiles FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.lash_mappings FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.lash_profiles FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.lash_service_records FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.nail_extension_records FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.nail_profiles FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.nail_service_records FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.procedure_records FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.protocol_executions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.protocol_templates FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.recommended_returns FROM PUBLIC, anon, authenticated;

ALTER POLICY "DZ23 before-after member read" ON storage.objects USING (false);
ALTER POLICY "DZ23 before-after member insert" ON storage.objects WITH CHECK (false);
ALTER POLICY "DZ23 before-after member update" ON storage.objects USING (false) WITH CHECK (false);
ALTER POLICY "DZ23 before-after member delete" ON storage.objects USING (false);

-- Falha fechada: a transação volta inteira se sobrar acesso do navegador ou se o servidor perder o seu.
DO $prova$
DECLARE
  _t text;
  _ainda text := '';
  _tabelas text[] := ARRAY[
         'aesthetic_anamnesis',
         'before_after_photos',
         'brow_mappings',
         'brow_profiles',
         'brow_service_records',
         'chemical_history',
         'client_photos',
         'color_formulas',
         'hair_profiles',
         'lash_mappings',
         'lash_profiles',
         'lash_service_records',
         'nail_extension_records',
         'nail_profiles',
         'nail_service_records',
         'procedure_records',
         'protocol_executions',
         'protocol_templates',
         'recommended_returns'];
BEGIN
  FOREACH _t IN ARRAY _tabelas LOOP
    IF to_regclass('public.' || _t) IS NULL THEN
      RAISE EXCEPTION 'tabela public.% não existe', _t;
    END IF;
    IF has_any_column_privilege('authenticated', 'public.' || _t, 'SELECT, INSERT, UPDATE, REFERENCES')
       OR has_table_privilege('authenticated', 'public.' || _t, 'DELETE, TRUNCATE, TRIGGER')
       OR has_any_column_privilege('anon', 'public.' || _t, 'SELECT, INSERT, UPDATE, REFERENCES')
       OR has_table_privilege('anon', 'public.' || _t, 'DELETE, TRUNCATE, TRIGGER') THEN
      _ainda := _ainda || ' ' || _t;
    END IF;
    IF NOT (has_table_privilege('service_role', 'public.' || _t, 'SELECT') AND has_table_privilege('service_role', 'public.' || _t, 'INSERT') AND has_table_privilege('service_role', 'public.' || _t, 'UPDATE') AND has_table_privilege('service_role', 'public.' || _t, 'DELETE')) THEN
      RAISE EXCEPTION 'o service_role perdeu acesso a public.%', _t;
    END IF;
  END LOOP;
  IF _ainda <> '' THEN
    RAISE EXCEPTION 'tabelas ainda abertas ao navegador:%', _ainda;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_policy p
     WHERE p.polrelid = 'storage.objects'::regclass
       AND p.polname LIKE 'DZ23 before-after member %'
       AND (coalesce(pg_get_expr(p.polqual, p.polrelid), 'false') <> 'false'
            OR coalesce(pg_get_expr(p.polwithcheck, p.polrelid), 'false') <> 'false')) THEN
    RAISE EXCEPTION 'política do bucket before-after ainda abre acesso';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_policy p
     WHERE p.polrelid = 'storage.objects'::regclass
       AND p.polname NOT LIKE 'DZ23 before-after member %'
       AND (coalesce(pg_get_expr(p.polqual, p.polrelid), '') LIKE '%before-after%'
            OR coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') LIKE '%before-after%')) THEN
    RAISE EXCEPTION 'há outra política em storage.objects que cita o bucket before-after; revise antes de aplicar';
  END IF;
  IF EXISTS (SELECT 1 FROM storage.buckets b WHERE b.id = 'before-after' AND b.public) THEN
    RAISE EXCEPTION 'o bucket before-after está público; torne-o privado antes de aplicar';
  END IF;
  IF (SELECT count(*) FROM pg_policy p WHERE p.polrelid = 'storage.objects'::regclass
        AND p.polname LIKE 'DZ23 before-after member %') <> 4 THEN
    RAISE EXCEPTION 'esperadas 4 políticas do bucket before-after';
  END IF;
END $prova$;

COMMIT;
