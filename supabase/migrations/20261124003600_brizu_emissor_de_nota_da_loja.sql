-- O emissor de nota fiscal do estabelecimento (R66, fatia 2).
--
-- Cada estabelecimento usa a conta e a chave DELE no emissor. A chave chega aqui já cifrada pelo servidor, com o
-- estabelecimento, o emissor e o ambiente dentro do conteúdo cifrado: copiada para outra linha, não abre. Nada disto
-- é lido nem escrito pela API: só o servidor, pelas funções abaixo, e cada uma confere de novo quem pede.
--
--  - dona, sócia e administração cadastram, testam e trocam; só dona e sócia removem;
--  - toda troca gera outra versao: teste, troca ou remoção pedidos sobre a chave antiga não valem para a nova;
--  - cadastrar, trocar, testar e remover pedem a confirmação extra da 20261124003415. Enquanto a nota não é ligada a ela, o servidor
--    recusa (src/lib/fiscal/confirmacao-extra.server.ts), e nenhuma chave entra aqui;
--  - só o ambiente de testes existe aqui. A emissão de verdade depende da 20261124003453 e abre em migração própria.
--
-- Sem linha em brizu_emissor_da_loja, nada muda no estabelecimento: é o estado de todos hoje.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE private.brizu_emissor_da_loja (
  shop_id uuid PRIMARY KEY REFERENCES public.shops(id) ON DELETE CASCADE,
  emissor text NOT NULL CHECK (emissor IN ('motor_brizu', 'contora', 'opennota_wtl')),
  ambiente text NOT NULL DEFAULT 'homologacao' CHECK (ambiente = 'homologacao'),
  chave_cifrada text NOT NULL CHECK (chave_cifrada LIKE 'enc1:%'),
  final_da_chave text NOT NULL CHECK (char_length(final_da_chave) = 4),
  versao uuid NOT NULL DEFAULT gen_random_uuid(),
  gravada_em timestamptz NOT NULL DEFAULT now(),
  -- o último teste desta versao: sem testada_em, ainda não foi testada; motivo nulo, deu certo
  testada_em timestamptz,
  motivo text,
  -- com que CNPJ e código de serviço o emissor respondeu no teste que deu certo
  cnpj_conferido text,
  codigo_no_emissor text CHECK (codigo_no_emissor ~ '^[0-9]{6}$'),
  CHECK (testada_em IS NOT NULL OR (motivo IS NULL AND cnpj_conferido IS NULL AND codigo_no_emissor IS NULL)),
  CHECK (testada_em IS NULL OR motivo IS NOT NULL OR (cnpj_conferido IS NOT NULL AND codigo_no_emissor IS NOT NULL))
);
COMMENT ON TABLE private.brizu_emissor_da_loja IS
  'Emissor de nota fiscal e chave cifrada de cada estabelecimento (20261124003600). Só o servidor, pelas funções brizu_emissor_*.';

-- feito_por é uuid sem chave estrangeira, de propósito: excluir a conta não apaga o registro de quem mexeu na chave
CREATE TABLE private.brizu_emissor_historico (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  quando timestamptz NOT NULL DEFAULT now(),
  feito_por uuid NOT NULL,
  acao text NOT NULL CHECK (acao IN ('cadastrou', 'trocou', 'removeu')),
  emissor text NOT NULL,
  final_da_chave text NOT NULL
);
COMMENT ON TABLE private.brizu_emissor_historico IS
  'Quem cadastrou, trocou ou removeu a chave do emissor de nota (20261124003600). Nunca guarda a chave.';
CREATE INDEX brizu_emissor_historico_da_loja ON private.brizu_emissor_historico (shop_id, id DESC);

CREATE TABLE private.brizu_servico_na_nota (
  service_id uuid PRIMARY KEY REFERENCES public.services(id) ON DELETE CASCADE,
  -- "Como aparece na nota"; nulo = o nome do serviço
  texto text CHECK (btrim(texto) <> '' AND char_length(texto) <= 200),
  -- código de tributação nacional; nulo = o que está no emissor
  codigo text CHECK (codigo ~ '^[0-9]{6}$'),
  CHECK (texto IS NOT NULL OR codigo IS NOT NULL)
);
COMMENT ON TABLE private.brizu_servico_na_nota IS
  'Texto e código de cada serviço na nota fiscal (20261124003600). Só o servidor, pelas funções brizu_emissor_ver e brizu_servico_na_nota_gravar.';

REVOKE ALL ON TABLE private.brizu_emissor_da_loja, private.brizu_emissor_historico, private.brizu_servico_na_nota
  FROM PUBLIC, anon, authenticated, service_role;

-- O CNPJ do cadastro sem máscara, para comparar com o do emissor.
CREATE FUNCTION private.brizu_cnpj_da_loja(_shop_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT nullif(regexp_replace(upper(s.cnpj), '[^0-9A-Z]', '', 'g'), '') FROM public.shops s WHERE s.id = _shop_id;
$$;
REVOKE ALL ON FUNCTION private.brizu_cnpj_da_loja(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- O que a tela mostra. Nunca traz a chave, nem cifrada. Nulo para quem não configura.
CREATE FUNCTION public.brizu_emissor_ver(_shop_id uuid, _quem uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT jsonb_build_object(
    'pode_remover', public.brizu_dona_da_loja(_shop_id, _quem),
    'tem_cnpj', private.brizu_cnpj_da_loja(_shop_id) IS NOT NULL,
    'emissor', (
      SELECT jsonb_build_object(
               'emissor', e.emissor, 'final', e.final_da_chave, 'versao', e.versao, 'gravada_em', e.gravada_em,
               'testada_em', e.testada_em, 'motivo', e.motivo, 'codigo', e.codigo_no_emissor,
               'cnpj_mudou', e.cnpj_conferido IS NOT NULL
                             AND e.cnpj_conferido IS DISTINCT FROM private.brizu_cnpj_da_loja(_shop_id))
        FROM private.brizu_emissor_da_loja e WHERE e.shop_id = _shop_id),
    'historico', coalesce((
      SELECT jsonb_agg(jsonb_build_object('quando', h.quando, 'quem', p.full_name, 'acao', h.acao, 'final', h.final_da_chave)
                       ORDER BY h.id DESC)
        FROM (SELECT * FROM private.brizu_emissor_historico x WHERE x.shop_id = _shop_id ORDER BY x.id DESC LIMIT 10) h
        LEFT JOIN public.profiles p ON p.id = h.feito_por), '[]'::jsonb),
    'servicos', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', s.id, 'nome', s.name, 'texto', n.texto, 'codigo', n.codigo)
                       ORDER BY s.name, s.id)
        FROM public.services s
        LEFT JOIN private.brizu_servico_na_nota n ON n.service_id = s.id
       WHERE s.shop_id = _shop_id AND s.active), '[]'::jsonb))
   WHERE public.is_shop_owner(_shop_id, _quem);
$$;

-- Cadastra (_versao nula) ou troca a chave. 'mudou' = outra pessoa mexeu enquanto a tela estava aberta.
CREATE FUNCTION public.brizu_emissor_gravar(
  _shop_id uuid, _quem uuid, _emissor text, _chave_cifrada text, _final text, _versao uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF public.is_shop_owner(_shop_id, _quem) IS NOT TRUE THEN
    RETURN 'sem_permissao';
  END IF;
  IF _versao IS NULL THEN
    INSERT INTO private.brizu_emissor_da_loja (shop_id, emissor, chave_cifrada, final_da_chave)
    VALUES (_shop_id, _emissor, _chave_cifrada, _final)
    ON CONFLICT (shop_id) DO NOTHING;
  ELSE
    UPDATE private.brizu_emissor_da_loja e
       SET emissor = _emissor, chave_cifrada = _chave_cifrada, final_da_chave = _final, versao = gen_random_uuid(),
           gravada_em = now(), testada_em = NULL, motivo = NULL, cnpj_conferido = NULL, codigo_no_emissor = NULL
     WHERE e.shop_id = _shop_id AND e.versao = _versao;
  END IF;
  IF NOT FOUND THEN
    RETURN 'mudou';
  END IF;
  INSERT INTO private.brizu_emissor_historico (shop_id, feito_por, acao, emissor, final_da_chave)
  VALUES (_shop_id, _quem, CASE WHEN _versao IS NULL THEN 'cadastrou' ELSE 'trocou' END, _emissor, _final);
  RETURN 'ok';
END;
$$;

-- A chave cifrada, para o servidor testar. Sem linha para quem não configura e para quem não cadastrou.
CREATE FUNCTION public.brizu_emissor_para_testar(_shop_id uuid, _quem uuid)
RETURNS TABLE(emissor text, ambiente text, chave_cifrada text, versao uuid, cnpj text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT e.emissor, e.ambiente, e.chave_cifrada, e.versao, private.brizu_cnpj_da_loja(_shop_id)
    FROM private.brizu_emissor_da_loja e
   WHERE e.shop_id = _shop_id AND public.is_shop_owner(_shop_id, _quem);
$$;

-- O resultado do teste. _motivo nulo = deu certo. Só vale para a chave que foi testada (_versao).
CREATE FUNCTION public.brizu_emissor_testado(
  _shop_id uuid, _quem uuid, _versao uuid, _motivo text, _cnpj text, _codigo text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  UPDATE private.brizu_emissor_da_loja e
     SET testada_em = now(), motivo = _motivo,
         cnpj_conferido = CASE WHEN _motivo IS NULL THEN _cnpj END,
         codigo_no_emissor = CASE WHEN _motivo IS NULL THEN _codigo END
   WHERE e.shop_id = _shop_id AND e.versao = _versao AND public.is_shop_owner(_shop_id, _quem);
  RETURN FOUND;
END;
$$;

CREATE FUNCTION public.brizu_emissor_remover(_shop_id uuid, _quem uuid, _versao uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_e private.brizu_emissor_da_loja%ROWTYPE;
BEGIN
  IF public.brizu_dona_da_loja(_shop_id, _quem) IS NOT TRUE THEN
    RETURN 'sem_permissao';
  END IF;
  DELETE FROM private.brizu_emissor_da_loja e WHERE e.shop_id = _shop_id AND e.versao = _versao RETURNING * INTO v_e;
  IF NOT FOUND THEN
    RETURN 'mudou';
  END IF;
  INSERT INTO private.brizu_emissor_historico (shop_id, feito_por, acao, emissor, final_da_chave)
  VALUES (_shop_id, _quem, 'removeu', v_e.emissor, v_e.final_da_chave);
  RETURN 'ok';
END;
$$;

-- Texto e código de um serviço na nota. Os dois nulos = volta ao padrão. Serviço de outro estabelecimento responde
-- como inexistente.
CREATE FUNCTION public.brizu_servico_na_nota_gravar(_shop_id uuid, _quem uuid, _service_id uuid, _texto text, _codigo text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF public.is_shop_owner(_shop_id, _quem) IS NOT TRUE THEN
    RETURN 'sem_permissao';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.services s WHERE s.id = _service_id AND s.shop_id = _shop_id) THEN
    RETURN 'nao_encontrado';
  END IF;
  IF _texto IS NULL AND _codigo IS NULL THEN
    DELETE FROM private.brizu_servico_na_nota n WHERE n.service_id = _service_id;
  ELSE
    INSERT INTO private.brizu_servico_na_nota (service_id, texto, codigo) VALUES (_service_id, _texto, _codigo)
    ON CONFLICT (service_id) DO UPDATE SET texto = excluded.texto, codigo = excluded.codigo;
  END IF;
  RETURN 'ok';
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_emissor_ver(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_emissor_gravar(uuid, uuid, text, text, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_emissor_para_testar(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_emissor_testado(uuid, uuid, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_emissor_remover(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_servico_na_nota_gravar(uuid, uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_emissor_ver(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_emissor_gravar(uuid, uuid, text, text, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_emissor_para_testar(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_emissor_testado(uuid, uuid, uuid, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_emissor_remover(uuid, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_servico_na_nota_gravar(uuid, uuid, uuid, text, text) TO service_role;

COMMIT;

NOTIFY pgrst, 'reload schema';
