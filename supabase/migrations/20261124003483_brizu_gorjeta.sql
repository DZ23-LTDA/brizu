-- Gorjeta: do profissional, não do estabelecimento (PLANO-BRIZU, item 1.224).
--   - fica em private.brizu_gorjetas, FORA de finance_entries e do total da comanda. Assim não entra em receita, meta,
--     comissão, pontos, desconto nem base da nota, sem depender de cada relatório lembrar de excluir;
--   - registrada só no fechamento da comanda, na mesma transação, pelo valor cheio: a taxa da maquininha não é descontada;
--   - a gaveta conta a que entrou, a entregue e a devolvida, em dinheiro;
--   - a dona e a sócia veem todas e marcam entregue; o profissional vê as próprias; a equipe do balcão, só na comanda;
--   - devolver o serviço não devolve a gorjeta: é outra ação.
-- Em dinheiro na mão do profissional não se registra. Gorjeta em cobrança online não existe.
-- Desfazer: docs/deploy/rollback/20261124003483-desfaz-gorjeta.sql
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

-- 1) onde fica. IF NOT EXISTS: o rollback deixa a tabela quando ela já tem linhas
CREATE TABLE IF NOT EXISTS private.brizu_gorjetas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  comanda_id uuid NOT NULL REFERENCES public.comandas (id) ON DELETE CASCADE,
  -- sem FK, e com o nome: quem saiu da equipe, ou teve o cadastro apagado, continua com o que tem a receber
  profissional_id uuid NOT NULL,
  profissional_nome text NOT NULL,
  valor_cents integer NOT NULL CHECK (valor_cents > 0),
  forma text NOT NULL CHECK (forma IN ('cash', 'pix', 'credit', 'debit', 'other')),
  sessao_id uuid REFERENCES public.cash_register_sessions (id) ON DELETE SET NULL,
  registrada_por uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  registrada_em timestamp with time zone NOT NULL,
  entregue_em timestamp with time zone,
  entregue_por uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  entregue_forma text CHECK (entregue_forma IN ('cash', 'pix', 'credit', 'debit', 'other')),
  entregue_sessao_id uuid REFERENCES public.cash_register_sessions (id) ON DELETE SET NULL,
  devolvida_em timestamp with time zone,
  devolvida_por uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  devolvida_forma text CHECK (devolvida_forma IN ('cash', 'pix', 'credit', 'debit', 'other')),
  devolvida_sessao_id uuid REFERENCES public.cash_register_sessions (id) ON DELETE SET NULL,
  CONSTRAINT brizu_gorjetas_entrega_inteira CHECK ((entregue_em IS NULL) = (entregue_forma IS NULL)),
  CONSTRAINT brizu_gorjetas_devolucao_inteira CHECK ((devolvida_em IS NULL) = (devolvida_forma IS NULL))
);
CREATE INDEX IF NOT EXISTS brizu_gorjetas_comanda_idx ON private.brizu_gorjetas (comanda_id);
CREATE INDEX IF NOT EXISTS brizu_gorjetas_profissional_idx ON private.brizu_gorjetas (shop_id, profissional_id, registrada_em DESC);
CREATE INDEX IF NOT EXISTS brizu_gorjetas_sessao_idx ON private.brizu_gorjetas (sessao_id) WHERE sessao_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS brizu_gorjetas_entregue_sessao_idx ON private.brizu_gorjetas (entregue_sessao_id) WHERE entregue_sessao_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS brizu_gorjetas_devolvida_sessao_idx ON private.brizu_gorjetas (devolvida_sessao_id) WHERE devolvida_sessao_id IS NOT NULL;
ALTER TABLE private.brizu_gorjetas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_gorjetas FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_gorjetas IS
  'Gorjetas que passaram pelo caixa: de quem são, quanto, como entraram, quando foram entregues ou devolvidas. Nunca é receita. Sem dado do cliente. Só as funções do banco leem e gravam.';

-- 2) a gaveta: a que entrou em dinheiro, menos a entregue e a devolvida em dinheiro. O rollback deixa a função e o trecho
--    quando há gorjeta gravada: reaplicar não pode somar duas vezes
CREATE OR REPLACE FUNCTION private.brizu_gorjetas_na_gaveta(_session_id uuid) RETURNS bigint
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT coalesce((SELECT sum(g.valor_cents) FROM private.brizu_gorjetas AS g WHERE g.sessao_id = _session_id AND g.forma = 'cash'), 0)
       - coalesce((SELECT sum(g.valor_cents) FROM private.brizu_gorjetas AS g WHERE g.entregue_sessao_id = _session_id AND g.entregue_forma = 'cash'), 0)
       - coalesce((SELECT sum(g.valor_cents) FROM private.brizu_gorjetas AS g WHERE g.devolvida_sessao_id = _session_id AND g.devolvida_forma = 'cash'), 0)
$$;
COMMENT ON FUNCTION private.brizu_gorjetas_na_gaveta(uuid) IS
  'Quanto as gorjetas mexeram na gaveta desta sessão de caixa. Entra em private.brizu_esperado_do_caixa.';
REVOKE ALL ON FUNCTION private.brizu_gorjetas_na_gaveta(uuid) FROM PUBLIC, anon, authenticated, service_role;
SELECT pg_temp.trocar('private.brizu_esperado_do_caixa(uuid)',
$de$  SELECT s.opening_amount_cents::bigint
$de$,
$para$  SELECT s.opening_amount_cents::bigint
         + private.brizu_gorjetas_na_gaveta(s.id)
$para$)
 WHERE strpos(pg_get_functiondef('private.brizu_esperado_do_caixa(uuid)'::regprocedure), $m$brizu_gorjetas_na_gaveta$m$) = 0;

-- vale-presente não paga gorjeta: 'vale' não está entre as formas daqui nem da tabela, e a gorjeta fica fora da soma das formas
-- da comanda, que tem de dar exatamente a conta. Nenhum pedaço do vale sobra para ela.
-- 3) registrar, no fechamento: [{"profissional": "<uuid>", "forma": "pix", "valor_cents": 1000}]. Verdadeiro quando dá para
--    gravar: até 20 linhas, valor inteiro positivo, e profissional ativo daquele estabelecimento
CREATE FUNCTION private.brizu_gorjetas_validas(_shop_id uuid, _gorjetas jsonb) RETURNS boolean
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  g jsonb;
BEGIN
  IF jsonb_typeof(_gorjetas) IS DISTINCT FROM 'array' THEN
    RETURN false;
  END IF;
  IF jsonb_array_length(_gorjetas) NOT BETWEEN 1 AND 20 THEN
    RETURN false;
  END IF;
  FOR g IN SELECT x FROM jsonb_array_elements(_gorjetas) AS x LOOP
    IF jsonb_typeof(g) <> 'object'
       OR coalesce(g ->> 'forma', '') NOT IN ('cash', 'pix', 'credit', 'debit', 'other')
       OR coalesce((g -> 'valor_cents')::text, '') !~ '^[1-9][0-9]{0,8}$'
       OR NOT EXISTS (SELECT 1 FROM public.professionals AS p
                       WHERE p.id::text = lower(g ->> 'profissional') AND p.shop_id = _shop_id AND p.active) THEN
      RETURN false;
    END IF;
  END LOOP;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_gorjetas_validas(uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;

SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb)',
  '_formas jsonb DEFAULT NULL::jsonb)', '_formas jsonb DEFAULT NULL::jsonb, _gorjetas jsonb DEFAULT NULL::jsonb)');
DROP FUNCTION public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb);
-- antes do cupom e do livro: gorjeta que não vale não fecha a comanda nem gasta nada
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb, jsonb)',
$de$  SELECT coalesce(sum(i.total_cents), 0)
    INTO v_subtotal$de$,
$para$  IF _gorjetas IS NOT NULL AND NOT private.brizu_gorjetas_validas(_shop_id, _gorjetas) THEN
    RETURN QUERY
      SELECT false, 0, 0, NULL::text, false, 'gorjeta_invalida', 0, 0;
    RETURN;
  END IF;

  SELECT coalesce(sum(i.total_cents), 0)
    INTO v_subtotal$para$);
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb, jsonb)',
$de$  RETURN QUERY
    SELECT true, v_total, v_discount,$de$,
$para$  -- a gorjeta não é receita: não passa pelo livro nem pelo total (20261124003483). A sessão é lida de novo porque a comanda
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
    SELECT true, v_total, v_discount,$para$);
COMMENT ON FUNCTION public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb, jsonb) IS
  'Fecha a comanda e grava UMA receita (comanda_id e, com serviço, appointment_id), com a parte paga online em pago_online_cents. Com _formas, a soma tem de dar o que falta (formas_nao_somam). _gorjetas vai para private.brizu_gorjetas, nunca para a receita. Recusa pago_online_mudou quando o valor não é o que a tela mostrou.';
REVOKE ALL ON FUNCTION public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb, jsonb) TO authenticated, service_role;

-- 4) a dona e a sócia: a quem deve, inclusive quem saiu da equipe, e as últimas entregues
CREATE FUNCTION private.brizu_por_que_nao_desfaz_entrega(_gorjeta_id uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT CASE
           WHEN g.entregue_em IS NULL THEN 'NAO_ENTREGUE'
           WHEN g.devolvida_em IS NOT NULL THEN 'JA_DEVOLVIDA'
           WHEN g.entregue_forma = 'cash' THEN
             CASE WHEN NOT EXISTS (SELECT 1 FROM public.cash_register_sessions AS s
                                    WHERE s.id = g.entregue_sessao_id AND s.status = 'open') THEN 'CAIXA_FECHADO' END
           WHEN private.brizu_dia_da_loja(g.shop_id, g.entregue_em)
                IS DISTINCT FROM private.brizu_dia_da_loja(g.shop_id, clock_timestamp()) THEN 'OUTRO_DIA'
         END
    FROM private.brizu_gorjetas AS g WHERE g.id = _gorjeta_id
$$;
REVOKE ALL ON FUNCTION private.brizu_por_que_nao_desfaz_entrega(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brizu_gorjetas_da_loja(_shop_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object(
    'a_entregar', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'profissional_id', t.profissional_id, 'nome', t.nome, 'na_equipe', t.na_equipe,
               'total_cents', t.total_cents, 'gorjetas', t.gorjetas) ORDER BY t.na_equipe, t.nome, t.profissional_id)
        FROM (
          SELECT g.profissional_id,
                 coalesce(min(p.name), (array_agg(g.profissional_nome ORDER BY g.registrada_em DESC))[1]) AS nome,
                 coalesce(bool_or(p.active), false) AS na_equipe,
                 sum(g.valor_cents) AS total_cents,
                 jsonb_agg(jsonb_build_object('id', g.id, 'valor_cents', g.valor_cents, 'forma', g.forma,
                                              'registrada_em', g.registrada_em, 'comanda_id', g.comanda_id)
                           ORDER BY g.registrada_em, g.id) AS gorjetas
            FROM private.brizu_gorjetas AS g
            LEFT JOIN public.professionals AS p ON p.id = g.profissional_id AND p.shop_id = g.shop_id
           WHERE g.shop_id = _shop_id AND g.entregue_em IS NULL AND g.devolvida_em IS NULL
           GROUP BY g.profissional_id
        ) AS t), '[]'::jsonb),
    'entregues', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'id', t.id, 'nome', t.profissional_nome, 'valor_cents', t.valor_cents, 'forma', t.entregue_forma,
               'entregue_em', t.entregue_em, 'entregue_por', nullif(btrim(u.full_name), ''),
               'nao_desfaz', private.brizu_por_que_nao_desfaz_entrega(t.id)) ORDER BY t.entregue_em DESC, t.id)
        FROM (SELECT g.* FROM private.brizu_gorjetas AS g
               WHERE g.shop_id = _shop_id AND g.entregue_em IS NOT NULL
               ORDER BY g.entregue_em DESC, g.id LIMIT 50) AS t
        LEFT JOIN public.profiles AS u ON u.id = t.entregue_por), '[]'::jsonb));
END;
$$;
COMMENT ON FUNCTION public.brizu_gorjetas_da_loja(uuid) IS
  'As gorjetas a entregar, por profissional (também quem saiu da equipe), e as 50 últimas entregues. Dona e sócia.';
REVOKE ALL ON FUNCTION public.brizu_gorjetas_da_loja(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_gorjetas_da_loja(uuid) TO authenticated;

-- a sessão de caixa aberta, travada. Quem fecha o caixa ao mesmo tempo espera, ou esta espera e não a encontra
CREATE FUNCTION private.brizu_travar_caixa_aberto(_shop_id uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_id uuid;
BEGIN
  SELECT s.id INTO v_id FROM public.cash_register_sessions AS s
   WHERE s.shop_id = _shop_id AND s.status = 'open'
   ORDER BY s.opened_at DESC, s.id LIMIT 1 FOR UPDATE;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_travar_caixa_aberto(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brizu_entregar_gorjetas(_shop_id uuid, _ids uuid[], _forma text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_achadas integer;
  v_entregues integer;
  v_devolvidas integer;
  v_iguais integer;
  v_pedidas integer := (SELECT count(DISTINCT i) FROM unnest(_ids) AS i);
  v_sessao uuid;
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- entregar encerra o que já existe: plano só vencido entrega, suspenso não
  IF private.brizu_pode_encerrar(_shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  IF _forma IS NULL OR _forma NOT IN ('cash', 'pix', 'credit', 'debit', 'other') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'FORMA_INVALIDA');
  END IF;
  IF v_pedidas NOT BETWEEN 1 AND 500 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LISTA_INVALIDA');
  END IF;
  PERFORM 1 FROM private.brizu_gorjetas AS g WHERE g.shop_id = _shop_id AND g.id = ANY (_ids) ORDER BY g.id FOR UPDATE;
  SELECT count(*), count(g.entregue_em), count(g.devolvida_em),
         count(*) FILTER (WHERE g.entregue_por = auth.uid() AND g.entregue_forma = _forma AND g.devolvida_em IS NULL)
    INTO v_achadas, v_entregues, v_devolvidas, v_iguais
    FROM private.brizu_gorjetas AS g WHERE g.shop_id = _shop_id AND g.id = ANY (_ids);
  -- o mesmo pedido de novo (clique duplo, resposta perdida): nada sai duas vezes. Outra pessoa ou outra forma não é repetição:
  -- quem pediu acha que pagou agora, e precisa saber que já estava pago
  IF v_achadas = v_pedidas AND v_iguais = v_pedidas THEN
    RETURN jsonb_build_object('ok', true, 'repetida', true);
  END IF;
  IF v_achadas <> v_pedidas OR v_entregues > 0 OR v_devolvidas > 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MUDOU');
  END IF;
  IF _forma = 'cash' THEN
    v_sessao := private.brizu_travar_caixa_aberto(_shop_id);
    IF v_sessao IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'code', 'CAIXA_FECHADO');
    END IF;
  END IF;
  UPDATE private.brizu_gorjetas AS g
     SET entregue_em = clock_timestamp(), entregue_por = auth.uid(), entregue_forma = _forma, entregue_sessao_id = v_sessao
   WHERE g.shop_id = _shop_id AND g.id = ANY (_ids);
  RETURN jsonb_build_object('ok', true, 'repetida', false);
END;
$$;
COMMENT ON FUNCTION public.brizu_entregar_gorjetas(uuid, uuid[], text) IS
  'Marca as gorjetas como entregues ao profissional. Dona e sócia. Todas ou nenhuma: se alguma mudou, responde MUDOU. Em dinheiro, exige caixa aberto.';
REVOKE ALL ON FUNCTION public.brizu_entregar_gorjetas(uuid, uuid[], text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_entregar_gorjetas(uuid, uuid[], text) TO authenticated;

CREATE FUNCTION public.brizu_desfazer_entrega_da_gorjeta(_gorjeta_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  g private.brizu_gorjetas%ROWTYPE;
  v_nao text;
BEGIN
  SELECT x.* INTO g FROM private.brizu_gorjetas AS x WHERE x.id = _gorjeta_id;
  IF NOT FOUND OR auth.uid() IS NULL OR public.brizu_dona_da_loja(g.shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF private.brizu_pode_encerrar(g.shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  SELECT x.* INTO g FROM private.brizu_gorjetas AS x WHERE x.id = _gorjeta_id FOR UPDATE;
  PERFORM 1 FROM public.cash_register_sessions AS s WHERE s.id = g.entregue_sessao_id FOR UPDATE;
  v_nao := private.brizu_por_que_nao_desfaz_entrega(_gorjeta_id);
  IF v_nao IS NOT NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', v_nao);
  END IF;
  UPDATE private.brizu_gorjetas AS x
     SET entregue_em = NULL, entregue_por = NULL, entregue_forma = NULL, entregue_sessao_id = NULL
   WHERE x.id = _gorjeta_id;
  RETURN jsonb_build_object('ok', true);
END;
$$;
COMMENT ON FUNCTION public.brizu_desfazer_entrega_da_gorjeta(uuid) IS
  'A gorjeta volta para a lista a entregar. Dona e sócia. Em dinheiro, com a mesma sessão de caixa aberta; nas outras formas, no mesmo dia do estabelecimento.';
REVOKE ALL ON FUNCTION public.brizu_desfazer_entrega_da_gorjeta(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_desfazer_entrega_da_gorjeta(uuid) TO authenticated;

-- 5) devolver a gorjeta ao cliente. Já entregue, o valor sai do estabelecimento: a tela diz isso antes
CREATE FUNCTION public.brizu_devolver_gorjeta(_gorjeta_id uuid, _forma text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  g private.brizu_gorjetas%ROWTYPE;
  v_sessao uuid;
BEGIN
  SELECT x.* INTO g FROM private.brizu_gorjetas AS x WHERE x.id = _gorjeta_id;
  IF NOT FOUND OR auth.uid() IS NULL OR public.brizu_dona_da_loja(g.shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF private.brizu_pode_encerrar(g.shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  IF _forma IS NULL OR _forma NOT IN ('cash', 'pix', 'credit', 'debit', 'other') THEN
    RETURN jsonb_build_object('ok', false, 'code', 'FORMA_INVALIDA');
  END IF;
  SELECT x.* INTO g FROM private.brizu_gorjetas AS x WHERE x.id = _gorjeta_id FOR UPDATE;
  IF g.devolvida_em IS NOT NULL THEN
    -- a mesma regra da entrega: outra pessoa ou outra forma não é repetição
    IF g.devolvida_por = auth.uid() AND g.devolvida_forma = _forma THEN
      RETURN jsonb_build_object('ok', true, 'repetida', true);
    END IF;
    RETURN jsonb_build_object('ok', false, 'code', 'MUDOU');
  END IF;
  IF _forma = 'cash' THEN
    v_sessao := private.brizu_travar_caixa_aberto(g.shop_id);
    IF v_sessao IS NULL THEN
      RETURN jsonb_build_object('ok', false, 'code', 'CAIXA_FECHADO');
    END IF;
  END IF;
  UPDATE private.brizu_gorjetas AS x
     SET devolvida_em = clock_timestamp(), devolvida_por = auth.uid(), devolvida_forma = _forma, devolvida_sessao_id = v_sessao
   WHERE x.id = _gorjeta_id;
  RETURN jsonb_build_object('ok', true, 'repetida', false);
END;
$$;
COMMENT ON FUNCTION public.brizu_devolver_gorjeta(uuid, text) IS
  'Registra que a gorjeta voltou ao cliente, uma vez só. Dona e sócia. Não entregue, sai da lista a entregar; já entregue, o valor sai do estabelecimento. Em dinheiro, exige caixa aberto.';
REVOKE ALL ON FUNCTION public.brizu_devolver_gorjeta(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_devolver_gorjeta(uuid, text) TO authenticated;

-- 6) o que a comanda mostra, a quem já a lê (a mesma regra das devoluções). A entrega é assunto da dona e da sócia
SELECT pg_temp.trocar('public.brizu_devolucoes_da_comanda(uuid)',
$de$    'nao_corrige', private.brizu_por_que_nao_corrige(c.id),$de$,
$para$    'gorjetas', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'id', g.id, 'nome', g.profissional_nome, 'valor_cents', g.valor_cents, 'forma', g.forma,
                 'devolvida_em', g.devolvida_em, 'entregue', CASE WHEN v_devolve THEN g.entregue_em IS NOT NULL END)
               ORDER BY g.registrada_em, g.id)
          FROM private.brizu_gorjetas AS g WHERE g.comanda_id = c.id), '[]'::jsonb),
    'nao_corrige', private.brizu_por_que_nao_corrige(c.id),$para$);

-- 7) o profissional vê as próprias, sem nada do cliente nem da comanda
CREATE FUNCTION public.brizu_minhas_gorjetas(_shop_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_meus uuid[];
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_member(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  SELECT coalesce(array_agg(p.id), '{}') INTO v_meus
    FROM public.professionals AS p WHERE p.shop_id = _shop_id AND p.user_id = auth.uid();
  RETURN jsonb_build_object(
    'a_receber_cents', coalesce((
      SELECT sum(g.valor_cents) FROM private.brizu_gorjetas AS g
       WHERE g.shop_id = _shop_id AND g.profissional_id = ANY (v_meus) AND g.entregue_em IS NULL AND g.devolvida_em IS NULL), 0),
    'gorjetas', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'id', t.id, 'valor_cents', t.valor_cents, 'registrada_em', t.registrada_em, 'entregue_em', t.entregue_em,
               'devolvida', t.devolvida_em IS NOT NULL) ORDER BY t.registrada_em DESC, t.id)
        FROM (SELECT g.* FROM private.brizu_gorjetas AS g
               WHERE g.shop_id = _shop_id AND g.profissional_id = ANY (v_meus)
               ORDER BY g.registrada_em DESC, g.id LIMIT 50) AS t), '[]'::jsonb));
END;
$$;
COMMENT ON FUNCTION public.brizu_minhas_gorjetas(uuid) IS
  'As gorjetas de quem pede: quanto tem a receber e as 50 últimas. Sem dado do cliente.';
REVOKE ALL ON FUNCTION public.brizu_minhas_gorjetas(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_minhas_gorjetas(uuid) TO authenticated;

-- 8) a linha própria no caixa, para quem fecha o caixa. A tela só mostra depois da contagem, como o esperado
CREATE FUNCTION public.brizu_gorjetas_do_caixa(_session_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_shop uuid;
BEGIN
  SELECT s.shop_id INTO v_shop FROM public.cash_register_sessions AS s WHERE s.id = _session_id;
  IF NOT FOUND OR auth.uid() IS NULL OR public.is_shop_staff(v_shop, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object(
    'entrou_cents', coalesce((SELECT sum(g.valor_cents) FROM private.brizu_gorjetas AS g WHERE g.sessao_id = _session_id AND g.forma = 'cash'), 0),
    'saiu_cents', coalesce((SELECT sum(g.valor_cents) FROM private.brizu_gorjetas AS g WHERE g.sessao_id = _session_id AND g.forma = 'cash'), 0)
                  - private.brizu_gorjetas_na_gaveta(_session_id));
END;
$$;
COMMENT ON FUNCTION public.brizu_gorjetas_do_caixa(uuid) IS
  'Quanto de gorjeta em dinheiro entrou e saiu nesta sessão de caixa. Já está dentro do esperado. Equipe (is_shop_staff).';
REVOKE ALL ON FUNCTION public.brizu_gorjetas_do_caixa(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_gorjetas_do_caixa(uuid) TO authenticated;

-- 9) "baixar meus dados": o profissional leva as próprias, junto do vínculo dele com a equipe
SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid, text, text)',
$de$           'lojas_de_que_e_dono', ($de$,
$para$           -- as que passaram pelo caixa (20261124003483). Quem deu e a comanda não saem: são dado de outra pessoa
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
           'lojas_de_que_e_dono', ($para$);
SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid, text, text)',
$de$(sem dados de clientes da loja).'$de$,
$para$(sem dados de clientes da loja), e as suas gorjetas que passaram pelo caixa.'$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
