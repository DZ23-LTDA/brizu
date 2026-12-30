-- A nota guarda a chave com que saiu (R66).
--
-- Antes, a rotina conferia, baixava e cancelava com a chave que o estabelecimento tem hoje. Trocar de CNPJ, ou remover a chave,
-- deixava sem resposta a nota que estava em conferência, prendia a comanda e perdia o XML e o PDF que faltavam.
--
--  - A chave entra na nota no mesmo comando que a reserva para envio, ainda cifrada para este estabelecimento, emissor e ambiente.
--    Quem confere, baixa ou cancela usa a da nota. A de hoje, se for do mesmo CNPJ, vai junto como segunda opção
--    (chave_atual): o servidor só recorre a ela quando o emissor recusa a primeira.
--  - A nota que o emissor nunca viu não sai com chave antiga: vale a configuração de hoje, como antes.
--  - A chave sai da nota, em até um minuto, quando não há mais o que perguntar: sem resposta pendente, arquivo faltando nem
--    cancelamento aberto.
--
-- Depende da 20261124003604 e da 20261124003605.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $ordem$
BEGIN
  IF to_regprocedure('public.brizu_cancelamentos_reservar(integer)') IS NULL
     OR position('private.brizu_falta_parceiro(' IN pg_get_functiondef('public.brizu_notas_reservar(integer)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION '20261124003607: aplique antes a 20261124003604 e a 20261124003605. Nada mudou';
  END IF;
END $ordem$;

ALTER TABLE private.brizu_notas ADD COLUMN chave_cifrada text CHECK (chave_cifrada LIKE 'enc1:%');
COMMENT ON COLUMN private.brizu_notas.chave_cifrada IS
  'A chave do emissor com que a nota saiu, cifrada (20261124003607). Vazia antes do envio e depois que não há mais o que perguntar.';
CREATE INDEX brizu_notas_com_chave ON private.brizu_notas (id) WHERE chave_cifrada IS NOT NULL;

-- Ainda há o que perguntar ao emissor sobre esta nota?
CREATE FUNCTION private.brizu_nota_em_aberto(_nota_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM private.brizu_notas n
     WHERE n.id = _nota_id
       AND (n.estado IN ('enviando', 'conferindo')
            OR (n.estado IN ('na_fila', 'falta_configurar', 'emissor_fora') AND n.id_no_emissor IS NOT NULL)
            OR EXISTS (SELECT 1 FROM private.brizu_nota_arquivos a WHERE a.nota_id = n.id AND (a.xml IS NULL OR a.pdf IS NULL))
            OR EXISTS (SELECT 1 FROM private.brizu_nota_cancelamentos c
                        WHERE c.nota_id = n.id AND c.estado IN ('pedido', 'conferindo', 'sem_definicao'))));
$$;
REVOKE ALL ON FUNCTION private.brizu_nota_em_aberto(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- As que já estavam em aberto ficam com a chave que as atenderia hoje
UPDATE private.brizu_notas n SET chave_cifrada = e.chave_cifrada
  FROM private.brizu_emissor_da_loja e
 WHERE e.shop_id = n.shop_id AND e.emissor = n.emissor AND e.ambiente = n.ambiente AND e.cnpj_conferido = n.cnpj_prestador
   AND private.brizu_nota_em_aberto(n.id);

-- Igual à em vigor (20261124003601 com a condição da 20261124003605), com a chave da nota.
DROP FUNCTION public.brizu_notas_reservar(integer);
CREATE FUNCTION public.brizu_notas_reservar(_limite integer)
RETURNS TABLE(id uuid, reserva uuid, shop_id uuid, estado text, emissor text, ambiente text, chave_cifrada text, chave_atual text,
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
  -- o emissor já conhece o pedido, e a chave de hoje saiu ou é de outro CNPJ: a configuração não volta mais para esta nota.
  -- Quem diz o que aconteceu é o emissor, com a chave que ficou nela
  UPDATE private.brizu_notas n
     SET estado = 'conferindo', motivo = NULL, detalhe = NULL, proxima_em = now(), tentativas = 0, primeira_em = now(),
         mudou_em = now()
   WHERE n.estado IN ('na_fila', 'falta_configurar', 'emissor_fora') AND n.id_no_emissor IS NOT NULL AND n.chave_cifrada IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM private.brizu_emissor_da_loja e
        WHERE e.shop_id = n.shop_id AND e.emissor = n.emissor AND e.ambiente = n.ambiente
          AND private.brizu_cnpj_da_loja(n.shop_id) = n.cnpj_prestador);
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
    SELECT n.id, k.chave, e.chave_cifrada AS atual FROM private.brizu_notas n
      JOIN public.shops s ON s.id = n.shop_id
      LEFT JOIN private.brizu_emissor_da_loja e ON e.shop_id = n.shop_id AND e.emissor = n.emissor AND e.ambiente = n.ambiente
                                               AND e.cnpj_conferido = n.cnpj_prestador
      -- a que o emissor nunca viu sai com a chave de hoje; as outras continuam com a delas
      CROSS JOIN LATERAL (SELECT CASE WHEN n.estado = 'na_fila' AND n.id_no_emissor IS NULL THEN e.chave_cifrada
                                      ELSE coalesce(n.chave_cifrada, e.chave_cifrada) END AS chave) k
     WHERE n.estado IN ('na_fila', 'enviando', 'conferindo') AND n.proxima_em <= now() AND k.chave IS NOT NULL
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
           primeira_em = coalesce(n.primeira_em, now()), chave_cifrada = vez.chave,
           -- achada em "enviando": o servidor caiu no meio, e ninguém sabe se o pedido chegou
           estado = CASE WHEN n.estado = 'na_fila' THEN 'enviando' ELSE 'conferindo' END
      FROM vez WHERE n.id = vez.id
    RETURNING n.*, vez.atual
  )
  SELECT m.id, m.reserva, m.shop_id, m.estado, m.emissor, m.ambiente, m.chave_cifrada, nullif(m.atual, m.chave_cifrada),
         m.valor_centavos, m.descricao, m.dia_do_servico, m.cpf_ou_cnpj, m.nome_na_nota, m.id_no_emissor
    FROM minha m;
END;
$$;

-- Igual à da 20261124003601, com a chave da nota.
DROP FUNCTION public.brizu_notas_a_baixar(integer);
CREATE FUNCTION public.brizu_notas_a_baixar(_limite integer)
RETURNS TABLE(id uuid, shop_id uuid, emissor text, ambiente text, chave_cifrada text, chave_atual text, id_no_emissor uuid,
              falta_xml boolean, falta_pdf boolean)
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $$
  WITH vez AS (
    SELECT a.nota_id, coalesce(n.chave_cifrada, e.chave_cifrada) AS chave, e.chave_cifrada AS atual
      FROM private.brizu_nota_arquivos a
      JOIN private.brizu_notas n ON n.id = a.nota_id
      LEFT JOIN private.brizu_emissor_da_loja e ON e.shop_id = n.shop_id AND e.emissor = n.emissor AND e.ambiente = n.ambiente
                                               AND e.cnpj_conferido = n.cnpj_prestador
     WHERE (a.xml IS NULL OR a.pdf IS NULL) AND a.proxima_em <= now()
       AND coalesce(n.chave_cifrada, e.chave_cifrada) IS NOT NULL
     ORDER BY a.proxima_em
     LIMIT least(greatest(coalesce(_limite, 0), 0), 20)
       FOR UPDATE OF a SKIP LOCKED
  ), minha AS (
    UPDATE private.brizu_nota_arquivos a
       SET tentativas = a.tentativas + 1,
           proxima_em = now() + CASE WHEN a.tentativas < 5 THEN interval '10 minutes' ELSE interval '6 hours' END
      FROM vez WHERE a.nota_id = vez.nota_id
    RETURNING a.nota_id, a.xml IS NULL AS falta_xml, a.pdf IS NULL AS falta_pdf, vez.chave, vez.atual
  )
  SELECT n.id, n.shop_id, n.emissor, n.ambiente, m.chave, nullif(m.atual, m.chave), n.id_no_emissor, m.falta_xml, m.falta_pdf
    FROM minha m JOIN private.brizu_notas n ON n.id = m.nota_id;
$$;

-- Igual à da 20261124003604, com a chave da nota.
DROP FUNCTION public.brizu_cancelamentos_reservar(integer);
CREATE FUNCTION public.brizu_cancelamentos_reservar(_limite integer)
RETURNS TABLE(id uuid, reserva uuid, shop_id uuid, emissor text, ambiente text, chave_cifrada text, chave_atual text,
              id_no_emissor uuid, razao text, explicacao text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  WITH vez AS (
    SELECT c.id, coalesce(n.chave_cifrada, e.chave_cifrada) AS chave, e.chave_cifrada AS atual
      FROM private.brizu_nota_cancelamentos c
      JOIN private.brizu_notas n ON n.id = c.nota_id
      LEFT JOIN private.brizu_emissor_da_loja e ON e.shop_id = n.shop_id AND e.emissor = n.emissor AND e.ambiente = n.ambiente
                                               AND e.cnpj_conferido = n.cnpj_prestador
     WHERE c.estado IN ('pedido', 'conferindo') AND c.proxima_em <= now() AND c.ate > now()
       AND (c.reservada_ate IS NULL OR c.reservada_ate < now())
       AND coalesce(n.chave_cifrada, e.chave_cifrada) IS NOT NULL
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
    RETURNING c.*, vez.chave, vez.atual
  )
  SELECT m.id, m.reserva, m.shop_id, n.emissor, n.ambiente, m.chave, nullif(m.atual, m.chave), n.id_no_emissor, m.razao, m.explicacao
    FROM minha m JOIN private.brizu_notas n ON n.id = m.nota_id;
END;
$$;

-- O pedido de cancelamento guarda a chave na nota, ou usa a que ainda está nela.
DO $cancelar$
DECLARE
  v_antes text := pg_get_functiondef('public.brizu_cancelamento_pedir(uuid, uuid, uuid, text, text)'::regprocedure);
  v_regra constant text := E'  IF NOT EXISTS (SELECT 1 FROM private.brizu_emissor_pronto(_shop_id) e\n'
    || E'                  WHERE e.emissor = n.emissor AND e.ambiente = n.ambiente AND e.cnpj_conferido = n.cnpj_prestador) THEN\n';
BEGIN
  IF (length(v_antes) - length(replace(v_antes, v_regra, ''))) <> length(v_regra) THEN
    RAISE EXCEPTION '20261124003607: a conferência da chave não está uma única vez em public.brizu_cancelamento_pedir(). Nada mudou; acerte a âncora desta migração';
  END IF;
  EXECUTE replace(v_antes, v_regra,
    E'  UPDATE private.brizu_notas x SET chave_cifrada = e.chave_cifrada\n'
    || E'    FROM private.brizu_emissor_pronto(_shop_id) e\n'
    || E'   WHERE x.id = n.id AND x.chave_cifrada IS NULL\n'
    || E'     AND e.emissor = n.emissor AND e.ambiente = n.ambiente AND e.cnpj_conferido = n.cnpj_prestador;\n'
    || E'  IF NOT FOUND AND n.chave_cifrada IS NULL THEN\n');
END $cancelar$;

-- Igual à da 20261124003601, e tira a chave das notas encerradas: a rotina chama esta a cada minuto, mesmo com o motor desligado.
CREATE OR REPLACE FUNCTION public.brizu_notas_presas()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_encerradas uuid[];
  v_presas jsonb;
BEGIN
  -- em dois passos: o cancelamento pedido enquanto esta esperava a trava só aparece para o comando seguinte
  SELECT array_agg(t.id) INTO v_encerradas FROM (
    SELECT n.id FROM private.brizu_notas n
     WHERE n.chave_cifrada IS NOT NULL AND NOT private.brizu_nota_em_aberto(n.id)
     LIMIT 500 FOR UPDATE OF n SKIP LOCKED) t;
  UPDATE private.brizu_notas n SET chave_cifrada = NULL
   WHERE n.id = ANY (v_encerradas) AND NOT private.brizu_nota_em_aberto(n.id);

  WITH agora AS (
    UPDATE private.brizu_notas n SET avisar_em = now() + interval '1 hour'
     WHERE n.estado = 'conferindo' AND n.primeira_em < now() - interval '24 hours' AND n.avisada_em IS NULL
       AND (n.avisar_em IS NULL OR n.avisar_em <= now())
    RETURNING n.shop_id
  )
  SELECT jsonb_build_object(
    'quantas', (SELECT count(*) FROM private.brizu_notas n
                 WHERE n.estado = 'conferindo' AND n.primeira_em < now() - interval '24 hours'),
    'avisar', coalesce((SELECT jsonb_agg(DISTINCT a.shop_id) FROM agora a), '[]'::jsonb))
    INTO v_presas;
  RETURN v_presas;
END;
$$;

DO $permissoes$
DECLARE
  v_rotina text;
BEGIN
  FOREACH v_rotina IN ARRAY ARRAY[
    'public.brizu_notas_reservar(integer)',
    'public.brizu_notas_a_baixar(integer)',
    'public.brizu_cancelamentos_reservar(integer)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_rotina);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_rotina);
  END LOOP;
END $permissoes$;

NOTIFY pgrst, 'reload schema';
COMMIT;
