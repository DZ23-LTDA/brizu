-- Resgate de conta: quem prova a caixa pelo link do e-mail não fica preso no teto que um estranho gastou (item 1.305, R64).
--
-- Antes: cinco pedidos por dia para o mesmo e-mail novo, contados antes de alguém provar a caixa. Quem soubesse o endereço gastava os cinco, e
-- a pessoa não conseguia pedir o próprio resgate.
-- Agora: todo e-mail com código leva também um link assinado, que prova a caixa para quem o abre. O servidor confere o link e diz aqui que a
-- caixa está provada: o pedido entra já confirmado, fora do teto. Nenhuma mensagem sai por ele, e o teto segue valendo para as que saem.
-- O parâmetro novo tem valor padrão: o app anterior continua funcionando até ser trocado.
--
-- Volte com docs/deploy/rollback/20261124003576-desfaz-resgate-com-caixa-provada.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

-- com valor padrão, a de seis parâmetros não pode sobrar: a chamada ficaria ambígua
DROP FUNCTION public.brizu_abrir_pedido_de_resgate(uuid, text, text, text, text, text);
CREATE FUNCTION public.brizu_abrir_pedido_de_resgate(
  _id uuid, _informado text, _estabelecimento text, _email_novo text, _contato text, _codigo_hash text,
  _caixa_provada boolean DEFAULT false)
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
  -- por caixa de e-mail. Por conta informada, não: os pedidos de um estranho calariam a pessoa. Quem abriu o link do e-mail já provou a
  -- caixa, e nenhuma mensagem sai: o teto não vale para essa pessoa (20261124003576)
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('brizu-resgate:' || v_novo, 0));
  IF _caixa_provada IS NOT TRUE
     AND (SELECT count(*) FROM private.brizu_resgates r
          WHERE r.email_novo = v_novo AND r.criado_em > pg_catalog.now() - interval '24 hours') >= 5 THEN
    RETURN false;
  END IF;
  INSERT INTO private.brizu_resgates (id, estado, informado, estabelecimento, email_novo, contato, codigo_hash)
  VALUES (_id, CASE WHEN _caixa_provada THEN 'pedido' ELSE 'a_confirmar' END, v_informado, pg_catalog.btrim(_estabelecimento), v_novo,
          pg_catalog.btrim(_contato), CASE WHEN _caixa_provada THEN NULL ELSE _codigo_hash END);
  RETURN true;
END;
$$;
COMMENT ON FUNCTION public.brizu_abrir_pedido_de_resgate(uuid, text, text, text, text, text, boolean) IS
  'Brizu 3576: abre o pedido público de resgate. Com a caixa provada pelo link do e-mail, entra confirmado e fora do teto. Só o servidor.';
REVOKE ALL ON FUNCTION public.brizu_abrir_pedido_de_resgate(uuid, text, text, text, text, text, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_abrir_pedido_de_resgate(uuid, text, text, text, text, text, boolean) TO service_role;

-- o e-mail do pedido não saiu: ele não pode contar no teto da caixa, senão a pessoa fica sem código, sem link e sem vez
CREATE FUNCTION public.brizu_desistir_do_resgate_sem_envio(_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  DELETE FROM private.brizu_resgates r WHERE r.id = _id AND r.estado = 'a_confirmar';
$$;
COMMENT ON FUNCTION public.brizu_desistir_do_resgate_sem_envio(uuid) IS
  'Brizu 3576: apaga o pedido de resgate cujo código não saiu por e-mail. Só o que ninguém confirmou. Só o servidor.';
REVOKE ALL ON FUNCTION public.brizu_desistir_do_resgate_sem_envio(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_desistir_do_resgate_sem_envio(uuid) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
