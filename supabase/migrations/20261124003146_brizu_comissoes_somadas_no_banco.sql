-- PLANO-BRIZU R63 (itens 5 e 6): as comissões passam a ser somadas no banco.
--
-- Antes:
--  - /admin/comissoes lia as 500 comissões mais recentes e somava no navegador; "Pagar
--    tudo" pagava só as que estavam nessa lista. Com 5 profissionais, 500 comissões são 10
--    a 15 dias: a pendência antiga sumia da tela e não era paga, sem aviso;
--  - /professional/comissoes fazia o mesmo com 200;
--  - aumentar o limite não resolve: a API corta qualquer lista em 1.000 linhas.
--
-- Agora, quatro rotinas. As de leitura devolvem um jsonb (uma linha só), que o corte de
-- 1.000 linhas não alcança:
-- 1. brizu_comissoes_resumo(_shop_id): total pendente e, por profissional, quantidade e valor
--    pendente e pago, com o instante da leitura (ate). Só a dona.
-- 2. brizu_comissoes_minhas(_shop_id, _dias): as mesmas somas, só do profissional que pede, e o
--    total do mês corrente. É o mesmo número na tela Minhas comissões, no painel e na Sofia.
-- 3. brizu_comissoes_lista(...): uma página de comissões, da mais nova para a mais antiga,
--    com o cursor da próxima. A dona pede de um profissional; sem profissional, a pessoa lê
--    as próprias.
-- 4. brizu_comissoes_pagar_todas(...): paga TODAS as pendentes do profissional nascidas até
--    _ate. A quantidade e o total que a dona confirmou vão junto: se não forem exatamente os
--    das linhas travadas, nada é pago ('comissoes_mudaram') e a tela mostra a conta nova.
--    Só o instante não bastaria: created_at é o começo da transação que gravou, então uma
--    comissão pode ter data anterior a _ate e só ficar visível depois da leitura.
--    Dois pedidos juntos: o segundo espera a trava, não encontra mais nada pendente e é
--    recusado. As linhas são travadas na ordem de dz23_pay_commissions (id): as duas juntas
--    não se travam uma à outra.
--
-- Papel: a dona é brizu_dona_da_loja (a dona principal ou o membro com papel owner), a régua das
-- telas da dona desde a 20261124003125. A leitura de commissions, finance_entries e
-- finance_categories e o dz23_pay_commissions ainda exigiam a dona PRINCIPAL: o sócio abria a
-- tela e via zero. Passam para a mesma régua. O profissional é my_professional_records (sem
-- ficha na loja, tudo zero e lista vazia). Quem não pode recebe 42501; parâmetro inválido, 22023.
-- EXECUTE das rotinas só para authenticated e service_role.
--
-- Apagar profissional: a chave de commissions é ON DELETE CASCADE e authenticated tem DELETE em
-- professionals; pela API direta, apagar a ficha sumia com a comissão devida. Um gatilho recusa o
-- DELETE de quem tem comissão ou atendimento (o caminho é desativar). A exclusão da loja inteira
-- continua passando.
--
-- Valores em centavos, arredondados por comissão. on_appointment_completed já grava com duas
-- casas, então o total não muda de centavos em relação ao que a tela somava.
-- Dia e hora saem no fuso da loja (shops.timezone). Nenhum índice e nenhum dado muda.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION public.brizu_comissoes_resumo(_shop_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'comissoes: restrito à dona da loja' USING ERRCODE = '42501';
  END IF;

  RETURN (
    WITH por_profissional AS (
      SELECT c.professional_id,
             count(*) FILTER (WHERE c.status = 'pending') AS pendentes,
             coalesce(sum(round(c.amount * 100)) FILTER (WHERE c.status = 'pending'), 0)::bigint AS pendente,
             count(*) FILTER (WHERE c.status = 'paid') AS pagas,
             coalesce(sum(round(c.amount * 100)) FILTER (WHERE c.status = 'paid'), 0)::bigint AS pago
        FROM public.commissions c
       WHERE c.shop_id = _shop_id
         AND c.status IN ('pending', 'paid')
         AND c.created_at <= statement_timestamp()
       GROUP BY c.professional_id
    )
    SELECT jsonb_build_object(
             'ate', statement_timestamp(),
             'pendente_centavos', coalesce(sum(r.pendente), 0)::bigint,
             'profissionais', coalesce(
               jsonb_agg(jsonb_build_object(
                 'id', r.professional_id,
                 'nome', p.name,
                 'pendentes', r.pendentes,
                 'pendente_centavos', r.pendente,
                 'pagas', r.pagas,
                 'pago_centavos', r.pago
               ) ORDER BY r.pendente DESC, p.name, r.professional_id),
               '[]'::jsonb))
      FROM por_profissional r
      -- professional_id é NOT NULL com chave estrangeira: esta junção não perde comissão
      JOIN public.professionals p ON p.id = r.professional_id
  );
END;
$$;

COMMENT ON FUNCTION public.brizu_comissoes_resumo(uuid) IS
  'Brizu: comissões pendentes e pagas por profissional, somadas no banco, com o instante da leitura. Só a dona (42501). PLANO-BRIZU R63.';

CREATE FUNCTION public.brizu_comissoes_minhas(_shop_id uuid, _dias integer DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_minhas uuid[];
  v_mes timestamp with time zone;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'comissoes: leitura não autorizada' USING ERRCODE = '42501';
  END IF;
  IF _dias < 1 OR _dias > 3660 THEN
    RAISE EXCEPTION 'comissoes: período inválido' USING ERRCODE = '22023';
  END IF;
  -- sem ficha de profissional nesta loja: nenhuma linha, tudo zero
  SELECT array_agg(m.id) INTO v_minhas
    FROM public.my_professional_records() m
   WHERE m.shop_id = _shop_id;
  -- o primeiro instante do mês corrente no relógio da loja
  SELECT date_trunc('month', statement_timestamp() AT TIME ZONE s.timezone) AT TIME ZONE s.timezone
    INTO v_mes
    FROM public.shops s WHERE s.id = _shop_id;

  RETURN (
    SELECT jsonb_build_object(
             'pendentes', count(*) FILTER (WHERE c.status = 'pending' AND c.no_periodo),
             'pendente_centavos', coalesce(sum(c.centavos) FILTER (WHERE c.status = 'pending' AND c.no_periodo), 0)::bigint,
             'pagas', count(*) FILTER (WHERE c.status = 'paid' AND c.no_periodo),
             'pago_centavos', coalesce(sum(c.centavos) FILTER (WHERE c.status = 'paid' AND c.no_periodo), 0)::bigint,
             'mes_centavos', coalesce(sum(c.centavos) FILTER (WHERE c.created_at >= v_mes), 0)::bigint)
      FROM (
        SELECT m.status, m.created_at, round(m.amount * 100) AS centavos,
               (_dias IS NULL OR m.created_at >= statement_timestamp() - make_interval(days => _dias)) AS no_periodo
          FROM public.commissions m
         WHERE m.shop_id = _shop_id
           AND m.professional_id = ANY (v_minhas)
           AND m.status IN ('pending', 'paid')
           AND m.created_at <= statement_timestamp()
      ) c
  );
END;
$$;

COMMENT ON FUNCTION public.brizu_comissoes_minhas(uuid, integer) IS
  'Brizu: comissões pendentes e pagas do próprio profissional (dos últimos _dias, ou todas) e o total do mês corrente no fuso da loja, sem as canceladas, somados no banco. Tudo zero para quem não tem ficha na loja. PLANO-BRIZU R63.';

CREATE FUNCTION public.brizu_comissoes_lista(
  _shop_id uuid,
  _professional_id uuid DEFAULT NULL,
  _situacao text DEFAULT NULL,
  _antes_de timestamp with time zone DEFAULT NULL,
  _antes_id uuid DEFAULT NULL,
  _limite integer DEFAULT 50
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_de_quem uuid[];
  v_fuso text;
BEGIN
  IF _professional_id IS NULL THEN
    -- as próprias: sem ficha de profissional nesta loja, lista vazia
    SELECT coalesce(array_agg(m.id), '{}') INTO v_de_quem
      FROM public.my_professional_records() m
     WHERE m.shop_id = _shop_id;
  ELSIF public.brizu_dona_da_loja(_shop_id, auth.uid()) THEN
    v_de_quem := ARRAY[_professional_id];
  END IF;
  IF auth.uid() IS NULL OR v_de_quem IS NULL THEN
    RAISE EXCEPTION 'comissoes: leitura não autorizada' USING ERRCODE = '42501';
  END IF;
  IF _limite IS NULL OR _limite < 1 OR _limite > 100
     OR (_antes_de IS NULL) <> (_antes_id IS NULL)
     OR _situacao NOT IN ('pending', 'paid') THEN
    RAISE EXCEPTION 'comissoes: parâmetros da lista inválidos' USING ERRCODE = '22023';
  END IF;

  SELECT s.timezone INTO v_fuso FROM public.shops s WHERE s.id = _shop_id;

  RETURN (
    WITH pagina AS (
      -- uma linha a mais do que a página: diz se há próxima
      SELECT c.id, c.status, c.created_at, c.paid_at, c.appointment_id,
             round(c.amount * 100)::bigint AS centavos,
             row_number() OVER (ORDER BY c.created_at DESC, c.id DESC) AS n
        FROM public.commissions c
       WHERE c.shop_id = _shop_id
         AND c.professional_id = ANY (v_de_quem)
         AND c.created_at <= statement_timestamp()
         AND (_situacao IS NULL OR c.status = _situacao)
         AND (_antes_de IS NULL OR (c.created_at, c.id) < (_antes_de, _antes_id))
       ORDER BY c.created_at DESC, c.id DESC
       LIMIT _limite + 1
    )
    SELECT jsonb_build_object(
             'itens', coalesce(
               jsonb_agg(jsonb_build_object(
                 'id', p.id,
                 'situacao', p.status,
                 'centavos', p.centavos,
                 'atendimento', p.appointment_id,
                 'criada_em', to_char(p.created_at AT TIME ZONE v_fuso, 'DD/MM/YYYY HH24:MI'),
                 'paga_em', to_char(p.paid_at AT TIME ZONE v_fuso, 'DD/MM/YYYY HH24:MI')
               ) ORDER BY p.n) FILTER (WHERE p.n <= _limite),
               '[]'::jsonb),
             'proximo', CASE WHEN count(*) > _limite THEN
               (SELECT jsonb_build_object('antes_de', u.created_at, 'antes_id', u.id)
                  FROM pagina u WHERE u.n = _limite)
             END)
      FROM pagina p
  );
END;
$$;

COMMENT ON FUNCTION public.brizu_comissoes_lista(uuid, uuid, text, timestamp with time zone, uuid, integer) IS
  'Brizu: uma página de comissões (até 100, da mais nova para a mais antiga) e o cursor da próxima. A dona pede de um profissional; sem profissional, a pessoa lê as próprias (42501 para quem pede de outro sem ser a dona, 22023 para parâmetro inválido). PLANO-BRIZU R63.';

CREATE FUNCTION public.brizu_comissoes_pagar_todas(
  _shop_id uuid,
  _professional_id uuid,
  _ate timestamp with time zone,
  _quantidade bigint,
  _total_centavos bigint
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_ids uuid[];
  v_total bigint;
BEGIN
  -- a autorização vem antes da trava: quem não pode pagar não segura linha nenhuma
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'comissoes: restrito à dona da loja' USING ERRCODE = '42501';
  END IF;
  IF _professional_id IS NULL OR _ate IS NULL OR _ate > statement_timestamp()
     OR _quantidade IS NULL OR _quantidade < 1 OR _total_centavos IS NULL THEN
    RAISE EXCEPTION 'comissoes: pagamento inválido' USING ERRCODE = '22023';
  END IF;
  IF NOT public.dz23_can_write(_shop_id) THEN
    RAISE EXCEPTION 'shop_read_only' USING ERRCODE = '42501';
  END IF;

  -- o conjunto pago é o conjunto travado, e só ele: nenhuma outra leitura decide o que pagar
  SELECT array_agg(t.id), coalesce(sum(round(t.amount * 100)), 0)::bigint
    INTO v_ids, v_total
    FROM (
      SELECT c.id, c.amount
        FROM public.commissions c
       WHERE c.shop_id = _shop_id
         AND c.professional_id = _professional_id
         AND c.status = 'pending'
         AND c.created_at <= _ate
       ORDER BY c.id
         FOR UPDATE
    ) t;

  IF coalesce(cardinality(v_ids), 0) <> _quantidade OR v_total <> _total_centavos THEN
    RAISE EXCEPTION 'comissoes_mudaram' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.commissions c
     SET status = 'paid',
         paid_at = statement_timestamp(),
         updated_at = statement_timestamp()
   WHERE c.id = ANY (v_ids);

  RETURN jsonb_build_object('pagas', cardinality(v_ids), 'total_centavos', v_total);
END;
$$;

COMMENT ON FUNCTION public.brizu_comissoes_pagar_todas(uuid, uuid, timestamp with time zone, bigint, bigint) IS
  'Brizu: paga todas as comissões pendentes do profissional nascidas até _ate, se a quantidade e o total forem os que a dona confirmou; senão recusa com comissoes_mudaram e não paga nada. Só a dona (42501); parâmetro inválido 22023. PLANO-BRIZU R63.';

-- ── a mesma régua da dona no que já existia ───────────────────────────────────
-- o corpo é o da 20261124001790; muda só a linha da autorização
CREATE OR REPLACE FUNCTION public.dz23_pay_commissions(_commission_ids uuid[])
 RETURNS TABLE(id uuid, status text, paid_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  caller_id uuid := auth.uid();
  requested_count integer;
  matched_count integer;
  shop_count integer;
  target_shop uuid;
BEGIN
  IF caller_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'authentication required';
  END IF;

  SELECT count(*)
    INTO requested_count
    FROM (SELECT DISTINCT value FROM unnest(_commission_ids) AS input(value)) requested;

  IF requested_count = 0 OR requested_count > 500 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid commission selection';
  END IF;

  -- 1ª conferência SEM trava: quem não pode pagar não chega a travar linha
  -- nenhuma (senão um profissional que conhece ids poderia segurar o pagamento
  -- da loja repetindo chamadas recusadas).
  SELECT count(*), count(DISTINCT commission.shop_id), min(commission.shop_id::text)::uuid
    INTO matched_count, shop_count, target_shop
    FROM public.commissions commission
   WHERE commission.id = ANY (_commission_ids);

  -- todos os ids existem e são de UMA loja só; senão recusa tudo
  IF matched_count <> requested_count OR shop_count <> 1 THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'commission selection not authorized';
  END IF;

  -- só a dona dessa loja, principal ou sócia (sem papel de plataforma)
  IF NOT public.brizu_dona_da_loja(target_shop, caller_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'commission selection not authorized';
  END IF;

  -- Stable order prevents deadlocks when two batch requests overlap.
  -- Só as linhas da loja já autorizada.
  PERFORM commission.id
    FROM public.commissions commission
   WHERE commission.id = ANY (_commission_ids)
     AND commission.shop_id = target_shop
   ORDER BY commission.id
   FOR UPDATE;

  -- 2ª conferência COM trava: nada mudou de loja entre a 1ª e a trava
  SELECT count(*)
    INTO matched_count
    FROM public.commissions commission
   WHERE commission.id = ANY (_commission_ids)
     AND commission.shop_id = target_shop;

  IF matched_count <> requested_count THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'commission selection not authorized';
  END IF;

  IF NOT public.dz23_can_write(target_shop) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'shop is read-only';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.commissions commission
     WHERE commission.id = ANY (_commission_ids)
       AND commission.status = 'canceled'
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'canceled commission cannot be paid';
  END IF;

  RETURN QUERY
  UPDATE public.commissions commission
     SET status = 'paid',
         paid_at = COALESCE(commission.paid_at, statement_timestamp()),
         updated_at = statement_timestamp()
   WHERE commission.id = ANY (_commission_ids)
     AND commission.shop_id = target_shop
  RETURNING commission.id, commission.status, commission.paid_at;
END;
$function$;

ALTER POLICY "commissions: owner or assigned professional read" ON public.commissions
  USING (
    public.brizu_dona_da_loja(shop_id, auth.uid())
    OR public.has_role(auth.uid(), 'super_admin'::public.app_role)
    OR EXISTS (
      SELECT 1 FROM public.my_professional_records() mine
       WHERE mine.id = commissions.professional_id AND mine.shop_id = commissions.shop_id
    )
  );

ALTER POLICY "finance entries: primary owner read" ON public.finance_entries
  USING (public.brizu_dona_da_loja(shop_id, auth.uid()) OR public.has_role(auth.uid(), 'super_admin'::public.app_role));
ALTER POLICY "finance entries: primary owner insert" ON public.finance_entries
  WITH CHECK (
    created_by = auth.uid()
    AND (public.brizu_dona_da_loja(shop_id, auth.uid()) OR public.has_role(auth.uid(), 'super_admin'::public.app_role))
    AND (category_id IS NULL OR EXISTS (
      SELECT 1 FROM public.finance_categories category
       WHERE category.id = finance_entries.category_id AND category.shop_id = finance_entries.shop_id
    ))
  );
ALTER POLICY "finance categories: primary owner read" ON public.finance_categories
  USING (public.brizu_dona_da_loja(shop_id, auth.uid()) OR public.has_role(auth.uid(), 'super_admin'::public.app_role));
ALTER POLICY "finance categories: primary owner insert" ON public.finance_categories
  WITH CHECK (public.brizu_dona_da_loja(shop_id, auth.uid()) OR public.has_role(auth.uid(), 'super_admin'::public.app_role));

-- ── profissional com histórico não se apaga ───────────────────────────────────
CREATE FUNCTION private.brizu_profissional_com_historico_nao_se_apaga() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  -- a ficha já está travada aqui: quem grava comissão ou atendimento dela espera (chave
  -- estrangeira), e o que confirmou antes aparece nesta leitura.
  -- Loja que já não existe = exclusão da loja inteira: o histórico sai junto, de propósito
  IF EXISTS (SELECT 1 FROM public.shops s WHERE s.id = OLD.shop_id)
     AND (EXISTS (SELECT 1 FROM public.commissions c WHERE c.professional_id = OLD.id)
          OR EXISTS (SELECT 1 FROM public.appointments a WHERE a.professional_id = OLD.id)) THEN
    RAISE EXCEPTION 'Este profissional tem atendimentos ou comissões no histórico. Desative em vez de excluir.'
      USING ERRCODE = '23503';
  END IF;
  RETURN OLD;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_profissional_com_historico_nao_se_apaga() FROM PUBLIC;

CREATE TRIGGER professionals_05_historico_nao_se_apaga
  BEFORE DELETE ON public.professionals
  FOR EACH ROW EXECUTE FUNCTION private.brizu_profissional_com_historico_nao_se_apaga();

REVOKE ALL ON FUNCTION public.brizu_comissoes_resumo(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.brizu_comissoes_minhas(uuid, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.brizu_comissoes_lista(uuid, uuid, text, timestamp with time zone, uuid, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.brizu_comissoes_pagar_todas(uuid, uuid, timestamp with time zone, bigint, bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_comissoes_resumo(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_comissoes_minhas(uuid, integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_comissoes_lista(uuid, uuid, text, timestamp with time zone, uuid, integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_comissoes_pagar_todas(uuid, uuid, timestamp with time zone, bigint, bigint) TO authenticated, service_role;

COMMIT;
