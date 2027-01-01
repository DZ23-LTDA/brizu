-- LGPD fase 2, F4: descarte depois do prazo (art. 16: os dados são eliminados
-- quando acaba o tratamento; o que a lei manda guardar sai quando o prazo vence).
--
-- A F3 (20261124002620) mantém, ligados à ficha anonimizada, os registros
-- clínicos, técnicos e de consentimento (decisão "reter" em
-- private.lgpd_decisao_por_tabela()), e os pedidos do titular encerrados ficam
-- como registro das operações (art. 37). Esta migração faz esses dados saírem
-- quando o prazo vence:
--
--  1. private.lgpd_prazos_retencao: o prazo de cada categoria, em meses, com a
--     situação "proposto" ou "aprovado". NENHUM número fica fixo no código: a
--     tabela nasce com a proposta (60 meses nas duas categorias) como
--     "proposto", e nada é apagado enquanto a dona (super_admin) não aprovar o
--     prazo daquela categoria pela tela da plataforma.
--       registros_tecnicos: as linhas das tabelas "reter" de cada ficha
--         anonimizada, contadas de clients.anonimizada_em (fim da relação com o
--         titular; decisão do orquestrador em 16/12/2026);
--       pedidos_lgpd_encerrados: os pedidos do titular que não estão abertos,
--         contados de respondido_em.
--  2. public.guard_immutable() ganha UMA exceção, estreita: só um DELETE, só com
--     current_user = postgres (a função de descarte, SECURITY DEFINER de dono
--     postgres), só com o GUC de transação brizu.lgpd_descarte = 'on' (que só a
--     função de descarte liga, com set_config local), só com a marca da ficha
--     em curso em private.lgpd_descarte_em_curso (a transação e a ficha, que a
--     função de descarte grava e apaga dentro da subtransação daquela ficha: um
--     GUC herdado, uma cascata ou outro DELETE de dono postgres na mesma
--     transação não abrem a porta para outra ficha nem fora do descarte; código
--     de dono postgres feito de propósito para gravar a marca abriria, e por
--     isso a porta ainda confere a ficha, a categoria aprovada e o prazo) e só
--     quando a PRÓPRIA linha
--     é de uma tabela "reter" (ou protocol_executions, que depende de
--     procedure_records), de uma ficha anonimizada, com a categoria
--     registros_tecnicos aprovada e o prazo vencido. Qualquer outra linha, e
--     qualquer UPDATE, continua recusada com a mesma mensagem. A guarda passa a
--     SECURITY INVOKER: como DEFINER, current_user lá dentro seria sempre o
--     dono (postgres) e a checagem não valeria nada. Ela só levanta erro ou
--     devolve a linha, então não precisa de privilégio próprio.
--     financial_ledger_entries, audit_logs e payment_refunds (a mesma guarda)
--     ficam FORA da lista: nada muda para elas.
--  3. private.lgpd_aplicar_descarte(): por lotes, uma ficha por vez numa
--     subtransação (uma ficha com problema não trava as outras e é contada como
--     falha, com o SQLSTATE e o número de tentativas em
--     private.lgpd_descarte_falhas; as fichas que nunca falharam vêm antes, para
--     que as que falham sempre não ocupem o lote); os pedidos também numa
--     subtransação; grava em platform_audit_log a contagem por tabela e os
--     SQLSTATE das falhas de cada execução que apagou algo ou falhou. Rotina diária do pg_cron
--     brizu-lgpd-descarte (04:47); a migração falha sem pg_cron ou sem a rotina
--     ativa (sem ela, o dado ficaria guardado além do prazo).
--  4. RPCs para a tela da plataforma (só service_role; o servidor confere
--     super_admin e o banco confere de novo): ler os prazos, definir/aprovar um
--     prazo (registrado em platform_audit_log) e o prazo aprovado de uma
--     categoria (para o texto ao titular, que não promete prazo só proposto).
--
-- Fora daqui (pendência da dona): as tabelas "manter" (comandas, agendamentos,
-- pacotes: prazo fiscal) e a casca "Cliente removido", que fica enquanto houver
-- registro "manter" apontando para ela. A fila de arquivos não tem categoria:
-- ela tenta de novo sem limite, e apagar um item esconderia um arquivo que
-- continua no Storage.
--
-- Rollback: docs/deploy/rollback/20261124002780-desfaz-lgpd-descarte-apos-prazo.sql

BEGIN;

-- 1. os prazos
CREATE TABLE IF NOT EXISTS private.lgpd_prazos_retencao (
  categoria text PRIMARY KEY
    CONSTRAINT lgpd_prazos_categoria_check CHECK (categoria IN ('registros_tecnicos', 'pedidos_lgpd_encerrados')),
  meses integer NOT NULL
    CONSTRAINT lgpd_prazos_meses_check CHECK (meses BETWEEN 1 AND 240),
  situacao text NOT NULL DEFAULT 'proposto'
    CONSTRAINT lgpd_prazos_situacao_check CHECK (situacao IN ('proposto', 'aprovado')),
  aprovado_por uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  aprovado_em timestamptz,
  atualizado_em timestamptz NOT NULL DEFAULT pg_catalog.now(),
  CONSTRAINT lgpd_prazos_aprovado_tem_data CHECK (situacao = 'proposto' OR aprovado_em IS NOT NULL),
  CONSTRAINT lgpd_prazos_proposto_sem_aprovacao CHECK (situacao = 'aprovado' OR (aprovado_em IS NULL AND aprovado_por IS NULL))
);
COMMENT ON TABLE private.lgpd_prazos_retencao IS
  'LGPD F4: prazo de retenção por categoria (meses). Só "aprovado" (pela dona, na tela da plataforma) faz a rotina brizu-lgpd-descarte apagar.';
ALTER TABLE private.lgpd_prazos_retencao OWNER TO postgres;
ALTER TABLE private.lgpd_prazos_retencao ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.lgpd_prazos_retencao FROM PUBLIC, anon, authenticated, service_role;

-- a proposta; reaplicar não desfaz uma aprovação
INSERT INTO private.lgpd_prazos_retencao (categoria, meses)
VALUES ('registros_tecnicos', 60), ('pedidos_lgpd_encerrados', 60)
ON CONFLICT (categoria) DO NOTHING;

-- fichas cujos registros já saíram (só o id, sem dado pessoal; sem FK de
-- propósito, para não entrar na lista de decisões da ficha): a rotina não as
-- escolhe de novo e o lote não fica preso nelas
CREATE TABLE IF NOT EXISTS private.lgpd_fichas_descartadas (
  client_id uuid PRIMARY KEY,
  descartado_em timestamptz NOT NULL DEFAULT pg_catalog.now()
);
ALTER TABLE private.lgpd_fichas_descartadas OWNER TO postgres;
ALTER TABLE private.lgpd_fichas_descartadas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.lgpd_fichas_descartadas FROM PUBLIC, anon, authenticated, service_role;

-- fichas cujo descarte falhou: tentativas e o último SQLSTATE (sem mensagem,
-- que pode trazer valor de coluna). A rotina escolhe antes as que nunca
-- falharam, e a dona vê no platform_audit_log quantas falharam e por quê.
CREATE TABLE IF NOT EXISTS private.lgpd_descarte_falhas (
  client_id uuid PRIMARY KEY,
  tentativas integer NOT NULL DEFAULT 1,
  ultimo_sqlstate text NOT NULL,
  ultima_em timestamptz NOT NULL DEFAULT pg_catalog.now()
);
ALTER TABLE private.lgpd_descarte_falhas OWNER TO postgres;
ALTER TABLE private.lgpd_descarte_falhas ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.lgpd_descarte_falhas FROM PUBLIC, anon, authenticated, service_role;

-- a marca da ficha em curso: a transação e a ficha que a função de descarte
-- está apagando agora. Gravada e apagada dentro da subtransação da ficha (se
-- ela falha, a marca some com ela); a porta da guarda só abre para a linha
-- dessa ficha nessa transação.
CREATE TABLE IF NOT EXISTS private.lgpd_descarte_em_curso (
  transacao bigint NOT NULL,
  client_id uuid NOT NULL,
  PRIMARY KEY (transacao, client_id)
);
ALTER TABLE private.lgpd_descarte_em_curso OWNER TO postgres;
ALTER TABLE private.lgpd_descarte_em_curso ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.lgpd_descarte_em_curso FROM PUBLIC, anon, authenticated, service_role;

-- as tabelas que o descarte apaga, na ordem que as FKs pedem: protocol_executions
-- antes de procedure_records (cascata), e os registros de serviço antes dos
-- mapeamentos que eles referenciam (ON DELETE SET NULL viraria UPDATE, que a
-- guarda recusa). tests/sql/lgpd-descarte-apos-prazo.sql confere que a lista
-- é exatamente a das "reter" mais protocol_executions.
CREATE OR REPLACE FUNCTION private.lgpd_tabelas_do_descarte()
RETURNS TABLE (ordem integer, tabela regclass)
LANGUAGE sql
STABLE
SET search_path TO ''
AS $$
  SELECT t.ordem::integer, t.nome::regclass
    FROM (VALUES
      (1, 'public.protocol_executions'),
      (2, 'public.procedure_records'),
      (3, 'public.brow_service_records'),
      (4, 'public.brow_mappings'),
      (5, 'public.lash_service_records'),
      (6, 'public.lash_mappings'),
      (7, 'public.nail_extension_records'),
      (8, 'public.nail_service_records'),
      (9, 'public.aesthetic_anamnesis'),
      (10, 'public.chemical_history'),
      (11, 'public.color_formulas'),
      (12, 'public.client_consents')) AS t (ordem, nome)
$$;
ALTER FUNCTION private.lgpd_tabelas_do_descarte() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.lgpd_tabelas_do_descarte() FROM PUBLIC, anon, authenticated, service_role;

-- 2. a porta estreita da guarda. Chamada só pela guarda, só quando
--    current_user = postgres (roda como postgres).
CREATE OR REPLACE FUNCTION private.lgpd_descarte_pode_apagar(_tabela regclass, _velho jsonb)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path TO ''
AS $$
DECLARE
  v_meses integer;
  v_ficha uuid;
BEGIN
  IF pg_catalog.current_setting('brizu.lgpd_descarte', true) IS DISTINCT FROM 'on' THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM private.lgpd_tabelas_do_descarte() AS t WHERE t.tabela = _tabela) THEN
    RETURN false;
  END IF;
  SELECT p.meses INTO v_meses
    FROM private.lgpd_prazos_retencao AS p
   WHERE p.categoria = 'registros_tecnicos' AND p.situacao = 'aprovado';
  IF v_meses IS NULL THEN
    RETURN false;
  END IF;
  IF _tabela = 'public.protocol_executions'::regclass THEN
    SELECT pr.client_id INTO v_ficha
      FROM public.procedure_records AS pr
     WHERE pr.id = (_velho ->> 'procedure_record_id')::uuid;
  ELSE
    v_ficha := (_velho ->> 'client_id')::uuid;
  END IF;
  IF v_ficha IS NULL THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM private.lgpd_descarte_em_curso AS m
                  WHERE m.transacao = pg_catalog.txid_current() AND m.client_id = v_ficha) THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM public.clients AS c
     WHERE c.id = v_ficha
       AND c.anonimizada_em IS NOT NULL
       AND c.anonimizada_em <= pg_catalog.now() - pg_catalog.make_interval(months => v_meses));
END;
$$;
ALTER FUNCTION private.lgpd_descarte_pode_apagar(regclass, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.lgpd_descarte_pode_apagar(regclass, jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.guard_immutable()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO ''
AS $$
BEGIN
  -- a única saída: o descarte depois do prazo (LGPD F4, 20261124002780).
  -- IFs aninhados: a porta só é consultada quando quem apaga é postgres
  IF TG_OP = 'DELETE' THEN
    IF current_user = 'postgres' THEN
      IF private.lgpd_descarte_pode_apagar(TG_RELID::regclass, pg_catalog.to_jsonb(OLD)) THEN
        RETURN OLD;
      END IF;
    END IF;
  END IF;
  RAISE EXCEPTION 'immutable record: % on %', TG_OP, TG_TABLE_NAME;
END;
$$;

-- 3. o descarte
CREATE OR REPLACE FUNCTION private.lgpd_aplicar_descarte(_limite_fichas integer DEFAULT 200, _limite_pedidos integer DEFAULT 1000)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_meses_reg integer;
  v_meses_ped integer;
  v_ficha uuid;
  v_t record;
  v_n integer;
  v_local jsonb;
  v_k text;
  v_v text;
  v_tabelas jsonb := '{}'::jsonb;
  v_fichas integer := 0;
  v_falhas integer := 0;
  v_pedidos integer := 0;
  v_puladas text[] := ARRAY[]::text[];
  v_estado text;
  v_por_estado jsonb := '{}'::jsonb;
  v_erro_pedidos text;
  v_resultado jsonb;
BEGIN
  IF _limite_fichas IS NULL OR _limite_fichas < 1 OR _limite_fichas > 1000
     OR _limite_pedidos IS NULL OR _limite_pedidos < 1 OR _limite_pedidos > 10000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'limite_invalido';
  END IF;

  -- trava os prazos até o fim da transação: uma mudança de prazo feita pela
  -- tela (FOR UPDATE em lgpd_definir_prazo_retencao) espera o descarte acabar,
  -- e o descarte que começa depois dela lê o prazo novo. Assim nada é apagado
  -- com um prazo que a dona já aumentou.
  PERFORM 1 FROM private.lgpd_prazos_retencao AS p FOR SHARE;
  SELECT p.meses INTO v_meses_reg FROM private.lgpd_prazos_retencao AS p
   WHERE p.categoria = 'registros_tecnicos' AND p.situacao = 'aprovado';
  SELECT p.meses INTO v_meses_ped FROM private.lgpd_prazos_retencao AS p
   WHERE p.categoria = 'pedidos_lgpd_encerrados' AND p.situacao = 'aprovado';

  IF v_meses_reg IS NULL THEN
    v_puladas := pg_catalog.array_append(v_puladas, 'registros_tecnicos');
  ELSE
    FOR v_ficha IN
      SELECT c.id FROM public.clients AS c
       WHERE c.anonimizada_em IS NOT NULL
         AND c.anonimizada_em <= pg_catalog.now() - pg_catalog.make_interval(months => v_meses_reg)
         AND NOT EXISTS (SELECT 1 FROM private.lgpd_fichas_descartadas AS d WHERE d.client_id = c.id)
       ORDER BY COALESCE((SELECT f.tentativas FROM private.lgpd_descarte_falhas AS f WHERE f.client_id = c.id), 0),
                c.anonimizada_em, c.id
       LIMIT _limite_fichas
    LOOP
      BEGIN
        -- a porta da guarda só abre dentro desta subtransação
        PERFORM pg_catalog.set_config('brizu.lgpd_descarte', 'on', true);
        INSERT INTO private.lgpd_descarte_em_curso (transacao, client_id)
        VALUES (pg_catalog.txid_current(), v_ficha);
        v_local := '{}'::jsonb;
        FOR v_t IN SELECT t.ordem, t.tabela FROM private.lgpd_tabelas_do_descarte() AS t ORDER BY t.ordem LOOP
          IF v_t.tabela = 'public.protocol_executions'::regclass THEN
            DELETE FROM public.protocol_executions AS pe
             USING public.procedure_records AS pr
             WHERE pe.procedure_record_id = pr.id AND pr.client_id = v_ficha;
          ELSE
            EXECUTE pg_catalog.format('DELETE FROM %s WHERE client_id = $1', v_t.tabela) USING v_ficha;
          END IF;
          GET DIAGNOSTICS v_n = ROW_COUNT;
          IF v_n > 0 THEN
            v_local := v_local || pg_catalog.jsonb_build_object(v_t.tabela::text, v_n);
          END IF;
        END LOOP;
        INSERT INTO private.lgpd_fichas_descartadas (client_id) VALUES (v_ficha)
          ON CONFLICT (client_id) DO NOTHING;
        DELETE FROM private.lgpd_descarte_falhas AS f WHERE f.client_id = v_ficha;
        DELETE FROM private.lgpd_descarte_em_curso AS m
         WHERE m.transacao = pg_catalog.txid_current() AND m.client_id = v_ficha;
        PERFORM pg_catalog.set_config('brizu.lgpd_descarte', '', true);
        -- soma só depois que a ficha inteira saiu
        FOR v_k, v_v IN SELECT e.key, e.value FROM pg_catalog.jsonb_each_text(v_local) AS e LOOP
          v_tabelas := v_tabelas || pg_catalog.jsonb_build_object(v_k, COALESCE((v_tabelas ->> v_k)::integer, 0) + v_v::integer);
        END LOOP;
        v_fichas := v_fichas + 1;
      EXCEPTION WHEN OTHERS THEN
        -- desfeita a subtransação, o GUC e a marca voltam ao de antes dela
        GET STACKED DIAGNOSTICS v_estado = RETURNED_SQLSTATE;
        v_falhas := v_falhas + 1;
        v_por_estado := v_por_estado || pg_catalog.jsonb_build_object(v_estado,
          COALESCE((v_por_estado ->> v_estado)::integer, 0) + 1);
        INSERT INTO private.lgpd_descarte_falhas AS f (client_id, ultimo_sqlstate)
        VALUES (v_ficha, v_estado)
        ON CONFLICT (client_id) DO UPDATE
          SET tentativas = f.tentativas + 1, ultimo_sqlstate = EXCLUDED.ultimo_sqlstate, ultima_em = pg_catalog.now();
      END;
    END LOOP;
  END IF;
  PERFORM pg_catalog.set_config('brizu.lgpd_descarte', '', true);

  IF v_meses_ped IS NULL THEN
    v_puladas := pg_catalog.array_append(v_puladas, 'pedidos_lgpd_encerrados');
  ELSE
    -- numa subtransação: um erro aqui não desfaz as fichas já descartadas e
    -- fica registrado (SQLSTATE) no platform_audit_log
    BEGIN
      DELETE FROM public.lgpd_pedidos_titular AS p
       WHERE p.id IN (
         SELECT x.id FROM public.lgpd_pedidos_titular AS x
          WHERE x.status <> 'aberto'
            AND x.respondido_em IS NOT NULL
            AND x.respondido_em <= pg_catalog.now() - pg_catalog.make_interval(months => v_meses_ped)
          ORDER BY x.respondido_em, x.id
          LIMIT _limite_pedidos);
      GET DIAGNOSTICS v_pedidos = ROW_COUNT;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_erro_pedidos = RETURNED_SQLSTATE;
      v_pedidos := 0;
    END;
  END IF;

  v_resultado := pg_catalog.jsonb_build_object(
    'fichas', v_fichas, 'falhas', v_falhas, 'falhas_por_sqlstate', v_por_estado, 'tabelas', v_tabelas,
    'pedidos', v_pedidos, 'pedidos_erro', v_erro_pedidos,
    'categorias_nao_aprovadas', pg_catalog.to_jsonb(v_puladas));
  IF v_fichas > 0 OR v_falhas > 0 OR v_pedidos > 0 OR v_erro_pedidos IS NOT NULL THEN
    INSERT INTO public.platform_audit_log (action, actor_id, metadata)
    VALUES ('lgpd_descarte_apos_prazo', NULL, v_resultado);
  END IF;
  RETURN v_resultado;
END;
$$;
COMMENT ON FUNCTION private.lgpd_aplicar_descarte(integer, integer) IS
  'LGPD F4: apaga, por lotes, os registros "reter" das fichas anonimizadas e os pedidos encerrados cujo prazo APROVADO venceu; registra a contagem por tabela em platform_audit_log.';
ALTER FUNCTION private.lgpd_aplicar_descarte(integer, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.lgpd_aplicar_descarte(integer, integer) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.lgpd_agendar_descarte()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE WARNING 'lgpd_agendar_descarte: pg_cron ausente; NÃO agendada. Configure e chame de novo.';
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-lgpd-descarte') THEN
    PERFORM cron.unschedule('brizu-lgpd-descarte');
  END IF;
  PERFORM cron.schedule(
    'brizu-lgpd-descarte',
    '47 4 * * *',
    'SELECT private.lgpd_aplicar_descarte();'
  );
  RETURN true;
END;
$fn$;
COMMENT ON FUNCTION private.lgpd_agendar_descarte() IS
  'LGPD F4: agenda a rotina diária brizu-lgpd-descarte (04:47). Devolve false, com aviso, se o pg_cron faltar.';
ALTER FUNCTION private.lgpd_agendar_descarte() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.lgpd_agendar_descarte() FROM PUBLIC, anon, authenticated, service_role;

-- 4. RPCs da tela da plataforma
CREATE OR REPLACE FUNCTION public.lgpd_prazos_retencao(_ator_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF _ator_id IS NULL OR NOT COALESCE(public.has_role(_ator_id, 'super_admin'::public.app_role), false) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'so_super_admin';
  END IF;
  RETURN (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'categoria', p.categoria, 'meses', p.meses, 'situacao', p.situacao,
             'aprovado_em', p.aprovado_em, 'aprovado_por_email', u.email,
             'atualizado_em', p.atualizado_em)
             ORDER BY p.categoria), '[]'::jsonb)
      FROM private.lgpd_prazos_retencao AS p
      LEFT JOIN auth.users AS u ON u.id = p.aprovado_por);
END;
$$;

CREATE OR REPLACE FUNCTION public.lgpd_definir_prazo_retencao(_ator_id uuid, _categoria text, _meses integer, _aprovar boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_antes private.lgpd_prazos_retencao%ROWTYPE;
  v_depois private.lgpd_prazos_retencao%ROWTYPE;
BEGIN
  IF _ator_id IS NULL OR NOT COALESCE(public.has_role(_ator_id, 'super_admin'::public.app_role), false) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'so_super_admin';
  END IF;
  IF _meses IS NULL OR _meses < 1 OR _meses > 240 OR _aprovar IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'prazo_invalido';
  END IF;
  -- a conta de quem aprova fica travada até o fim (a FK aprovado_por)
  PERFORM 1 FROM auth.users AS u WHERE u.id = _ator_id FOR KEY SHARE;
  SELECT * INTO v_antes FROM private.lgpd_prazos_retencao AS p WHERE p.categoria = _categoria FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'categoria_desconhecida';
  END IF;
  -- salvar sem aprovar e sem mudar o número não revoga uma aprovação (a rotina
  -- pararia calada): nada muda e nada é registrado
  IF NOT _aprovar AND v_antes.situacao = 'aprovado' AND v_antes.meses = _meses THEN
    RETURN pg_catalog.jsonb_build_object('categoria', v_antes.categoria, 'meses', v_antes.meses,
      'situacao', v_antes.situacao, 'aprovado_em', v_antes.aprovado_em);
  END IF;
  -- aprovar grava quem e quando; mudar o número sem aprovar volta a "proposto"
  UPDATE private.lgpd_prazos_retencao AS p
     SET meses = _meses,
         situacao = CASE WHEN _aprovar THEN 'aprovado' ELSE 'proposto' END,
         aprovado_por = CASE WHEN _aprovar THEN _ator_id ELSE NULL END,
         aprovado_em = CASE WHEN _aprovar THEN pg_catalog.now() ELSE NULL END,
         atualizado_em = pg_catalog.now()
   WHERE p.categoria = _categoria
  RETURNING * INTO v_depois;
  INSERT INTO public.platform_audit_log (action, actor_id, metadata)
  VALUES ('lgpd_prazo_retencao', _ator_id, pg_catalog.jsonb_build_object(
    'categoria', _categoria,
    'meses_antes', v_antes.meses, 'situacao_antes', v_antes.situacao,
    'meses', v_depois.meses, 'situacao', v_depois.situacao));
  RETURN pg_catalog.jsonb_build_object('categoria', v_depois.categoria, 'meses', v_depois.meses,
    'situacao', v_depois.situacao, 'aprovado_em', v_depois.aprovado_em);
END;
$$;

-- o prazo aprovado (em meses) ou NULL se só proposto: o texto ao titular só
-- fala em prazo aprovado. Sem ator de propósito: é o mesmo texto para qualquer
-- titular (página pública de privacidade e e-mails), só configuração, sem dado
-- pessoal; segue só para service_role, como as outras.
CREATE OR REPLACE FUNCTION public.lgpd_prazo_aprovado(_categoria text)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT p.meses FROM private.lgpd_prazos_retencao AS p
   WHERE p.categoria = _categoria AND p.situacao = 'aprovado'
$$;

DO $acl$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.lgpd_prazos_retencao(uuid)',
    'public.lgpd_definir_prazo_retencao(uuid, text, integer, boolean)',
    'public.lgpd_prazo_aprovado(text)']
  LOOP
    EXECUTE pg_catalog.format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $acl$;

-- sem a rotina, o dado ficaria guardado além do prazo: pg_cron obrigatório e a
-- rotina tem de ficar agendada e ativa (em dois passos, como na 20261124002650)
DO $agenda$
DECLARE
  _agendou boolean;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE EXCEPTION 'pg_cron ausente: o descarte depois do prazo (LGPD) não pode ficar sem rotina';
  END IF;
  _agendou := private.lgpd_agendar_descarte();
  IF _agendou IS NOT TRUE THEN
    RAISE EXCEPTION 'rotina brizu-lgpd-descarte não foi agendada';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-lgpd-descarte' AND active) THEN
    RAISE EXCEPTION 'rotina brizu-lgpd-descarte não ficou agendada e ativa';
  END IF;
END $agenda$;

COMMIT;
