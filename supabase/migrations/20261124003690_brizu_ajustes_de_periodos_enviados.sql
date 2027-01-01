-- 20261124003690_brizu_ajustes_de_periodos_enviados.sql
-- Parte DEPOIS da 003628 (cupom). A guarda confere que o corpo em vigor tem a 003628.
--
-- "Ajustes de períodos já enviados" ao contador (item 1.294). Depois que a dona baixa o arquivo de
-- um período, uma venda que muda de competência (estorno, correção, cancelamento, lançamento
-- tardio) deixava o período entregue desatualizado sem aviso. Agora cada download guarda o RETRATO
-- do que levou (sem dado de cliente) e a tela aponta os períodos que mudaram, desde quando e por
-- qual lançamento, com opção de baixar de novo.
--
-- Arquitetura — UM cálculo só (condição do orquestrador): o jsonb é montado A PARTIR das linhas,
-- nunca uma segunda leitura do livro (duas leituras divergiriam em silêncio).
--   * private.brizu_linhas_do_contador  — FONTE ÚNICA: uma linha por registro, com o id interno, o
--     valor recebido (comparável) e os campos informativos (categoria, descrição, cupom, profissional,
--     bruto/devolvido, ordenação). O cupom é informativo (não muda o recebido). Vale estende ESTA.
--   * private.brizu_livro_do_contador  — agrega a fonte única no jsonb PÚBLICO idêntico ao de hoje
--     (uma chamada, materializada). É o que o envelope devolve.
--   * public.brizu_exportar_para_o_contador (ENVELOPE) — mantém permissão, limite 5/h, login
--     recente, audit_logs e e-mail EXATOS; passa a chamar brizu_livro_do_contador, gravar o retrato
--     (subconjunto comparável, SEM PII) e devolver o mesmo JSON. [a ESCREVER]
--   * public.brizu_ajustes_do_contador  — lê o retrato do ÚLTIMO download de cada período e compara
--     com o subconjunto comparável de brizu_linhas_do_contador de hoje; papel próprio, SEM login
--     recente. [a ESCREVER]
-- registro_id é INTERNO: não sai no JSON nem no CSV. Desfazer: volta ao corpo COM a 003628, exato.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- ───────── guarda de dependência: o corpo em vigor tem de ser o da 003598 COM a 003628 ─────────
DO $guarda$
DECLARE
  v_def text;
BEGIN
  IF to_regprocedure('public.brizu_exportar_para_o_contador(uuid, date, date)') IS NULL THEN
    RAISE EXCEPTION '3690: falta a 20261124003598 (exportar para o contador)';
  END IF;
  v_def := pg_get_functiondef('public.brizu_exportar_para_o_contador(uuid, date, date)'::regprocedure);
  -- marcadores que SÓ a 003628 (cupom) introduz; sem eles a extração partiria do corpo errado
  IF position('desconto_centavos' in v_def) = 0
     OR position('descontos_dados_centavos' in v_def) = 0
     OR position($$'cheio'$$ in v_def) = 0 THEN
    RAISE EXCEPTION '3690: aplique antes a 20261124003628 (contador mostra o desconto); o corpo em vigor não a contém';
  END IF;
  -- marcador da 003606 (notas do mês): a receita de comanda leva a chave 'nota'. A extração tem de reproduzi-la,
  -- senão o arquivo do contador perderia a nota (a 003606 é anterior à 003628 e faz parte do corpo em vigor)
  IF position('brizu_nota_no_arquivo' in v_def) = 0 THEN
    RAISE EXCEPTION '3690: aplique antes a 20261124003606 (notas do mês); o corpo em vigor não traz a nota no arquivo';
  END IF;
  IF to_regclass('private.brizu_pagamentos_de_comissao') IS NULL THEN
    RAISE EXCEPTION '3690: falta private.brizu_pagamentos_de_comissao (003555)';
  END IF;
  IF to_regprocedure('private.brizu_nota_no_arquivo(uuid, uuid)') IS NULL THEN
    RAISE EXCEPTION '3690: falta private.brizu_nota_no_arquivo (003606)';
  END IF;
END $guarda$;

-- ───────────────────────── tabelas do retrato ─────────────────────────
CREATE TABLE private.brizu_arquivos_do_contador (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  numero bigint GENERATED ALWAYS AS IDENTITY,  -- ordem dos arquivos do estabelecimento
  de date NOT NULL,
  ate date NOT NULL CHECK (ate >= de),
  quem uuid,                                   -- quem baixou (actor); nulo se a conta sumir
  criado_em timestamp with time zone NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX brizu_arquivos_do_contador_loja_idx
  ON private.brizu_arquivos_do_contador (shop_id, numero DESC);
CREATE INDEX brizu_arquivos_do_contador_periodo_idx
  ON private.brizu_arquivos_do_contador (shop_id, de, ate, numero DESC);
ALTER TABLE private.brizu_arquivos_do_contador ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_arquivos_do_contador FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_arquivos_do_contador IS
  'Cada arquivo do contador baixado (baixado = enviado): loja, período e quando. O conteúdo está em brizu_retrato_do_contador (20261124003690, item 1.294).';

CREATE TABLE private.brizu_retrato_do_contador (
  arquivo_id uuid NOT NULL REFERENCES private.brizu_arquivos_do_contador (id) ON DELETE CASCADE,
  origem text NOT NULL CHECK (origem IN ('livro', 'comissao', 'comissao_paga')),
  registro_id uuid NOT NULL,       -- interno: livro=finance_entries.id; comissao=commissions.id; comissao_paga=pagamento.id
  dia date NOT NULL,
  tipo text NOT NULL,
  forma text NOT NULL DEFAULT '',
  centavos bigint NOT NULL,        -- o valor recebido/comparável (líquido, no caso de comissao_paga)
  atendimento text,                -- 8 chars, só para a dona achar o lançamento
  comanda text,                    -- 8 chars
  PRIMARY KEY (arquivo_id, origem, registro_id)
);
ALTER TABLE private.brizu_retrato_do_contador ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_retrato_do_contador FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_retrato_do_contador IS
  'O que cada download do contador levou, por lançamento: origem, dia, tipo, forma e centavos recebidos. Sem dado de cliente. Base dos ajustes de períodos já enviados (20261124003690, item 1.294).';

-- ───────────── FONTE ÚNICA: linhas do contador (comparável + informativo + ordenação) ─────────────
-- Uma linha por registro. As colunas comparáveis (origem, registro_id, dia, tipo, forma, centavos,
-- atendimento, comanda) alimentam o retrato e os ajustes; as informativas (categoria, descricao,
-- desconto, cheio via centavos+desconto, profissional, paga/paga_em, bruto/devolvido) e a ordenação
-- (ord, mais kind/devolve para os totais) alimentam SÓ o jsonb. O cupom é informativo: não muda
-- 'centavos' (recebido). WHERE idênticos aos do cômputo em vigor (003598 + 003628).
CREATE FUNCTION private.brizu_linhas_do_contador(_shop_id uuid, _de date, _ate date)
RETURNS TABLE(
  origem text, registro_id uuid, ord timestamp with time zone, dia date, tipo text,
  kind text, devolve boolean, forma text, categoria text, descricao text,
  centavos bigint, desconto bigint, atendimento_id uuid, comanda_id uuid,
  profissional text, paga boolean, paga_em date, bruto bigint, devolvido bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  -- livro: finance_entries no período, menos os pagamentos de comissão (vão em comissao_paga)
  SELECT 'livro', f.id, f.created_at, f.entry_date,
         CASE WHEN f.devolve_receita_id IS NOT NULL AND f.external_ref LIKE 'contestacao:%' THEN 'contestacao'
              WHEN f.devolve_receita_id IS NOT NULL THEN 'devolucao'
              WHEN f.kind = 'income' THEN 'receita'
              ELSE 'despesa' END,
         f.kind, f.devolve_receita_id IS NOT NULL,
         f.payment_method,
         k.name,
         CASE WHEN f.kind = 'expense' AND f.devolve_receita_id IS NULL THEN f.description END,
         f.amount_cents,
         d.desconto,
         coalesce(f.appointment_id, r.appointment_id),
         coalesce(f.comanda_id, r.comanda_id),
         NULL::text, NULL::boolean, NULL::date, NULL::bigint, NULL::bigint
    FROM public.finance_entries f
    LEFT JOIN public.finance_categories k ON k.id = f.category_id AND k.shop_id = f.shop_id
    LEFT JOIN public.finance_entries r ON r.id = f.devolve_receita_id AND r.shop_id = f.shop_id
    LEFT JOIN public.comandas cm ON cm.id = f.comanda_id AND cm.shop_id = f.shop_id
    LEFT JOIN public.appointments ap ON ap.id = coalesce(f.appointment_id, cm.appointment_id) AND ap.shop_id = f.shop_id
    CROSS JOIN LATERAL (
      SELECT CASE
               WHEN f.kind <> 'income' OR f.devolve_receita_id IS NOT NULL THEN 0
               WHEN cm.id IS NOT NULL THEN coalesce(cm.discount_cents, 0) + CASE WHEN EXISTS (SELECT 1 FROM public.comanda_items i WHERE i.comanda_id = cm.id AND i.kind = 'service' AND i.service_id = ap.service_id) THEN coalesce(ap.desconto_cents, 0) ELSE 0 END
               ELSE coalesce(ap.desconto_cents, 0)
             END AS desconto) AS d
   WHERE f.shop_id = _shop_id
     AND f.entry_date BETWEEN _de AND _ate
     AND NOT EXISTS (SELECT 1 FROM private.brizu_pagamentos_de_comissao p WHERE p.lancamento_id = f.id)
  UNION ALL
  -- comissoes (pending/paid) pela data de criação no fuso
  SELECT 'comissao', c.id, c.created_at, (c.created_at AT TIME ZONE s.timezone)::date, 'comissao',
         NULL, false,
         NULL,
         NULL,
         NULL,
         pg_catalog.round(c.amount * 100)::bigint,
         0,
         c.appointment_id,
         NULL,
         pr.name, c.status = 'paid',
         CASE WHEN c.status = 'paid' THEN (c.paid_at AT TIME ZONE s.timezone)::date END,
         NULL, NULL
    FROM public.shops s
    JOIN public.commissions c ON c.shop_id = s.id
    LEFT JOIN public.professionals pr ON pr.id = c.professional_id AND pr.shop_id = c.shop_id
   WHERE s.id = _shop_id
     AND c.status IN ('pending', 'paid')
     AND c.created_at >= _de::timestamp AT TIME ZONE s.timezone
     AND c.created_at < (_ate + 1)::timestamp AT TIME ZONE s.timezone
  UNION ALL
  -- comissoes pagas pela data do lançamento (entry_date); líquido = f.amount_cents; ord = pago_em
  SELECT 'comissao_paga', p.id, p.pago_em, f.entry_date, 'comissao_paga',
         NULL, false,
         NULL,
         NULL,
         NULL,
         f.amount_cents,
         0,
         NULL,
         NULL,
         pr.name, NULL, NULL,
         p.total_cents, p.devolvida_cents
    FROM private.brizu_pagamentos_de_comissao p
    JOIN public.finance_entries f ON f.id = p.lancamento_id AND f.shop_id = _shop_id
    LEFT JOIN public.professionals pr ON pr.id = p.profissional_id AND pr.shop_id = _shop_id
   WHERE p.shop_id = _shop_id
     AND f.entry_date BETWEEN _de AND _ate;
$$;
REVOKE ALL ON FUNCTION private.brizu_linhas_do_contador(uuid, date, date) FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.brizu_linhas_do_contador(uuid, date, date) IS
  'Fonte única das linhas do arquivo do contador: comparáveis (id interno, recebido) e informativas (cupom, profissional, etc.). O livro (jsonb) e o retrato saem daqui; o cupom é informativo. Sem cerimônia, sem gravar (20261124003690).';

-- ───────────── brizu_livro_do_contador: AGREGA a fonte única (uma chamada) no jsonb de hoje ─────────────
-- Ordenação por (dia, ord, registro_id) reproduz as três ordens do cômputo em vigor. forma/categoria/
-- descricao vão como estão (nuláveis) — byte a byte igual ao de hoje. Prova E1/E2.
CREATE FUNCTION private.brizu_livro_do_contador(_shop_id uuid, _de date, _ate date)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH x AS MATERIALIZED (
    SELECT * FROM private.brizu_linhas_do_contador(_shop_id, _de, _ate)
  )
  SELECT pg_catalog.jsonb_build_object(
    'lancamentos', coalesce((
      SELECT pg_catalog.jsonb_agg((pg_catalog.jsonb_build_object(
               'dia', x.dia, 'tipo', x.tipo, 'categoria', x.categoria, 'descricao', x.descricao,
               'forma', x.forma, 'centavos', x.centavos,
               'atendimento', pg_catalog.left(x.atendimento_id::text, 8), 'comanda', pg_catalog.left(x.comanda_id::text, 8),
               'cheio', (x.centavos + x.desconto), 'desconto', x.desconto
             )
             -- a receita de comanda leva a nota (003606); informativa, idêntica ao corpo em vigor (não entra no retrato)
             || CASE WHEN x.tipo = 'receita' AND x.comanda_id IS NOT NULL
                     THEN pg_catalog.jsonb_build_object('nota', private.brizu_nota_no_arquivo(_shop_id, x.comanda_id))
                     ELSE '{}'::jsonb END) ORDER BY x.dia, x.ord, x.registro_id)
        FROM x WHERE x.origem = 'livro'), '[]'::jsonb),
    'comissoes', coalesce((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'dia', x.dia, 'profissional', x.profissional, 'centavos', x.centavos, 'paga', x.paga,
               'paga_em', x.paga_em, 'atendimento', pg_catalog.left(x.atendimento_id::text, 8)
             ) ORDER BY x.dia, x.ord, x.registro_id)
        FROM x WHERE x.origem = 'comissao'), '[]'::jsonb),
    'comissoes_pagas', coalesce((
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'dia', x.dia, 'profissional', x.profissional,
               'bruto', x.bruto, 'devolvido', x.devolvido, 'liquido', x.centavos
             ) ORDER BY x.dia, x.ord, x.registro_id)
        FROM x WHERE x.origem = 'comissao_paga'), '[]'::jsonb),
    'totais', pg_catalog.jsonb_build_object(
      'receitas_centavos', (SELECT coalesce(pg_catalog.sum(x.centavos) FILTER (WHERE x.kind = 'income'), 0)::bigint FROM x),
      'despesas_centavos', (SELECT coalesce(pg_catalog.sum(x.centavos) FILTER (WHERE x.kind = 'expense'), 0)::bigint FROM x),
      'devolucoes_centavos', (SELECT coalesce(pg_catalog.sum(x.centavos) FILTER (WHERE x.devolve), 0)::bigint FROM x),
      'comissoes_centavos', (SELECT coalesce(pg_catalog.sum(x.centavos) FILTER (WHERE x.origem = 'comissao'), 0)::bigint FROM x),
      'comissoes_pagas_centavos', (SELECT coalesce(pg_catalog.sum(x.centavos) FILTER (WHERE x.origem = 'comissao_paga'), 0)::bigint FROM x),
      'descontos_dados_centavos', (SELECT coalesce(pg_catalog.sum(x.desconto) FILTER (WHERE x.kind = 'income'), 0)::bigint FROM x)));
$$;
REVOKE ALL ON FUNCTION private.brizu_livro_do_contador(uuid, date, date) FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.brizu_livro_do_contador(uuid, date, date) IS
  'O livro do contador do período (o mesmo jsonb que a exportação devolve), agregado da fonte única brizu_linhas_do_contador. Sem cerimônia e sem gravar (20261124003690).';

-- ───────────── ENVELOPE: brizu_exportar_para_o_contador mantém a cerimônia, chama a subfunção e grava o retrato ─────────────
-- Cerimônia IDÊNTICA à 003598 (permissão, login recente, período, advisory lock, limite 5/h, audit_logs,
-- e-mail). Passa a: confirmar a posse APÓS o lock, ler o jsonb da subfunção, derivar v_quantos do tamanho
-- dos arrays, e — havendo linhas — gravar o arquivo + o retrato (subconjunto comparável, sem PII). Devolve
-- o mesmo JSON de hoje. EXECUTE inalterado (só authenticated).
CREATE OR REPLACE FUNCTION public.brizu_exportar_para_o_contador(_shop_id uuid, _de date, _ate date)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET statement_timeout = '60s'
AS $$
DECLARE
  v_quem constant uuid := auth.uid();
  v_quantos integer;
  v_resposta jsonb;
BEGIN
  IF v_quem IS NULL OR public.brizu_dona_da_loja(_shop_id, v_quem) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF private.brizu_login_recente() IS NOT TRUE THEN
    RAISE EXCEPTION 'LOGIN_RECENTE_NECESSARIO' USING ERRCODE = 'P0001';
  END IF;
  IF _de IS NULL OR _ate IS NULL OR NOT pg_catalog.isfinite(_de) OR NOT pg_catalog.isfinite(_ate) OR _de > _ate THEN
    RAISE EXCEPTION 'PERIODO_INVALIDO' USING ERRCODE = '22023';
  END IF;
  IF _ate - _de > 365 THEN
    RAISE EXCEPTION 'PERIODO_LONGO' USING ERRCODE = '22023';
  END IF;

  -- dois pedidos juntos da mesma pessoa: o segundo espera e já conta o registro do primeiro
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('exportar-contador:' || _shop_id::text || ':' || v_quem::text, 0));
  IF (SELECT pg_catalog.count(*)
        FROM public.audit_logs a
       WHERE a.shop_id = _shop_id
         AND a.actor_id = v_quem
         AND a.action = 'financeiro.exportado'
         AND a.created_at > pg_catalog.clock_timestamp() - interval '1 hour') >= 5 THEN
    RAISE EXCEPTION 'LIMITE_DE_EXPORTACOES' USING ERRCODE = 'P0001';
  END IF;

  -- a posse pode ter mudado durante a espera do lock: confere de novo antes de ler (não devolve "vazio" falso)
  IF public.brizu_dona_da_loja(_shop_id, v_quem) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  -- baixado = enviado. Grava o arquivo e o retrato, conta e monta o livro num ÚNICO comando (um só
  -- instantâneo, mesmo em READ COMMITTED): as linhas são materializadas UMA vez (x) para o retrato e a
  -- contagem, e brizu_livro as relê no MESMO instantâneo para o JSON. São duas avaliações, não duas
  -- leituras divergentes: brizu_linhas e brizu_livro são STABLE e usam o instantâneo deste comando, e os
  -- INSERT daqui gravam em tabelas que elas não leem. Assim (1) o arquivo devolvido e o retrato nunca
  -- divergem — um lançamento que entre entre dois comandos não fica num sem o outro, o ajuste-fantasma
  -- que a tela evita; e (2) a nota do arquivo (cara) NÃO roda em dobro: brizu_livro é chamado uma vez só.
  -- A nota é INFORMATIVA: vai só ao JSON, nunca ao retrato nem às colunas comparáveis; e
  -- brizu_nota_no_arquivo também é STABLE, então a nota sai do mesmo instantâneo (não fica mais nova que o
  -- resto do arquivo). Só o comparável vai ao retrato (sem nome/telefone/descrição). Sem linha, o WHERE
  -- EXISTS não grava nada e o livro vazio é devolvido.
  WITH x AS MATERIALIZED (
    SELECT * FROM private.brizu_linhas_do_contador(_shop_id, _de, _ate)
  ), arquivo AS (
    INSERT INTO private.brizu_arquivos_do_contador (shop_id, de, ate, quem)
    SELECT _shop_id, _de, _ate, v_quem WHERE EXISTS (SELECT 1 FROM x)
    RETURNING id
  ), retrato AS (
    INSERT INTO private.brizu_retrato_do_contador
           (arquivo_id, origem, registro_id, dia, tipo, forma, centavos, atendimento, comanda)
    SELECT (SELECT id FROM arquivo), l.origem, l.registro_id, l.dia, l.tipo, coalesce(l.forma, ''), l.centavos,
           pg_catalog.left(l.atendimento_id::text, 8), pg_catalog.left(l.comanda_id::text, 8)
      FROM x l
    RETURNING 1
  )
  SELECT private.brizu_livro_do_contador(_shop_id, _de, _ate),
         (SELECT pg_catalog.count(*)::integer FROM x)
    INTO v_resposta, v_quantos;

  -- sem linha: nada foi gravado (o WHERE EXISTS acima não inseriu); devolve o livro vazio
  IF v_quantos = 0 THEN
    RETURN v_resposta;
  END IF;

  INSERT INTO public.audit_logs (shop_id, actor_id, action, entity_type, metadata, created_at)
  VALUES (_shop_id, v_quem, 'financeiro.exportado', 'finance_entries',
          pg_catalog.jsonb_build_object('de', _de, 'ate', _ate, 'quantidade', v_quantos),
          pg_catalog.clock_timestamp());

  -- a dona recebe quem, quando e qual período, também quando a saída foi pela conta dela
  INSERT INTO private.brizu_avisos_por_email (user_id, tipo, dados)
  SELECT s.owner_id, 'financeiro.exportado',
         pg_catalog.jsonb_build_object(
           'estabelecimento', s.name, 'fuso', s.timezone, 'quando', pg_catalog.clock_timestamp(), 'quantidade', v_quantos,
           'de', _de, 'ate', _ate, 'pela_dona', s.owner_id = v_quem,
           'quem', (SELECT p.full_name FROM public.profiles p WHERE p.id = v_quem))
    FROM public.shops s
   WHERE s.id = _shop_id AND s.owner_id IS NOT NULL;

  RETURN v_resposta;
END;
$$;

COMMENT ON FUNCTION public.brizu_exportar_para_o_contador(uuid, date, date) IS
  'Receitas, despesas, devoluções e comissões do período (dias no relógio do estabelecimento, as duas pontas incluídas) para o arquivo do contador. Cada receita leva o valor cheio, o desconto e o recebido (só o recebido soma; o desconto da loja nunca fica invisível). Só a dona e a sócia, com login dos últimos 15 minutos; grava o registro, o retrato do que levou e avisa a dona por e-mail. 5 por hora, por pessoa e estabelecimento.';
REVOKE ALL ON FUNCTION public.brizu_exportar_para_o_contador(uuid, date, date) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_exportar_para_o_contador(uuid, date, date) TO authenticated;

-- ───────────── brizu_ajustes_do_contador: períodos já enviados que mudaram ─────────────
-- Papel próprio (dona/sócia), SEM login recente: mostra só período, dia e valor. Para cada período,
-- usa o ÚLTIMO download com retrato e compara com brizu_linhas_do_contador de hoje (por origem+id
-- interno, que distingue corrigido/mudou de saiu/entrou). Só lista os que mudaram. Períodos baixados
-- antes desta migração (só em audit_logs, sem retrato) entram como comparavel=false ("não dá para
-- comparar"), nunca "sem mudanças". "Desde quando" é a competência (dia); mudou_de_dia traz dia_novo.
CREATE FUNCTION public.brizu_ajustes_do_contador(_shop_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET statement_timeout = '60s'
AS $$
DECLARE
  v_quem constant uuid := auth.uid();
  v_resposta jsonb;
BEGIN
  IF v_quem IS NULL OR public.brizu_dona_da_loja(_shop_id, v_quem) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  WITH ultimos AS (
    -- o último download (maior numero) de cada período (de, ate)
    SELECT DISTINCT ON (a.de, a.ate) a.id, a.de, a.ate, a.criado_em
      FROM private.brizu_arquivos_do_contador a
     WHERE a.shop_id = _shop_id
     ORDER BY a.de, a.ate, a.numero DESC
  ),
  com_retrato AS (
    SELECT u.de, u.ate, u.criado_em AS baixado_em, aj.ajustes, aj.tot
      FROM ultimos u
      LEFT JOIN LATERAL (
        SELECT
          pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
            'origem', d.origem, 'codigo', d.codigo, 'dia', d.dia, 'tipo', d.tipo,
            'forma', nullif(d.forma, ''), 'centavos', d.centavos, 'motivo', d.motivo, 'dia_novo', d.dia_novo
          ) ORDER BY d.dia, d.origem, d.codigo) AS ajustes,
          pg_catalog.jsonb_build_object(
            'receitas_centavos', coalesce(pg_catalog.sum(d.centavos) FILTER (WHERE d.tipo = 'receita'), 0)::bigint,
            'despesas_centavos', coalesce(pg_catalog.sum(d.centavos) FILTER (WHERE d.tipo IN ('despesa', 'devolucao', 'contestacao')), 0)::bigint,
            'comissoes_centavos', coalesce(pg_catalog.sum(d.centavos) FILTER (WHERE d.tipo = 'comissao'), 0)::bigint,
            'comissoes_pagas_centavos', coalesce(pg_catalog.sum(d.centavos) FILTER (WHERE d.tipo = 'comissao_paga'), 0)::bigint) AS tot
        FROM (
          SELECT coalesce(h.origem, r.origem) AS origem,
                 coalesce(nullif(h.atendimento, ''), h.comanda, nullif(r.atendimento, ''), r.comanda) AS codigo,
                 coalesce(h.tipo, r.tipo) AS tipo,
                 coalesce(h.forma, r.forma) AS forma,
                 coalesce(r.dia, h.dia) AS dia,
                 CASE WHEN h.registro_id IS NOT NULL AND r.registro_id IS NOT NULL AND h.dia <> r.dia THEN h.dia END AS dia_novo,
                 CASE WHEN r.registro_id IS NULL THEN h.centavos
                      WHEN h.registro_id IS NULL THEN -r.centavos
                      ELSE h.centavos - r.centavos END AS centavos,
                 CASE WHEN r.registro_id IS NULL THEN 'entrou'
                      WHEN h.registro_id IS NULL THEN 'saiu'
                      WHEN h.dia <> r.dia THEN 'mudou_de_dia'
                      ELSE 'corrigido' END AS motivo
            FROM (SELECT origem, registro_id, dia, tipo, coalesce(forma, '') AS forma, centavos,
                         pg_catalog.left(atendimento_id::text, 8) AS atendimento,
                         pg_catalog.left(comanda_id::text, 8) AS comanda
                    FROM private.brizu_linhas_do_contador(_shop_id, u.de, u.ate)) h
            -- o retrato é PRÉ-FILTRADO pelo arquivo deste período (u.id) ANTES do FULL JOIN: num FULL JOIN,
            -- uma condição de arquivo no ON não filtra — as linhas de retrato de OUTROS arquivos (outras
            -- lojas, ou um download anterior do mesmo período) apareceriam como "saiu" não-casadas. Filtrando
            -- antes, só o retrato deste arquivo participa, e o não-casado é "saiu"/"entrou" de verdade.
            FULL JOIN (SELECT origem, registro_id, dia, tipo, coalesce(forma, '') AS forma, centavos,
                              atendimento, comanda
                         FROM private.brizu_retrato_do_contador WHERE arquivo_id = u.id) r
              -- o TIPO entra na chave de propósito: um lançamento que muda de tipo (receita<->despesa,
              -- devolução, contestação) NÃO casa, então SAI do tipo enviado (saiu, -r.centavos no lado
              -- antigo) e ENTRA no tipo de hoje (entrou, +h.centavos no lado novo), em duas linhas, com
              -- valor e nunca R$ 0. Assim os totais por lado (sum por d.tipo, abaixo) ficam certos mesmo
              -- quando o valor não muda: hoje-no-tipo-de-hoje menos enviado-no-tipo-enviado.
              ON r.origem = h.origem AND r.registro_id = h.registro_id
                 AND r.tipo = h.tipo
           -- o que invalida o período e pede novo download: o lançamento entrou ou saiu (inclui a troca de
           -- tipo, que vira saiu+entrou pela chave acima), ou mudou a competência (dia), o valor recebido
           -- (centavos) ou a forma de pagamento. Campos só informativos (categoria, descrição, nota,
           -- profissional) e valores que não alteram o recebido não disparam; a comissão que é paga aparece
           -- como "entrou" no eixo comissao_paga quando o pagamento é lançado (é lá que o caixa muda), não
           -- pela situação da comissão em competência.
           WHERE h.registro_id IS NULL
              OR r.registro_id IS NULL
              OR h.dia <> r.dia
              OR h.centavos <> r.centavos
              OR h.forma <> r.forma
        ) d
      ) aj ON true
  ),
  sem_retrato AS (
    -- períodos exportados só no passado (audit_logs) que não têm nenhum arquivo/retrato
    SELECT (a.metadata ->> 'de')::date AS de, (a.metadata ->> 'ate')::date AS ate,
           pg_catalog.max(a.created_at) AS baixado_em
      FROM public.audit_logs a
     WHERE a.shop_id = _shop_id AND a.action = 'financeiro.exportado'
       AND (a.metadata ? 'de') AND (a.metadata ? 'ate')
       AND NOT EXISTS (SELECT 1 FROM private.brizu_arquivos_do_contador f
                        WHERE f.shop_id = _shop_id
                          AND f.de = (a.metadata ->> 'de')::date
                          AND f.ate = (a.metadata ->> 'ate')::date)
     GROUP BY 1, 2
  )
  SELECT pg_catalog.jsonb_build_object('periodos', coalesce((
           SELECT pg_catalog.jsonb_agg(t.p ORDER BY t.baixado_em DESC)
             FROM (
               SELECT pg_catalog.jsonb_build_object(
                        'de', c.de, 'ate', c.ate, 'baixado_em', c.baixado_em, 'comparavel', true,
                        'ajustes', c.ajustes, 'totais_ajustes', c.tot) AS p, c.baixado_em
                 FROM com_retrato c
                WHERE c.ajustes IS NOT NULL      -- só os que mudaram
               UNION ALL
               SELECT pg_catalog.jsonb_build_object(
                        'de', s.de, 'ate', s.ate, 'baixado_em', s.baixado_em, 'comparavel', false,
                        'ajustes', '[]'::jsonb, 'totais_ajustes', NULL) AS p, s.baixado_em
                 FROM sem_retrato s
             ) t), '[]'::jsonb))
    INTO v_resposta;

  RETURN v_resposta;
END;
$$;
COMMENT ON FUNCTION public.brizu_ajustes_do_contador(uuid) IS
  'Períodos já enviados ao contador que mudaram desde o último download: o que entrou, saiu, mudou de dia ou foi corrigido, por lançamento, com os totais dos ajustes. Só a dona e a sócia; não pede login recente. Download anterior ao recurso (sem retrato) aparece como "não dá para comparar" (20261124003690, item 1.294).';
REVOKE ALL ON FUNCTION public.brizu_ajustes_do_contador(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_ajustes_do_contador(uuid) TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
-- FIM. (a seguir, fora desta migração: rollback exato, pré/pós-voo, types.ts, camada TS, tela, testes, ensaios)
