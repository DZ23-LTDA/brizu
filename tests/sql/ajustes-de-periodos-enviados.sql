-- Ajustes de períodos já enviados ao contador (item 1.294, 20261124003690).
--
-- Depois que a dona baixa o arquivo de um período, guarda-se o RETRATO do que levou (sem dado de
-- cliente) e a tela aponta os períodos já baixados que mudaram (venda que muda de mês, estorno,
-- correção, cancelamento, lançamento tardio), desde quando e por qual lançamento.
--
-- Prova:
--   * EXTRAÇÃO não muda o JSON: o envelope public.brizu_exportar_para_o_contador devolve EXATAMENTE
--     o mesmo jsonb que private.brizu_livro_do_contador (sem cerimônia, sem gravar) — E2;
--   * UM cálculo só: o livro (jsonb) é consistente com a fonte private.brizu_linhas_do_contador —
--     mesma contagem de linhas e mesma soma de centavos por origem (a condição do orquestrador);
--   * o retrato é gravado a cada download (baixado = enviado), só o comparável, SEM PII;
--   * os ajustes: venda que sai do mês (saiu), que entra (entrou), que muda de dia (mudou_de_dia),
--     que tem o valor corrigido (corrigido); os totais dos ajustes batem; usa só o ÚLTIMO download
--     de cada período; período sem retrato (baixado antes do recurso) vem comparavel=false, nunca
--     "sem mudanças"; só dona e sócia; não pede login recente; ler NÃO grava audit_logs, não
--     enfileira e-mail nem conta no limite; nada de nome/telefone no retrato nem no retorno.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste:
--   npm run test:db-local
BEGIN;

-- executa um SELECT como um usuário (JWT + role authenticated), capturando erro; login recente por
-- padrão, ou de prova.idade_do_login segundos atrás (igual ao teste do exportador)
CREATE FUNCTION pg_temp.como(_uid uuid, _sql text) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE
  v jsonb;
BEGIN
  PERFORM set_config('request.jwt.claims',
    CASE WHEN _uid IS NULL THEN json_build_object('role', 'authenticated')
         ELSE json_build_object('sub', _uid, 'role', 'authenticated',
           'amr', json_build_array(json_build_object('method', 'password', 'timestamp',
                    extract(epoch FROM clock_timestamp())::bigint - coalesce(nullif(current_setting('prova.idade_do_login', true), ''), '0')::int))) END::text, true);
  SET SESSION AUTHORIZATION authenticator;
  SET LOCAL ROLE authenticated;
  BEGIN
    EXECUTE _sql INTO v;
  EXCEPTION WHEN OTHERS THEN
    v := jsonb_build_object('erro', SQLERRM);
  END;
  RESET ROLE;
  RESET SESSION AUTHORIZATION;
  PERFORM set_config('request.jwt.claims', '', true);
  RETURN v;
END $f$;

CREATE FUNCTION pg_temp.exporta(_uid uuid, _loja uuid, _de date, _ate date) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.como(_uid, format('SELECT public.brizu_exportar_para_o_contador(%L, %L, %L)', _loja, _de, _ate));
$f$;

CREATE FUNCTION pg_temp.ajustes(_uid uuid, _loja uuid) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.como(_uid, format('SELECT public.brizu_ajustes_do_contador(%L)', _loja));
$f$;

-- o ajuste de um período (de, ate) dentro do retorno; NULL se o período não está na lista
CREATE FUNCTION pg_temp.periodo(_res jsonb, _de text, _ate text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT p FROM jsonb_array_elements(_res -> 'periodos') p WHERE p ->> 'de' = _de AND p ->> 'ate' = _ate;
$f$;

-- ==================== E2 + consistência (um cálculo só) + retrato + ajustes ====================
DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_socia constant uuid := gen_random_uuid();
  v_gerente constant uuid := gen_random_uuid();
  v_dona2 constant uuid := gen_random_uuid();
  v_atend constant uuid := gen_random_uuid();
  v_comanda constant uuid := gen_random_uuid();
  v_venda_muda constant uuid := gen_random_uuid();   -- venda que muda de mês (dez -> jan)
  v_venda_corr constant uuid := gen_random_uuid();   -- venda cujo valor é corrigido
  v_venda_cancel constant uuid := gen_random_uuid(); -- venda cancelada (sai)
  v_venda_tipo constant uuid := gen_random_uuid();   -- receita que vira despesa (muda o tipo, MESMO valor)
  v_venda_tipo2 constant uuid := gen_random_uuid();  -- receita que vira despesa (muda o tipo, valor DIFERENTE)
  v_venda_entra constant uuid := gen_random_uuid();  -- lançamento criado DEPOIS do download (entrou)
  v_pg_lanc constant uuid := gen_random_uuid();
  v_liv jsonb; v_r_rec bigint; v_r_desp bigint; v_r_com bigint; v_r_compg bigint;
  v_h_rec bigint; v_h_desp bigint; v_h_com bigint; v_h_compg bigint;
  v_loja uuid; v_loja2 uuid; v_ficha uuid;
  v_env jsonb; v_livro jsonb; v_res jsonb; v_p jsonb; v_aj jsonb;
  v_linhas_fonte int; v_soma_fonte bigint;
  v_logs_antes int; v_avisos_antes int;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at)
  SELECT u, 'prova-3690-' || u || '@teste.invalid', now()
    FROM unnest(ARRAY[v_dona, v_socia, v_gerente, v_dona2]) u;
  INSERT INTO public.shops (owner_id, name, slug, ramos, plan_status, trial_ends_at, timezone)
  VALUES (v_dona, 'Prova 3690 A', 'prova-3690-a-' || replace(v_dona::text, '-', ''), ARRAY['salao'],
          'active', now() + interval '7 days', 'America/Sao_Paulo') RETURNING id INTO v_loja;
  INSERT INTO public.shops (owner_id, name, slug, ramos, plan_status, trial_ends_at, timezone)
  VALUES (v_dona2, 'Prova 3690 B', 'prova-3690-b-' || replace(v_dona2::text, '-', ''), ARRAY['salao'],
          'active', now() + interval '7 days', 'America/Sao_Paulo') RETURNING id INTO v_loja2;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
    (v_loja, v_socia, 'owner'), (v_loja, v_gerente, 'manager');
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_loja, 'Fulana Secreta 3690', '11955555555', NULL);
  INSERT INTO public.professionals (shop_id, name) VALUES (v_loja, 'Bia 3690') RETURNING id INTO v_ficha;

  -- dezembro: as vendas que depois vão mudar, mais uma receita e uma despesa estáveis, comissões e
  -- um pagamento de comissão (despesa separada em comissoes_pagas)
  INSERT INTO public.finance_entries (id, shop_id, kind, amount_cents, description, entry_date, payment_method,
                                      appointment_id, comanda_id, external_ref, devolve_receita_id) VALUES
    (v_venda_muda,   v_loja, 'income',  10000, 'Corte fim do mês',  '2026-12-31', 'pix',  v_atend, v_comanda, NULL, NULL),
    (v_venda_corr,   v_loja, 'income',   8000, 'Venda a corrigir',  '2026-12-10', 'cash', NULL, NULL, NULL, NULL),
    (v_venda_cancel, v_loja, 'income',   5000, 'Venda a cancelar',  '2026-12-12', 'pix',  NULL, NULL, NULL, NULL),
    (v_venda_tipo,   v_loja, 'income',   4000, 'Venda que vira despesa (mesmo valor)', '2026-12-14', 'pix', NULL, NULL, NULL, NULL),
    (v_venda_tipo2,  v_loja, 'income',   6000, 'Venda que vira despesa (outro valor)', '2026-12-16', 'pix', NULL, NULL, NULL, NULL),
    (gen_random_uuid(), v_loja, 'income', 7000, 'Venda estável',    '2026-12-05', 'cash', NULL, NULL, NULL, NULL),
    (gen_random_uuid(), v_loja, 'expense', 3000, 'Aluguel',         '2026-12-20', NULL,   NULL, NULL, NULL, NULL),
    (v_pg_lanc,      v_loja, 'expense',  4050, 'Comissão paga',     '2026-12-22', NULL,   NULL, NULL, NULL, NULL);
  INSERT INTO public.commissions (shop_id, professional_id, appointment_id, amount, status, paid_at, created_at) VALUES
    (v_loja, v_ficha, v_atend, 30.00, 'pending', NULL, '2026-12-10 15:00:00+00'),
    (v_loja, v_ficha, gen_random_uuid(), 40.50, 'paid', '2026-12-23 15:00:00+00', '2026-12-11 15:00:00+00');
  INSERT INTO private.brizu_pagamentos_de_comissao (id, shop_id, profissional_id, comissoes, total_cents, desconto_cents, devolvida_cents, forma, pago_por, lancamento_id)
    VALUES (gen_random_uuid(), v_loja, v_ficha, ARRAY[]::uuid[], 4050, 0, 0, 'pix', v_dona, v_pg_lanc);
  SET LOCAL session_replication_role = origin;

  -- ---- E2: o envelope devolve EXATAMENTE o que a subfunção livro devolve ----
  v_env := pg_temp.exporta(v_dona, v_loja, '2026-12-01', '2026-12-31');
  IF v_env ? 'erro' THEN RAISE EXCEPTION '3690: a dona devia exportar dezembro: %', v_env; END IF;
  v_livro := private.brizu_livro_do_contador(v_loja, '2026-12-01', '2026-12-31');
  IF v_env IS DISTINCT FROM v_livro THEN
    RAISE EXCEPTION '3690 E2: o envelope mudou o JSON da subfunção. env=% livro=%', v_env, v_livro;
  END IF;

  -- ---- UM cálculo só: livro consistente com a fonte (contagem e soma por origem) ----
  SELECT count(*), coalesce(sum(centavos), 0) INTO v_linhas_fonte, v_soma_fonte
    FROM private.brizu_linhas_do_contador(v_loja, '2026-12-01', '2026-12-31') WHERE origem = 'livro';
  IF jsonb_array_length(v_livro -> 'lancamentos') <> v_linhas_fonte THEN
    RAISE EXCEPTION '3690: nº de lancamentos (%) difere da fonte (%)', jsonb_array_length(v_livro -> 'lancamentos'), v_linhas_fonte;
  END IF;
  IF (SELECT coalesce(sum((x ->> 'centavos')::bigint), 0) FROM jsonb_array_elements(v_livro -> 'lancamentos') x) <> v_soma_fonte THEN
    RAISE EXCEPTION '3690: soma de lancamentos difere da fonte (livro)';
  END IF;
  SELECT count(*), coalesce(sum(centavos), 0) INTO v_linhas_fonte, v_soma_fonte
    FROM private.brizu_linhas_do_contador(v_loja, '2026-12-01', '2026-12-31') WHERE origem = 'comissao';
  IF jsonb_array_length(v_livro -> 'comissoes') <> v_linhas_fonte
     OR (SELECT coalesce(sum((x ->> 'centavos')::bigint), 0) FROM jsonb_array_elements(v_livro -> 'comissoes') x) <> v_soma_fonte THEN
    RAISE EXCEPTION '3690: comissoes divergem da fonte';
  END IF;
  SELECT count(*), coalesce(sum(centavos), 0) INTO v_linhas_fonte, v_soma_fonte
    FROM private.brizu_linhas_do_contador(v_loja, '2026-12-01', '2026-12-31') WHERE origem = 'comissao_paga';
  IF jsonb_array_length(v_livro -> 'comissoes_pagas') <> v_linhas_fonte
     OR (SELECT coalesce(sum((x ->> 'liquido')::bigint), 0) FROM jsonb_array_elements(v_livro -> 'comissoes_pagas') x) <> v_soma_fonte THEN
    RAISE EXCEPTION '3690: comissoes_pagas divergem da fonte';
  END IF;

  -- ---- o retrato foi gravado: um arquivo, com as linhas comparáveis, SEM PII ----
  IF (SELECT count(*) FROM private.brizu_arquivos_do_contador WHERE shop_id = v_loja) <> 1 THEN
    RAISE EXCEPTION '3690: o download não gravou exatamente um arquivo';
  END IF;
  IF (SELECT count(*) FROM private.brizu_retrato_do_contador r
        JOIN private.brizu_arquivos_do_contador a ON a.id = r.arquivo_id AND a.shop_id = v_loja)
     <> jsonb_array_length(v_livro -> 'lancamentos') + jsonb_array_length(v_livro -> 'comissoes') + jsonb_array_length(v_livro -> 'comissoes_pagas') THEN
    RAISE EXCEPTION '3690: o retrato não tem uma linha por lançamento do livro';
  END IF;
  IF EXISTS (SELECT 1 FROM private.brizu_retrato_do_contador r
               JOIN private.brizu_arquivos_do_contador a ON a.id = r.arquivo_id AND a.shop_id = v_loja
              WHERE r.atendimento IS NOT NULL AND length(r.atendimento) <> 8) THEN
    RAISE EXCEPTION '3690: código de atendimento no retrato não tem 8 chars';
  END IF;

  -- =================== agora o mundo muda DEPOIS do download ===================
  SET LOCAL session_replication_role = replica;
  UPDATE public.finance_entries SET entry_date = '2027-01-03' WHERE id = v_venda_muda;   -- sai de dez
  UPDATE public.finance_entries SET amount_cents = 9500 WHERE id = v_venda_corr;          -- corrigido (+1500)
  DELETE FROM public.finance_entries WHERE id = v_venda_cancel;                           -- cancelado (sai)
  UPDATE public.finance_entries SET kind = 'expense' WHERE id = v_venda_tipo;             -- vira despesa (muda o tipo, MESMO valor 4000)
  UPDATE public.finance_entries SET kind = 'expense', amount_cents = 6500 WHERE id = v_venda_tipo2; -- vira despesa E muda o valor (6000 -> 6500)
  INSERT INTO public.finance_entries (id, shop_id, kind, amount_cents, description, entry_date, payment_method)
    VALUES (v_venda_entra, v_loja, 'income', 2500, 'Venda lançada tarde', '2026-12-18', 'pix');  -- entrou depois do download
  SET LOCAL session_replication_role = origin;

  -- ler os ajustes NÃO pode ter efeito colateral: conta os logs e avisos antes e depois
  SELECT count(*) INTO v_logs_antes FROM public.audit_logs WHERE shop_id = v_loja;
  SELECT count(*) INTO v_avisos_antes FROM private.brizu_avisos_por_email a
    WHERE a.dados ->> 'estabelecimento' = 'Prova 3690 A';

  v_res := pg_temp.ajustes(v_dona, v_loja);
  IF v_res ? 'erro' THEN RAISE EXCEPTION '3690: a dona devia ver os ajustes: %', v_res; END IF;

  v_p := pg_temp.periodo(v_res, '2026-12-01', '2026-12-31');
  IF v_p IS NULL THEN RAISE EXCEPTION '3690: dezembro devia aparecer com ajustes'; END IF;
  IF (v_p -> 'comparavel') IS DISTINCT FROM 'true'::jsonb THEN RAISE EXCEPTION '3690: dezembro tem retrato, devia ser comparável'; END IF;

  -- a venda que saiu (cancelada): motivo saiu, centavos negativos
  SELECT x INTO v_aj FROM jsonb_array_elements(v_p -> 'ajustes') x
   WHERE x ->> 'motivo' = 'saiu' AND (x ->> 'centavos')::bigint = -5000;
  IF v_aj IS NULL THEN RAISE EXCEPTION '3690: faltou o ajuste "saiu" da venda cancelada: %', v_p -> 'ajustes'; END IF;
  -- a venda que saiu (mudou para janeiro): também "saiu" de dezembro, −10000
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_p -> 'ajustes') x
                  WHERE x ->> 'motivo' = 'saiu' AND (x ->> 'centavos')::bigint = -10000) THEN
    RAISE EXCEPTION '3690: a venda que mudou de mês devia "sair" de dezembro (−10000): %', v_p -> 'ajustes';
  END IF;
  -- a venda corrigida: motivo corrigido, diferença +1500
  SELECT x INTO v_aj FROM jsonb_array_elements(v_p -> 'ajustes') x
   WHERE x ->> 'motivo' = 'corrigido' AND (x ->> 'centavos')::bigint = 1500;
  IF v_aj IS NULL THEN RAISE EXCEPTION '3690: faltou o ajuste "corrigido" (+1500): %', v_p -> 'ajustes'; END IF;
  -- a receita que virou despesa com o MESMO valor (4000): NÃO pode colapsar em centavos=0. Sai da receita
  -- (saiu, −4000) e entra na despesa (entrou, +4000) — dois movimentos, com valor, nunca R$ 0.
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_p -> 'ajustes') x
                  WHERE x ->> 'motivo' = 'saiu' AND x ->> 'tipo' = 'receita' AND (x ->> 'centavos')::bigint = -4000) THEN
    RAISE EXCEPTION '3690: a troca de tipo (valor igual) devia SAIR da receita em −4000: %', v_p -> 'ajustes';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_p -> 'ajustes') x
                  WHERE x ->> 'motivo' = 'entrou' AND x ->> 'tipo' = 'despesa' AND (x ->> 'centavos')::bigint = 4000) THEN
    RAISE EXCEPTION '3690: a troca de tipo (valor igual) devia ENTRAR na despesa em +4000: %', v_p -> 'ajustes';
  END IF;
  -- nenhum ajuste pode vir com centavos = 0 (o bug do colapso de tipo)
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_p -> 'ajustes') x WHERE (x ->> 'centavos')::bigint = 0) THEN
    RAISE EXCEPTION '3690: nenhum ajuste pode ter centavos = 0: %', v_p -> 'ajustes';
  END IF;
  -- a receita que virou despesa com valor DIFERENTE (6000 -> 6500): saiu receita −6000, entrou despesa +6500
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_p -> 'ajustes') x
                  WHERE x ->> 'motivo' = 'saiu' AND x ->> 'tipo' = 'receita' AND (x ->> 'centavos')::bigint = -6000)
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_p -> 'ajustes') x
                  WHERE x ->> 'motivo' = 'entrou' AND x ->> 'tipo' = 'despesa' AND (x ->> 'centavos')::bigint = 6500) THEN
    RAISE EXCEPTION '3690: a troca de tipo (valor diferente) devia dar saiu receita −6000 e entrou despesa +6500: %', v_p -> 'ajustes';
  END IF;
  -- o lançamento lançado tarde: entrou receita +2500
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_p -> 'ajustes') x
                  WHERE x ->> 'motivo' = 'entrou' AND x ->> 'tipo' = 'receita' AND (x ->> 'centavos')::bigint = 2500) THEN
    RAISE EXCEPTION '3690: o lançamento lançado tarde devia ENTRAR na receita em +2500: %', v_p -> 'ajustes';
  END IF;
  -- só os que mudaram: 8 ajustes (saiu −5000, saiu −10000, corrigido +1500, [tipo] saiu −4000 + entrou +4000,
  -- [tipo2] saiu −6000 + entrou +6500, entrou +2500). Os estáveis (receita 7000, aluguel, comissões, comissão paga) não aparecem.
  IF jsonb_array_length(v_p -> 'ajustes') <> 8 THEN
    RAISE EXCEPTION '3690: dezembro devia ter exatamente 8 ajustes, veio %: %', jsonb_array_length(v_p -> 'ajustes'), v_p -> 'ajustes';
  END IF;
  -- totais por lado: receitas = −5000 −10000 +1500 −4000 −6000 +2500 = −21000; despesas = +4000 +6500 = +10500
  IF (v_p -> 'totais_ajustes' ->> 'receitas_centavos')::bigint <> -21000 THEN
    RAISE EXCEPTION '3690: total de receitas dos ajustes errado (esperado −21000): %', v_p -> 'totais_ajustes';
  END IF;
  IF (v_p -> 'totais_ajustes' ->> 'despesas_centavos')::bigint <> 10500 THEN
    RAISE EXCEPTION '3690: total de despesas dos ajustes errado (esperado +10500): %', v_p -> 'totais_ajustes';
  END IF;

  -- INVARIANTE GERAL: para o período com retrato, totais do retrato + totais dos ajustes = totais do livro de
  -- HOJE, por lado. É o que garante que o contador, baixando de novo, some certo — inclusive na troca de tipo.
  v_liv := private.brizu_livro_do_contador(v_loja, '2026-12-01', '2026-12-31');
  -- lado do livro de hoje (receita; despesa+devolução+contestação; comissão; comissão paga)
  SELECT
    coalesce(sum((x ->> 'centavos')::bigint) FILTER (WHERE x ->> 'tipo' = 'receita'), 0),
    coalesce(sum((x ->> 'centavos')::bigint) FILTER (WHERE x ->> 'tipo' IN ('despesa','devolucao','contestacao')), 0)
    INTO v_h_rec, v_h_desp FROM jsonb_array_elements(v_liv -> 'lancamentos') x;
  SELECT coalesce(sum((x ->> 'centavos')::bigint), 0) INTO v_h_com FROM jsonb_array_elements(v_liv -> 'comissoes') x;
  -- no livro, a comissão paga leva o líquido na chave 'liquido' (o retrato guarda o mesmo em centavos)
  SELECT coalesce(sum((x ->> 'liquido')::bigint), 0) INTO v_h_compg FROM jsonb_array_elements(v_liv -> 'comissoes_pagas') x;
  -- lado do retrato do ÚLTIMO download DESTE período (o mesmo que brizu_ajustes usa: DISTINCT ON (de,ate)
  -- pelo maior numero), não a soma de todos os arquivos da loja — senão o invariante seria frágil com 2+ downloads
  SELECT
    coalesce(sum(r.centavos) FILTER (WHERE r.tipo = 'receita'), 0),
    coalesce(sum(r.centavos) FILTER (WHERE r.tipo IN ('despesa','devolucao','contestacao')), 0),
    coalesce(sum(r.centavos) FILTER (WHERE r.tipo = 'comissao'), 0),
    coalesce(sum(r.centavos) FILTER (WHERE r.tipo = 'comissao_paga'), 0)
    INTO v_r_rec, v_r_desp, v_r_com, v_r_compg
    FROM private.brizu_retrato_do_contador r
   WHERE r.arquivo_id = (
     SELECT a.id FROM private.brizu_arquivos_do_contador a
      WHERE a.shop_id = v_loja AND a.de = '2026-12-01' AND a.ate = '2026-12-31'
      ORDER BY a.numero DESC LIMIT 1);
  IF v_r_rec + (v_p -> 'totais_ajustes' ->> 'receitas_centavos')::bigint <> v_h_rec
     OR v_r_desp + (v_p -> 'totais_ajustes' ->> 'despesas_centavos')::bigint <> v_h_desp
     OR v_r_com + (v_p -> 'totais_ajustes' ->> 'comissoes_centavos')::bigint <> v_h_com
     OR v_r_compg + (v_p -> 'totais_ajustes' ->> 'comissoes_pagas_centavos')::bigint <> v_h_compg THEN
    RAISE EXCEPTION '3690: invariante quebrado: retrato + ajustes <> livro de hoje. retrato(rec=% desp=% com=% compg=%) ajustes=% livro(rec=% desp=% com=% compg=%)',
      v_r_rec, v_r_desp, v_r_com, v_r_compg, v_p -> 'totais_ajustes', v_h_rec, v_h_desp, v_h_com, v_h_compg;
  END IF;

  -- efeito colateral nenhum ao ler
  IF (SELECT count(*) FROM public.audit_logs WHERE shop_id = v_loja) <> v_logs_antes THEN
    RAISE EXCEPTION '3690: ler os ajustes gravou audit_logs';
  END IF;
  IF (SELECT count(*) FROM private.brizu_avisos_por_email a WHERE a.dados ->> 'estabelecimento' = 'Prova 3690 A') <> v_avisos_antes THEN
    RAISE EXCEPTION '3690: ler os ajustes enfileirou e-mail';
  END IF;

  -- sem PII no retorno dos ajustes
  IF v_res::text ~ 'Fulana|Secreta|11955555555|Bia 3690' THEN
    RAISE EXCEPTION '3690: saiu dado de cliente ou profissional nos ajustes: %', left(v_res::text, 300);
  END IF;

  -- papel: gerente, dona de outra loja e sem sessão são recusados; a sócia vê
  IF pg_temp.ajustes(v_gerente, v_loja) ->> 'erro' IS DISTINCT FROM 'forbidden'
     OR pg_temp.ajustes(v_dona2, v_loja) ->> 'erro' IS DISTINCT FROM 'forbidden'
     OR pg_temp.ajustes(NULL, v_loja) ->> 'erro' IS DISTINCT FROM 'forbidden' THEN
    RAISE EXCEPTION '3690: quem não é dona/sócia viu os ajustes';
  END IF;
  IF pg_temp.ajustes(v_socia, v_loja) ? 'erro' THEN RAISE EXCEPTION '3690: a sócia devia ver os ajustes'; END IF;
  -- a loja vizinha não vê os arquivos/retrato desta loja (a dona2 na loja A já deu forbidden acima)

  -- sem login recente: ajustes funciona (só período/dia/valor); exportar continua exigindo
  PERFORM set_config('prova.idade_do_login', '960', true);
  IF pg_temp.ajustes(v_dona, v_loja) ? 'erro' THEN RAISE EXCEPTION '3690: ajustes não devia exigir login recente'; END IF;
  IF pg_temp.exporta(v_dona, v_loja, '2026-12-01', '2026-12-31') ->> 'erro' IS DISTINCT FROM 'LOGIN_RECENTE_NECESSARIO' THEN
    RAISE EXCEPTION '3690: exportar devia exigir login recente';
  END IF;
  PERFORM set_config('prova.idade_do_login', '0', true);

  RAISE NOTICE 'ajustes-de-periodos-enviados (núcleo) OK';
END $$;

-- ==================== baixar 2x (usa o último), mudou_de_dia, entrou, sem retrato ====================
DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_venda_dia constant uuid := gen_random_uuid();  -- muda de dia dentro de dezembro
  v_loja uuid; v_res jsonb; v_p jsonb; v_aj jsonb;
  v_liv jsonb; v_r_rec bigint; v_h_rec bigint;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_dona, 'prova-3690c-' || v_dona || '@teste.invalid', now());
  INSERT INTO public.shops (owner_id, name, slug, ramos, plan_status, trial_ends_at, timezone)
  VALUES (v_dona, 'Prova 3690 C', 'prova-3690-c-' || replace(v_dona::text, '-', ''), ARRAY['salao'], 'active', now() + interval '7 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_dona, 'owner');
  INSERT INTO public.finance_entries (id, shop_id, kind, amount_cents, entry_date, payment_method)
    VALUES (v_venda_dia, v_loja, 'income', 6000, '2026-12-05', 'pix');
  SET LOCAL session_replication_role = origin;

  -- baixa dezembro duas vezes (o segundo download é o que vale para a comparação)
  PERFORM pg_temp.exporta(v_dona, v_loja, '2026-12-01', '2026-12-31');
  -- entre os dois downloads, um retrato "velho" que NÃO deve ser usado: muda o valor, baixa de novo, restaura
  SET LOCAL session_replication_role = replica;
  UPDATE public.finance_entries SET amount_cents = 1 WHERE id = v_venda_dia;
  SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.exporta(v_dona, v_loja, '2026-12-01', '2026-12-31');  -- 2º download grava 6000->1
  SET LOCAL session_replication_role = replica;
  UPDATE public.finance_entries SET amount_cents = 6000, entry_date = '2026-12-18' WHERE id = v_venda_dia;  -- volta o valor e muda o dia
  SET LOCAL session_replication_role = origin;

  v_res := pg_temp.ajustes(v_dona, v_loja);
  v_p := pg_temp.periodo(v_res, '2026-12-01', '2026-12-31');
  IF v_p IS NULL THEN RAISE EXCEPTION '3690: dezembro devia aparecer (2x)'; END IF;
  -- contra o ÚLTIMO download (valor 1, dia 05): hoje é 6000 no dia 18 -> corrigido +5999 E mudou de dia
  -- (o FULL JOIN casa por registro_id; valor e dia mudaram: o motivo prioriza mudou_de_dia)
  SELECT x INTO v_aj FROM jsonb_array_elements(v_p -> 'ajustes') x WHERE x ->> 'motivo' = 'mudou_de_dia';
  IF v_aj IS NULL OR v_aj ->> 'dia_novo' IS DISTINCT FROM '2026-12-18' THEN
    RAISE EXCEPTION '3690: devia acusar mudou_de_dia com dia_novo 2026-12-18 contra o último download: %', v_p -> 'ajustes';
  END IF;

  -- INVARIANTE com DOIS downloads do mesmo período: retrato do ÚLTIMO (valor 1) + ajustes = livro de hoje (6000).
  -- Prova que a comparação usa o último retrato, não a soma dos dois downloads (retrato velho 6000 não entra).
  v_liv := private.brizu_livro_do_contador(v_loja, '2026-12-01', '2026-12-31');
  SELECT coalesce(sum((x ->> 'centavos')::bigint) FILTER (WHERE x ->> 'tipo' = 'receita'), 0)
    INTO v_h_rec FROM jsonb_array_elements(v_liv -> 'lancamentos') x;
  SELECT coalesce(sum(r.centavos) FILTER (WHERE r.tipo = 'receita'), 0) INTO v_r_rec
    FROM private.brizu_retrato_do_contador r
   WHERE r.arquivo_id = (
     SELECT a.id FROM private.brizu_arquivos_do_contador a
      WHERE a.shop_id = v_loja AND a.de = '2026-12-01' AND a.ate = '2026-12-31'
      ORDER BY a.numero DESC LIMIT 1);
  IF v_r_rec <> 1 THEN
    RAISE EXCEPTION '3690: o retrato do último download devia ser 1 (não a soma dos dois), veio %', v_r_rec;
  END IF;
  -- e nenhum ajuste pode vir de OUTRA loja ou de um download anterior (isolamento por arquivo do período)
  IF jsonb_array_length(v_p -> 'ajustes') <> 1 THEN
    RAISE EXCEPTION '3690: dezembro (loja C) devia ter só 1 ajuste (mudou_de_dia), veio %: %',
      jsonb_array_length(v_p -> 'ajustes'), v_p -> 'ajustes';
  END IF;
  IF v_r_rec + (v_p -> 'totais_ajustes' ->> 'receitas_centavos')::bigint <> v_h_rec THEN
    RAISE EXCEPTION '3690: invariante (2 downloads) quebrado: retrato(%) + ajustes(%) <> livro(%)',
      v_r_rec, v_p -> 'totais_ajustes' ->> 'receitas_centavos', v_h_rec;
  END IF;

  -- período baixado ANTES do recurso (só audit_logs, sem arquivo/retrato): comparavel=false
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.audit_logs (shop_id, actor_id, action, entity_type, metadata, created_at)
  VALUES (v_loja, v_dona, 'financeiro.exportado', 'finance_entries',
          jsonb_build_object('de', '2026-11-01', 'ate', '2026-11-30', 'quantidade', 9), now() - interval '40 days');
  SET LOCAL session_replication_role = origin;
  v_res := pg_temp.ajustes(v_dona, v_loja);
  v_p := pg_temp.periodo(v_res, '2026-11-01', '2026-11-30');
  IF v_p IS NULL OR (v_p -> 'comparavel') IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION '3690: novembro (sem retrato) devia vir comparavel=false: %', v_p;
  END IF;

  RAISE NOTICE 'ajustes-de-periodos-enviados (2x, mudou_de_dia, sem retrato) OK';
END $$;

-- ==================== isolamento: por loja e por arquivo (item 1.294) ====================
-- Nenhuma loja vê ajuste de outra (valor, contagem, id ou nome); dona de duas lojas só vê a pedida;
-- com vários downloads do mesmo período compara SÓ com o último; "saiu e voltou igual" não gera ajuste;
-- loja sem download não aparece; papéis errados são recusados. Confere a RESPOSTA INTEIRA, não só os totais.
DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();     -- dona de DUAS lojas (A e B)
  v_donaC constant uuid := gen_random_uuid();    -- dona de OUTRA loja (C), recusada em A
  v_estranho constant uuid := gen_random_uuid(); -- sem vínculo
  v_lA uuid; v_lB uuid; v_lC uuid; v_lSem uuid;
  v_vA constant uuid := gen_random_uuid();       -- receita da loja A: 11000 -> 11500 (+500)
  v_vB constant uuid := gen_random_uuid();       -- receita da loja B: 22000 -> 22900 (+900)
  v_volta constant uuid := gen_random_uuid();    -- loja A: sai de dez e volta IGUAL (sem ajuste)
  v_v3 constant uuid := gen_random_uuid();       -- loja C: três downloads do mesmo período
  v_res jsonb; v_resB jsonb; v_resC jsonb; v_p jsonb; v_aj jsonb;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at)
  SELECT u, 'iso-3690-' || u || '@teste.invalid', now() FROM unnest(ARRAY[v_dona, v_donaC, v_estranho]) u;
  INSERT INTO public.shops (owner_id, name, slug, ramos, plan_status, trial_ends_at, timezone)
  VALUES (v_dona, 'Loja A Iso', 'iso-a-' || replace(v_dona::text,'-',''), ARRAY['salao'],'active',now()+interval '7 days','America/Sao_Paulo') RETURNING id INTO v_lA;
  INSERT INTO public.shops (owner_id, name, slug, ramos, plan_status, trial_ends_at, timezone)
  VALUES (v_dona, 'Loja B Iso', 'iso-b-' || replace(v_dona::text,'-',''), ARRAY['salao'],'active',now()+interval '7 days','America/Sao_Paulo') RETURNING id INTO v_lB;
  INSERT INTO public.shops (owner_id, name, slug, ramos, plan_status, trial_ends_at, timezone)
  VALUES (v_donaC, 'Loja C Iso', 'iso-c-' || replace(v_donaC::text,'-',''), ARRAY['salao'],'active',now()+interval '7 days','America/Sao_Paulo') RETURNING id INTO v_lC;
  INSERT INTO public.shops (owner_id, name, slug, ramos, plan_status, trial_ends_at, timezone)
  VALUES (v_dona, 'Loja Sem Download', 'iso-s-' || replace(v_dona::text,'-',''), ARRAY['salao'],'active',now()+interval '7 days','America/Sao_Paulo') RETURNING id INTO v_lSem;
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id) VALUES (v_lA, 'Cliente A Secreto', '11944444444', NULL);
  INSERT INTO public.finance_entries (id, shop_id, kind, amount_cents, entry_date, payment_method) VALUES
    (v_vA,    v_lA, 'income', 11000, '2026-12-05', 'pix'),
    (v_volta, v_lA, 'income',  3000, '2026-12-07', 'pix'),
    (v_vB,    v_lB, 'income', 22000, '2026-12-05', 'pix'),
    (v_v3,    v_lC, 'income',  5000, '2026-12-05', 'pix'),
    (gen_random_uuid(), v_lSem, 'income', 9000, '2026-12-09', 'pix'); -- loja sem download: nunca exporta
  SET LOCAL session_replication_role = origin;

  -- A e B baixam o MESMO período (dezembro); C baixa três vezes
  PERFORM pg_temp.exporta(v_dona, v_lA, '2026-12-01', '2026-12-31');
  PERFORM pg_temp.exporta(v_dona, v_lB, '2026-12-01', '2026-12-31');
  PERFORM pg_temp.exporta(v_donaC, v_lC, '2026-12-01', '2026-12-31');  -- 1º (5000)
  SET LOCAL session_replication_role = replica;
  UPDATE public.finance_entries SET amount_cents = 5100 WHERE id = v_v3; SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.exporta(v_donaC, v_lC, '2026-12-01', '2026-12-31');  -- 2º (5100)
  SET LOCAL session_replication_role = replica;
  UPDATE public.finance_entries SET amount_cents = 5200 WHERE id = v_v3; SET LOCAL session_replication_role = origin;
  PERFORM pg_temp.exporta(v_donaC, v_lC, '2026-12-01', '2026-12-31');  -- 3º e ÚLTIMO (5200)

  -- o mundo muda depois dos downloads
  SET LOCAL session_replication_role = replica;
  UPDATE public.finance_entries SET amount_cents = 11500 WHERE id = v_vA;  -- A: +500
  UPDATE public.finance_entries SET amount_cents = 22900 WHERE id = v_vB;  -- B: +900
  UPDATE public.finance_entries SET amount_cents = 5900  WHERE id = v_v3;  -- C: +700 contra o ÚLTIMO (5200)
  UPDATE public.finance_entries SET entry_date = '2027-01-10' WHERE id = v_volta;  -- sai de dez
  UPDATE public.finance_entries SET entry_date = '2026-12-07' WHERE id = v_volta;  -- volta IGUAL (sem ajuste)
  SET LOCAL session_replication_role = origin;

  -- CASO 1+4: a loja A não vê nada da B nem da C (valor, contagem, id, nome), e a dona de A e B só vê A
  v_res := pg_temp.ajustes(v_dona, v_lA);
  IF v_res ? 'erro' THEN RAISE EXCEPTION '3690 iso: a dona devia ver os ajustes de A: %', v_res; END IF;
  -- ids internos (registro não sai no JSON), slugs e nomes das outras lojas NUNCA podem aparecer
  IF v_res::text ~ (v_vB::text || '|' || v_v3::text || '|' || v_lB::text || '|' || v_lC::text || '|Loja B|Loja C|iso-b-|iso-c-') THEN
    RAISE EXCEPTION '3690 iso: a resposta de A vazou id/nome de B ou C: %', left(v_res::text, 500);
  END IF;
  IF jsonb_array_length(v_res -> 'periodos') <> 1 THEN
    RAISE EXCEPTION '3690 iso: A (dona de A e B) devia ter só 1 período, veio %: %', jsonb_array_length(v_res -> 'periodos'), v_res;
  END IF;
  v_p := pg_temp.periodo(v_res, '2026-12-01', '2026-12-31');
  IF v_p IS NULL OR jsonb_array_length(v_p -> 'ajustes') <> 1 THEN
    RAISE EXCEPTION '3690 iso: A devia ter só 1 ajuste (v_vA +500; v_volta saiu e voltou igual não conta): %', v_p -> 'ajustes';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_p -> 'ajustes') x WHERE x ->> 'motivo' = 'corrigido' AND (x ->> 'centavos')::bigint = 500) THEN
    RAISE EXCEPTION '3690 iso: A devia ter corrigido +500: %', v_p -> 'ajustes';
  END IF;

  -- a loja B não vê nada de A nem de C
  v_resB := pg_temp.ajustes(v_dona, v_lB);
  IF v_resB::text ~ (v_vA::text || '|' || v_v3::text || '|' || v_lA::text || '|' || v_lC::text || '|Loja A|Loja C|Cliente A Secreto|iso-a-|iso-c-') THEN
    RAISE EXCEPTION '3690 iso: a resposta de B vazou id/nome de A ou C: %', left(v_resB::text, 500);
  END IF;
  v_p := pg_temp.periodo(v_resB, '2026-12-01', '2026-12-31');
  IF v_p IS NULL OR jsonb_array_length(v_p -> 'ajustes') <> 1
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_p -> 'ajustes') x WHERE (x ->> 'centavos')::bigint = 900) THEN
    RAISE EXCEPTION '3690 iso: B devia ter só 1 ajuste (+900): %', v_p -> 'ajustes';
  END IF;

  -- CASO 2: loja C com TRÊS downloads compara só com o ÚLTIMO (5200) -> um ajuste corrigido +700, sem repetir
  v_resC := pg_temp.ajustes(v_donaC, v_lC);
  IF v_resC::text ~ (v_vA::text || '|' || v_vB::text || '|' || v_lA::text || '|' || v_lB::text || '|Loja A|Loja B|Cliente A Secreto|iso-a-|iso-b-') THEN
    RAISE EXCEPTION '3690 iso: a resposta de C vazou id/nome de A ou B: %', left(v_resC::text, 500);
  END IF;
  v_p := pg_temp.periodo(v_resC, '2026-12-01', '2026-12-31');
  IF v_p IS NULL OR jsonb_array_length(v_p -> 'ajustes') <> 1 THEN
    RAISE EXCEPTION '3690 iso: C (3 downloads) devia ter 1 ajuste só, sem repetir: %', v_p -> 'ajustes';
  END IF;
  SELECT x INTO v_aj FROM jsonb_array_elements(v_p -> 'ajustes') x;
  IF v_aj ->> 'motivo' IS DISTINCT FROM 'corrigido' OR (v_aj ->> 'centavos')::bigint <> 700 THEN
    RAISE EXCEPTION '3690 iso: C devia comparar com o ÚLTIMO (5200): corrigido +700, veio %', v_aj;
  END IF;

  -- CASO 3: loja sem nenhum download não aparece
  IF jsonb_array_length(pg_temp.ajustes(v_dona, v_lSem) -> 'periodos') <> 0 THEN
    RAISE EXCEPTION '3690 iso: loja sem download não devia ter período nenhum';
  END IF;

  -- CASO 5: papéis — estranho e dona de OUTRA loja são recusados; sem sessão também
  IF pg_temp.ajustes(v_estranho, v_lA) ->> 'erro' IS DISTINCT FROM 'forbidden'
     OR pg_temp.ajustes(v_donaC, v_lA) ->> 'erro' IS DISTINCT FROM 'forbidden'
     OR pg_temp.ajustes(NULL, v_lA) ->> 'erro' IS DISTINCT FROM 'forbidden' THEN
    RAISE EXCEPTION '3690 iso: quem não é dona/sócia de A viu os ajustes de A';
  END IF;

  RAISE NOTICE 'ajustes-de-periodos-enviados (isolamento por loja e por arquivo) OK';
END $$;

-- ==================== cupom: o arquivo separa o desconto do recebido; o ajuste compara o
-- RECEBIDO (líquido), sem descontar o cupom duas vezes (item 1.294 × cupons da pilha-i) ====================
DO $$
DECLARE
  v_dona constant uuid := gen_random_uuid();
  v_comanda constant uuid := gen_random_uuid();
  v_venda_cupom constant uuid := gen_random_uuid();  -- venda com cupom: bruto 12000, cupom 3000, recebido 9000
  v_loja uuid; v_livro jsonb; v_lanc jsonb; v_res jsonb; v_p jsonb; v_aj jsonb;
  v_retrato_centavos bigint;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO auth.users (id, email, email_confirmed_at) VALUES (v_dona, 'prova-3690d-' || v_dona || '@teste.invalid', now());
  INSERT INTO public.shops (owner_id, name, slug, ramos, plan_status, trial_ends_at, timezone)
  VALUES (v_dona, 'Prova 3690 D', 'prova-3690-d-' || replace(v_dona::text, '-', ''), ARRAY['salao'], 'active', now() + interval '7 days', 'America/Sao_Paulo')
  RETURNING id INTO v_loja;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_dona, 'owner');
  -- comanda com cupom de R$30 (discount_cents) e a venda gravada pelo RECEBIDO (R$90 = bruto R$120 − cupom R$30)
  INSERT INTO public.comandas (id, shop_id, status, total_cents, discount_cents, closed_at)
    VALUES (v_comanda, v_loja, 'closed', 9000, 3000, '2026-12-08 15:00:00+00');
  INSERT INTO public.finance_entries (id, shop_id, kind, amount_cents, entry_date, payment_method, comanda_id)
    VALUES (v_venda_cupom, v_loja, 'income', 9000, '2026-12-08', 'pix', v_comanda);
  SET LOCAL session_replication_role = origin;

  -- baixa dezembro: o arquivo mostra o recebido e o desconto SEPARADOS
  v_livro := pg_temp.exporta(v_dona, v_loja, '2026-12-01', '2026-12-31');
  IF v_livro ? 'erro' THEN RAISE EXCEPTION '3690 cupom: a dona devia exportar dezembro: %', v_livro; END IF;
  SELECT x INTO v_lanc FROM jsonb_array_elements(v_livro -> 'lancamentos') x WHERE (x ->> 'centavos')::bigint = 9000;
  IF v_lanc IS NULL THEN RAISE EXCEPTION '3690 cupom: a venda com cupom devia estar no livro: %', v_livro -> 'lancamentos'; END IF;
  -- recebido = 9000 (líquido); desconto = 3000 (cupom, separado); cheio = 12000 (recebido + desconto),
  -- NUNCA recebido − desconto = 6000: o desconto é somado de volta para o bruto, não subtraído outra vez
  IF (v_lanc ->> 'centavos')::bigint <> 9000 THEN RAISE EXCEPTION '3690 cupom: o recebido devia ser 9000 (líquido): %', v_lanc; END IF;
  IF (v_lanc ->> 'desconto')::bigint <> 3000 THEN RAISE EXCEPTION '3690 cupom: o desconto (cupom) devia ser 3000, separado: %', v_lanc; END IF;
  IF (v_lanc ->> 'cheio')::bigint <> 12000 THEN RAISE EXCEPTION '3690 cupom: o cheio devia ser 12000 (recebido+desconto), sem desconto duplo: %', v_lanc; END IF;

  -- o RETRATO guarda o recebido (9000), nunca o bruto (12000) nem o recebido − cupom (6000)
  SELECT r.centavos INTO v_retrato_centavos
    FROM private.brizu_retrato_do_contador r
    JOIN private.brizu_arquivos_do_contador a ON a.id = r.arquivo_id AND a.shop_id = v_loja
   WHERE r.origem = 'livro' AND r.registro_id = v_venda_cupom;
  IF v_retrato_centavos IS DISTINCT FROM 9000 THEN
    RAISE EXCEPTION '3690 cupom: o retrato devia guardar o recebido 9000, veio %', v_retrato_centavos;
  END IF;

  -- nada mudou: nenhum ajuste-fantasma para a venda com cupom
  v_res := pg_temp.ajustes(v_dona, v_loja);
  v_p := pg_temp.periodo(v_res, '2026-12-01', '2026-12-31');
  IF v_p IS NOT NULL AND EXISTS (SELECT 1 FROM jsonb_array_elements(v_p -> 'ajustes') x WHERE x ->> 'codigo' = left(v_comanda::text, 8)) THEN
    RAISE EXCEPTION '3690 cupom: sem mudança, a venda com cupom não devia gerar ajuste: %', v_p -> 'ajustes';
  END IF;

  -- o cupom é corrigido DEPOIS do download: o RECEBIDO sobe de 9000 para 9500 (delta líquido +500);
  -- o cupom encolhe para R$25, mas o bruto segue R$120 — o desconto mudar não pode entrar na comparação
  SET LOCAL session_replication_role = replica;
  UPDATE public.finance_entries SET amount_cents = 9500 WHERE id = v_venda_cupom;
  UPDATE public.comandas SET discount_cents = 2500, total_cents = 9500 WHERE id = v_comanda;
  SET LOCAL session_replication_role = origin;

  v_res := pg_temp.ajustes(v_dona, v_loja);
  v_p := pg_temp.periodo(v_res, '2026-12-01', '2026-12-31');
  IF v_p IS NULL THEN RAISE EXCEPTION '3690 cupom: dezembro devia aparecer após a correção'; END IF;
  SELECT x INTO v_aj FROM jsonb_array_elements(v_p -> 'ajustes') x WHERE x ->> 'codigo' = left(v_comanda::text, 8);
  IF v_aj IS NULL THEN RAISE EXCEPTION '3690 cupom: a correção do recebido devia gerar ajuste: %', v_p -> 'ajustes'; END IF;
  -- o ajuste é o DELTA do recebido (+500), compara líquido com líquido: NUNCA o bruto nem o cupom
  IF v_aj ->> 'motivo' IS DISTINCT FROM 'corrigido' OR (v_aj ->> 'centavos')::bigint <> 500 THEN
    RAISE EXCEPTION '3690 cupom: o ajuste devia ser corrigido +500 (delta do recebido), veio %', v_aj;
  END IF;

  RAISE NOTICE 'ajustes-de-periodos-enviados (cupom: recebido, desconto separado, sem desconto duplo) OK';
END $$;

-- ==================== leitura única depende de STABLE ====================
-- O envelope grava o retrato e monta o JSON num comando só: o retrato sai do x materializado e o JSON
-- sai de brizu_livro, que relê brizu_linhas NO MESMO comando. Não divergem PORQUE as três funções do
-- contador são STABLE (usam o instantâneo do comando que as chama, em READ COMMITTED). Se alguém trocar
-- uma para VOLATILE, o arquivo e o retrato poderiam ler estados diferentes — então a volatilidade fica travada.
DO $$
BEGIN
  IF (SELECT bool_and(provolatile = 's') FROM pg_proc
       WHERE oid IN ('private.brizu_linhas_do_contador(uuid,date,date)'::regprocedure,
                     'private.brizu_livro_do_contador(uuid,date,date)'::regprocedure,
                     'private.brizu_nota_no_arquivo(uuid,uuid)'::regprocedure)) IS NOT TRUE THEN
    RAISE EXCEPTION '3690: brizu_linhas/brizu_livro/brizu_nota do contador precisam ser STABLE — a leitura única do envelope depende do instantâneo do comando';
  END IF;
  RAISE NOTICE 'ajustes-de-periodos-enviados (volatilidade STABLE travada) OK';
END $$;

ROLLBACK;
