-- Pedido de correção (LGPD, art. 18, III) e a base dos tipos: até aqui, todo Pedido LGPD era para apagar.
--
-- Tipos: 'exclusao_na_loja' (o de sempre), 'correcao' e 'copia'. O da cópia já cabe na tabela, mas só passa a ser aceito pelas
-- rotinas na 20261124003568, que sabe atendê-lo.
-- Correção: a pessoa marca o que está errado (sem texto livre), e a gestão corrige pelo próprio pedido. Só os campos marcados
-- mudam, e o pedido é respondido na mesma transação. Vale também com o plano vencido: não há edição liberada na ficha, e por isso
-- não há o que fechar depois.
-- Trocar o telefone, ou corrigir pedido que veio da página, exige ver a pessoa ou um documento. Em ficha com conta, telefone e
-- e-mail só mudam pela própria pessoa.
-- Só o pedido de exclusão termina em dados apagados, e só os outros terminam em 'atendido': é um CHECK, vale para qualquer caminho.
-- Ordem: depois da 20261124003480 (usa a lista e a rotina da plataforma) e da 20261124003538 (move a do pedido na conta), e ANTES do app. O app antigo continua funcionando.
-- Roteiro: item 1.219. Rollback: docs/deploy/rollback/20261124003567-desfaz-correcao-pelo-pedido.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

-- ── 1. a tabela ───────────────────────────────────────────────────────────────
ALTER TABLE public.lgpd_pedidos_titular ADD COLUMN campos text[];
COMMENT ON COLUMN public.lgpd_pedidos_titular.campos IS
  'No pedido de correção, o que a pessoa marcou como errado. Nunca o valor antigo nem o novo.';
ALTER TABLE public.lgpd_pedidos_titular DROP CONSTRAINT lgpd_pedidos_titular_tipo_check;
ALTER TABLE public.lgpd_pedidos_titular ADD CONSTRAINT lgpd_pedidos_titular_tipo_check
  CHECK (tipo IN ('exclusao_na_loja', 'copia', 'correcao'));
ALTER TABLE public.lgpd_pedidos_titular DROP CONSTRAINT lgpd_pedidos_titular_status_check;
ALTER TABLE public.lgpd_pedidos_titular ADD CONSTRAINT lgpd_pedidos_titular_status_check CHECK (
  status IN ('aberto', 'recusado', 'cancelado', 'encerrado')
  OR status = CASE tipo WHEN 'exclusao_na_loja' THEN 'anonimizado' ELSE 'atendido' END);
ALTER TABLE public.lgpd_pedidos_titular ADD CONSTRAINT lgpd_pedidos_titular_campos_check CHECK (
  CASE tipo WHEN 'correcao' THEN COALESCE(cardinality(campos) > 0 AND campos <@ ARRAY['nome', 'telefone', 'email', 'aniversario', 'outro'], false)
            ELSE campos IS NULL END);
-- balcão: nasce conferido. Página: pode esperar a conferência, mas não é atendido sem ela
ALTER TABLE public.lgpd_pedidos_titular DROP CONSTRAINT lgpd_pedidos_titular_conferencia_check;
ALTER TABLE public.lgpd_pedidos_titular ADD CONSTRAINT lgpd_pedidos_titular_conferencia_check CHECK (
  CASE origem
    WHEN 'balcao' THEN COALESCE(conferencia IN ('pessoalmente', 'pelo_telefone', 'documento'), false)
    WHEN 'telefone' THEN COALESCE(conferencia IN ('pessoalmente', 'documento'), status NOT IN ('anonimizado', 'atendido'))
    ELSE conferencia IS NULL
  END
  -- quem só provou o telefone não troca o telefone nem recebe cópia
  AND (status <> 'atendido' OR (tipo = 'correcao' AND NOT 'telefone' = ANY (campos))
       OR COALESCE(conferencia IN ('pessoalmente', 'documento'), false)));

-- um pedido aberto por ficha e por tipo
DROP INDEX public.lgpd_pedidos_um_aberto_por_ficha;
CREATE UNIQUE INDEX lgpd_pedidos_um_aberto_por_tipo
  ON public.lgpd_pedidos_titular (client_id, tipo) WHERE status = 'aberto';

-- ── 2. o que dá para pedir ────────────────────────────────────────────────────
-- devolve os campos sem repetição e em ordem, ou recusa
CREATE FUNCTION private.lgpd_campos_do_pedido(_tipo text, _campos text[])
RETURNS text[]
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO ''
AS $$
BEGIN
  IF _tipo = 'exclusao_na_loja' AND _campos IS NULL THEN
    RETURN NULL;
  END IF;
  IF _tipo = 'correcao' AND pg_catalog.cardinality(_campos) > 0
     AND _campos <@ ARRAY['nome', 'telefone', 'email', 'aniversario', 'outro'] THEN
    RETURN ARRAY(SELECT DISTINCT x FROM pg_catalog.unnest(_campos) AS x ORDER BY x);
  END IF;
  RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'pedido_invalido';
END;
$$;

-- ── 3. no balcão e pela página: as da 20261124003392, agora com o tipo ────────
DROP FUNCTION public.lgpd_registrar_pedido_no_balcao(uuid, uuid, text);
CREATE FUNCTION public.lgpd_registrar_pedido_no_balcao(_ator_id uuid, _client_id uuid, _conferencia text,
                                                       _tipo text DEFAULT 'exclusao_na_loja', _campos text[] DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_campos text[] := private.lgpd_campos_do_pedido(_tipo, _campos);
  v_loja uuid;
  v_nome text;
  v_id uuid;
  v_prazo timestamptz;
BEGIN
  -- travas na ordem das exclusões em cascata: conta de quem age, loja, ficha
  PERFORM 1 FROM auth.users AS u WHERE u.id = _ator_id FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao_na_loja';
  END IF;
  SELECT c.shop_id INTO v_loja FROM public.clients AS c WHERE c.id = _client_id;
  -- ficha que não existe e ficha de outro estabelecimento respondem igual
  IF v_loja IS NULL OR NOT private.lgpd_gerencia_loja(v_loja, _ator_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao_na_loja';
  END IF;
  IF _conferencia IS NULL OR _conferencia NOT IN ('pessoalmente', 'pelo_telefone', 'documento') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'conferencia_invalida';
  END IF;
  -- trocar o telefone por quem só provou o telefone não confere ninguém
  IF _conferencia = 'pelo_telefone' AND 'telefone' = ANY (v_campos) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'conferencia_invalida';
  END IF;
  SELECT s.name INTO v_nome FROM public.shops AS s WHERE s.id = v_loja FOR KEY SHARE;
  PERFORM 1 FROM public.clients AS c
   WHERE c.id = _client_id AND c.shop_id = v_loja AND c.anonimizada_em IS NULL FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ficha_ja_apagada';
  END IF;

  -- um pedido por vez por ficha e tipo (a mesma trava de lgpd_pedir_exclusao_na_loja)
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('lgpd.pedido:' || _client_id::text, 0));
  SELECT p.prazo_em INTO v_prazo FROM public.lgpd_pedidos_titular AS p
   WHERE p.client_id = _client_id AND p.tipo = _tipo AND p.status = 'aberto';
  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object('situacao', 'ja_aberto', 'prazo_em', v_prazo);
  END IF;

  v_prazo := pg_catalog.now() + interval '15 days';
  INSERT INTO public.lgpd_pedidos_titular (shop_id, loja_nome, client_id, prazo_em, origem, conferencia, tipo, campos)
  VALUES (v_loja, v_nome, _client_id, v_prazo, 'balcao', _conferencia, _tipo, v_campos)
  RETURNING id INTO v_id;
  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
  VALUES ('lgpd.pedido.criado', _ator_id, NULL, v_loja, pg_catalog.jsonb_build_object(
            'pedido_id', v_id, 'tipo', _tipo, 'origem', 'balcao', 'conferencia', _conferencia));
  RETURN pg_catalog.jsonb_build_object('situacao', 'criado', 'id', v_id, 'prazo_em', v_prazo);
END;
$$;

DROP FUNCTION public.lgpd_pedir_pelo_telefone(text, text);
CREATE FUNCTION public.lgpd_pedir_pelo_telefone(_slug text, _fone text, _tipo text DEFAULT 'exclusao_na_loja',
                                                _campos text[] DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_campos text[] := private.lgpd_campos_do_pedido(_tipo, _campos);
  v_fone text := private.brizu_cadastro_fone_nacional(_fone);
  v_loja record;
  v_ficha uuid;
  v_id uuid;
BEGIN
  IF _slug IS NULL OR NOT private.brizu_fone_nacional_valido(_fone) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'parametros_invalidos';
  END IF;
  -- sem olhar vitrine, plano nem suspensão. O mesmo endereço pode existir uma vez em cada ramo, e a busca pública mostra o
  -- do pré-cadastro que o estabelecimento reivindicou
  FOR v_loja IN
    SELECT s.id, s.name FROM public.shops AS s
     WHERE s.slug = _slug
        OR s.id IN (SELECT b.claimed_shop_id FROM public.pre_registered_businesses AS b
                     WHERE b.slug = _slug AND b.claimed_shop_id IS NOT NULL)
     ORDER BY s.id FOR KEY SHARE
  LOOP
    -- pode haver mais de uma ficha com o número (telefone em conciliação): um pedido em cada, e o estabelecimento decide um a um
    FOR v_ficha IN
      SELECT c.id FROM public.clients AS c
       WHERE c.shop_id = v_loja.id AND c.anonimizada_em IS NULL
         AND private.brizu_cadastro_fone_nacional(c.phone) = v_fone
       ORDER BY c.id FOR SHARE
    LOOP
      PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('lgpd.pedido:' || v_ficha::text, 0));
      CONTINUE WHEN EXISTS (SELECT 1 FROM public.lgpd_pedidos_titular AS p
                             WHERE p.client_id = v_ficha AND p.tipo = _tipo AND p.status = 'aberto');
      -- até 3 de cada tipo por ficha em 30 dias: depois disso, só no balcão
      CONTINUE WHEN (SELECT pg_catalog.count(*) FROM public.lgpd_pedidos_titular AS p
                      WHERE p.client_id = v_ficha AND p.origem = 'telefone' AND p.tipo = _tipo
                        AND p.criado_em > pg_catalog.now() - interval '30 days') >= 3;
      INSERT INTO public.lgpd_pedidos_titular (shop_id, loja_nome, client_id, prazo_em, origem, tipo, campos)
      VALUES (v_loja.id, v_loja.name, v_ficha, pg_catalog.now() + interval '15 days', 'telefone', _tipo, v_campos)
      RETURNING id INTO v_id;
      INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
      VALUES ('lgpd.pedido.criado', NULL, NULL, v_loja.id, pg_catalog.jsonb_build_object(
                'pedido_id', v_id, 'tipo', _tipo, 'origem', 'telefone'));
    END LOOP;
  END LOOP;
END;
$$;

-- ── 4. trocar o telefone: o miolo passa a servir às duas portas ───────────────
-- Quem confere permissão e plano é quem chama; aqui ficam as travas, o número repetido e a conciliação, sem mudar uma linha.
CREATE FUNCTION private.brizu_trocar_telefone_da_ficha(_ficha uuid, v_loja uuid, _telefone text)
RETURNS void
LANGUAGE plpgsql
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_atual text;
  v_marcada boolean;
  v_com_conta boolean;
  v_nac text;
  v_restricao text;
  v_m uuid;
BEGIN
  -- a trava da loja ANTES de travar a ficha e de gravar: a mesma ordem da
  -- revisão (trava da loja, depois as linhas); gravar primeiro e esperar a
  -- trava depois dava impasse contra uma revisão em curso (ALTO do DeepSeek)
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu-conciliacao:' || v_loja::text, 0));
  SELECT c.phone, c.telefone_em_conciliacao,
         (c.auth_user_id IS NOT NULL OR c.user_id IS NOT NULL)
    INTO v_atual, v_marcada, v_com_conta
    FROM public.clients AS c
   WHERE c.id = _ficha AND c.shop_id = v_loja AND c.anonimizada_em IS NULL
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao';
  END IF;
  IF _telefone IS NULL OR NOT private.brizu_fone_nacional_valido(_telefone) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'telefone_invalido',
      HINT = 'Use um telefone do Brasil com DDD';
  END IF;
  v_nac := private.brizu_cadastro_fone_nacional(_telefone);
  IF private.brizu_fone_nacional_valido(v_atual)
     AND private.brizu_cadastro_fone_nacional(v_atual) = v_nac THEN
    IF v_marcada THEN
      -- marcada com o próprio número: se nenhuma outra ficha da loja sem marca
      -- tem ele, a dona confirma e a marca sai; se tem, o número é de outra
      IF private.brizu_conciliacao_tirar_marca(_ficha, v_loja) <> 'tirou' THEN
        RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'telefone_ja_cadastrado';
      END IF;
    END IF;
    RETURN; -- já é o número da ficha
  END IF;
  -- ficha ligada à conta do cliente: só o titular troca o número, com código
  -- (regra do R4, gatilho a0 da 20261124002250). A recusa vem aqui, explícita,
  -- e não só do gatilho (ALTO da sessão visual). Confirmar o próprio número,
  -- acima, não troca o telefone e segue permitido.
  IF v_com_conta THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'telefone_de_ficha_com_conta_exige_codigo';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.clients AS o
     WHERE o.shop_id = v_loja
       AND o.id <> _ficha
       AND NOT o.telefone_em_conciliacao
       AND o.anonimizada_em IS NULL
       AND private.brizu_cadastro_fone_nacional(o.phone) = v_nac) THEN
    RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'telefone_ja_cadastrado';
  END IF;
  BEGIN
    UPDATE public.clients SET phone = _telefone WHERE id = _ficha;
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS v_restricao = CONSTRAINT_NAME;
    -- outra gravação levou o número entre a conferência e a escrita; outra
    -- violação de unicidade sobe como veio
    IF v_restricao = 'clients_shop_fone_nacional_uniq' THEN
      RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'telefone_ja_cadastrado';
    END IF;
    RAISE;
  END;
  -- a própria ficha, com a trava da loja já em mãos (MÉDIO do Codex)
  PERFORM private.brizu_conciliacao_rever(_ficha, false, v_loja);
  -- as fichas marcadas com o número que esta ficha acabou de tomar: os grupos
  -- delas não contêm esta ficha e o gatilho não os alcança (MÉDIO do DeepSeek,
  -- rodada final); a revisão as leva a um grupo aberto com a nova dona
  FOR v_m IN
    SELECT o.id
      FROM public.clients AS o
     WHERE o.shop_id = v_loja
       AND o.id <> _ficha
       AND o.telefone_em_conciliacao
       AND o.anonimizada_em IS NULL
       AND private.brizu_cadastro_fone_nacional(o.phone) = v_nac
     ORDER BY o.id
  LOOP
    PERFORM private.brizu_conciliacao_rever(v_m, false, v_loja);
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.brizu_ficha_corrigir_telefone(_ficha uuid, _telefone text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_loja uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao';
  END IF;
  -- a loja sem travar nada: quem não é da gestão não tranca a ficha de ninguém
  SELECT c.shop_id INTO v_loja
    FROM public.clients AS c
   WHERE c.id = _ficha AND c.anonimizada_em IS NULL;
  -- ficha de outra loja responde igual a ficha inexistente
  IF NOT FOUND OR public.is_shop_manager(v_loja, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao';
  END IF;
  IF public.dz23_can_write(v_loja) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'loja_somente_leitura';
  END IF;
  PERFORM private.brizu_trocar_telefone_da_ficha(_ficha, v_loja, _telefone);
END;
$$;

-- ── 5. a gestão abre e atende a correção ──────────────────────────────────────
-- Devolve só o que a pessoa marcou: quem abre é a gestão, que já vê a ficha.
CREATE FUNCTION public.lgpd_abrir_correcao(_ator_id uuid, _pedido_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_pedido public.lgpd_pedidos_titular;
  v_ficha public.clients;
BEGIN
  SELECT p.* INTO v_pedido FROM public.lgpd_pedidos_titular AS p WHERE p.id = _pedido_id;
  IF v_pedido.id IS NULL OR NOT private.lgpd_gerencia_loja(v_pedido.shop_id, _ator_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao_na_loja';
  END IF;
  SELECT c.* INTO v_ficha FROM public.clients AS c WHERE c.id = v_pedido.client_id AND c.shop_id = v_pedido.shop_id;
  IF v_pedido.status <> 'aberto' OR v_ficha.id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('situacao', 'ja_respondido');
  END IF;
  IF v_pedido.tipo <> 'correcao' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'pedido_nao_e_de_correcao';
  END IF;
  RETURN pg_catalog.jsonb_build_object(
    'situacao', 'aberto',
    'tem_conta', v_ficha.auth_user_id IS NOT NULL OR v_ficha.user_id IS NOT NULL,
    'valores', (SELECT pg_catalog.jsonb_object_agg(x.campo, x.valor)
                  FROM (VALUES ('nome', v_ficha.name), ('telefone', v_ficha.phone), ('email', v_ficha.email),
                               ('aniversario', v_ficha.birthday::text)) AS x (campo, valor)
                 WHERE x.campo = ANY (v_pedido.campos)));
END;
$$;

-- _valores: só os campos que a gestão corrigiu aqui. Vazio: já estava certo, ou foi corrigido na ficha.
CREATE FUNCTION public.lgpd_atender_correcao(_ator_id uuid, _pedido_id uuid, _valores jsonb, _conferencia text DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_loja uuid;
  v_pedido public.lgpd_pedidos_titular;
  v_ficha public.clients;
  v_mudou text[];
  v_nome text := pg_catalog.btrim(_valores->>'nome');
  v_email text := NULLIF(pg_catalog.lower(pg_catalog.btrim(_valores->>'email')), '');
  v_aniversario date;
BEGIN
  IF _valores IS NULL OR pg_catalog.jsonb_typeof(_valores) <> 'object' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'valores_invalidos';
  END IF;
  v_mudou := ARRAY(SELECT pg_catalog.jsonb_object_keys(_valores) ORDER BY 1);
  -- travas na ordem das exclusões em cascata: conta de quem age, loja, ficha, pedido
  PERFORM 1 FROM auth.users AS u WHERE u.id = _ator_id FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao_na_loja';
  END IF;
  SELECT p.shop_id INTO v_loja FROM public.lgpd_pedidos_titular AS p WHERE p.id = _pedido_id;
  IF v_loja IS NULL OR NOT private.lgpd_gerencia_loja(v_loja, _ator_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao_na_loja';
  END IF;
  PERFORM 1 FROM public.shops AS s WHERE s.id = v_loja FOR KEY SHARE;
  -- a trava da conciliação vem antes da ficha, como em private.brizu_trocar_telefone_da_ficha
  IF 'telefone' = ANY (v_mudou) THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('brizu-conciliacao:' || v_loja::text, 0));
  END IF;
  SELECT c.* INTO v_ficha FROM public.clients AS c
   WHERE c.id = (SELECT p.client_id FROM public.lgpd_pedidos_titular AS p WHERE p.id = _pedido_id) AND c.shop_id = v_loja
     FOR UPDATE;
  SELECT p.* INTO v_pedido FROM public.lgpd_pedidos_titular AS p WHERE p.id = _pedido_id FOR UPDATE;
  -- releitura com as travas
  IF v_pedido.shop_id IS DISTINCT FROM v_loja THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao_na_loja';
  END IF;
  IF v_pedido.tipo <> 'correcao' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'pedido_nao_e_de_correcao';
  END IF;
  IF v_pedido.status <> 'aberto' OR v_ficha.id IS NULL OR v_pedido.client_id IS DISTINCT FROM v_ficha.id
     OR v_ficha.anonimizada_em IS NOT NULL THEN
    RETURN 'ja_respondido';
  END IF;

  IF NOT v_mudou <@ v_pedido.campos OR 'outro' = ANY (v_mudou) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'campo_nao_pedido';
  END IF;
  IF (v_ficha.auth_user_id IS NOT NULL OR v_ficha.user_id IS NOT NULL) AND v_mudou && ARRAY['telefone', 'email'] THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ficha_com_conta';
  END IF;
  -- a conferência entra aqui só no pedido da página que ainda não tem; o CHECK da tabela recusa atender sem ela
  IF (_conferencia IS NOT NULL) <> (v_pedido.origem = 'telefone' AND v_pedido.conferencia IS NULL)
     OR _conferencia NOT IN ('pessoalmente', 'documento') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'conferencia_invalida';
  END IF;
  IF 'nome' = ANY (v_mudou) AND (v_nome IS NULL OR pg_catalog.char_length(v_nome) NOT BETWEEN 1 AND 120) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'nome_invalido';
  END IF;
  IF v_email IS NOT NULL AND (v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' OR pg_catalog.char_length(v_email) > 254) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'email_invalido';
  END IF;
  BEGIN
    v_aniversario := (_valores->>'aniversario')::date;
  EXCEPTION WHEN data_exception THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'aniversario_invalido';
  END;
  IF v_aniversario NOT BETWEEN '1900-01-01' AND (pg_catalog.now() AT TIME ZONE 'America/Sao_Paulo')::date THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'aniversario_invalido';
  END IF;

  -- o pedido primeiro: telefone ou e-mail novo pode ligar a ficha a uma conta, e o gatilho encerraria um pedido ainda aberto
  UPDATE public.lgpd_pedidos_titular
     SET status = 'atendido', respondido_em = pg_catalog.now(), respondido_por = _ator_id,
         conferencia = COALESCE(_conferencia, conferencia)
   WHERE id = _pedido_id;
  IF v_mudou && ARRAY['nome', 'email', 'aniversario'] THEN
    UPDATE public.clients AS c
       SET name = CASE WHEN 'nome' = ANY (v_mudou) THEN v_nome ELSE c.name END,
           email = CASE WHEN 'email' = ANY (v_mudou) THEN v_email ELSE c.email END,
           birthday = CASE WHEN 'aniversario' = ANY (v_mudou) THEN v_aniversario ELSE c.birthday END
     WHERE c.id = v_ficha.id;
  END IF;
  IF 'telefone' = ANY (v_mudou) THEN
    PERFORM private.brizu_trocar_telefone_da_ficha(v_ficha.id, v_loja, _valores->>'telefone');
  END IF;
  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
  VALUES ('lgpd.pedido.corrigido', _ator_id, v_pedido.user_id, v_loja, pg_catalog.jsonb_build_object(
            'pedido_id', _pedido_id, 'pedidos', v_pedido.campos, 'mudou', v_mudou, 'conferencia', COALESCE(_conferencia, v_pedido.conferencia)));
  RETURN 'atendido';
END;
$$;

-- ── 6. ficha apagada: nada mais a corrigir ────────────────────────────────────
CREATE FUNCTION private.lgpd_encerra_os_outros_pedidos()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  WITH fechados AS (
    UPDATE public.lgpd_pedidos_titular AS p
       SET status = 'encerrado', respondido_em = pg_catalog.now(), respondido_por = NULL
     WHERE p.client_id = NEW.id AND p.status = 'aberto' AND p.tipo <> 'exclusao_na_loja'
    RETURNING p.id, p.user_id, p.shop_id)
  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
  SELECT 'lgpd.pedido.encerrado', NULL, f.user_id, f.shop_id,
         pg_catalog.jsonb_build_object('pedido_id', f.id, 'motivo', 'dados_apagados')
    FROM fechados AS f;
  RETURN NULL;
END;
$$;
CREATE TRIGGER zzz_lgpd_encerra_os_outros_pedidos AFTER UPDATE OF anonimizada_em ON public.clients
  FOR EACH ROW WHEN (OLD.anonimizada_em IS NULL AND NEW.anonimizada_em IS NOT NULL)
  EXECUTE FUNCTION private.lgpd_encerra_os_outros_pedidos();

-- ── 7. as rotinas que já existem: troca só o trecho ───────────────────────────
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '20261124003567: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

-- um pedido de correção aberto não impede o de apagar, no app nem quando a conta é excluída
SELECT pg_temp.trocar('private.lgpd_pedir_exclusao_na_loja(uuid, uuid)',
  'WHERE p.client_id = _client_id AND p.status = ''aberto'';',
  'WHERE p.client_id = _client_id AND p.tipo = ''exclusao_na_loja'' AND p.status = ''aberto'';');
SELECT pg_temp.trocar('private.lgpd_pedidos_ao_excluir_conta()',
  'WHERE p.client_id = c.id AND p.status = ''aberto'')',
  'WHERE p.client_id = c.id AND p.tipo = ''exclusao_na_loja'' AND p.status = ''aberto'')');
-- as listas dizem o tipo
SELECT pg_temp.trocar('public.lgpd_listar_pedidos_da_loja(uuid, uuid)',
  '''id'', x.id, ''situacao'', x.status,', '''id'', x.id, ''tipo'', x.tipo, ''campos'', x.campos, ''situacao'', x.status,');
SELECT pg_temp.trocar('public.lgpd_listar_pedidos_plataforma(uuid)',
  'SELECT p.id, p.shop_id, p.loja_nome,', 'SELECT p.id, p.tipo, p.shop_id, p.loja_nome,');
SELECT pg_temp.trocar('public.lgpd_listar_pedidos_plataforma(uuid)',
  '''sem_gestao'', private.lgpd_gestao_ausente', '''tipo'', x.tipo, ''sem_gestao'', private.lgpd_gestao_ausente');
SELECT pg_temp.trocar('public.lgpd_plataforma_abrir_pedido(uuid, uuid)',
  '''origem'', v_pedido.origem,', '''tipo'', v_pedido.tipo, ''origem'', v_pedido.origem,');

-- ── 8. permissões: só o servidor ──────────────────────────────────────────────
DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'private.lgpd_campos_do_pedido(text, text[])', 'private.brizu_trocar_telefone_da_ficha(uuid, uuid, text)',
    'private.lgpd_encerra_os_outros_pedidos()',
    'public.lgpd_registrar_pedido_no_balcao(uuid, uuid, text, text, text[])',
    'public.lgpd_pedir_pelo_telefone(text, text, text, text[])',
    'public.lgpd_abrir_correcao(uuid, uuid)', 'public.lgpd_atender_correcao(uuid, uuid, jsonb, text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
  END LOOP;
END
$$;
GRANT EXECUTE ON FUNCTION public.lgpd_registrar_pedido_no_balcao(uuid, uuid, text, text, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.lgpd_pedir_pelo_telefone(text, text, text, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.lgpd_abrir_correcao(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.lgpd_atender_correcao(uuid, uuid, jsonb, text) TO service_role;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

NOTIFY pgrst, 'reload schema';
COMMIT;
