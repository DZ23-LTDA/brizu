-- Devolver ao cliente o valor de um pacote (PLANO-BRIZU, item 1.258).
--   - sugerido = o que foi pago, menos as sessões usadas ao preço da sessão, menos o já devolvido. Falta conta como usada;
--   - a dona e a sócia podem dar outro valor, com motivo, até o que foi pago menos o já devolvido;
--   - devolver cancela o pacote na mesma transação. Horário em aberto marcado com ele segura a devolução: sem isso o cliente
--     receberia o dinheiro e ainda apareceria para um atendimento de preço zero;
--   - o dinheiro sai por private.brizu_devolver_da_receita, que já confere saldo, clique duplo, forma, caixa e livro;
--   - a comissão das sessões usadas não muda;
--   - desfeita a última devolução, o pacote volta ao status que tinha antes da primeira.
-- Travas: pacote, receita, caixa. Quem marca com o pacote trava o pacote: espera, e o encontra cancelado.
-- Desfazer: docs/deploy/rollback/20261124003519-desfaz-devolver-o-pacote.sql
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

-- igual, para mudar o que a função devolve: o Postgres exige apagar antes de criar
CREATE FUNCTION pg_temp.trocar_retorno(_funcao regprocedure, _de text, _para text) RETURNS void
    LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) <> length(_de) THEN
    RAISE EXCEPTION 'trecho não encontrado uma única vez em %: %', _funcao, _de;
  END IF;
  EXECUTE 'DROP FUNCTION ' || _funcao;
  EXECUTE replace(v_def, _de, _para);
END;
$$;

-- 1) de que pacote é a devolução, e como ele estava. IF NOT EXISTS: o rollback deixa a tabela que tem linhas
CREATE TABLE IF NOT EXISTS private.brizu_devolucoes_do_pacote (
  devolucao_id uuid PRIMARY KEY REFERENCES private.brizu_devolucoes_de_balcao (id) ON DELETE CASCADE,
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  client_package_id uuid NOT NULL REFERENCES public.client_packages (id) ON DELETE CASCADE,
  -- o de antes da primeira devolução ainda de pé
  status_antes text NOT NULL,
  -- a conta que a pessoa viu ao confirmar
  usadas integer NOT NULL,
  sugerido_cents integer NOT NULL
);
CREATE INDEX IF NOT EXISTS brizu_devolucoes_do_pacote_pacote_idx ON private.brizu_devolucoes_do_pacote (client_package_id);
CREATE INDEX IF NOT EXISTS brizu_devolucoes_do_pacote_loja_idx ON private.brizu_devolucoes_do_pacote (shop_id);
ALTER TABLE private.brizu_devolucoes_do_pacote ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_devolucoes_do_pacote FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_devolucoes_do_pacote IS
  'De que pacote é cada devolução de balcão, o status que ele tinha e a conta sugerida na hora. Grava brizu_devolver_do_pacote.';

-- 2) as contas
-- OR REPLACE: com devolução gravada, o rollback a deixa, e também as mudanças do item 5 e do 6
CREATE OR REPLACE FUNCTION private.brizu_devolvido_do_pacote(_client_package_id uuid) RETURNS bigint
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT coalesce(sum(d.valor_cents), 0)::bigint
    FROM private.brizu_devolucoes_do_pacote AS x
    JOIN private.brizu_devolucoes_de_balcao AS d ON d.id = x.devolucao_id
   WHERE x.client_package_id = _client_package_id AND d.desfeita_em IS NULL
$$;

CREATE FUNCTION private.brizu_conta_do_pacote(_client_package_id uuid)
    RETURNS TABLE (receita_id uuid, pago_cents integer, usadas integer, usado_cents integer, devolvido_cents bigint, sugerido_cents integer)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT c.receita_id, c.pago, c.usadas, c.usado, c.devolvido, greatest(c.pago - c.usado - c.devolvido, 0)::integer
    FROM (
      SELECT f.id AS receita_id, f.amount_cents AS pago, u.usadas,
             (SELECT coalesce(sum(private.brizu_valor_da_sessao(cp.id, g.n)), 0)::integer
                FROM generate_series(1, u.usadas) AS g(n)) AS usado,
             private.brizu_devolvido_do_pacote(cp.id) AS devolvido
        FROM public.client_packages AS cp
        JOIN public.finance_entries AS f ON f.client_package_id = cp.id AND f.kind = 'income'
       -- a sessão sai na reserva e volta no cancelamento, menos quando o pacote já estava cancelado ou vencido: essa ninguém usou
       CROSS JOIN LATERAL (
         SELECT greatest(cp.sessions_used - (
                  SELECT count(*) FROM public.appointment_status_history AS e
                    JOIN public.appointment_status_history AS h ON h.appointment_id = e.appointment_id AND h.evento = 'pacote'
                    -- reaberto depois, o horário volta a valer a sessão dele
                    JOIN public.appointments AS a ON a.id = e.appointment_id AND a.status = 'canceled'
                   WHERE e.evento = 'pacote_estorno' AND h.detalhes ->> 'client_package_id' = cp.id::text
                     AND e.shop_id = cp.shop_id AND e.motivo IN ('PACOTE_INATIVO', 'PACOTE_VENCIDO')), 0)::integer AS usadas) AS u
       WHERE cp.id = _client_package_id) AS c
$$;
COMMENT ON FUNCTION private.brizu_conta_do_pacote(uuid) IS
  'A conta da devolução de um pacote: pago, sessões usadas ao preço de private.brizu_valor_da_sessao, já devolvido e sugerido. Sem linha: a venda não teve cobrança.';

CREATE FUNCTION private.brizu_horarios_do_pacote(_client_package_id uuid) RETURNS TABLE (id uuid, inicio timestamptz, servico text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT a.id, a.starts_at, s.name
    FROM public.client_packages AS cp
    JOIN public.appointments AS a ON a.shop_id = cp.shop_id AND a.client_id = cp.client_id AND a.status IN ('pending', 'confirmed')
    JOIN public.appointment_status_history AS h ON h.appointment_id = a.id AND h.evento = 'pacote'
     AND h.detalhes ->> 'client_package_id' = cp.id::text
    LEFT JOIN public.services AS s ON s.id = a.service_id
   WHERE cp.id = _client_package_id
$$;
COMMENT ON FUNCTION private.brizu_horarios_do_pacote(uuid) IS
  'Os horários ainda em aberto que gastaram sessão deste pacote. Enquanto houver um, o valor não é devolvido.';
REVOKE ALL ON FUNCTION private.brizu_devolvido_do_pacote(uuid), private.brizu_conta_do_pacote(uuid), private.brizu_horarios_do_pacote(uuid)
  FROM PUBLIC, anon, authenticated, service_role;

-- 3) o que a tela mostra. A gestão vê o que já foi devolvido; a conta e o botão, só quem devolve
CREATE FUNCTION public.brizu_devolucoes_do_pacote(_client_package_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  p public.client_packages%ROWTYPE;
  v_devolve boolean;
BEGIN
  -- pacote que não existe e pacote de outro estabelecimento respondem igual
  SELECT cp.* INTO p FROM public.client_packages AS cp WHERE cp.id = _client_package_id;
  IF NOT FOUND OR auth.uid() IS NULL OR public.is_shop_manager(p.shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  v_devolve := public.brizu_dona_da_loja(p.shop_id, auth.uid()) IS TRUE;
  RETURN jsonb_build_object(
    'pode_devolver', v_devolve,
    'conta', CASE WHEN v_devolve THEN (
        SELECT jsonb_build_object(
                 'pago_cents', c.pago_cents, 'usadas', c.usadas, 'usado_cents', c.usado_cents, 'total', p.total_sessions,
                 'faltas', (SELECT count(*) FROM public.appointments AS a
                              JOIN public.appointment_status_history AS h ON h.appointment_id = a.id AND h.evento = 'pacote'
                               AND h.detalhes ->> 'client_package_id' = p.id::text
                             WHERE a.shop_id = p.shop_id AND a.client_id = p.client_id AND a.status = 'no_show'),
                 'devolvido_cents', c.devolvido_cents, 'sugerido_cents', c.sugerido_cents,
                 'saldo_cents', private.brizu_devolvivel_no_balcao(c.receita_id),
                 'formas', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                                     'forma', x.key,
                                     'resta_cents', greatest(x.value::text::bigint
                                                             - private.brizu_devolvido_pela_forma(c.receita_id, x.key), 0))
                                   ORDER BY x.value::text::bigint DESC, x.key), '[]'::jsonb)
                              FROM jsonb_each(private.brizu_formas_da_receita(c.receita_id)) AS x))
          FROM private.brizu_conta_do_pacote(p.id) AS c) END,
    'horarios', CASE WHEN v_devolve THEN (
        SELECT coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'inicio', x.inicio, 'servico', x.servico) ORDER BY x.inicio, x.id), '[]'::jsonb)
          FROM private.brizu_horarios_do_pacote(p.id) AS x) ELSE '[]'::jsonb END,
    'devolucoes', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'id', d.id, 'valor_cents', d.valor_cents, 'forma', d.forma, 'motivo', d.motivo,
                 'feita_em', d.feita_em, 'feita_por', nullif(btrim(q.full_name), ''),
                 'desfeita_em', d.desfeita_em, 'desfeita_por', nullif(btrim(r.full_name), ''),
                 'nao_desfaz', private.brizu_por_que_nao_desfaz(d.id))
               ORDER BY d.feita_em, d.id)
          FROM private.brizu_devolucoes_do_pacote AS x
          JOIN private.brizu_devolucoes_de_balcao AS d ON d.id = x.devolucao_id
          LEFT JOIN public.profiles AS q ON q.id = d.feita_por
          LEFT JOIN public.profiles AS r ON r.id = d.desfeita_por
         WHERE x.client_package_id = p.id), '[]'::jsonb));
END;
$$;
COMMENT ON FUNCTION public.brizu_devolucoes_do_pacote(uuid) IS
  'As devoluções de um pacote vendido, para a gestão (is_shop_manager). A conta, o saldo e os horários que seguram a devolução, só para dona e sócia.';
REVOKE ALL ON FUNCTION public.brizu_devolucoes_do_pacote(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_devolucoes_do_pacote(uuid) TO authenticated;

-- 4) devolver
CREATE FUNCTION public.brizu_devolver_do_pacote(
    _client_package_id uuid, _valor_cents integer, _forma text, _motivo text, _chave uuid, _ciente boolean DEFAULT false) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  p public.client_packages%ROWTYPE;
  c record;
  v_motivo text := nullif(btrim(_motivo), '');
  v_horarios integer;
  r jsonb;
BEGIN
  -- antes de travar: quem não pode devolver não segura o pacote de ninguém
  SELECT cp.* INTO p FROM public.client_packages AS cp WHERE cp.id = _client_package_id;
  IF NOT FOUND OR auth.uid() IS NULL OR public.brizu_dona_da_loja(p.shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF private.brizu_pode_encerrar(p.shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
  SELECT cp.* INTO p FROM public.client_packages AS cp WHERE cp.id = _client_package_id FOR UPDATE;
  SELECT x.* INTO c FROM private.brizu_conta_do_pacote(p.id) AS x;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_RECEITA');
  END IF;

  -- o mesmo pedido de novo (clique duplo, resposta perdida): a conta já mudou, e quem responde é a devolução gravada
  IF EXISTS (SELECT 1 FROM private.brizu_devolucoes_do_pacote AS x WHERE x.devolucao_id = _chave AND x.client_package_id = p.id) THEN
    RETURN private.brizu_devolver_da_receita(c.receita_id, _valor_cents, _forma, coalesce(v_motivo, 'Sessões não usadas'), _chave, _ciente);
  END IF;

  SELECT count(*) INTO v_horarios FROM private.brizu_horarios_do_pacote(p.id);
  IF v_horarios > 0 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'HORARIO_MARCADO', 'horarios', v_horarios);
  END IF;
  IF v_motivo IS NULL AND _valor_cents IS DISTINCT FROM c.sugerido_cents THEN
    RETURN jsonb_build_object('ok', false, 'code', 'MOTIVO_OBRIGATORIO', 'sugerido_cents', c.sugerido_cents);
  END IF;

  r := private.brizu_devolver_da_receita(c.receita_id, _valor_cents, _forma, coalesce(v_motivo, 'Sessões não usadas'), _chave, _ciente);
  IF (r ->> 'ok')::boolean IS NOT TRUE THEN
    RETURN r;
  END IF;
  INSERT INTO private.brizu_devolucoes_do_pacote (devolucao_id, shop_id, client_package_id, status_antes, usadas, sugerido_cents)
  VALUES (_chave, p.shop_id, p.id, coalesce((
            -- já há outra de pé: o pacote está cancelado por ela, e o status a guardar é o de antes da primeira
            SELECT x.status_antes FROM private.brizu_devolucoes_do_pacote AS x
              JOIN private.brizu_devolucoes_de_balcao AS d ON d.id = x.devolucao_id
             WHERE x.client_package_id = p.id AND d.desfeita_em IS NULL LIMIT 1), p.status), c.usadas, c.sugerido_cents);
  UPDATE public.client_packages AS cp SET status = 'canceled' WHERE cp.id = p.id AND cp.status <> 'canceled';
  RETURN r;
END;
$$;
COMMENT ON FUNCTION public.brizu_devolver_do_pacote(uuid, integer, text, text, uuid, boolean) IS
  'Devolve ao cliente o valor de um pacote e o cancela, tudo ou nada. Dona e sócia (brizu_dona_da_loja). Valor diferente do sugerido pede motivo; horário em aberto com o pacote segura (HORARIO_MARCADO); em dinheiro, exige caixa aberto.';
REVOKE ALL ON FUNCTION public.brizu_devolver_do_pacote(uuid, integer, text, text, uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_devolver_do_pacote(uuid, integer, text, text, uuid, boolean) TO authenticated;

-- 5) desfazer é a função de sempre. O pacote entra na frente da fila de travas e, sem outra devolução de pé, volta a ser o que era
SELECT pg_temp.trocar('public.brizu_desfazer_devolucao(uuid)',
$de$  PERFORM 1 FROM public.comandas AS k WHERE k.id = d.comanda_id FOR NO KEY UPDATE;
$de$,
$para$  PERFORM 1 FROM public.client_packages AS cp
   WHERE cp.id = (SELECT x.client_package_id FROM private.brizu_devolucoes_do_pacote AS x WHERE x.devolucao_id = d.id) FOR UPDATE;
  PERFORM 1 FROM public.comandas AS k WHERE k.id = d.comanda_id FOR NO KEY UPDATE;
$para$)
 WHERE strpos(pg_get_functiondef('public.brizu_desfazer_devolucao(uuid)'::regprocedure), $m$x.client_package_id FROM$m$) = 0;
SELECT pg_temp.trocar('public.brizu_desfazer_devolucao(uuid)',
$de$   WHERE x.id = d.id;
  RETURN jsonb_build_object('ok', true);
$de$,
$para$   WHERE x.id = d.id;
  UPDATE public.client_packages AS cp
     SET status = (SELECT x.status_antes FROM private.brizu_devolucoes_do_pacote AS x WHERE x.devolucao_id = d.id)
   WHERE cp.id = (SELECT x.client_package_id FROM private.brizu_devolucoes_do_pacote AS x WHERE x.devolucao_id = d.id)
     AND cp.status = 'canceled' AND private.brizu_devolvido_do_pacote(cp.id) = 0;
  RETURN jsonb_build_object('ok', true);
$para$)
 WHERE strpos(pg_get_functiondef('public.brizu_desfazer_devolucao(uuid)'::regprocedure), $m$status_antes$m$) = 0;

-- 6) o motivo é texto livre: some com a ficha do cliente, também no pacote
SELECT pg_temp.trocar('private.brizu_motivo_da_devolucao_some()',
$de$  RETURN NULL;
$de$,
$para$  UPDATE private.brizu_devolucoes_de_balcao AS d SET motivo = NULL
    FROM private.brizu_devolucoes_do_pacote AS x
    JOIN public.client_packages AS cp ON cp.id = x.client_package_id
   WHERE x.devolucao_id = d.id AND cp.client_id = NEW.id AND d.motivo IS NOT NULL;
  RETURN NULL;
$para$)
 WHERE strpos(pg_get_functiondef('private.brizu_motivo_da_devolucao_some()'::regprocedure), $m$brizu_devolucoes_do_pacote$m$) = 0;

-- 7) o cliente: "Meus pacotes" e Baixar meus dados dizem quanto voltou
-- sem conferir o corpo entre um passo e outro: a coluna nova só é preenchida na troca seguinte
SET LOCAL check_function_bodies = off;
SELECT pg_temp.trocar_retorno('public.brizu_meus_pacotes()', 'loja_fuso text)', 'loja_fuso text, devolvido_cents bigint)');
SET LOCAL check_function_bodies = on;
SELECT pg_temp.trocar('public.brizu_meus_pacotes()',
$de$         sh.timezone
$de$,
$para$         sh.timezone,
         private.brizu_devolvido_do_pacote(cp.id)
$para$);
COMMENT ON FUNCTION public.brizu_meus_pacotes() IS
  'Brizu: pacotes do próprio cliente (fichas ligadas ao auth.uid(), em todas as lojas), só com os campos da tela /app/pacotes, com o que já foi devolvido. Sem sessão: 42501. Só leitura.';
REVOKE ALL ON FUNCTION public.brizu_meus_pacotes() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_meus_pacotes() TO authenticated, service_role;

SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid, text, text)',
$de$           'sessoes_usadas', k.sessions_used,
$de$,
$para$           'sessoes_usadas', k.sessions_used,
           'devolvido_centavos', private.brizu_devolvido_do_pacote(k.id),
$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
DROP FUNCTION pg_temp.trocar_retorno(regprocedure, text, text);
NOTIFY pgrst, 'reload schema';
COMMIT;
