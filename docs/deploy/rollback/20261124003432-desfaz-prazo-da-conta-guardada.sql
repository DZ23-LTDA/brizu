-- Rollback da 20261124003432 (prazo do que a 20261124003378 guarda). Rode antes do rollback da 3378, que apaga as duas tabelas:
-- com elas na lista e sem existir, o descarte de hora em hora acusaria falha. Só tira as duas linhas da lista.
BEGIN;

DO $$
DECLARE
  v_def text := pg_get_functiondef('private.brizu_descartar_vencidos(integer)'::regprocedure);
  v_de constant text := $n$
      ('private.brizu_conta_guardada', 'guardada_em < pg_catalog.now() - interval ''12 months'''),
      ('private.brizu_email_a_confirmar', 'expira_em < pg_catalog.now() - interval ''1 hour'''),$n$;
BEGIN
  IF (length(v_def) - length(replace(v_def, v_de, ''))) / length(v_de) <> 1 THEN
    RAISE EXCEPTION 'reversão da 20261124003432: a lista de prazos não é a esperada';
  END IF;
  EXECUTE replace(v_def, v_de, '');
END $$;

COMMIT;
