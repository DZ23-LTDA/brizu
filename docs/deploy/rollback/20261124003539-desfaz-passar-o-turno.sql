-- Desfaz 20261124003539 (passar o turno do caixa). Primeiro o app volta, depois este arquivo.
-- Os turnos já passados continuam como caixas comuns, com abertura, contado, esperado e diferença. Se já houver contagem gravada,
-- a tabela dela e as duas colunas FICAM: é onde estão as explicações e quem contou. Aplicar de novo as aproveita.
-- Recusa se o caixa aberto agora teve diferença na passagem: a conta dele voltaria a cobrar essa diferença de quem o recebeu.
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

LOCK TABLE public.cash_register_sessions IN SHARE ROW EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.cash_register_sessions AS s
              WHERE s.status = 'open' AND private.brizu_diferenca_na_passagem(s.id) <> 0) THEN
    RAISE EXCEPTION 'há caixa aberto com diferença na passagem: espere ele fechar e rode este arquivo de novo (nada mudou)';
  END IF;
END $$;

DROP FUNCTION public.brizu_turnos_do_caixa(uuid);
DROP FUNCTION public.brizu_conferir_o_caixa(uuid, integer);
DROP FUNCTION public.brizu_passar_o_caixa(uuid, integer, uuid, text);
DROP FUNCTION public.brizu_contar_caixa(uuid, integer);
DROP FUNCTION private.brizu_quem_opera_o_caixa(uuid);

SELECT pg_temp.trocar('public.brizu_gorjetas_do_caixa(uuid)',
$de$  IF NOT EXISTS (SELECT 1 FROM private.brizu_contagens_do_caixa AS c WHERE c.sessao_id = _session_id AND c.contado_por = auth.uid()) THEN
    RAISE EXCEPTION 'conte_primeiro' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object(
    'entrou_cents'$de$,
$para$  RETURN jsonb_build_object(
    'entrou_cents'$para$);
SELECT pg_temp.trocar('public.dz23_close_cash_session(uuid, integer, text)',
$de$   WHERE id = v_session.id;
  INSERT INTO private.brizu_contagens_do_caixa (sessao_id, tipo, contado_por, contado_cents, esperado_cents)
  VALUES (v_session.id, 'fechamento', v_user_id, _closing_amount_cents, v_expected::integer);
$de$,
$para$   WHERE id = v_session.id;
$para$);
SELECT pg_temp.trocar('public.dz23_close_cash_session(uuid, integer, text)',
$de$             NULL::integer,
             NULL::integer,
             'session_already_closed';$de$,
$para$             v_session.expected_amount_cents,
             v_session.difference_cents,
             'session_already_closed';$para$);
SELECT pg_temp.trocar('private.brizu_devolver_da_receita(uuid, integer, text, text, uuid, boolean)',
$de$    v_sessao := private.brizu_travar_caixa_aberto(l.shop_id);
$de$,
$para$    SELECT s.id INTO v_sessao FROM public.cash_register_sessions AS s
     WHERE s.shop_id = l.shop_id AND s.status = 'open'
     ORDER BY s.opened_at DESC, s.id LIMIT 1 FOR UPDATE;
$para$);
SELECT pg_temp.trocar('public.brizu_vender_pacote(uuid, uuid, uuid, text, uuid, integer, jsonb)',
$de$    v_sessao := private.brizu_travar_caixa_aberto(_shop_id);
$de$,
$para$    SELECT s.id INTO v_sessao
      FROM public.cash_register_sessions AS s
     WHERE s.shop_id = _shop_id AND s.status = 'open'
     ORDER BY s.opened_at DESC, s.id
     LIMIT 1
     FOR UPDATE;
$para$);
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb, jsonb)',
$de$  IF _gorjetas IS NOT NULL THEN
    v_session := private.brizu_travar_caixa_aberto(_shop_id);
$de$,
$para$  IF _gorjetas IS NOT NULL THEN
    SELECT s.id INTO v_session FROM public.cash_register_sessions AS s
     WHERE s.shop_id = _shop_id AND s.status = 'open'
     ORDER BY s.opened_at DESC, s.id LIMIT 1 FOR UPDATE;
$para$);
SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer, jsonb, jsonb)',
$de$    -- a sessão de caixa aberta da loja, se houver. Com o caixa fechando ao mesmo tempo, a receita fica sem sessão; com o
    -- turno passando, entra no caixa novo
    v_session := private.brizu_travar_caixa_aberto(_shop_id);
$de$,
$para$    -- a sessão de caixa aberta da loja, se houver (a mais recente). Com o caixa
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
$para$);
SELECT pg_temp.trocar('private.brizu_esperado_do_caixa(uuid)',
$de$         + private.brizu_diferenca_na_passagem(s.id)
    FROM public.cash_register_sessions AS s
   WHERE s.id = _session_id;$de$,
$para$    FROM public.cash_register_sessions AS s
   WHERE s.id = _session_id;$para$);
DROP FUNCTION private.brizu_diferenca_na_passagem(uuid);

CREATE OR REPLACE FUNCTION private.brizu_travar_caixa_aberto(_shop_id uuid) RETURNS uuid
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
COMMENT ON FUNCTION private.brizu_travar_caixa_aberto(uuid) IS NULL;

CREATE OR REPLACE FUNCTION public.brizu_previa_do_caixa(_session_id uuid)
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_shop uuid;
  v_expected bigint;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'authentication_required' USING ERRCODE = '42501';
  END IF;

  SELECT s.shop_id INTO v_shop FROM public.cash_register_sessions AS s WHERE s.id = _session_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- quem vê a prévia é quem fecha o caixa (a mesma trava do fechamento)
  IF NOT public.is_shop_staff(v_shop, v_user_id) THEN
    RAISE EXCEPTION 'cash_session_preview_forbidden' USING ERRCODE = '42501';
  END IF;

  v_expected := private.brizu_esperado_do_caixa(_session_id);
  IF v_expected < -2147483648 OR v_expected > 2147483647 THEN
    RAISE EXCEPTION 'cash_session_snapshot_out_of_range' USING ERRCODE = '22003';
  END IF;
  RETURN v_expected::integer;
END $$;

COMMENT ON FUNCTION public.brizu_previa_do_caixa(uuid) IS
  'Prévia do Esperado em caixa para quem fecha o caixa (is_shop_staff): a mesma conta de dz23_close_cash_session (private.brizu_esperado_do_caixa). NULL sem a sessão.';

REVOKE ALL ON FUNCTION public.brizu_previa_do_caixa(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_previa_do_caixa(uuid) TO authenticated, service_role;

DROP POLICY "cash_movements: staff select" ON public.cash_movements;
CREATE POLICY "cash_movements: staff select" ON public.cash_movements
  FOR SELECT TO authenticated USING (public.is_shop_staff(shop_id, auth.uid()));
DROP POLICY "cash_sessions: staff select" ON public.cash_register_sessions;
CREATE POLICY "cash_sessions: staff select" ON public.cash_register_sessions
  FOR SELECT TO authenticated USING (public.is_shop_staff(shop_id, auth.uid()));
DROP FUNCTION private.brizu_caixas_a_conferir();

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.brizu_contagens_do_caixa) THEN
    RAISE NOTICE 'as contagens do caixa ficaram em private.brizu_contagens_do_caixa';
  ELSE
    DROP TABLE private.brizu_contagens_do_caixa;
    ALTER TABLE public.cash_register_sessions DROP COLUMN sessao_anterior, DROP COLUMN aguarda_conferencia;
  END IF;
END $$;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
