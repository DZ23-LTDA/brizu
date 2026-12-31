-- Indicação de um estabelecimento para outro (1.234). A dona ou a sócia compartilha o código do estabelecimento; a dona
-- nova o informa ao criar o dela, e fica registrado quem indicou.
--
-- Não confundir com public.indicacoes_de_salao (20261124002190): lá é o visitante que sugere um salão que falta.
--
--   * um estabelecimento tem no máximo um indicador: o indicado é a chave, e a segunda tentativa não troca nada;
--   * vale até 7 dias depois de o estabelecimento ter dona, e só de um mais antigo para um mais novo;
--   * autoindicação é recusada: mesma dona ou sócia, alguém da equipe de quem indica, ou mesmo e-mail ou telefone confirmado;
--   * a recusa tem uma resposta só. O motivo fica para a plataforma: dito à pessoa, confirmaria o contato de outra;
--   * quem indicou vê o nome e a data; se o indicado assinou, só a plataforma vê;
--   * a recompensa nasce DESLIGADA e sem valor. Ligar ainda não credita nada: a regra do crédito é decisão da dona.
-- Dados: só estabelecimentos. Nenhuma pessoa, e-mail ou telefone é guardado aqui.
-- A sessão de suporte não usa nada disto. Rollback: docs/deploy/rollback/20261124003760-desfaz-indicacao-entre-estabelecimentos.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '60s';

CREATE TABLE private.brizu_codigos_de_indicacao (
  estabelecimento uuid PRIMARY KEY REFERENCES public.shops (id) ON DELETE CASCADE,
  codigo text NOT NULL UNIQUE CHECK (codigo ~ '^[B-DF-HJ-NP-TV-XZ]{8}$'),
  criado_em timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE private.brizu_codigos_de_indicacao IS
  'O código que cada estabelecimento compartilha para indicar outro. Criado no primeiro uso.';

CREATE TABLE private.brizu_indicacoes_entre_estabelecimentos (
  indicado uuid PRIMARY KEY REFERENCES public.shops (id) ON DELETE CASCADE,
  indicador uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  criada_em timestamptz NOT NULL DEFAULT now(),
  CHECK (indicado <> indicador)
);
CREATE INDEX brizu_indicacoes_por_indicador
  ON private.brizu_indicacoes_entre_estabelecimentos (indicador, criada_em DESC);
COMMENT ON TABLE private.brizu_indicacoes_entre_estabelecimentos IS
  'Quem indicou quem. Um indicador por estabelecimento. Excluir qualquer um dos dois apaga a linha.';

CREATE TABLE private.brizu_indicacoes_recusadas (
  indicado uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  indicador uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  motivo text NOT NULL CHECK (motivo IN ('mesma_dona', 'mesma_equipe', 'mesmo_contato', 'mais_novo', 'suspenso')),
  recusada_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (indicado, indicador)
);
CREATE INDEX brizu_indicacoes_recusadas_por_indicador ON private.brizu_indicacoes_recusadas (indicador);
COMMENT ON TABLE private.brizu_indicacoes_recusadas IS
  'Indicação recusada e o motivo, que só a plataforma vê. A linha guarda a última tentativa do par.';

CREATE TABLE private.brizu_indicacao_config (
  unica boolean PRIMARY KEY DEFAULT true CHECK (unica),
  recompensa_ligada boolean NOT NULL DEFAULT false,
  recompensa_cents integer CHECK (recompensa_cents > 0),
  CHECK (NOT recompensa_ligada OR recompensa_cents IS NOT NULL)
);
COMMENT ON TABLE private.brizu_indicacao_config IS
  'Recompensa de quem indica. Desligada e sem valor até a dona decidir; ligar ainda não credita nada.';
INSERT INTO private.brizu_indicacao_config DEFAULT VALUES;

ALTER TABLE private.brizu_codigos_de_indicacao ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.brizu_indicacoes_entre_estabelecimentos ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.brizu_indicacoes_recusadas ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.brizu_indicacao_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.brizu_codigos_de_indicacao, private.brizu_indicacoes_entre_estabelecimentos,
  private.brizu_indicacoes_recusadas, private.brizu_indicacao_config FROM PUBLIC, anon, authenticated, service_role;

-- a dona ou a sócia (papel owner), na própria sessão. O suporte passa por dona nas outras réguas; aqui não
CREATE FUNCTION private.brizu_exige_dona_na_indicacao(_shop_id uuid) RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path TO ''
  AS $$
BEGIN
  IF auth.uid() IS NULL OR private.brizu_em_suporte() IS NOT FALSE
     OR public.brizu_dona_da_loja(_shop_id, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
END;
$$;

-- desde quando o estabelecimento tem dona: o do catálogo existe antes de alguém o reivindicar
CREATE FUNCTION private.brizu_tem_dona_desde(_shop_id uuid) RETURNS timestamptz
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path TO ''
  AS $$ SELECT coalesce(s.claimed_at, s.created_at) FROM public.shops AS s WHERE s.id = _shop_id $$;

CREATE FUNCTION private.brizu_donas_do_estabelecimento(_shop_id uuid) RETURNS SETOF uuid
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path TO ''
  AS $$
  SELECT s.owner_id FROM public.shops AS s WHERE s.id = _shop_id AND s.owner_id IS NOT NULL
  UNION
  SELECT m.user_id FROM public.shop_members AS m WHERE m.shop_id = _shop_id AND m.role = 'owner'
$$;

-- por que os dois são da mesma pessoa; nulo quando não são. Só contato confirmado conta
CREATE FUNCTION private.brizu_motivo_da_autoindicacao(_indicado uuid, _indicador uuid) RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path TO ''
  AS $$
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM private.brizu_donas_do_estabelecimento(_indicado) AS n (id)
                   JOIN private.brizu_donas_do_estabelecimento(_indicador) AS v (id) ON v.id = n.id) THEN 'mesma_dona'
    WHEN EXISTS (SELECT 1 FROM private.brizu_donas_do_estabelecimento(_indicado) AS n (id)
                  WHERE EXISTS (SELECT 1 FROM public.shop_members AS m WHERE m.shop_id = _indicador AND m.user_id = n.id)
                     OR EXISTS (SELECT 1 FROM public.professionals AS p WHERE p.shop_id = _indicador AND p.user_id = n.id))
      THEN 'mesma_equipe'
    WHEN EXISTS (SELECT 1
                   FROM private.brizu_donas_do_estabelecimento(_indicado) AS n (id)
                   JOIN auth.users AS nova ON nova.id = n.id
                  CROSS JOIN private.brizu_donas_do_estabelecimento(_indicador) AS v (id)
                   JOIN auth.users AS antiga ON antiga.id = v.id
                  WHERE (nova.email_confirmed_at IS NOT NULL AND antiga.email_confirmed_at IS NOT NULL
                         AND private.brizu_caixa_do_email(nova.email) = private.brizu_caixa_do_email(antiga.email))
                     OR (nova.phone_confirmed_at IS NOT NULL AND antiga.phone_confirmed_at IS NOT NULL
                         AND private.brizu_cadastro_fone_da_conta(nova.phone) = private.brizu_cadastro_fone_da_conta(antiga.phone)))
      THEN 'mesmo_contato'
  END
$$;

CREATE FUNCTION public.brizu_gerar_codigo_de_indicacao(_shop_id uuid) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
DECLARE
  -- só consoantes: não forma palavra, não se confunde ao ditar e, no endereço, não é lido como número
  c_letras constant text := 'BCDFGHJKLMNPQRSTVWXZ';
  v_codigo text;
  v_bytes bytea;
BEGIN
  PERFORM private.brizu_exige_dona_na_indicacao(_shop_id);
  LOOP
    SELECT c.codigo INTO v_codigo FROM private.brizu_codigos_de_indicacao AS c WHERE c.estabelecimento = _shop_id;
    IF FOUND THEN
      RETURN v_codigo;
    END IF;
    v_bytes := extensions.gen_random_bytes(8);
    SELECT pg_catalog.string_agg(pg_catalog.substr(c_letras, pg_catalog.get_byte(v_bytes, i) % 20 + 1, 1), '')
      INTO v_codigo FROM pg_catalog.generate_series(0, 7) AS i;
    -- código repetido ou outra aba na frente: não grava, e a volta lê ou sorteia de novo
    INSERT INTO private.brizu_codigos_de_indicacao (estabelecimento, codigo) VALUES (_shop_id, v_codigo)
    ON CONFLICT DO NOTHING;
  END LOOP;
END;
$$;
COMMENT ON FUNCTION public.brizu_gerar_codigo_de_indicacao(uuid) IS
  'O código que o estabelecimento compartilha para indicar outro, criado na primeira vez. Só a dona e a sócia.';

-- Respostas: registrada, ja_tem, fora_do_prazo, nao_aceito, limite. Não aborta: o contador de tentativas tem de ficar gravado
CREATE FUNCTION public.brizu_informar_indicacao(_shop_id uuid, _codigo text) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
DECLARE
  v_codigo constant text := pg_catalog.upper(pg_catalog.regexp_replace(coalesce(_codigo, ''), '[^A-Za-z]', '', 'g'));
  v_indicador uuid;
  v_gravado uuid;
  v_motivo text;
BEGIN
  PERFORM private.brizu_exige_dona_na_indicacao(_shop_id);
  IF NOT (SELECT l.allowed FROM public.rate_limit_check('indicacao-codigo:' || auth.uid()::text, 10, 3600) AS l) THEN
    RETURN 'limite';
  END IF;

  SELECT c.estabelecimento INTO v_indicador FROM private.brizu_codigos_de_indicacao AS c WHERE c.codigo = v_codigo;
  SELECT i.indicador INTO v_gravado FROM private.brizu_indicacoes_entre_estabelecimentos AS i WHERE i.indicado = _shop_id;
  IF v_gravado IS NOT NULL THEN
    RETURN CASE WHEN v_gravado = v_indicador THEN 'registrada' ELSE 'ja_tem' END;
  END IF;
  IF private.brizu_tem_dona_desde(_shop_id) < pg_catalog.now() - interval '7 days' THEN
    RETURN 'fora_do_prazo';
  END IF;
  IF v_indicador IS NULL OR v_indicador = _shop_id THEN
    RETURN 'nao_aceito';
  END IF;

  v_motivo := coalesce(
    private.brizu_motivo_da_autoindicacao(_shop_id, v_indicador),
    CASE WHEN private.brizu_tem_dona_desde(v_indicador) >= private.brizu_tem_dona_desde(_shop_id) THEN 'mais_novo' END,
    (SELECT 'suspenso' FROM public.shops AS s WHERE s.id = v_indicador AND s.suspensa_em IS NOT NULL));
  IF v_motivo IS NOT NULL THEN
    INSERT INTO private.brizu_indicacoes_recusadas (indicado, indicador, motivo) VALUES (_shop_id, v_indicador, v_motivo)
    ON CONFLICT (indicado, indicador) DO UPDATE SET motivo = excluded.motivo, recusada_em = excluded.recusada_em;
    RETURN 'nao_aceito';
  END IF;

  INSERT INTO private.brizu_indicacoes_entre_estabelecimentos (indicado, indicador) VALUES (_shop_id, v_indicador)
  ON CONFLICT (indicado) DO NOTHING;
  IF FOUND THEN
    RETURN 'registrada';
  END IF;
  -- dois envios juntos: o primeiro ficou
  SELECT i.indicador INTO v_gravado FROM private.brizu_indicacoes_entre_estabelecimentos AS i WHERE i.indicado = _shop_id;
  RETURN CASE WHEN v_gravado = v_indicador THEN 'registrada' ELSE 'ja_tem' END;
END;
$$;
COMMENT ON FUNCTION public.brizu_informar_indicacao(uuid, text) IS
  'A dona nova informa o código de quem indicou. A recusa não diz o motivo. 10 tentativas por hora, por conta.';

CREATE FUNCTION public.brizu_tirar_indicacao(_shop_id uuid) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path TO ''
  AS $$
BEGIN
  PERFORM private.brizu_exige_dona_na_indicacao(_shop_id);
  DELETE FROM private.brizu_indicacoes_entre_estabelecimentos AS i WHERE i.indicado = _shop_id;
  RETURN FOUND;
END;
$$;
COMMENT ON FUNCTION public.brizu_tirar_indicacao(uuid) IS
  'A dona ou a sócia do indicado tira a indicação: quem indicou deixa de ver o estabelecimento.';

CREATE FUNCTION public.brizu_indicacoes_do_estabelecimento(_shop_id uuid) RETURNS jsonb
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path TO ''
  AS $$
BEGIN
  PERFORM private.brizu_exige_dona_na_indicacao(_shop_id);
  RETURN pg_catalog.jsonb_build_object(
    'codigo', (SELECT c.codigo FROM private.brizu_codigos_de_indicacao AS c WHERE c.estabelecimento = _shop_id),
    'total', (SELECT pg_catalog.count(*) FROM private.brizu_indicacoes_entre_estabelecimentos AS i WHERE i.indicador = _shop_id),
    'indicados', (SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('nome', x.name, 'criada_em', x.criada_em)
                                                       ORDER BY x.criada_em DESC, x.id), '[]'::jsonb)
                    FROM (SELECT s.id, s.name, i.criada_em
                            FROM private.brizu_indicacoes_entre_estabelecimentos AS i
                            JOIN public.shops AS s ON s.id = i.indicado
                           WHERE i.indicador = _shop_id
                           ORDER BY i.criada_em DESC, s.id LIMIT 50) AS x),
    'indicado_por', (SELECT s.name FROM private.brizu_indicacoes_entre_estabelecimentos AS i
                       JOIN public.shops AS s ON s.id = i.indicador WHERE i.indicado = _shop_id),
    'pode_informar', private.brizu_tem_dona_desde(_shop_id) >= pg_catalog.now() - interval '7 days'
  );
END;
$$;
COMMENT ON FUNCTION public.brizu_indicacoes_do_estabelecimento(uuid) IS
  'Para a dona e a sócia: o código, os 50 últimos indicados (nome e data) e quem indicou. Não diz se o indicado assinou.';

-- 'conferir' é medido agora: o CNPJ chega depois da criação, e a equipe muda
CREATE FUNCTION public.brizu_plataforma_indicacoes(_ator uuid)
RETURNS TABLE(indicado text, indicador text, criada_em timestamptz, situacao text, motivo text, assinou boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path TO ''
  AS $$
BEGIN
  IF _ator IS NULL OR NOT coalesce(public.has_role(_ator, 'super_admin'::public.app_role), false) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'so_super_admin';
  END IF;
  RETURN QUERY
    SELECT novo.name, antigo.name, x.em, CASE WHEN x.recusa IS NOT NULL THEN 'recusada' WHEN c.motivo IS NOT NULL THEN 'conferir' ELSE 'registrada' END,
           coalesce(x.recusa, c.motivo),
           -- plano pago e valendo, com a carência de quem atrasou; concessão da plataforma não é assinatura
           coalesce(novo.plan <> 'free' AND novo.plan_origem IN ('stripe', 'woovi') AND novo.plan_status IN ('active', 'past_due')
                    AND (SELECT p.access FROM private.brizu_plano_acesso(novo.id) AS p) IN ('FULL', 'GRACE'), false)
      FROM (SELECT u.* FROM (
              SELECT i.indicado AS a, i.indicador AS b, i.criada_em AS em, NULL::text AS recusa
                FROM private.brizu_indicacoes_entre_estabelecimentos AS i
              UNION ALL
              SELECT r.indicado, r.indicador, r.recusada_em, r.motivo FROM private.brizu_indicacoes_recusadas AS r) AS u
             ORDER BY u.em DESC, u.a, u.b LIMIT 200) AS x
      JOIN public.shops AS novo ON novo.id = x.a
      JOIN public.shops AS antigo ON antigo.id = x.b
     CROSS JOIN LATERAL (SELECT CASE WHEN x.recusa IS NULL THEN coalesce(
              private.brizu_motivo_da_autoindicacao(x.a, x.b),
              CASE WHEN private.brizu_documento_do_responsavel(novo.cnpj) = private.brizu_documento_do_responsavel(antigo.cnpj)
                   THEN 'mesmo_documento' END) END AS motivo) AS c
     ORDER BY x.em DESC, x.a, x.b;
END;
$$;
COMMENT ON FUNCTION public.brizu_plataforma_indicacoes(uuid) IS
  'Só o servidor, para o super admin: as 200 últimas indicações e recusas, com o motivo e se o indicado assinou.';

REVOKE ALL ON FUNCTION private.brizu_exige_dona_na_indicacao(uuid), private.brizu_tem_dona_desde(uuid),
  private.brizu_donas_do_estabelecimento(uuid), private.brizu_motivo_da_autoindicacao(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_gerar_codigo_de_indicacao(uuid), public.brizu_informar_indicacao(uuid, text),
  public.brizu_tirar_indicacao(uuid), public.brizu_indicacoes_do_estabelecimento(uuid), public.brizu_plataforma_indicacoes(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_gerar_codigo_de_indicacao(uuid), public.brizu_informar_indicacao(uuid, text),
  public.brizu_tirar_indicacao(uuid), public.brizu_indicacoes_do_estabelecimento(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_plataforma_indicacoes(uuid) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
