-- Rollback da 20261124003330 (a API não cria nem apaga estabelecimento direto).
-- ATENÇÃO: REABRE o furo crítico do R64: qualquer conta logada volta a criar, pela API, um estabelecimento com plano
-- pago ou teste sem fim. Só em emergência e por pouco tempo. O app novo não depende disto: voltar o app NÃO exige
-- rodar este SQL, salvo a importação do marketplace na versão anterior, que gravava com a sessão do administrador.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP TRIGGER shops_00_so_pelo_servidor ON public.shops;
DROP FUNCTION private.brizu_shops_so_pelo_servidor();

GRANT INSERT, DELETE ON TABLE public.shops TO authenticated;
CREATE POLICY "Shops: owner delete" ON public.shops FOR DELETE TO authenticated USING ((( SELECT auth.uid() AS uid) = owner_id));
CREATE POLICY "Shops: owner insert" ON public.shops FOR INSERT TO authenticated WITH CHECK ((( SELECT auth.uid() AS uid) = owner_id));

COMMIT;
