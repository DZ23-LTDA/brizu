-- Sem ninguém da gestão com acesso, a plataforma atende a correção de nome, telefone, e-mail e aniversário (LGPD, art. 18, III).
--
-- Ela não digita valor nenhum e não abre a ficha: aplica o que a própria pessoa pediu pela página, um campo por vez, vendo o
-- valor de hoje e o pedido daquele campo. Telefone novo só entra provado por código; e-mail só pode ser retirado; aniversário
-- que cruze os 18 anos, telefone de outra ficha e tudo que for "outro" ficam abertos para a gestão. O pedido só fecha quando
-- todos os campos marcados foram corrigidos; o resto segue aberto, com o prazo correndo.
-- O valor pedido vive só na linha do pedido aberto: um gatilho o apaga em qualquer fechamento. Nunca vai para a auditoria.
-- A pessoa recebe no máximo um aviso de cada situação pelo WhatsApp da plataforma, das 9h às 21h no fuso do estabelecimento.
-- Ordem: depois da 20261124003567 e ANTES do app. O app antigo continua funcionando.
-- Roteiro: item 1.219. Rollback: docs/deploy/rollback/20261124003740-desfaz-plataforma-corrige-pelo-pedido.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

-- ── 1. a tabela ───────────────────────────────────────────────────────────────
ALTER TABLE public.lgpd_pedidos_titular
  ADD COLUMN valores jsonb,
  ADD COLUMN corrigidos text[],
  ADD COLUMN aviso text,
  ADD COLUMN aviso_situacao text,
  ADD CONSTRAINT lgpd_pedidos_titular_valores_check CHECK (
    valores IS NULL OR (tipo = 'correcao' AND status = 'aberto' AND pg_catalog.jsonb_typeof(valores) = 'object')),
  ADD CONSTRAINT lgpd_pedidos_titular_corrigidos_check CHECK (corrigidos IS NULL OR (tipo = 'correcao' AND corrigidos <@ campos)),
  ADD CONSTRAINT lgpd_pedidos_titular_aviso_check CHECK (
    (aviso IS NULL AND aviso_situacao IS NULL)
    OR COALESCE(aviso IN ('corrigido', 'aberto') AND aviso_situacao IN ('pendente', 'enviado', 'falhou'), false));
COMMENT ON COLUMN public.lgpd_pedidos_titular.valores IS
  'Como a pessoa disse que o dado deve ficar. Só enquanto o pedido está aberto; nunca na auditoria.';
COMMENT ON COLUMN public.lgpd_pedidos_titular.corrigidos IS 'Campos do pedido que a plataforma já corrigiu.';
COMMENT ON COLUMN public.lgpd_pedidos_titular.aviso IS 'O que a plataforma tem a dizer à pessoa pelo WhatsApp.';
COMMENT ON COLUMN public.lgpd_pedidos_titular.aviso_situacao IS
  'pendente: espera o horário; enviado; falhou: não foi possível avisar (também é o que fica se o envio for interrompido).';
CREATE INDEX lgpd_pedidos_titular_aviso_pendente_idx ON public.lgpd_pedidos_titular (criado_em) WHERE aviso_situacao = 'pendente';

CREATE FUNCTION private.lgpd_apagar_valores_pedidos()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $$
BEGIN
  IF NEW.status <> 'aberto' THEN
    NEW.valores := NULL;
    -- o pedido fechou antes de sair o aviso de que seguia aberto: ele já não é verdade
    IF NEW.aviso = 'aberto' AND NEW.aviso_situacao IN ('pendente', 'falhou') THEN
      NEW.aviso := NULL;
      NEW.aviso_situacao := NULL;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER zzz_lgpd_apagar_valores_pedidos BEFORE UPDATE ON public.lgpd_pedidos_titular
  FOR EACH ROW EXECUTE FUNCTION private.lgpd_apagar_valores_pedidos();

-- ── 2. como a pessoa diz que deve ficar ───────────────────────────────────────
-- Depois de lgpd_pedir_pelo_telefone, com o mesmo celular provado. Vale para o pedido de correção aberto pela página, novo ou
-- já existente, e só para os campos que ele marca. Não conta nada a quem chama. O telefone novo só chega aqui depois de o
-- servidor conferir o código mandado para ele.
CREATE FUNCTION public.lgpd_anotar_valores_do_pedido(_slug text, _fone text, _valores jsonb)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_fone text := private.brizu_cadastro_fone_nacional(_fone);
  v_nome text := pg_catalog.btrim(_valores->>'nome');
  v_aniversario date;
  v_valores jsonb := '{}';
  v_fichas uuid[];
BEGIN
  IF _slug IS NULL OR NOT private.brizu_fone_nacional_valido(_fone)
     OR _valores IS NULL OR pg_catalog.jsonb_typeof(_valores) <> 'object' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'parametros_invalidos';
  END IF;
  IF v_nome IS NOT NULL AND v_nome <> '' THEN
    IF pg_catalog.char_length(v_nome) > 120 THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'nome_invalido';
    END IF;
    v_valores := v_valores || pg_catalog.jsonb_build_object('nome', v_nome);
  END IF;
  IF COALESCE(_valores->>'aniversario', '') <> '' THEN
    BEGIN
      v_aniversario := (_valores->>'aniversario')::date;
    EXCEPTION WHEN data_exception THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'aniversario_invalido';
    END;
    IF v_aniversario NOT BETWEEN '1900-01-01' AND (pg_catalog.now() AT TIME ZONE 'America/Sao_Paulo')::date THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'aniversario_invalido';
    END IF;
    v_valores := v_valores || pg_catalog.jsonb_build_object('aniversario', v_aniversario);
  END IF;
  IF COALESCE(_valores->>'telefone', '') <> '' THEN
    IF NOT private.brizu_fone_nacional_valido(_valores->>'telefone') THEN
      RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'telefone_invalido';
    END IF;
    v_valores := v_valores || pg_catalog.jsonb_build_object('telefone', _valores->>'telefone');
  END IF;

  -- número que está em mais de uma ficha (mãe e filha, conciliação) não diz de quem é o valor: nada é anotado, e o
  -- pedido segue aberto para o estabelecimento
  v_fichas := ARRAY(
    SELECT c.id FROM public.clients AS c
      JOIN public.shops AS s ON s.id = c.shop_id
     WHERE c.anonimizada_em IS NULL AND private.brizu_cadastro_fone_nacional(c.phone) = v_fone
       AND (s.slug = _slug
            OR s.id IN (SELECT b.claimed_shop_id FROM public.pre_registered_businesses AS b
                         WHERE b.slug = _slug AND b.claimed_shop_id IS NOT NULL)));
  IF pg_catalog.cardinality(v_fichas) <> 1 THEN
    RETURN;
  END IF;

  UPDATE public.lgpd_pedidos_titular AS p
     SET valores = NULLIF(COALESCE(p.valores, '{}') || (
           SELECT COALESCE(pg_catalog.jsonb_object_agg(x.key, x.value), '{}')
             FROM pg_catalog.jsonb_each(v_valores) AS x
            WHERE x.key = ANY (p.campos) AND NOT x.key = ANY (COALESCE(p.corrigidos, '{}'))), '{}')
   WHERE p.status = 'aberto' AND p.tipo = 'correcao' AND p.origem = 'telefone'
     AND p.client_id = v_fichas[1];
END;
$$;

-- ── 3. o que dá para fazer com cada campo ─────────────────────────────────────
-- 'pode' | 'corrigido' | 'sem_valor' | 'com_conta' (só a própria pessoa muda) | 'da_gestao' (só o estabelecimento)
CREATE FUNCTION private.lgpd_situacao_do_campo(_pedido public.lgpd_pedidos_titular, _ficha public.clients, _campo text)
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path TO ''
AS $$
DECLARE
  v_hoje date := (pg_catalog.now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_maioridade date := (v_hoje - interval '18 years')::date;
  v_novo text := _pedido.valores->>_campo;
BEGIN
  IF _campo = ANY (COALESCE(_pedido.corrigidos, '{}')) THEN
    RETURN 'corrigido';
  END IF;
  IF _campo NOT IN ('nome', 'telefone', 'email', 'aniversario') THEN
    RETURN 'da_gestao';
  END IF;
  IF _campo IN ('telefone', 'email') AND (_ficha.auth_user_id IS NOT NULL OR _ficha.user_id IS NOT NULL) THEN
    RETURN 'com_conta';
  END IF;
  -- e-mail: sem código por e-mail, o que a plataforma faz é retirar
  IF _campo = 'email' THEN
    RETURN 'pode';
  END IF;
  IF v_novo IS NULL THEN
    RETURN 'sem_valor';
  END IF;
  -- passar a ser menor, ou deixar de ser, é decisão do estabelecimento
  IF _campo = 'aniversario' AND (v_novo::date > v_maioridade) IS DISTINCT FROM (COALESCE(_ficha.birthday > v_maioridade, false)) THEN
    RETURN 'da_gestao';
  END IF;
  IF _campo = 'telefone' AND EXISTS (
    SELECT 1 FROM public.clients AS o
     WHERE o.shop_id = _ficha.shop_id AND o.id <> _ficha.id AND o.anonimizada_em IS NULL
       AND private.brizu_cadastro_fone_nacional(o.phone) = private.brizu_cadastro_fone_nacional(v_novo)) THEN
    RETURN 'da_gestao';
  END IF;
  RETURN 'pode';
END;
$$;

-- ── 4. abrir ──────────────────────────────────────────────────────────────────
-- Só o que foi marcado, com o valor de hoje e o pedido. Nunca a ficha. Abrir fica registrado.
CREATE FUNCTION public.lgpd_plataforma_abrir_correcao(_ator_id uuid, _pedido_id uuid)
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
  IF v_ficha.id IS NULL OR v_pedido.status <> 'aberto' OR v_pedido.tipo <> 'correcao' THEN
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
    'falta_conferir', v_pedido.origem = 'telefone' AND v_pedido.conferencia IS NULL,
    'gestao_mudou_depois', private.lgpd_gestao_mudou_depois(v_pedido.shop_id, v_pedido.criado_em),
    'avisada_que_segue_aberto', v_pedido.aviso IS NOT DISTINCT FROM 'aberto',
    'campos', (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                        'campo', x.campo, 'situacao', s.situacao,
                        -- o que a plataforma não pode tratar, ela nem vê
                        'hoje', CASE WHEN s.situacao IN ('pode', 'sem_valor') THEN x.hoje END,
                        'pedido', CASE WHEN s.situacao = 'pode' THEN v_pedido.valores->>x.campo END) ORDER BY x.ordem)
                 FROM (VALUES (1, 'nome', v_ficha.name), (2, 'telefone', v_ficha.phone), (3, 'email', v_ficha.email),
                              (4, 'aniversario', v_ficha.birthday::text), (5, 'outro', NULL)) AS x (ordem, campo, hoje)
                CROSS JOIN LATERAL (SELECT private.lgpd_situacao_do_campo(v_pedido, v_ficha, x.campo) AS situacao) AS s
                WHERE x.campo = ANY (v_pedido.campos)));
END;
$$;

-- ── 5. corrigir um campo, ou deixar aberto ────────────────────────────────────
-- _campo nulo: a plataforma não tem o que fazer agora; a pessoa é avisada de que o pedido segue aberto e a resposta traz o
-- contato do estabelecimento.
CREATE FUNCTION public.lgpd_plataforma_corrigir(_ator_id uuid, _pedido_id uuid, _campo text DEFAULT NULL,
                                                _conferencia text DEFAULT NULL, _justificativa text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_loja uuid;
  v_ficha_id uuid;
  v_contas uuid[];
  v_pedido public.lgpd_pedidos_titular;
  v_ficha public.clients;
  v_depois boolean;
  v_justificativa text := NULLIF(pg_catalog.btrim(_justificativa), '');
  v_corrigidos text[];
  v_fechou boolean;
BEGIN
  SELECT p.shop_id, p.client_id INTO v_loja, v_ficha_id FROM public.lgpd_pedidos_titular AS p WHERE p.id = _pedido_id;

  -- as mesmas travas, na mesma ordem, de lgpd_plataforma_atender
  v_contas := ARRAY(SELECT x.conta FROM (
      SELECT g.conta FROM private.lgpd_contas_da_gestao(v_loja) AS g (conta)
       UNION SELECT _ator_id
       UNION SELECT c.auth_user_id FROM public.clients AS c WHERE c.id = v_ficha_id
       UNION SELECT c.user_id FROM public.clients AS c WHERE c.id = v_ficha_id) AS x
     WHERE x.conta IS NOT NULL ORDER BY x.conta);
  PERFORM 1 FROM auth.users AS u WHERE u.id = ANY (v_contas) ORDER BY u.id FOR SHARE;
  IF _ator_id IS NULL OR NOT COALESCE(public.has_role(_ator_id, 'super_admin'::public.app_role), false) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'so_super_admin';
  END IF;
  PERFORM 1 FROM public.shops AS s WHERE s.id = v_loja FOR UPDATE;
  PERFORM 1 FROM public.shop_members AS m WHERE m.shop_id = v_loja ORDER BY m.user_id FOR SHARE;
  -- a trava da conciliação vem antes da ficha, como em private.brizu_trocar_telefone_da_ficha
  IF _campo = 'telefone' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('brizu-conciliacao:' || v_loja::text, 0));
  END IF;
  SELECT c.* INTO v_ficha FROM public.clients AS c WHERE c.id = v_ficha_id AND c.shop_id = v_loja FOR UPDATE;
  SELECT p.* INTO v_pedido FROM public.lgpd_pedidos_titular AS p WHERE p.id = _pedido_id FOR UPDATE;

  -- releitura com as travas
  IF v_pedido.id IS NULL OR v_pedido.status <> 'aberto' OR v_pedido.tipo <> 'correcao' OR v_ficha.id IS NULL
     OR v_ficha.anonimizada_em IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('situacao', 'ja_respondido');
  END IF;
  IF v_pedido.shop_id IS DISTINCT FROM v_loja OR v_pedido.client_id IS DISTINCT FROM v_ficha_id
     OR EXISTS (SELECT 1 FROM private.lgpd_contas_da_gestao(v_loja) AS g (conta) WHERE NOT g.conta = ANY (v_contas)) THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'tente_de_novo';
  END IF;
  IF NOT private.lgpd_gestao_ausente(v_loja, v_pedido.prazo_em) THEN
    RETURN pg_catalog.jsonb_build_object('situacao', 'gestao_com_acesso');
  END IF;

  IF _campo IS NULL THEN
    IF v_pedido.aviso IS DISTINCT FROM 'aberto' THEN
      UPDATE public.lgpd_pedidos_titular SET aviso = 'aberto', aviso_situacao = 'pendente' WHERE id = _pedido_id;
      INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
      VALUES ('lgpd.pedido.deixado_aberto', _ator_id, v_pedido.user_id, v_loja,
              pg_catalog.jsonb_build_object('pedido_id', _pedido_id, 'motivo', 'sem_gestao_com_acesso'));
    END IF;
    -- cada vez que a plataforma vê o telefone do estabelecimento fica registrada; o número não vai para o registro
    INSERT INTO public.platform_audit_log (action, actor_id, target_shop_id, metadata)
    VALUES ('lgpd.pedido.contato_do_estabelecimento_visto', _ator_id, v_loja,
            pg_catalog.jsonb_build_object('pedido_id', _pedido_id));
    RETURN pg_catalog.jsonb_build_object('situacao', 'aberto', 'contato', (
      SELECT pg_catalog.jsonb_build_object('nome', s.name, 'whatsapp', s.whatsapp, 'telefone', s.phone)
        FROM public.shops AS s WHERE s.id = v_loja));
  END IF;

  IF NOT _campo = ANY (v_pedido.campos)
     OR private.lgpd_situacao_do_campo(v_pedido, v_ficha, _campo) <> 'pode' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'campo_nao_pode';
  END IF;
  v_depois := private.lgpd_gestao_mudou_depois(v_loja, v_pedido.criado_em);
  IF v_depois AND (v_justificativa IS NULL OR pg_catalog.char_length(v_justificativa) NOT BETWEEN 10 AND 500) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'justificativa_obrigatoria';
  END IF;
  -- pedido da página que ninguém conferiu: a plataforma só confere pelo documento
  IF _conferencia IS DISTINCT FROM (CASE WHEN v_pedido.origem = 'telefone' AND v_pedido.conferencia IS NULL THEN 'documento' END) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'conferencia_invalida';
  END IF;

  v_corrigidos := COALESCE(v_pedido.corrigidos, '{}') || _campo;
  v_fechou := v_pedido.campos <@ v_corrigidos;
  -- o pedido primeiro: telefone novo pode ligar a ficha a uma conta, e o gatilho encerraria um pedido ainda aberto
  UPDATE public.lgpd_pedidos_titular AS p
     SET corrigidos = v_corrigidos,
         conferencia = COALESCE(_conferencia, p.conferencia),
         valores = NULLIF(p.valores - _campo, '{}'),
         status = CASE WHEN v_fechou THEN 'atendido' ELSE p.status END,
         respondido_em = CASE WHEN v_fechou THEN pg_catalog.now() END,
         respondido_por = CASE WHEN v_fechou THEN _ator_id END,
         pela_plataforma = v_fechou,
         plataforma_justificativa = CASE WHEN v_fechou AND v_depois THEN v_justificativa END,
         aviso = CASE WHEN v_fechou THEN 'corrigido' ELSE p.aviso END,
         aviso_situacao = CASE WHEN v_fechou THEN 'pendente' ELSE p.aviso_situacao END
   WHERE p.id = _pedido_id;
  IF _campo = 'telefone' THEN
    PERFORM private.brizu_trocar_telefone_da_ficha(v_ficha.id, v_loja, v_pedido.valores->>'telefone');
  ELSE
    UPDATE public.clients AS c
       SET name = CASE WHEN _campo = 'nome' THEN v_pedido.valores->>'nome' ELSE c.name END,
           email = CASE WHEN _campo = 'email' THEN NULL ELSE c.email END,
           birthday = CASE WHEN _campo = 'aniversario' THEN (v_pedido.valores->>'aniversario')::date ELSE c.birthday END
     WHERE c.id = v_ficha.id;
  END IF;
  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
  VALUES ('lgpd.pedido.corrigido_pela_plataforma', _ator_id, v_pedido.user_id, v_loja, pg_catalog.jsonb_build_object(
            'pedido_id', _pedido_id, 'mudou', _campo, 'conferencia', COALESCE(_conferencia, v_pedido.conferencia),
            'motivo', 'sem_gestao_com_acesso', 'gestao_mudou_depois', v_depois,
            'justificativa', CASE WHEN v_depois THEN v_justificativa END, 'atendido', v_fechou));
  RETURN pg_catalog.jsonb_build_object('situacao', CASE WHEN v_fechou THEN 'atendido' ELSE 'corrigido' END);
END;
$$;

-- ── 6. o aviso à pessoa ───────────────────────────────────────────────────────
-- Um por vez, das 9h às 21h no fuso do estabelecimento. Já sai marcado como 'falhou' e só a entrega o muda para 'enviado':
-- um envio interrompido não se repete, e a plataforma vê que não foi possível avisar.
CREATE FUNCTION public.lgpd_reservar_aviso_de_correcao()
RETURNS TABLE (id uuid, fone text, aviso text, campos text[], loja text, slug text)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  WITH proximo AS (
    SELECT p.id AS pedido, c.phone, s.name, s.slug
      FROM public.lgpd_pedidos_titular AS p
      JOIN public.shops AS s ON s.id = p.shop_id
      LEFT JOIN public.brizu_municipios AS m ON m.codigo_ibge = s.codigo_ibge
      LEFT JOIN public.clients AS c ON c.id = p.client_id AND c.anonimizada_em IS NULL
     WHERE p.aviso_situacao = 'pendente'
       AND private.lgpd_hora_de_avisar(COALESCE(s.fuso_escolhido, m.fuso, s.timezone), pg_catalog.now())
     ORDER BY p.criado_em, p.id
     LIMIT 1
       FOR UPDATE OF p SKIP LOCKED)
  UPDATE public.lgpd_pedidos_titular AS p
     SET aviso_situacao = 'falhou'
    FROM proximo AS x
   WHERE p.id = x.pedido
  RETURNING p.id, x.phone, p.aviso, p.corrigidos, x.name::text, x.slug::text;
END;
$$;

CREATE FUNCTION public.lgpd_aviso_de_correcao_entregue(_pedido_id uuid)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
  UPDATE public.lgpd_pedidos_titular SET aviso_situacao = 'enviado' WHERE id = _pedido_id AND aviso_situacao = 'falhou';
$$;

-- a plataforma vê os avisos que não saíram, de pedidos feitos nos últimos 45 dias: só o estabelecimento, o tipo de aviso e quando o pedido entrou
CREATE FUNCTION public.lgpd_avisos_de_correcao_sem_entrega(_ator_id uuid)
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
  RETURN (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                    'id', x.id, 'loja', x.loja_nome, 'pedido_em', x.criado_em, 'aviso', x.aviso) ORDER BY x.criado_em), '[]')
            FROM (SELECT p.id, p.loja_nome, p.criado_em, p.aviso FROM public.lgpd_pedidos_titular AS p
                   WHERE p.aviso_situacao = 'falhou' AND p.criado_em > pg_catalog.now() - interval '45 days'
                   ORDER BY p.criado_em DESC LIMIT 50) AS x);
END;
$$;

-- ── 7. permissões: só o servidor ──────────────────────────────────────────────
DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'private.lgpd_apagar_valores_pedidos()',
    'private.lgpd_situacao_do_campo(public.lgpd_pedidos_titular, public.clients, text)',
    'public.lgpd_anotar_valores_do_pedido(text, text, jsonb)', 'public.lgpd_plataforma_abrir_correcao(uuid, uuid)',
    'public.lgpd_plataforma_corrigir(uuid, uuid, text, text, text)', 'public.lgpd_reservar_aviso_de_correcao()',
    'public.lgpd_aviso_de_correcao_entregue(uuid)', 'public.lgpd_avisos_de_correcao_sem_entrega(uuid)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated, service_role', f);
  END LOOP;
END
$$;
GRANT EXECUTE ON FUNCTION public.lgpd_anotar_valores_do_pedido(text, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.lgpd_plataforma_abrir_correcao(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.lgpd_plataforma_corrigir(uuid, uuid, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.lgpd_reservar_aviso_de_correcao() TO service_role;
GRANT EXECUTE ON FUNCTION public.lgpd_aviso_de_correcao_entregue(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.lgpd_avisos_de_correcao_sem_entrega(uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
