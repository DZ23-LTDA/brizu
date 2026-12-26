-- Rollback da 20261124003434 (aviso de entrada por aparelho novo). Ninguém mais é avisado de entrada nova; a fila da 003433 continua
-- com os avisos de exportação. Volte o app ANTES: ele chama as duas funções que saem (a falha não atrapalha a entrada).
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP TRIGGER zz_brizu_entrada_nova ON auth.sessions;
DROP FUNCTION private.brizu_entrada_nova();
DROP FUNCTION public.brizu_reconhecer_aparelho(text);
DROP FUNCTION public.brizu_sessao_da_conferencia(uuid);
DROP TABLE private.brizu_aparelhos;
DELETE FROM private.brizu_avisos_por_email WHERE tipo = 'conta.entrada_nova' AND estado = 'pendente';

DO $$
DECLARE
  v_def text := pg_get_functiondef('private.brizu_descartar_vencidos(integer)'::regprocedure);
  v_de constant text := $n$
      ('private.brizu_aparelhos', 'visto_em < pg_catalog.now() - interval ''12 months'''),$n$;
BEGIN
  IF (length(v_def) - length(replace(v_def, v_de, ''))) / length(v_de) <> 1 THEN
    RAISE EXCEPTION 'reversão da 20261124003434: a lista de prazos não é a esperada';
  END IF;
  EXECUTE replace(v_def, v_de, '');
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
