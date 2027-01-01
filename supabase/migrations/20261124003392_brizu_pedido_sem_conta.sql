-- R64-G, fatia 3: quem não tem conta também pede para apagar os dados.
--
-- Só quem entrava no app conseguia pedir. Agora há mais dois caminhos, que caem na mesma fila (Pedidos LGPD, 15 dias):
--   * no balcão: a gestão registra pela ficha e diz como conferiu a pessoa (origem 'balcao');
--   * na página /lgpd: a pessoa confirma o celular com um código do WhatsApp (origem 'telefone').
-- Um número muda de dono. Por isso o pedido da página só vira "Dados apagados" depois que o estabelecimento diz como
-- conferiu, e ligar para o mesmo número não serve. A trava é um CHECK na tabela: vale para qualquer caminho.
-- O código daqui não serve no login, nem o do login aqui (wa_otp_codes.finalidade). Código pedido antes desta migração é de login.
-- O pedido entra mesmo com o estabelecimento suspenso, fora da vitrine ou com o plano vencido.
-- Ordem: esta migração ANTES do app, que lê a coluna nova.
-- Roteiro: item 1.122. Rollback: docs/deploy/rollback/20261124003392-desfaz-pedido-sem-conta.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

-- A seção 3 recria lgpd_listar_pedidos_da_loja a partir da 20261124002620. Se outra migração a mudou, recriar desfaria a
-- mudança em silêncio: para aqui, antes de tocar em qualquer coisa.
DO $$
BEGIN
  IF (SELECT md5(replace(p.prosrc, chr(13), '')) FROM pg_proc p
       WHERE p.oid = to_regprocedure('public.lgpd_listar_pedidos_da_loja(uuid, uuid)'))
     IS DISTINCT FROM '7b653fa68c213db02ba19a11537f3261' THEN
    RAISE EXCEPTION 'lgpd_listar_pedidos_da_loja não é a da 20261124002620: junte as duas versões antes de aplicar a 20261124003392';
  END IF;
END
$$;

-- ── 1. para que serve o código do WhatsApp ────────────────────────────────────
ALTER TABLE public.wa_otp_codes ADD COLUMN finalidade text NOT NULL DEFAULT 'login'
  CONSTRAINT wa_otp_codes_finalidade_check CHECK (finalidade IN ('login', 'exclusao'));

-- ── 2. a origem do pedido e como a pessoa foi conferida ───────────────────────
ALTER TABLE public.lgpd_pedidos_titular ADD COLUMN conferencia text;
COMMENT ON COLUMN public.lgpd_pedidos_titular.conferencia IS
  'Como o estabelecimento conferiu quem pediu, nos pedidos de quem não tem conta. Nunca guarda número nem foto de documento.';
ALTER TABLE public.lgpd_pedidos_titular DROP CONSTRAINT lgpd_pedidos_titular_origem_check;
ALTER TABLE public.lgpd_pedidos_titular ADD CONSTRAINT lgpd_pedidos_titular_origem_check
  CHECK (origem IN ('titular', 'conta_excluida', 'balcao', 'telefone'));
-- balcão: nasce conferido. Página: pode esperar a conferência, mas não é atendido sem ela, e o mesmo número não confere ninguém
ALTER TABLE public.lgpd_pedidos_titular ADD CONSTRAINT lgpd_pedidos_titular_conferencia_check CHECK (
  CASE origem
    WHEN 'balcao' THEN COALESCE(conferencia IN ('pessoalmente', 'pelo_telefone', 'documento'), false)
    WHEN 'telefone' THEN COALESCE(conferencia IN ('pessoalmente', 'documento'), status <> 'anonimizado')
    ELSE conferencia IS NULL
  END);

-- ── 3. a lista do estabelecimento ─────────────────────────────────────────────
-- igual à 20261124002620, mais a conferência, as outras fichas com o mesmo número e as pessoas que a ficha agenda
CREATE OR REPLACE FUNCTION public.lgpd_listar_pedidos_da_loja(_ator_id uuid, _shop_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF NOT private.lgpd_gerencia_loja(_shop_id, _ator_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao_na_loja';
  END IF;
  -- abertos primeiro, o de prazo mais curto antes; depois os respondidos,
  -- do mais recente; até 500, com o total para a tela avisar se cortou
  RETURN pg_catalog.jsonb_build_object(
    'total', (SELECT pg_catalog.count(*) FROM public.lgpd_pedidos_titular AS p WHERE p.shop_id = _shop_id),
    'pedidos', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'id', x.id, 'situacao', x.status, 'pedido_em', x.criado_em, 'prazo_em', x.prazo_em,
               'respondido_em', x.respondido_em, 'motivo_recusa', x.motivo_recusa,
               'ficha_id', x.client_id, 'cliente', x.nome, 'origem', x.origem,
               'conferencia', x.conferencia, 'outras_fichas', x.outras_fichas, 'atendidos', x.atendidos,
               'horarios_sem_nome', x.horarios_sem_nome)
               ORDER BY x.ordem), '[]'::jsonb)
        FROM (SELECT p.*, c.name AS nome,
                     -- só no pedido aberto: outras fichas com o mesmo número e quem mais esta ficha agenda
                     CASE WHEN p.status = 'aberto' THEN (
                       SELECT pg_catalog.count(*) FROM public.clients AS o
                        WHERE o.shop_id = p.shop_id AND o.id <> c.id AND o.anonimizada_em IS NULL
                          AND private.brizu_cadastro_fone_nacional(o.phone) = private.brizu_cadastro_fone_nacional(c.phone))
                       ELSE 0 END AS outras_fichas,
                     CASE WHEN p.status = 'aberto' THEN (
                       SELECT pg_catalog.count(*) FROM public.atendidos_da_ficha AS a
                        WHERE a.client_id = c.id AND a.archived_at IS NULL)
                       ELSE 0 END AS atendidos,
                     -- horário por vir de quem a ficha agenda: apagar tira o nome dele, e a equipe precisa saber antes
                     CASE WHEN p.status = 'aberto' THEN (
                       SELECT pg_catalog.count(*) FROM public.appointments AS h
                        WHERE h.client_id = c.id AND h.shop_id = p.shop_id AND h.atendido_nome IS NOT NULL
                          AND h.status IN ('pending', 'confirmed') AND h.starts_at > pg_catalog.now())
                       ELSE 0 END AS horarios_sem_nome,
                     pg_catalog.row_number() OVER (
                       ORDER BY (p.status = 'aberto') DESC,
                                CASE WHEN p.status = 'aberto' THEN p.prazo_em END ASC,
                                p.criado_em DESC, p.id) AS ordem
                FROM public.lgpd_pedidos_titular AS p
                LEFT JOIN public.clients AS c ON c.id = p.client_id AND c.shop_id = p.shop_id
               WHERE p.shop_id = _shop_id
               ORDER BY ordem
               LIMIT 500) AS x));
END;
$$;

-- ── 4. no balcão ──────────────────────────────────────────────────────────────
CREATE FUNCTION public.lgpd_registrar_pedido_no_balcao(_ator_id uuid, _client_id uuid, _conferencia text)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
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
  SELECT s.name INTO v_nome FROM public.shops AS s WHERE s.id = v_loja FOR KEY SHARE;
  PERFORM 1 FROM public.clients AS c
   WHERE c.id = _client_id AND c.shop_id = v_loja AND c.anonimizada_em IS NULL FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ficha_ja_apagada';
  END IF;

  -- um pedido por vez por ficha (a mesma trava de lgpd_pedir_exclusao_na_loja)
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('lgpd.pedido:' || _client_id::text, 0));
  SELECT p.prazo_em INTO v_prazo FROM public.lgpd_pedidos_titular AS p
   WHERE p.client_id = _client_id AND p.status = 'aberto';
  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object('situacao', 'ja_aberto', 'prazo_em', v_prazo);
  END IF;

  v_prazo := pg_catalog.now() + interval '15 days';
  INSERT INTO public.lgpd_pedidos_titular (shop_id, loja_nome, client_id, prazo_em, origem, conferencia)
  VALUES (v_loja, v_nome, _client_id, v_prazo, 'balcao', _conferencia)
  RETURNING id INTO v_id;
  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
  VALUES ('lgpd.pedido.criado', _ator_id, NULL, v_loja, pg_catalog.jsonb_build_object(
            'pedido_id', v_id, 'tipo', 'exclusao_na_loja', 'origem', 'balcao', 'conferencia', _conferencia));
  RETURN pg_catalog.jsonb_build_object('situacao', 'criado', 'id', v_id, 'prazo_em', v_prazo);
END;
$$;

-- ── 5. pela página, com o número já provado pelo código ───────────────────────
-- Não devolve nada: nem o servidor fica sabendo se havia ficha.
CREATE FUNCTION public.lgpd_pedir_pelo_telefone(_slug text, _fone text)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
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
                             WHERE p.client_id = v_ficha AND p.status = 'aberto');
      -- até 3 por ficha em 30 dias: depois disso, só no balcão
      CONTINUE WHEN (SELECT pg_catalog.count(*) FROM public.lgpd_pedidos_titular AS p
                      WHERE p.client_id = v_ficha AND p.origem = 'telefone'
                        AND p.criado_em > pg_catalog.now() - interval '30 days') >= 3;
      INSERT INTO public.lgpd_pedidos_titular (shop_id, loja_nome, client_id, prazo_em, origem)
      VALUES (v_loja.id, v_loja.name, v_ficha, pg_catalog.now() + interval '15 days', 'telefone')
      RETURNING id INTO v_id;
      INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
      VALUES ('lgpd.pedido.criado', NULL, NULL, v_loja.id, pg_catalog.jsonb_build_object(
                'pedido_id', v_id, 'tipo', 'exclusao_na_loja', 'origem', 'telefone'));
    END LOOP;
  END LOOP;
END;
$$;

-- ── 6. a conferência do pedido que veio da página ─────────────────────────────
CREATE FUNCTION public.lgpd_registrar_conferencia(_ator_id uuid, _pedido_id uuid, _conferencia text)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_pedido record;
BEGIN
  PERFORM 1 FROM auth.users AS u WHERE u.id = _ator_id FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao_na_loja';
  END IF;
  SELECT p.shop_id, p.status, p.origem INTO v_pedido
    FROM public.lgpd_pedidos_titular AS p WHERE p.id = _pedido_id FOR UPDATE;
  IF NOT FOUND OR NOT private.lgpd_gerencia_loja(v_pedido.shop_id, _ator_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao_na_loja';
  END IF;
  IF v_pedido.status <> 'aberto' THEN
    RETURN 'ja_respondido';
  END IF;
  IF v_pedido.origem <> 'telefone' OR _conferencia IS NULL OR _conferencia NOT IN ('pessoalmente', 'documento') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'conferencia_invalida';
  END IF;
  UPDATE public.lgpd_pedidos_titular SET conferencia = _conferencia WHERE id = _pedido_id;
  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
  VALUES ('lgpd.pedido.conferido', _ator_id, NULL, v_pedido.shop_id,
          pg_catalog.jsonb_build_object('pedido_id', _pedido_id, 'conferencia', _conferencia));
  RETURN 'registrada';
END;
$$;

-- ── 7. só pedido de exclusão apaga ─────────────────────────────────────────────
-- Hoje só existe esse tipo. A trava entra antes de qualquer outro (cópia, correção), para que nenhum deles termine em dados
-- apagados. Troca só o trecho: a função é recriada inteira por outras migrações (003350, 003368).
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '20261124003392: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar('public.lgpd_anonimizar_ficha(uuid, uuid)',
  $de$  IF v_pedido.status <> 'aberto' OR v_ficha.id IS NULL$de$,
  $para$  IF (SELECT p.tipo FROM public.lgpd_pedidos_titular AS p WHERE p.id = _pedido_id) IS DISTINCT FROM 'exclusao_na_loja' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'pedido_nao_e_de_exclusao';
  END IF;
  IF v_pedido.status <> 'aberto' OR v_ficha.id IS NULL$para$);

-- ── 8. permissões: só o servidor ──────────────────────────────────────────────
DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.lgpd_registrar_pedido_no_balcao(uuid, uuid, text)',
    'public.lgpd_pedir_pelo_telefone(text, text)',
    'public.lgpd_registrar_conferencia(uuid, uuid, text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END
$$;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
