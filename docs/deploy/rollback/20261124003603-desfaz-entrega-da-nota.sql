-- Rollback da 20261124003603 (a entrega da nota). Volte o app ANTES.
-- ATENÇÃO: o registro de quem baixou cada nota e o número lido do XML se perdem. O XML e o PDF ficam, e o número continua
-- dentro do XML. Se o registro for preciso (pedido de titular ou apuração), copie private.brizu_nota_downloads antes.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $descarte$
DECLARE
  v_antes text := pg_get_functiondef('private.brizu_descartar_vencidos(integer)'::regprocedure);
  v_linha constant text :=
    E'\n      (''private.brizu_nota_downloads'', ''baixada_em < pg_catalog.now() - interval ''''12 months''''''),';
BEGIN
  IF position(v_linha IN v_antes) = 0 THEN
    RAISE EXCEPTION 'private.brizu_descartar_vencidos() mudou de forma: tire private.brizu_nota_downloads à mão';
  END IF;
  EXECUTE replace(v_antes, v_linha, '');
END $descarte$;

DROP FUNCTION public.brizu_nota_baixar(uuid, text);
DROP FUNCTION public.brizu_minhas_notas(boolean);
DROP FUNCTION private.brizu_notas_do_titular(uuid);
DROP TABLE private.brizu_nota_downloads;

-- as duas da 20261124003601, como eram
DROP FUNCTION public.brizu_nota_guardar(uuid, text, text, text);
CREATE FUNCTION public.brizu_nota_guardar(_id uuid, _xml text, _pdf_base64 text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $$
  UPDATE private.brizu_nota_arquivos a
     SET xml = coalesce(a.xml, _xml), pdf = coalesce(a.pdf, decode(_pdf_base64, 'base64'))
   WHERE a.nota_id = _id;
$$;
REVOKE ALL ON FUNCTION public.brizu_nota_guardar(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_nota_guardar(uuid, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.brizu_nota_ver(_shop_id uuid, _comanda_id uuid, _quem uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT jsonb_build_object(
    'usa_emissor', EXISTS (SELECT 1 FROM private.brizu_emissor_da_loja e WHERE e.shop_id = _shop_id),
    'recusa', q.recusa, 'valor_centavos', q.valor_centavos,
    'nota', (
      SELECT jsonb_build_object('estado', n.estado, 'motivo', n.motivo, 'detalhe', n.detalhe, 'de_teste', n.ambiente <> 'producao',
                                'valor_centavos', n.valor_centavos, 'mudou_em', n.mudou_em)
        FROM private.brizu_notas n WHERE n.comanda_id = _comanda_id
       ORDER BY n.pedida_em DESC, n.estado <> 'recusada' DESC LIMIT 1))
    FROM public.comandas c, private.brizu_nota_conta(c.id) q
   WHERE c.id = _comanda_id AND c.shop_id = _shop_id AND public.is_shop_staff(_shop_id, _quem);
$$;

ALTER TABLE private.brizu_nota_arquivos DROP COLUMN numero;

NOTIFY pgrst, 'reload schema';
COMMIT;
