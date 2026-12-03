-- Confirmação de envio de WhatsApp pela Sofia com botão e nonce de uso único.
--
-- Antes, a ferramenta send_whatsapp_message da Sofia enviava quando o modelo a
-- chamava com confirmed=true depois de um "sim" no histórico — e o histórico vem
-- do cliente, então um "sim" forjado bastava. Agora o modelo NUNCA envia:
--   * a ferramenta só gera a PRÉVIA: o servidor chama
--     brizu_sofia_emitir_confirmacao_envio, que grava aqui (loja, usuário,
--     conversa, destino, texto, hash do conteúdo, nonce aleatório, prazo de
--     10 minutos) e devolve o nonce;
--   * a tela mostra a prévia com o botão "Confirmar envio" (e "Cancelar"), que
--     manda só o nonce (mais a loja e a conversa abertas) a uma função de
--     servidor; ela chama brizu_sofia_consumir_confirmacao_envio, um
--     compara-e-troca atômico e de uso único que confere loja, usuário,
--     conversa, prazo e o hash do conteúdo gravado, e só então o servidor envia
--     o texto GRAVADO (nunca um texto vindo do cliente);
--   * reenvio do mesmo nonce é recusado sem enviar (já usado); dois consumos ao
--     mesmo tempo: o UPDATE com consumido_em IS NULL trava a linha, só um vence;
--   * "Cancelar" (brizu_sofia_cancelar_confirmacao_envio) queima o nonce;
--   * a mesma prévia pedida de novo (o modelo repetiu a ferramenta) reaproveita
--     o nonce pendente equivalente (mesma loja, pessoa, conversa e conteúdo);
--     se ele vence em menos de 1 minuto, é cancelado antes de emitir o novo:
--     nunca dois botões válidos para a mesma mensagem;
--   * um nonce consumido NUNCA volta a valer. Se o hub recusou antes de
--     qualquer POST (nada saiu), o servidor pede uma prévia NOVA pelo mesmo
--     caminho da emissão (sob a mesma trava), e a tela troca o nonce do cartão;
--   * a emissão RECUSA ('sofia_confirmacao_envio_em_andamento') enquanto houver
--     uma confirmação equivalente consumida cujo envio pode estar em voo ou ter
--     saído: trava do hub 'enviado', 'reservado', 'enviando' ou 'incerto' há
--     menos de 24 h (a mesma mensagem não sai duas vezes na mesma conversa num
--     dia; depois, um novo aviso igual, como outra confirmação de horário, vale)
--     (reservado velho pode ter postado sem gravar o desfecho), ou sem trava e
--     consumida há menos de 2 min (o servidor reserva logo depois de consumir).
--     Exceção explícita: o servidor, ao falhar o envio de um nonce, pede a
--     prévia nova passando esse nonce em _substitui_nonce; nesse ponto o envio
--     dele já terminou, então "sem trava" desse nonce quer dizer que nenhum
--     POST houve (o hub reserva a chave antes de qualquer POST). Trava 'falhou'
--     (nada saiu), reservado/enviando/incerto com mais de 24 h, ou sem trava há
--     mais de 2 min (o processo caiu antes de reservar): pode emitir de novo.
--     Assim nunca há duas confirmações capazes de enviar a mesma mensagem.
-- A pessoa precisa ser membro da loja com papel de gestão ou recepção (os
-- papéis que têm a ferramenta) ao emitir E ao consumir, e a conversa precisa ser
-- dela e da loja.
--
-- Tabela privada, sem grant para anon e authenticated; funções com search_path
-- fixo, só service_role (o servidor chama com service role, depois de autenticar
-- a pessoa pelo token).

-- tudo ou nada (o CI aplica com psql -f simples, sem transação em volta)
BEGIN;

CREATE TABLE IF NOT EXISTS private.sofia_confirmacoes_envio (
  nonce uuid PRIMARY KEY,
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  thread_id uuid NOT NULL REFERENCES public.sofia_threads(id) ON DELETE CASCADE,
  destino text NOT NULL CHECK (destino ~ '^[0-9]{8,15}$'),
  texto text NOT NULL CHECK (length(texto) BETWEEN 2 AND 1000),
  conteudo_hash text NOT NULL CHECK (conteudo_hash ~ '^[0-9a-f]{64}$'),
  criado_em timestamptz NOT NULL DEFAULT now(),
  vence_em timestamptz NOT NULL,
  consumido_em timestamptz,
  desfecho text CHECK (desfecho IN ('confirmado', 'cancelado')),
  CHECK ((consumido_em IS NULL) = (desfecho IS NULL)),
  CHECK (vence_em > criado_em)
);
CREATE INDEX IF NOT EXISTS sofia_confirmacoes_envio_usuario_idx
  ON private.sofia_confirmacoes_envio (user_id, criado_em DESC);
-- consultas da emissão e do consumo: a mesma prévia na mesma conversa
CREATE INDEX IF NOT EXISTS sofia_confirmacoes_envio_previa_idx
  ON private.sofia_confirmacoes_envio (thread_id, conteudo_hash, criado_em DESC);
REVOKE ALL ON TABLE private.sofia_confirmacoes_envio FROM PUBLIC, anon, authenticated;

COMMENT ON TABLE private.sofia_confirmacoes_envio IS
  'Prévias de WhatsApp da Sofia esperando o botão "Confirmar envio": nonce aleatório de uso único, vence em 10 min, preso a loja, usuário, conversa e hash do conteúdo. Só pelas funções brizu_sofia_*_confirmacao_envio (service_role).';

-- hash do conteúdo: sha256 de "<destino só dígitos>\n<texto>" em hex
CREATE OR REPLACE FUNCTION public.brizu_sofia_hash_conteudo_envio(_destino text, _texto text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'pg_catalog'
AS $$
  SELECT encode(
    pg_catalog.sha256(convert_to(regexp_replace(coalesce(_destino, ''), '[^0-9]', '', 'g')
                                 || E'\n' || coalesce(_texto, ''), 'UTF8')),
    'hex');
$$;

-- a pessoa pode usar a ferramenta nesta loja e a conversa é dela e da loja?
CREATE OR REPLACE FUNCTION public.brizu_sofia_pode_enviar_whatsapp(
  _shop_id uuid, _user_id uuid, _thread_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
  SELECT EXISTS (
           SELECT 1 FROM public.shop_members AS m
            WHERE m.shop_id = _shop_id AND m.user_id = _user_id
              AND m.role::text IN ('owner', 'admin', 'manager', 'reception'))
     AND EXISTS (
           SELECT 1 FROM public.sofia_threads AS t
            WHERE t.id = _thread_id AND t.user_id = _user_id AND t.shop_id = _shop_id);
$$;

-- Emite a confirmação (ao gerar a prévia). Devolve o nonce e o prazo.
CREATE OR REPLACE FUNCTION public.brizu_sofia_emitir_confirmacao_envio(
  _shop_id uuid, _user_id uuid, _thread_id uuid, _destino text, _texto text,
  _substitui_nonce uuid DEFAULT NULL)
RETURNS TABLE(nonce uuid, vence_em timestamptz, destino text, conteudo_hash text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_destino text := regexp_replace(coalesce(_destino, ''), '[^0-9]', '', 'g');
  v_nonce uuid := gen_random_uuid();
  v_vence timestamptz := now() + interval '10 minutes';
  v_hash text;
BEGIN
  IF _shop_id IS NULL OR _user_id IS NULL OR _thread_id IS NULL THEN
    RAISE EXCEPTION 'sofia_confirmacao_contexto_invalido' USING ERRCODE = '22023';
  END IF;
  IF v_destino !~ '^[0-9]{8,15}$' OR length(coalesce(_texto, '')) NOT BETWEEN 2 AND 1000 THEN
    RAISE EXCEPTION 'sofia_confirmacao_conteudo_invalido' USING ERRCODE = '22023';
  END IF;
  IF NOT public.brizu_sofia_pode_enviar_whatsapp(_shop_id, _user_id, _thread_id) THEN
    RAISE EXCEPTION 'sofia_confirmacao_sem_permissao' USING ERRCODE = '42501';
  END IF;
  v_hash := public.brizu_sofia_hash_conteudo_envio(v_destino, _texto);
  -- a mesma prévia de novo: reaproveita o nonce pendente (emissões simultâneas
  -- da mesma prévia esperam umas às outras nesta trava da transação)
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu-sofia-previa:' || _thread_id::text || ':' || v_hash, 0));
  -- um envio equivalente pode estar em voo ou ter saído: não emite outro
  IF EXISTS (
       SELECT 1
         FROM private.sofia_confirmacoes_envio AS c
         LEFT JOIN private.whatsapp_envios AS e
           ON e.shop_id = c.shop_id AND e.external_id = 'sofia-confirmacao:' || c.nonce::text
        WHERE c.shop_id = _shop_id AND c.user_id = _user_id AND c.thread_id = _thread_id
          AND c.conteudo_hash = v_hash AND c.desfecho = 'confirmado'
          AND (   (e.situacao IS NULL AND c.consumido_em > now() - interval '2 minutes'
                   AND c.nonce IS DISTINCT FROM _substitui_nonce
                   -- já substituída por uma prévia emitida DEPOIS do consumo dela:
                   -- essa emissão já provou que o envio dela tinha terminado
                   AND NOT EXISTS (
                         SELECT 1 FROM private.sofia_confirmacoes_envio AS n
                          WHERE n.thread_id = c.thread_id AND n.conteudo_hash = c.conteudo_hash
                            AND n.nonce <> c.nonce AND n.criado_em >= c.consumido_em))
               OR (e.situacao = 'enviado' AND e.atualizado_em > now() - interval '24 hours')
               OR (e.situacao IN ('reservado', 'enviando', 'incerto')
                   AND e.atualizado_em > now() - interval '24 hours'))) THEN
    RAISE EXCEPTION 'sofia_confirmacao_envio_em_andamento' USING ERRCODE = '55006';
  END IF;
  RETURN QUERY
    SELECT c.nonce, c.vence_em, c.destino, c.conteudo_hash
      FROM private.sofia_confirmacoes_envio AS c
     WHERE c.shop_id = _shop_id AND c.user_id = _user_id AND c.thread_id = _thread_id
       AND c.conteudo_hash = v_hash AND c.consumido_em IS NULL
       AND c.vence_em > now() + interval '1 minute'
     ORDER BY c.criado_em DESC
     LIMIT 1;
  IF FOUND THEN
    RETURN;
  END IF;
  -- um equivalente pendente perto do fim (menos de 1 min) é cancelado ANTES do
  -- novo: nunca dois nonces válidos para a mesma prévia
  UPDATE private.sofia_confirmacoes_envio AS c
     SET consumido_em = now(), desfecho = 'cancelado'
   WHERE c.shop_id = _shop_id AND c.user_id = _user_id AND c.thread_id = _thread_id
     AND c.conteudo_hash = v_hash AND c.consumido_em IS NULL;
  INSERT INTO private.sofia_confirmacoes_envio
    (nonce, shop_id, user_id, thread_id, destino, texto, conteudo_hash, vence_em)
  VALUES (v_nonce, _shop_id, _user_id, _thread_id, v_destino, _texto, v_hash, v_vence);
  RETURN QUERY SELECT v_nonce, v_vence, v_destino, v_hash;
END;
$$;

-- Consome a confirmação (botão "Confirmar envio"): uso único, compara-e-troca.
-- Devolve o conteúdo GRAVADO para o servidor enviar, ou o motivo da recusa:
--   'nao_encontrada' (não existe, ou é de outro usuário, loja ou conversa — o
--   mesmo motivo para não revelar nonces alheios), 'ja_usada', 'vencida',
--   'sem_permissao' (perdeu o papel na loja), 'conteudo_alterado' (o hash
--   gravado não confere com o conteúdo gravado).
-- Em 'ja_usada', devolve também o SUBSTITUTO: a confirmação pendente
-- equivalente (mesma loja, pessoa, conversa e conteúdo) que vale agora — a
-- prévia nova do "nada saiu" —, para a tela trocar o nonce depois de recarregar.
-- O consumo usa a MESMA trava consultiva da emissão (conversa + hash): emissão
-- e consumo da mesma prévia nunca se cruzam (sem a trava, uma emissão podia
-- ver o pendente antes de o consumo gravar e inserir outro nonce válido).
CREATE OR REPLACE FUNCTION public.brizu_sofia_consumir_confirmacao_envio(
  _nonce uuid, _shop_id uuid, _user_id uuid, _thread_id uuid)
RETURNS TABLE(ok boolean, motivo text, destino text, texto text, conteudo_hash text,
              substituto uuid, substituto_vence_em timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v private.sofia_confirmacoes_envio%ROWTYPE;
  v_hash text;
  v_sub uuid;
  v_sub_vence timestamptz;
BEGIN
  IF _nonce IS NULL OR _shop_id IS NULL OR _user_id IS NULL OR _thread_id IS NULL THEN
    RETURN QUERY SELECT false, 'nao_encontrada'::text, NULL::text, NULL::text, NULL::text, NULL::uuid, NULL::timestamptz;
    RETURN;
  END IF;

  -- a trava da prévia (a mesma da emissão) antes da trava da linha
  SELECT c.conteudo_hash INTO v_hash
    FROM private.sofia_confirmacoes_envio AS c
   WHERE c.nonce = _nonce
     AND c.shop_id = _shop_id AND c.user_id = _user_id AND c.thread_id = _thread_id;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'nao_encontrada'::text, NULL::text, NULL::text, NULL::text, NULL::uuid, NULL::timestamptz;
    RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu-sofia-previa:' || _thread_id::text || ':' || v_hash, 0));

  -- trava a linha: dois consumos ao mesmo tempo, o segundo espera e vê consumido
  SELECT c.* INTO v
    FROM private.sofia_confirmacoes_envio AS c
   WHERE c.nonce = _nonce
     AND c.shop_id = _shop_id AND c.user_id = _user_id AND c.thread_id = _thread_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'nao_encontrada'::text, NULL::text, NULL::text, NULL::text, NULL::uuid, NULL::timestamptz;
  ELSIF v.consumido_em IS NOT NULL THEN
    SELECT c.nonce, c.vence_em INTO v_sub, v_sub_vence
      FROM private.sofia_confirmacoes_envio AS c
     WHERE c.shop_id = _shop_id AND c.user_id = _user_id AND c.thread_id = _thread_id
       AND c.conteudo_hash = v.conteudo_hash AND c.consumido_em IS NULL
       AND c.vence_em > now() + interval '1 minute'
     ORDER BY c.criado_em DESC
     LIMIT 1;
    RETURN QUERY SELECT false, 'ja_usada'::text, NULL::text, NULL::text, NULL::text, v_sub, v_sub_vence;
  ELSIF v.vence_em <= now() THEN
    RETURN QUERY SELECT false, 'vencida'::text, NULL::text, NULL::text, NULL::text, NULL::uuid, NULL::timestamptz;
  ELSIF NOT public.brizu_sofia_pode_enviar_whatsapp(_shop_id, _user_id, _thread_id) THEN
    RETURN QUERY SELECT false, 'sem_permissao'::text, NULL::text, NULL::text, NULL::text, NULL::uuid, NULL::timestamptz;
  ELSIF v.conteudo_hash IS DISTINCT FROM public.brizu_sofia_hash_conteudo_envio(v.destino, v.texto) THEN
    RETURN QUERY SELECT false, 'conteudo_alterado'::text, NULL::text, NULL::text, NULL::text, NULL::uuid, NULL::timestamptz;
  ELSE
    -- compara-e-troca: só quem de fato marcou o consumo recebe o conteúdo
    UPDATE private.sofia_confirmacoes_envio AS c
       SET consumido_em = now(), desfecho = 'confirmado'
     WHERE c.nonce = _nonce AND c.consumido_em IS NULL;
    IF FOUND THEN
      RETURN QUERY SELECT true, NULL::text, v.destino, v.texto, v.conteudo_hash, NULL::uuid, NULL::timestamptz;
    ELSE
      RETURN QUERY SELECT false, 'ja_usada'::text, NULL::text, NULL::text, NULL::text, NULL::uuid, NULL::timestamptz;
    END IF;
  END IF;
END;
$$;

-- "Cancelar": queima o nonce sem enviar. true = cancelada agora.
CREATE OR REPLACE FUNCTION public.brizu_sofia_cancelar_confirmacao_envio(
  _nonce uuid, _shop_id uuid, _user_id uuid, _thread_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_hash text;
BEGIN
  -- a mesma trava da emissão e do consumo (nunca devolver um nonce cancelado)
  SELECT c.conteudo_hash INTO v_hash
    FROM private.sofia_confirmacoes_envio AS c
   WHERE c.nonce = _nonce
     AND c.shop_id = _shop_id AND c.user_id = _user_id AND c.thread_id = _thread_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu-sofia-previa:' || _thread_id::text || ':' || v_hash, 0));
  UPDATE private.sofia_confirmacoes_envio AS c
     SET consumido_em = now(), desfecho = 'cancelado'
   WHERE c.nonce = _nonce
     AND c.shop_id = _shop_id AND c.user_id = _user_id AND c.thread_id = _thread_id
     AND c.consumido_em IS NULL;
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_sofia_hash_conteudo_envio(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_sofia_pode_enviar_whatsapp(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_sofia_emitir_confirmacao_envio(uuid, uuid, uuid, text, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_sofia_consumir_confirmacao_envio(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_sofia_cancelar_confirmacao_envio(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_sofia_hash_conteudo_envio(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sofia_pode_enviar_whatsapp(uuid, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sofia_emitir_confirmacao_envio(uuid, uuid, uuid, text, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sofia_consumir_confirmacao_envio(uuid, uuid, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sofia_cancelar_confirmacao_envio(uuid, uuid, uuid, uuid) TO service_role;

COMMIT;
