-- Apagar os dados do profissional que excluiu a conta (PLANO-BRIZU, item 1.260; fatia B do G0 da 003511).
--
-- Antes: concluir o pedido tirava só o login. Nome, especialidade e foto ficavam na ficha, sem prazo, e os clientes seguiam
-- marcados com quem saiu.
--
-- Agora, na mesma transação em que a conta sai:
--   * a ficha fica inativa, sem especialidade nem foto, com o nome "Profissional que saiu". A agenda do Google já era cortada
--     (20261124003390). Os convites com o e-mail da pessoa saem;
--   * comissões, gorjetas e comandas não mudam de valor nem de dono. O nome fica à parte, e só a dona e a sócia o leem, nas telas
--     de comissão e de gorjeta. A rotina que o apaga nasce DESLIGADA: o prazo é decisão pendente (roteiro, item 1.260);
--   * horário futuro segura a conclusão até o prazo do pedido. Vencido, a plataforma pode concluir: os horários são cancelados
--     com aviso ao cliente, e o valor pago online volta. O que não volta sozinho fica como devolução pendente do estabelecimento,
--     na lista que a gestão já vê em Hoje, nunca como devolvida. Só o repasse em movimento segura: ele termina sozinho.
-- Ordem das travas: pedido, conta, ficha, atendimento, pagamento.
-- Desfazer: docs/deploy/rollback/20261124003521-desfaz-dados-de-quem-saiu.sql. O que já foi apagado não volta.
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

-- 1) o nome, só para o acerto, e a regra de quanto tempo ele fica
-- IF NOT EXISTS: o desfazer deixa a tabela que tem linhas
CREATE TABLE IF NOT EXISTS private.brizu_nomes_de_quem_saiu (
  professional_id uuid PRIMARY KEY REFERENCES public.professionals (id) ON DELETE CASCADE,
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  -- vazio: o prazo venceu e o nome foi apagado; a linha segue dizendo que a pessoa saiu
  nome text,
  saiu_em timestamp with time zone NOT NULL DEFAULT now()
);
COMMENT ON TABLE private.brizu_nomes_de_quem_saiu IS
  'O nome do profissional que excluiu a conta, só para acertar comissões e gorjetas. Lido por brizu_nome_para_o_acerto, nas telas da dona e da sócia.';
CREATE INDEX IF NOT EXISTS brizu_nomes_de_quem_saiu_loja_idx ON private.brizu_nomes_de_quem_saiu (shop_id);

-- IF NOT EXISTS: o desfazer deixa a tabela que tem linhas
CREATE TABLE IF NOT EXISTS private.brizu_guarda_do_nome (
  unica boolean PRIMARY KEY DEFAULT true CHECK (unica),
  guardar_por interval NOT NULL,
  ligada boolean NOT NULL DEFAULT false
);
COMMENT ON TABLE private.brizu_guarda_do_nome IS
  'Por quanto tempo o nome de quem saiu fica guardado. O valor é provisório e a rotina não apaga nada enquanto ligada = false: decisão da dona do Brizu com o advogado.';
INSERT INTO private.brizu_guarda_do_nome (guardar_por) VALUES ('5 years') ON CONFLICT (unica) DO NOTHING;

ALTER TABLE private.brizu_nomes_de_quem_saiu ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.brizu_guarda_do_nome ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_nomes_de_quem_saiu, private.brizu_guarda_do_nome FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_nome_para_o_acerto(_professional_id uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT coalesce(n.nome, p.name)
    FROM public.professionals AS p
    LEFT JOIN private.brizu_nomes_de_quem_saiu AS n ON n.professional_id = p.id
   WHERE p.id = _professional_id
$$;

CREATE FUNCTION private.brizu_apagar_nomes_vencidos() RETURNS integer
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  WITH apagados AS (
    UPDATE private.brizu_nomes_de_quem_saiu AS n SET nome = NULL
      FROM private.brizu_guarda_do_nome AS g
     WHERE g.ligada AND n.nome IS NOT NULL AND n.saiu_em + g.guardar_por <= now()
    RETURNING 1)
  SELECT count(*)::integer FROM apagados
$$;

-- 2) de quem era a ficha. Todo caminho de saída (a pessoa sai, a dona a retira, a troca de dona, soltar a ficha) termina com
--    professionals.user_id vazio, na mesma transação: um gatilho só, aqui, e nenhum em shop_members
-- IF NOT EXISTS: o desfazer deixa a tabela que tem linhas
CREATE TABLE IF NOT EXISTS private.brizu_saidas_da_ficha (
  professional_id uuid PRIMARY KEY REFERENCES public.professionals (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  saiu_em timestamp with time zone NOT NULL DEFAULT now()
);
COMMENT ON TABLE private.brizu_saidas_da_ficha IS
  'De qual conta era a ficha de quem saiu da equipe, para a exclusão da conta e o Baixar meus dados a acharem. Some com a conta, com a ficha, e quando a ficha ganha conta de novo.';
CREATE INDEX IF NOT EXISTS brizu_saidas_da_ficha_conta_idx ON private.brizu_saidas_da_ficha (user_id);
ALTER TABLE private.brizu_saidas_da_ficha ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_saidas_da_ficha FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_lembrar_de_quem_era() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  IF NEW.user_id IS NOT NULL THEN
    DELETE FROM private.brizu_saidas_da_ficha AS s WHERE s.professional_id = NEW.id;
  ELSE
    -- a conta que está sendo excluída também esvazia a ficha: dela não fica ligação
    INSERT INTO private.brizu_saidas_da_ficha (professional_id, user_id)
    SELECT NEW.id, u.id FROM auth.users AS u WHERE u.id = OLD.user_id
    ON CONFLICT (professional_id) DO UPDATE SET user_id = excluded.user_id, saiu_em = excluded.saiu_em;
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER zz_lembrar_de_quem_era AFTER UPDATE OF user_id ON public.professionals
  FOR EACH ROW WHEN (OLD.user_id IS DISTINCT FROM NEW.user_id) EXECUTE FUNCTION private.brizu_lembrar_de_quem_era();

-- as fichas da pessoa: a ligada à conta e a de onde ela saiu
CREATE FUNCTION private.brizu_fichas_da_conta(_user_id uuid) RETURNS SETOF uuid
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT p.id FROM public.professionals AS p WHERE p.user_id = _user_id
  UNION
  SELECT s.professional_id FROM private.brizu_saidas_da_ficha AS s WHERE s.user_id = _user_id
$$;

-- segura horário novo até o fim (brizu_quem_saiu_nao_recebe_horario). A instrução vazia pega a barreira da tabela antes da linha,
-- a ordem de todo o resto (20261124003120)
CREATE FUNCTION private.brizu_prender_fichas(_user_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  UPDATE public.professionals SET active = active WHERE false;
  PERFORM 1 FROM public.professionals AS pr
    WHERE pr.id IN (SELECT private.brizu_fichas_da_conta(_user_id)) ORDER BY pr.id FOR UPDATE;
END;
$$;

-- 3) o que falta para a pessoa sair
CREATE FUNCTION private.brizu_prazo_da_exclusao(_pedido_id uuid) RETURNS timestamp with time zone
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$ SELECT r.requested_at + interval '15 days' FROM public.account_deletion_requests AS r WHERE r.id = _pedido_id $$;

CREATE FUNCTION private.brizu_horarios_de_quem_sai(_user_id uuid)
    RETURNS TABLE (id uuid, shop_id uuid, professional_id uuid, starts_at timestamp with time zone)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT a.id, a.shop_id, a.professional_id, a.starts_at
    FROM public.professionals AS pr
    JOIN public.appointments AS a ON a.professional_id = pr.id
   WHERE pr.id IN (SELECT private.brizu_fichas_da_conta(_user_id)) AND a.status IN ('pending', 'confirmed') AND a.starts_at > now()
$$;

-- o pago online que ainda não voltou, por pagamento: a conta de brizu_cancelar_e_devolver
CREATE FUNCTION private.brizu_a_devolver_na_saida(_user_id uuid)
    RETURNS TABLE (appointment_id uuid, payment_id uuid, saldo_cents integer, nao_volta_porque text)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT x.appointment_id, x.id, x.saldo,
         CASE
           WHEN x.provider <> 'STRIPE' OR coalesce(x.provider_payment_id !~ '^pi_[A-Za-z0-9]+$', true) THEN 'provedor'
           WHEN private.brizu_repasse_em_movimento(x.id) THEN 'repasse'
           WHEN EXISTS (SELECT 1 FROM public.customer_payment_refunds AS e
                         WHERE e.idempotency_key = x.id || ':cancelamento:' || x.appointment_id || ':' || x.id) THEN 'ja_falhou'
         END
    FROM (SELECT p.id, p.appointment_id, p.provider, p.provider_payment_id,
                 (p.amount_cents - p.refunded_cents - coalesce((
                    SELECT sum(e.amount_cents) FROM public.customer_payment_refunds AS e
                     WHERE e.payment_id = p.id AND e.status IN ('RESERVED', 'PENDING')), 0))::integer AS saldo
            FROM private.brizu_horarios_de_quem_sai(_user_id) AS h
            JOIN public.customer_payments AS p ON p.appointment_id = h.id
           WHERE p.provider <> 'LOCAL' AND p.status IN ('PAID', 'PARTIALLY_REFUNDED')) AS x
   WHERE x.saldo > 0
$$;

CREATE FUNCTION private.brizu_impede_a_saida(_pedido_id uuid, _cancelar_horarios boolean) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT CASE
           WHEN NOT EXISTS (SELECT 1 FROM private.brizu_horarios_de_quem_sai(r.user_id)) THEN NULL
           WHEN now() < private.brizu_prazo_da_exclusao(r.id) THEN 'horarios'
           WHEN _cancelar_horarios IS NOT TRUE THEN 'horarios_vencido'
           WHEN EXISTS (SELECT 1 FROM private.brizu_a_devolver_na_saida(r.user_id) AS d WHERE d.nao_volta_porque = 'repasse') THEN 'pagamento'
         END
    FROM public.account_deletion_requests AS r WHERE r.id = _pedido_id
$$;

-- 4) cancelar o que sobrou e tirar os dados. Quem chama já conferiu e segura a conta e as fichas
-- os horários que caíram porque o profissional saiu. O valor deles volta ao cliente, também quando a devolução é refeita e falha
-- IF NOT EXISTS: o desfazer deixa a tabela que tem linhas
CREATE TABLE IF NOT EXISTS private.brizu_cancelados_na_saida (
  appointment_id uuid PRIMARY KEY REFERENCES public.appointments (id) ON DELETE CASCADE,
  pedido_id uuid NOT NULL REFERENCES public.account_deletion_requests (id) ON DELETE CASCADE,
  em timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE private.brizu_cancelados_na_saida ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_cancelados_na_saida FROM PUBLIC, anon, authenticated, service_role;
CREATE FUNCTION private.brizu_precisa_voltar(_payment_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT EXISTS (SELECT 1 FROM public.customer_payments AS p
                   JOIN private.brizu_cancelados_na_saida AS s ON s.appointment_id = p.appointment_id
                  -- contestação perdida: o banco já devolveu ao cliente, e a dona só encerra o aviso
                  WHERE p.id = _payment_id AND private.brizu_contestacao_do_pagamento(p.id) IS DISTINCT FROM 'perdida')
$$;

CREATE FUNCTION private.brizu_tirar_dados_do_profissional(_user_id uuid, _ator uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  h record;
  d record;
  v_criado boolean;
  v_ok boolean;
  v_erro text;
  v_horarios integer := 0;
  v_pendentes integer := 0;
  v_pendentes_cents bigint := 0;
  v_pendente boolean;
BEGIN
  FOR h IN SELECT x.id FROM private.brizu_horarios_de_quem_sai(_user_id) AS x ORDER BY x.id LOOP
    PERFORM 1 FROM public.appointments AS a WHERE a.id = h.id FOR UPDATE;
    -- a gestão pode ter acabado de remanejar ou cancelar este: relido com a linha presa, ele não cai
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM private.brizu_horarios_de_quem_sai(_user_id) AS x WHERE x.id = h.id);
    v_horarios := v_horarios + 1;
    INSERT INTO private.brizu_cancelados_na_saida (appointment_id, pedido_id)
    SELECT h.id, r.id FROM public.account_deletion_requests AS r WHERE r.user_id = _user_id AND r.status = 'pendente'
     ORDER BY r.requested_at DESC LIMIT 1 ON CONFLICT DO NOTHING;
    -- sem a marca, o valor pendente sumiria da lista do estabelecimento
    IF NOT EXISTS (SELECT 1 FROM private.brizu_cancelados_na_saida AS s WHERE s.appointment_id = h.id) THEN
      RAISE EXCEPTION 'saida_da_equipe: sem pedido de exclusão pendente';
    END IF;
    v_pendente := false;
    -- primeiro a decisão de devolver: cancelar antes faria do valor uma receita retida. A varredura conclui na Stripe pela chave
    FOR d IN SELECT x.* FROM private.brizu_a_devolver_na_saida(_user_id) AS x WHERE x.appointment_id = h.id ORDER BY x.payment_id LOOP
      IF d.nao_volta_porque IS NOT NULL THEN
        -- reservada só até o horário cair, para o cancelamento não lançar o valor como receita retida
        INSERT INTO public.customer_payment_refunds
          (payment_id, shop_id, amount_cents, status, idempotency_key, failure_reason, requested_by)
        SELECT p.id, p.shop_id, d.saldo_cents, 'RESERVED', p.id || ':saida_da_equipe:' || h.id, 'saida_da_equipe', _ator
          FROM public.customer_payments AS p WHERE p.id = d.payment_id;
        v_pendente := true;
        v_pendentes := v_pendentes + 1;
        v_pendentes_cents := v_pendentes_cents + d.saldo_cents;
        CONTINUE;
      END IF;
      SELECT r.criado INTO v_criado FROM public.brizu_reservar_estorno(d.payment_id, d.saldo_cents,
        d.payment_id || ':cancelamento:' || h.id || ':' || d.payment_id, _ator, true) AS r;
      IF v_criado IS NOT TRUE THEN
        RAISE EXCEPTION 'saida_da_equipe: devolução já pedida para o pagamento %', d.payment_id;
      END IF;
    END LOOP;
    -- quem cancela é o servidor, mas não a pedido do cliente: ele precisa do aviso
    PERFORM set_config('brizu.saida_da_equipe', 'on', true);
    PERFORM set_config('brizu.devolucao_com_a_loja', CASE WHEN v_pendente THEN 'on' ELSE '' END, true);
    SELECT c.ok, c.error INTO v_ok, v_erro FROM public.cancel_appointment(h.id, 'o profissional saiu da equipe') AS c;
    PERFORM set_config('brizu.saida_da_equipe', '', true);
    PERFORM set_config('brizu.devolucao_com_a_loja', '', true);
    IF v_ok IS NOT TRUE THEN
      RAISE EXCEPTION 'saida_da_equipe: %', coalesce(v_erro, 'sem resposta');
    END IF;
    -- não feita, com o dinheiro no estabelecimento: fica em brizu_devolucoes_que_falharam até ele devolver
    UPDATE public.customer_payment_refunds AS e SET status = 'CANCELED', updated_at = now()
      FROM public.customer_payments AS p
     WHERE p.appointment_id = h.id AND e.payment_id = p.id AND e.status = 'RESERVED' AND e.failure_reason = 'saida_da_equipe';
  END LOOP;

  DELETE FROM public.convites_de_equipe AS c
   USING public.professionals AS pr WHERE pr.id IN (SELECT private.brizu_fichas_da_conta(_user_id)) AND c.professional_id = pr.id;
  INSERT INTO private.brizu_nomes_de_quem_saiu (professional_id, shop_id, nome)
  SELECT pr.id, pr.shop_id, pr.name FROM public.professionals AS pr WHERE pr.id IN (SELECT private.brizu_fichas_da_conta(_user_id))
  ON CONFLICT (professional_id) DO NOTHING;
  UPDATE private.brizu_gorjetas AS g SET profissional_nome = 'Profissional que saiu'
    FROM public.professionals AS pr WHERE pr.id IN (SELECT private.brizu_fichas_da_conta(_user_id)) AND g.profissional_id = pr.id;
  UPDATE public.professionals AS pr
     SET name = 'Profissional que saiu', specialty = NULL, photo_url = NULL, active = false
   WHERE pr.id IN (SELECT private.brizu_fichas_da_conta(_user_id));
  RETURN jsonb_build_object('horarios_cancelados', v_horarios, 'devolucoes_pendentes', v_pendentes, 'devolucoes_pendentes_cents', v_pendentes_cents);
END;
$$;

-- quem marca lê a ficha e grava depois. Aqui o horário espera a conclusão e então a enxerga
CREATE FUNCTION private.brizu_quem_saiu_nao_recebe_horario() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  PERFORM 1 FROM public.professionals AS pr WHERE pr.id = NEW.professional_id FOR KEY SHARE;
  IF EXISTS (SELECT 1 FROM private.brizu_nomes_de_quem_saiu AS n WHERE n.professional_id = NEW.professional_id) THEN
    RAISE EXCEPTION 'profissional_saiu' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER brizu_quem_saiu_nao_recebe_horario BEFORE INSERT OR UPDATE OF professional_id ON public.appointments
  FOR EACH ROW EXECUTE FUNCTION private.brizu_quem_saiu_nao_recebe_horario();

-- a ficha de quem saiu não volta a ser de ninguém: renomear, reativar ou religar desfaria o que foi apagado
CREATE FUNCTION private.brizu_quem_saiu_nao_volta_na_ficha() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.brizu_nomes_de_quem_saiu AS n WHERE n.professional_id = NEW.id) THEN
    RAISE EXCEPTION 'profissional_saiu' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER brizu_quem_saiu_nao_volta_na_ficha BEFORE UPDATE ON public.professionals
  FOR EACH ROW WHEN (NEW.active OR NEW.name <> 'Profissional que saiu' OR NEW.specialty IS NOT NULL OR NEW.photo_url IS NOT NULL
                     OR (NEW.user_id IS NOT NULL AND NEW.user_id IS DISTINCT FROM OLD.user_id))
  EXECUTE FUNCTION private.brizu_quem_saiu_nao_volta_na_ficha();

-- 5) quem lê. A gestão vê o pedido desde a entrada, com os horários; a plataforma, o que segura a conclusão
CREATE FUNCTION public.brizu_saidas_da_equipe(_shop_id uuid) RETURNS jsonb
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_manager(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
             'profissional_id', pr.id, 'nome', pr.name, 'prazo', private.brizu_prazo_da_exclusao(r.id),
             'horarios', coalesce((
               SELECT jsonb_agg(jsonb_build_object('id', h.id, 'inicio', h.starts_at) ORDER BY h.starts_at, h.id)
                 FROM private.brizu_horarios_de_quem_sai(r.user_id) AS h WHERE h.professional_id = pr.id), '[]'::jsonb))
             ORDER BY r.requested_at, pr.id)
      FROM public.account_deletion_requests AS r
      JOIN public.professionals AS pr ON pr.shop_id = _shop_id AND pr.id IN (SELECT private.brizu_fichas_da_conta(r.user_id))
     WHERE r.status = 'pendente'), '[]'::jsonb);
END;
$$;
COMMENT ON FUNCTION public.brizu_saidas_da_equipe(uuid) IS
  'Quem da equipe pediu para excluir a conta, até quando, e os horários futuros a remanejar. Só a gestão.';
REVOKE ALL ON FUNCTION public.brizu_saidas_da_equipe(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_saidas_da_equipe(uuid) TO authenticated;

CREATE FUNCTION public.brizu_o_que_segura_a_saida(_pedidos uuid[]) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT coalesce(jsonb_object_agg(r.id, jsonb_build_object(
           'prazo', private.brizu_prazo_da_exclusao(r.id),
           'horarios', (SELECT count(*) FROM private.brizu_horarios_de_quem_sai(r.user_id)),
           'a_devolver_cents', (SELECT coalesce(sum(d.saldo_cents), 0) FROM private.brizu_a_devolver_na_saida(r.user_id) AS d),
           'presos', (SELECT coalesce(jsonb_agg(jsonb_build_object(
                               'pagamento_id', d.payment_id, 'loja', s.name, 'inicio', to_char(a.starts_at AT TIME ZONE s.timezone, 'DD/MM/YYYY HH24:MI'),
                               'valor_cents', d.saldo_cents, 'motivo', d.nao_volta_porque) ORDER BY a.starts_at, d.payment_id), '[]'::jsonb)
                        FROM private.brizu_a_devolver_na_saida(r.user_id) AS d
                        JOIN public.appointments AS a ON a.id = d.appointment_id
                        JOIN public.shops AS s ON s.id = a.shop_id
                       WHERE d.nao_volta_porque IS NOT NULL))), '{}'::jsonb)
    FROM public.account_deletion_requests AS r WHERE r.id = ANY (_pedidos) AND r.status = 'pendente'
$$;
COMMENT ON FUNCTION public.brizu_o_que_segura_a_saida(uuid[]) IS
  'Para a plataforma, antes de concluir um pedido de exclusão: prazo, horários futuros, quanto volta aos clientes e o que não volta sozinho. Só o servidor.';
REVOKE ALL ON FUNCTION public.brizu_o_que_segura_a_saida(uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_o_que_segura_a_saida(uuid[]) TO service_role;

-- o que ainda precisa voltar a clientes de horários que caíram na saída, pela mesma regra do aviso em Hoje
CREATE FUNCTION private.brizu_devolucoes_da_saida() RETURNS TABLE (pedido_id uuid, shop_id uuid, clientes integer, valor_cents bigint, desde timestamptz)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT s.pedido_id, r.shop_id, count(DISTINCT a.client_id)::integer,
         sum(least(r.amount_cents, p.amount_cents - p.refunded_cents - private.brizu_saiu_por_contestacao(p.id))), max(r.updated_at)
    FROM private.brizu_cancelados_na_saida AS s
    JOIN public.appointments AS a ON a.id = s.appointment_id
    JOIN public.customer_payments AS p ON p.appointment_id = a.id
    JOIN public.customer_payment_refunds AS r ON r.payment_id = p.id
   WHERE r.status IN ('FAILED', 'CANCELED') AND r.conferida_em IS NULL
     AND r.origem = 'brizu' AND (r.stripe_refund_id IS NULL OR r.repasse_refeito_em IS NOT NULL)
     AND p.status IN ('PAID', 'PARTIALLY_REFUNDED', 'CHARGEBACK')
     AND p.amount_cents - p.refunded_cents > private.brizu_saiu_por_contestacao(p.id)
     AND private.brizu_precisa_voltar(p.id)
     AND NOT EXISTS (SELECT 1 FROM public.customer_payment_refunds AS n
                      WHERE n.payment_id = r.payment_id AND n.id <> r.id AND n.created_at > r.updated_at)
   GROUP BY s.pedido_id, r.shop_id
$$;

-- o e-mail à dona e à sócia. Na entrada do pedido e nos 3 dias finais, se há horário a remanejar; e quando há valor a devolver, com
-- ou sem horário. Este volta a sair se outra devolução falhar depois
-- IF NOT EXISTS: o desfazer deixa a tabela que tem linhas
CREATE TABLE IF NOT EXISTS private.brizu_avisos_de_saida (
  pedido_id uuid NOT NULL REFERENCES public.account_deletion_requests (id) ON DELETE CASCADE,
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  momento text NOT NULL CHECK (momento IN ('entrada', 'perto_do_fim', 'devolucao')),
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  pego_em timestamptz NOT NULL DEFAULT now(),
  enviado_em timestamptz,
  PRIMARY KEY (pedido_id, shop_id, momento, user_id)
);
ALTER TABLE private.brizu_avisos_de_saida ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_avisos_de_saida FROM PUBLIC, anon, authenticated, service_role;

-- quem pega o aviso tem 15 minutos para mandar; depois disso, outra rodada tenta de novo
CREATE FUNCTION public.brizu_pegar_avisos_de_saida(_limite integer DEFAULT 20) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  v record;
  v_saida jsonb := '[]';
BEGIN
  FOR v IN
    SELECT r.id AS pedido, r.user_id, s.id AS loja, s.name AS nome_da_loja, s.timezone, x.prazo, x.momento, u.id AS destino, u.email,
           (SELECT min(pr.name) FROM public.professionals AS pr
             WHERE pr.shop_id = s.id AND pr.id IN (SELECT private.brizu_fichas_da_conta(r.user_id))) AS quem
      FROM public.account_deletion_requests AS r
     CROSS JOIN LATERAL (SELECT private.brizu_prazo_da_exclusao(r.id) AS prazo,
                                CASE WHEN now() >= private.brizu_prazo_da_exclusao(r.id) - interval '3 days' THEN 'perto_do_fim' ELSE 'entrada' END AS momento) AS x
      JOIN public.shops AS s ON s.id IN (SELECT h.shop_id FROM private.brizu_horarios_de_quem_sai(r.user_id) AS h)
      JOIN auth.users AS u ON u.id IN (SELECT s.owner_id UNION SELECT m.user_id FROM public.shop_members AS m WHERE m.shop_id = s.id)
     WHERE r.status = 'pendente' AND u.id <> r.user_id AND public.brizu_dona_da_loja(s.id, u.id)
       AND u.email_confirmed_at IS NOT NULL AND u.email NOT ILIKE '%@dz23.local'
       AND NOT EXISTS (SELECT 1 FROM private.brizu_avisos_de_saida AS a
                        WHERE a.pedido_id = r.id AND a.shop_id = s.id AND a.momento = x.momento AND a.user_id = u.id
                          AND (a.enviado_em IS NOT NULL OR a.pego_em > now() - interval '15 minutes'))
     ORDER BY r.requested_at, s.id, u.id LIMIT least(greatest(coalesce(_limite, 20), 1), 100)
  LOOP
    INSERT INTO private.brizu_avisos_de_saida AS a (pedido_id, shop_id, momento, user_id) VALUES (v.pedido, v.loja, v.momento, v.destino)
    ON CONFLICT (pedido_id, shop_id, momento, user_id) DO UPDATE SET pego_em = now()
      WHERE a.enviado_em IS NULL AND a.pego_em <= now() - interval '15 minutes';
    CONTINUE WHEN NOT FOUND;
    v_saida := v_saida || jsonb_build_object(
      'pedido_id', v.pedido, 'shop_id', v.loja, 'momento', v.momento, 'loja', v.nome_da_loja, 'quem', v.quem,
      'ate', to_char(v.prazo AT TIME ZONE v.timezone, 'DD/MM/YYYY'), 'user_id', v.destino, 'para', v.email);
  END LOOP;
  FOR v IN
    SELECT d.pedido_id AS pedido, d.shop_id AS loja, d.clientes, d.valor_cents, d.desde, s.name AS nome_da_loja, u.id AS destino, u.email
      FROM private.brizu_devolucoes_da_saida() AS d
      JOIN public.shops AS s ON s.id = d.shop_id
      JOIN auth.users AS u ON u.id IN (SELECT s.owner_id UNION SELECT m.user_id FROM public.shop_members AS m WHERE m.shop_id = s.id)
     WHERE public.brizu_dona_da_loja(s.id, u.id) AND u.email_confirmed_at IS NOT NULL AND u.email NOT ILIKE '%@dz23.local'
       AND NOT EXISTS (SELECT 1 FROM private.brizu_avisos_de_saida AS a
                        WHERE a.pedido_id = d.pedido_id AND a.shop_id = s.id AND a.momento = 'devolucao' AND a.user_id = u.id
                          AND (a.enviado_em >= d.desde OR (a.enviado_em IS NULL AND a.pego_em > now() - interval '15 minutes')))
     ORDER BY d.desde, s.id, u.id LIMIT least(greatest(coalesce(_limite, 20), 1), 100)
  LOOP
    INSERT INTO private.brizu_avisos_de_saida AS a (pedido_id, shop_id, momento, user_id) VALUES (v.pedido, v.loja, 'devolucao', v.destino)
    ON CONFLICT (pedido_id, shop_id, momento, user_id) DO UPDATE SET pego_em = now(), enviado_em = NULL
      WHERE a.enviado_em < v.desde OR (a.enviado_em IS NULL AND a.pego_em <= now() - interval '15 minutes');
    CONTINUE WHEN NOT FOUND;
    v_saida := v_saida || jsonb_build_object(
      'pedido_id', v.pedido, 'shop_id', v.loja, 'momento', 'devolucao', 'loja', v.nome_da_loja, 'user_id', v.destino, 'para', v.email,
      'clientes', v.clientes, 'valor_cents', v.valor_cents, 'desde', extract(epoch FROM v.desde)::bigint);
  END LOOP;
  RETURN v_saida;
END;
$$;
COMMENT ON FUNCTION public.brizu_pegar_avisos_de_saida(integer) IS
  'Pega, para mandar, os e-mails à dona e à sócia sobre quem da equipe pediu para excluir a conta e o valor que ficou a devolver. Só o servidor.';
CREATE FUNCTION public.brizu_aviso_de_saida_enviado(_pedido_id uuid, _shop_id uuid, _momento text, _user_id uuid) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  UPDATE private.brizu_avisos_de_saida SET enviado_em = now()
   WHERE pedido_id = _pedido_id AND shop_id = _shop_id AND momento = _momento AND user_id = _user_id AND enviado_em IS NULL
$$;
COMMENT ON FUNCTION public.brizu_aviso_de_saida_enviado(uuid, uuid, text, uuid) IS
  'Fecha um aviso de brizu_pegar_avisos_de_saida depois que o provedor aceitou o e-mail. Só o servidor.';
REVOKE ALL ON FUNCTION public.brizu_pegar_avisos_de_saida(integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_pegar_avisos_de_saida(integer) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_aviso_de_saida_enviado(uuid, uuid, text, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_aviso_de_saida_enviado(uuid, uuid, text, uuid) TO service_role;

-- 6) a conclusão. A assinatura nova nasce com o corpo em vigor; a antiga sai, senão a chamada fica ambígua
SELECT pg_temp.trocar('public.concluir_pedido_de_exclusao(uuid, uuid, text, boolean)',
$de$_so_conferir boolean DEFAULT false)$de$,
$para$_so_conferir boolean DEFAULT false, _cancelar_horarios boolean DEFAULT false)$para$);
DROP FUNCTION public.concluir_pedido_de_exclusao(uuid, uuid, text, boolean);
SELECT pg_temp.trocar('public.concluir_pedido_de_exclusao(uuid, uuid, text, boolean, boolean)',
$de$  PERFORM 1 FROM auth.users WHERE id = _user FOR UPDATE;
  IF FOUND THEN
$de$,
$para$  PERFORM 1 FROM auth.users WHERE id = _user FOR UPDATE;
  IF FOUND THEN
    IF NOT _so_conferir THEN
      PERFORM private.brizu_prender_fichas(_user);
    END IF;
$para$);
SELECT pg_temp.trocar('public.concluir_pedido_de_exclusao(uuid, uuid, text, boolean, boolean)',
$de$      RETURN 'concessao';
    END IF;
$de$,
$para$      RETURN 'concessao';
    END IF;
    IF private.brizu_impede_a_saida(_pedido_id, _cancelar_horarios) IS NOT NULL THEN
      RETURN private.brizu_impede_a_saida(_pedido_id, _cancelar_horarios);
    END IF;
$para$);
-- a variável antes de quem a usa: cada troca já compila a função
SELECT pg_temp.trocar('public.concluir_pedido_de_exclusao(uuid, uuid, text, boolean, boolean)',
$de$  _status text;
BEGIN
$de$,
$para$  _status text;
  v_saida jsonb := '{}';
BEGIN
$para$);
SELECT pg_temp.trocar('public.concluir_pedido_de_exclusao(uuid, uuid, text, boolean, boolean)',
$de$    DELETE FROM auth.users WHERE id = _user;
$de$,
$para$    v_saida := private.brizu_tirar_dados_do_profissional(_user, _ator);
    DELETE FROM auth.users WHERE id = _user;
$para$);
SELECT pg_temp.trocar('public.concluir_pedido_de_exclusao(uuid, uuid, text, boolean, boolean)',
$de$    jsonb_build_object('pedido_id', _pedido_id)
$de$,
$para$    jsonb_build_object('pedido_id', _pedido_id) || v_saida
$para$);
COMMENT ON FUNCTION public.concluir_pedido_de_exclusao(uuid, uuid, text, boolean, boolean) IS
  'Conclui o pedido de exclusão: tira os dados do profissional, apaga a conta e fecha o pedido, tudo ou nada. Só o servidor.';
REVOKE ALL ON FUNCTION public.concluir_pedido_de_exclusao(uuid, uuid, text, boolean, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.concluir_pedido_de_exclusao(uuid, uuid, text, boolean, boolean) TO service_role;

-- a exclusão imediata, de quem já não tem vínculo
SELECT pg_temp.trocar('public.excluir_conta_de_cliente(uuid, uuid, boolean)',
$de$    THEN
      RETURN 'vinculo';
    END IF;
$de$,
$para$    THEN
      RETURN 'vinculo';
    END IF;
    -- quem já saiu da equipe: os horários que ficaram com a ficha esperam a gestão, e o pedido fica pendente
    IF NOT _so_conferir THEN
      PERFORM private.brizu_prender_fichas(_user_id);
    END IF;
    IF EXISTS (SELECT 1 FROM private.brizu_horarios_de_quem_sai(_user_id)) THEN
      RETURN 'horarios';
    END IF;
$para$);
SELECT pg_temp.trocar('public.excluir_conta_de_cliente(uuid, uuid, boolean)',
$de$    DELETE FROM auth.users WHERE id = _user_id;
$de$,
$para$    PERFORM private.brizu_tirar_dados_do_profissional(_user_id, NULL);
    DELETE FROM auth.users WHERE id = _user_id;
$para$);

-- Baixar meus dados: também a ficha de onde a pessoa saiu, enquanto a conta existir
SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid, text, text)',
$de$              WHERE pr.user_id = _user_id),
           -- as que passaram pelo caixa (20261124003483)$de$,
$para$              WHERE pr.id IN (SELECT private.brizu_fichas_da_conta(_user_id))),
           -- as que passaram pelo caixa (20261124003483)$para$);
SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid, text, text)',
$de$              WHERE pr.user_id = _user_id),
           -- só as próprias (20261124003511)$de$,
$para$              WHERE pr.id IN (SELECT private.brizu_fichas_da_conta(_user_id))),
           -- só as próprias (20261124003511)$para$);
SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid, text, text)',
$de$              WHERE pr.user_id = _user_id),
           'lojas_de_que_e_dono', ($de$,
$para$              WHERE pr.id IN (SELECT private.brizu_fichas_da_conta(_user_id))),
           'lojas_de_que_e_dono', ($para$);

-- 7) o aviso ao cliente e os leitores do acerto
SELECT pg_temp.trocar('public.cancel_appointment(uuid, text)',
$de$case when _equipe then 'on' else 'off' end$de$,
$para$case when _equipe or current_setting('brizu.saida_da_equipe', true) = 'on' then 'on' else 'off' end$para$);
SELECT pg_temp.trocar('public.emit_appointment_event()',
$de$          'starts_at', NEW.starts_at,
          'status', NEW.status
        ));$de$,
$para$          'starts_at', NEW.starts_at,
          'status', NEW.status
        ) || CASE WHEN current_setting('brizu.saida_da_equipe', true) = 'on'
                  THEN jsonb_build_object('saida_da_equipe', true, 'devolucao_com_a_loja', current_setting('brizu.devolucao_com_a_loja', true) = 'on')
                  ELSE '{}'::jsonb END);$para$);
SELECT pg_temp.trocar('public.brizu_ficar_com_o_valor(uuid)',
$de$  -- suspenso não decide ficar com dinheiro do cliente; devolver continua livre
$de$,
$para$  -- o cliente não cancelou: o profissional saiu, e este valor precisa voltar (20261124003521)
  IF private.brizu_precisa_voltar(r.payment_id) THEN
    RAISE EXCEPTION 'O cliente não cancelou este horário: o valor precisa ser devolvido.' USING ERRCODE = 'P0001';
  END IF;
  -- suspenso não decide ficar com dinheiro do cliente; devolver continua livre
$para$);
-- sem conferir o corpo entre um passo e outro: a coluna nova só é preenchida na troca seguinte
SET LOCAL check_function_bodies = off;
SELECT pg_temp.trocar_retorno('public.brizu_devolucoes_que_falharam(uuid)', 'contestacao text)', 'contestacao text, precisa_voltar boolean)');
SET LOCAL check_function_bodies = on;
SELECT pg_temp.trocar('public.brizu_devolucoes_que_falharam(uuid)',
$de$private.brizu_contestacao_do_pagamento(p.id)
$de$,
$para$private.brizu_contestacao_do_pagamento(p.id),
         private.brizu_precisa_voltar(p.id)
$para$);
COMMENT ON FUNCTION public.brizu_devolucoes_que_falharam(uuid) IS
  'Devoluções online que falharam, com o dinheiro ainda no estabelecimento e sem nova tentativa. Lê a gestão; pode_devolver só para a dona e a sócia. contestacao: aberta trava a decisão; perdida só deixa ficar com o valor. precisa_voltar: o cliente não cancelou, e o estabelecimento não pode ficar com o valor.';
REVOKE ALL ON FUNCTION public.brizu_devolucoes_que_falharam(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_devolucoes_que_falharam(uuid) TO authenticated;
SELECT pg_temp.trocar('public.brizu_comissoes_resumo(uuid)',
$de$'nome', p.name,$de$,
$para$'nome', private.brizu_nome_para_o_acerto(p.id),$para$);
SELECT pg_temp.trocar('public.brizu_comissoes_resumo(uuid)',
$de$ORDER BY r.pendente DESC, p.name, r.professional_id)$de$,
$para$ORDER BY r.pendente DESC, private.brizu_nome_para_o_acerto(p.id), r.professional_id)$para$);
SELECT pg_temp.trocar('public.brizu_gorjetas_da_loja(uuid)',
$de$coalesce(min(p.name), (array_agg$de$,
$para$coalesce(min(private.brizu_nome_para_o_acerto(p.id)), (array_agg$para$);
SELECT pg_temp.trocar('public.brizu_gorjetas_da_loja(uuid)',
$de$'nome', t.profissional_nome,$de$,
$para$'nome', coalesce(private.brizu_nome_para_o_acerto(t.profissional_id), t.profissional_nome),$para$);

REVOKE ALL ON FUNCTION private.brizu_quem_saiu_nao_volta_na_ficha(), private.brizu_devolucoes_da_saida(), private.brizu_precisa_voltar(uuid), private.brizu_lembrar_de_quem_era(), private.brizu_fichas_da_conta(uuid), private.brizu_prender_fichas(uuid),
  private.brizu_nome_para_o_acerto(uuid), private.brizu_apagar_nomes_vencidos(), private.brizu_prazo_da_exclusao(uuid),
  private.brizu_horarios_de_quem_sai(uuid), private.brizu_a_devolver_na_saida(uuid), private.brizu_impede_a_saida(uuid, boolean),
  private.brizu_tirar_dados_do_profissional(uuid, uuid), private.brizu_quem_saiu_nao_recebe_horario()
  FROM PUBLIC, anon, authenticated, service_role;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
DROP FUNCTION pg_temp.trocar_retorno(regprocedure, text, text);
COMMIT;
