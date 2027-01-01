-- Rollback da 20261124003567 (pedido de correção e tipos). Volte o app ANTES. Se a 20261124003568 (cópia) já entrou, desfaça-a primeiro.
-- Se já há pedido de correção ou de cópia, este arquivo PARA e diz quantos: a versão anterior só conhece o de apagar, e um pedido
-- desses, lido como o antigo, poderia terminar em dados apagados. Para cada um, nesta ordem:
--   1. em aberto: responda no app novo, em Pedidos LGPD, ANTES de voltar o app;
--   2. guarde a cópia: SELECT * FROM public.lgpd_pedidos_titular WHERE tipo <> 'exclusao_na_loja';
--   3. só com a cópia guardada, apague essas linhas e rode este arquivo de novo.
-- As correções já feitas nas fichas ficam.
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE public.lgpd_pedidos_titular IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  v_total bigint;
  v_abertos bigint;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE status = 'aberto') INTO v_total, v_abertos
    FROM public.lgpd_pedidos_titular WHERE tipo <> 'exclusao_na_loja';
  IF v_total > 0 THEN
    RAISE EXCEPTION 'desfazer 20261124003567: pedidos de correção ou de cópia: %, em aberto: %', v_total, v_abertos
      USING HINT = 'Responda os abertos no app novo, guarde uma cópia de todos e só então apague essas linhas. Passos no começo deste arquivo.';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION 'desfazer 20261124003567: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;
SELECT pg_temp.trocar('private.lgpd_pedir_exclusao_na_loja(uuid, uuid)',
  'WHERE p.client_id = _client_id AND p.tipo = ''exclusao_na_loja'' AND p.status = ''aberto'';',
  'WHERE p.client_id = _client_id AND p.status = ''aberto'';');
SELECT pg_temp.trocar('private.lgpd_pedidos_ao_excluir_conta()',
  'WHERE p.client_id = c.id AND p.tipo = ''exclusao_na_loja'' AND p.status = ''aberto'')',
  'WHERE p.client_id = c.id AND p.status = ''aberto'')');
SELECT pg_temp.trocar('public.lgpd_listar_pedidos_da_loja(uuid, uuid)',
  '''id'', x.id, ''tipo'', x.tipo, ''campos'', x.campos, ''situacao'', x.status,', '''id'', x.id, ''situacao'', x.status,');
SELECT pg_temp.trocar('public.lgpd_listar_pedidos_plataforma(uuid)',
  'SELECT p.id, p.tipo, p.shop_id, p.loja_nome,', 'SELECT p.id, p.shop_id, p.loja_nome,');
SELECT pg_temp.trocar('public.lgpd_listar_pedidos_plataforma(uuid)',
  '''tipo'', x.tipo, ''sem_gestao'', private.lgpd_gestao_ausente', '''sem_gestao'', private.lgpd_gestao_ausente');
SELECT pg_temp.trocar('public.lgpd_plataforma_abrir_pedido(uuid, uuid)',
  '''tipo'', v_pedido.tipo, ''origem'', v_pedido.origem,', '''origem'', v_pedido.origem,');
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

DROP TRIGGER zzz_lgpd_encerra_os_outros_pedidos ON public.clients;
DROP FUNCTION private.lgpd_encerra_os_outros_pedidos();
DROP FUNCTION public.lgpd_atender_correcao(uuid, uuid, jsonb, text);
DROP FUNCTION public.lgpd_abrir_correcao(uuid, uuid);

-- como na 20261124002840
CREATE OR REPLACE FUNCTION public.brizu_ficha_corrigir_telefone(_ficha uuid, _telefone text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_loja uuid;
  v_atual text;
  v_marcada boolean;
  v_com_conta boolean;
  v_nac text;
  v_restricao text;
  v_m uuid;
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
DROP FUNCTION private.brizu_trocar_telefone_da_ficha(uuid, uuid, text);

-- como na 20261124003392
DROP FUNCTION public.lgpd_registrar_pedido_no_balcao(uuid, uuid, text, text, text[]);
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

DROP FUNCTION public.lgpd_pedir_pelo_telefone(text, text, text, text[]);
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
DROP FUNCTION private.lgpd_campos_do_pedido(text, text[]);

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.lgpd_registrar_pedido_no_balcao(uuid, uuid, text)', 'public.lgpd_pedir_pelo_telefone(text, text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END
$$;

DROP INDEX public.lgpd_pedidos_um_aberto_por_tipo;
CREATE UNIQUE INDEX lgpd_pedidos_um_aberto_por_ficha ON public.lgpd_pedidos_titular (client_id) WHERE status = 'aberto';
ALTER TABLE public.lgpd_pedidos_titular
  DROP CONSTRAINT lgpd_pedidos_titular_campos_check,
  DROP CONSTRAINT lgpd_pedidos_titular_conferencia_check,
  DROP CONSTRAINT lgpd_pedidos_titular_status_check,
  DROP CONSTRAINT lgpd_pedidos_titular_tipo_check,
  DROP COLUMN campos,
  ADD CONSTRAINT lgpd_pedidos_titular_tipo_check CHECK (tipo IN ('exclusao_na_loja')),
  ADD CONSTRAINT lgpd_pedidos_titular_status_check
    CHECK (status IN ('aberto', 'recusado', 'cancelado', 'anonimizado', 'encerrado')),
  ADD CONSTRAINT lgpd_pedidos_titular_conferencia_check CHECK (
    CASE origem
      WHEN 'balcao' THEN COALESCE(conferencia IN ('pessoalmente', 'pelo_telefone', 'documento'), false)
      WHEN 'telefone' THEN COALESCE(conferencia IN ('pessoalmente', 'documento'), status <> 'anonimizado')
      ELSE conferencia IS NULL
    END);

NOTIFY pgrst, 'reload schema';
COMMIT;
