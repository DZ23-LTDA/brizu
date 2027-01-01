-- Desfaz 20261124003483 (gorjeta). Primeiro o app volta, depois este arquivo, ANTES do da 20261124003465.
-- Se já houver gorjeta gravada, a tabela e a conta da gaveta FICAM: é dinheiro que o estabelecimento deve a alguém, e sem elas
-- o caixa aberto deixaria de bater. A lista de quem falta receber sai com:
--   select profissional_nome, sum(valor_cents) from private.brizu_gorjetas
--    where entregue_em is null and devolvida_em is null group by 1;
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
$de$           -- as que passaram pelo caixa (20261124003483). Quem deu e a comanda não saem: são dado de outra pessoa
           'gorjetas', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'loja', s.name,
                      'valor_centavos', g.valor_cents,
                      'registrada_em', g.registrada_em,
                      'entregue_em', g.entregue_em,
                      'devolvida_ao_cliente_em', g.devolvida_em) ORDER BY g.registrada_em, g.id), '[]'::jsonb)
               FROM private.brizu_gorjetas AS g
               JOIN public.professionals AS pr ON pr.id = g.profissional_id AND pr.shop_id = g.shop_id
               JOIN public.shops AS s ON s.id = g.shop_id
              WHERE pr.user_id = _user_id),
           'lojas_de_que_e_dono', ($de$,
$para$           'lojas_de_que_e_dono', ($para$);
SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid, text, text)',
$de$(sem dados de clientes da loja), e as suas gorjetas que passaram pelo caixa.'$de$,
$para$(sem dados de clientes da loja).'$para$);

DROP FUNCTION public.brizu_gorjetas_do_caixa(uuid);
DROP FUNCTION public.brizu_minhas_gorjetas(uuid);
DROP FUNCTION public.brizu_devolver_gorjeta(uuid, text);
DROP FUNCTION public.brizu_desfazer_entrega_da_gorjeta(uuid);
DROP FUNCTION public.brizu_entregar_gorjetas(uuid, uuid[], text);
DROP FUNCTION public.brizu_gorjetas_da_loja(uuid);
DROP FUNCTION private.brizu_por_que_nao_desfaz_entrega(uuid);
DROP FUNCTION private.brizu_travar_caixa_aberto(uuid);
SELECT pg_temp.trocar('public.brizu_devolucoes_da_comanda(uuid)',
$de$    'gorjetas', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'id', g.id, 'nome', g.profissional_nome, 'valor_cents', g.valor_cents, 'forma', g.forma,
                 'devolvida_em', g.devolvida_em, 'entregue', CASE WHEN v_devolve THEN g.entregue_em IS NOT NULL END)
               ORDER BY g.registrada_em, g.id)
          FROM private.brizu_gorjetas AS g WHERE g.comanda_id = c.id), '[]'::jsonb),
    'nao_corrige', private.brizu_por_que_nao_corrige(c.id),$de$,
$para$    'nao_corrige', private.brizu_por_que_nao_corrige(c.id),$para$);

SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb, jsonb)',
$de$  -- a gorjeta não é receita: não passa pelo livro nem pelo total (20261124003483). A sessão é lida de novo porque a comanda
  -- de graça ou paga toda online não usa o caixa, e a gorjeta pode usar
  IF _gorjetas IS NOT NULL THEN
    SELECT s.id INTO v_session FROM public.cash_register_sessions AS s
     WHERE s.shop_id = _shop_id AND s.status = 'open'
     ORDER BY s.opened_at DESC, s.id LIMIT 1 FOR UPDATE;
    -- dinheiro sem caixa aberto não estaria em gaveta nenhuma, e a entrega faltaria no caixa seguinte. ERRO, e não recusa:
    -- a comanda, o cupom e a receita já foram gravados acima, e tudo tem de voltar
    IF v_session IS NULL AND EXISTS (SELECT 1 FROM jsonb_array_elements(_gorjetas) AS g WHERE g ->> 'forma' = 'cash') THEN
      RAISE EXCEPTION 'gorjeta_sem_caixa' USING ERRCODE = '22023';
    END IF;
    INSERT INTO private.brizu_gorjetas
      (shop_id, comanda_id, profissional_id, profissional_nome, valor_cents, forma, sessao_id, registrada_por, registrada_em)
    SELECT _shop_id, _comanda_id, p.id, p.name, (g ->> 'valor_cents')::integer, g ->> 'forma', v_session, v_actor, v_fechou
      FROM jsonb_array_elements(_gorjetas) AS g
      JOIN public.professionals AS p ON p.id::text = lower(g ->> 'profissional') AND p.shop_id = _shop_id;
    -- o cadastro apagado enquanto este fechamento esperava o caixa: a comanda não fecha perdendo a gorjeta de alguém
    IF (SELECT count(*) FROM private.brizu_gorjetas AS x WHERE x.comanda_id = _comanda_id) <> jsonb_array_length(_gorjetas) THEN
      RAISE EXCEPTION 'gorjeta_invalida' USING ERRCODE = '22023';
    END IF;
  END IF;

  RETURN QUERY
    SELECT true, v_total, v_discount,$de$,
$para$  RETURN QUERY
    SELECT true, v_total, v_discount,$para$);
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb, jsonb)',
$de$  IF _gorjetas IS NOT NULL AND NOT private.brizu_gorjetas_validas(_shop_id, _gorjetas) THEN
    RETURN QUERY
      SELECT false, 0, 0, NULL::text, false, 'gorjeta_invalida', 0, 0;
    RETURN;
  END IF;

  SELECT coalesce(sum(i.total_cents), 0)
    INTO v_subtotal$de$,
$para$  SELECT coalesce(sum(i.total_cents), 0)
    INTO v_subtotal$para$);
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb, jsonb)',
  '_formas jsonb DEFAULT NULL::jsonb, _gorjetas jsonb DEFAULT NULL::jsonb)', '_formas jsonb DEFAULT NULL::jsonb)');
DROP FUNCTION public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb, jsonb);
COMMENT ON FUNCTION public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb) IS
  'Fecha a comanda e grava UMA receita (comanda_id e, com serviço, appointment_id), com a parte paga online em pago_online_cents. Com _formas, a soma tem de dar o que falta (formas_nao_somam). Recusa pago_online_mudou quando o valor não é o que a tela mostrou.';
REVOKE ALL ON FUNCTION public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb) TO authenticated, service_role;
DROP FUNCTION private.brizu_gorjetas_validas(uuid, jsonb);

CREATE FUNCTION pg_temp.sem_gorjeta() RETURNS void LANGUAGE sql AS $sem$
SELECT pg_temp.trocar('private.brizu_esperado_do_caixa(uuid)',
$de$  SELECT s.opening_amount_cents::bigint
         + private.brizu_gorjetas_na_gaveta(s.id)
$de$,
$para$  SELECT s.opening_amount_cents::bigint
$para$);
$sem$;
DO $volta$
BEGIN
  -- travada antes da pergunta: um fechamento em andamento ou já aparece aqui ou falha sem a tabela
  LOCK TABLE private.brizu_gorjetas IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM private.brizu_gorjetas) THEN
    RAISE WARNING 'há gorjeta gravada: private.brizu_gorjetas e a conta da gaveta ficam';
  ELSE
    PERFORM pg_temp.sem_gorjeta();
    DROP FUNCTION private.brizu_gorjetas_na_gaveta(uuid);
    DROP TABLE private.brizu_gorjetas;
  END IF;
END;
$volta$;

DROP FUNCTION pg_temp.sem_gorjeta();
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
