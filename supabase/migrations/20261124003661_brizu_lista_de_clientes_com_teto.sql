-- Lista de clientes: o contato sai da leitura direta pela API e passa por função, com teto e registro
-- (item 1.192; auditoria de segurança pedida pela dona, "cópia em massa de telefone e e-mail").
--
-- Antes: a política de linha "Cli: staff read" (is_shop_staff, 20261124003336) + o GRANT da tabela deixavam
-- qualquer pessoa da equipe (dona, sócia, gerência, recepção) ler, filtrar e paginar nome, TELEFONE e E-MAIL de
-- TODAS as fichas da loja com um GET em /rest/v1/clients — sem login recente, sem registro, sem teto. Exportar
-- (20261124003433) já pedia login recente e avisava a dona; a leitura direta pulava tudo.
--
-- Agora, como a 20261124003582 fez com o cartão: REVOGA por COLUNA de authenticated o contato e o sensível
-- (phone, email, birthday, telefone_em_conciliacao, email_informado_pelo_cliente — e seguem fora as três da 3582).
-- A política de linha e o NOME continuam: agenda, comanda, check-in e a busca por nome seguem iguais. O contato
-- só sai por função SECURITY DEFINER com search_path fixo, da própria loja, com teto e registro:
--   * brizu_contatos_das_fichas(shop, ids[]): contato de até 50 fichas por chamada (agenda, hoje, ficha, lista);
--   * brizu_lista_de_clientes(shop, segmento, busca, cursor, tamanho): a tela da lista, página até 50, busca por
--     nome ou telefone (termo só com símbolos devolve nada), com o contato e a contagem;
--   * brizu_meu_contato(): o cliente lê o contato das PRÓPRIAS fichas (o GRANT de coluna vale também para as
--     políticas self; StepClientInfo e o pré-cadastro usam esta função).
-- As três — e o exportar (3433) — contam no MESMO volume por (pessoa, loja, dia UTC), senão troca-se de porta.
-- Registro sem dado de cliente (private.brizu_leitura_de_contato). Passando do teto de AVISO, a dona é avisada por
-- e-mail (uma vez por dia); passando do teto de LOGIN, as funções exigem login dos últimos 15 minutos
-- (private.brizu_login_recente) em vez de só avisar. Tetos configuráveis (private.brizu_config_leitura_contato).
--
-- Também: a view public.client_intelligence (security_invoker) deixa de expor phone (era a porta dos fundos);
-- e public.brizu_salvar_ficha SEGUE SECURITY INVOKER: para não ter de ler a coluna email (revogada), divide o
-- UPDATE — nome/aniversário num, e-mail noutro (só em ficha sem titular, condicionado por auth_user_id/user_id,
-- sem LER a coluna). Assim o gate restritivo dz23_write_gate_update recusa a loja sem plano (42501) de graça e
-- nenhuma porta DEFINER exposta ao cliente grava em clients. A autorização não muda: já confere is_shop_staff.
-- Gravar/editar ficha, criar ficha rápida, cartão e cobrança (servidor) seguem; o app novo fala com o banco novo.
--
-- Fora deste corte (follow-up, telefone por outra porta): whatsapp_conversations (staff) e
-- whatsapp_campaign_recipients (gestão) — dados distintos, com política própria.
-- Prova: tests/sql/lista-de-clientes-com-teto.sql. Roteiro: item 1.192.
-- Rollback: docs/deploy/rollback/20261124003661-desfaz-lista-de-clientes-com-teto.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

-- 1) REGISTRO de leitura de contato, por pessoa, loja e dia UTC. Sem dado de cliente. Limpeza oportunista (30 dias).
CREATE TABLE private.brizu_leitura_de_contato (
  user_id uuid NOT NULL,
  shop_id uuid NOT NULL,
  dia date NOT NULL,
  quantidade integer NOT NULL DEFAULT 0,
  avisou boolean NOT NULL DEFAULT false,
  PRIMARY KEY (user_id, shop_id, dia)
);
REVOKE ALL ON TABLE private.brizu_leitura_de_contato FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_leitura_de_contato IS
  'Brizu 3661: quantas fichas com contato cada pessoa leu por loja e dia (funções de lista/contato e export). Sem dado de cliente; o aviso à dona sai uma vez por dia (avisou).';

-- 2) TETOS configuráveis (uma linha). Padrão a partir do uso normal de uma recepção num dia cheio:
--    ~500-1000 leituras de contato/dia (agenda, fichas, páginas da lista, buscas); a base inteira é cópia em massa.
CREATE TABLE private.brizu_config_leitura_contato (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  teto_aviso integer NOT NULL DEFAULT 800 CHECK (teto_aviso > 0),
  teto_login integer NOT NULL DEFAULT 2000 CHECK (teto_login >= teto_aviso)
);
REVOKE ALL ON TABLE private.brizu_config_leitura_contato FROM PUBLIC, anon, authenticated, service_role;
INSERT INTO private.brizu_config_leitura_contato (id) VALUES (true);
COMMENT ON TABLE private.brizu_config_leitura_contato IS
  'Brizu 3661: tetos de leitura de contato por pessoa/loja/dia. teto_aviso: avisa a dona. teto_login: exige login recente.';

-- 2a) os tetos (com padrão seguro caso a linha falte)
CREATE FUNCTION private.brizu_tetos_de_contato(OUT teto_aviso integer, OUT teto_login integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(g.teto_aviso, 800), coalesce(g.teto_login, 2000)
    FROM (SELECT 1) u
    LEFT JOIN private.brizu_config_leitura_contato g ON g.id = true;
$$;
REVOKE ALL ON FUNCTION private.brizu_tetos_de_contato(OUT integer, OUT integer) FROM PUBLIC, anon, authenticated, service_role;

-- 2b) o total do dia da pessoa nesta loja (0 se não houver)
CREATE FUNCTION private.brizu_total_de_contato(_shop_id uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(
    (SELECT l.quantidade FROM private.brizu_leitura_de_contato l
      WHERE l.user_id = auth.uid() AND l.shop_id = _shop_id AND l.dia = (pg_catalog.now() AT TIME ZONE 'UTC')::date),
    0);
$$;
REVOKE ALL ON FUNCTION private.brizu_total_de_contato(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- 2c) soma _quantos ao dia; _avisar liga o aviso à dona ao cruzar o teto de aviso (uma vez por dia). Limpeza oportunista.
CREATE FUNCTION private.brizu_somar_contato(_shop_id uuid, _quantos integer, _avisar boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_quem constant uuid := auth.uid();
  v_dia constant date := (pg_catalog.now() AT TIME ZONE 'UTC')::date;
  v_antes integer;
  v_depois integer;
  v_avisou boolean;
  v_teto_aviso integer;
  v_teto_login integer;
BEGIN
  IF v_quem IS NULL OR _quantos IS NULL OR _quantos <= 0 THEN RETURN; END IF;
  -- some, trazendo o estado de antes
  INSERT INTO private.brizu_leitura_de_contato AS l (user_id, shop_id, dia, quantidade)
  VALUES (v_quem, _shop_id, v_dia, _quantos)
  ON CONFLICT (user_id, shop_id, dia) DO UPDATE
    SET quantidade = l.quantidade + EXCLUDED.quantidade
  RETURNING (l.quantidade - _quantos), l.quantidade, l.avisou INTO v_antes, v_depois, v_avisou;

  -- limpeza oportunista do que passou de 30 dias (desta pessoa nesta loja)
  DELETE FROM private.brizu_leitura_de_contato l
   WHERE l.user_id = v_quem AND l.shop_id = _shop_id AND l.dia < v_dia - 30;

  IF _avisar IS NOT TRUE OR v_avisou THEN RETURN; END IF;
  SELECT t.teto_aviso, t.teto_login INTO v_teto_aviso, v_teto_login FROM private.brizu_tetos_de_contato() t;
  -- cruzou o teto de aviso agora (não estava acima, passou a estar)
  IF v_antes <= v_teto_aviso AND v_depois > v_teto_aviso THEN
    UPDATE private.brizu_leitura_de_contato l SET avisou = true
     WHERE l.user_id = v_quem AND l.shop_id = _shop_id AND l.dia = v_dia;
    INSERT INTO private.brizu_avisos_por_email (user_id, tipo, dados)
    SELECT s.owner_id, 'clientes.leitura_em_massa',
           pg_catalog.jsonb_build_object(
             'estabelecimento', s.name, 'fuso', s.timezone, 'quando', pg_catalog.clock_timestamp(),
             'quantidade', v_depois, 'pela_dona', s.owner_id = v_quem,
             'quem', (SELECT p.full_name FROM public.profiles p WHERE p.id = v_quem))
      FROM public.shops s
     WHERE s.id = _shop_id AND s.owner_id IS NOT NULL;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_somar_contato(uuid, integer, boolean) FROM PUBLIC, anon, authenticated, service_role;

-- 2d) a régua que as funções interativas aplicam ANTES de devolver: passando do teto de login sem login recente, recusa
CREATE FUNCTION private.brizu_exige_contato(_shop_id uuid, _quantos integer)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_atual integer;
  v_teto_login integer;
BEGIN
  IF _quantos IS NULL OR _quantos <= 0 THEN RETURN; END IF;
  -- serializa por pessoa e loja na transação: ler o total e somar viram um passo só (sem corrida no teto),
  -- a mesma trava do exportar (20261124003324)
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('brizu-contato:' || _shop_id::text || ':' || auth.uid()::text, 0));
  v_atual := private.brizu_total_de_contato(_shop_id);
  SELECT t.teto_login INTO v_teto_login FROM private.brizu_tetos_de_contato() t;
  IF v_atual + _quantos > v_teto_login AND NOT private.brizu_login_recente() THEN
    RAISE EXCEPTION 'LOGIN_RECENTE_NECESSARIO' USING ERRCODE = 'P0001';
  END IF;
  PERFORM private.brizu_somar_contato(_shop_id, _quantos, true);
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_exige_contato(uuid, integer) FROM PUBLIC, anon, authenticated, service_role;

-- 2e) dobra de acento para a busca por nome (sem a extensão unaccent): acento-insensível nos dois lados
CREATE FUNCTION private.brizu_sem_acento(_t text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT pg_catalog.translate(pg_catalog.lower(coalesce(_t, '')),
    'áàâãäçéèêëíìîïñóòôõöúùûüýÿ',
    'aaaaaceeeeiiiinooooouuuuyy');
$$;
REVOKE ALL ON FUNCTION private.brizu_sem_acento(text) FROM PUBLIC, anon, authenticated, service_role;

-- 3) F1: contato de até 50 fichas por chamada, da própria loja (agenda, hoje, ficha, lista)
CREATE FUNCTION public.brizu_contatos_das_fichas(_shop_id uuid, _ids uuid[])
RETURNS TABLE(id uuid, phone text, email text, birthday date)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_quantos integer;
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_staff(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- cardinality (não array_length(_ids,1)): conta TODOS os elementos, inclusive em array multidimensional,
  -- senão um _ids 50x40 passaria na 1a dimensão e o ANY(_ids) leria 2000 contatos numa só chamada
  IF coalesce(pg_catalog.cardinality(_ids), 0) > 50 THEN
    RAISE EXCEPTION 'muitos_ids' USING ERRCODE = '22023';
  END IF;
  SELECT pg_catalog.count(*)::integer INTO v_quantos
    FROM public.clients c
   WHERE c.shop_id = _shop_id AND c.id = ANY(_ids) AND c.anonimizada_em IS NULL;
  PERFORM private.brizu_exige_contato(_shop_id, v_quantos);
  RETURN QUERY
  SELECT c.id, c.phone, c.email, c.birthday
    FROM public.clients c
   WHERE c.shop_id = _shop_id AND c.id = ANY(_ids) AND c.anonimizada_em IS NULL;
END;
$$;
COMMENT ON FUNCTION public.brizu_contatos_das_fichas(uuid, uuid[]) IS
  'Brizu 3661: contato (telefone, e-mail, aniversário) de até 50 fichas por chamada, da própria loja, para a equipe. Conta no volume de leitura de contato e exige login recente acima do teto.';
REVOKE ALL ON FUNCTION public.brizu_contatos_das_fichas(uuid, uuid[]) FROM PUBLIC, anon, authenticated, service_role;
-- só a tela (equipe), com a sessão da pessoa; confere is_shop_staff por dentro e recusa auth.uid() nulo.
-- Sofia e a proteção de receita a chamam com a sessão do próprio usuário (JWT), não como service_role.
GRANT EXECUTE ON FUNCTION public.brizu_contatos_das_fichas(uuid, uuid[]) TO authenticated;

-- 4) F2: a tela da lista. Página até 50, com o contato; busca por nome ou telefone (termo só com símbolos devolve
--    nada); "Todos" (cursor created_at,id) ou um segmento (cursor ltv,client_id pela view). Devolve fichas, próximo e total.
CREATE FUNCTION public.brizu_lista_de_clientes(
  _shop_id uuid,
  _segmento text DEFAULT NULL,
  _busca text DEFAULT NULL,
  _cursor jsonb DEFAULT NULL,
  _tamanho integer DEFAULT 50
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tam integer := least(greatest(coalesce(_tamanho, 50), 1), 50);
  v_termo text := pg_catalog.btrim(coalesce(_busca, ''));
  v_tem_alnum boolean := v_termo ~ '[[:alnum:]]';
  v_filtra boolean;
  v_padrao text;
  v_digitos text := '';
  v_fone boolean := false;
  v_fichas jsonb := '[]'::jsonb;
  v_total integer := 0;
  v_proximo jsonb := NULL;
  v_tem_proximo boolean := false;
  v_quantos integer;
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_staff(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- termo não vazio só com símbolos: não é a lista inteira, é "nenhum cliente"
  IF v_termo <> '' AND NOT v_tem_alnum THEN
    RETURN pg_catalog.jsonb_build_object('fichas', '[]'::jsonb, 'proximo', NULL, 'total', 0);
  END IF;
  v_filtra := pg_catalog.length(v_termo) >= 2 AND v_tem_alnum;
  -- ILIKE literal: escapa \, % e _
  v_padrao := '%' || pg_catalog.replace(pg_catalog.replace(pg_catalog.replace(v_termo, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  -- telefone: termo só com dígitos e sinais de número, com 2+ dígitos (como pareceTelefone/filtroDaBusca)
  v_fone := v_filtra AND v_termo ~ '^[0-9[:space:]+().-]+$' AND v_termo ~ '[0-9].*[0-9]';
  v_digitos := pg_catalog.regexp_replace(v_termo, '[^0-9]', '', 'g');
  IF v_fone AND (v_termo LIKE '+55%' OR (pg_catalog.length(v_digitos) >= 12 AND pg_catalog.substr(v_digitos, 1, 2) = '55')) THEN
    v_digitos := pg_catalog.substr(v_digitos, 3);  -- o 55 do país não fica na ficha
  END IF;
  IF pg_catalog.length(v_digitos) < 2 THEN v_fone := false; END IF;

  -- contagem apenas (o chip de total): _tamanho <= 0 devolve só o total, sem ler contato.
  -- Buscar por TELEFONE na contagem é um oráculo (existe ficha com este número?): conta no volume
  -- e passa pela régua, para não virar porta de sondagem. Contar por nome/segmento não conta.
  IF _tamanho IS NOT NULL AND _tamanho <= 0 THEN
    IF v_fone THEN PERFORM private.brizu_exige_contato(_shop_id, 1); END IF;
    IF _segmento IS NULL THEN
      SELECT pg_catalog.count(*)::integer INTO v_total
        FROM public.clients c
       WHERE c.shop_id = _shop_id
         AND c.anonimizada_em IS NULL
         AND (NOT v_filtra OR private.brizu_sem_acento(c.name) ILIKE private.brizu_sem_acento(v_padrao) ESCAPE '\' OR (v_fone AND c.phone LIKE ('%' || v_digitos || '%')));
    ELSE
      SELECT pg_catalog.count(*)::integer INTO v_total
        FROM public.client_intelligence ci JOIN public.clients c ON c.id = ci.client_id
       WHERE ci.shop_id = _shop_id AND ci.segment = _segmento
         AND c.anonimizada_em IS NULL
         AND (NOT v_filtra OR private.brizu_sem_acento(c.name) ILIKE private.brizu_sem_acento(v_padrao) ESCAPE '\' OR (v_fone AND c.phone LIKE ('%' || v_digitos || '%')));
    END IF;
    RETURN pg_catalog.jsonb_build_object('fichas', '[]'::jsonb, 'proximo', NULL, 'total', v_total);
  END IF;

  IF _segmento IS NULL THEN
    -- "Todos": mais novas primeiro (created_at, id). Lê uma a mais para saber se há próxima.
    WITH filtrada AS (
      SELECT c.id, c.name, c.phone, c.email, c.loyalty_points, c.cashback_balance, c.total_no_shows, c.created_at
        FROM public.clients c
       WHERE c.shop_id = _shop_id
         AND c.anonimizada_em IS NULL
         AND (NOT v_filtra OR private.brizu_sem_acento(c.name) ILIKE private.brizu_sem_acento(v_padrao) ESCAPE '\'
              OR (v_fone AND c.phone LIKE ('%' || v_digitos || '%')))
         AND (_cursor IS NULL
              OR (c.created_at, c.id) < ((_cursor->>'created_at')::timestamptz, (_cursor->>'id')::uuid))
       ORDER BY c.created_at DESC, c.id DESC
       LIMIT v_tam + 1
    ), numerada AS (
      SELECT f.*, pg_catalog.row_number() OVER (ORDER BY f.created_at DESC, f.id DESC) AS rn FROM filtrada f
    )
    SELECT coalesce(pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object('id', n.id, 'name', n.name, 'phone', n.phone, 'email', n.email,
               'loyalty_points', n.loyalty_points, 'cashback_balance', n.cashback_balance,
               'total_no_shows', n.total_no_shows, 'created_at', n.created_at)
             ORDER BY n.rn) FILTER (WHERE n.rn <= v_tam), '[]'::jsonb),
           (SELECT pg_catalog.count(*) > v_tam FROM numerada),
           (SELECT pg_catalog.jsonb_build_object('tipo', 'ficha', 'created_at', x.created_at, 'id', x.id)
              FROM numerada x WHERE x.rn = v_tam)
      INTO v_fichas, v_tem_proximo, v_proximo
      FROM numerada n;
    SELECT pg_catalog.count(*)::integer INTO v_total
      FROM public.clients c
     WHERE c.shop_id = _shop_id
       AND c.anonimizada_em IS NULL
       AND (NOT v_filtra OR private.brizu_sem_acento(c.name) ILIKE private.brizu_sem_acento(v_padrao) ESCAPE '\' OR (v_fone AND c.phone LIKE ('%' || v_digitos || '%')));
  ELSE
    -- segmento: a view client_intelligence dita a ordem (maior gasto, depois o id)
    WITH filtrada AS (
      SELECT c.id, c.name, c.phone, c.email, c.loyalty_points, c.cashback_balance, c.total_no_shows, c.created_at,
             ci.ltv AS ci_ltv, ci.client_id AS ci_id
        FROM public.client_intelligence ci
        JOIN public.clients c ON c.id = ci.client_id
       WHERE ci.shop_id = _shop_id AND ci.segment = _segmento
         AND c.anonimizada_em IS NULL
         AND (NOT v_filtra OR private.brizu_sem_acento(c.name) ILIKE private.brizu_sem_acento(v_padrao) ESCAPE '\' OR (v_fone AND c.phone LIKE ('%' || v_digitos || '%')))
         AND (_cursor IS NULL
              OR (ci.ltv < (_cursor->>'ltv')::numeric)
              OR (ci.ltv = (_cursor->>'ltv')::numeric AND ci.client_id > (_cursor->>'client_id')::uuid))
       ORDER BY ci.ltv DESC, ci.client_id ASC
       LIMIT v_tam + 1
    ), numerada AS (
      SELECT f.*, pg_catalog.row_number() OVER (ORDER BY f.ci_ltv DESC, f.ci_id ASC) AS rn FROM filtrada f
    )
    SELECT coalesce(pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object('id', n.id, 'name', n.name, 'phone', n.phone, 'email', n.email,
               'loyalty_points', n.loyalty_points, 'cashback_balance', n.cashback_balance,
               'total_no_shows', n.total_no_shows, 'created_at', n.created_at)
             ORDER BY n.rn) FILTER (WHERE n.rn <= v_tam), '[]'::jsonb),
           (SELECT pg_catalog.count(*) > v_tam FROM numerada),
           (SELECT pg_catalog.jsonb_build_object('tipo', 'segmento', 'ltv', x.ci_ltv::text, 'client_id', x.ci_id)
              FROM numerada x WHERE x.rn = v_tam)
      INTO v_fichas, v_tem_proximo, v_proximo
      FROM numerada n;
    SELECT pg_catalog.count(*)::integer INTO v_total
      FROM public.client_intelligence ci JOIN public.clients c ON c.id = ci.client_id
     WHERE ci.shop_id = _shop_id AND ci.segment = _segmento
       AND c.anonimizada_em IS NULL
       AND (NOT v_filtra OR private.brizu_sem_acento(c.name) ILIKE private.brizu_sem_acento(v_padrao) ESCAPE '\' OR (v_fone AND c.phone LIKE ('%' || v_digitos || '%')));
  END IF;

  IF NOT v_tem_proximo THEN v_proximo := NULL; END IF;

  -- o volume conta pelas fichas DEVOLVIDAS nesta página
  v_quantos := pg_catalog.jsonb_array_length(v_fichas);
  -- busca por telefone que não acha ninguém ainda conta 1: sondar números errados não sai de graça
  PERFORM private.brizu_exige_contato(_shop_id, greatest(v_quantos, CASE WHEN v_fone THEN 1 ELSE 0 END));
  RETURN pg_catalog.jsonb_build_object('fichas', v_fichas, 'proximo', v_proximo, 'total', v_total);
END;
$$;
COMMENT ON FUNCTION public.brizu_lista_de_clientes(uuid, text, text, jsonb, integer) IS
  'Brizu 3661: a tela da lista de clientes, página até 50, com o contato, busca por nome ou telefone (termo só com símbolos devolve nada). Conta no volume de leitura de contato e exige login recente acima do teto.';
REVOKE ALL ON FUNCTION public.brizu_lista_de_clientes(uuid, text, text, jsonb, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_lista_de_clientes(uuid, text, text, jsonb, integer) TO authenticated;

-- 5) F3: o cliente lê o contato das PRÓPRIAS fichas (self). Sem is_shop_staff, sem teto (dado da própria pessoa, até 10).
CREATE FUNCTION public.brizu_meu_contato()
RETURNS TABLE(id uuid, shop_id uuid, name text, phone text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT c.id, c.shop_id, c.name, c.phone
    FROM public.clients c
   WHERE (c.auth_user_id = auth.uid() OR c.user_id = auth.uid())
     AND auth.uid() IS NOT NULL
     AND c.anonimizada_em IS NULL
     -- o mesmo corte da política self "Cli: public booking self read" (20261124003336): quem entra num
     -- aparelho ainda não confirmado não lê o contato da ficha que herdou o número
     AND public.brizu_ficha_mostra(c.id, NULL)
   ORDER BY c.created_at DESC
   -- são as fichas da PRÓPRIA conta (auth.uid), conjunto naturalmente pequeno: não há teto aqui. O teto de 10
   -- truncava, e /app/perfil confere com .every() se TODAS as fichas já têm o número novo — com >10 fichas a 11ª
   -- em conflito sumia e o aviso dizia "trocado" mentindo. 200 não trunca nenhum cliente real e limita o patológico.
   LIMIT 200;
$$;
COMMENT ON FUNCTION public.brizu_meu_contato() IS
  'Brizu 3661: o contato (nome, telefone) das fichas da própria pessoa, para o pré-cadastro de agendamento. Só as fichas ligadas à conta de quem chama.';
REVOKE ALL ON FUNCTION public.brizu_meu_contato() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_meu_contato() TO authenticated;

-- 5b) F4: as contas de fidelidade da loja por pontos, com busca por nome ou telefone (o resgate escolhe o cliente).
--     Mesma régua de teto/registro: filtra por telefone no servidor, que authenticated não lê mais direto.
CREATE FUNCTION public.brizu_contas_de_fidelidade(_shop_id uuid, _busca text, _quantas integer)
RETURNS TABLE(client_id uuid, conta_id uuid, name text, phone text, points integer, cashback_cents integer, tier text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_quantas integer := least(greatest(coalesce(_quantas, 20), 1), 50);
  v_termo text := pg_catalog.btrim(coalesce(_busca, ''));
  v_filtra boolean;
  v_padrao text;
  v_digitos text := '';
  v_fone boolean := false;
  v_n integer;
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_staff(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  -- a busca de fidelidade filtra a partir de 1 caractere pesquisável (como hoje); só símbolos não filtra
  v_filtra := pg_catalog.length(v_termo) >= 1 AND v_termo ~ '[[:alnum:]]';
  v_padrao := '%' || pg_catalog.replace(pg_catalog.replace(pg_catalog.replace(v_termo, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  v_fone := v_filtra AND v_termo ~ '^[0-9[:space:]+().-]+$' AND v_termo ~ '[0-9].*[0-9]';
  v_digitos := pg_catalog.regexp_replace(v_termo, '[^0-9]', '', 'g');
  IF v_fone AND (v_termo LIKE '+55%' OR (pg_catalog.length(v_digitos) >= 12 AND pg_catalog.substr(v_digitos, 1, 2) = '55')) THEN
    v_digitos := pg_catalog.substr(v_digitos, 3);
  END IF;
  IF pg_catalog.length(v_digitos) < 2 THEN v_fone := false; END IF;

  SELECT pg_catalog.count(*)::integer INTO v_n FROM (
    SELECT la.id
      FROM public.loyalty_accounts la JOIN public.clients c ON c.id = la.client_id
     WHERE la.shop_id = _shop_id AND c.shop_id = _shop_id AND c.anonimizada_em IS NULL
       AND (NOT v_filtra OR private.brizu_sem_acento(c.name) ILIKE private.brizu_sem_acento(v_padrao) ESCAPE '\'
            OR (v_fone AND c.phone LIKE ('%' || v_digitos || '%')))
     ORDER BY la.points DESC, la.id
     LIMIT v_quantas + 1) z;
  -- busca por telefone que não acha ninguém ainda conta 1 (mesma régua anti-sondagem)
  PERFORM private.brizu_exige_contato(_shop_id, greatest(v_n, CASE WHEN v_fone THEN 1 ELSE 0 END));

  RETURN QUERY
  SELECT la.client_id, la.id, c.name, c.phone, la.points, la.cashback_cents, la.tier
    FROM public.loyalty_accounts la JOIN public.clients c ON c.id = la.client_id
   WHERE la.shop_id = _shop_id AND c.shop_id = _shop_id AND c.anonimizada_em IS NULL
     AND (NOT v_filtra OR private.brizu_sem_acento(c.name) ILIKE private.brizu_sem_acento(v_padrao) ESCAPE '\'
          OR (v_fone AND c.phone LIKE ('%' || v_digitos || '%')))
   ORDER BY la.points DESC, la.id
   LIMIT v_quantas + 1;
END;
$$;
COMMENT ON FUNCTION public.brizu_contas_de_fidelidade(uuid, text, integer) IS
  'Brizu 3661: contas de fidelidade da loja por pontos, com busca por nome ou telefone e o contato, para o resgate. Conta no volume de leitura de contato e exige login recente acima do teto.';
REVOKE ALL ON FUNCTION public.brizu_contas_de_fidelidade(uuid, text, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_contas_de_fidelidade(uuid, text, integer) TO authenticated;

-- 5c) F5: a ficha (id, nome) de um telefone da loja, fora as marcadas para conciliação, para a criação rápida
--     (procura-ou-cria). Filtra por telefone no servidor (authenticated não lê a coluna); devolve só id e nome,
--     nunca o telefone. Conta 1 no volume e passa pela régua: é um oráculo telefone->cliente, e sondar números
--     em sequência esbarra no teto, como as outras leituras de contato.
CREATE FUNCTION public.brizu_ficha_por_telefone(_shop_id uuid, _phone text)
RETURNS TABLE(id uuid, name text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_staff(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  PERFORM private.brizu_exige_contato(_shop_id, 1);
  RETURN QUERY
  SELECT c.id, c.name
    FROM public.clients c
   WHERE c.shop_id = _shop_id AND c.phone = _phone AND c.telefone_em_conciliacao = false AND c.anonimizada_em IS NULL
   LIMIT 1;
END;
$$;
COMMENT ON FUNCTION public.brizu_ficha_por_telefone(uuid, text) IS
  'Brizu 3661: a ficha (id, nome) de um telefone da loja (fora as em conciliação), para a criação rápida procurar-ou-criar. Não devolve o telefone, mas é um oráculo telefone->cliente: conta 1 no volume e passa pela régua do teto.';
REVOKE ALL ON FUNCTION public.brizu_ficha_por_telefone(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
-- só a tela (criação rápida / Sofia, sempre com a sessão da pessoa); confere is_shop_staff e recusa auth.uid() nulo
GRANT EXECUTE ON FUNCTION public.brizu_ficha_por_telefone(uuid, text) TO authenticated;

-- 5d) o exportar (20261124003433) entra no MESMO volume diário que as funções acima. Sem isto ele seria a
--    porta de fuga: ler a lista até o teto e depois baixar o resto sem contar. Acrescenta uma linha ao corpo
--    de antes (PERFORM private.brizu_exige_contato). NÃO bloqueia o exportar — ele já exigiu login recente —,
--    só soma v_quantos contatos ao registro por (pessoa, loja, dia). Corpo restante idêntico ao da 3433.
CREATE OR REPLACE FUNCTION public.brizu_exportar_clientes(_shop_id uuid, _so_ativos boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_quem constant uuid := auth.uid();
  v_quantos integer;
  v_lista jsonb;
BEGIN
  IF v_quem IS NULL OR public.brizu_dona_da_loja(_shop_id, v_quem) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF NOT private.brizu_login_recente() THEN
    RAISE EXCEPTION 'LOGIN_RECENTE_NECESSARIO' USING ERRCODE = 'P0001';
  END IF;
  -- resgate de conta (20261124003445)
  IF private.brizu_loja_travada_por_resgate(_shop_id) IS NOT NULL THEN
    RAISE EXCEPTION 'resgate_em_andamento' USING ERRCODE = '42501', DETAIL = private.brizu_loja_travada_por_resgate(_shop_id)::text;
  END IF;
  IF _so_ativos IS NULL THEN
    RAISE EXCEPTION 'invalid filter' USING ERRCODE = '22023';
  END IF;

  -- dois pedidos juntos da mesma pessoa: o segundo espera e já conta o registro do primeiro
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('exportar-clientes:' || _shop_id::text || ':' || v_quem::text, 0));
  IF (SELECT pg_catalog.count(*)
        FROM public.audit_logs a
       WHERE a.shop_id = _shop_id
         AND a.actor_id = v_quem
         AND a.action = 'clientes.exportados'
         AND a.created_at > pg_catalog.clock_timestamp() - interval '1 hour') >= 5 THEN
    RAISE EXCEPTION 'LIMITE_DE_EXPORTACOES' USING ERRCODE = 'P0001';
  END IF;

  -- a posse vai de novo na leitura: ela pode ter mudado durante a espera
  SELECT pg_catalog.count(*)::integer,
         pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'nome', c.name,
           'telefone', c.phone,
           'email', c.email,
           'aniversario', c.birthday,
           'cliente_desde', c.created_at,
           -- sem conta ligada não há aceite que valha: poupa a conta na maioria das fichas
           'aceita_ofertas', c.auth_user_id IS NOT NULL
             AND private.dz23_has_active_marketing_consent(c.shop_id, c.id, pg_catalog.clock_timestamp())
         ) ORDER BY pg_catalog.lower(c.name), c.id)
    INTO v_quantos, v_lista
    FROM public.clients c
   WHERE c.shop_id = _shop_id
     AND c.anonimizada_em IS NULL
     AND (NOT _so_ativos OR c.archived_at IS NULL)
     AND (SELECT public.brizu_dona_da_loja(_shop_id, v_quem));

  -- sem cliente não há arquivo, e não há o que registrar; quem perdeu a posse durante a espera ouve a recusa, não "vazio"
  IF v_quantos = 0 THEN
    IF public.brizu_dona_da_loja(_shop_id, v_quem) IS NOT TRUE THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
    END IF;
    RETURN pg_catalog.jsonb_build_object('quantidade', 0, 'clientes', '[]'::jsonb);
  END IF;

  -- MESMO volume da lista de clientes (20261124003661): soma os contatos exportados por (pessoa, loja, dia).
  -- Não bloqueia (login recente já exigido acima), só registra, para o exportar não ser a porta de fuga do teto.
  PERFORM private.brizu_exige_contato(_shop_id, v_quantos);

  INSERT INTO public.audit_logs (shop_id, actor_id, action, entity_type, metadata, created_at)
  VALUES (_shop_id, v_quem, 'clientes.exportados', 'clients',
          pg_catalog.jsonb_build_object('filtro', CASE WHEN _so_ativos THEN 'ativos' ELSE 'todos' END,
                                        'quantidade', v_quantos),
          pg_catalog.clock_timestamp());

  -- a dona recebe quem, quando e quantos, também quando a saída foi pela conta dela: pode não ter sido ela
  INSERT INTO private.brizu_avisos_por_email (user_id, tipo, dados)
  SELECT s.owner_id, 'clientes.exportados',
         pg_catalog.jsonb_build_object(
           'estabelecimento', s.name, 'fuso', s.timezone, 'quando', pg_catalog.clock_timestamp(), 'quantidade', v_quantos,
           'com_arquivados', NOT _so_ativos, 'pela_dona', s.owner_id = v_quem,
           'quem', (SELECT p.full_name FROM public.profiles p WHERE p.id = v_quem))
    FROM public.shops s
   WHERE s.id = _shop_id AND s.owner_id IS NOT NULL;

  RETURN pg_catalog.jsonb_build_object('quantidade', v_quantos, 'clientes', v_lista);
END;
$function$;

-- 6) a view de indicadores deixa de expor phone (era a porta dos fundos; security_invoker lia clients.phone).
--    Remove uma coluna do meio: CREATE OR REPLACE não dá conta, então recria e devolve os GRANTs de antes.
DROP VIEW IF EXISTS public.client_intelligence;
CREATE VIEW public.client_intelligence WITH (security_invoker='on') AS
 SELECT c.id AS client_id,
    c.shop_id,
    c.name,
    c.reliability_score,
    COALESCE(sum(a.price) FILTER (WHERE (a.status = 'completed'::public.appointment_status)), (0)::numeric) AS ltv,
    COALESCE(avg(a.price) FILTER (WHERE (a.status = 'completed'::public.appointment_status)), (0)::numeric) AS ticket_medio,
    (count(*) FILTER (WHERE (a.status = 'completed'::public.appointment_status)))::integer AS visits,
    max(a.starts_at) FILTER (WHERE (a.status = 'completed'::public.appointment_status)) AS last_visit,
        CASE
            WHEN ((COALESCE(sum(a.price) FILTER (WHERE (a.status = 'completed'::public.appointment_status)), (0)::numeric) >= (1000)::numeric) AND (max(a.starts_at) FILTER (WHERE (a.status = 'completed'::public.appointment_status)) > (now() - '60 days'::interval))) THEN 'vip'::text
            WHEN ((count(*) FILTER (WHERE (a.status = 'completed'::public.appointment_status)) >= 5) AND (max(a.starts_at) FILTER (WHERE (a.status = 'completed'::public.appointment_status)) > (now() - '45 days'::interval))) THEN 'frequente'::text
            WHEN ((count(*) FILTER (WHERE (a.status = 'completed'::public.appointment_status)) <= 1) AND (c.created_at > (now() - '30 days'::interval))) THEN 'novo'::text
            WHEN (COALESCE(c.reliability_score, 100) < 60) THEN 'em_risco'::text
            WHEN (max(a.starts_at) FILTER (WHERE (a.status = 'completed'::public.appointment_status)) < (now() - '60 days'::interval)) THEN 'dormente'::text
            ELSE 'ativo'::text
        END AS segment
   FROM (public.clients c
     LEFT JOIN public.appointments a ON ((a.client_id = c.id)))
  GROUP BY c.id;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.client_intelligence TO service_role;
GRANT SELECT ON TABLE public.client_intelligence TO authenticated;

-- 7) brizu_salvar_ficha SEGUE SECURITY INVOKER (não DEFINER): para não ter de ler a coluna email (revogada), o
--    UPDATE é dividido — nome/aniversário num (atribuição literal, sem LER a coluna) e o e-mail noutro, só em ficha
--    sem titular (condicionado por auth_user_id/user_id, também sem ler a coluna email). Mesma autorização: confere
--    is_shop_staff. Como INVOKER, a loja sem plano cai no gate restritivo de escrita (dz23_write_gate_update:
--    dz23_can_write) e recebe 42501 de graça — a mesma recusa que a tela já trata. Corpo da 20261124003143.
CREATE OR REPLACE FUNCTION public.brizu_salvar_ficha(
  _ficha_id uuid,
  _versao timestamptz,
  _nome text,
  _email text DEFAULT NULL,
  _aniversario date DEFAULT NULL,
  _observacao text DEFAULT NULL
) RETURNS text
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_loja uuid;
  v_observacao text := btrim(coalesce(_observacao, ''));
BEGIN
  -- o cliente também enxerga a própria ficha: aqui só a equipe da loja
  SELECT c.shop_id INTO v_loja FROM public.clients AS c
   WHERE c.id = _ficha_id AND public.is_shop_staff(c.shop_id, auth.uid());
  IF v_loja IS NULL THEN
    RETURN 'sem_permissao';
  END IF;
  -- Segue INVOKER (não DEFINER): a loja sem plano cai no gate restritivo dz23_write_gate_update (42501) de graça,
  -- e nenhuma porta DEFINER exposta ao cliente grava em clients. Como o SELECT de email/aniversário foi revogado,
  -- o nome/aniversário vão num UPDATE (atribuição literal, sem LER a coluna) e o e-mail noutro, condicionado por
  -- auth_user_id/user_id (também sem ler a coluna email): em ficha com conta o e-mail do titular fica intocado.
  UPDATE public.clients AS c
     SET name = _nome,
         birthday = _aniversario
   WHERE c.id = _ficha_id AND c.updated_at = _versao;
  IF NOT FOUND THEN
    RETURN 'mudou';
  END IF;
  UPDATE public.clients AS c
     SET email = nullif(lower(btrim(coalesce(_email, ''))), '')
   WHERE c.id = _ficha_id AND c.auth_user_id IS NULL AND c.user_id IS NULL;
  IF v_observacao = '' THEN
    DELETE FROM public.brizu_observacoes_da_ficha WHERE client_id = _ficha_id;
  ELSE
    INSERT INTO public.brizu_observacoes_da_ficha (client_id, shop_id, texto)
    VALUES (_ficha_id, v_loja, v_observacao)
    ON CONFLICT (client_id) DO UPDATE SET texto = EXCLUDED.texto;
  END IF;
  RETURN 'ok';
END;
$$;

-- 8) O CORTE por coluna: tira de authenticated o contato e o sensível; o resto (nome, ids, saldos, contadores,
--    datas) continua. Igual à 3582: por coluna, em tudo que existe menos a lista abaixo; coluna nova nasce sem leitura.
REVOKE SELECT ON public.clients FROM PUBLIC, anon, authenticated;
DO $$
DECLARE v_colunas text;
BEGIN
  SELECT string_agg(format('%I', a.attname), ', ' ORDER BY a.attnum)
    INTO v_colunas
    FROM pg_catalog.pg_attribute a
   WHERE a.attrelid = 'public.clients'::regclass
     AND a.attnum > 0
     AND NOT a.attisdropped
     AND a.attname NOT IN ('phone', 'email', 'birthday', 'telefone_em_conciliacao', 'email_informado_pelo_cliente',
                           'stripe_customer_id', 'default_payment_method_id', 'archived_by');
  EXECUTE format('GRANT SELECT (%s) ON public.clients TO authenticated', v_colunas);
END $$;

COMMENT ON COLUMN public.clients.phone IS
  'Telefone. Só o servidor e as funções de contato (brizu_contatos_das_fichas / brizu_lista_de_clientes / brizu_meu_contato) leem (20261124003661): authenticated não tem SELECT nesta coluna.';
COMMENT ON COLUMN public.clients.email IS
  'E-mail. Só o servidor e as funções de contato leem (20261124003661): authenticated não tem SELECT nesta coluna.';
COMMENT ON COLUMN public.clients.birthday IS
  'Aniversário. Só o servidor e as funções de contato leem (20261124003661): authenticated não tem SELECT nesta coluna.';
COMMENT ON COLUMN public.clients.telefone_em_conciliacao IS
  'Telefone em conciliação. Só o servidor e as funções da casa leem (20261124003661): authenticated não tem SELECT nesta coluna.';
COMMENT ON COLUMN public.clients.email_informado_pelo_cliente IS
  'Se o e-mail foi informado pelo próprio cliente. Só o servidor lê (20261124003661): authenticated não tem SELECT nesta coluna.';

COMMIT;

NOTIFY pgrst, 'reload schema';
