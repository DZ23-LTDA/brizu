-- Metas do mês por profissional: valor atendido e atendimentos concluídos (decisão da dona, 26/12/2026). A página de
-- planos já prometia. Só acompanhamento: nenhuma meta muda comissão nem gera pagamento.
--
-- 1. private.metas_dos_profissionais: uma linha por mudança, e vale a última. É o registro de quem mudou, e dele sai a
--    "meta anterior" que o profissional vê. As duas metas vazias = a pessoa ficou sem meta. A API não lê nem grava.
-- 2. O realizado é contado na hora, com o preço dos atendimentos concluídos pelo dia do atendimento, igual ao ranking de
--    brizu_relatorio_da_loja (20261124003154). A sessão de pacote tem preço zero no atendimento e entra à parte, com o
--    valor de private.brizu_valor_da_sessao (20261124003179), o mesmo da comissão. A baixa manual conta no dia da baixa.
-- 3. Devolução não desconta: aparece ao lado, só para a dona e a sócia.
-- 4. Quem vê e define tudo é a dona e a sócia (brizu_dona_da_loja, como em Comissões). O profissional lê a própria, pela
--    sessão: a rotina dele não aceita id de ninguém. Administração, gerência e recepção ficam de fora.
-- 5. Mês que acabou, no relógio do estabelecimento, não muda. Dá para definir o mês corrente e o seguinte.
-- 6. Plano sem metas_faturamento (gratuito ou vencido): a dona consulta e não muda.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE private.metas_dos_profissionais (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  professional_id uuid NOT NULL REFERENCES public.professionals (id) ON DELETE CASCADE,
  mes date NOT NULL CHECK (extract(day FROM mes) = 1),
  valor_centavos integer CHECK (valor_centavos > 0),
  atendimentos integer CHECK (atendimentos BETWEEN 1 AND 9999),
  definida_em timestamp with time zone NOT NULL DEFAULT now(),
  definida_por uuid REFERENCES auth.users (id) ON DELETE SET NULL
);
COMMENT ON TABLE private.metas_dos_profissionais IS
  'Metas do mês por profissional, uma linha por mudança; vale a de maior id. Só as rotinas do banco leem e gravam.';
CREATE INDEX metas_dos_profissionais_vigente_idx ON private.metas_dos_profissionais (professional_id, mes, id DESC);
CREATE INDEX metas_dos_profissionais_definida_por_idx ON private.metas_dos_profissionais (definida_por)
  WHERE definida_por IS NOT NULL;
ALTER TABLE private.metas_dos_profissionais ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.metas_dos_profissionais FROM PUBLIC, anon, authenticated, service_role;

-- a meta que vale no mês e a anterior a ela, ou NULL sem meta
CREATE FUNCTION private.brizu_meta_vigente(_professional_id uuid, _mes date, _fuso text)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'pg_catalog'
AS $$
  SELECT CASE WHEN v.valor_centavos IS NOT NULL OR v.atendimentos IS NOT NULL THEN
           jsonb_build_object(
             'valor_centavos', v.valor_centavos,
             'atendimentos', v.atendimentos,
             'alterada', CASE WHEN v.id_antes IS NOT NULL THEN
               jsonb_build_object(
                 'dia', to_char(v.definida_em AT TIME ZONE _fuso, 'YYYY-MM-DD'),
                 'antes', jsonb_build_object('valor_centavos', v.valor_antes, 'atendimentos', v.atendimentos_antes))
             END)
         END
    FROM (SELECT m.*, lag(m.id) OVER w AS id_antes, lag(m.valor_centavos) OVER w AS valor_antes,
                 lag(m.atendimentos) OVER w AS atendimentos_antes
            FROM private.metas_dos_profissionais m
           WHERE m.professional_id = _professional_id AND m.mes = _mes
          WINDOW w AS (ORDER BY m.id)) v
   ORDER BY v.id DESC
   LIMIT 1
$$;

-- o que cada pessoa fez no mês (regra 2). Quem não fez nada não tem linha
CREATE FUNCTION private.brizu_realizado_no_mes(_shop_id uuid, _mes date, _professional_id uuid DEFAULT NULL)
RETURNS TABLE (professional_id uuid, atendimentos_centavos bigint, sessoes_centavos bigint, atendimentos bigint)
LANGUAGE sql
STABLE
SET search_path TO 'pg_catalog'
AS $$
  WITH janela AS (
    SELECT _mes::timestamp AT TIME ZONE s.timezone AS de, (_mes + interval '1 month') AT TIME ZONE s.timezone AS ate
      FROM public.shops s WHERE s.id = _shop_id
  ), feitos AS (
    -- preço inválido (NaN ou infinito) conta 0, como no relatório
    SELECT a.professional_id,
           CASE WHEN a.price > '-Infinity' AND a.price < 'Infinity' THEN round(a.price * 100)::bigint ELSE 0 END AS preco,
           CASE WHEN coalesce(a.price, 0) = 0 THEN private.brizu_valor_da_sessao(s.client_package_id, s.numero) END AS sessao
      FROM janela j
      JOIN public.appointments a ON a.shop_id = _shop_id AND a.starts_at >= j.de AND a.starts_at < j.ate
      LEFT JOIN private.sessoes_atendidas_do_pacote s ON s.appointment_id = a.id
     WHERE a.status = 'completed'
    UNION ALL
    -- "Usar sessão", sem agendamento
    SELECT s.professional_id, 0, private.brizu_valor_da_sessao(s.client_package_id, s.numero)
      FROM janela j
      JOIN private.sessoes_atendidas_do_pacote s ON s.criada_em >= j.de AND s.criada_em < j.ate
      JOIN public.client_packages cp ON cp.id = s.client_package_id AND cp.shop_id = _shop_id
     WHERE s.appointment_id IS NULL
  )
  SELECT f.professional_id, sum(f.preco)::bigint, coalesce(sum(f.sessao), 0)::bigint, count(*)
    FROM feitos f
   WHERE f.professional_id IS NOT NULL AND (_professional_id IS NULL OR f.professional_id = _professional_id)
   GROUP BY f.professional_id
$$;

-- por que as metas do mês não mudam, ou NULL. Mês fora da faixa é pedido inválido
CREATE FUNCTION private.brizu_bloqueio_das_metas(_shop_id uuid, _mes date)
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_atual date;
BEGIN
  SELECT date_trunc('month', statement_timestamp() AT TIME ZONE s.timezone)::date INTO v_atual
    FROM public.shops s WHERE s.id = _shop_id;
  IF _mes IS NULL OR extract(day FROM _mes) <> 1 OR _mes > v_atual + interval '1 month' THEN
    RAISE EXCEPTION 'metas: mês inválido' USING ERRCODE = '22023';
  END IF;
  RETURN CASE
    WHEN _mes < v_atual THEN 'mes_encerrado'
    WHEN NOT private.brizu_recurso_liberado(_shop_id, 'metas_faturamento')
         OR public.dz23_can_write(_shop_id) IS NOT TRUE THEN 'plano'
  END;
END;
$$;

CREATE FUNCTION private.brizu_exigir_metas_abertas(_shop_id uuid, _mes date)
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_bloqueio text;
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'metas: restrito à dona' USING ERRCODE = '42501';
  END IF;
  v_bloqueio := private.brizu_bloqueio_das_metas(_shop_id, _mes);
  IF v_bloqueio = 'mes_encerrado' THEN
    RAISE EXCEPTION 'As metas de um mês que já acabou não mudam.' USING ERRCODE = '22023';
  ELSIF v_bloqueio IS NOT NULL THEN
    RAISE EXCEPTION 'shop_read_only' USING ERRCODE = '42501';
  END IF;
END;
$$;

CREATE FUNCTION public.brizu_metas_da_equipe(_shop_id uuid, _mes date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_fuso text;
  v_bloqueio text;
  v_ultimo date := (_mes + interval '1 month')::date - 1;
BEGIN
  IF auth.uid() IS NULL OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'metas: restrito à dona' USING ERRCODE = '42501';
  END IF;
  v_bloqueio := private.brizu_bloqueio_das_metas(_shop_id, _mes);
  SELECT s.timezone INTO v_fuso FROM public.shops s WHERE s.id = _shop_id;

  RETURN (
    WITH realizado AS MATERIALIZED (
      SELECT * FROM private.brizu_realizado_no_mes(_shop_id, _mes)
    ), devolvido AS MATERIALIZED (
      -- só o que tinha contado na meta: devolução de atendimento concluído, pelo dia em que o dinheiro voltou
      SELECT a.professional_id, sum(d.amount_cents)::bigint AS centavos
        FROM public.finance_entries d
        JOIN public.finance_entries r ON r.id = d.devolve_receita_id
        LEFT JOIN public.comandas c ON c.id = r.comanda_id
        JOIN public.appointments a ON a.id = coalesce(r.appointment_id, c.appointment_id) AND a.shop_id = _shop_id
       WHERE d.shop_id = _shop_id AND d.entry_date BETWEEN _mes AND v_ultimo AND a.status = 'completed'
       GROUP BY a.professional_id
    ), ausencias AS MATERIALIZED (
      -- só dias inteiros fora, cortados no mês; bloqueio de algumas horas não é ausência
      SELECT x.professional_id, jsonb_agg(jsonb_build_object('de', x.de, 'ate', x.ate) ORDER BY x.de, x.ate) AS dias
        FROM (SELECT DISTINCT b.professional_id,
                     greatest(i.dia + (i.hora > '00:00')::integer, _mes) AS de,
                     least((b.ends_at AT TIME ZONE v_fuso)::date - 1, v_ultimo) AS ate
                FROM public.barber_schedule_blocks b
               CROSS JOIN LATERAL (SELECT (b.starts_at AT TIME ZONE v_fuso)::date AS dia,
                                          (b.starts_at AT TIME ZONE v_fuso)::time AS hora) i
               WHERE b.shop_id = _shop_id AND b.professional_id IS NOT NULL
                 AND b.starts_at < (v_ultimo + 1)::timestamp AT TIME ZONE v_fuso
                 AND b.ends_at > _mes::timestamp AT TIME ZONE v_fuso) x
       WHERE x.de <= x.ate
       GROUP BY x.professional_id
    ), pessoas AS MATERIALIZED (
      SELECT p.id, p.name, p.active, private.brizu_meta_vigente(p.id, _mes, v_fuso) AS meta,
             private.brizu_meta_vigente(p.id, (_mes - interval '1 month')::date, v_fuso) IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM private.metas_dos_profissionais m WHERE m.professional_id = p.id AND m.mes = _mes)
               AS repetivel
        FROM public.professionals p WHERE p.shop_id = _shop_id
    )
    SELECT jsonb_build_object(
             'mes', _mes,
             'bloqueio', v_bloqueio,
             'repetiveis', count(*) FILTER (WHERE p.active AND p.repetivel AND v_bloqueio IS NULL),
             'profissionais', coalesce(jsonb_agg(jsonb_build_object(
               'id', p.id,
               'nome', p.name,
               'ativo', p.active,
               'meta', p.meta,
               'realizado', jsonb_build_object(
                 'atendimentos_centavos', coalesce(r.atendimentos_centavos, 0),
                 'sessoes_centavos', coalesce(r.sessoes_centavos, 0),
                 'atendimentos', coalesce(r.atendimentos, 0)),
               'devolvido_centavos', coalesce(d.centavos, 0),
               'ausencias', coalesce(f.dias, '[]'::jsonb)
             ) ORDER BY p.name, p.id), '[]'::jsonb))
      FROM pessoas p
      LEFT JOIN realizado r ON r.professional_id = p.id
      LEFT JOIN devolvido d ON d.professional_id = p.id
      LEFT JOIN ausencias f ON f.professional_id = p.id
     -- quem saiu, e o mês que acabou: só quem teve meta, atendimento ou devolução
     WHERE (p.active AND v_bloqueio IS DISTINCT FROM 'mes_encerrado')
        OR p.meta IS NOT NULL OR r.professional_id IS NOT NULL OR d.professional_id IS NOT NULL
  );
END;
$$;

-- a meta deste mês de quem está logado, ou NULL sem meta
CREATE FUNCTION public.brizu_minha_meta(_shop_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT jsonb_build_object(
           'mes', x.mes,
           'meta', x.meta,
           'realizado', jsonb_build_object(
             'atendimentos_centavos', coalesce(r.atendimentos_centavos, 0),
             'sessoes_centavos', coalesce(r.sessoes_centavos, 0),
             'atendimentos', coalesce(r.atendimentos, 0)))
    FROM (SELECT eu.id, eu.active, m.mes, private.brizu_meta_vigente(eu.id, m.mes, s.timezone) AS meta
            FROM public.my_professional_records() eu
            JOIN public.shops s ON s.id = eu.shop_id
           CROSS JOIN LATERAL (SELECT date_trunc('month', statement_timestamp() AT TIME ZONE s.timezone)::date AS mes) m
           WHERE eu.shop_id = _shop_id) x
    LEFT JOIN LATERAL private.brizu_realizado_no_mes(_shop_id, x.mes, x.id) r ON true
   WHERE x.meta IS NOT NULL
   ORDER BY x.active DESC, x.id
   LIMIT 1
$$;

CREATE FUNCTION public.brizu_definir_meta(
  _shop_id uuid, _professional_id uuid, _mes date, _valor_centavos integer DEFAULT NULL, _atendimentos integer DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_valor integer;
  v_atendimentos integer;
BEGIN
  PERFORM private.brizu_exigir_metas_abertas(_shop_id, _mes);
  IF _valor_centavos <= 0 OR _atendimentos NOT BETWEEN 1 AND 9999 THEN
    RAISE EXCEPTION 'metas: valor inválido' USING ERRCODE = '22023';
  END IF;
  -- a ficha travada põe em fila duas mudanças da mesma pessoa
  PERFORM 1 FROM public.professionals p
    WHERE p.id = _professional_id AND p.shop_id = _shop_id AND p.active FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Este profissional não está ativo no estabelecimento.' USING ERRCODE = '22023';
  END IF;
  -- repetir o que já vale (clique duplo, resposta perdida) não é uma mudança
  SELECT m.valor_centavos, m.atendimentos INTO v_valor, v_atendimentos
    FROM private.metas_dos_profissionais m
   WHERE m.professional_id = _professional_id AND m.mes = _mes
   ORDER BY m.id DESC LIMIT 1;
  IF v_valor IS DISTINCT FROM _valor_centavos OR v_atendimentos IS DISTINCT FROM _atendimentos THEN
    INSERT INTO private.metas_dos_profissionais (professional_id, mes, valor_centavos, atendimentos, definida_por)
    VALUES (_professional_id, _mes, _valor_centavos, _atendimentos, auth.uid());
  END IF;
END;
$$;

CREATE FUNCTION public.brizu_repetir_metas(_shop_id uuid, _mes date)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_quantas integer;
BEGIN
  PERFORM private.brizu_exigir_metas_abertas(_shop_id, _mes);
  PERFORM 1 FROM public.professionals p WHERE p.shop_id = _shop_id AND p.active ORDER BY p.id FOR NO KEY UPDATE;
  -- só para quem a dona ainda não decidiu neste mês: nem a meta definida é trocada, nem a que ela tirou volta
  INSERT INTO private.metas_dos_profissionais (professional_id, mes, valor_centavos, atendimentos, definida_por)
  SELECT p.id, _mes, (a.meta ->> 'valor_centavos')::integer, (a.meta ->> 'atendimentos')::integer, auth.uid()
    FROM public.professionals p
    -- o fuso só decide o dia da última mudança, que a cópia não leva
   CROSS JOIN LATERAL (SELECT private.brizu_meta_vigente(p.id, (_mes - interval '1 month')::date, 'UTC') AS meta) a
   WHERE p.shop_id = _shop_id AND p.active AND a.meta IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM private.metas_dos_profissionais m WHERE m.professional_id = p.id AND m.mes = _mes);
  GET DIAGNOSTICS v_quantas = ROW_COUNT;
  RETURN v_quantas;
END;
$$;

COMMENT ON FUNCTION public.brizu_metas_da_equipe(uuid, date) IS
  'Metas do mês e o realizado de cada profissional, em ordem de nome. Só a dona e a sócia (42501).';
COMMENT ON FUNCTION public.brizu_minha_meta(uuid) IS
  'A meta do mês corrente de quem está logado e o realizado, ou NULL. Não aceita id de profissional.';
COMMENT ON FUNCTION public.brizu_definir_meta(uuid, uuid, date, integer, integer) IS
  'Define, muda ou tira (as duas vazias) a meta do mês de um profissional. Só a dona e a sócia (42501), em mês aberto.';
COMMENT ON FUNCTION public.brizu_repetir_metas(uuid, date) IS
  'Copia a meta do mês anterior para os ativos ainda sem decisão neste mês e devolve quantas. Só a dona e a sócia (42501), em mês aberto.';

REVOKE ALL ON FUNCTION private.brizu_meta_vigente(uuid, date, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_realizado_no_mes(uuid, date, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_bloqueio_das_metas(uuid, date) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_exigir_metas_abertas(uuid, date) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_metas_da_equipe(uuid, date) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.brizu_minha_meta(uuid) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.brizu_definir_meta(uuid, uuid, date, integer, integer) FROM PUBLIC, anon, service_role;
REVOKE ALL ON FUNCTION public.brizu_repetir_metas(uuid, date) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_metas_da_equipe(uuid, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_minha_meta(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_definir_meta(uuid, uuid, date, integer, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_repetir_metas(uuid, date) TO authenticated;

COMMIT;
