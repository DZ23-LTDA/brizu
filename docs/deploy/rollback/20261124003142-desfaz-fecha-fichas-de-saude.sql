-- Rollback da 20261124003142 (fichas de saúde fechadas para o navegador).
-- Devolve o GRANT de SELECT, INSERT, UPDATE e DELETE a authenticated nas 19 tabelas (o que tinham: arwd) e
-- restaura as expressões originais das quatro políticas do bucket before-after (is_shop_member).
-- ATENÇÃO: isto REABRE a ficha de saúde de todos os clientes a qualquer membro da loja pela API direta.
-- Só use se uma tela depender disso. Depois, regere a ACL do corte se ela citar (o roteiro cobre só rotinas).
BEGIN;
SET LOCAL lock_timeout = '10s';

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.aesthetic_anamnesis TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.before_after_photos TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.brow_mappings TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.brow_profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.brow_service_records TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.chemical_history TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.client_photos TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.color_formulas TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.hair_profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.lash_mappings TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.lash_profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.lash_service_records TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.nail_extension_records TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.nail_profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.nail_service_records TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.procedure_records TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.protocol_executions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.protocol_templates TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.recommended_returns TO authenticated;

ALTER POLICY "DZ23 before-after member read" ON storage.objects
  USING ((bucket_id = 'before-after'::text) AND is_shop_member(private.storage_shop_id(bucket_id, name), auth.uid()));
ALTER POLICY "DZ23 before-after member insert" ON storage.objects
  WITH CHECK ((bucket_id = 'before-after'::text) AND is_shop_member(private.storage_shop_id(bucket_id, name), auth.uid()));
ALTER POLICY "DZ23 before-after member update" ON storage.objects
  USING ((bucket_id = 'before-after'::text) AND is_shop_member(private.storage_shop_id(bucket_id, name), auth.uid()))
  WITH CHECK ((bucket_id = 'before-after'::text) AND is_shop_member(private.storage_shop_id(bucket_id, name), auth.uid()));
ALTER POLICY "DZ23 before-after member delete" ON storage.objects
  USING ((bucket_id = 'before-after'::text) AND is_shop_member(private.storage_shop_id(bucket_id, name), auth.uid()));

COMMIT;
