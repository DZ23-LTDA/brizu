-- Passar o turno do caixa (PLANO-BRIZU, item 1.216; a 3476 ficou aposentada).
--   - passar fecha o caixa de quem sai e abre o de quem entra com o valor contado, numa transação só. Quem entra conta sem ver o
--     valor anterior; se der diferente, ficam os dois valores, e a diferença "na passagem" não é de nenhum dos dois;
--   - contagem às cegas de verdade: o esperado só sai depois de a pessoa informar o contado, e toda contagem fica registrada.
--     A prévia, que respondia a qualquer hora, deixa de existir;
--   - a recepção lê o caixa aberto e os próprios turnos. A diferença dos colegas é da gestão;
--   - quem recebeu e não apareceu, ou perdeu o acesso, não prende o caixa: a gestão confere ou assume, com registro;
--   - a venda que espera a troca entra no caixa novo. Antes, procurava o caixa aberto uma vez só e ficava sem caixa nenhum:
--     o dinheiro entrava na gaveta e sumia da conta.
-- A tela aberta desde antes continua fechando: a prévia falha e ela segue com "O banco calcula no fechamento".
-- Desfazer: docs/deploy/rollback/20261124003539-desfaz-passar-o-turno.sql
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

-- 1) o que fica guardado. IF NOT EXISTS: o desfazer preserva o registro quando já há contagem
ALTER TABLE public.cash_register_sessions
  ADD COLUMN IF NOT EXISTS sessao_anterior uuid REFERENCES public.cash_register_sessions (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS aguarda_conferencia boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.cash_register_sessions.sessao_anterior IS
  'O turno que passou este caixa. Nulo: aberto sem passagem. Só o banco grava.';
COMMENT ON COLUMN public.cash_register_sessions.aguarda_conferencia IS
  'Quem recebeu o caixa (opened_by) ainda não contou o dinheiro. Só o banco grava.';
CREATE INDEX IF NOT EXISTS cash_register_sessions_sessao_anterior_idx
  ON public.cash_register_sessions (sessao_anterior) WHERE sessao_anterior IS NOT NULL;

CREATE TABLE IF NOT EXISTS private.brizu_contagens_do_caixa (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sessao_id uuid NOT NULL REFERENCES public.cash_register_sessions (id) ON DELETE CASCADE,
  -- contagem: antes de fechar ou passar. fechamento e passagem: a que valeu. conferencia: a de quem recebeu
  tipo text NOT NULL CHECK (tipo IN ('contagem', 'fechamento', 'passagem', 'conferencia')),
  contado_por uuid NOT NULL,
  contado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
  contado_cents integer NOT NULL CHECK (contado_cents >= 0),
  esperado_cents integer NOT NULL,
  explicacao text CHECK (length(explicacao) <= 500)
);
COMMENT ON TABLE private.brizu_contagens_do_caixa IS
  'Toda contagem do caixa, com o esperado daquele momento. Só acrescenta. contado_por sem chave estrangeira, como opened_by.';
CREATE INDEX IF NOT EXISTS brizu_contagens_do_caixa_sessao_idx ON private.brizu_contagens_do_caixa (sessao_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS brizu_contagens_do_caixa_uma_conferencia_uidx
  ON private.brizu_contagens_do_caixa (sessao_id) WHERE tipo = 'conferencia';
ALTER TABLE private.brizu_contagens_do_caixa ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.brizu_contagens_do_caixa FROM PUBLIC, anon, authenticated, service_role;

-- 2) quem lê: a gestão, tudo; a recepção, o caixa aberto e os turnos que ela abriu ou fechou. Quem ainda vai conferir, mesmo da
--    gestão, não lê o caixa recebido nem o anterior: os dois trazem o valor contado por quem passou
CREATE INDEX IF NOT EXISTS cash_register_sessions_a_conferir_idx
  ON public.cash_register_sessions (opened_by) WHERE status = 'open' AND aguarda_conferencia;
CREATE FUNCTION private.brizu_caixas_a_conferir() RETURNS uuid[]
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT coalesce(array_agg(x.id), '{}'::uuid[])
    FROM public.cash_register_sessions AS s CROSS JOIN LATERAL (VALUES (s.id), (s.sessao_anterior)) AS x(id)
   WHERE s.opened_by = auth.uid() AND s.status = 'open' AND s.aguarda_conferencia AND x.id IS NOT NULL
$$;
COMMENT ON FUNCTION private.brizu_caixas_a_conferir() IS
  'O caixa que quem pergunta recebeu e ainda não contou, e o turno anterior a ele. Usada pela regra de leitura das sessões.';
REVOKE ALL ON FUNCTION private.brizu_caixas_a_conferir() FROM PUBLIC, anon, authenticated, service_role;
-- a regra de leitura roda com a conta de quem lê
GRANT EXECUTE ON FUNCTION private.brizu_caixas_a_conferir() TO authenticated;
DROP POLICY "cash_sessions: staff select" ON public.cash_register_sessions;
CREATE POLICY "cash_sessions: staff select" ON public.cash_register_sessions
  FOR SELECT TO authenticated USING (
    public.is_shop_staff(shop_id, (SELECT auth.uid()))
    AND (public.is_shop_manager(shop_id, (SELECT auth.uid()))
         OR status = 'open' OR opened_by = (SELECT auth.uid()) OR closed_by = (SELECT auth.uid()))
    AND id <> ALL ((SELECT private.brizu_caixas_a_conferir())::uuid[])
  );
DROP POLICY "cash_movements: staff select" ON public.cash_movements;
CREATE POLICY "cash_movements: staff select" ON public.cash_movements
  FOR SELECT TO authenticated USING (
    public.is_shop_staff(shop_id, (SELECT auth.uid()))
    -- a regra da sessão vale aqui também: some a sessão, somem os movimentos dela
    AND EXISTS (SELECT 1 FROM public.cash_register_sessions AS s WHERE s.id = session_id)
  );

-- 3) a gaveta: o que faltou ou sobrou na passagem já foi visto, e não pode voltar como diferença de quem recebeu
CREATE OR REPLACE FUNCTION private.brizu_diferenca_na_passagem(_session_id uuid) RETURNS bigint
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT coalesce(sum(c.contado_cents::bigint - c.esperado_cents), 0)::bigint
    FROM private.brizu_contagens_do_caixa AS c WHERE c.sessao_id = _session_id AND c.tipo = 'conferencia'
$$;
COMMENT ON FUNCTION private.brizu_diferenca_na_passagem(uuid) IS
  'Quanto faltou (negativo) ou sobrou quando quem recebeu o caixa contou o dinheiro. Entra em private.brizu_esperado_do_caixa.';
REVOKE ALL ON FUNCTION private.brizu_diferenca_na_passagem(uuid) FROM PUBLIC, anon, authenticated, service_role;
SELECT pg_temp.trocar('private.brizu_esperado_do_caixa(uuid)',
$de$    FROM public.cash_register_sessions AS s
   WHERE s.id = _session_id;$de$,
$para$         + private.brizu_diferenca_na_passagem(s.id)
    FROM public.cash_register_sessions AS s
   WHERE s.id = _session_id;$para$)
 WHERE strpos(pg_get_functiondef('private.brizu_esperado_do_caixa(uuid)'::regprocedure), $m$brizu_diferenca_na_passagem$m$) = 0;

-- 4) a venda durante a troca. Quem espera a trava vê o caixa antigo fechado, e o novo só aparece numa consulta nova
CREATE OR REPLACE FUNCTION private.brizu_travar_caixa_aberto(_shop_id uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_id uuid;
BEGIN
  -- o caixa novo também pode ser passado enquanto se espera por ele: só para quando não há mesmo caixa aberto
  LOOP
    SELECT s.id INTO v_id FROM public.cash_register_sessions AS s
     WHERE s.shop_id = _shop_id AND s.status = 'open'
     ORDER BY s.opened_at DESC, s.id LIMIT 1 FOR UPDATE;
    EXIT WHEN v_id IS NOT NULL OR NOT EXISTS (
      SELECT 1 FROM public.cash_register_sessions AS s WHERE s.shop_id = _shop_id AND s.status = 'open');
  END LOOP;
  RETURN v_id;
END;
$$;
COMMENT ON FUNCTION private.brizu_travar_caixa_aberto(uuid) IS
  'O caixa aberto do estabelecimento, travado, ou nulo. Todo dinheiro que entra ou sai procura o caixa por aqui: durante a passagem do turno, uma busca própria não acha o caixa novo.';

SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb, jsonb)',
$de$    -- a sessão de caixa aberta da loja, se houver (a mais recente). Com o caixa
    -- fechando ao mesmo tempo, o FOR UPDATE reavalia a linha depois da espera: a
    -- sessão já fechada sai do resultado e a receita fica sem sessão
    SELECT s.id
      INTO v_session
      FROM public.cash_register_sessions AS s
     WHERE s.shop_id = _shop_id
       AND s.status = 'open'
     ORDER BY s.opened_at DESC, s.id
     LIMIT 1
     FOR UPDATE;
$de$,
$para$    -- a sessão de caixa aberta da loja, se houver. Com o caixa fechando ao mesmo tempo, a receita fica sem sessão; com o
    -- turno passando, entra no caixa novo
    v_session := private.brizu_travar_caixa_aberto(_shop_id);
$para$);
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb, jsonb)',
$de$  IF _gorjetas IS NOT NULL THEN
    SELECT s.id INTO v_session FROM public.cash_register_sessions AS s
     WHERE s.shop_id = _shop_id AND s.status = 'open'
     ORDER BY s.opened_at DESC, s.id LIMIT 1 FOR UPDATE;
$de$,
$para$  IF _gorjetas IS NOT NULL THEN
    v_session := private.brizu_travar_caixa_aberto(_shop_id);
$para$);
SELECT pg_temp.trocar('public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer, jsonb)',
$de$    SELECT s.id INTO v_sessao
      FROM public.cash_register_sessions AS s
     WHERE s.shop_id = _shop_id AND s.status = 'open'
     ORDER BY s.opened_at DESC, s.id
     LIMIT 1
     FOR UPDATE;
$de$,
$para$    v_sessao := private.brizu_travar_caixa_aberto(_shop_id);
$para$);
SELECT pg_temp.trocar('private.brizu_devolver_da_receita(uuid, integer, text, text, uuid, boolean)',
$de$    SELECT s.id INTO v_sessao FROM public.cash_register_sessions AS s
     WHERE s.shop_id = l.shop_id AND s.status = 'open'
     ORDER BY s.opened_at DESC, s.id LIMIT 1 FOR UPDATE;
$de$,
$para$    v_sessao := private.brizu_travar_caixa_aberto(l.shop_id);
$para$);

-- 5) fechar também é uma contagem. A resposta de "já fechado" não entrega mais o esperado nem a diferença: seria a dos colegas
SELECT pg_temp.trocar('public.dz23_close_cash_session(uuid, integer, text)',
$de$             v_session.expected_amount_cents,
             v_session.difference_cents,
             'session_already_closed';$de$,
$para$             NULL::integer,
             NULL::integer,
             'session_already_closed';$para$);
SELECT pg_temp.trocar('public.dz23_close_cash_session(uuid, integer, text)',
$de$   WHERE id = v_session.id;
$de$,
$para$   WHERE id = v_session.id;
  INSERT INTO private.brizu_contagens_do_caixa (sessao_id, tipo, contado_por, contado_cents, esperado_cents)
  VALUES (v_session.id, 'fechamento', v_user_id, _closing_amount_cents, v_expected::integer);
$para$);

-- 6) contar: grava e só então devolve o esperado
CREATE FUNCTION public.brizu_contar_caixa(_session_id uuid, _contado_cents integer) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  s public.cash_register_sessions%ROWTYPE;
  v_uid uuid := auth.uid();
  v_esperado integer;
  v_ultima integer;
BEGIN
  SELECT c.* INTO s FROM public.cash_register_sessions AS c WHERE c.id = _session_id FOR UPDATE;
  IF NOT FOUND OR v_uid IS NULL OR public.is_shop_staff(s.shop_id, v_uid) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF s.status <> 'open' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CAIXA_FECHADO');
  END IF;
  -- contar por aqui entregaria o esperado antes da conferência
  IF s.aguarda_conferencia AND s.opened_by = v_uid THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CONFIRA_PRIMEIRO');
  END IF;
  IF _contado_cents IS NULL OR _contado_cents < 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'VALOR_INVALIDO');
  END IF;
  v_esperado := private.brizu_esperado_do_caixa(s.id)::integer;
  -- a mesma pessoa pedindo o esperado de novo com o mesmo valor não é outra contagem
  SELECT c.contado_cents INTO v_ultima FROM private.brizu_contagens_do_caixa AS c
   WHERE c.sessao_id = s.id AND c.tipo = 'contagem' AND c.contado_por = v_uid
   ORDER BY c.id DESC LIMIT 1;
  IF v_ultima IS DISTINCT FROM _contado_cents THEN
    INSERT INTO private.brizu_contagens_do_caixa (sessao_id, tipo, contado_por, contado_cents, esperado_cents)
    VALUES (s.id, 'contagem', v_uid, _contado_cents, v_esperado);
  END IF;
  RETURN jsonb_build_object('ok', true, 'esperado_cents', v_esperado);
END;
$$;
COMMENT ON FUNCTION public.brizu_contar_caixa(uuid, integer) IS
  'Registra a contagem do caixa aberto e só então devolve o esperado. Equipe (is_shop_staff). Quem recebeu e ainda não conferiu passa antes por brizu_conferir_o_caixa.';

-- a gorjeta em dinheiro é parte do esperado: também só depois da contagem
SELECT pg_temp.trocar('public.brizu_gorjetas_do_caixa(uuid)',
$de$  RETURN jsonb_build_object(
    'entrou_cents'$de$,
$para$  IF NOT EXISTS (SELECT 1 FROM private.brizu_contagens_do_caixa AS c WHERE c.sessao_id = _session_id AND c.contado_por = auth.uid()) THEN
    RAISE EXCEPTION 'conte_primeiro' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object(
    'entrou_cents'$para$);

DROP FUNCTION public.brizu_previa_do_caixa(uuid);

-- 7) passar
CREATE FUNCTION private.brizu_quem_opera_o_caixa(_shop_id uuid) RETURNS TABLE (conta uuid, nome text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  -- as mesmas pessoas de is_shop_staff, que só responde sobre quem pergunta
  SELECT u.id, nullif(btrim(p.full_name), '')
    FROM (SELECT sh.owner_id AS id FROM public.shops AS sh WHERE sh.id = _shop_id
          UNION
          SELECT m.user_id FROM public.shop_members AS m
           WHERE m.shop_id = _shop_id AND m.role IN ('owner', 'admin', 'manager', 'reception')) AS e
    JOIN auth.users AS u ON u.id = e.id
    LEFT JOIN public.profiles AS p ON p.id = u.id
$$;
REVOKE ALL ON FUNCTION private.brizu_quem_opera_o_caixa(uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brizu_passar_o_caixa(_session_id uuid, _contado_cents integer, _para uuid, _explicacao text DEFAULT NULL)
    RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  s public.cash_register_sessions%ROWTYPE;
  v_uid uuid := auth.uid();
  v_explicacao text := nullif(btrim(_explicacao), '');
  v_esperado integer;
  v_novo uuid;
  v_agora timestamptz;
BEGIN
  SELECT c.* INTO s FROM public.cash_register_sessions AS c WHERE c.id = _session_id FOR UPDATE;
  IF NOT FOUND OR v_uid IS NULL OR public.is_shop_staff(s.shop_id, v_uid) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF private.brizu_pode_encerrar(s.shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  -- outra pessoa da recepção não encerra o turno de ninguém; a gestão passa por quem foi embora, ou assume
  IF s.opened_by <> v_uid AND public.is_shop_manager(s.shop_id, v_uid) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF s.status <> 'open' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CAIXA_FECHADO');
  END IF;
  IF s.aguarda_conferencia AND s.opened_by = v_uid THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CONFIRA_PRIMEIRO');
  END IF;
  IF _contado_cents IS NULL OR _contado_cents < 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'VALOR_INVALIDO');
  END IF;
  IF length(_explicacao) > 500 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'TEXTO_LONGO');
  END IF;
  IF _para IS NULL OR _para = s.opened_by
     OR NOT EXISTS (SELECT 1 FROM private.brizu_quem_opera_o_caixa(s.shop_id) AS q WHERE q.conta = _para) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PESSOA_INVALIDA');
  END IF;

  v_esperado := private.brizu_esperado_do_caixa(s.id)::integer;
  IF v_esperado <> _contado_cents AND v_explicacao IS NULL THEN
    -- a resposta diz o esperado: a contagem fica registrada antes
    INSERT INTO private.brizu_contagens_do_caixa (sessao_id, tipo, contado_por, contado_cents, esperado_cents)
    VALUES (s.id, 'contagem', v_uid, _contado_cents, v_esperado);
    RETURN jsonb_build_object('ok', false, 'code', 'EXPLIQUE', 'esperado_cents', v_esperado);
  END IF;

  v_agora := clock_timestamp();
  UPDATE public.cash_register_sessions
     SET status = 'closed', closed_by = v_uid, closed_at = v_agora, closing_amount_cents = _contado_cents,
         expected_amount_cents = v_esperado, difference_cents = _contado_cents - v_esperado
   WHERE id = s.id;
  INSERT INTO private.brizu_contagens_do_caixa (sessao_id, tipo, contado_por, contado_em, contado_cents, esperado_cents, explicacao)
  VALUES (s.id, 'passagem', v_uid, v_agora, _contado_cents, v_esperado, v_explicacao);
  -- quem assume o próprio caixa acabou de contar: não há o que conferir
  INSERT INTO public.cash_register_sessions
    (shop_id, opened_by, opened_at, opening_amount_cents, status, sessao_anterior, aguarda_conferencia)
  VALUES (s.shop_id, _para, v_agora, _contado_cents, 'open', s.id, _para <> v_uid)
  RETURNING id INTO v_novo;
  RETURN jsonb_build_object('ok', true, 'id', v_novo, 'esperado_cents', v_esperado);
END;
$$;
COMMENT ON FUNCTION public.brizu_passar_o_caixa(uuid, integer, uuid, text) IS
  'Fecha o caixa de quem sai e abre o de quem entra com o valor contado, numa transação. Quem está com o caixa, ou a gestão (que também pode assumir). Diferença exige explicação.';

CREATE FUNCTION public.brizu_conferir_o_caixa(_session_id uuid, _contado_cents integer) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  s public.cash_register_sessions%ROWTYPE;
  v_uid uuid := auth.uid();
  v_esperado integer;
BEGIN
  SELECT c.* INTO s FROM public.cash_register_sessions AS c WHERE c.id = _session_id FOR UPDATE;
  -- a gestão confere por quem recebeu e perdeu o acesso
  IF NOT FOUND OR v_uid IS NULL OR public.is_shop_staff(s.shop_id, v_uid) IS NOT TRUE
     OR (s.opened_by <> v_uid AND public.is_shop_manager(s.shop_id, v_uid) IS NOT TRUE) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF private.brizu_pode_encerrar(s.shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  IF s.status <> 'open' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CAIXA_FECHADO');
  END IF;
  IF NOT s.aguarda_conferencia THEN
    RETURN jsonb_build_object('ok', false, 'code', 'JA_CONFERIDO');
  END IF;
  IF _contado_cents IS NULL OR _contado_cents < 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'VALOR_INVALIDO');
  END IF;
  -- o esperado de agora, e não a abertura: as vendas não param enquanto a conferência não vem
  v_esperado := private.brizu_esperado_do_caixa(s.id)::integer;
  INSERT INTO private.brizu_contagens_do_caixa (sessao_id, tipo, contado_por, contado_cents, esperado_cents)
  VALUES (s.id, 'conferencia', v_uid, _contado_cents, v_esperado);
  UPDATE public.cash_register_sessions SET aguarda_conferencia = false WHERE id = s.id;
  RETURN jsonb_build_object('ok', true, 'esperado_cents', v_esperado);
END;
$$;
COMMENT ON FUNCTION public.brizu_conferir_o_caixa(uuid, integer) IS
  'A contagem de quem recebeu o caixa, uma vez, comparada com o esperado daquele momento. Quem recebeu, ou a gestão. Os dois valores ficam registrados.';

-- 8) os turnos. O turno é do dia em que foi aberto, mesmo que feche depois da meia-noite
CREATE FUNCTION public.brizu_turnos_do_caixa(_shop_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_gestao boolean;
  v_hoje date := private.brizu_dia_da_loja(_shop_id, clock_timestamp());
  v_a_conferir uuid[] := private.brizu_caixas_a_conferir();
  v_turnos jsonb;
  v_dias jsonb;
BEGIN
  IF v_uid IS NULL OR public.is_shop_staff(_shop_id, v_uid) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  v_gestao := public.is_shop_manager(_shop_id, v_uid) IS TRUE;

  WITH visiveis AS (
    SELECT s.* FROM public.cash_register_sessions AS s
     WHERE s.shop_id = _shop_id
       AND (v_gestao OR s.status = 'open' OR s.opened_by = v_uid OR s.closed_by = v_uid)
     ORDER BY s.opened_at DESC, s.id LIMIT 50)
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', s.id,
           'aberto', s.status = 'open',
           'dia', private.brizu_dia_da_loja(_shop_id, s.opened_at),
           'de_outro_dia', s.status = 'open' AND private.brizu_dia_da_loja(_shop_id, s.opened_at) < v_hoje,
           'meu', s.opened_by = v_uid,
           'de_quem', dono.full_name,
           'passado_por', passou.full_name,
           'contado_por', contou.full_name,
           'aguarda', s.aguarda_conferencia,
           'conferido_por', conferiu.full_name,
           -- pode dizer quanto faltou: quem ainda vai contar lê depois
           'explicacao', CASE WHEN s.id <> ALL (v_a_conferir) THEN valeu.explicacao END,
           -- a diferença na passagem não é de ninguém: só a gestão a vê
           'passagem', CASE WHEN v_gestao AND c.id IS NOT NULL
                            THEN jsonb_build_object('contado_cents', c.contado_cents, 'esperado_cents', c.esperado_cents) END,
           'contagens', CASE WHEN v_gestao THEN (
             SELECT count(*) FROM private.brizu_contagens_do_caixa AS n WHERE n.sessao_id = s.id AND n.tipo = 'contagem') END,
           'primeira_contagem_cents', CASE WHEN v_gestao AND s.id <> ALL (v_a_conferir) THEN (
             SELECT n.contado_cents FROM private.brizu_contagens_do_caixa AS n
              WHERE n.sessao_id = s.id AND n.tipo = 'contagem' ORDER BY n.id LIMIT 1) END,
           -- a quem este caixa pode ser passado por quem pergunta. Vazio: a tela não mostra o botão
           'pode_receber', CASE WHEN s.status = 'open' AND (v_gestao OR s.opened_by = v_uid) THEN (
             SELECT coalesce(jsonb_agg(jsonb_build_object('conta', q.conta, 'nome', q.nome, 'voce', q.conta = v_uid) ORDER BY q.nome, q.conta), '[]'::jsonb)
               FROM private.brizu_quem_opera_o_caixa(_shop_id) AS q WHERE q.conta <> s.opened_by) ELSE '[]'::jsonb END
         ) ORDER BY s.opened_at DESC, s.id), '[]'::jsonb)
    INTO v_turnos
    FROM visiveis AS s
    LEFT JOIN public.cash_register_sessions AS a ON a.id = s.sessao_anterior
    LEFT JOIN private.brizu_contagens_do_caixa AS c ON c.sessao_id = s.id AND c.tipo = 'conferencia'
    LEFT JOIN private.brizu_contagens_do_caixa AS valeu ON valeu.sessao_id = s.id AND valeu.tipo = 'passagem'
    LEFT JOIN public.profiles AS dono ON dono.id = s.opened_by
    LEFT JOIN public.profiles AS passou ON passou.id = a.closed_by
    LEFT JOIN public.profiles AS contou ON contou.id = s.closed_by
    LEFT JOIN public.profiles AS conferiu ON conferiu.id = c.contado_por;

  IF v_gestao THEN
    -- o dia inteiro, e não só os turnos da lista: o mais antigo dela pode estar cortado ao meio
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'dia', d.dia, 'fechados', d.fechados, 'abertos', d.abertos,
             'diferenca_cents', d.diferenca, 'passagem_cents', d.passagem) ORDER BY d.dia DESC), '[]'::jsonb)
      INTO v_dias
      FROM (SELECT private.brizu_dia_da_loja(_shop_id, s.opened_at) AS dia,
                   count(*) FILTER (WHERE s.status = 'closed') AS fechados,
                   count(*) FILTER (WHERE s.status = 'open') AS abertos,
                   coalesce(sum(s.difference_cents), 0) AS diferenca,
                   coalesce(sum(private.brizu_diferenca_na_passagem(s.id)), 0) AS passagem
              FROM public.cash_register_sessions AS s
             WHERE s.shop_id = _shop_id
               AND s.opened_at >= coalesce((SELECT min((t ->> 'dia')::date) FROM jsonb_array_elements(v_turnos) AS t), v_hoje) - 1
             GROUP BY 1) AS d
     WHERE d.dia IN (SELECT (t ->> 'dia')::date FROM jsonb_array_elements(v_turnos) AS t);
  END IF;
  RETURN jsonb_build_object('gestao', v_gestao, 'turnos', v_turnos, 'dias', coalesce(v_dias, '[]'::jsonb));
END;
$$;
COMMENT ON FUNCTION public.brizu_turnos_do_caixa(uuid) IS
  'Os turnos do caixa com nomes, conferência e explicação, e a soma por dia (o dia da abertura). A gestão vê todos; a recepção, o aberto e os próprios.';

REVOKE ALL ON FUNCTION public.brizu_contar_caixa(uuid, integer), public.brizu_passar_o_caixa(uuid, integer, uuid, text),
  public.brizu_conferir_o_caixa(uuid, integer), public.brizu_turnos_do_caixa(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_contar_caixa(uuid, integer), public.brizu_passar_o_caixa(uuid, integer, uuid, text),
  public.brizu_conferir_o_caixa(uuid, integer), public.brizu_turnos_do_caixa(uuid) TO authenticated;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
