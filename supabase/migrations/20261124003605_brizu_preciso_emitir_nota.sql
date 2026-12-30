-- "Preciso emitir nota?" e o profissional parceiro (R66, fatia 5).
--
--  - O estabelecimento diz em que pé está com a nota e se trabalha com profissional parceiro (contrato da Lei 12.592).
--  - Com parceiro, a nota separa a parte de cada um, e o app ainda não faz isso: a comanda não emite. Quem não respondeu e tem
--    mais de um profissional ativo responde antes da primeira nota. A trava fica no pedido da nota, não só na tela, e a nota que
--    já estava na fila espera a resposta: não sai nem se perde.
--  - A nota já emitida não muda com a resposta. A que a rotina já tinha reservado quando veio o "sim" ainda pode sair: a
--    janela vai da reserva até o envio. brizu_nota_resposta_ver diz qual saiu, para a dona decidir se cancela.
--  - Emissão de verdade só liga para quem respondeu que não trabalha com parceiro: o banco recusa qualquer outro caminho.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE private.brizu_nota_respostas (
  shop_id uuid PRIMARY KEY REFERENCES public.shops(id) ON DELETE CASCADE,
  situacao text CHECK (situacao IN ('ja_emito', 'quero_emitir', 'nao_sei')),
  -- nulo: não respondeu
  parceiro boolean,
  -- quando esta resposta sobre parceiro passou a valer
  parceiro_em timestamptz,
  respondida_em timestamptz NOT NULL DEFAULT now(),
  respondida_por uuid REFERENCES auth.users(id) ON DELETE SET NULL
);
COMMENT ON TABLE private.brizu_nota_respostas IS
  'O que o estabelecimento respondeu sobre nota fiscal e profissional parceiro (20261124003605). Só o servidor, por brizu_nota_resposta_ver e brizu_nota_resposta_gravar.';
REVOKE ALL ON TABLE private.brizu_nota_respostas FROM PUBLIC, anon, authenticated, service_role;

-- Mais de um profissional ativo e nenhuma resposta sobre parceiro
CREATE FUNCTION private.brizu_falta_parceiro(_shop_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT NOT EXISTS (SELECT 1 FROM private.brizu_nota_respostas r WHERE r.shop_id = _shop_id AND r.parceiro IS NOT NULL)
     AND (SELECT count(*) FROM public.professionals p WHERE p.shop_id = _shop_id AND p.active) > 1;
$$;
REVOKE ALL ON FUNCTION private.brizu_falta_parceiro(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- As duas recusas novas entram na definição EM VIGOR. "responda_parceiro" é a última: não esconde nenhuma outra.
DO $conta$
DECLARE
  v_antes text := pg_get_functiondef('private.brizu_nota_conta(uuid)'::regprocedure);
  v_inicio constant text := E'\n    WHEN v_codigo IS NULL THEN ''falta_configurar''';
  v_fim constant text := E'p.refunded_cents > 0) THEN ''houve_devolucao''';
BEGIN
  IF length(v_antes) - length(replace(v_antes, v_inicio, '')) <> length(v_inicio)
     OR length(v_antes) - length(replace(v_antes, v_fim, '')) <> length(v_fim) THEN
    RAISE EXCEPTION '20261124003605: private.brizu_nota_conta() mudou de forma. Nada mudou; acerte as âncoras desta migração';
  END IF;
  EXECUTE replace(replace(v_antes, v_inicio,
    E'\n    WHEN EXISTS (SELECT 1 FROM private.brizu_nota_respostas r WHERE r.shop_id = c.shop_id AND r.parceiro) THEN ''parceiro'''
    || v_inicio),
    v_fim, v_fim ||
    E'\n    WHEN private.brizu_falta_parceiro(c.shop_id) THEN ''responda_parceiro''');
END $conta$;

-- A nota que espera a resposta não é reservada; a que o emissor já conhece continua sendo conferida
DO $fila$
DECLARE
  v_antes text := pg_get_functiondef('public.brizu_notas_reservar(integer)'::regprocedure);
  v_ancora constant text := E'\n       AND (n.estado <> ''na_fila'' OR s.suspensa_em IS NULL)';
BEGIN
  IF length(v_antes) - length(replace(v_antes, v_ancora, '')) <> length(v_ancora) THEN
    RAISE EXCEPTION '20261124003605: public.brizu_notas_reservar() mudou de forma. Nada mudou; acerte a âncora desta migração';
  END IF;
  EXECUTE replace(v_antes, v_ancora, v_ancora ||
    E'\n       AND (n.estado <> ''na_fila'' OR n.id_no_emissor IS NOT NULL OR NOT private.brizu_falta_parceiro(n.shop_id))');
END $fila$;

-- Igual à da 20261124003601, com uma diferença: a pergunta que ficou por responder não invalida a nota que já estava na fila.
-- Ela não sai: brizu_notas_reservar a deixa esperando
CREATE OR REPLACE FUNCTION private.brizu_nota_ainda_vale(_comanda_id uuid, _valor_centavos integer)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT CASE WHEN q.recusa IS NULL OR q.recusa = 'responda_parceiro' THEN q.valor_centavos = _valor_centavos
              ELSE q.recusa IN ('suspensa', 'falta_configurar') END
    FROM private.brizu_nota_conta(_comanda_id) q;
$$;

-- Quem configura o emissor: dona, sócia e administração. Nulo para os outros.
CREATE FUNCTION public.brizu_nota_resposta_ver(_shop_id uuid, _quem uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT jsonb_build_object(
    'situacao', r.situacao, 'parceiro', r.parceiro,
    'falta_parceiro', private.brizu_falta_parceiro(s.id),
    'tem_emitida', EXISTS (SELECT 1 FROM private.brizu_notas n WHERE n.shop_id = s.id AND n.estado = 'emitida'),
    'com_o_emissor', (SELECT count(*) FROM private.brizu_notas n
                       WHERE n.shop_id = s.id AND (n.estado IN ('enviando', 'conferindo')
                                                   OR (n.estado = 'na_fila' AND n.id_no_emissor IS NOT NULL))),
    -- com parceiro, só sai depois da resposta a que já estava reservada
    'sairam_depois', coalesce((
      SELECT jsonb_agg(jsonb_build_object('comanda_id', x.comanda_id, 'emitida_em', x.emitida_em) ORDER BY x.emitida_em DESC, x.id)
        FROM (SELECT n.id, n.comanda_id, n.emitida_em FROM private.brizu_notas n
               WHERE n.shop_id = s.id AND n.estado = 'emitida' AND r.parceiro AND n.emitida_em >= r.parceiro_em
               ORDER BY n.emitida_em DESC, n.id LIMIT 20) x), '[]'::jsonb))
    FROM public.shops s LEFT JOIN private.brizu_nota_respostas r ON r.shop_id = s.id
   WHERE s.id = _shop_id AND public.is_shop_owner(_shop_id, _quem);
$$;

-- Grava uma resposta de cada vez: o que vem nulo fica como estava.
CREATE FUNCTION public.brizu_nota_resposta_gravar(_shop_id uuid, _quem uuid, _situacao text, _parceiro boolean)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF public.is_shop_owner(_shop_id, _quem) IS NOT TRUE THEN
    RETURN false;
  END IF;
  IF _situacao IS NULL AND _parceiro IS NULL THEN
    RAISE EXCEPTION 'nenhuma resposta' USING ERRCODE = '22023';
  END IF;
  INSERT INTO private.brizu_nota_respostas AS r (shop_id, situacao, parceiro, parceiro_em, respondida_por)
  VALUES (_shop_id, _situacao, _parceiro, CASE WHEN _parceiro IS NOT NULL THEN now() END, _quem)
  ON CONFLICT (shop_id) DO UPDATE
     SET situacao = coalesce(excluded.situacao, r.situacao), parceiro = coalesce(excluded.parceiro, r.parceiro),
         -- repetir a mesma resposta não muda desde quando ela vale
         parceiro_em = CASE WHEN excluded.parceiro IS DISTINCT FROM r.parceiro THEN coalesce(excluded.parceiro_em, r.parceiro_em)
                            ELSE r.parceiro_em END,
         respondida_em = now(), respondida_por = excluded.respondida_por;
  RETURN true;
END;
$$;

-- Hoje a tabela só aceita o ambiente de testes. Quem um dia abrir o de verdade encontra esta conferência no caminho. Só confere
-- ao ligar: quem passar a ter parceiro depois para de emitir no pedido, e ainda pode trocar ou testar a chave
CREATE FUNCTION private.brizu_producao_exige_resposta()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF NEW.ambiente <> 'homologacao'
     AND (TG_OP = 'INSERT' OR NEW.ambiente IS DISTINCT FROM OLD.ambiente OR NEW.shop_id IS DISTINCT FROM OLD.shop_id)
     AND NOT EXISTS (SELECT 1 FROM private.brizu_nota_respostas r WHERE r.shop_id = NEW.shop_id AND r.parceiro IS FALSE) THEN
    RAISE EXCEPTION 'A emissão de verdade só liga para quem respondeu que não trabalha com profissional parceiro'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER brizu_producao_exige_resposta BEFORE INSERT OR UPDATE ON private.brizu_emissor_da_loja
  FOR EACH ROW EXECUTE FUNCTION private.brizu_producao_exige_resposta();

REVOKE ALL ON FUNCTION private.brizu_producao_exige_resposta() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_nota_resposta_ver(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_nota_resposta_gravar(uuid, uuid, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_nota_resposta_ver(uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_nota_resposta_gravar(uuid, uuid, text, boolean) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
