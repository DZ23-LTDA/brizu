-- Desfaz 20261124003583 (cancelar pacote sem devolver). Primeiro o app volta, depois este arquivo.
-- Os pacotes cancelados continuam cancelados. Com algum cancelamento gravado, ficam a tabela do rastro e o apagar do motivo com a
-- ficha: a migração pode voltar sem perder quem cancelou.
-- ATENÇÃO: a gerência volta a cancelar pacote pago, direto na tabela e sem rastro.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- troca um trecho da definição em vigor. Trecho ausente ou repetido: a migração para
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
    LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) <> length(_de) THEN
    RAISE EXCEPTION 'trecho não encontrado uma única vez em %: %', _funcao, _de;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END;
$$;

SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid, text, text)',
$de$           'cancelado_em', private.brizu_pacote_cancelado_em(k.id),
$de$, '');

DO $$
DECLARE
  v text := pg_get_functiondef('public.brizu_meus_pacotes()'::regprocedure);
  t text[];
BEGIN
  FOREACH t SLICE 1 IN ARRAY ARRAY[
    ['devolvido_cents bigint, cancelado_em timestamp with time zone)', 'devolvido_cents bigint)'],
    ['         private.brizu_devolvido_do_pacote(cp.id),
         private.brizu_pacote_cancelado_em(cp.id)
', '         private.brizu_devolvido_do_pacote(cp.id)
']]
  LOOP
    IF length(v) - length(replace(v, t[1], '')) <> length(t[1]) THEN RAISE EXCEPTION 'meus pacotes: trecho não achado uma vez: %', t[1]; END IF;
    v := replace(v, t[1], t[2]);
  END LOOP;
  DROP FUNCTION public.brizu_meus_pacotes();
  EXECUTE v;
END $$;
COMMENT ON FUNCTION public.brizu_meus_pacotes() IS
  'Brizu: pacotes do próprio cliente (fichas ligadas ao auth.uid(), em todas as lojas), só com os campos da tela /app/pacotes, com o que já foi devolvido. Sem sessão: 42501. Só leitura.';
REVOKE ALL ON FUNCTION public.brizu_meus_pacotes() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_meus_pacotes() TO authenticated, service_role;

DROP FUNCTION private.brizu_pacote_cancelado_em(uuid);
DROP FUNCTION public.brizu_cancelamentos_dos_pacotes(uuid);
DROP FUNCTION public.brizu_cancelar_pacote(uuid, text);

CREATE POLICY "ClientPkg: gestao cancela" ON public.client_packages
  FOR UPDATE TO authenticated
  USING (public.is_shop_manager(shop_id, auth.uid()))
  WITH CHECK (public.is_shop_manager(shop_id, auth.uid()) AND status = 'canceled');
GRANT UPDATE (status) ON public.client_packages TO authenticated;
GRANT UPDATE ON public.client_packages TO service_role;

DO $desfaz$
BEGIN
  LOCK TABLE private.brizu_cancelamentos_do_pacote IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM private.brizu_cancelamentos_do_pacote) THEN
    RAISE WARNING 'há cancelamento de pacote gravado: private.brizu_cancelamentos_do_pacote e o apagar do motivo ficam';
    RETURN;
  END IF;
  PERFORM pg_temp.trocar('private.brizu_motivo_da_devolucao_some()',
$de$  UPDATE private.brizu_cancelamentos_do_pacote AS x SET motivo = NULL
    FROM public.client_packages AS cp
   WHERE cp.id = x.client_package_id AND cp.client_id = NEW.id AND x.motivo IS NOT NULL;
$de$, '');
  DROP TABLE private.brizu_cancelamentos_do_pacote;
END $desfaz$;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
NOTIFY pgrst, 'reload schema';
COMMIT;
