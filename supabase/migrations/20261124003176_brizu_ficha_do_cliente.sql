-- =============================================================================
-- BRIZU — FICHA DO CLIENTE POR RAMO (lote de banco A: ler e gravar a ficha por papel)
--
-- Por quê: a ficha de saúde (aesthetic_anamnesis, imutável) não tinha porta de uso:
-- as tabelas ficaram sem grant para `authenticated` (fatia 0, 20261124003142) e nenhuma
-- RPC lia ou gravava. Aqui nascem as portas, com a regra de papel DENTRO do banco
-- (dado de saúde, LGPD art. 11: só quem precisa vê):
--
--   dona, admin, gerente ........ leem e gravam a ficha;
--   recepção .................... não lê o conteúdo: recebe só "tem_alerta" (sim/não).
--                                 A dona pode liberar a leitura (não a escrita) à recepção
--                                 por loja (ficha_config_loja.recepcao_le, padrão: não);
--   profissional ................ lê e grava só dos clientes com atendimento com ele
--                                 (passado, ou nos próximos 7 dias; atendimento cancelado
--                                 não conta). Sai da loja = perde na hora (regra calculada);
--   super_admin da plataforma ... não lê (is_shop_manager já não o inclui);
--   cliente ..................... pelo celular, no lote do pré-atendimento (não é este).
--
-- Todo acesso que mostra ou grava conteúdo deixa uma linha em ficha_acessos (quem, quando,
-- qual ficha, qual papel): prova contra curiosidade interna (art. 37).
--
-- O formulário é de blocos fixos (src/lib/loja/ficha-blocos.ts). O banco repete a lista
-- de campos em private.brizu_ficha_campos() e o mapa ramo→bloco em
-- private.brizu_ficha_blocos_por_ramo(), e valida o que entra; os alertas (alergia,
-- gestante, diabetes...) são calculados AQUI, na leitura, a partir dos campos (nunca
-- informados por quem chama nem gravados: valem também para linha antiga; ficha de
-- antes do formulário e com conteúdo conta como alerta). tests/unit/ficha-blocos.test.ts confere que as duas listas são iguais.
--
-- Escopo deste lote: ficha de saúde (banco A) e registro do atendimento com retorno recomendado (banco B).
-- Termos, observação ao agendar, o caminho do cliente e as fotos vêm nos lotes seguintes.
-- O registro de acesso (ficha_acessos) serve também à ficha BÁSICA (sessão da equipe): outra RPC grava nele
-- com acao 'ler_basica' ou 'gravar_basica'.
-- Desfazer: docs/deploy/rollback/20261124003176-desfaz-ficha-do-cliente.sql
-- =============================================================================
BEGIN;
SET LOCAL lock_timeout = '10s';

-- ---------------------------------------------------------------- 1. a ficha ganha 3 colunas
-- Os alertas NÃO são gravados: são calculados na leitura a partir das respostas
-- (private.brizu_ficha_alertas), assim vale também para linha que já existia e não tem como ser
-- atualizada (a ficha é imutável).
ALTER TABLE public.aesthetic_anamnesis
  ADD COLUMN IF NOT EXISTS origem text NOT NULL DEFAULT 'equipe',
  ADD COLUMN IF NOT EXISTS versao_formulario integer NOT NULL DEFAULT 1;

ALTER TABLE public.aesthetic_anamnesis
  ADD CONSTRAINT aesthetic_anamnesis_origem_valida CHECK (origem IN ('equipe', 'cliente'));

-- A porta da ficha passa a ser só as RPCs: o grant direto de authenticated (e o de anon, que não deveria
-- existir) sai AQUI também, para este lote não depender da ordem de entrada da fatia 0 (20261124003142,
-- que faz o mesmo e é idempotente com isto). Nenhuma tela lê nem grava a tabela (git grep em src/ só acha
-- types.ts); as policies "members read/write" ficam inertes sem o grant. service_role segue com tudo.
-- (guarda se authenticated tinha o grant, para o rollback devolver só o que ESTA migração tirou)
CREATE TABLE private.brizu_ficha_grant_antes AS
  SELECT t.tabela, p.privilegio
    FROM (VALUES ('aesthetic_anamnesis'), ('procedure_records'), ('recommended_returns')) AS t (tabela)
   CROSS JOIN (VALUES ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) AS p (privilegio)
   WHERE pg_catalog.has_table_privilege('authenticated', 'public.' || t.tabela, p.privilegio);
ALTER TABLE private.brizu_ficha_grant_antes OWNER TO postgres;
ALTER TABLE private.brizu_ficha_grant_antes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_ficha_grant_antes FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON TABLE public.aesthetic_anamnesis, public.procedure_records, public.recommended_returns
  FROM PUBLIC, anon, authenticated;

-- a linha é da MESMA loja do cliente (client_id referencia só clients(id)): sem isso um
-- membro da loja A gravaria na ficha de um cliente da loja B, e a linha ficaria para
-- sempre (a ficha é imutável)
CREATE OR REPLACE FUNCTION private.brizu_ficha_mesma_loja()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.clients AS c WHERE c.id = NEW.client_id AND c.shop_id = NEW.shop_id) THEN
    RAISE EXCEPTION 'ficha de outra loja' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION private.brizu_ficha_mesma_loja() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_ficha_mesma_loja() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER aesthetic_anamnesis_mesma_loja
  BEFORE INSERT ON public.aesthetic_anamnesis
  FOR EACH ROW EXECUTE FUNCTION private.brizu_ficha_mesma_loja();

-- ---------------------------------------------------------------- 2. configuração por loja e registro de acesso
CREATE TABLE public.ficha_config_loja (
  shop_id uuid PRIMARY KEY REFERENCES public.shops(id) ON DELETE CASCADE,
  recepcao_le boolean NOT NULL DEFAULT false,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ficha_config_loja ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ficha_config_loja FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ficha_config_loja TO service_role;
COMMENT ON TABLE public.ficha_config_loja IS
  'Decisões da dona sobre a ficha de saúde (hoje: a recepção pode ler o conteúdo?). Só as RPCs brizu_ficha_config_* tocam.';

CREATE TABLE public.ficha_acessos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  papel text NOT NULL,
  acao text NOT NULL,
  versao_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ficha_acessos_acao_valida CHECK (acao IN ('ler', 'gravar', 'sinal', 'ler_registro', 'gravar_registro',
                                                       'ler_basica', 'gravar_basica')),
  CONSTRAINT ficha_acessos_papel_valido CHECK (papel IN ('gestao', 'profissional', 'recepcao', 'recepcao_liberada'))
);
CREATE INDEX ficha_acessos_cliente_idx ON public.ficha_acessos (client_id, created_at DESC);
CREATE INDEX ficha_acessos_loja_idx ON public.ficha_acessos (shop_id, created_at DESC);
ALTER TABLE public.ficha_acessos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.ficha_acessos FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.ficha_acessos TO service_role;
COMMENT ON TABLE public.ficha_acessos IS
  'Quem leu ou gravou a ficha de saúde de qual cliente, quando e em que papel. Escrita só pelas RPCs brizu_ficha_*; sem UPDATE nem DELETE para ninguém; fica mesmo depois da anonimização da ficha (decisão "manter").';

-- ---------------------------------------------------------------- 3. o formulário no banco (espelho do código)
-- (bloco, campo, tipo, máximo de texto, alerta, opções). tests/unit/ficha-blocos.test.ts
-- confere linha a linha contra src/lib/loja/ficha-blocos.ts.
CREATE OR REPLACE FUNCTION private.brizu_ficha_campos()
RETURNS TABLE (bloco text, campo text, tipo text, maximo integer, alerta text, opcoes text[])
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $$
  VALUES
    ('saude', 'alergias', 'lista', NULL::integer, 'alergia', NULL::text[]),
    ('saude', 'medicamentos', 'lista', NULL, NULL, NULL),
    ('saude', 'gestante', 'sim_nao', NULL, 'gestante', NULL),
    ('saude', 'diabetes', 'sim_nao', NULL, 'diabetes', NULL),
    ('saude', 'marca_passo', 'sim_nao', NULL, 'marca_passo', NULL),
    ('saude', 'cicatrizacao', 'sim_nao', NULL, 'cicatrizacao', NULL),
    ('saude', 'anticoagulante', 'sim_nao', NULL, 'anticoagulante', NULL),
    ('saude', 'observacao', 'texto', 500, NULL, NULL),
    ('pele', 'fototipo', 'escolha', NULL, NULL, ARRAY['I', 'II', 'III', 'IV', 'V', 'VI', 'nao_sei']),
    ('pele', 'pele_sensivel', 'sim_nao', NULL, NULL, NULL),
    ('pele', 'acidos_retinoides', 'sim_nao', NULL, NULL, NULL),
    ('pele', 'procedimento_recente', 'texto', 200, NULL, NULL),
    ('pele', 'exposicao_solar', 'sim_nao', NULL, NULL, NULL),
    ('cabelo', 'tipo_de_cabelo', 'texto', 80, NULL, NULL),
    ('cabelo', 'quimica_anterior', 'texto', 200, NULL, NULL),
    ('cabelo', 'couro_cabeludo_sensivel', 'sim_nao', NULL, NULL, NULL),
    ('cabelo', 'teste_de_mecha', 'sim_nao', NULL, NULL, NULL),
    ('cilios_sobrancelha', 'sensibilidade_ocular', 'sim_nao', NULL, 'sensibilidade_ocular', NULL),
    ('cilios_sobrancelha', 'lentes', 'sim_nao', NULL, NULL, NULL),
    ('cilios_sobrancelha', 'procedimento_anterior', 'texto', 200, NULL, NULL),
    ('cilios_sobrancelha', 'preferencia', 'texto', 200, NULL, NULL),
    ('unhas', 'micose', 'sim_nao', NULL, 'micose', NULL),
    ('unhas', 'alongamento_atual', 'texto', 120, NULL, NULL),
    ('unhas', 'formato', 'texto', 80, NULL, NULL),
    ('unhas', 'condicao', 'texto', 200, NULL, NULL),
    ('pes', 'circulacao', 'sim_nao', NULL, NULL, NULL),
    ('pes', 'calosidades', 'sim_nao', NULL, NULL, NULL),
    ('pes', 'unha_encravada', 'sim_nao', NULL, NULL, NULL),
    ('pes', 'micose', 'sim_nao', NULL, 'micose', NULL),
    ('pes', 'calcado', 'texto', 120, NULL, NULL),
    ('corpo', 'areas_de_dor', 'texto', 300, NULL, NULL),
    ('corpo', 'contraindicacoes', 'texto', 300, NULL, NULL),
    ('corpo', 'medidas', 'texto', 300, NULL, NULL)
$$;
ALTER FUNCTION private.brizu_ficha_campos() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_ficha_campos() FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.brizu_ficha_blocos_por_ramo()
RETURNS TABLE (ramo text, bloco text)
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $$
  VALUES
    ('barbearia', 'saude'), ('barbearia', 'cabelo'),
    ('salao', 'saude'), ('salao', 'cabelo'),
    ('nails', 'saude'), ('nails', 'unhas'),
    ('cilios', 'saude'), ('cilios', 'cilios_sobrancelha'),
    ('maquiagem', 'saude'), ('maquiagem', 'pele'),
    ('depilacao', 'saude'), ('depilacao', 'pele'),
    ('micro', 'saude'), ('micro', 'pele'), ('micro', 'cilios_sobrancelha'),
    ('bronze', 'saude'), ('bronze', 'pele'),
    ('tattoo', 'saude'), ('tattoo', 'pele'),
    ('estetica', 'saude'), ('estetica', 'pele'), ('estetica', 'corpo'),
    ('clinica', 'saude'), ('clinica', 'pele'),
    ('podologia', 'saude'), ('podologia', 'pes'),
    ('massagem', 'saude'), ('massagem', 'corpo'),
    ('academia', 'saude'), ('academia', 'corpo'),
    ('holistico', 'saude'), ('holistico', 'corpo')
$$;
ALTER FUNCTION private.brizu_ficha_blocos_por_ramo() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_ficha_blocos_por_ramo() FROM PUBLIC, anon, authenticated, service_role;

-- Valida a ficha contra os blocos da loja. NULL = válida; senão o código do motivo.
CREATE OR REPLACE FUNCTION private.brizu_ficha_validar(_shop_id uuid, _respostas jsonb)
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path TO ''
AS $$
DECLARE
  v_blocos jsonb;
  v_bloco text;
  v_dados jsonb;
  v_chave text;
  v_valor jsonb;
  v_campo record;
  v_item jsonb;
  v_permitidos text[];
BEGIN
  IF _respostas IS NULL OR pg_catalog.jsonb_typeof(_respostas) <> 'object' THEN
    RETURN 'FICHA_INVALIDA';
  END IF;
  IF pg_catalog.octet_length(_respostas::text) > 20000 THEN
    RETURN 'FICHA_GRANDE_DEMAIS';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.jsonb_object_keys(_respostas) AS k WHERE k NOT IN ('versao_formulario', 'blocos')) THEN
    RETURN 'FICHA_INVALIDA';
  END IF;
  IF _respostas -> 'versao_formulario' IS DISTINCT FROM pg_catalog.to_jsonb(1) THEN
    RETURN 'VERSAO_DESCONHECIDA';
  END IF;
  v_blocos := _respostas -> 'blocos';
  IF v_blocos IS NULL OR pg_catalog.jsonb_typeof(v_blocos) <> 'object' THEN
    RETURN 'FICHA_INVALIDA';
  END IF;
  IF NOT (v_blocos ? 'saude') THEN
    RETURN 'SAUDE_OBRIGATORIA';
  END IF;

  -- blocos que a loja tem: a saúde sempre, e os dos ramos dela
  SELECT pg_catalog.array_agg(DISTINCT b.bloco) INTO v_permitidos
    FROM (
      SELECT 'saude'::text AS bloco
      UNION
      SELECT m.bloco
        FROM public.shops AS s
        CROSS JOIN LATERAL pg_catalog.unnest(s.ramos) AS r(ramo)
        JOIN private.brizu_ficha_blocos_por_ramo() AS m ON m.ramo = r.ramo
       WHERE s.id = _shop_id
    ) AS b;

  FOR v_bloco, v_dados IN SELECT k, v FROM pg_catalog.jsonb_each(v_blocos) AS e(k, v) LOOP
    IF NOT (v_bloco = ANY (v_permitidos)) THEN
      RETURN 'BLOCO_NAO_EXISTE';
    END IF;
    IF pg_catalog.jsonb_typeof(v_dados) <> 'object' THEN
      RETURN 'BLOCO_INVALIDO';
    END IF;
    FOR v_chave, v_valor IN SELECT k, v FROM pg_catalog.jsonb_each(v_dados) AS e(k, v) LOOP
      SELECT c.* INTO v_campo FROM private.brizu_ficha_campos() AS c WHERE c.bloco = v_bloco AND c.campo = v_chave;
      IF NOT FOUND THEN
        RETURN 'BLOCO_INVALIDO';
      END IF;
      IF v_campo.tipo = 'sim_nao' THEN
        IF pg_catalog.jsonb_typeof(v_valor) <> 'boolean' THEN RETURN 'BLOCO_INVALIDO'; END IF;
      ELSIF v_campo.tipo = 'texto' THEN
        IF pg_catalog.jsonb_typeof(v_valor) <> 'string' OR pg_catalog.char_length(v_valor #>> '{}') > v_campo.maximo THEN
          RETURN 'BLOCO_INVALIDO';
        END IF;
      ELSIF v_campo.tipo = 'escolha' THEN
        IF pg_catalog.jsonb_typeof(v_valor) <> 'string'
           OR NOT COALESCE((v_valor #>> '{}') = ANY (v_campo.opcoes), false) THEN
          RETURN 'BLOCO_INVALIDO';
        END IF;
      ELSIF v_campo.tipo = 'lista' THEN
        IF pg_catalog.jsonb_typeof(v_valor) <> 'array' OR pg_catalog.jsonb_array_length(v_valor) > 20 THEN
          RETURN 'BLOCO_INVALIDO';
        END IF;
        FOR v_item IN SELECT e FROM pg_catalog.jsonb_array_elements(v_valor) AS e LOOP
          IF pg_catalog.jsonb_typeof(v_item) <> 'string'
             OR pg_catalog.char_length(v_item #>> '{}') > 80
             OR pg_catalog.char_length(pg_catalog.btrim(v_item #>> '{}')) < 1 THEN
            RETURN 'BLOCO_INVALIDO';
          END IF;
        END LOOP;
      END IF;
    END LOOP;
  END LOOP;
  RETURN NULL;
END;
$$;
ALTER FUNCTION private.brizu_ficha_validar(uuid, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_ficha_validar(uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- Alertas de uma ficha já validada: sim_nao = true, ou lista não vazia, nos campos que declaram alerta.
CREATE OR REPLACE FUNCTION private.brizu_ficha_alertas(_respostas jsonb)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $$
  SELECT COALESCE(pg_catalog.array_agg(DISTINCT c.alerta ORDER BY c.alerta), '{}'::text[])
    FROM private.brizu_ficha_campos() AS c
   WHERE c.alerta IS NOT NULL
     AND CASE c.tipo
           WHEN 'sim_nao' THEN (CASE WHEN pg_catalog.jsonb_typeof(_respostas -> 'blocos') = 'object'
                                    THEN _respostas #> ARRAY['blocos', c.bloco, c.campo] END) = pg_catalog.to_jsonb(true)
           WHEN 'lista' THEN COALESCE(pg_catalog.jsonb_array_length(
                               CASE WHEN pg_catalog.jsonb_typeof(_respostas -> 'blocos') = 'object'
                                     AND pg_catalog.jsonb_typeof(_respostas #> ARRAY['blocos', c.bloco, c.campo]) = 'array'
                                    THEN _respostas #> ARRAY['blocos', c.bloco, c.campo] END), 0) > 0
           ELSE false
         END
$$;
ALTER FUNCTION private.brizu_ficha_alertas(jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_ficha_alertas(jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- Ficha de antes deste formulário (sem "blocos") e com conteúdo: não dá para saber o que ela diz, então
-- conta como COM alerta (a recepção vê o sinal e a gestão abre e confere). Nunca esconde saúde.
CREATE OR REPLACE FUNCTION private.brizu_ficha_legada(_answers jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $$
  SELECT _answers IS NOT NULL
     AND _answers <> '{}'::jsonb
     AND NOT (pg_catalog.jsonb_typeof(_answers) = 'object' AND _answers ? 'blocos')
$$;
ALTER FUNCTION private.brizu_ficha_legada(jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_ficha_legada(jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.brizu_ficha_tem_alerta(_answers jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $$
  SELECT pg_catalog.cardinality(private.brizu_ficha_alertas(_answers)) > 0
      OR private.brizu_ficha_legada(_answers)
$$;
ALTER FUNCTION private.brizu_ficha_tem_alerta(jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_ficha_tem_alerta(jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------- 4. quem é o chamador diante desta ficha
-- 'gestao' (dona, admin, gerente), 'profissional' (com atendimento com esta ficha),
-- 'recepcao' ou 'recepcao_liberada' (a dona liberou a leitura); NULL = não é da conta dele.
CREATE OR REPLACE FUNCTION private.brizu_ficha_papel(_shop_id uuid, _client_id uuid, _user_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF _user_id IS NULL OR _shop_id IS NULL THEN
    RETURN NULL;
  END IF;
  IF public.is_shop_manager(_shop_id, _user_id) THEN
    RETURN 'gestao';
  END IF;
  IF EXISTS (SELECT 1 FROM public.shop_members AS m
              WHERE m.shop_id = _shop_id AND m.user_id = _user_id AND m.role = 'reception') THEN
    IF EXISTS (SELECT 1 FROM public.ficha_config_loja AS f WHERE f.shop_id = _shop_id AND f.recepcao_le) THEN
      RETURN 'recepcao_liberada';
    END IF;
    RETURN 'recepcao';
  END IF;
  IF EXISTS (SELECT 1 FROM public.shop_members AS m
              WHERE m.shop_id = _shop_id AND m.user_id = _user_id AND m.role = 'professional')
     AND EXISTS (
       SELECT 1
         FROM public.appointments AS a
         JOIN public.professionals AS p ON p.id = a.professional_id AND p.shop_id = a.shop_id
        WHERE a.shop_id = _shop_id
          AND a.client_id = _client_id
          -- horário marcado para OUTRA pessoa (003165) não dá acesso à ficha de quem marcou
          AND a.atendido_nome IS NULL
          AND p.user_id = _user_id
          AND p.active
          AND a.status <> 'canceled'
          AND a.starts_at <= pg_catalog.now() + pg_catalog.make_interval(days => 7)) THEN
    RETURN 'profissional';
  END IF;
  RETURN NULL;
END;
$$;
ALTER FUNCTION private.brizu_ficha_papel(uuid, uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_ficha_papel(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- ---------------------------------------------------------------- 5. as RPCs
-- Ler. _versao_id = uma versão antiga; sem ela, a vigente (a mais nova).
CREATE OR REPLACE FUNCTION public.brizu_ficha_ler(
  _client_id uuid, _versao_id uuid DEFAULT NULL, _versoes_apos_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_cliente record;
  v_papel text;
  v_ficha record;
  v_versoes jsonb;
  v_ids uuid[];
  v_mais boolean;
BEGIN
  IF v_uid IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'SEM_SESSAO');
  END IF;
  SELECT c.shop_id, c.archived_at, c.anonimizada_em INTO v_cliente
    FROM public.clients AS c WHERE c.id = _client_id;
  v_papel := CASE WHEN v_cliente.shop_id IS NULL THEN NULL
                  ELSE private.brizu_ficha_papel(v_cliente.shop_id, _client_id, v_uid) END;
  IF v_papel IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF v_cliente.anonimizada_em IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CLIENTE_ANONIMIZADO');
  END IF;

  IF v_papel = 'recepcao' THEN
    -- sem o conteúdo: só o sinal de que há alerta (nem qual). Deixa registro ('sinal'), no máximo um por
    -- pessoa, ficha e hora (a agenda reabre o sinal a cada carga; o registro não pode crescer sem fim)
    INSERT INTO public.ficha_acessos (shop_id, client_id, user_id, papel, acao)
    SELECT v_cliente.shop_id, _client_id, v_uid, 'recepcao', 'sinal'
     WHERE NOT EXISTS (SELECT 1 FROM public.ficha_acessos AS a
                        WHERE a.client_id = _client_id AND a.user_id = v_uid AND a.acao = 'sinal'
                          AND a.created_at > pg_catalog.now() - pg_catalog.make_interval(hours => 1));
    RETURN pg_catalog.jsonb_build_object(
      'ok', true, 'conteudo', false, 'pode_gravar', false,
      'tem_alerta', COALESCE((
        SELECT private.brizu_ficha_tem_alerta(f.answers)
          FROM public.aesthetic_anamnesis AS f
         WHERE f.client_id = _client_id AND f.shop_id = v_cliente.shop_id
         ORDER BY f.performed_at DESC, f.created_at DESC, f.id DESC LIMIT 1), false));
  END IF;

  IF _versao_id IS NULL THEN
    SELECT f.* INTO v_ficha
      FROM public.aesthetic_anamnesis AS f
     WHERE f.client_id = _client_id AND f.shop_id = v_cliente.shop_id
     ORDER BY f.performed_at DESC, f.created_at DESC, f.id DESC LIMIT 1;
  ELSE
    SELECT f.* INTO v_ficha
      FROM public.aesthetic_anamnesis AS f
     WHERE f.id = _versao_id AND f.client_id = _client_id AND f.shop_id = v_cliente.shop_id;
    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
    END IF;
  END IF;

  -- as versões vêm 50 por vez, da mais nova para a mais antiga. Se há mais, a resposta diz (versoes_tem_mais) e
  -- devolve o id da última entregue (versoes_proximo): é só mandar de volta em _versoes_apos_id. Nada some calado.
  IF _versoes_apos_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.aesthetic_anamnesis AS a
        WHERE a.id = _versoes_apos_id AND a.client_id = _client_id AND a.shop_id = v_cliente.shop_id) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CURSOR_INVALIDO');
  END IF;
  SELECT pg_catalog.array_agg(x.id ORDER BY x.performed_at DESC, x.created_at DESC, x.id DESC) INTO v_ids
    FROM (SELECT f.id, f.performed_at, f.created_at
            FROM public.aesthetic_anamnesis AS f
           WHERE f.client_id = _client_id AND f.shop_id = v_cliente.shop_id
             AND (_versoes_apos_id IS NULL OR (f.performed_at, f.created_at, f.id) < (
                   SELECT a.performed_at, a.created_at, a.id FROM public.aesthetic_anamnesis AS a
                    WHERE a.id = _versoes_apos_id))
           ORDER BY f.performed_at DESC, f.created_at DESC, f.id DESC LIMIT 51) AS x;
  v_mais := COALESCE(pg_catalog.cardinality(v_ids), 0) > 50;
  v_ids := v_ids[1:50];
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', f.id, 'preenchida_em', f.performed_at, 'origem', f.origem,
           'preenchida_por', pr.full_name) ORDER BY f.performed_at DESC, f.created_at DESC, f.id DESC), '[]'::jsonb)
    INTO v_versoes
    FROM public.aesthetic_anamnesis AS f
    LEFT JOIN public.profiles AS pr ON pr.id = f.performed_by
   WHERE f.id = ANY (COALESCE(v_ids, '{}'::uuid[]));

  INSERT INTO public.ficha_acessos (shop_id, client_id, user_id, papel, acao, versao_id)
  VALUES (v_cliente.shop_id, _client_id, v_uid,
          v_papel, 'ler', v_ficha.id);

  RETURN pg_catalog.jsonb_build_object(
    'ok', true, 'conteudo', true,
    'pode_gravar', v_papel IN ('gestao', 'profissional') AND v_cliente.archived_at IS NULL
                   AND public.dz23_can_write(v_cliente.shop_id) IS TRUE,
    'ficha', CASE WHEN v_ficha.id IS NULL THEN NULL ELSE pg_catalog.jsonb_build_object(
      'id', v_ficha.id, 'respostas', v_ficha.answers,
      'alertas', pg_catalog.to_jsonb(private.brizu_ficha_alertas(v_ficha.answers)),
      'legado', private.brizu_ficha_legada(v_ficha.answers),
      'origem', v_ficha.origem, 'versao_formulario', v_ficha.versao_formulario,
      'preenchida_em', v_ficha.performed_at) END,
    'versoes', v_versoes,
    'versoes_tem_mais', v_mais,
    'versoes_proximo', CASE WHEN v_mais THEN v_ids[50] END);
END;
$$;
ALTER FUNCTION public.brizu_ficha_ler(uuid, uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.brizu_ficha_ler(uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_ficha_ler(uuid, uuid, uuid) TO authenticated, service_role;
COMMENT ON FUNCTION public.brizu_ficha_ler(uuid, uuid, uuid) IS
  'Ficha de saúde por papel: gestão e profissional (com atendimento) leem o conteúdo e geram registro de acesso; recepção só recebe tem_alerta (a menos que a dona libere); super_admin e quem não é da loja recebem NAO_ENCONTRADO.';

-- Gravar: sempre uma versão nova (a ficha é imutável).
CREATE OR REPLACE FUNCTION public.brizu_ficha_gravar(_client_id uuid, _respostas jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_cliente record;
  v_papel text;
  v_erro text;
  v_alertas text[];
  v_trava record;
  v_id uuid;
BEGIN
  IF v_uid IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'SEM_SESSAO');
  END IF;
  SELECT c.shop_id, c.archived_at, c.anonimizada_em INTO v_cliente
    FROM public.clients AS c WHERE c.id = _client_id;
  v_papel := CASE WHEN v_cliente.shop_id IS NULL THEN NULL
                  ELSE private.brizu_ficha_papel(v_cliente.shop_id, _client_id, v_uid) END;
  IF v_papel IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF v_papel NOT IN ('gestao', 'profissional') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'SEM_PERMISSAO');
  END IF;
  IF public.dz23_can_write(v_cliente.shop_id) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;
  -- já autorizado: relê o cliente TRAVADO (FOR SHARE), para a anonimização não passar entre esta checagem e a
  -- gravação (ela atualiza a linha do cliente e espera esta transação; se vier antes, esta vê a marca)
  SELECT c.archived_at, c.anonimizada_em INTO v_trava
    FROM public.clients AS c WHERE c.id = _client_id FOR SHARE;
  IF v_trava.anonimizada_em IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CLIENTE_ANONIMIZADO');
  END IF;
  IF v_trava.archived_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CLIENTE_ARQUIVADO');
  END IF;
  -- o papel vale no instante da gravação: trava (FOR SHARE) a linha de vínculo de quem grava, e uma revogação em
  -- andamento espera esta transação (ou já confirmou e o papel é relido abaixo, sem o vínculo)
  PERFORM 1 FROM public.shop_members AS m WHERE m.shop_id = v_cliente.shop_id AND m.user_id = v_uid FOR SHARE;
  PERFORM 1 FROM public.professionals AS p WHERE p.shop_id = v_cliente.shop_id AND p.user_id = v_uid FOR SHARE;
  v_papel := private.brizu_ficha_papel(v_cliente.shop_id, _client_id, v_uid);
  IF v_papel IS NULL OR v_papel NOT IN ('gestao', 'profissional') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'SEM_PERMISSAO');
  END IF;
  v_erro := private.brizu_ficha_validar(v_cliente.shop_id, _respostas);
  IF v_erro IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', v_erro);
  END IF;
  v_alertas := private.brizu_ficha_alertas(_respostas);

  INSERT INTO public.aesthetic_anamnesis (shop_id, client_id, answers, origem, versao_formulario, performed_by)
  VALUES (v_cliente.shop_id, _client_id, _respostas, 'equipe', 1, v_uid)
  RETURNING id INTO v_id;
  INSERT INTO public.ficha_acessos (shop_id, client_id, user_id, papel, acao, versao_id)
  VALUES (v_cliente.shop_id, _client_id, v_uid, v_papel, 'gravar', v_id);

  RETURN pg_catalog.jsonb_build_object('ok', true, 'id', v_id, 'alertas', pg_catalog.to_jsonb(v_alertas));
END;
$$;
ALTER FUNCTION public.brizu_ficha_gravar(uuid, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.brizu_ficha_gravar(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_ficha_gravar(uuid, jsonb) TO authenticated, service_role;
COMMENT ON FUNCTION public.brizu_ficha_gravar(uuid, jsonb) IS
  'Grava uma versão nova da ficha de saúde (gestão, ou profissional com atendimento). Valida os blocos da loja e calcula os alertas no banco. Recepção recebe SEM_PERMISSAO, mesmo com a leitura liberada.';

-- Sinais para o cartão da agenda: quais destes clientes têm alerta de saúde. Só o sim,
-- sem dizer qual (a recepção também vê); profissional só dos seus.
CREATE OR REPLACE FUNCTION public.brizu_ficha_sinais(_client_ids uuid[])
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_ids uuid[];
BEGIN
  IF v_uid IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'SEM_SESSAO');
  END IF;
  IF _client_ids IS NULL OR pg_catalog.cardinality(_client_ids) > 200 THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'DADOS_INVALIDOS');
  END IF;
  SELECT COALESCE(pg_catalog.array_agg(c.id), '{}'::uuid[]) INTO v_ids
    FROM public.clients AS c
   WHERE c.id = ANY (_client_ids)
     AND c.anonimizada_em IS NULL
     AND private.brizu_ficha_papel(c.shop_id, c.id, v_uid) IS NOT NULL
     AND COALESCE((
           SELECT private.brizu_ficha_tem_alerta(f.answers)
             FROM public.aesthetic_anamnesis AS f
            WHERE f.client_id = c.id AND f.shop_id = c.shop_id
            ORDER BY f.performed_at DESC, f.created_at DESC, f.id DESC LIMIT 1), false);
  -- cada sinal entregue deixa registro (quem, qual ficha, papel), no máximo um por pessoa, ficha e hora
  INSERT INTO public.ficha_acessos (shop_id, client_id, user_id, papel, acao)
  SELECT c.shop_id, c.id, v_uid, private.brizu_ficha_papel(c.shop_id, c.id, v_uid), 'sinal'
    FROM public.clients AS c
   WHERE c.id = ANY (v_ids)
     AND NOT EXISTS (SELECT 1 FROM public.ficha_acessos AS a
                      WHERE a.client_id = c.id AND a.user_id = v_uid AND a.acao = 'sinal'
                        AND a.created_at > pg_catalog.now() - pg_catalog.make_interval(hours => 1));
  RETURN pg_catalog.jsonb_build_object('ok', true, 'com_alerta', pg_catalog.to_jsonb(v_ids));
END;
$$;
ALTER FUNCTION public.brizu_ficha_sinais(uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.brizu_ficha_sinais(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_ficha_sinais(uuid[]) TO authenticated, service_role;
COMMENT ON FUNCTION public.brizu_ficha_sinais(uuid[]) IS
  'Quais clientes (até 200) têm alerta de saúde, para o ícone da agenda. Só o sim; nada do conteúdo. Equipe da loja; profissional só dos clientes com atendimento com ele. Cada sinal entregue deixa registro (no máximo um por pessoa, ficha e hora).';

-- Configuração: a dona libera (ou tira) a leitura da recepção.
CREATE OR REPLACE FUNCTION public.brizu_ficha_config_ler(_shop_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'SEM_SESSAO');
  END IF;
  IF _shop_id IS NULL OR NOT public.is_shop_manager(_shop_id, v_uid) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  RETURN pg_catalog.jsonb_build_object('ok', true, 'recepcao_le', COALESCE(
    (SELECT f.recepcao_le FROM public.ficha_config_loja AS f WHERE f.shop_id = _shop_id), false));
END;
$$;
ALTER FUNCTION public.brizu_ficha_config_ler(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.brizu_ficha_config_ler(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_ficha_config_ler(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.brizu_ficha_config_gravar(_shop_id uuid, _recepcao_le boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'SEM_SESSAO');
  END IF;
  IF _shop_id IS NULL OR _recepcao_le IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'DADOS_INVALIDOS');
  END IF;
  IF NOT public.is_shop_manager(_shop_id, v_uid) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  -- decisão da dona do estabelecimento (dona principal ou membro owner), não do admin
  IF NOT public.brizu_dona_da_loja(_shop_id, v_uid) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'SEM_PERMISSAO');
  END IF;
  IF public.dz23_can_write(_shop_id) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;
  INSERT INTO public.ficha_config_loja (shop_id, recepcao_le, updated_by, updated_at)
  VALUES (_shop_id, _recepcao_le, v_uid, pg_catalog.now())
  ON CONFLICT (shop_id) DO UPDATE
    SET recepcao_le = EXCLUDED.recepcao_le, updated_by = EXCLUDED.updated_by, updated_at = EXCLUDED.updated_at;
  RETURN pg_catalog.jsonb_build_object('ok', true, 'recepcao_le', _recepcao_le);
END;
$$;
ALTER FUNCTION public.brizu_ficha_config_gravar(uuid, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.brizu_ficha_config_gravar(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_ficha_config_gravar(uuid, boolean) TO authenticated, service_role;
COMMENT ON FUNCTION public.brizu_ficha_config_gravar(uuid, boolean) IS
  'Só a dona do estabelecimento (dona principal ou membro owner) libera ou tira a leitura da ficha de saúde à recepção.';

-- ---------------------------------------------------------------- 5b. registro do atendimento (banco B)
-- Uma anotação técnica por atendimento (o que foi feito, produtos com lote e validade, área, parâmetros,
-- observação) e o retorno recomendado. Reaproveita procedure_records e recommended_returns do protótipo.
-- O registro é IMUTÁVEL (guard_immutable: sem UPDATE nem DELETE, e a única saída é o descarte depois do
-- prazo da LGPD, que já lista esta tabela): corrigir = linha nova com corrige_id e o motivo; a original
-- fica. Quem lê vê a cadeia inteira, em ordem.
ALTER TABLE public.procedure_records
  ADD COLUMN IF NOT EXISTS corrige_id uuid REFERENCES public.procedure_records(id),
  ADD COLUMN IF NOT EXISTS motivo_correcao text;
ALTER TABLE public.procedure_records
  ADD CONSTRAINT procedure_records_correcao_com_motivo CHECK (
    (corrige_id IS NULL AND motivo_correcao IS NULL)
    OR (corrige_id IS NOT NULL
        AND COALESCE(pg_catalog.char_length(pg_catalog.btrim(motivo_correcao)), 0) BETWEEN 3 AND 300));

-- um registro ORIGINAL por atendimento; as correções são outras linhas do mesmo atendimento
DROP INDEX IF EXISTS public.procedure_records_one_per_appointment;
CREATE UNIQUE INDEX procedure_records_one_per_appointment
  ON public.procedure_records USING btree (shop_id, appointment_id)
  WHERE appointment_id IS NOT NULL AND corrige_id IS NULL;
CREATE INDEX procedure_records_cliente_idx ON public.procedure_records (client_id, performed_at DESC);

CREATE TRIGGER procedure_records_mesma_loja
  BEFORE INSERT ON public.procedure_records
  FOR EACH ROW EXECUTE FUNCTION private.brizu_ficha_mesma_loja();
CREATE TRIGGER recommended_returns_mesma_loja
  BEFORE INSERT ON public.recommended_returns
  FOR EACH ROW EXECUTE FUNCTION private.brizu_ficha_mesma_loja();
CREATE TRIGGER immutable_guard_procedure_records
  BEFORE DELETE OR UPDATE ON public.procedure_records
  FOR EACH ROW EXECUTE FUNCTION public.guard_immutable();

-- produtos: [{nome, lote?, validade?}], até 20; devolve NULL se válido, ou o código
CREATE OR REPLACE FUNCTION private.brizu_registro_validar(
  _feito text, _produtos jsonb, _area text, _parametros text, _observacao text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO ''
AS $$
DECLARE
  v_p jsonb;
  v_k text;
BEGIN
  IF _feito IS NULL OR pg_catalog.char_length(pg_catalog.btrim(_feito)) NOT BETWEEN 3 AND 500 THEN
    RETURN 'REGISTRO_FEITO_INVALIDO';
  END IF;
  IF _area IS NOT NULL AND pg_catalog.char_length(_area) > 120 THEN RETURN 'REGISTRO_INVALIDO'; END IF;
  IF _parametros IS NOT NULL AND pg_catalog.char_length(_parametros) > 300 THEN RETURN 'REGISTRO_INVALIDO'; END IF;
  IF _observacao IS NOT NULL AND pg_catalog.char_length(_observacao) > 1000 THEN RETURN 'REGISTRO_INVALIDO'; END IF;
  IF _produtos IS NULL OR pg_catalog.jsonb_typeof(_produtos) <> 'array' OR pg_catalog.jsonb_array_length(_produtos) > 20 THEN
    RETURN 'PRODUTOS_INVALIDOS';
  END IF;
  FOR v_p IN SELECT e FROM pg_catalog.jsonb_array_elements(_produtos) AS e LOOP
    IF pg_catalog.jsonb_typeof(v_p) <> 'object' THEN RETURN 'PRODUTOS_INVALIDOS'; END IF;
    FOR v_k IN SELECT k FROM pg_catalog.jsonb_object_keys(v_p) AS k LOOP
      IF v_k NOT IN ('nome', 'lote', 'validade') THEN RETURN 'PRODUTOS_INVALIDOS'; END IF;
    END LOOP;
    IF pg_catalog.jsonb_typeof(v_p -> 'nome') IS DISTINCT FROM 'string'
       OR pg_catalog.char_length(pg_catalog.btrim(v_p ->> 'nome')) NOT BETWEEN 1 AND 80 THEN
      RETURN 'PRODUTOS_INVALIDOS';
    END IF;
    IF v_p ? 'lote' AND (pg_catalog.jsonb_typeof(v_p -> 'lote') <> 'string' OR pg_catalog.char_length(v_p ->> 'lote') > 40) THEN
      RETURN 'PRODUTOS_INVALIDOS';
    END IF;
    IF v_p ? 'validade' AND (pg_catalog.jsonb_typeof(v_p -> 'validade') <> 'string' OR pg_catalog.char_length(v_p ->> 'validade') > 20) THEN
      RETURN 'PRODUTOS_INVALIDOS';
    END IF;
  END LOOP;
  RETURN NULL;
END;
$$;
ALTER FUNCTION private.brizu_registro_validar(text, jsonb, text, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_registro_validar(text, jsonb, text, text, text) FROM PUBLIC, anon, authenticated, service_role;

-- Gravar o registro (ou a correção de um registro). Quem grava: dona e administradora (is_shop_owner) e o
-- profissional DO atendimento. Gerente só lê; recepção não vê nada.
CREATE OR REPLACE FUNCTION public.brizu_registro_gravar(
  _appointment_id uuid,
  _feito text,
  _produtos jsonb DEFAULT '[]'::jsonb,
  _area text DEFAULT NULL,
  _parametros text DEFAULT NULL,
  _observacao text DEFAULT NULL,
  _retorno_em date DEFAULT NULL,
  _retorno_motivo text DEFAULT NULL,
  _corrige_id uuid DEFAULT NULL,
  _motivo_correcao text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_a record;
  v_a2 record;
  v_cliente record;
  v_papel text;
  v_pode boolean;
  v_erro text;
  v_orig record;
  v_sessao integer;
  v_id uuid;
  v_hoje date;
BEGIN
  IF v_uid IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'SEM_SESSAO');
  END IF;
  SELECT a.shop_id, a.client_id, a.service_id, a.professional_id, a.status, a.starts_at INTO v_a
    FROM public.appointments AS a WHERE a.id = _appointment_id;
  v_papel := CASE WHEN v_a.shop_id IS NULL THEN NULL
                  ELSE private.brizu_ficha_papel(v_a.shop_id, v_a.client_id, v_uid) END;
  IF v_papel IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  v_pode := (v_papel = 'gestao' AND public.is_shop_owner(v_a.shop_id, v_uid))
         OR (v_papel = 'profissional' AND EXISTS (
               SELECT 1 FROM public.professionals AS p
                WHERE p.id = v_a.professional_id AND p.shop_id = v_a.shop_id
                  AND p.user_id = v_uid AND p.active));
  IF NOT v_pode THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'SEM_PERMISSAO');
  END IF;
  IF public.dz23_can_write(v_a.shop_id) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'LOJA_SOMENTE_LEITURA');
  END IF;
  -- o cliente é relido TRAVADO (FOR SHARE) depois de autorizar: a anonimização espera esta transação
  SELECT c.archived_at, c.anonimizada_em INTO v_cliente FROM public.clients AS c WHERE c.id = v_a.client_id FOR SHARE;
  IF v_cliente.anonimizada_em IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CLIENTE_ANONIMIZADO');
  END IF;
  IF v_cliente.archived_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CLIENTE_ARQUIVADO');
  END IF;
  -- papel e profissional ativo valem no instante da gravação: as linhas de vínculo e da ficha do profissional ficam
  -- travadas (FOR SHARE); quem as muda (revogar, desativar) espera esta transação, e o que já confirmou aparece na
  -- releitura abaixo. O atendimento é só RELIDO, sem trava: o cancelamento do atendimento atualiza o cliente
  -- (gatilho de confiabilidade) e travar o atendimento depois do cliente abriria um ciclo de espera (deadlock)
  PERFORM 1 FROM public.shop_members AS m WHERE m.shop_id = v_a.shop_id AND m.user_id = v_uid FOR SHARE;
  PERFORM 1 FROM public.professionals AS p WHERE p.shop_id = v_a.shop_id AND p.user_id = v_uid FOR SHARE;
  SELECT a.client_id, a.professional_id, a.status, a.starts_at, a.atendido_nome INTO v_a2
    FROM public.appointments AS a WHERE a.id = _appointment_id;
  IF v_a2.client_id IS DISTINCT FROM v_a.client_id THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  v_a.professional_id := v_a2.professional_id;
  v_a.status := v_a2.status;
  v_a.starts_at := v_a2.starts_at;
  v_papel := private.brizu_ficha_papel(v_a.shop_id, v_a.client_id, v_uid);
  v_pode := (v_papel = 'gestao' AND public.is_shop_owner(v_a.shop_id, v_uid))
         OR (v_papel = 'profissional' AND EXISTS (
               SELECT 1 FROM public.professionals AS p
                WHERE p.id = v_a.professional_id AND p.shop_id = v_a.shop_id
                  AND p.user_id = v_uid AND p.active));
  IF NOT COALESCE(v_pode, false) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'SEM_PERMISSAO');
  END IF;
  IF v_a.status NOT IN ('confirmed', 'completed') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'ATENDIMENTO_NAO_REGISTRAVEL');
  END IF;
  -- o registro fica na ficha de quem MARCOU: o que foi feito em outra pessoa não entra nela
  IF v_a2.atendido_nome IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'REGISTRO_DE_OUTRA_PESSOA');
  END IF;
  IF v_a.starts_at > pg_catalog.now() + pg_catalog.make_interval(days => 1) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'ATENDIMENTO_NO_FUTURO');
  END IF;
  v_erro := private.brizu_registro_validar(_feito, _produtos, _area, _parametros, _observacao);
  IF v_erro IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', v_erro);
  END IF;
  -- "hoje" é o dia do ESTABELECIMENTO (shops.timezone), não o dia em UTC (depois das 21h em Brasília o UTC já virou)
  v_hoje := private.brizu_dia_da_loja(v_a.shop_id, pg_catalog.now());
  IF _retorno_em IS NOT NULL AND (_retorno_em < v_hoje
       OR _retorno_em > v_hoje + 730
       OR (_retorno_motivo IS NOT NULL AND pg_catalog.char_length(_retorno_motivo) > 200)) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'RETORNO_INVALIDO');
  END IF;

  -- duas gravações do mesmo cliente não se cruzam (o número da sessão é por cliente e serviço, e o original é
  -- um por atendimento)
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('brizu-registro:' || v_a.client_id::text, 0));

  IF _corrige_id IS NULL THEN
    IF EXISTS (SELECT 1 FROM public.procedure_records AS r
                WHERE r.appointment_id = _appointment_id AND r.shop_id = v_a.shop_id AND r.corrige_id IS NULL) THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'JA_REGISTRADO');
    END IF;
    SELECT COALESCE(pg_catalog.max(r.session_number), 0) + 1 INTO v_sessao
      FROM public.procedure_records AS r
     WHERE r.shop_id = v_a.shop_id AND r.client_id = v_a.client_id
       AND r.service_id IS NOT DISTINCT FROM v_a.service_id AND r.corrige_id IS NULL;
  ELSE
    SELECT r.id, r.session_number INTO v_orig
      FROM public.procedure_records AS r
     WHERE r.id = _corrige_id AND r.appointment_id = _appointment_id AND r.shop_id = v_a.shop_id
       AND r.client_id = v_a.client_id;
    IF v_orig.id IS NULL THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CORRECAO_INVALIDA');
    END IF;
    -- só se corrige a versão VIGENTE (a mais nova do atendimento); corrigir uma antiga bifurcaria a cadeia
    IF v_orig.id IS DISTINCT FROM (
         SELECT r.id FROM public.procedure_records AS r
          WHERE r.appointment_id = _appointment_id AND r.shop_id = v_a.shop_id
          ORDER BY r.created_at DESC, (r.corrige_id IS NOT NULL) DESC, r.id DESC LIMIT 1) THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CORRECAO_DESATUALIZADA');
    END IF;
    IF _motivo_correcao IS NULL OR pg_catalog.char_length(pg_catalog.btrim(_motivo_correcao)) NOT BETWEEN 3 AND 300 THEN
      RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'MOTIVO_OBRIGATORIO');
    END IF;
    v_sessao := v_orig.session_number;
  END IF;

  INSERT INTO public.procedure_records (
    shop_id, client_id, appointment_id, service_id, professional_id, session_number, notes,
    recorded_by, corrige_id, motivo_correcao, metadata)
  VALUES (
    v_a.shop_id, v_a.client_id, _appointment_id, v_a.service_id, v_a.professional_id, v_sessao,
    NULLIF(pg_catalog.btrim(_observacao), ''), v_uid, _corrige_id,
    NULLIF(pg_catalog.btrim(_motivo_correcao), ''),
    pg_catalog.jsonb_build_object(
      'versao', 1,
      'feito', pg_catalog.btrim(_feito),
      'produtos', _produtos,
      'area', NULLIF(pg_catalog.btrim(_area), ''),
      'parametros', NULLIF(pg_catalog.btrim(_parametros), '')))
  RETURNING id INTO v_id;

  IF _retorno_em IS NOT NULL THEN
    -- o retorno novo vale; o que estava só "recomendado" para este atendimento é ignorado (não é imutável)
    UPDATE public.recommended_returns SET status = 'ignored', updated_at = pg_catalog.now()
     WHERE appointment_id = _appointment_id AND shop_id = v_a.shop_id AND status = 'recommended';
    INSERT INTO public.recommended_returns (shop_id, client_id, appointment_id, recommended_for, reason, created_by)
    VALUES (v_a.shop_id, v_a.client_id, _appointment_id, _retorno_em,
            NULLIF(pg_catalog.btrim(_retorno_motivo), ''), v_uid);
  END IF;

  INSERT INTO public.ficha_acessos (shop_id, client_id, user_id, papel, acao, versao_id)
  VALUES (v_a.shop_id, v_a.client_id, v_uid, v_papel, 'gravar_registro', v_id);
  RETURN pg_catalog.jsonb_build_object('ok', true, 'id', v_id, 'sessao', v_sessao);
EXCEPTION WHEN unique_violation THEN
  RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'JA_REGISTRADO');
END;
$$;
ALTER FUNCTION public.brizu_registro_gravar(uuid, text, jsonb, text, text, text, date, text, uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.brizu_registro_gravar(uuid, text, jsonb, text, text, text, date, text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_registro_gravar(uuid, text, jsonb, text, text, text, date, text, uuid, text) TO authenticated, service_role;
COMMENT ON FUNCTION public.brizu_registro_gravar(uuid, text, jsonb, text, text, text, date, text, uuid, text) IS
  'Registro do atendimento (imutável): dona, administradora e o profissional DO atendimento gravam; gerente só lê; recepção não vê. Corrigir = linha nova com corrige_id e motivo. Retorno recomendado opcional.';

-- Ler os registros: de UM atendimento (_appointment_id) ou do cliente (_client_id), do mais novo ao mais
-- antigo, com a cadeia de correções. Quem lê: gestão (dona, administradora, gerente) e o profissional com
-- atendimento com o cliente; recepção não.
CREATE OR REPLACE FUNCTION public.brizu_registro_ler(
  _client_id uuid, _appointment_id uuid DEFAULT NULL, _apos_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_cliente record;
  v_papel text;
  v_lista jsonb;
  v_ids uuid[];
  v_mais boolean;
  v_retornos jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'SEM_SESSAO');
  END IF;
  SELECT c.shop_id, c.anonimizada_em INTO v_cliente FROM public.clients AS c WHERE c.id = _client_id;
  v_papel := CASE WHEN v_cliente.shop_id IS NULL THEN NULL
                  ELSE private.brizu_ficha_papel(v_cliente.shop_id, _client_id, v_uid) END;
  IF v_papel IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'NAO_ENCONTRADO');
  END IF;
  IF v_papel NOT IN ('gestao', 'profissional') THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'SEM_PERMISSAO');
  END IF;
  IF v_cliente.anonimizada_em IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CLIENTE_ANONIMIZADO');
  END IF;

  -- 100 registros por vez, do mais novo ao mais antigo. Se há mais, a resposta diz (tem_mais) e devolve o id do
  -- último entregue (proximo): é só mandar de volta em _apos_id. Registro clínico antigo não some calado.
  IF _apos_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM public.procedure_records AS a
        WHERE a.id = _apos_id AND a.client_id = _client_id AND a.shop_id = v_cliente.shop_id
          AND (_appointment_id IS NULL OR a.appointment_id = _appointment_id)) THEN
    RETURN pg_catalog.jsonb_build_object('ok', false, 'code', 'CURSOR_INVALIDO');
  END IF;
  SELECT pg_catalog.array_agg(x.id ORDER BY x.created_at DESC, x.eh_correcao DESC, x.id DESC) INTO v_ids
    FROM (SELECT r.id, r.created_at, (r.corrige_id IS NOT NULL) AS eh_correcao
            FROM public.procedure_records AS r
           WHERE r.client_id = _client_id AND r.shop_id = v_cliente.shop_id
             AND (_appointment_id IS NULL OR r.appointment_id = _appointment_id)
             AND (_apos_id IS NULL OR (r.created_at, (r.corrige_id IS NOT NULL), r.id) < (
                   SELECT a.created_at, (a.corrige_id IS NOT NULL), a.id
                     FROM public.procedure_records AS a WHERE a.id = _apos_id))
           ORDER BY r.created_at DESC, (r.corrige_id IS NOT NULL) DESC, r.id DESC LIMIT 101) AS x;
  v_mais := COALESCE(pg_catalog.cardinality(v_ids), 0) > 100;
  v_ids := v_ids[1:100];
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', x.id, 'atendimento_id', x.appointment_id, 'corrige_id', x.corrige_id,
           'motivo_correcao', x.motivo_correcao, 'sessao', x.session_number,
           'feito', x.metadata ->> 'feito', 'produtos', x.metadata -> 'produtos',
           'area', x.metadata ->> 'area', 'parametros', x.metadata ->> 'parametros',
           'observacao', x.notes, 'registrado_em', x.created_at, 'registrado_por', pr.full_name)
           ORDER BY x.created_at DESC, (x.corrige_id IS NOT NULL) DESC, x.id DESC), '[]'::jsonb)
    INTO v_lista
    FROM public.procedure_records AS x
    LEFT JOIN public.profiles AS pr ON pr.id = x.recorded_by
   WHERE x.id = ANY (COALESCE(v_ids, '{}'::uuid[]));

  -- retornos recomendados dos atendimentos cujos registros vieram nesta página: quem pagina os registros alcança
  -- todos os retornos (cada atendimento tem os seus registros em alguma página), sem um limite calado à parte
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', rr.id, 'atendimento_id', rr.appointment_id, 'para', rr.recommended_for,
           'motivo', rr.reason, 'situacao', rr.status) ORDER BY rr.recommended_for DESC, rr.id DESC), '[]'::jsonb)
    INTO v_retornos
    FROM public.recommended_returns AS rr
   WHERE rr.client_id = _client_id AND rr.shop_id = v_cliente.shop_id
     AND rr.appointment_id IN (SELECT x.appointment_id FROM public.procedure_records AS x
                                WHERE x.id = ANY (COALESCE(v_ids, '{}'::uuid[])));

  INSERT INTO public.ficha_acessos (shop_id, client_id, user_id, papel, acao)
  VALUES (v_cliente.shop_id, _client_id, v_uid, v_papel, 'ler_registro');
  RETURN pg_catalog.jsonb_build_object(
    'ok', true, 'registros', v_lista,
    'tem_mais', v_mais, 'proximo', CASE WHEN v_mais THEN v_ids[100] END,
    'retornos', v_retornos);
END;
$$;
ALTER FUNCTION public.brizu_registro_ler(uuid, uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.brizu_registro_ler(uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_registro_ler(uuid, uuid, uuid) TO authenticated, service_role;
COMMENT ON FUNCTION public.brizu_registro_ler(uuid, uuid, uuid) IS
  'Registros do atendimento do cliente (ou de um atendimento), com a cadeia de correções e os retornos recomendados. Gestão e profissional com atendimento; recepção não; cada leitura deixa registro de acesso.';

-- ---------------------------------------------------------------- 6. LGPD: o que fazer com o registro de acesso
-- Acrescenta public.ficha_acessos como "manter" (o registro de quem leu ou gravou a ficha é a prova de que o
-- acesso foi só de quem precisava (art. 37) e continua valendo depois da anonimização; não tem texto livre nem
-- dado da pessoa, só o identificador da ficha, que fica sem nome). ficha_config_loja não aponta para cliente.
-- A função private.lgpd_decisao_por_tabela tem a lista inteira e várias migrações a recriam: em vez de copiar a
-- lista (e apagar a linha de quem entrou antes), esta migração LÊ a definição vigente e acrescenta só a sua
-- linha, pelo auxiliar abaixo, que FALHA FECHADO:
--  1. o ponto de inserção (a linha-âncora) tem de aparecer exatamente uma vez;
--  2. reaplicar não duplica a linha;
--  3. depois de gravar, a lista nova é a antiga mais UMA linha (nem menos, nem outra);
--  4. dono, search_path, SECURITY, volatilidade e permissões da função saem iguais.
-- Quem recriar a função DEPOIS desta tem de manter a linha (o teste lgpd-anonimizar-ficha reprova tabela com FK
-- para clients sem decisão).
CREATE OR REPLACE FUNCTION private.brizu_lgpd_decisao_ajusta(
  _tabela text, _coluna text, _decisao text, _ancora text, _remover boolean DEFAULT false)
RETURNS void
LANGUAGE plpgsql
SET search_path TO ''
AS $$
DECLARE
  v_oid oid := 'private.lgpd_decisao_por_tabela()'::pg_catalog.regprocedure;
  v_def text := pg_catalog.pg_get_functiondef(v_oid);
  v_linha text := pg_catalog.format('(%L, %L, %L)', _tabela, _coluna, _decisao);
  v_antes text[];
  v_depois text[];
  v_pr_antes record;
  v_pr_depois record;
  v_n integer;
  v_nova text;
BEGIN
  SELECT pg_catalog.array_agg(d.tabela || '|' || d.coluna || '|' || d.decisao ORDER BY d.tabela, d.coluna, d.decisao)
    INTO v_antes FROM private.lgpd_decisao_por_tabela() AS d;
  SELECT p.proowner, p.proconfig, p.prosecdef, p.provolatile, p.proacl::text AS acl, p.proleakproof
    INTO v_pr_antes FROM pg_catalog.pg_proc AS p WHERE p.oid = v_oid;

  v_n := (pg_catalog.char_length(v_def) - pg_catalog.char_length(pg_catalog.replace(v_def, v_linha, '')))
         / pg_catalog.char_length(v_linha);
  IF _remover THEN
    IF v_n = 0 THEN
      RETURN;  -- já não está: refazer não muda nada
    END IF;
    IF v_n > 1 OR pg_catalog.strpos(v_def, E'\n    ' || v_linha || ',') = 0 THEN
      RAISE EXCEPTION 'lgpd_decisao_por_tabela: a linha % aparece % vez(es) ou fora do formato esperado', v_linha, v_n;
    END IF;
    v_nova := pg_catalog.replace(v_def, E'\n    ' || v_linha || ',', '');
  ELSE
    IF v_n > 1 THEN
      RAISE EXCEPTION 'lgpd_decisao_por_tabela: a linha % já aparece % vezes', v_linha, v_n;
    END IF;
    IF v_n = 1 THEN
      RETURN;  -- reaplicar não duplica
    END IF;
    v_n := (pg_catalog.char_length(v_def) - pg_catalog.char_length(pg_catalog.replace(v_def, _ancora, '')))
           / pg_catalog.char_length(_ancora);
    IF v_n <> 1 THEN
      RAISE EXCEPTION 'lgpd_decisao_por_tabela: o ponto de inserção % aparece % vez(es) (esperado 1): a função mudou de forma, ajuste esta migração', _ancora, v_n;
    END IF;
    v_nova := pg_catalog.replace(v_def, _ancora, _ancora || E'\n    ' || v_linha || ',');
  END IF;

  EXECUTE v_nova;

  SELECT pg_catalog.array_agg(d.tabela || '|' || d.coluna || '|' || d.decisao ORDER BY d.tabela, d.coluna, d.decisao)
    INTO v_depois FROM private.lgpd_decisao_por_tabela() AS d;
  IF _remover THEN
    IF v_depois IS DISTINCT FROM (SELECT pg_catalog.array_agg(x ORDER BY x) FROM pg_catalog.unnest(v_antes) AS x
                                   WHERE x <> _tabela || '|' || _coluna || '|' || _decisao) THEN
      RAISE EXCEPTION 'lgpd_decisao_por_tabela: a lista nova não é a antiga menos a linha %', v_linha;
    END IF;
  ELSE
    IF v_depois IS DISTINCT FROM (SELECT pg_catalog.array_agg(x ORDER BY x)
                                    FROM pg_catalog.unnest(v_antes || (_tabela || '|' || _coluna || '|' || _decisao)) AS x) THEN
      RAISE EXCEPTION 'lgpd_decisao_por_tabela: a lista nova não é a antiga mais a linha %', v_linha;
    END IF;
  END IF;
  SELECT p.proowner, p.proconfig, p.prosecdef, p.provolatile, p.proacl::text AS acl, p.proleakproof
    INTO v_pr_depois FROM pg_catalog.pg_proc AS p WHERE p.oid = v_oid;
  IF v_pr_depois IS DISTINCT FROM v_pr_antes THEN
    RAISE EXCEPTION 'lgpd_decisao_por_tabela: dono, search_path, SECURITY, volatilidade ou permissões mudaram';
  END IF;
END;
$$;
ALTER FUNCTION private.brizu_lgpd_decisao_ajusta(text, text, text, text, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_lgpd_decisao_ajusta(text, text, text, text, boolean)
  FROM PUBLIC, anon, authenticated, service_role;

SELECT private.brizu_lgpd_decisao_ajusta(
  'public.ficha_acessos', 'client_id', 'manter', '(''public.appointments'', ''client_id'', ''manter''),');

NOTIFY pgrst, 'reload schema';
COMMIT;
