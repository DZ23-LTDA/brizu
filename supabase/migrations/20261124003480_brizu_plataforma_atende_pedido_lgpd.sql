-- A plataforma responde o Pedido LGPD quando ninguém da gestão do estabelecimento consegue entrar.
--
-- Gestão: dona, sócia, administração e gerência. Basta UMA com a conta livre para a plataforma não atender, mesmo com o prazo
-- vencido, o estabelecimento suspenso ou o plano parado. Bloqueio que termina antes do prazo não conta como ausência.
-- A permissão é uma linha presa à transação: nenhuma outra chamada a aproveita, nem a da tela do estabelecimento, que não
-- pede segundo fator. As rotinas de apagar e de recusar são as mesmas; muda só a linha da permissão.
-- Quem bloqueia contas e troca a dona é a própria plataforma. Por isso, qualquer mudança na gestão DEPOIS do pedido (entrada,
-- saída, papel, troca de dona, bloqueio) exige justificativa por escrito, que o estabelecimento lê quando voltar. Sem registro de
-- quando mudou, vale como depois.
-- Ordem: ANTES do app. Tanto faz antes ou depois da 20261124003507: as duas trocam trechos diferentes da mesma lista.
-- Roteiro: item 1.252. Rollback: docs/deploy/rollback/20261124003480-desfaz-plataforma-atende-pedido-lgpd.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

ALTER TABLE public.lgpd_pedidos_titular
  ADD COLUMN pela_plataforma boolean NOT NULL DEFAULT false,
  ADD COLUMN plataforma_justificativa text,
  ADD CONSTRAINT lgpd_pedidos_titular_justificativa_check CHECK (
    plataforma_justificativa IS NULL OR (pela_plataforma AND char_length(plataforma_justificativa) BETWEEN 10 AND 500));
COMMENT ON COLUMN public.lgpd_pedidos_titular.pela_plataforma IS
  'Respondido pela plataforma, porque ninguém da gestão tinha acesso.';
COMMENT ON COLUMN public.lgpd_pedidos_titular.plataforma_justificativa IS
  'Por que a plataforma respondeu, quando a gestão mudou ou foi bloqueada depois do pedido. O estabelecimento lê.';

-- ── quem é da gestão, e se alguém consegue entrar ─────────────────────────────
-- a mesma lista de private.lgpd_gerencia_loja, num lugar só para quem entra e para quem mudou
CREATE FUNCTION private.lgpd_papel_de_gestao(_papel text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $$
  SELECT COALESCE(_papel IN ('owner', 'admin', 'manager'), false);
$$;

CREATE FUNCTION private.lgpd_contas_da_gestao(_shop_id uuid)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SET search_path TO ''
AS $$
  SELECT s.owner_id FROM public.shops AS s WHERE s.id = _shop_id
   UNION
  SELECT m.user_id FROM public.shop_members AS m
   WHERE m.shop_id = _shop_id AND private.lgpd_papel_de_gestao(m.role::text);
$$;

CREATE FUNCTION private.lgpd_gestao_ausente(_shop_id uuid, _prazo_em timestamptz)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO ''
AS $$
  SELECT EXISTS (SELECT 1 FROM public.shops AS s WHERE s.id = _shop_id)
     AND NOT EXISTS (
       SELECT 1 FROM private.lgpd_contas_da_gestao(_shop_id) AS g (conta)
         JOIN auth.users AS u ON u.id = g.conta
        WHERE u.deleted_at IS NULL
          AND (u.banned_until IS NULL OR u.banned_until <= GREATEST(pg_catalog.now(), _prazo_em)));
$$;

-- ── quando a gestão mudou pela última vez ─────────────────────────────────────
-- A retirada de alguém não deixa registro, e o da troca de dona pode falhar com a troca já feita. Aqui a data entra na mesma
-- transação da mudança, por qualquer caminho. Só o estabelecimento e a data: nenhuma pessoa.
CREATE TABLE private.lgpd_gestao_mudou (
  shop_id uuid PRIMARY KEY REFERENCES public.shops (id) ON DELETE CASCADE,
  mudou_em timestamptz NOT NULL
);
REVOKE ALL ON TABLE private.lgpd_gestao_mudou FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.lgpd_gestao_mudou IS
  'Última mudança na gestão de cada estabelecimento, gravada pelos gatilhos zz_lgpd_gestao_mudou. O que existia na migração 20261124003480 começa com a data dela.';

CREATE FUNCTION private.lgpd_marcar_mudanca_da_gestao()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_lojas uuid[] := '{}';
BEGIN
  IF TG_TABLE_NAME = 'shops' THEN
    v_lojas := ARRAY[NEW.id];
  ELSE
    IF TG_OP = 'UPDATE' AND (OLD.shop_id, OLD.user_id, OLD.role) IS NOT DISTINCT FROM (NEW.shop_id, NEW.user_id, NEW.role) THEN
      RETURN NULL;
    END IF;
    IF TG_OP <> 'INSERT' AND private.lgpd_papel_de_gestao(OLD.role::text) THEN
      v_lojas := v_lojas || OLD.shop_id;
    END IF;
    IF TG_OP <> 'DELETE' AND private.lgpd_papel_de_gestao(NEW.role::text) THEN
      v_lojas := v_lojas || NEW.shop_id;
    END IF;
  END IF;
  -- a exclusão do estabelecimento leva a equipe em cascata: ele já não existe, e não há o que marcar
  INSERT INTO private.lgpd_gestao_mudou AS g (shop_id, mudou_em)
  SELECT s.id, pg_catalog.clock_timestamp() FROM public.shops AS s WHERE s.id = ANY (v_lojas) ORDER BY s.id
  ON CONFLICT (shop_id) DO UPDATE SET mudou_em = GREATEST(g.mudou_em, EXCLUDED.mudou_em);
  RETURN NULL;
END;
$$;
CREATE TRIGGER zz_lgpd_gestao_mudou AFTER INSERT OR UPDATE OR DELETE ON public.shop_members
  FOR EACH ROW EXECUTE FUNCTION private.lgpd_marcar_mudanca_da_gestao();
CREATE TRIGGER zz_lgpd_gestao_mudou AFTER UPDATE ON public.shops
  FOR EACH ROW WHEN (OLD.owner_id IS DISTINCT FROM NEW.owner_id) EXECUTE FUNCTION private.lgpd_marcar_mudanca_da_gestao();
-- os gatilhos já seguram as duas tabelas até o fim: nada muda entre eles e esta carga
INSERT INTO private.lgpd_gestao_mudou (shop_id, mudou_em)
SELECT s.id, pg_catalog.clock_timestamp() FROM public.shops AS s;

-- A gestão mudou, ou o bloqueio de agora não é de antes. Um bloqueio só é de antes com registro anterior ao pedido que explique o
-- que está valendo: a hora dele mais a duração dá o fim (o app grava segundos depois de bloquear). O app bloqueia mesmo sem
-- conseguir registrar, então registro antigo sozinho não prova nada.
CREATE FUNCTION private.lgpd_gestao_mudou_depois(_shop_id uuid, _pedido_em timestamptz)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO ''
AS $$
  SELECT COALESCE((SELECT g.mudou_em >= _pedido_em FROM private.lgpd_gestao_mudou AS g WHERE g.shop_id = _shop_id), true)
      OR EXISTS (
    SELECT 1 FROM private.lgpd_contas_da_gestao(_shop_id) AS g (conta)
      JOIN auth.users AS u ON u.id = g.conta AND u.banned_until > pg_catalog.now()
     WHERE NOT EXISTS (
       SELECT 1 FROM public.platform_audit_log AS a
        WHERE a.action = 'user.banned' AND a.target_user_id = u.id AND a.created_at <= _pedido_em
          AND CASE WHEN a.metadata->>'duration' ~ '^[0-9]{1,6}h$'
                   THEN u.banned_until - (a.created_at + (a.metadata->>'duration')::interval)
                        BETWEEN interval '-1 minute' AND interval '1 minute'
                   ELSE false END));
$$;

-- ── a permissão que só vale nesta transação ───────────────────────────────────
CREATE TABLE private.lgpd_atendimentos_da_plataforma (
  pedido_id uuid PRIMARY KEY REFERENCES public.lgpd_pedidos_titular (id) ON DELETE CASCADE,
  ator_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  transacao xid8 NOT NULL DEFAULT pg_current_xact_id()
);
CREATE INDEX lgpd_atendimentos_da_plataforma_ator_id_idx ON private.lgpd_atendimentos_da_plataforma (ator_id);
REVOKE ALL ON TABLE private.lgpd_atendimentos_da_plataforma FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.lgpd_atendimentos_da_plataforma IS
  'Permissão de um atendimento em andamento: gravada e apagada na mesma transação por lgpd_plataforma_atender. Fora dela, vazia.';

CREATE FUNCTION private.lgpd_plataforma_atendendo(_pedido_id uuid, _ator_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO ''
AS $$
  SELECT EXISTS (SELECT 1 FROM private.lgpd_atendimentos_da_plataforma AS a
                  WHERE a.pedido_id = _pedido_id AND a.ator_id = _ator_id
                    AND a.transacao = pg_catalog.pg_current_xact_id_if_assigned());
$$;

-- ── as rotinas que já existem: troca só o trecho ──────────────────────────────
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '20261124003480: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar('public.lgpd_anonimizar_ficha(uuid, uuid)',
  'NOT private.lgpd_gerencia_loja(v_loja, _ator_id)',
  'NOT (private.lgpd_gerencia_loja(v_loja, _ator_id) OR private.lgpd_plataforma_atendendo(_pedido_id, _ator_id))');
SELECT pg_temp.trocar('public.lgpd_recusar_pedido(uuid, uuid, text)',
  'NOT private.lgpd_gerencia_loja(v_pedido.shop_id, _ator_id)',
  'NOT (private.lgpd_gerencia_loja(v_pedido.shop_id, _ator_id) OR private.lgpd_plataforma_atendendo(_pedido_id, _ator_id))');
-- as listas: a da plataforma diz se falta gestão, a do estabelecimento diz quem respondeu
SELECT pg_temp.trocar('public.lgpd_listar_pedidos_plataforma(uuid)',
  'SELECT p.id, p.loja_nome,', 'SELECT p.id, p.shop_id, p.loja_nome,');
SELECT pg_temp.trocar('public.lgpd_listar_pedidos_plataforma(uuid)',
  '''vencido'', pg_catalog.now()', '''sem_gestao'', private.lgpd_gestao_ausente(x.shop_id, x.prazo_em), ''vencido'', pg_catalog.now()');
SELECT pg_temp.trocar('public.lgpd_listar_pedidos_da_loja(uuid, uuid)',
  '''horarios_sem_nome'', x.horarios_sem_nome)',
  '''horarios_sem_nome'', x.horarios_sem_nome,
               ''pela_plataforma'', x.pela_plataforma, ''plataforma_justificativa'', x.plataforma_justificativa)');

-- quem pediu lê no app que foi o Brizu, e não a loja, quem respondeu
SELECT pg_temp.trocar('public.lgpd_meus_pedidos(uuid)',
  '''motivo_recusa'', p.motivo_recusa)', '''motivo_recusa'', p.motivo_recusa, ''pela_plataforma'', p.pela_plataforma)');
SELECT pg_temp.trocar('public.lgpd_meus_pedidos(uuid)',
  '''motivo_recusa'', o.motivo_recusa)', '''motivo_recusa'', o.motivo_recusa, ''pela_plataforma'', o.pela_plataforma)');

-- ── abrir o pedido ────────────────────────────────────────────────────────────
-- A plataforma não vê a ficha. Só aqui, e só sem gestão, aparecem o nome e o final do telefone, para conferir a pessoa. Abrir
-- fica registrado.
CREATE FUNCTION public.lgpd_plataforma_abrir_pedido(_ator_id uuid, _pedido_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_pedido public.lgpd_pedidos_titular;
  v_ficha public.clients;
BEGIN
  IF _ator_id IS NULL OR NOT COALESCE(public.has_role(_ator_id, 'super_admin'::public.app_role), false) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'so_super_admin';
  END IF;
  SELECT p.* INTO v_pedido FROM public.lgpd_pedidos_titular AS p WHERE p.id = _pedido_id;
  SELECT c.* INTO v_ficha FROM public.clients AS c WHERE c.id = v_pedido.client_id AND c.shop_id = v_pedido.shop_id;
  IF v_ficha.id IS NULL OR v_pedido.status <> 'aberto' THEN
    RETURN pg_catalog.jsonb_build_object('situacao', 'ja_respondido');
  END IF;
  IF NOT private.lgpd_gestao_ausente(v_pedido.shop_id, v_pedido.prazo_em) THEN
    RETURN pg_catalog.jsonb_build_object('situacao', 'gestao_com_acesso');
  END IF;
  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
  VALUES ('lgpd.pedido.visto_pela_plataforma', _ator_id, v_pedido.user_id, v_pedido.shop_id,
          pg_catalog.jsonb_build_object('pedido_id', _pedido_id));
  RETURN pg_catalog.jsonb_build_object(
    'situacao', 'aberto', 'cliente', v_ficha.name,
    'final_do_telefone', pg_catalog.right(pg_catalog.regexp_replace(COALESCE(v_ficha.phone, ''), '\D', '', 'g'), 4),
    'origem', v_pedido.origem, 'conferencia', v_pedido.conferencia,
    'gestao_mudou_depois', private.lgpd_gestao_mudou_depois(v_pedido.shop_id, v_pedido.criado_em),
    'outras_fichas', (SELECT pg_catalog.count(*) FROM public.clients AS o
       WHERE o.shop_id = v_ficha.shop_id AND o.id <> v_ficha.id AND o.anonimizada_em IS NULL
         AND private.brizu_cadastro_fone_nacional(o.phone) = private.brizu_cadastro_fone_nacional(v_ficha.phone)),
    'atendidos', (SELECT pg_catalog.count(*) FROM public.atendidos_da_ficha AS a
       WHERE a.client_id = v_ficha.id AND a.archived_at IS NULL),
    'horarios_sem_nome', (SELECT pg_catalog.count(*) FROM public.appointments AS h
       WHERE h.client_id = v_ficha.id AND h.shop_id = v_ficha.shop_id AND h.atendido_nome IS NOT NULL
         AND h.status IN ('pending', 'confirmed') AND h.starts_at > pg_catalog.now()));
END;
$$;

-- ── atender ───────────────────────────────────────────────────────────────────
-- _motivo: o da recusa, que quem pediu lê. _justificativa: por que a plataforma respondeu, que o estabelecimento lê.
CREATE FUNCTION public.lgpd_plataforma_atender(_ator_id uuid, _pedido_id uuid, _acao text, _conferencia text DEFAULT NULL,
                                               _motivo text DEFAULT NULL, _justificativa text DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_loja uuid;
  v_ficha uuid;
  v_titular uuid;
  v_contas uuid[];
  v_pedido public.lgpd_pedidos_titular;
  v_depois boolean;
  v_justificativa text := NULLIF(pg_catalog.btrim(_justificativa), '');
  v_resposta text;
BEGIN
  IF _acao IS NULL OR _acao NOT IN ('apagar', 'recusar') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'acao_invalida';
  END IF;
  SELECT p.shop_id, p.client_id, p.user_id INTO v_loja, v_ficha, v_titular
    FROM public.lgpd_pedidos_titular AS p WHERE p.id = _pedido_id;

  -- travas na ordem das exclusões em cascata: contas, loja, ficha, pedido. A conta da gestão fica como está até o fim
  -- (desbloquear espera), e ninguém entra na equipe nem muda de papel no meio
  v_contas := ARRAY(SELECT x.conta FROM (
      SELECT g.conta FROM private.lgpd_contas_da_gestao(v_loja) AS g (conta)
       UNION SELECT _ator_id UNION SELECT v_titular
       UNION SELECT c.auth_user_id FROM public.clients AS c WHERE c.id = v_ficha
       UNION SELECT c.user_id FROM public.clients AS c WHERE c.id = v_ficha) AS x
     WHERE x.conta IS NOT NULL ORDER BY x.conta);
  PERFORM 1 FROM auth.users AS u WHERE u.id = ANY (v_contas) ORDER BY u.id FOR SHARE;
  IF _ator_id IS NULL OR NOT COALESCE(public.has_role(_ator_id, 'super_admin'::public.app_role), false) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'so_super_admin';
  END IF;
  PERFORM 1 FROM public.shops AS s WHERE s.id = v_loja FOR UPDATE;
  PERFORM 1 FROM public.shop_members AS m WHERE m.shop_id = v_loja ORDER BY m.user_id FOR SHARE;
  PERFORM 1 FROM public.clients AS c WHERE c.id = v_ficha FOR UPDATE;
  SELECT p.* INTO v_pedido FROM public.lgpd_pedidos_titular AS p WHERE p.id = _pedido_id FOR UPDATE;

  -- releitura com as travas
  IF v_pedido.id IS NULL OR v_pedido.status <> 'aberto' OR v_pedido.shop_id IS NULL OR v_pedido.client_id IS NULL THEN
    RETURN 'ja_respondido';
  END IF;
  IF v_pedido.shop_id IS DISTINCT FROM v_loja OR v_pedido.client_id IS DISTINCT FROM v_ficha
     OR EXISTS (SELECT 1 FROM private.lgpd_contas_da_gestao(v_loja) AS g (conta) WHERE NOT g.conta = ANY (v_contas)) THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'tente_de_novo';
  END IF;
  IF NOT private.lgpd_gestao_ausente(v_loja, v_pedido.prazo_em) THEN
    RETURN 'gestao_com_acesso';
  END IF;

  v_depois := private.lgpd_gestao_mudou_depois(v_loja, v_pedido.criado_em);
  IF v_depois AND (v_justificativa IS NULL OR pg_catalog.char_length(v_justificativa) NOT BETWEEN 10 AND 500) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'justificativa_obrigatoria';
  END IF;
  -- pedido da página que ninguém conferiu: a plataforma só confere pelo documento
  IF _acao = 'apagar' AND v_pedido.origem = 'telefone' AND v_pedido.conferencia IS NULL THEN
    IF _conferencia IS DISTINCT FROM 'documento' THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'conferencia_invalida';
    END IF;
  ELSIF _conferencia IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'conferencia_invalida';
  END IF;

  UPDATE public.lgpd_pedidos_titular
     SET pela_plataforma = true, plataforma_justificativa = CASE WHEN v_depois THEN v_justificativa END,
         conferencia = COALESCE(_conferencia, conferencia)
   WHERE id = _pedido_id;
  INSERT INTO private.lgpd_atendimentos_da_plataforma (pedido_id, ator_id) VALUES (_pedido_id, _ator_id);
  IF _acao = 'apagar' THEN
    v_resposta := public.lgpd_anonimizar_ficha(_ator_id, _pedido_id)->>'situacao';
  ELSE
    v_resposta := public.lgpd_recusar_pedido(_ator_id, _pedido_id, _motivo);
  END IF;
  DELETE FROM private.lgpd_atendimentos_da_plataforma WHERE pedido_id = _pedido_id;
  -- com tudo travado, só há estas duas respostas; outra desfaz o que foi gravado acima
  IF v_resposta IS DISTINCT FROM (CASE _acao WHEN 'apagar' THEN 'anonimizado' ELSE 'recusado' END) THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'tente_de_novo';
  END IF;
  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
  VALUES ('lgpd.pedido.atendido_pela_plataforma', _ator_id, v_titular, v_loja, pg_catalog.jsonb_build_object(
            'pedido_id', _pedido_id, 'acao', _acao, 'conferencia', _conferencia, 'motivo', 'sem_gestao_com_acesso',
            'gestao_mudou_depois', v_depois, 'justificativa', CASE WHEN v_depois THEN v_justificativa END));
  RETURN v_resposta;
END;
$$;

-- ── permissões ────────────────────────────────────────────────────────────────
DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'private.lgpd_papel_de_gestao(text)', 'private.lgpd_marcar_mudanca_da_gestao()',
    'private.lgpd_contas_da_gestao(uuid)', 'private.lgpd_gestao_ausente(uuid, timestamptz)',
    'private.lgpd_gestao_mudou_depois(uuid, timestamptz)', 'private.lgpd_plataforma_atendendo(uuid, uuid)',
    'public.lgpd_plataforma_abrir_pedido(uuid, uuid)', 'public.lgpd_plataforma_atender(uuid, uuid, text, text, text, text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
  END LOOP;
END
$$;
GRANT EXECUTE ON FUNCTION public.lgpd_plataforma_abrir_pedido(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.lgpd_plataforma_atender(uuid, uuid, text, text, text, text) TO service_role;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
