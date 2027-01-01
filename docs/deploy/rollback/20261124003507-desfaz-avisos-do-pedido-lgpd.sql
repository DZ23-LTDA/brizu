-- Rollback da 20261124003507 (avisos de prazo dos Pedidos LGPD). Volte o app ANTES: o novo chama as duas rotinas que saem daqui.
-- Os pedidos ficam como estão. Perde-se só o registro do que já foi avisado: ao reaplicar, o aviso do momento sai de novo.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- a lista da plataforma volta ao que era, trocando só o trecho
DO $$
DECLARE
  v_def text := pg_get_functiondef('public.lgpd_listar_pedidos_plataforma(uuid)'::regprocedure);
  v_de constant text := $n$'vencido', pg_catalog.now() >= x.prazo_em,
               'ultimo_aviso_em', (SELECT pg_catalog.max(a.entregue_em) FROM private.lgpd_avisos_de_prazo AS a WHERE a.pedido_id = x.id))$n$;
BEGIN
  IF (length(v_def) - length(replace(v_def, v_de, ''))) / length(v_de) <> 1 THEN
    RAISE EXCEPTION '20261124003507: lgpd_listar_pedidos_plataforma não é a esperada';
  END IF;
  EXECUTE replace(v_def, v_de, '''vencido'', pg_catalog.now() >= x.prazo_em)');
END
$$;

DROP FUNCTION public.lgpd_aviso_entregue(uuid, uuid, text[]);
DROP FUNCTION public.lgpd_reservar_aviso_de_prazo();
DROP FUNCTION private.lgpd_hora_de_avisar(text, timestamptz);
DROP TABLE private.lgpd_avisos_de_prazo;

COMMIT;
