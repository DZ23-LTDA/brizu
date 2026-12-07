-- Confirmação por botão das ações de escrita da Sofia na agenda: agendar,
-- cancelar e remarcar (mesma mecânica do envio de WhatsApp, 20261124001930).
--
-- Antes, as ferramentas book_appointment, cancel_appointment e
-- reschedule_appointment executavam quando o MODELO as chamava com
-- confirmed=true depois de um "sim" no histórico — e o histórico vem do
-- cliente, então um "sim" forjado (ou uma alucinação) bastava. Agora o modelo
-- NUNCA executa:
--   * a ferramenta só gera a PRÉVIA: o servidor normaliza o pedido (no
--     agendar, preço e duração do serviço CADASTRADO; o fim é o início + a
--     duração) e chama brizu_sofia_emitir_confirmacao_acao, que grava aqui
--     (loja, pessoa, conversa, contexto, ação, pedido normalizado, hash do
--     pedido, nonce aleatório, prazo de 10 minutos) e devolve o nonce;
--   * a tela mostra o resumo com "Confirmar" e "Cancelar", que mandam só o
--     nonce (mais a loja e a conversa abertas) a uma função de servidor; ela
--     chama brizu_sofia_consumir_confirmacao_acao (compara-e-troca atômico e
--     de uso único; confere loja, pessoa, conversa, prazo, o contexto ainda
--     válido e o hash do pedido gravado) e só então executa o pedido GRAVADO
--     (nunca um pedido vindo do cliente), pelas funções de agenda de sempre;
--   * o mesmo pedido pedido de novo (o modelo repetiu a ferramenta)
--     reaproveita o nonce pendente equivalente; um pendente quase vencido é
--     cancelado antes do novo: nunca dois botões válidos para o mesmo pedido;
--   * reuso do mesmo nonce é recusado sem executar ('ja_usada'); dois consumos
--     ao mesmo tempo: só um vence (trava consultiva da conversa + hash, a mesma
--     da emissão, e FOR UPDATE da linha);
--   * "Cancelar" (brizu_sofia_cancelar_confirmacao_acao) queima o nonce;
--   * o DESFECHO da execução fica gravado (brizu_sofia_registrar_resultado_acao):
--     clicar de novo num nonce já executado mostra o resultado real
--     ('ja_usada' + resultado). Um nonce consumido NUNCA é executado de novo:
--     sem desfecho há menos de 2 minutos -> 'em_andamento'; sem desfecho há
--     mais tempo (o processo caiu ou a resposta da agenda se perdeu) ->
--     'resultado_desconhecido': a tela pede para conferir na Agenda e, se não
--     aparecer, pedir à Sofia de novo (nada se repete sozinho).
-- Repetir uma ação já executada (novo nonce para o mesmo pedido, depois do
-- primeiro clique) cai nas regras da própria agenda: o mesmo horário já
-- ocupado dá slot_taken, um cancelamento repetido é recusado.
--
-- Contexto (quem a pessoa é nesta loja, decidido pelo servidor no chat):
--   'owner'     = membro com papel owner, admin ou manager;
--   'reception' = membro com papel reception;
--   'customer'  = cliente da loja pela conta (clients.auth_user_id).
-- Conferido ao emitir E ao consumir, junto com a conversa (da pessoa e da loja).
--
-- Tabela privada, sem grant para anon e authenticated; funções com
-- search_path fixo, só service_role (o servidor chama com service role,
-- depois de autenticar a pessoa pelo token).

-- tudo ou nada (o CI aplica com psql -f simples, sem transação em volta)
BEGIN;

CREATE TABLE IF NOT EXISTS private.sofia_confirmacoes_acao (
  nonce uuid PRIMARY KEY,
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  thread_id uuid NOT NULL REFERENCES public.sofia_threads(id) ON DELETE CASCADE,
  contexto text NOT NULL CHECK (contexto IN ('owner', 'reception', 'customer')),
  acao text NOT NULL CHECK (acao IN ('agendar', 'cancelar', 'remarcar')),
  pedido jsonb NOT NULL CHECK (jsonb_typeof(pedido) = 'object'),
  pedido_hash text NOT NULL CHECK (pedido_hash ~ '^[0-9a-f]{64}$'),
  criado_em timestamptz NOT NULL DEFAULT now(),
  vence_em timestamptz NOT NULL,
  consumido_em timestamptz,
  desfecho text CHECK (desfecho IN ('confirmado', 'cancelado')),
  resultado jsonb CHECK (resultado IS NULL OR jsonb_typeof(resultado) = 'object'),
  resultado_em timestamptz,
  CHECK ((consumido_em IS NULL) = (desfecho IS NULL)),
  CHECK ((resultado IS NULL) = (resultado_em IS NULL)),
  CHECK (resultado IS NULL OR desfecho = 'confirmado'),
  CHECK (vence_em > criado_em)
);
CREATE INDEX IF NOT EXISTS sofia_confirmacoes_acao_pedido_idx
  ON private.sofia_confirmacoes_acao (thread_id, pedido_hash, criado_em DESC);
REVOKE ALL ON TABLE private.sofia_confirmacoes_acao FROM PUBLIC, anon, authenticated;

COMMENT ON TABLE private.sofia_confirmacoes_acao IS
  'Prévias de agendar, cancelar e remarcar da Sofia esperando o botão "Confirmar": nonce aleatório de uso único, vence em 10 min, preso a loja, usuário, conversa, contexto e hash do pedido normalizado. Só pelas funções brizu_sofia_*_confirmacao_acao (service_role).';

-- hash do pedido: sha256 da ação + o jsonb normalizado (o texto canônico do
-- jsonb ordena as chaves)
CREATE OR REPLACE FUNCTION public.brizu_sofia_hash_pedido_acao(_acao text, _pedido jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $$
  SELECT encode(pg_catalog.sha256(convert_to(coalesce(_acao, '') || E'\n' || coalesce(_pedido::text, ''), 'UTF8')), 'hex');
$$;

-- a pessoa ainda está neste contexto na loja e a conversa é dela e da loja?
CREATE OR REPLACE FUNCTION public.brizu_sofia_contexto_da_acao_valido(
  _shop_id uuid, _user_id uuid, _thread_id uuid, _contexto text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT EXISTS (
           SELECT 1 FROM public.sofia_threads AS t
            WHERE t.id = _thread_id AND t.user_id = _user_id AND t.shop_id = _shop_id)
     AND CASE _contexto
           WHEN 'owner' THEN EXISTS (
             SELECT 1 FROM public.shop_members AS m
              WHERE m.shop_id = _shop_id AND m.user_id = _user_id
                AND m.role::text IN ('owner', 'admin', 'manager'))
           WHEN 'reception' THEN EXISTS (
             SELECT 1 FROM public.shop_members AS m
              WHERE m.shop_id = _shop_id AND m.user_id = _user_id
                AND m.role::text = 'reception')
           WHEN 'customer' THEN EXISTS (
             SELECT 1 FROM public.clients AS c
              WHERE c.shop_id = _shop_id AND c.auth_user_id = _user_id)
           ELSE false
         END;
$$;

-- Emite a confirmação (ao gerar a prévia). Devolve o nonce e o prazo.
CREATE OR REPLACE FUNCTION public.brizu_sofia_emitir_confirmacao_acao(
  _shop_id uuid, _user_id uuid, _thread_id uuid, _contexto text, _acao text, _pedido jsonb)
RETURNS TABLE(nonce uuid, vence_em timestamptz, pedido_hash text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_hash text;
BEGIN
  IF _shop_id IS NULL OR _user_id IS NULL OR _thread_id IS NULL THEN
    RAISE EXCEPTION 'sofia_acao_contexto_invalido' USING ERRCODE = '22023';
  END IF;
  IF _acao IS NULL OR _acao NOT IN ('agendar', 'cancelar', 'remarcar')
     OR _contexto IS NULL OR _contexto NOT IN ('owner', 'reception', 'customer')
     OR _pedido IS NULL OR jsonb_typeof(_pedido) <> 'object' OR length(_pedido::text) > 4000 THEN
    RAISE EXCEPTION 'sofia_acao_pedido_invalido' USING ERRCODE = '22023';
  END IF;
  IF NOT public.brizu_sofia_contexto_da_acao_valido(_shop_id, _user_id, _thread_id, _contexto) THEN
    RAISE EXCEPTION 'sofia_acao_sem_permissao' USING ERRCODE = '42501';
  END IF;
  v_hash := public.brizu_sofia_hash_pedido_acao(_acao, _pedido);
  -- o mesmo pedido de novo: reaproveita o nonce pendente (emissões e consumos
  -- da mesma prévia esperam uns aos outros nesta trava da transação)
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu-sofia-acao:' || _thread_id::text || ':' || v_hash, 0));
  RETURN QUERY
    SELECT c.nonce, c.vence_em, c.pedido_hash
      FROM private.sofia_confirmacoes_acao AS c
     WHERE c.shop_id = _shop_id AND c.user_id = _user_id AND c.thread_id = _thread_id
       AND c.contexto = _contexto AND c.pedido_hash = v_hash AND c.consumido_em IS NULL
       AND c.vence_em > now() + interval '1 minute'
     ORDER BY c.criado_em DESC
     LIMIT 1;
  IF FOUND THEN
    RETURN;
  END IF;
  -- um equivalente pendente perto do fim é cancelado ANTES do novo: nunca dois
  -- nonces válidos para o mesmo pedido
  UPDATE private.sofia_confirmacoes_acao AS c
     SET consumido_em = now(), desfecho = 'cancelado'
   WHERE c.shop_id = _shop_id AND c.user_id = _user_id AND c.thread_id = _thread_id
     AND c.contexto = _contexto AND c.pedido_hash = v_hash AND c.consumido_em IS NULL;
  RETURN QUERY
    INSERT INTO private.sofia_confirmacoes_acao
      (nonce, shop_id, user_id, thread_id, contexto, acao, pedido, pedido_hash, vence_em)
    VALUES (gen_random_uuid(), _shop_id, _user_id, _thread_id, _contexto, _acao, _pedido, v_hash,
            now() + interval '10 minutes')
    RETURNING sofia_confirmacoes_acao.nonce, sofia_confirmacoes_acao.vence_em,
              sofia_confirmacoes_acao.pedido_hash;
END;
$$;

-- Consome a confirmação (botão "Confirmar"): uso único, compara-e-troca.
-- Devolve o pedido GRAVADO para o servidor executar, ou o motivo da recusa:
--   'nao_encontrada' (não existe, ou é de outro usuário, loja ou conversa — o
--   mesmo motivo para não revelar nonces alheios), 'ja_usada', 'vencida',
--   'sem_permissao' (perdeu o contexto na loja), 'pedido_alterado' (o hash
--   gravado não confere com o pedido gravado), 'em_andamento' (executada há
--   menos de 2 min, ainda sem resultado), 'resultado_desconhecido' (executada
--   há mais tempo e sem resultado: nunca executa de novo). Em 'ja_usada',
--   devolve o resultado gravado, quando houver.
CREATE OR REPLACE FUNCTION public.brizu_sofia_consumir_confirmacao_acao(
  _nonce uuid, _shop_id uuid, _user_id uuid, _thread_id uuid)
RETURNS TABLE(ok boolean, motivo text, contexto text, acao text, pedido jsonb,
              resultado jsonb)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v private.sofia_confirmacoes_acao%ROWTYPE;
  v_hash text;
BEGIN
  IF _nonce IS NULL OR _shop_id IS NULL OR _user_id IS NULL OR _thread_id IS NULL THEN
    RETURN QUERY SELECT false, 'nao_encontrada'::text, NULL::text, NULL::text, NULL::jsonb, NULL::jsonb;
    RETURN;
  END IF;

  -- a trava da prévia (a mesma da emissão) antes da trava da linha
  SELECT c.pedido_hash INTO v_hash
    FROM private.sofia_confirmacoes_acao AS c
   WHERE c.nonce = _nonce
     AND c.shop_id = _shop_id AND c.user_id = _user_id AND c.thread_id = _thread_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'nao_encontrada'::text, NULL::text, NULL::text, NULL::jsonb, NULL::jsonb;
    RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu-sofia-acao:' || _thread_id::text || ':' || v_hash, 0));

  SELECT c.* INTO v
    FROM private.sofia_confirmacoes_acao AS c
   WHERE c.nonce = _nonce
     AND c.shop_id = _shop_id AND c.user_id = _user_id AND c.thread_id = _thread_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'nao_encontrada'::text, NULL::text, NULL::text, NULL::jsonb, NULL::jsonb;
  ELSIF v.consumido_em IS NOT NULL THEN
    IF v.desfecho = 'confirmado' AND v.resultado IS NULL THEN
      -- nunca executa de novo: em andamento, ou o desfecho se perdeu
      RETURN QUERY SELECT false,
        CASE WHEN v.consumido_em > now() - interval '2 minutes'
             THEN 'em_andamento' ELSE 'resultado_desconhecido' END::text,
        NULL::text, v.acao, NULL::jsonb, NULL::jsonb;
    ELSE
      RETURN QUERY SELECT false, 'ja_usada'::text, NULL::text, v.acao, NULL::jsonb, v.resultado;
    END IF;
  ELSIF v.vence_em <= now() THEN
    RETURN QUERY SELECT false, 'vencida'::text, NULL::text, NULL::text, NULL::jsonb, NULL::jsonb;
  ELSIF NOT public.brizu_sofia_contexto_da_acao_valido(_shop_id, _user_id, _thread_id, v.contexto) THEN
    RETURN QUERY SELECT false, 'sem_permissao'::text, NULL::text, NULL::text, NULL::jsonb, NULL::jsonb;
  ELSIF v.pedido_hash IS DISTINCT FROM public.brizu_sofia_hash_pedido_acao(v.acao, v.pedido) THEN
    RETURN QUERY SELECT false, 'pedido_alterado'::text, NULL::text, NULL::text, NULL::jsonb, NULL::jsonb;
  ELSE
    -- compara-e-troca: só quem de fato marcou o consumo recebe o pedido
    UPDATE private.sofia_confirmacoes_acao AS c
       SET consumido_em = now(), desfecho = 'confirmado'
     WHERE c.nonce = _nonce AND c.consumido_em IS NULL;
    IF FOUND THEN
      RETURN QUERY SELECT true, NULL::text, v.contexto, v.acao, v.pedido, NULL::jsonb;
    ELSE
      RETURN QUERY SELECT false, 'ja_usada'::text, NULL::text, NULL::text, NULL::jsonb, NULL::jsonb;
    END IF;
  END IF;
END;
$$;

-- "Cancelar": queima o nonce sem executar. true = cancelada agora.
CREATE OR REPLACE FUNCTION public.brizu_sofia_cancelar_confirmacao_acao(
  _nonce uuid, _shop_id uuid, _user_id uuid, _thread_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_hash text;
BEGIN
  SELECT c.pedido_hash INTO v_hash
    FROM private.sofia_confirmacoes_acao AS c
   WHERE c.nonce = _nonce
     AND c.shop_id = _shop_id AND c.user_id = _user_id AND c.thread_id = _thread_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu-sofia-acao:' || _thread_id::text || ':' || v_hash, 0));
  UPDATE private.sofia_confirmacoes_acao AS c
     SET consumido_em = now(), desfecho = 'cancelado'
   WHERE c.nonce = _nonce
     AND c.shop_id = _shop_id AND c.user_id = _user_id AND c.thread_id = _thread_id
     AND c.consumido_em IS NULL;
  RETURN FOUND;
END;
$$;

-- Grava o desfecho da execução (uma vez). true = gravado agora.
CREATE OR REPLACE FUNCTION public.brizu_sofia_registrar_resultado_acao(
  _nonce uuid, _shop_id uuid, _user_id uuid, _thread_id uuid, _resultado jsonb)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF _resultado IS NULL OR jsonb_typeof(_resultado) <> 'object' OR length(_resultado::text) > 2000 THEN
    RAISE EXCEPTION 'sofia_acao_resultado_invalido' USING ERRCODE = '22023';
  END IF;
  UPDATE private.sofia_confirmacoes_acao AS c
     SET resultado = _resultado, resultado_em = now()
   WHERE c.nonce = _nonce
     AND c.shop_id = _shop_id AND c.user_id = _user_id AND c.thread_id = _thread_id
     AND c.desfecho = 'confirmado' AND c.resultado IS NULL;
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_sofia_hash_pedido_acao(text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_sofia_contexto_da_acao_valido(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_sofia_emitir_confirmacao_acao(uuid, uuid, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_sofia_consumir_confirmacao_acao(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_sofia_cancelar_confirmacao_acao(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_sofia_registrar_resultado_acao(uuid, uuid, uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_sofia_hash_pedido_acao(text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sofia_contexto_da_acao_valido(uuid, uuid, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sofia_emitir_confirmacao_acao(uuid, uuid, uuid, text, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sofia_consumir_confirmacao_acao(uuid, uuid, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sofia_cancelar_confirmacao_acao(uuid, uuid, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sofia_registrar_resultado_acao(uuid, uuid, uuid, uuid, jsonb) TO service_role;

COMMIT;
