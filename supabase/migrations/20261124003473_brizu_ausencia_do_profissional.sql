-- 3473 (item 1.213, F1): ausência do profissional.
--
--  1. "Não vou hoje": o dia de trabalho fecha na mesma transação, e a falta dos horários dele passa a ser recusada. Avisa o próprio
--     profissional ou, por ele, quem opera a agenda. A gestão desfaz num toque.
--  2. Folga (dia ou período): o profissional pede; dona, sócia, administração ou gerência aprova ou recusa. Pedido não fecha a
--     agenda. Com a chave profissional_folga ligada e o período vazio, ela já nasce aprovada. Ninguém aprova a própria, salvo dona
--     e sócia.
--  3. A ausência vale enquanto existir o bloqueio que ela criou: tirar o bloqueio na agenda é desfazer.
--  4. O lembrete não sai para horário de quem está ausente (rotina só do servidor).
-- O motivo só a gestão e a própria pessoa leem; o bloqueio na agenda diz apenas "Ausente".
-- Depois da 20261124003416 e da 20261124003464.
-- Desfazer: docs/deploy/rollback/20261124003473-desfaz-ausencia-do-profissional.sql
-- Prova: tests/sql/ausencia-do-profissional.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3473: trecho não encontrado uma vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

CREATE TABLE private.brizu_ausencias (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  professional_id uuid NOT NULL REFERENCES public.professionals (id) ON DELETE CASCADE,
  tipo text NOT NULL CHECK (tipo IN ('hoje', 'folga')),
  inicio timestamptz NOT NULL,
  fim timestamptz NOT NULL CHECK (fim > inicio),
  motivo text CHECK (char_length(motivo) <= 300),
  situacao text NOT NULL CHECK (situacao IN ('pedida', 'ativa', 'recusada', 'desfeita')),
  registrada_por uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  registrada_em timestamptz NOT NULL DEFAULT now(),
  decidida_por uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  decidida_em timestamptz,
  -- some o bloqueio, acaba a ausência
  bloqueio_id uuid REFERENCES public.barber_schedule_blocks (id) ON DELETE SET NULL
);
CREATE INDEX brizu_ausencias_agenda_idx ON private.brizu_ausencias (professional_id, inicio) WHERE situacao IN ('pedida', 'ativa');
CREATE INDEX brizu_ausencias_loja_idx ON private.brizu_ausencias (shop_id, fim) WHERE situacao IN ('pedida', 'ativa');
CREATE INDEX brizu_ausencias_bloqueio_idx ON private.brizu_ausencias (bloqueio_id) WHERE bloqueio_id IS NOT NULL;
COMMENT ON TABLE private.brizu_ausencias IS
  'Ausência e folga do profissional (20261124003473). Ativa só enquanto o bloqueio existe. O motivo é da gestão e da própria pessoa.';
ALTER TABLE private.brizu_ausencias ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.brizu_ausencias FROM PUBLIC, anon, authenticated, service_role;

-- o horário é de quem está ausente? Verdadeiro ou falso, nunca vazio
CREATE FUNCTION private.brizu_de_ausente(_appointment_id uuid) RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.appointments AS a
      JOIN private.brizu_ausencias AS u
        ON u.professional_id = a.professional_id AND u.situacao = 'ativa' AND u.bloqueio_id IS NOT NULL
       AND a.starts_at >= u.inicio AND a.starts_at < u.fim
     WHERE a.id = _appointment_id)
$$;
REVOKE ALL ON FUNCTION private.brizu_de_ausente(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- quem é quem diante da agenda deste profissional: 'gestao', 'recepcao', 'propria' ou vazio. A ficha inativa e a de outro
-- estabelecimento não valem
CREATE FUNCTION private.brizu_quem_na_ausencia(_professional_id uuid) RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT CASE
    WHEN auth.uid() IS NULL THEN NULL
    WHEN public.is_shop_manager(p.shop_id, auth.uid()) THEN 'gestao'
    WHEN public.brizu_operador_da_agenda(p.shop_id, auth.uid()) THEN 'recepcao'
    WHEN public.owns_professional_record(p.id) THEN 'propria'
  END
    FROM public.professionals AS p WHERE p.id = _professional_id AND p.active
$$;
REVOKE ALL ON FUNCTION private.brizu_quem_na_ausencia(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- fecha o período na agenda e devolve o id do bloqueio. Quem chama já tem a trava do profissional
CREATE FUNCTION private.brizu_fechar_por_ausencia(_shop_id uuid, _professional_id uuid, _inicio timestamptz, _fim timestamptz)
RETURNS uuid
LANGUAGE sql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  INSERT INTO public.barber_schedule_blocks (shop_id, professional_id, starts_at, ends_at, title)
  VALUES (_shop_id, _professional_id, _inicio, _fim, 'Ausente')
  RETURNING id
$$;
REVOKE ALL ON FUNCTION private.brizu_fechar_por_ausencia(uuid, uuid, timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;

-- quantos horários em aberto estão no período
CREATE FUNCTION private.brizu_marcados_na_ausencia(_professional_id uuid, _inicio timestamptz, _fim timestamptz) RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT count(*)::integer FROM public.appointments AS a
   WHERE a.professional_id = _professional_id AND a.status IN ('pending', 'confirmed')
     AND a.ends_at > now() AND a.ends_at > _inicio AND a.starts_at < _fim
$$;
REVOKE ALL ON FUNCTION private.brizu_marcados_na_ausencia(uuid, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.brizu_nao_vou_hoje(_professional_id uuid, _motivo text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_quem text := private.brizu_quem_na_ausencia(_professional_id);
  v_motivo text := nullif(btrim(coalesce(_motivo, '')), '');
  v_loja uuid;
  v_agora timestamptz;
  v_hoje date;
  v_inicio timestamptz;
  v_fim timestamptz;
  v_bloqueio uuid;
  v_id uuid;
BEGIN
  IF v_quem IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_PERMISSAO');
  END IF;
  SELECT p.shop_id INTO v_loja FROM public.professionals AS p WHERE p.id = _professional_id;
  -- resolve o que já está marcado: vale com o plano vencido, como o mover e o cancelar
  IF private.brizu_pode_encerrar(v_loja) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SOMENTE_LEITURA');
  END IF;
  IF char_length(v_motivo) > 300 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'TEXTO');
  END IF;

  PERFORM private.trava_profissional(_professional_id);
  v_quem := private.brizu_quem_na_ausencia(_professional_id);
  IF v_quem IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_PERMISSAO');
  END IF;

  v_agora := date_trunc('minute', clock_timestamp());
  SELECT (v_agora AT TIME ZONE s.timezone)::date, (v_agora AT TIME ZONE s.timezone)::date::timestamp AT TIME ZONE s.timezone
    INTO v_hoje, v_inicio
    FROM public.shops AS s WHERE s.id = v_loja;
  -- o fim do dia de trabalho: o fechamento (que pode passar da meia-noite) ou, sem expediente hoje, a meia-noite
  SELECT greatest(max(j.fim), (SELECT (v_hoje + 1)::timestamp AT TIME ZONE s.timezone FROM public.shops AS s WHERE s.id = v_loja))
    INTO v_fim FROM private.brizu_janelas_do_dia(v_loja, v_hoje) AS j;
  -- quem já concluiu um atendimento hoje estava lá: a ausência começa agora, e a falta de um cliente de antes continua podendo
  -- ser marcada. Sem nenhum, a pessoa não veio, e vale o dia inteiro
  IF EXISTS (SELECT 1 FROM public.appointments AS a
              WHERE a.professional_id = _professional_id AND a.status = 'completed'
                AND a.starts_at >= v_inicio AND a.starts_at < v_agora) THEN
    v_inicio := v_agora;
  END IF;

  SELECT u.id INTO v_id FROM private.brizu_ausencias AS u
   WHERE u.professional_id = _professional_id AND u.situacao = 'ativa' AND u.bloqueio_id IS NOT NULL
     AND u.inicio <= v_agora AND u.fim >= v_fim
   LIMIT 1;
  IF v_id IS NOT NULL THEN
    RETURN jsonb_build_object('ok', true, 'idempotente', true, 'id', v_id,
      'marcados', private.brizu_marcados_na_ausencia(_professional_id, v_inicio, v_fim));
  END IF;

  v_bloqueio := private.brizu_fechar_por_ausencia(v_loja, _professional_id, v_agora, v_fim);
  INSERT INTO private.brizu_ausencias (shop_id, professional_id, tipo, inicio, fim, motivo, situacao, registrada_por, bloqueio_id)
  VALUES (v_loja, _professional_id, 'hoje', v_inicio, v_fim, v_motivo, 'ativa', auth.uid(), v_bloqueio)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('ok', true, 'idempotente', false, 'id', v_id,
    'marcados', private.brizu_marcados_na_ausencia(_professional_id, v_inicio, v_fim));
END;
$$;
COMMENT ON FUNCTION public.brizu_nao_vou_hoje(uuid, text) IS
  'Fecha o dia de quem não vem. O próprio profissional ou quem opera a agenda. Códigos: SEM_PERMISSAO, SOMENTE_LEITURA, TEXTO.';

CREATE FUNCTION public.brizu_pedir_folga(_professional_id uuid, _inicio timestamptz, _fim timestamptz, _motivo text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_quem text := private.brizu_quem_na_ausencia(_professional_id);
  v_motivo text := nullif(btrim(coalesce(_motivo, '')), '');
  v_propria boolean := public.owns_professional_record(_professional_id) IS TRUE;
  v_loja uuid;
  v_chave boolean;
  v_direto boolean;
  v_bloqueio uuid;
  v_id uuid;
BEGIN
  -- folga é pedida pela própria pessoa ou lançada pela gestão. A recepção só registra a ausência de hoje
  IF v_quem IS NULL OR NOT (v_quem = 'gestao' OR v_propria) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_PERMISSAO');
  END IF;
  SELECT p.shop_id INTO v_loja FROM public.professionals AS p WHERE p.id = _professional_id;
  IF NOT private.brizu_loja_aceita_escrita(v_loja) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SOMENTE_LEITURA');
  END IF;
  IF char_length(v_motivo) > 300 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'TEXTO');
  END IF;
  IF _inicio IS NULL OR _fim IS NULL OR _fim <= _inicio OR _fim <= now() OR _fim - _inicio > interval '8785 hours' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PERIODO');
  END IF;

  PERFORM private.trava_profissional(_professional_id);
  v_quem := private.brizu_quem_na_ausencia(_professional_id);
  v_propria := public.owns_professional_record(_professional_id) IS TRUE;
  IF v_quem IS NULL OR NOT (v_quem = 'gestao' OR v_propria) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SEM_PERMISSAO');
  END IF;
  IF EXISTS (
    SELECT 1 FROM private.brizu_ausencias AS u
     WHERE u.professional_id = _professional_id AND u.inicio < _fim AND u.fim > _inicio
       AND (u.situacao = 'pedida' OR (u.situacao = 'ativa' AND u.bloqueio_id IS NOT NULL))) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'JA_EXISTE');
  END IF;
  IF (SELECT count(*) FROM private.brizu_ausencias AS u
       WHERE u.professional_id = _professional_id AND u.situacao = 'pedida' AND u.fim > now()) >= 20 THEN
    RETURN jsonb_build_object('ok', false, 'code', 'LIMITE');
  END IF;

  SELECT s.profissional_folga INTO v_chave FROM public.shops AS s WHERE s.id = v_loja;
  -- sozinho só em período vazio: com horário ou pagamento em andamento, vira pedido
  v_direto := v_chave IS TRUE AND v_propria
    AND private.brizu_marcados_na_ausencia(_professional_id, _inicio, _fim) = 0
    AND NOT EXISTS (
      SELECT 1 FROM public.appointment_holds AS h
       WHERE h.professional_id = _professional_id AND h.expires_at > clock_timestamp()
         AND h.ends_at > _inicio AND h.starts_at < _fim);
  IF v_direto THEN
    v_bloqueio := private.brizu_fechar_por_ausencia(v_loja, _professional_id, _inicio, _fim);
  END IF;
  INSERT INTO private.brizu_ausencias (shop_id, professional_id, tipo, inicio, fim, motivo, situacao, registrada_por, bloqueio_id)
  VALUES (v_loja, _professional_id, 'folga', _inicio, _fim, v_motivo, CASE WHEN v_direto THEN 'ativa' ELSE 'pedida' END,
          auth.uid(), v_bloqueio)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('ok', true, 'id', v_id, 'aprovada', v_direto,
    'marcados', private.brizu_marcados_na_ausencia(_professional_id, _inicio, _fim));
END;
$$;
COMMENT ON FUNCTION public.brizu_pedir_folga(uuid, timestamptz, timestamptz, text) IS
  'Folga da própria pessoa, ou lançada pela gestão. Aprovada na hora só com a chave ligada e o período vazio. Códigos: SEM_PERMISSAO, SOMENTE_LEITURA, TEXTO, PERIODO, JA_EXISTE, LIMITE.';

CREATE FUNCTION public.brizu_decidir_folga(_ausencia_id uuid, _aprovar boolean) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  u private.brizu_ausencias%ROWTYPE;
  v_bloqueio uuid;
BEGIN
  SELECT * INTO u FROM private.brizu_ausencias WHERE id = _ausencia_id;
  -- o que não existe, o de outro estabelecimento e quem não é da gestão respondem igual
  IF NOT FOUND OR auth.uid() IS NULL OR public.is_shop_manager(u.shop_id, auth.uid()) IS NOT TRUE OR _aprovar IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF public.owns_professional_record(u.professional_id) IS TRUE AND public.brizu_dona_da_loja(u.shop_id, auth.uid()) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'A_PROPRIA');
  END IF;
  IF NOT private.brizu_loja_aceita_escrita(u.shop_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SOMENTE_LEITURA');
  END IF;

  PERFORM private.trava_profissional(u.professional_id);
  SELECT * INTO u FROM private.brizu_ausencias WHERE id = _ausencia_id FOR UPDATE;
  IF NOT FOUND OR public.is_shop_manager(u.shop_id, auth.uid()) IS NOT TRUE
     OR (public.owns_professional_record(u.professional_id) IS TRUE
         AND public.brizu_dona_da_loja(u.shop_id, auth.uid()) IS NOT TRUE) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF u.situacao <> 'pedida' THEN
    RETURN jsonb_build_object('ok', false, 'code', 'JA_DECIDIDA');
  END IF;
  IF u.fim <= now() THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PERIODO');
  END IF;
  IF _aprovar THEN
    v_bloqueio := private.brizu_fechar_por_ausencia(u.shop_id, u.professional_id, u.inicio, u.fim);
  END IF;
  UPDATE private.brizu_ausencias
     SET situacao = CASE WHEN _aprovar THEN 'ativa' ELSE 'recusada' END,
         decidida_por = auth.uid(), decidida_em = now(), bloqueio_id = v_bloqueio
   WHERE id = _ausencia_id;
  RETURN jsonb_build_object('ok', true, 'marcados', private.brizu_marcados_na_ausencia(u.professional_id, u.inicio, u.fim));
END;
$$;
COMMENT ON FUNCTION public.brizu_decidir_folga(uuid, boolean) IS
  'Dona, sócia, administração ou gerência aprova ou recusa. A própria, só dona e sócia. Códigos: NAO_ENCONTRADO, A_PROPRIA, SOMENTE_LEITURA, JA_DECIDIDA, PERIODO.';

CREATE FUNCTION public.brizu_desfazer_ausencia(_ausencia_id uuid) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  u private.brizu_ausencias%ROWTYPE;
  v_gestao boolean;
BEGIN
  SELECT * INTO u FROM private.brizu_ausencias WHERE id = _ausencia_id;
  IF NOT FOUND OR auth.uid() IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  v_gestao := public.is_shop_manager(u.shop_id, auth.uid()) IS TRUE;
  -- a pessoa retira o PEDIDO dela; o que já fechou a agenda, só a gestão reabre
  IF NOT (v_gestao OR (u.situacao = 'pedida' AND public.owns_professional_record(u.professional_id) IS TRUE)) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF private.brizu_pode_encerrar(u.shop_id) IS NOT TRUE THEN
    RETURN jsonb_build_object('ok', false, 'code', 'SOMENTE_LEITURA');
  END IF;
  PERFORM private.trava_profissional(u.professional_id);
  SELECT * INTO u FROM private.brizu_ausencias WHERE id = _ausencia_id FOR UPDATE;
  v_gestao := public.is_shop_manager(u.shop_id, auth.uid()) IS TRUE;
  IF NOT (v_gestao OR public.owns_professional_record(u.professional_id) IS TRUE) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF u.situacao NOT IN ('pedida', 'ativa') OR (u.situacao = 'ativa' AND NOT v_gestao) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'JA_DECIDIDA');
  END IF;
  UPDATE private.brizu_ausencias SET situacao = 'desfeita', decidida_por = auth.uid(), decidida_em = now()
   WHERE id = _ausencia_id;
  DELETE FROM public.barber_schedule_blocks WHERE id = u.bloqueio_id;
  RETURN jsonb_build_object('ok', true);
END;
$$;
COMMENT ON FUNCTION public.brizu_desfazer_ausencia(uuid) IS
  'A gestão reabre a agenda; a própria pessoa retira um pedido ainda sem resposta. Códigos: NAO_ENCONTRADO, SOMENTE_LEITURA, JA_DECIDIDA.';

-- o que ainda vale: quem opera a agenda vê o estabelecimento inteiro; o profissional, o dele. O motivo, só a gestão e o próprio
CREATE FUNCTION public.brizu_ausencias_do_estabelecimento(_shop_id uuid) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'id', u.id, 'profissional_id', u.professional_id, 'profissional', p.name, 'tipo', u.tipo, 'situacao', u.situacao,
           'inicio', u.inicio, 'fim', u.fim,
           'motivo', CASE WHEN q.quem = 'gestao' OR public.owns_professional_record(u.professional_id) THEN u.motivo END,
           'minha', public.owns_professional_record(u.professional_id) IS TRUE,
           'decide', q.quem = 'gestao',
           'marcados', private.brizu_marcados_na_ausencia(u.professional_id, u.inicio, u.fim))
           ORDER BY u.inicio, u.registrada_em), '[]'::jsonb)
    FROM private.brizu_ausencias AS u
    JOIN public.professionals AS p ON p.id = u.professional_id
   CROSS JOIN LATERAL (SELECT private.brizu_quem_na_ausencia(u.professional_id) AS quem) AS q
   WHERE u.shop_id = _shop_id AND u.fim > now() AND q.quem IS NOT NULL
     AND (u.situacao = 'pedida' OR (u.situacao = 'ativa' AND u.bloqueio_id IS NOT NULL))
$$;
COMMENT ON FUNCTION public.brizu_ausencias_do_estabelecimento(uuid) IS
  'Ausências e pedidos que ainda valem, com quantos horários estão em cada um. Para quem não pode ver, lista vazia.';

-- só o servidor: destes atendimentos, os de quem está ausente (o lembrete não sai)
CREATE FUNCTION public.brizu_horarios_de_ausentes(_ids uuid[]) RETURNS uuid[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$ SELECT coalesce(array_agg(i), '{}') FROM unnest(_ids) AS i WHERE private.brizu_de_ausente(i) $$;

-- só o servidor: o que o aviso à equipe precisa, sem o motivo
CREATE FUNCTION public.brizu_ausencia_para_avisar(_ausencia_id uuid) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT jsonb_build_object('shop_id', u.shop_id, 'dono', s.owner_id, 'fuso', s.timezone, 'profissional', p.name,
           'tipo', u.tipo, 'situacao', u.situacao, 'inicio', u.inicio, 'fim', u.fim,
           'marcados', private.brizu_marcados_na_ausencia(u.professional_id, u.inicio, u.fim))
    FROM private.brizu_ausencias AS u
    JOIN public.professionals AS p ON p.id = u.professional_id
    JOIN public.shops AS s ON s.id = u.shop_id
   WHERE u.id = _ausencia_id AND u.situacao IN ('pedida', 'ativa')
$$;
REVOKE ALL ON FUNCTION public.brizu_ausencia_para_avisar(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_ausencia_para_avisar(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.brizu_nao_vou_hoje(uuid, text), public.brizu_pedir_folga(uuid, timestamptz, timestamptz, text),
  public.brizu_decidir_folga(uuid, boolean), public.brizu_desfazer_ausencia(uuid), public.brizu_ausencias_do_estabelecimento(uuid),
  public.brizu_horarios_de_ausentes(uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_nao_vou_hoje(uuid, text), public.brizu_pedir_folga(uuid, timestamptz, timestamptz, text),
  public.brizu_decidir_folga(uuid, boolean), public.brizu_desfazer_ausencia(uuid), public.brizu_ausencias_do_estabelecimento(uuid)
  TO authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_horarios_de_ausentes(uuid[]) TO service_role;

-- quem não vem não vira falta do cliente
SELECT pg_temp.trocar('public.brizu_mudar_status_atendimento(uuid,text)',
  $de$  _idempotente := _atual::text = _status;
$de$,
  $para$  IF _status = 'no_show' AND private.brizu_de_ausente(_appointment_id) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PROFISSIONAL_AUSENTE', 'status', _atual::text);
  END IF;
  _idempotente := _atual::text = _status;
$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;

NOTIFY pgrst, 'reload schema';
