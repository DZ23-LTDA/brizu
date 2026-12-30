-- Importar clientes por planilha: a gestão traz a lista que já tem, vê antes o que vai entrar e pode desfazer.
--
-- A planilha é lida no navegador. Ao banco chegam só nome, telefone, e-mail e aniversário, linha por linha:
--   * brizu_conferir_importacao_de_clientes diz o que aconteceria com cada linha, sem gravar;
--   * brizu_importar_clientes confere tudo de novo, com a MESMA função, e grava numa transação só. Só cria ficha: a que já
--     existe não muda, nem a arquivada volta. Repetir o mesmo envio (a mesma chave) não cria nada de novo;
--   * brizu_desfazer_importacao_de_clientes, por 30 dias, apaga só as fichas que ela criou e que seguem intocadas;
--   * brizu_importacoes_de_clientes mostra as 20 últimas: quem, quando e quantas.
-- Quem: dona, sócia, administração e gerência (is_shop_manager). Importar e conferir exigem plano que grava; desfazer, não.
-- Importar não registra aceite de ofertas e não manda mensagem. As tabelas não guardam nome, telefone nem linha recusada.
-- LGPD: brizu_fichas_importadas só tem ids e carimbos, e cai com a ficha. A decisão está em
-- tests/sql/lgpd-toda-tabela-tem-decisao.sql: a lista private.lgpd_decisao_por_tabela() é recriada por migração de número
-- maior (3350, 3368 e 3400), que apagaria a linha posta aqui, e a 3400 recusa uma lista diferente da que espera.
-- Roteiro: item 1.238. Rollback: docs/deploy/rollback/20261124003597-desfaz-importar-clientes.sql.
BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE TABLE private.brizu_importacoes_de_clientes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  -- escolhida pela tela a cada planilha conferida: o mesmo envio repetido não importa duas vezes
  chave uuid NOT NULL,
  criada_em timestamptz NOT NULL DEFAULT clock_timestamp(),
  criada_por uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  -- a versão do texto que a pessoa aceitou ("os clientes são da minha empresa...")
  declaracao text NOT NULL CHECK (declaracao ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'),
  linhas integer NOT NULL,
  criadas integer NOT NULL DEFAULT 0,
  desfeita_em timestamptz,
  desfeita_por uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  apagadas integer,
  UNIQUE (shop_id, chave)
);
COMMENT ON TABLE private.brizu_importacoes_de_clientes IS
  'Uma linha por planilha de clientes importada: quem, quando, quantas fichas e se foi desfeita. Sem dado de cliente.';
REVOKE ALL ON private.brizu_importacoes_de_clientes FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE private.brizu_fichas_importadas (
  client_id uuid PRIMARY KEY REFERENCES public.clients (id) ON DELETE CASCADE,
  importacao_id uuid NOT NULL REFERENCES private.brizu_importacoes_de_clientes (id) ON DELETE CASCADE,
  -- clients.updated_at ao nascer: diferente disso, alguém mexeu na ficha
  versao_ao_nascer timestamptz NOT NULL
);
CREATE INDEX brizu_fichas_importadas_importacao_idx ON private.brizu_fichas_importadas (importacao_id);
COMMENT ON TABLE private.brizu_fichas_importadas IS
  'Quais fichas cada importação criou, para poder desfazer. Só ids e o carimbo da ficha ao nascer.';
REVOKE ALL ON private.brizu_fichas_importadas FROM PUBLIC, anon, authenticated, service_role;

-- ── o que acontece com cada linha: a regra única da prévia e da gravação ──────
-- situacao: nova, repetida (na planilha, vale a primeira), ja_cadastrada, arquivada, em_conciliacao ou erro (com motivo)
CREATE FUNCTION private.brizu_conferir_linhas_de_clientes(_shop_id uuid, _linhas jsonb)
RETURNS TABLE (linha integer, situacao text, motivo text, repete integer, nome text, telefone text, email text, aniversario date)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
BEGIN
  IF jsonb_typeof(_linhas) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'planilha_invalida' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(_linhas) NOT BETWEEN 1 AND 2000 OR octet_length(_linhas::text) > 3000000 THEN
    RAISE EXCEPTION 'planilha_fora_do_limite' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH lida AS (
    SELECT o.n, x.linha,
           btrim(regexp_replace(coalesce(x.nome, ''), '\s+', ' ', 'g')) AS nome,
           btrim(coalesce(x.telefone, '')) AS telefone,
           nullif(lower(btrim(x.email)), '') AS email,
           nullif(btrim(x.aniversario), '') AS nasceu
      FROM jsonb_array_elements(_linhas) WITH ORDINALITY AS o(item, n)
     CROSS JOIN LATERAL jsonb_to_record(o.item) AS x(linha integer, nome text, telefone text, email text, aniversario text)
  ), com_data AS (
    SELECT l.*,
           -- a conversão só acontece depois de o texto ser uma data que existe
           CASE WHEN l.nasceu ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND pg_input_is_valid(l.nasceu, 'date')
                THEN l.nasceu::date END AS dia
      FROM lida l
  ), avaliada AS (
    SELECT d.*,
           private.brizu_cadastro_fone_nacional(d.telefone) AS fone,
           CASE
             WHEN d.nome = '' THEN 'sem_nome'
             WHEN length(d.nome) > 120 THEN 'nome_longo'
             WHEN d.telefone = '' THEN 'sem_telefone'
             WHEN NOT private.brizu_fone_nacional_valido(d.telefone) THEN 'telefone_invalido'
             WHEN length(d.email) > 254 OR d.email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN 'email_invalido'
             WHEN d.nasceu IS NOT NULL AND (d.dia BETWEEN date '1900-01-01' AND current_date) IS NOT TRUE THEN 'aniversario_invalido'
           END AS motivo
      FROM com_data d
  ), numerada AS (
    -- só linha boa conta como a primeira: a com erro não tira a vez da seguinte
    SELECT a.*,
           row_number() OVER iguais AS vez,
           first_value(a.linha) OVER iguais AS primeira
      FROM avaliada a
    WINDOW iguais AS (PARTITION BY a.motivo IS NULL, a.fone ORDER BY a.n)
  ), ficha AS (
    -- uma passada só pelas fichas. O índice único não barra o número que só existe em ficha em conciliação: por isso ela conta
    SELECT private.brizu_cadastro_fone_nacional(c.phone) AS fone,
           bool_or(NOT c.telefone_em_conciliacao AND c.archived_at IS NULL) AS ativa,
           bool_or(NOT c.telefone_em_conciliacao AND c.archived_at IS NOT NULL) AS arquivada
      FROM public.clients c
     WHERE c.shop_id = _shop_id AND c.anonimizada_em IS NULL
     GROUP BY 1
  )
  SELECT n.linha,
         CASE
           WHEN n.motivo IS NOT NULL THEN 'erro'
           WHEN f.ativa THEN 'ja_cadastrada'
           WHEN f.arquivada THEN 'arquivada'
           WHEN f.fone IS NOT NULL THEN 'em_conciliacao'
           WHEN n.vez > 1 THEN 'repetida'
           ELSE 'nova'
         END,
         n.motivo,
         CASE WHEN n.motivo IS NULL AND n.vez > 1 AND f.fone IS NULL THEN n.primeira END,
         n.nome, n.fone, n.email, n.dia
    FROM numerada n
    LEFT JOIN ficha f ON f.fone = n.fone
   ORDER BY n.n;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_conferir_linhas_de_clientes(uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- quem pode, com o plano em dia. A recusa não diz se o estabelecimento existe
CREATE FUNCTION private.brizu_exige_gestao_para_importar(_shop_id uuid) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_manager(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF public.dz23_can_write(_shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'shop_is_read_only' USING ERRCODE = '42501';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_exige_gestao_para_importar(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ── 1. a prévia ───────────────────────────────────────────────────────────────
CREATE FUNCTION public.brizu_conferir_importacao_de_clientes(_shop_id uuid, _linhas jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET statement_timeout = '60s'
AS $$
BEGIN
  PERFORM private.brizu_exige_gestao_para_importar(_shop_id);
  RETURN (SELECT jsonb_agg(jsonb_build_object('linha', r.linha, 'situacao', r.situacao, 'motivo', r.motivo, 'repete', r.repete)
                           ORDER BY r.linha)
            FROM private.brizu_conferir_linhas_de_clientes(_shop_id, _linhas) r);
END;
$$;
COMMENT ON FUNCTION public.brizu_conferir_importacao_de_clientes(uuid, jsonb) IS
  'Prévia da importação de clientes, sem gravar: a situação de cada linha. Não devolve dado de ficha que já existe.';
REVOKE ALL ON FUNCTION public.brizu_conferir_importacao_de_clientes(uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_conferir_importacao_de_clientes(uuid, jsonb) TO authenticated;

-- ── 2. a gravação ─────────────────────────────────────────────────────────────
CREATE FUNCTION public.brizu_importar_clientes(_shop_id uuid, _chave uuid, _declaracao text, _linhas jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET statement_timeout = '60s'
AS $$
DECLARE
  v_feita private.brizu_importacoes_de_clientes;
  v_conferidas jsonb;
  v_id uuid;
  v_fones text[];
BEGIN
  PERFORM private.brizu_exige_gestao_para_importar(_shop_id);
  IF _chave IS NULL OR _declaracao IS NULL THEN
    RAISE EXCEPTION 'declaracao_obrigatoria' USING ERRCODE = '22023';
  END IF;

  -- uma importação por vez em cada estabelecimento; quem esperou confere o papel e o plano de novo
  PERFORM pg_advisory_xact_lock(hashtextextended('importar-clientes:' || _shop_id::text, 0));
  PERFORM private.brizu_exige_gestao_para_importar(_shop_id);

  SELECT i.* INTO v_feita FROM private.brizu_importacoes_de_clientes i WHERE i.shop_id = _shop_id AND i.chave = _chave;
  IF FOUND THEN
    -- a resposta se perdeu, a pessoa desfez pela lista e tentou de novo: dizer "cadastrados" seria mentira
    IF v_feita.desfeita_em IS NOT NULL THEN
      RAISE EXCEPTION 'importacao_desfeita' USING ERRCODE = 'P0001';
    END IF;
    RETURN jsonb_build_object('criadas', v_feita.criadas, 'ja_feita', true);
  END IF;

  SELECT jsonb_agg(to_jsonb(r)) INTO v_conferidas FROM private.brizu_conferir_linhas_de_clientes(_shop_id, _linhas) r;

  INSERT INTO private.brizu_importacoes_de_clientes (shop_id, chave, criada_por, declaracao, linhas)
  VALUES (_shop_id, _chave, auth.uid(), _declaracao, jsonb_array_length(v_conferidas))
  RETURNING id INTO v_id;

  -- ON CONFLICT: alguém cadastrou o mesmo número agora, por outra tela. A ficha dele fica como está
  WITH criada AS (
    INSERT INTO public.clients (shop_id, name, phone, email, birthday)
    SELECT _shop_id, r.nome, r.telefone, r.email, r.aniversario
      FROM jsonb_to_recordset(v_conferidas) AS r(situacao text, nome text, telefone text, email text, aniversario date)
     WHERE r.situacao = 'nova'
    ON CONFLICT DO NOTHING
    RETURNING id, phone, updated_at
  ), marcada AS (
    INSERT INTO private.brizu_fichas_importadas (client_id, importacao_id, versao_ao_nascer)
    SELECT c.id, v_id, c.updated_at FROM criada c
  )
  SELECT coalesce(array_agg(c.phone), '{}') INTO v_fones FROM criada c;

  IF cardinality(v_fones) = 0 THEN
    -- nada entrou: não há o que registrar nem o que desfazer
    DELETE FROM private.brizu_importacoes_de_clientes WHERE id = v_id;
  ELSE
    UPDATE private.brizu_importacoes_de_clientes SET criadas = cardinality(v_fones) WHERE id = v_id;
  END IF;

  RETURN jsonb_build_object('criadas', cardinality(v_fones), 'ja_feita', false);
END;
$$;
COMMENT ON FUNCTION public.brizu_importar_clientes(uuid, uuid, text, jsonb) IS
  'Cria as fichas novas da planilha numa transação só, sem mudar nenhuma que já existe. A mesma chave não importa duas vezes.';
REVOKE ALL ON FUNCTION public.brizu_importar_clientes(uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_importar_clientes(uuid, uuid, text, jsonb) TO authenticated;

-- ── 3. desfazer ───────────────────────────────────────────────────────────────
CREATE FUNCTION public.brizu_desfazer_importacao_de_clientes(_shop_id uuid, _importacao_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET statement_timeout = '60s'
AS $$
DECLARE
  v_feita private.brizu_importacoes_de_clientes;
  v_fichas uuid[];
  v_livres uuid[];
  v_usadas uuid[];
  v_onde record;
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_manager(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('importar-clientes:' || _shop_id::text, 0));
  IF public.is_shop_manager(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT i.* INTO v_feita FROM private.brizu_importacoes_de_clientes i WHERE i.id = _importacao_id AND i.shop_id = _shop_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'importacao_nao_encontrada' USING ERRCODE = 'P0002';
  END IF;
  IF v_feita.desfeita_em IS NOT NULL THEN
    RETURN jsonb_build_object('apagadas', v_feita.apagadas, 'ja_desfeita', true, 'mantidas',
      (SELECT count(*) FROM private.brizu_fichas_importadas f WHERE f.importacao_id = _importacao_id));
  END IF;
  IF v_feita.criada_em < clock_timestamp() - interval '30 days' THEN
    RAISE EXCEPTION 'prazo_do_desfazer' USING ERRCODE = 'P0001';
  END IF;

  -- a trava da ficha segura quem está agendando agora: ele termina antes (e a ficha conta como usada) ou espera
  SELECT array_agg(t.id) INTO v_fichas
    FROM (SELECT c.id
            FROM public.clients c
            JOIN private.brizu_fichas_importadas f ON f.client_id = c.id
           WHERE f.importacao_id = _importacao_id AND c.shop_id = _shop_id
           ORDER BY c.id
             FOR UPDATE OF c) t;

  -- lida de novo, depois da trava: intocada, sem conta e com o carimbo de quando nasceu
  SELECT array_agg(c.id) INTO v_livres
    FROM public.clients c
    JOIN private.brizu_fichas_importadas f ON f.client_id = c.id
   WHERE c.id = ANY (v_fichas)
     AND c.updated_at = f.versao_ao_nascer
     AND c.auth_user_id IS NULL AND c.user_id IS NULL
     AND c.archived_at IS NULL AND c.anonimizada_em IS NULL;

  -- nenhuma linha em nenhuma tabela que aponte para a ficha. A lista sai do catálogo: tabela criada amanhã já entra.
  -- Entram também as que guardam o id sem chave estrangeira (pagamentos, por exemplo). Ficam de fora as três que o próprio
  -- cadastro preenche sozinho
  FOR v_onde IN
    SELECT r.oid::regclass::text AS tabela, a.attname AS coluna
      FROM pg_class r
      JOIN pg_namespace n ON n.oid = r.relnamespace
      JOIN pg_attribute a ON a.attrelid = r.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.atttypid = 'uuid'::regtype
     WHERE r.relkind IN ('r', 'p') AND NOT r.relispartition
       AND r.oid::regclass::text <> ALL (ARRAY['private.brizu_ficha_criada', 'private.brizu_fichas_importadas',
                                               'public.client_google_contacts'])
       AND ((n.nspname IN ('public', 'private') AND a.attname IN ('client_id', 'customer_id'))
            OR EXISTS (SELECT 1 FROM pg_constraint k
                        WHERE k.contype = 'f' AND k.conrelid = r.oid AND k.confrelid = 'public.clients'::regclass
                          AND a.attnum = ANY (k.conkey)))
  LOOP
    EXIT WHEN v_livres IS NULL;
    EXECUTE format('SELECT array_agg(DISTINCT t.%1$I) FROM %2$s t WHERE t.%1$I = ANY ($1)', v_onde.coluna, v_onde.tabela)
      INTO v_usadas USING v_livres;
    IF v_usadas IS NOT NULL THEN
      SELECT array_agg(x) INTO v_livres FROM unnest(v_livres) x WHERE x <> ALL (v_usadas);
    END IF;
  END LOOP;

  -- Possíveis duplicadas guarda os ids numa lista, que o laço acima não enxerga
  SELECT array_agg(x) INTO v_livres
    FROM unnest(v_livres) x
   WHERE NOT EXISTS (SELECT 1 FROM public.clientes_telefone_conciliacao k WHERE k.client_ids @> ARRAY[x]);

  -- o contato que o Brizu criou no Google sai também, pela fila da 20261124003391. Sem referência, ele ainda estava sendo
  -- criado: a rotina o acha pela marca do Brizu. O motivo novo é aceito a partir da 20261124003599
  INSERT INTO private.brizu_fora_a_apagar (tipo, motivo, referencia, shop_id, client_id, professional_id, conta)
  SELECT 'google_contato', 'importacao_desfeita', g.resource_name, g.shop_id, g.client_id, g.professional_id,
         private.brizu_conta_em_codigo(g.conta_google)
    FROM public.client_google_contacts g
   WHERE g.client_id = ANY (v_livres)
  ON CONFLICT DO NOTHING;

  DELETE FROM public.clients c WHERE c.id = ANY (v_livres);

  UPDATE private.brizu_importacoes_de_clientes
     SET desfeita_em = clock_timestamp(), desfeita_por = auth.uid(), apagadas = coalesce(cardinality(v_livres), 0)
   WHERE id = _importacao_id;

  RETURN jsonb_build_object('apagadas', coalesce(cardinality(v_livres), 0),
                            'mantidas', coalesce(cardinality(v_fichas), 0) - coalesce(cardinality(v_livres), 0),
                            'ja_desfeita', false);
END;
$$;
COMMENT ON FUNCTION public.brizu_desfazer_importacao_de_clientes(uuid, uuid) IS
  'Até 30 dias depois, apaga as fichas criadas pela importação que seguem sem uso, sem conta e sem alteração. As outras ficam.';
REVOKE ALL ON FUNCTION public.brizu_desfazer_importacao_de_clientes(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_desfazer_importacao_de_clientes(uuid, uuid) TO authenticated;

-- ── 4. as últimas importações ─────────────────────────────────────────────────
CREATE FUNCTION public.brizu_importacoes_de_clientes(_shop_id uuid)
RETURNS TABLE(id uuid, quando timestamp with time zone, quem text, criadas integer, desfeita_em timestamp with time zone,
              apagadas integer, pode_desfazer boolean)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_manager(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT i.id, i.criada_em, p.full_name, i.criadas, i.desfeita_em, i.apagadas,
         i.desfeita_em IS NULL AND i.criada_em >= clock_timestamp() - interval '30 days'
    FROM private.brizu_importacoes_de_clientes i
    LEFT JOIN public.profiles p ON p.id = i.criada_por
   WHERE i.shop_id = _shop_id
   ORDER BY i.criada_em DESC, i.id DESC
   LIMIT 20;
END;
$$;
COMMENT ON FUNCTION public.brizu_importacoes_de_clientes(uuid) IS
  'As 20 últimas importações de clientes do estabelecimento, para a gestão, e se ainda dá para desfazer.';
REVOKE ALL ON FUNCTION public.brizu_importacoes_de_clientes(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_importacoes_de_clientes(uuid) TO authenticated;

-- LGPD: private.brizu_fichas_importadas (client_id) passa a ter decisão por tabela ('apagar') e a anonimização
-- da ficha a apaga. Como esta migração é posterior à última recriação da lista (20261124003400) e da anonimização
-- (20261124003368), o acréscimo é por troca de trecho sobre a definição vigente, na forma reconhecida
-- (pg_temp.trocar): o patch é lido tanto pelo banco quanto pela reconstrução de tests/support/schema-brizu.ts,
-- mantendo a paridade função-a-função (a lista e a anonimização nunca são reescritas à mão). A tabela é permanente,
-- então a decisão por tabela e a exclusão na anonimização também são permanentes: não há desfazer.
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $fn$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '20261124003597: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $fn$;

-- O WHERE strpos(...) = 0 é a guarda de "já aplicado" DESTAS DUAS trocas: se a função vigente já cita
-- brizu_fichas_importadas, o SELECT não devolve linha e pg_temp.trocar nem roda — então o patch LGPD nunca
-- duplica a entrada da lista nem o DELETE, mesmo que estes SELECTs rodem sobre funções já marcadas (replay
-- parcial, restore + re-run do patch). A migração inteira continua de aplicação única pelo sistema de migração
-- (o CREATE TABLE do topo não é reexecutável). A reconstrução de schema-brizu.ts reconhece esta forma (o trecho
-- novo contém a marca), então a paridade função-a-função segue verde.
SELECT pg_temp.trocar('private.lgpd_decisao_por_tabela()',
  $de$('private.brizu_r49_antes', 'client_id', 'apagar'),$de$,
  $para$('private.brizu_r49_antes', 'client_id', 'apagar'),
    ('private.brizu_fichas_importadas', 'client_id', 'apagar'),$para$)
  WHERE strpos(pg_get_functiondef('private.lgpd_decisao_por_tabela()'::regprocedure), 'brizu_fichas_importadas') = 0;

SELECT pg_temp.trocar('public.lgpd_anonimizar_ficha(uuid, uuid)',
  $de$DELETE FROM public.sofia_return_predictions WHERE customer_id = v_ficha.id;$de$,
  $para$DELETE FROM public.sofia_return_predictions WHERE customer_id = v_ficha.id;
    DELETE FROM private.brizu_fichas_importadas WHERE client_id = v_ficha.id;$para$)
  WHERE strpos(pg_get_functiondef('public.lgpd_anonimizar_ficha(uuid, uuid)'::regprocedure), 'brizu_fichas_importadas') = 0;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
