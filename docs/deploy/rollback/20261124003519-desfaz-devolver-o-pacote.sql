-- Desfaz 20261124003519 (devolver o valor de um pacote). Primeiro o app volta, depois este arquivo.
-- As devoluções já feitas continuam no livro e no caixa, e os pacotes delas continuam cancelados. Com alguma gravada, ficam a tabela
-- que liga a devolução ao pacote e o desfazer que devolve o status dele: a migração pode voltar sem perder o que houve.
-- ATENÇÃO: enquanto a migração estiver desfeita, a tela não mostra a devolução de um pacote.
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
$de$           'sessoes_usadas', k.sessions_used,
           'devolvido_centavos', private.brizu_devolvido_do_pacote(k.id),
$de$,
$para$           'sessoes_usadas', k.sessions_used,
$para$);

DO $$
DECLARE
  v text := pg_get_functiondef('public.brizu_meus_pacotes()'::regprocedure);
  t text[];
BEGIN
  FOREACH t SLICE 1 IN ARRAY ARRAY[
    ['loja_fuso text, devolvido_cents bigint)', 'loja_fuso text)'],
    ['         sh.timezone,
         private.brizu_devolvido_do_pacote(cp.id)
', '         sh.timezone
']]
  LOOP
    IF length(v) - length(replace(v, t[1], '')) <> length(t[1]) THEN RAISE EXCEPTION 'meus pacotes: trecho não achado uma vez: %', t[1]; END IF;
    v := replace(v, t[1], t[2]);
  END LOOP;
  DROP FUNCTION public.brizu_meus_pacotes();
  EXECUTE v;
END $$;
COMMENT ON FUNCTION public.brizu_meus_pacotes() IS
  'Brizu: pacotes do próprio cliente (fichas ligadas ao auth.uid(), em todas as lojas), só com os campos da tela /app/pacotes; pacote, serviços e loja da mesma loja da ficha. Sem sessão: 42501. Só leitura.';
REVOKE ALL ON FUNCTION public.brizu_meus_pacotes() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_meus_pacotes() TO authenticated, service_role;

DROP FUNCTION public.brizu_devolver_do_pacote(uuid, integer, text, text, uuid, boolean);
DROP FUNCTION public.brizu_devolucoes_do_pacote(uuid);
DROP FUNCTION private.brizu_horarios_do_pacote(uuid);
DROP FUNCTION private.brizu_conta_do_pacote(uuid);
-- com devolução gravada, desfazer uma delas ainda precisa devolver o status ao pacote, e o motivo ainda precisa sumir com a ficha
DO $desfaz$
BEGIN
  LOCK TABLE private.brizu_devolucoes_do_pacote IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM private.brizu_devolucoes_do_pacote) THEN
    RAISE WARNING 'há devolução de pacote gravada: private.brizu_devolucoes_do_pacote e o desfazer que a usa ficam';
    RETURN;
  END IF;
  PERFORM pg_temp.trocar('private.brizu_motivo_da_devolucao_some()',
$de$  UPDATE private.brizu_devolucoes_de_balcao AS d SET motivo = NULL
    FROM private.brizu_devolucoes_do_pacote AS x
    JOIN public.client_packages AS cp ON cp.id = x.client_package_id
   WHERE x.devolucao_id = d.id AND cp.client_id = NEW.id AND d.motivo IS NOT NULL;
  RETURN NULL;
$de$,
$para$  RETURN NULL;
$para$);
  PERFORM pg_temp.trocar('public.brizu_desfazer_devolucao(uuid)',
$de$   WHERE x.id = d.id;
  UPDATE public.client_packages AS cp
     SET status = (SELECT x.status_antes FROM private.brizu_devolucoes_do_pacote AS x WHERE x.devolucao_id = d.id)
   WHERE cp.id = (SELECT x.client_package_id FROM private.brizu_devolucoes_do_pacote AS x WHERE x.devolucao_id = d.id)
     AND cp.status = 'canceled' AND private.brizu_devolvido_do_pacote(cp.id) = 0;
  RETURN jsonb_build_object('ok', true);
$de$,
$para$   WHERE x.id = d.id;
  RETURN jsonb_build_object('ok', true);
$para$);
  PERFORM pg_temp.trocar('public.brizu_desfazer_devolucao(uuid)',
$de$  PERFORM 1 FROM public.client_packages AS cp
   WHERE cp.id = (SELECT x.client_package_id FROM private.brizu_devolucoes_do_pacote AS x WHERE x.devolucao_id = d.id) FOR UPDATE;
  PERFORM 1 FROM public.comandas AS k WHERE k.id = d.comanda_id FOR NO KEY UPDATE;
$de$,
$para$  PERFORM 1 FROM public.comandas AS k WHERE k.id = d.comanda_id FOR NO KEY UPDATE;
$para$);
  DROP FUNCTION private.brizu_devolvido_do_pacote(uuid);
  DROP TABLE private.brizu_devolucoes_do_pacote;
END $desfaz$;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
NOTIFY pgrst, 'reload schema';
COMMIT;
