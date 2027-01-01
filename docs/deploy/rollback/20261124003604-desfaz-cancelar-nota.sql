-- Rollback da 20261124003604 (cancelar a nota). Volte o app ANTES; o app antigo funciona com o banco novo.
-- ATENÇÃO: quem pediu cada cancelamento, quando, por quê e o que o emissor respondeu se perdem. Copie
-- private.brizu_nota_cancelamentos antes e espere não haver pedido em 'conferindo'. A nota cancelada continua cancelada,
-- e a comanda dela volta a não aceitar outra: essa nova nota sai direto no emissor.
-- Se alguma comanda já fez outra nota depois da cancelada, este arquivo para sem mudar nada: a regra antiga não aceita as duas.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $duas$
BEGIN
  IF EXISTS (SELECT 1 FROM private.brizu_notas n WHERE n.estado <> 'recusada'
              GROUP BY n.comanda_id, n.ambiente HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Há comanda com nota cancelada e outra depois. Nada mudou: volte só o app e deixe o banco como está';
  END IF;
END $duas$;

DROP INDEX private.brizu_notas_uma_viva;
CREATE UNIQUE INDEX brizu_notas_uma_viva ON private.brizu_notas (comanda_id, ambiente) WHERE estado <> 'recusada';
DO $pedir$
DECLARE
  v_antes text := pg_get_functiondef('public.brizu_nota_pedir(uuid, uuid, uuid, text, text)'::regprocedure);
  v_regra constant text := 'ON CONFLICT (comanda_id, ambiente) WHERE estado NOT IN (''recusada'', ''cancelada'') DO NOTHING';
BEGIN
  IF position(v_regra IN v_antes) = 0 THEN
    RAISE EXCEPTION 'public.brizu_nota_pedir() mudou de forma: volte a regra da nota viva à mão';
  END IF;
  EXECUTE replace(v_antes, v_regra, 'ON CONFLICT (comanda_id, ambiente) WHERE estado <> ''recusada'' DO NOTHING');
END $pedir$;

-- a da 20261124003603, como era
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
                                'valor_centavos', n.valor_centavos, 'mudou_em', n.mudou_em, 'id', n.id, 'numero', a.numero,
                                'tem_xml', a.xml IS NOT NULL, 'tem_pdf', a.pdf IS NOT NULL)
        FROM private.brizu_notas n LEFT JOIN private.brizu_nota_arquivos a ON a.nota_id = n.id
       WHERE n.comanda_id = _comanda_id
       ORDER BY n.pedida_em DESC, n.estado <> 'recusada' DESC LIMIT 1))
    FROM public.comandas c, private.brizu_nota_conta(c.id) q
   WHERE c.id = _comanda_id AND c.shop_id = _shop_id AND public.is_shop_staff(_shop_id, _quem);
$$;

DROP FUNCTION public.brizu_cancelamento_avisado(uuid);
DROP FUNCTION public.brizu_cancelamentos_sem_definicao();
DROP FUNCTION public.brizu_cancelamento_resultado(uuid, uuid, text, text, text, integer);
DROP FUNCTION public.brizu_cancelamentos_reservar(integer);
DROP FUNCTION public.brizu_cancelamento_pedir(uuid, uuid, uuid, text, text);
DROP TABLE private.brizu_nota_cancelamentos;

NOTIFY pgrst, 'reload schema';
COMMIT;
