-- Rollback da 20261124003607 (a chave na nota). Volte o app ANTES. Desfaça esta antes da 20261124003606, 003605, 003604 e 003601.
-- As chaves guardadas nas notas se perdem. O arquivo para, sem mudar nada, se alguma nota em aberto não tem a mesma chave que o
-- estabelecimento usa hoje, mesmo com o mesmo CNPJ: a de outra conta não a atende, e repetir o pedido com ela faria outra nota.
-- Espere a nota terminar, ou cadastre e teste de novo uma chave da conta dela.
-- Desfeita, volta o defeito de antes: trocar de CNPJ ou remover a chave com nota em aberto a deixa sem conferência.
-- Regere a ACL do corte depois.
BEGIN;
SET LOCAL lock_timeout = '10s';

LOCK TABLE private.brizu_emissor_da_loja, private.brizu_notas IN ACCESS EXCLUSIVE MODE;
DO $abertas$
DECLARE
  v_abertas bigint;
BEGIN
  SELECT count(*) INTO v_abertas FROM private.brizu_notas n
   WHERE private.brizu_nota_em_aberto(n.id)
     AND NOT EXISTS (SELECT 1 FROM private.brizu_emissor_da_loja e
                      WHERE e.shop_id = n.shop_id AND e.emissor = n.emissor AND e.ambiente = n.ambiente
                        AND e.cnpj_conferido = n.cnpj_prestador AND e.chave_cifrada = n.chave_cifrada);
  IF v_abertas > 0 THEN
    RAISE EXCEPTION 'Há % nota(s) em aberto que a chave de hoje não atende. Nada mudou', v_abertas;
  END IF;
END $abertas$;

CREATE OR REPLACE FUNCTION public.brizu_notas_reservar(_limite integer)
RETURNS TABLE(id uuid, reserva uuid, shop_id uuid, estado text, emissor text, ambiente text, chave_cifrada text,
              valor_centavos integer, descricao text, dia_do_servico date, cpf_ou_cnpj text, nome_na_nota text, id_no_emissor uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
#variable_conflict use_column
BEGIN
  -- a configuração foi corrigida e testada depois que a nota parou: volta sozinha
  UPDATE private.brizu_notas n
     SET estado = 'na_fila', motivo = NULL, detalhe = NULL, proxima_em = now(), tentativas = 0, primeira_em = NULL, mudou_em = now()
    FROM private.brizu_emissor_da_loja e
   WHERE n.estado = 'falta_configurar' AND e.shop_id = n.shop_id AND e.testada_em > n.mudou_em
     AND e.motivo IS NULL AND e.emissor = n.emissor AND e.ambiente = n.ambiente
     AND e.cnpj_conferido = n.cnpj_prestador AND e.cnpj_conferido = private.brizu_cnpj_da_loja(n.shop_id);
  -- a chave saiu, está com problema ou é de outro CNPJ: a nota que ainda não foi enviada para aqui
  UPDATE private.brizu_notas n
     SET estado = 'falta_configurar', motivo = 'emissor_mudou', mudou_em = now()
   WHERE n.estado = 'na_fila' AND NOT EXISTS (
     SELECT 1 FROM private.brizu_emissor_pronto(n.shop_id) e
      WHERE e.emissor = n.emissor AND e.ambiente = n.ambiente AND e.cnpj_conferido = n.cnpj_prestador);
  -- a comanda mudou depois do pedido (devolução, valor, código): a nota que o emissor ainda não conhece não sai. Devolver
  -- daqui em diante é igual a devolver com a nota já emitida
  UPDATE private.brizu_notas n
     SET estado = 'recusada', motivo = 'comanda_mudou', mudou_em = now()
   WHERE n.estado = 'na_fila' AND n.proxima_em <= now() AND n.id_no_emissor IS NULL
     AND NOT private.brizu_nota_ainda_vale(n.comanda_id, n.valor_centavos);

  RETURN QUERY
  WITH vez AS (
    SELECT n.id FROM private.brizu_notas n
      JOIN private.brizu_emissor_da_loja e ON e.shop_id = n.shop_id AND e.emissor = n.emissor AND e.ambiente = n.ambiente
                                          AND e.cnpj_conferido = n.cnpj_prestador
      JOIN public.shops s ON s.id = n.shop_id
     WHERE n.estado IN ('na_fila', 'enviando', 'conferindo') AND n.proxima_em <= now()
       AND (n.reservada_ate IS NULL OR n.reservada_ate < now())
       -- suspensa não emite, mas o que já saiu continua sendo conferido
       AND (n.estado <> 'na_fila' OR s.suspensa_em IS NULL)
       AND (n.estado <> 'na_fila' OR n.id_no_emissor IS NOT NULL OR NOT private.brizu_falta_parceiro(n.shop_id))
       -- outra vez, no mesmo comando que reserva: a devolução confirmada depois do UPDATE de cima também segura a nota
       AND (n.estado <> 'na_fila' OR n.id_no_emissor IS NOT NULL
            OR private.brizu_nota_ainda_vale(n.comanda_id, n.valor_centavos))
     ORDER BY n.proxima_em, n.id
     LIMIT least(greatest(coalesce(_limite, 0), 0), 20)
       FOR UPDATE OF n SKIP LOCKED
  ), minha AS (
    UPDATE private.brizu_notas n
       SET reserva = gen_random_uuid(), reservada_ate = now() + interval '5 minutes', tentativas = n.tentativas + 1,
           primeira_em = coalesce(n.primeira_em, now()),
           -- achada em "enviando": o servidor caiu no meio, e ninguém sabe se o pedido chegou
           estado = CASE WHEN n.estado = 'na_fila' THEN 'enviando' ELSE 'conferindo' END
      FROM vez WHERE n.id = vez.id
    RETURNING n.*
  )
  SELECT m.id, m.reserva, m.shop_id, m.estado, m.emissor, m.ambiente, e.chave_cifrada, m.valor_centavos, m.descricao,
         m.dia_do_servico, m.cpf_ou_cnpj, m.nome_na_nota, m.id_no_emissor
    FROM minha m JOIN private.brizu_emissor_da_loja e ON e.shop_id = m.shop_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.brizu_notas_a_baixar(_limite integer)
RETURNS TABLE(id uuid, shop_id uuid, emissor text, ambiente text, chave_cifrada text, id_no_emissor uuid, falta_xml boolean, falta_pdf boolean)
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $$
  WITH vez AS (
    SELECT a.nota_id FROM private.brizu_nota_arquivos a
      JOIN private.brizu_notas n ON n.id = a.nota_id
      JOIN private.brizu_emissor_da_loja e ON e.shop_id = n.shop_id AND e.emissor = n.emissor AND e.ambiente = n.ambiente
                                          AND e.cnpj_conferido = n.cnpj_prestador
     WHERE (a.xml IS NULL OR a.pdf IS NULL) AND a.proxima_em <= now()
     ORDER BY a.proxima_em
     LIMIT least(greatest(coalesce(_limite, 0), 0), 20)
       FOR UPDATE OF a SKIP LOCKED
  ), minha AS (
    UPDATE private.brizu_nota_arquivos a
       SET tentativas = a.tentativas + 1,
           proxima_em = now() + CASE WHEN a.tentativas < 5 THEN interval '10 minutes' ELSE interval '6 hours' END
      FROM vez WHERE a.nota_id = vez.nota_id
    RETURNING a.nota_id, a.xml IS NULL AS falta_xml, a.pdf IS NULL AS falta_pdf
  )
  SELECT n.id, n.shop_id, n.emissor, n.ambiente, e.chave_cifrada, n.id_no_emissor, m.falta_xml, m.falta_pdf
    FROM minha m
    JOIN private.brizu_notas n ON n.id = m.nota_id
    JOIN private.brizu_emissor_da_loja e ON e.shop_id = n.shop_id;
$$;

CREATE OR REPLACE FUNCTION public.brizu_cancelamentos_reservar(_limite integer)
RETURNS TABLE(id uuid, reserva uuid, shop_id uuid, emissor text, ambiente text, chave_cifrada text, id_no_emissor uuid,
              razao text, explicacao text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  WITH vez AS (
    SELECT c.id FROM private.brizu_nota_cancelamentos c
      JOIN private.brizu_notas n ON n.id = c.nota_id
      JOIN private.brizu_emissor_da_loja e ON e.shop_id = n.shop_id AND e.emissor = n.emissor AND e.ambiente = n.ambiente
                                          AND e.cnpj_conferido = n.cnpj_prestador
     WHERE c.estado IN ('pedido', 'conferindo') AND c.proxima_em <= now() AND c.ate > now()
       AND (c.reservada_ate IS NULL OR c.reservada_ate < now())
     ORDER BY c.proxima_em, c.id
     LIMIT least(greatest(coalesce(_limite, 0), 0), 20)
       FOR UPDATE OF c SKIP LOCKED
  ), minha AS (
    UPDATE private.brizu_nota_cancelamentos c
       -- daqui em diante o servidor pode cair no meio, e ninguém saberia se o pedido chegou
       SET estado = 'conferindo', reserva = gen_random_uuid(), reservada_ate = now() + interval '5 minutes',
           tentativas = c.tentativas + 1,
           mudou_em = CASE WHEN c.estado = 'pedido' THEN now() ELSE c.mudou_em END
      FROM vez WHERE c.id = vez.id
    RETURNING c.*
  )
  SELECT m.id, m.reserva, m.shop_id, n.emissor, n.ambiente, e.chave_cifrada, n.id_no_emissor, m.razao, m.explicacao
    FROM minha m
    JOIN private.brizu_notas n ON n.id = m.nota_id
    JOIN private.brizu_emissor_da_loja e ON e.shop_id = m.shop_id AND e.emissor = n.emissor AND e.ambiente = n.ambiente
                                        AND e.cnpj_conferido = n.cnpj_prestador;
END;
$$;

DO $cancelar$
DECLARE
  v_antes text := pg_get_functiondef('public.brizu_cancelamento_pedir(uuid, uuid, uuid, text, text)'::regprocedure);
  v_regra constant text := E'  UPDATE private.brizu_notas x SET chave_cifrada = e.chave_cifrada\n'
    || E'    FROM private.brizu_emissor_pronto(_shop_id) e\n'
    || E'   WHERE x.id = n.id AND x.chave_cifrada IS NULL\n'
    || E'     AND e.emissor = n.emissor AND e.ambiente = n.ambiente\n'
    || E'     AND CASE WHEN n.conta_no_emissor IS NULL THEN e.conta_no_emissor IS NULL AND e.cnpj_conferido = n.cnpj_prestador\n'
    || E'              ELSE e.conta_no_emissor = n.conta_no_emissor END;\n'
    || E'  IF NOT FOUND AND n.chave_cifrada IS NULL THEN\n';
BEGIN
  IF position(v_regra IN v_antes) = 0 THEN
    RAISE EXCEPTION 'public.brizu_cancelamento_pedir() mudou de forma: volte a conferência da chave à mão';
  END IF;
  EXECUTE replace(v_antes, v_regra, E'  IF NOT EXISTS (SELECT 1 FROM private.brizu_emissor_pronto(_shop_id) e\n'
    || E'                  WHERE e.emissor = n.emissor AND e.ambiente = n.ambiente AND e.cnpj_conferido = n.cnpj_prestador) THEN\n');
END $cancelar$;

CREATE OR REPLACE FUNCTION public.brizu_notas_presas()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $$
  WITH agora AS (
    UPDATE private.brizu_notas n SET avisar_em = now() + interval '1 hour'
     WHERE n.estado = 'conferindo' AND n.primeira_em < now() - interval '24 hours' AND n.avisada_em IS NULL
       AND (n.avisar_em IS NULL OR n.avisar_em <= now())
    RETURNING n.shop_id
  )
  SELECT jsonb_build_object(
    'quantas', (SELECT count(*) FROM private.brizu_notas n
                 WHERE n.estado = 'conferindo' AND n.primeira_em < now() - interval '24 hours'),
    'avisar', coalesce((SELECT jsonb_agg(DISTINCT a.shop_id) FROM agora a), '[]'::jsonb));
$$;

DROP FUNCTION private.brizu_nota_em_aberto(uuid);
DROP FUNCTION public.brizu_emissor_testado(uuid, uuid, uuid, text, text, text, uuid);
CREATE FUNCTION public.brizu_emissor_testado(
  _shop_id uuid, _quem uuid, _versao uuid, _motivo text, _cnpj text, _codigo text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  UPDATE private.brizu_emissor_da_loja e
     SET testada_em = now(), motivo = _motivo,
         cnpj_conferido = CASE WHEN _motivo IS NULL THEN _cnpj END,
         codigo_no_emissor = CASE WHEN _motivo IS NULL THEN _codigo END
   WHERE e.shop_id = _shop_id AND e.versao = _versao AND public.is_shop_owner(_shop_id, _quem);
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.brizu_emissor_testado(uuid, uuid, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_emissor_testado(uuid, uuid, uuid, text, text, text) TO service_role;

ALTER TABLE private.brizu_notas DROP COLUMN chave_cifrada, DROP COLUMN conta_no_emissor;
ALTER TABLE private.brizu_emissor_da_loja DROP COLUMN conta_no_emissor;

NOTIFY pgrst, 'reload schema';
COMMIT;
