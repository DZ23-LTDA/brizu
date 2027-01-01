-- Comunicado da plataforma (item 1.209). A super administração, com segundo fator, avisa os estabelecimentos de parada,
-- manutenção, mudança no plano ou no contrato e novidade.
--   * Escreve e publica pela PRÓPRIA sessão: is_super_admin(auth.uid()) exige o segundo fator no banco. Cada passo entra em
--     platform_audit_log na mesma transação.
--   * Publicado não muda de texto. Só o fim muda, porque parada atrasa.
--   * aparece_em é quando o aviso entra no painel; comeca_em e termina_em são a hora do que ele anuncia. Sem separar, ou o
--     aviso só apareceria com a parada já começada, ou ninguém saberia a hora dela.
--   * Mudança no plano ou no contrato não tem fim: fica até a dona ou a sócia tocar em "Li". Só elas veem. "Li" não é aceite.
--   * Cliente final só recebe parada, e só se marcada.
-- Desfazer: docs/deploy/rollback/20261124003469-desfaz-comunicado-da-plataforma.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3469: trecho não encontrado uma vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

-- 1. Tabelas ------------------------------------------------------------------
CREATE TABLE private.brizu_comunicados (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tipo text NOT NULL CHECK (tipo IN ('parada', 'manutencao', 'contrato', 'novidade')),
  titulo text NOT NULL CHECK (titulo = btrim(titulo) AND length(titulo) BETWEEN 1 AND 80),
  texto text NOT NULL CHECK (texto = btrim(texto) AND length(texto) BETWEEN 1 AND 400),
  -- nulo no rascunho: aparece assim que publicar
  aparece_em timestamptz,
  comeca_em timestamptz NOT NULL,
  termina_em timestamptz,
  publico text NOT NULL CHECK (publico IN ('todos', 'ramo', 'plano')),
  alvo text,
  mostrar_ao_cliente boolean NOT NULL DEFAULT false,
  por_email boolean NOT NULL DEFAULT false,
  criado_por uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  publicado_em timestamptz,
  encerrado_em timestamptz,
  -- a lista de envio é montada uma vez só
  enfileirado_em timestamptz,
  CONSTRAINT brizu_comunicados_sem_link CHECK (titulo || ' ' || texto !~* '(https?://|www\.)'),
  CONSTRAINT brizu_comunicados_alvo CHECK (CASE publico
    WHEN 'todos' THEN alvo IS NULL
    WHEN 'ramo' THEN alvo IS NOT NULL AND alvo IN ('barbearia', 'salao', 'nails', 'cilios', 'estetica', 'tattoo', 'massagem',
      'maquiagem', 'depilacao', 'micro', 'clinica', 'podologia', 'bronze', 'academia', 'holistico')
    ELSE alvo IS NOT NULL AND alvo IN ('trial', 'free', 'starter', 'pro', 'premium', 'enterprise') END),
  CONSTRAINT brizu_comunicados_fim CHECK (CASE WHEN tipo = 'contrato' THEN termina_em IS NULL
    ELSE termina_em IS NOT NULL AND termina_em > comeca_em END),
  -- avisar <= começa. Só no que se escolhe: publicada em branco com a parada já em curso, aparece_em vira a hora de publicar
  CONSTRAINT brizu_comunicados_ordem CHECK (publicado_em IS NOT NULL OR aparece_em IS NULL OR aparece_em <= comeca_em),
  CONSTRAINT brizu_comunicados_cliente CHECK (NOT mostrar_ao_cliente OR tipo = 'parada'),
  -- novidade por e-mail se parece com propaganda; mudança no contrato vai sempre
  CONSTRAINT brizu_comunicados_email CHECK (CASE tipo WHEN 'novidade' THEN NOT por_email WHEN 'contrato' THEN por_email ELSE true END),
  CONSTRAINT brizu_comunicados_passos CHECK (publicado_em IS NOT NULL OR (encerrado_em IS NULL AND enfileirado_em IS NULL)),
  CONSTRAINT brizu_comunicados_aparece CHECK (publicado_em IS NULL OR aparece_em IS NOT NULL)
);
CREATE INDEX brizu_comunicados_no_ar_idx ON private.brizu_comunicados (aparece_em)
  WHERE publicado_em IS NOT NULL AND encerrado_em IS NULL;
CREATE INDEX brizu_comunicados_criado_por_idx ON private.brizu_comunicados (criado_por);
COMMENT ON TABLE private.brizu_comunicados IS 'Brizu 3469: comunicados da plataforma. Só as funções brizu_comunicado* mexem aqui.';

-- Quem leu a mudança no plano ou no contrato. Por pessoa: uma sócia ler não apaga o aviso da outra.
CREATE TABLE private.brizu_comunicado_leituras (
  comunicado_id uuid NOT NULL REFERENCES private.brizu_comunicados (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  lido_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (comunicado_id, user_id)
);
CREATE INDEX brizu_comunicado_leituras_user_idx ON private.brizu_comunicado_leituras (user_id);
COMMENT ON TABLE private.brizu_comunicado_leituras IS 'Brizu 3469: quem tocou em "Li" e quando. NÃO é aceite. Sai com a conta, ou 5 anos depois de encerrado.';

-- Um e-mail por pessoa e comunicado, mesmo com vários estabelecimentos
CREATE TABLE private.brizu_comunicado_envios (
  id uuid NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  comunicado_id uuid NOT NULL REFERENCES private.brizu_comunicados (id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  estado text NOT NULL DEFAULT 'pendente' CHECK (estado IN ('pendente', 'enviado', 'desistido')),
  -- a mensagem da primeira tentativa: a repetição manda o MESMO corpo (Idempotency-Key)
  mensagem jsonb,
  primeira_tentativa_em timestamptz,
  reservado_ate timestamptz,
  enviado_em timestamptz,
  motivo text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (comunicado_id, user_id)
);
CREATE INDEX brizu_comunicado_envios_pendentes_idx ON private.brizu_comunicado_envios (comunicado_id) WHERE estado = 'pendente';
CREATE INDEX brizu_comunicado_envios_user_idx ON private.brizu_comunicado_envios (user_id);
COMMENT ON TABLE private.brizu_comunicado_envios IS 'Brizu 3469: lista de envio do comunicado por e-mail. Sai com a conta, ou 180 dias depois.';

ALTER TABLE private.brizu_comunicados ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.brizu_comunicado_leituras ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.brizu_comunicado_envios ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.brizu_comunicados, private.brizu_comunicado_leituras, private.brizu_comunicado_envios
  FROM PUBLIC, anon, authenticated, service_role;

-- 2. Para quem ----------------------------------------------------------------
-- O ramo entre os do estabelecimento, ou o plano que vale AGORA. Nomes antigos de plano: os mesmos de PLANOS_ANTIGOS (catalog.ts).
CREATE FUNCTION private.brizu_comunicado_vale_para(_publico text, _alvo text, _shop_id uuid) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT coalesce(CASE _publico
    WHEN 'todos' THEN EXISTS (SELECT 1 FROM public.shops s WHERE s.id = _shop_id)
    WHEN 'ramo' THEN EXISTS (SELECT 1 FROM public.shops s WHERE s.id = _shop_id AND _alvo = ANY (s.ramos))
    WHEN 'plano' THEN (
      SELECT CASE WHEN p.access = 'TRIAL' THEN 'trial'
                  WHEN p.tier = 'growth' THEN 'pro'
                  WHEN p.tier = 'business' THEN 'premium'
                  ELSE p.tier END = _alvo
        FROM private.brizu_plano_acesso(_shop_id) p)
  END, false);
$$;

-- O que está no ar para o estabelecimento. Quem abriu depois de a mudança valer já entrou nas regras novas.
CREATE FUNCTION private.brizu_comunicados_no_ar(_shop_id uuid) RETURNS SETOF private.brizu_comunicados
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT c.*
    FROM private.brizu_comunicados c
    JOIN public.shops s ON s.id = _shop_id
   WHERE c.publicado_em IS NOT NULL AND c.encerrado_em IS NULL
     AND c.aparece_em <= now() AND (c.termina_em IS NULL OR c.termina_em > now())
     AND (c.tipo <> 'contrato' OR s.created_at <= c.comeca_em)
     AND private.brizu_comunicado_vale_para(c.publico, c.alvo, _shop_id);
$$;

-- Donas e sócias (a régua de brizu_dona_da_loja), com o relógio de cada estabelecimento. Cadastro importado que ninguém
-- assumiu não tem dona de verdade.
CREATE FUNCTION private.brizu_comunicado_pessoas(_publico text, _alvo text, _user_id uuid DEFAULT NULL)
RETURNS TABLE (user_id uuid, shop_id uuid, fuso text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  WITH vinculo AS MATERIALIZED (
    SELECT s.owner_id AS user_id, s.id AS shop_id FROM public.shops s
     WHERE s.owner_id IS NOT NULL AND (_user_id IS NULL OR s.owner_id = _user_id)
    UNION
    SELECT m.user_id, m.shop_id FROM public.shop_members m
     WHERE m.role = 'owner' AND (_user_id IS NULL OR m.user_id = _user_id)
  ), loja AS MATERIALIZED (
    SELECT s.id, s.timezone FROM public.shops s
     WHERE s.id IN (SELECT v.shop_id FROM vinculo v)
       AND s.claim_status NOT IN ('imported', 'invited', 'removed')
       AND private.brizu_comunicado_vale_para(_publico, _alvo, s.id)
  )
  SELECT v.user_id, l.id, l.timezone FROM vinculo v JOIN loja l ON l.id = v.shop_id;
$$;

-- E-mail que pode receber: confirmado, de conta viva
CREATE FUNCTION private.brizu_comunicado_email_da_conta(_user_id uuid) RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT lower(u.email) FROM auth.users u
   WHERE u.id = _user_id AND u.email_confirmed_at IS NOT NULL AND u.deleted_at IS NULL
     AND NOT coalesce(u.is_anonymous, false) AND coalesce(u.email, '') <> '';
$$;

-- 3. Super administração ------------------------------------------------------
CREATE FUNCTION private.brizu_comunicado_exigir_plataforma() RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  -- o segundo fator também aqui: has_role o dispensa quando a conexão é do próprio banco
  IF auth.uid() IS NULL OR (auth.jwt() ->> 'aal') IS DISTINCT FROM 'aal2'
     OR NOT coalesce(public.is_super_admin(auth.uid()), false) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
END;
$$;

CREATE FUNCTION public.brizu_comunicado_guardar(
  _id uuid, _tipo text, _titulo text, _texto text, _aparece_em timestamptz, _comeca_em timestamptz, _termina_em timestamptz,
  _publico text, _alvo text, _mostrar_ao_cliente boolean, _por_email boolean)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_id uuid;
  -- novidade não anuncia hora: aparece quando começa
  v_aparece timestamptz := CASE WHEN _tipo = 'novidade' THEN _comeca_em ELSE _aparece_em END;
BEGIN
  PERFORM private.brizu_comunicado_exigir_plataforma();
  IF _id IS NULL THEN
    INSERT INTO private.brizu_comunicados
      (tipo, titulo, texto, aparece_em, comeca_em, termina_em, publico, alvo, mostrar_ao_cliente, por_email, criado_por)
    VALUES (_tipo, btrim(_titulo), btrim(_texto), v_aparece, _comeca_em, _termina_em, _publico, _alvo,
            coalesce(_mostrar_ao_cliente, false), coalesce(_por_email, false), auth.uid())
    RETURNING id INTO v_id;
  ELSE
    UPDATE private.brizu_comunicados c SET
      tipo = _tipo, titulo = btrim(_titulo), texto = btrim(_texto), aparece_em = v_aparece, comeca_em = _comeca_em,
      termina_em = _termina_em, publico = _publico, alvo = _alvo,
      mostrar_ao_cliente = coalesce(_mostrar_ao_cliente, false), por_email = coalesce(_por_email, false)
     WHERE c.id = _id AND c.publicado_em IS NULL
    RETURNING c.id INTO v_id;
    IF v_id IS NULL THEN
      RAISE EXCEPTION 'rascunho_inexistente' USING ERRCODE = 'P0002';
    END IF;
  END IF;
  INSERT INTO public.platform_audit_log (action, actor_id, actor_email, metadata)
  SELECT 'comunicado.rascunho', auth.uid(), (SELECT u.email FROM auth.users u WHERE u.id = auth.uid()),
         jsonb_build_object('comunicado', c.id, 'tipo', c.tipo, 'titulo', c.titulo)
    FROM private.brizu_comunicados c WHERE c.id = v_id;
  RETURN v_id;
END;
$$;

CREATE FUNCTION public.brizu_comunicado_apagar_rascunho(_id uuid) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_titulo text;
BEGIN
  PERFORM private.brizu_comunicado_exigir_plataforma();
  DELETE FROM private.brizu_comunicados c WHERE c.id = _id AND c.publicado_em IS NULL RETURNING c.titulo INTO v_titulo;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'rascunho_inexistente' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO public.platform_audit_log (action, actor_id, actor_email, metadata)
  VALUES ('comunicado.rascunho_apagado', auth.uid(), (SELECT u.email FROM auth.users u WHERE u.id = auth.uid()),
          jsonb_build_object('comunicado', _id, 'titulo', v_titulo));
END;
$$;

CREATE FUNCTION public.brizu_comunicado_publicar(_id uuid, _sem_oferta boolean DEFAULT false) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  c private.brizu_comunicados;
BEGIN
  PERFORM private.brizu_comunicado_exigir_plataforma();
  SELECT * INTO c FROM private.brizu_comunicados x WHERE x.id = _id FOR UPDATE;
  IF NOT FOUND OR c.publicado_em IS NOT NULL THEN
    RAISE EXCEPTION 'rascunho_inexistente' USING ERRCODE = 'P0002';
  END IF;
  IF c.termina_em <= now() THEN
    RAISE EXCEPTION 'fim_no_passado' USING ERRCODE = '22023';
  END IF;
  IF c.tipo = 'novidade' AND _sem_oferta IS NOT TRUE THEN
    RAISE EXCEPTION 'confirme_sem_oferta' USING ERRCODE = '22023';
  END IF;
  UPDATE private.brizu_comunicados x SET publicado_em = now(), aparece_em = greatest(coalesce(x.aparece_em, now()), now())
   WHERE x.id = _id RETURNING * INTO c;
  INSERT INTO public.platform_audit_log (action, actor_id, actor_email, metadata)
  VALUES ('comunicado.publicado', auth.uid(), (SELECT u.email FROM auth.users u WHERE u.id = auth.uid()),
          jsonb_build_object('comunicado', c.id, 'tipo', c.tipo, 'titulo', c.titulo, 'texto', c.texto, 'publico', c.publico,
            'alvo', c.alvo, 'aparece_em', c.aparece_em, 'comeca_em', c.comeca_em, 'termina_em', c.termina_em,
            'mostrar_ao_cliente', c.mostrar_ao_cliente, 'por_email', c.por_email, 'sem_oferta', _sem_oferta IS TRUE));
END;
$$;

CREATE FUNCTION public.brizu_comunicado_mudar_fim(_id uuid, _termina_em timestamptz) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  c private.brizu_comunicados;
BEGIN
  PERFORM private.brizu_comunicado_exigir_plataforma();
  SELECT * INTO c FROM private.brizu_comunicados x WHERE x.id = _id FOR UPDATE;
  IF NOT FOUND OR c.publicado_em IS NULL OR c.encerrado_em IS NOT NULL OR c.tipo = 'contrato' THEN
    RAISE EXCEPTION 'comunicado_indisponivel' USING ERRCODE = 'P0002';
  END IF;
  IF _termina_em IS NULL OR _termina_em <= now() OR _termina_em <= c.comeca_em OR _termina_em <= c.aparece_em THEN
    RAISE EXCEPTION 'fim_no_passado' USING ERRCODE = '22023';
  END IF;
  UPDATE private.brizu_comunicados x SET termina_em = _termina_em WHERE x.id = _id;
  INSERT INTO public.platform_audit_log (action, actor_id, actor_email, metadata)
  VALUES ('comunicado.fim_mudado', auth.uid(), (SELECT u.email FROM auth.users u WHERE u.id = auth.uid()),
          jsonb_build_object('comunicado', c.id, 'titulo', c.titulo, 'antes', c.termina_em, 'depois', _termina_em));
END;
$$;

CREATE FUNCTION public.brizu_comunicado_encerrar(_id uuid) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_titulo text;
BEGIN
  PERFORM private.brizu_comunicado_exigir_plataforma();
  UPDATE private.brizu_comunicados c SET encerrado_em = now()
   WHERE c.id = _id AND c.publicado_em IS NOT NULL AND c.encerrado_em IS NULL
  RETURNING c.titulo INTO v_titulo;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'comunicado_indisponivel' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO public.platform_audit_log (action, actor_id, actor_email, metadata)
  VALUES ('comunicado.encerrado', auth.uid(), (SELECT u.email FROM auth.users u WHERE u.id = auth.uid()),
          jsonb_build_object('comunicado', _id, 'titulo', v_titulo));
END;
$$;

-- Os 200 mais novos, rascunho primeiro
CREATE FUNCTION public.brizu_comunicados_da_plataforma() RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM private.brizu_comunicado_exigir_plataforma();
  RETURN (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', c.id, 'tipo', c.tipo, 'titulo', c.titulo, 'texto', c.texto,
             'aparece_em', c.aparece_em, 'comeca_em', c.comeca_em, 'termina_em', c.termina_em,
             'publico', c.publico, 'alvo', c.alvo, 'mostrar_ao_cliente', c.mostrar_ao_cliente, 'por_email', c.por_email,
             'publicado_em', c.publicado_em, 'encerrado_em', c.encerrado_em,
             'situacao', CASE WHEN c.publicado_em IS NULL THEN 'rascunho'
                              WHEN c.encerrado_em IS NOT NULL OR c.termina_em <= now() THEN 'encerrado'
                              WHEN c.aparece_em > now() THEN 'agendado'
                              ELSE 'no_ar' END,
             'leram', (SELECT count(*) FROM private.brizu_comunicado_leituras l WHERE l.comunicado_id = c.id),
             'emails', (SELECT jsonb_build_object(
                          'pendentes', count(*) FILTER (WHERE e.estado = 'pendente'),
                          'enviados', count(*) FILTER (WHERE e.estado = 'enviado'),
                          'desistidos', count(*) FILTER (WHERE e.estado = 'desistido'))
                          FROM private.brizu_comunicado_envios e WHERE e.comunicado_id = c.id)
           ) ORDER BY c.publicado_em IS NOT NULL, c.created_at DESC), '[]'::jsonb)
      FROM (SELECT * FROM private.brizu_comunicados x
             ORDER BY x.publicado_em IS NOT NULL, x.created_at DESC LIMIT 200) c);
END;
$$;

-- Quantos recebem, antes de publicar
CREATE FUNCTION public.brizu_comunicado_alcance(_publico text, _alvo text) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  PERFORM private.brizu_comunicado_exigir_plataforma();
  RETURN (
    SELECT jsonb_build_object(
             'estabelecimentos', count(DISTINCT p.shop_id),
             'pessoas', count(DISTINCT p.user_id),
             'emails', count(DISTINCT p.user_id) FILTER (WHERE private.brizu_comunicado_email_da_conta(p.user_id) IS NOT NULL))
      FROM private.brizu_comunicado_pessoas(_publico, _alvo) p);
END;
$$;

CREATE FUNCTION public.brizu_comunicado_quem_leu(_id uuid)
RETURNS TABLE (email text, estabelecimentos text[], lido_em timestamptz)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
#variable_conflict use_column
BEGIN
  PERFORM private.brizu_comunicado_exigir_plataforma();
  RETURN QUERY
  SELECT u.email::text,
         ARRAY(SELECT s.name FROM private.brizu_comunicado_pessoas('todos', NULL, l.user_id) p
                 JOIN public.shops s ON s.id = p.shop_id ORDER BY s.name),
         l.lido_em
    FROM private.brizu_comunicado_leituras l
    JOIN auth.users u ON u.id = l.user_id
   WHERE l.comunicado_id = _id
   ORDER BY l.lido_em DESC;
END;
$$;

-- 4. Painel do estabelecimento ------------------------------------------------
CREATE FUNCTION public.brizu_comunicados_do_painel(_shop_id uuid) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_dona boolean := coalesce(public.brizu_dona_da_loja(_shop_id, auth.uid()), false);
BEGIN
  IF auth.uid() IS NULL OR NOT coalesce(public.is_shop_member(_shop_id, auth.uid()), false) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
             'id', c.id, 'tipo', c.tipo, 'titulo', c.titulo, 'texto', c.texto,
             'comeca_em', c.comeca_em, 'termina_em', c.termina_em
           ) ORDER BY array_position(ARRAY['parada', 'manutencao', 'contrato', 'novidade'], c.tipo), c.comeca_em, c.id), '[]'::jsonb)
      FROM private.brizu_comunicados_no_ar(_shop_id) c
     WHERE c.tipo <> 'contrato'
        OR (v_dona AND NOT EXISTS (SELECT 1 FROM private.brizu_comunicado_leituras l
                                    WHERE l.comunicado_id = c.id AND l.user_id = auth.uid())));
END;
$$;

-- "Li": só dona ou sócia, só do tipo contrato, só do que está no ar para ela. Repetir não muda a primeira hora.
CREATE FUNCTION public.brizu_comunicado_li(_shop_id uuid, _id uuid) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT coalesce(public.brizu_dona_da_loja(_shop_id, auth.uid()), false) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  INSERT INTO private.brizu_comunicado_leituras (comunicado_id, user_id)
  SELECT c.id, auth.uid() FROM private.brizu_comunicados_no_ar(_shop_id) c WHERE c.id = _id AND c.tipo = 'contrato'
  ON CONFLICT (comunicado_id, user_id) DO NOTHING;
  IF NOT FOUND AND NOT EXISTS (SELECT 1 FROM private.brizu_comunicado_leituras l
                                WHERE l.comunicado_id = _id AND l.user_id = auth.uid()) THEN
    RAISE EXCEPTION 'comunicado_indisponivel' USING ERRCODE = 'P0002';
  END IF;
END;
$$;

-- 5. Cliente final: só parada marcada. Sem estabelecimento (o app), só a que vale para todos.
CREATE FUNCTION public.brizu_comunicados_ao_cliente(_shop_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id, 'titulo', c.titulo, 'texto', c.texto, 'comeca_em', c.comeca_em, 'termina_em', c.termina_em
         ) ORDER BY c.comeca_em, c.id), '[]'::jsonb)
    FROM private.brizu_comunicados c
   WHERE c.tipo = 'parada' AND c.mostrar_ao_cliente
     AND c.publicado_em IS NOT NULL AND c.encerrado_em IS NULL AND c.aparece_em <= now() AND c.termina_em > now()
     AND CASE WHEN _shop_id IS NULL THEN c.publico = 'todos'
              ELSE private.brizu_comunicado_vale_para(c.publico, c.alvo, _shop_id) END;
$$;

-- 6. E-mail -------------------------------------------------------------------
-- Monta a lista do que entrou no ar e reserva por 5 min os próximos, parada na frente. Depois da primeira tentativa, 23 h (a
-- chave de idempotência do provedor vale 24 h); sem tentar, 7 dias. Comunicado encerrado ou vencido: o que não saiu não sai
-- mais. Quem já foi reservado e não saiu volta para o fim da fila do seu tipo, para não segurar os outros.
CREATE FUNCTION public.brizu_comunicados_a_enviar(_limite integer) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  c record;
  v_lista jsonb;
BEGIN
  FOR c IN
    SELECT x.id, x.publico, x.alvo FROM private.brizu_comunicados x
     WHERE x.por_email AND x.publicado_em IS NOT NULL AND x.encerrado_em IS NULL AND x.enfileirado_em IS NULL
       AND x.aparece_em <= now() AND (x.termina_em IS NULL OR x.termina_em > now())
     ORDER BY x.aparece_em, x.id
     FOR UPDATE SKIP LOCKED
  LOOP
    INSERT INTO private.brizu_comunicado_envios (comunicado_id, user_id)
    SELECT DISTINCT c.id, p.user_id FROM private.brizu_comunicado_pessoas(c.publico, c.alvo) p
     WHERE private.brizu_comunicado_email_da_conta(p.user_id) IS NOT NULL
    ON CONFLICT (comunicado_id, user_id) DO NOTHING;
    UPDATE private.brizu_comunicados x SET enfileirado_em = now() WHERE x.id = c.id;
  END LOOP;

  UPDATE private.brizu_comunicado_envios e
     SET estado = 'desistido', mensagem = NULL,
         motivo = CASE WHEN x.encerrado_em IS NOT NULL OR x.termina_em <= now() THEN 'encerrado' ELSE 'prazo' END
    FROM private.brizu_comunicados x
   WHERE x.id = e.comunicado_id AND e.estado = 'pendente' AND (e.reservado_ate IS NULL OR e.reservado_ate < now())
     AND (x.encerrado_em IS NOT NULL OR x.termina_em <= now() OR e.primeira_tentativa_em < now() - interval '23 hours'
          OR (e.primeira_tentativa_em IS NULL AND e.created_at < now() - interval '7 days'));

  WITH escolha AS (
    SELECT e.id FROM private.brizu_comunicado_envios e
      JOIN private.brizu_comunicados x ON x.id = e.comunicado_id
     WHERE e.estado = 'pendente' AND (e.reservado_ate IS NULL OR e.reservado_ate < now())
     ORDER BY array_position(ARRAY['parada', 'manutencao', 'contrato'], x.tipo), e.reservado_ate NULLS FIRST, e.created_at, e.id
     LIMIT least(greatest(coalesce(_limite, 0), 0), 100)
     FOR UPDATE OF e SKIP LOCKED
  ), reserva AS (
    UPDATE private.brizu_comunicado_envios e SET reservado_ate = now() + interval '5 minutes'
      FROM escolha WHERE e.id = escolha.id
    RETURNING e.id, e.comunicado_id, e.user_id, e.mensagem
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id, 'mensagem', r.mensagem,
           -- quem deixou de ser dona, ou trocou de e-mail sem confirmar, volta sem destino e o servidor desiste
           'destino', CASE WHEN f.fusos IS NOT NULL THEN private.brizu_comunicado_email_da_conta(r.user_id) END,
           'fusos', coalesce(f.fusos, '[]'::jsonb),
           'tipo', x.tipo, 'titulo', x.titulo, 'texto', x.texto, 'comeca_em', x.comeca_em, 'termina_em', x.termina_em
         ) ORDER BY array_position(ARRAY['parada', 'manutencao', 'contrato'], x.tipo), r.id), '[]'::jsonb)
    INTO v_lista
    FROM reserva r
    JOIN private.brizu_comunicados x ON x.id = r.comunicado_id
    CROSS JOIN LATERAL (SELECT jsonb_agg(DISTINCT p.fuso) AS fusos
                          FROM private.brizu_comunicado_pessoas(x.publico, x.alvo, r.user_id) p) f;
  RETURN v_lista;
END;
$$;

-- 'tentando' guarda a mensagem ANTES de chamar o provedor e diz se ainda pode sair: o servidor só envia com true. Encerrado
-- antes disto, não sai. Encerrado entre o true e a chamada ao provedor, aquele e-mail sai: são os que já estavam na mão.
CREATE FUNCTION public.brizu_registrar_envio_do_comunicado(
  _id uuid, _resultado text, _mensagem jsonb DEFAULT NULL, _motivo text DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
BEGIN
  IF _resultado IS NULL OR _resultado NOT IN ('tentando', 'enviado', 'desistido') THEN
    RAISE EXCEPTION 'resultado inválido' USING ERRCODE = '22023';
  END IF;
  IF _resultado = 'tentando' THEN
    PERFORM 1 FROM private.brizu_comunicados x JOIN private.brizu_comunicado_envios e ON e.comunicado_id = x.id
      WHERE e.id = _id AND x.encerrado_em IS NULL AND (x.termina_em IS NULL OR x.termina_em > now())
      FOR SHARE OF x;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
  END IF;
  UPDATE private.brizu_comunicado_envios e SET
    estado = CASE WHEN _resultado = 'tentando' THEN e.estado ELSE _resultado END,
    mensagem = CASE WHEN _resultado = 'tentando' THEN coalesce(e.mensagem, _mensagem) END,
    primeira_tentativa_em = CASE WHEN _resultado = 'tentando' THEN coalesce(e.primeira_tentativa_em, now())
                                 ELSE e.primeira_tentativa_em END,
    enviado_em = CASE WHEN _resultado = 'enviado' THEN now() END,
    motivo = _motivo
   WHERE e.id = _id AND e.estado = 'pendente';
  RETURN FOUND;
END;
$$;

-- 7. Permissões ---------------------------------------------------------------
REVOKE ALL ON FUNCTION private.brizu_comunicado_vale_para(text, text, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_comunicados_no_ar(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_comunicado_pessoas(text, text, uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_comunicado_email_da_conta(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_comunicado_exigir_plataforma() FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.brizu_comunicado_guardar(uuid, text, text, text, timestamptz, timestamptz, timestamptz, text, text, boolean, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_comunicado_guardar(uuid, text, text, text, timestamptz, timestamptz, timestamptz, text, text, boolean, boolean)
  TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_comunicado_apagar_rascunho(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_comunicado_apagar_rascunho(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_comunicado_publicar(uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_comunicado_publicar(uuid, boolean) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_comunicado_mudar_fim(uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_comunicado_mudar_fim(uuid, timestamptz) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_comunicado_encerrar(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_comunicado_encerrar(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_comunicados_da_plataforma() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_comunicados_da_plataforma() TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_comunicado_alcance(text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_comunicado_alcance(text, text) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_comunicado_quem_leu(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_comunicado_quem_leu(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_comunicados_do_painel(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_comunicados_do_painel(uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_comunicado_li(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_comunicado_li(uuid, uuid) TO authenticated;
-- só o servidor: a página pública passa por ele, que guarda a resposta por pouco tempo
REVOKE ALL ON FUNCTION public.brizu_comunicados_ao_cliente(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_comunicados_ao_cliente(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_comunicados_a_enviar(integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_comunicados_a_enviar(integer) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_registrar_envio_do_comunicado(uuid, text, jsonb, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_registrar_envio_do_comunicado(uuid, text, jsonb, text) TO service_role;

-- 8. Dados pessoais -----------------------------------------------------------
-- Leitura e envio saem com a conta, pela chave. Aqui, o prazo e a cópia de quem pede os próprios dados.
SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
  '(''public.device_tokens'', ''NOT is_active''),',
  '(''public.device_tokens'', ''NOT is_active''),
      (''private.brizu_comunicado_envios'', ''created_at < pg_catalog.now() - interval ''''180 days''''''),
      (''private.brizu_comunicado_leituras'', ''comunicado_id IN (SELECT c.id FROM private.brizu_comunicados AS c WHERE c.encerrado_em < pg_catalog.now() - interval ''''5 years'''')''),');

SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
$de$           'lojas_de_que_e_dono', ($de$,
$para$           'comunicados_do_brizu', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'titulo', c.titulo,
                      'email_enviado_em', e.enviado_em,
                      'lido_em', l.lido_em) ORDER BY c.publicado_em), '[]'::jsonb)
               FROM private.brizu_comunicados AS c
               LEFT JOIN private.brizu_comunicado_envios AS e ON e.comunicado_id = c.id AND e.user_id = _user_id
               LEFT JOIN private.brizu_comunicado_leituras AS l ON l.comunicado_id = c.id AND l.user_id = _user_id
              WHERE e.enviado_em IS NOT NULL OR l.lido_em IS NOT NULL),
           'lojas_de_que_e_dono', ($para$);
-- a nota vai antes da frase: a 20261124003483 se apoia no fim dela
SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
  'Seus vínculos como dona ou equipe de uma loja',
  '"comunicados_do_brizu" = avisos do Brizu que foram para o seu e-mail ou que você marcou como lidos, com a hora. Seus vínculos como dona ou equipe de uma loja');

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
