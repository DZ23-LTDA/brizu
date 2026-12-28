-- Desfaz a 20261124003576: o pedido de resgate volta a depender só do código e do teto por e-mail. Volte o aplicativo antes: o novo manda o
-- parâmetro que sai daqui. Nenhum pedido muda. Antes da volta da 20261124003538.
BEGIN;

SET LOCAL lock_timeout = '10s';

DROP FUNCTION public.brizu_desistir_do_resgate_sem_envio(uuid);
DROP FUNCTION public.brizu_abrir_pedido_de_resgate(uuid, text, text, text, text, text, boolean);
CREATE FUNCTION public.brizu_abrir_pedido_de_resgate(
  _id uuid, _informado text, _estabelecimento text, _email_novo text, _contato text, _codigo_hash text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_informado constant text := pg_catalog.lower(pg_catalog.btrim(_informado));
  v_novo constant text := pg_catalog.lower(pg_catalog.btrim(_email_novo));
BEGIN
  IF _id IS NULL OR coalesce(_codigo_hash, '') = '' OR coalesce(pg_catalog.length(v_informado), 0) NOT BETWEEN 5 AND 254
     OR coalesce(pg_catalog.length(pg_catalog.btrim(_estabelecimento)), 0) NOT BETWEEN 2 AND 120
     OR coalesce(pg_catalog.length(pg_catalog.btrim(_contato)), 0) NOT BETWEEN 8 AND 30
     OR v_novo IS NULL OR v_novo !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' OR v_novo ~ '@dz23\.local$'
     OR pg_catalog.length(v_novo) > 254 THEN
    RAISE EXCEPTION 'pedido inválido' USING ERRCODE = '22023';
  END IF;
  -- por caixa de e-mail. Por conta informada, não: os pedidos de um estranho calariam a pessoa
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('brizu-resgate:' || v_novo, 0));
  IF (SELECT count(*) FROM private.brizu_resgates r
          WHERE r.email_novo = v_novo AND r.criado_em > pg_catalog.now() - interval '24 hours') >= 5 THEN
    RETURN false;
  END IF;
  INSERT INTO private.brizu_resgates (id, informado, estabelecimento, email_novo, contato, codigo_hash)
  VALUES (_id, v_informado, pg_catalog.btrim(_estabelecimento), v_novo, pg_catalog.btrim(_contato), _codigo_hash);
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.brizu_abrir_pedido_de_resgate(uuid, text, text, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_abrir_pedido_de_resgate(uuid, text, text, text, text, text) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
