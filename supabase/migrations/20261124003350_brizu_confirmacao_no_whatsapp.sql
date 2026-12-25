-- Confirmação no WhatsApp pelo programa, e não pelo modelo (R64).
--
-- Antes, as ferramentas create_appointment, reschedule_appointment e
-- cancel_appointment da Sofia do WhatsApp executavam na hora em que o MODELO as
-- chamava; o "só depois do sim" era uma frase do texto de instruções. Um erro do
-- modelo, ou um texto do cliente que o convencesse, marcava, mudava ou cancelava
-- sem ninguém ter confirmado. Agora:
--   * a ferramenta só PROPÕE: o servidor confere o pedido, grava aqui e manda ele
--     mesmo o resumo (serviço, profissional, dia, hora e preço);
--   * brizu_sofia_proposta_enviada marca a proposta com a mensagem que de fato
--     SAIU: gravada e não enviada, ela não vale;
--   * brizu_sofia_proposta_consumir troca UM "sim" do cliente pelo pedido
--     GRAVADO, uma vez só (trava da conversa e da linha). O programa diz quais
--     mensagens são só confirmação; o banco confere que não chegou nenhuma outra;
--   * brizu_sofia_proposta_agir faz cada item confirmado, conferindo de novo, com o
--     horário preso, que ele ainda está como o cliente viu.
-- O "sim" não vale quando a última pergunta ao cliente foi outra (lembrete,
-- equipe, a própria Sofia), quando cita outra mensagem, quando veio com ressalva
-- ("mas às 15h") ou quando a conversa está com a equipe.
--
-- A tabela guarda só identificadores: nem nome, nem telefone, nem texto. Privada,
-- sem grant; as funções são só do servidor (service_role).

-- tudo ou nada (o CI aplica com psql -f simples, sem transação em volta)
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE private.sofia_propostas_whatsapp (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES public.whatsapp_conversations(id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  itens jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(itens) = 'array'),
  situacao text NOT NULL DEFAULT 'pendente'
    CHECK (situacao IN ('pendente', 'consumida', 'vencida', 'cancelada')),
  criado_em timestamptz NOT NULL DEFAULT clock_timestamp(),
  vence_em timestamptz NOT NULL DEFAULT clock_timestamp() + interval '30 minutes',
  -- os ids do WhatsApp das mensagens que levaram a proposta (texto e áudio)
  externos text[] NOT NULL DEFAULT '{}'::text[],
  enviada_em timestamptz,
  -- a mensagem do cliente que confirmou: a nova tentativa da fila é a mesma
  consumida_por uuid,
  encerrada_em timestamptz,
  CHECK ((situacao = 'pendente') = (encerrada_em IS NULL)),
  CHECK ((enviada_em IS NULL) = (externos = '{}'::text[]))
);
-- nunca duas propostas abertas na mesma conversa: um "sim" teria dois sentidos
CREATE UNIQUE INDEX sofia_propostas_whatsapp_uma_aberta
  ON private.sofia_propostas_whatsapp (conversation_id) WHERE situacao = 'pendente';
CREATE INDEX sofia_propostas_whatsapp_conversa_idx
  ON private.sofia_propostas_whatsapp (conversation_id, criado_em DESC);
CREATE INDEX sofia_propostas_whatsapp_ficha_idx
  ON private.sofia_propostas_whatsapp (client_id);
CREATE INDEX sofia_propostas_whatsapp_loja_aberta_idx
  ON private.sofia_propostas_whatsapp (shop_id) WHERE situacao = 'pendente';
REVOKE ALL ON TABLE private.sofia_propostas_whatsapp FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON TABLE private.sofia_propostas_whatsapp IS
  'Propostas de marcar, remarcar e cancelar da Sofia no WhatsApp esperando o "sim" do cliente: 30 min, uma aberta por conversa, uso único, só identificadores. Só pelas funções brizu_sofia_proposta_* (service_role).';

-- Grava a proposta e encerra a anterior da conversa. Devolve o id, ou NULL quando a
-- conversa já é da equipe (ou a Sofia foi desligada): aí não há o que propor.
CREATE FUNCTION public.brizu_sofia_proposta_emitir(
  _shop_id uuid, _conversation_id uuid, _client_id uuid, _itens jsonb)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  IF _itens IS NULL OR pg_catalog.jsonb_typeof(_itens) <> 'array'
     OR pg_catalog.jsonb_array_length(_itens) NOT BETWEEN 1 AND 4
     OR pg_catalog.length(_itens::text) > 4000 THEN
    RAISE EXCEPTION 'sofia_proposta_invalida' USING ERRCODE = '22023';
  END IF;
  -- lista fechada de campos: nome, telefone ou texto do cliente não entram aqui
  IF EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_array_elements(_itens) AS i(item)
     WHERE pg_catalog.jsonb_typeof(i.item) <> 'object'
        OR coalesce(i.item ->> 'acao', '') NOT IN ('agendar', 'remarcar', 'cancelar')
        OR (i.item - ARRAY['acao', 'servico', 'profissional', 'qualquer', 'inicio', 'preco',
                           'preco_tipo', 'minutos', 'pessoa', 'agendamento', 'de']) <> '{}'::jsonb
  ) THEN
    RAISE EXCEPTION 'sofia_proposta_invalida' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.whatsapp_conversations c
                  WHERE c.id = _conversation_id AND c.shop_id = _shop_id)
     OR NOT EXISTS (SELECT 1 FROM public.clients f
                     WHERE f.id = _client_id AND f.shop_id = _shop_id) THEN
    RAISE EXCEPTION 'sofia_proposta_de_outra_loja' USING ERRCODE = '42501';
  END IF;

  -- presas até o fim: quem está assumindo a conversa ou desligando a Sofia termina
  -- antes desta leitura, ou espera e o gatilho cancela a proposta já gravada
  PERFORM 1
    FROM public.whatsapp_conversations c
    JOIN public.shops s ON s.id = c.shop_id
   WHERE c.id = _conversation_id AND c.shop_id = _shop_id
     AND private.brizu_sofia_na_conversa(c, s)
     FOR SHARE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('brizu-sofia-proposta:' || _conversation_id::text, 0));
  UPDATE private.sofia_propostas_whatsapp AS p
     SET situacao = 'cancelada', encerrada_em = pg_catalog.clock_timestamp()
   WHERE p.conversation_id = _conversation_id AND p.situacao = 'pendente';
  INSERT INTO private.sofia_propostas_whatsapp (shop_id, conversation_id, client_id, itens)
  VALUES (_shop_id, _conversation_id, _client_id, _itens)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

-- A mensagem com a proposta saiu: só então o "sim" passa a valer, por 30 min.
-- true = marcada. A mensagem tem de estar no Atendimento, de saída, nesta conversa.
CREATE FUNCTION public.brizu_sofia_proposta_enviada(_proposta_id uuid, _externos text[])
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE private.sofia_propostas_whatsapp AS p
     SET externos = _externos,
         enviada_em = pg_catalog.clock_timestamp(),
         vence_em = pg_catalog.clock_timestamp() + interval '30 minutes'
   WHERE p.id = _proposta_id AND p.situacao = 'pendente' AND p.enviada_em IS NULL
     AND pg_catalog.cardinality(_externos) BETWEEN 1 AND 2
     AND EXISTS (
       SELECT 1 FROM public.whatsapp_messages m
        WHERE m.shop_id = p.shop_id AND m.conversation_id = p.conversation_id
          AND m.direction = 'outbound' AND m.status IS DISTINCT FROM 'failed'
          AND m.external_id = ANY (_externos));
  RETURN FOUND;
END;
$$;

-- A conversa ainda é da Sofia? Ninguém da equipe nela, aberta, e a Sofia ligada.
CREATE FUNCTION private.brizu_sofia_na_conversa(
  c public.whatsapp_conversations, s public.shops)
RETURNS boolean
LANGUAGE sql
VOLATILE
SET search_path = ''
AS $$
  SELECT c.assigned_to IS NULL AND NOT coalesce(c.human_requested, false)
     AND (c.ai_paused_until IS NULL OR c.ai_paused_until <= pg_catalog.clock_timestamp())
     AND c.status::text NOT IN ('closed', 'archived')
     AND s.ai_auto_reply_enabled
     AND (s.ai_paused_until IS NULL OR s.ai_paused_until <= pg_catalog.clock_timestamp());
$$;
REVOKE ALL ON FUNCTION private.brizu_sofia_na_conversa(public.whatsapp_conversations, public.shops)
  FROM PUBLIC, anon, authenticated;

-- Troca o "sim" pelo pedido gravado, uma vez só. situacao:
--   'liberada'       execute os itens;
--   'repetida'       a MESMA mensagem de novo (nova tentativa da fila): idem, e
--                    quem executa reconhece o que já foi feito;
--   'vencida'        passou dos 30 min: refaça a proposta com os itens;
--   'nenhuma'        não há proposta enviada esperando resposta;
--   'com_a_equipe'   conversa com a equipe ou Sofia desligada;
--   'outra_pergunta' saiu outra mensagem, ou um lembrete, depois da proposta;
--   'com_ressalva'   chegou outra mensagem do cliente que não é só confirmação;
--   'cita_outra'     a resposta cita outra mensagem (ou não há como saber).
-- _marcam e _cancelam: as mensagens que o programa leu como só confirmação para
-- marcar ou remarcar, e para cancelar (que exige palavra explícita).
CREATE FUNCTION public.brizu_sofia_proposta_consumir(
  _shop_id uuid, _conversation_id uuid, _mensagem_id uuid, _marcam uuid[], _cancelam uuid[])
RETURNS TABLE(situacao text, itens jsonb)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v private.sofia_propostas_whatsapp%ROWTYPE;
  v_agora timestamptz;
  v_marca boolean;
  v_cancela boolean;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('brizu-sofia-proposta:' || _conversation_id::text, 0));
  v_agora := pg_catalog.clock_timestamp();

  SELECT p.* INTO v
    FROM private.sofia_propostas_whatsapp AS p
   WHERE p.shop_id = _shop_id AND p.conversation_id = _conversation_id
     AND (p.situacao = 'pendente' OR p.consumida_por = _mensagem_id)
   ORDER BY (p.consumida_por IS NOT NULL) DESC, p.criado_em DESC
   LIMIT 1
     FOR UPDATE;
  IF NOT FOUND OR v.enviada_em IS NULL THEN
    RETURN QUERY SELECT 'nenhuma'::text, NULL::jsonb;
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.whatsapp_conversations c
      JOIN public.shops s ON s.id = c.shop_id
     WHERE c.id = _conversation_id AND c.shop_id = _shop_id
       AND private.brizu_sofia_na_conversa(c, s)
  ) THEN
    RETURN QUERY SELECT 'com_a_equipe'::text, NULL::jsonb;
    RETURN;
  END IF;

  IF v.consumida_por IS NOT NULL THEN
    RETURN QUERY SELECT CASE v.situacao WHEN 'consumida' THEN 'repetida' ELSE v.situacao END, v.itens;
    RETURN;
  END IF;

  -- a mensagem que confirma: do cliente, desta conversa, depois da proposta
  IF NOT EXISTS (
    SELECT 1 FROM public.whatsapp_messages m
     WHERE m.id = _mensagem_id AND m.shop_id = _shop_id AND m.conversation_id = _conversation_id
       AND m.direction = 'inbound' AND m.created_at > v.enviada_em
  ) THEN
    RETURN QUERY SELECT 'nenhuma'::text, NULL::jsonb;
    RETURN;
  END IF;

  -- vale a última pergunta feita ao cliente. O eco das mensagens da própria
  -- proposta não conta; o lembrete conta mesmo que o eco dele não chegue
  IF EXISTS (
    SELECT 1 FROM public.whatsapp_messages m
     WHERE m.conversation_id = _conversation_id AND m.direction = 'outbound'
       AND m.status IS DISTINCT FROM 'failed' AND m.created_at >= v.criado_em
       AND (m.external_id IS NULL OR m.external_id <> ALL (v.externos))
  ) OR EXISTS (
    SELECT 1 FROM public.appointments a
     WHERE a.shop_id = _shop_id AND a.client_id = v.client_id
       AND greatest(a.reminder_24h_sent_at, a.reminder_2h_sent_at) >= v.criado_em
  ) THEN
    RETURN QUERY SELECT 'outra_pergunta'::text, NULL::jsonb;
    RETURN;
  END IF;

  -- tudo o que o cliente mandou desde a proposta é só confirmação? Inclui o que
  -- chegou entre a gravação e o envio, e o que o programa ainda não tinha lido
  SELECT pg_catalog.bool_or(i.item ->> 'acao' <> 'cancelar'),
         pg_catalog.bool_or(i.item ->> 'acao' = 'cancelar')
    INTO v_marca, v_cancela
    FROM pg_catalog.jsonb_array_elements(v.itens) AS i(item);
  IF EXISTS (
    SELECT 1 FROM public.whatsapp_messages m
     WHERE m.conversation_id = _conversation_id AND m.direction = 'inbound'
       AND m.created_at >= v.criado_em
       AND NOT ((NOT v_marca OR m.id = ANY (coalesce(_marcam, '{}'::uuid[])))
            AND (NOT v_cancela OR m.id = ANY (coalesce(_cancelam, '{}'::uuid[]))))
  ) THEN
    RETURN QUERY SELECT 'com_ressalva'::text, NULL::jsonb;
    RETURN;
  END IF;

  -- citar outra mensagem é responder a ela. O webhook guarda na fila os ids citados
  -- (citadas; [] = não citou). Sem linha na fila, ou com a linha sem o lugar onde a
  -- citação estaria (citadas ou a mensagem inteira), não há como saber: não se executa
  IF EXISTS (
    SELECT 1 FROM public.whatsapp_messages m
     WHERE m.conversation_id = _conversation_id AND m.direction = 'inbound'
       AND m.created_at >= v.criado_em
       AND NOT EXISTS (
         SELECT 1 FROM public.sofia_dispatch_outbox o
          WHERE o.message_id = m.id AND o.shop_id = _shop_id
            AND (pg_catalog.jsonb_typeof(o.payload -> 'citadas') = 'array'
                 OR o.payload #> '{data,message}' IS NOT NULL
                 OR o.payload #> '{data,messages}' IS NOT NULL)
            AND NOT EXISTS (
              SELECT 1 FROM pg_catalog.jsonb_path_query(o.payload, '$.**.stanzaId') AS q(citada)
               WHERE q.citada #>> '{}' IS NOT NULL
                 AND q.citada #>> '{}' <> ALL (v.externos)))
  ) THEN
    RETURN QUERY SELECT 'cita_outra'::text, NULL::jsonb;
    RETURN;
  END IF;

  UPDATE private.sofia_propostas_whatsapp AS p
     SET situacao = CASE WHEN v.vence_em <= v_agora THEN 'vencida' ELSE 'consumida' END,
         consumida_por = _mensagem_id, encerrada_em = v_agora
   WHERE p.id = v.id;
  RETURN QUERY SELECT CASE WHEN v.vence_em <= v_agora THEN 'vencida' ELSE 'liberada' END, v.itens;
END;
$$;

-- Um item da proposta que ESTA mensagem confirmou, conferido e feito na mesma
-- transação. O app já conferiu antes, mas a equipe pode assumir a conversa ou mexer
-- no agendamento nesse meio-tempo: aqui, com o horário preso, só segue o que ainda
-- está como o cliente viu. Marcar só recebe o "pode": quem segura a vaga é
-- brizu_sofia_proposta_reservar, abaixo, sem soltar estas travas.
--   'pode', 'remarcado', 'cancelado', 'ja_cancelado' e as recusas das funções do
--   WhatsApp (20261124002580); 'nenhuma' (não há item liberado), 'com_a_equipe', 'mudou',
--   'mensagem_superada' (o cliente mandou outra depois: quem responde é ela).
CREATE FUNCTION public.brizu_sofia_proposta_agir(
  _shop_id uuid, _conversation_id uuid, _mensagem_id uuid, _posicao integer)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_item jsonb;
  v_telefone text;
  v_id uuid;
  v_profissional uuid;
  a record;
BEGIN
  SELECT p.itens -> _posicao INTO v_item
    FROM private.sofia_propostas_whatsapp AS p
   WHERE p.shop_id = _shop_id AND p.conversation_id = _conversation_id
     AND p.consumida_por = _mensagem_id AND p.situacao = 'consumida';
  IF v_item IS NULL OR _posicao < 0 THEN
    RETURN 'nenhuma';
  END IF;

  IF v_item ->> 'acao' <> 'agendar' THEN
    v_id := (v_item ->> 'agendamento')::uuid;
    v_profissional := (v_item ->> 'profissional')::uuid;
    -- mesma ordem de travas da agenda: profissional antes da linha
    PERFORM private.trava_profissional(v_profissional);
    SELECT h.starts_at, h.service_id, h.professional_id INTO a
      FROM public.appointments AS h
     WHERE h.id = v_id AND h.shop_id = _shop_id
       FOR UPDATE;
    IF NOT FOUND THEN
      RETURN 'nao_encontrado';
    END IF;
  END IF;

  -- por último, a conversa e a loja também presas: quem está assumindo a conversa ou
  -- desligando a Sofia termina antes desta leitura, ou espera a ação acabar
  SELECT c.phone INTO v_telefone
    FROM public.whatsapp_conversations c
    JOIN public.shops s ON s.id = c.shop_id
   WHERE c.id = _conversation_id AND c.shop_id = _shop_id
     AND private.brizu_sofia_na_conversa(c, s)
     FOR SHARE;
  IF NOT FOUND THEN
    RETURN 'com_a_equipe';
  END IF;
  -- toda mensagem gravada atualiza a conversa (bump_wa_conversation): com ela presa,
  -- o "mas às 15h" já está aqui ou só entra depois da ação (como em 20261124001770).
  -- Lembrete ou mensagem nossa que saia depois do "sim" não muda o que ele respondeu
  IF EXISTS (
    SELECT 1
      FROM public.whatsapp_messages w
      JOIN public.whatsapp_messages n
        ON n.conversation_id = w.conversation_id AND n.direction = 'inbound'
       AND (n.created_at, n.id) > (w.created_at, w.id)
     WHERE w.id = _mensagem_id
  ) THEN
    RETURN 'mensagem_superada';
  END IF;
  IF v_item ->> 'acao' = 'agendar' THEN
    RETURN 'pode';
  END IF;

  IF a.starts_at IS DISTINCT FROM (v_item ->> 'de')::timestamptz
     OR a.service_id IS DISTINCT FROM (v_item ->> 'servico')::uuid
     OR a.professional_id IS DISTINCT FROM v_profissional THEN
    RETURN 'mudou';
  END IF;
  -- de quem é o horário e as regras de prazo continuam com as funções de sempre
  IF v_item ->> 'acao' = 'cancelar' THEN
    RETURN public.brizu_whatsapp_cancelar(_shop_id, v_telefone, v_id);
  END IF;
  RETURN public.brizu_whatsapp_remarcar(_shop_id, v_telefone, v_id, (v_item ->> 'inicio')::timestamptz);
END;
$$;

-- Marcar: a conferência acima e a reserva na MESMA transação, com o que está gravado na
-- proposta. A equipe que assume a conversa espera a reserva terminar, ou a impede.
-- Devolve a linha de sofia_reservar_por_mensagem; a recusa daqui vem em erro.
CREATE FUNCTION public.brizu_sofia_proposta_reservar(
  _shop_id uuid, _conversation_id uuid, _mensagem_id uuid, _posicao integer,
  _execucao uuid, _notes text, _pessoa text)
RETURNS TABLE(
  ok boolean, reserva_id uuid, profissional_id uuid, erro text, situacao text, status_reserva text,
  pacote_consumido boolean, sessoes_restantes integer, pacote_erro text, atendidos jsonb)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_pode text := public.brizu_sofia_proposta_agir(_shop_id, _conversation_id, _mensagem_id, _posicao);
  v_item jsonb;
  s record;
  v record;
BEGIN
  -- o valor que o cliente confirmou ainda é o de agora: o serviço e, depois, o vínculo do profissional (a ordem de
  -- quem edita o serviço, 20261124003200) ficam presos até a reserva terminar. Sem o vínculo, ele não faz mais o serviço
  IF v_pode = 'pode' THEN
    SELECT p.itens -> _posicao INTO v_item
      FROM private.sofia_propostas_whatsapp AS p
     WHERE p.shop_id = _shop_id AND p.conversation_id = _conversation_id
       AND p.consumida_por = _mensagem_id AND p.situacao = 'consumida';
    SELECT sv.price, sv.duration_minutes, sv.preco_tipo INTO s
      FROM public.services AS sv
     WHERE sv.id = (v_item ->> 'servico')::uuid AND sv.shop_id = _shop_id
       FOR SHARE;
    SELECT ps.price, ps.duration_minutes INTO v
      FROM public.professional_services AS ps
     WHERE ps.service_id = (v_item ->> 'servico')::uuid AND ps.shop_id = _shop_id
       AND ps.professional_id = (v_item ->> 'profissional')::uuid
       FOR SHARE;
    IF NOT FOUND
       OR coalesce(v.price, s.price) IS DISTINCT FROM (v_item ->> 'preco')::numeric
       OR coalesce(v.duration_minutes, s.duration_minutes) IS DISTINCT FROM (v_item ->> 'minutos')::integer
       OR s.preco_tipo IS DISTINCT FROM v_item ->> 'preco_tipo' THEN
      v_pode := 'mudou';
    END IF;
  END IF;
  IF v_pode <> 'pode' THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, v_pode, 'nova'::text, NULL::text, false,
      NULL::integer, NULL::text, NULL::jsonb;
    RETURN;
  END IF;
  RETURN QUERY
    SELECT r.*
      FROM private.sofia_propostas_whatsapp AS p
      CROSS JOIN LATERAL pg_catalog.jsonb_to_record(p.itens -> _posicao)
        AS i(profissional uuid, servico uuid, inicio timestamptz, minutos integer, preco numeric)
      CROSS JOIN LATERAL public.sofia_reservar_por_mensagem(
        _mensagem_id, _execucao, _shop_id, i.profissional, i.servico, p.client_id, i.inicio,
        i.inicio + pg_catalog.make_interval(mins => i.minutos), i.preco, _notes, _pessoa) AS r
     WHERE p.shop_id = _shop_id AND p.conversation_id = _conversation_id
       AND p.consumida_por = _mensagem_id AND p.situacao = 'consumida';
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_sofia_proposta_emitir(uuid, uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_sofia_proposta_enviada(uuid, text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_sofia_proposta_consumir(uuid, uuid, uuid, uuid[], uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_sofia_proposta_agir(uuid, uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_sofia_proposta_reservar(uuid, uuid, uuid, integer, uuid, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_sofia_proposta_emitir(uuid, uuid, uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sofia_proposta_enviada(uuid, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sofia_proposta_consumir(uuid, uuid, uuid, uuid[], uuid[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sofia_proposta_agir(uuid, uuid, uuid, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sofia_proposta_reservar(uuid, uuid, uuid, integer, uuid, text, text) TO service_role;

-- A equipe assumiu a conversa, ou a Sofia foi desligada: a proposta aberta morre
-- na hora, e não volta quando a conversa é devolvida ou a Sofia religada.
CREATE FUNCTION private.brizu_sofia_proposta_cai()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_TABLE_NAME = 'shops' THEN
    UPDATE private.sofia_propostas_whatsapp AS p
       SET situacao = 'cancelada', encerrada_em = pg_catalog.clock_timestamp()
     WHERE p.shop_id = NEW.id AND p.situacao = 'pendente';
  ELSE
    UPDATE private.sofia_propostas_whatsapp AS p
       SET situacao = 'cancelada', encerrada_em = pg_catalog.clock_timestamp()
     WHERE p.conversation_id = NEW.id AND p.situacao = 'pendente';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_sofia_proposta_cai() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER brizu_sofia_proposta_cai
  AFTER UPDATE OF assigned_to, human_requested, ai_paused_until, status ON public.whatsapp_conversations
  FOR EACH ROW
  WHEN (NEW.assigned_to IS NOT NULL OR NEW.human_requested OR NEW.ai_paused_until > now()
        OR NEW.status::text IN ('closed', 'archived'))
  EXECUTE FUNCTION private.brizu_sofia_proposta_cai();
CREATE TRIGGER brizu_sofia_proposta_cai
  AFTER UPDATE OF ai_auto_reply_enabled, ai_paused_until ON public.shops
  FOR EACH ROW
  WHEN (NOT NEW.ai_auto_reply_enabled OR NEW.ai_paused_until > now())
  EXECUTE FUNCTION private.brizu_sofia_proposta_cai();

-- Descarte: as propostas saem com as outras confirmações da Sofia (30 dias). Igual
-- à 20261124002990, mais o DELETE da tabela nova.
CREATE OR REPLACE FUNCTION private.brizu_limpar_sofia_itens()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  v_res jsonb := '{}'::jsonb;
  v_item record;
  v_corte timestamptz;
  v_n integer;
  v_m integer;
  v_lote integer;
  v_inicio timestamptz;
BEGIN
  -- sempre, ligado ou não o item fila_payload: com a fila parada (nenhum
  -- claim rodando), a resposta velha morre por idade pelo menos aqui; em
  -- passagens de até 5000, até esvaziar ou até 2 min
  v_inicio := clock_timestamp();
  LOOP
    EXIT WHEN private.brizu_expirar_fila_da_sofia_por_idade() = 0
      OR clock_timestamp() - v_inicio > interval '2 minutes';
  END LOOP;
  FOR v_item IN
    SELECT item, dias FROM private.brizu_retencao_sofia WHERE ligado ORDER BY item
  LOOP
    v_corte := now() - make_interval(days => v_item.dias);
    v_n := 0;
    CASE v_item.item
      WHEN 'fila_payload' THEN
        -- pela data de RECEBIMENTO: nada sai depois de 15 min, então entregue
        -- ou morta há mais de 7 dias da chegada. Em lotes de 50000, mais
        -- antigas primeiro, até esvaziar ou até 2 min de orçamento por
        -- execução (mais de 1 milhão por dia; só um acúmulo acima disso fica
        -- para o dia seguinte). As linhas tocadas são só as já encerradas.
        v_inicio := clock_timestamp();
        LOOP
          -- linha travada por outra transação fica para a próxima passagem;
          -- ANY (ARRAY(...)): a seleção roda uma vez e a atualização vai pela pkey
          UPDATE public.sofia_dispatch_outbox o
             SET payload = '{}'::jsonb
           WHERE o.id = ANY (ARRAY(
             SELECT x.id FROM public.sofia_dispatch_outbox x
              WHERE x.status IN ('succeeded', 'dead')
                AND x.payload <> '{}'::jsonb
                AND x.created_at < v_corte
              ORDER BY x.created_at
              LIMIT 50000
              FOR UPDATE SKIP LOCKED));
          GET DIAGNOSTICS v_lote = ROW_COUNT;
          v_n := v_n + v_lote;
          EXIT WHEN v_lote < 50000 OR clock_timestamp() - v_inicio > interval '2 minutes';
        END LOOP;
      WHEN 'confirmacoes' THEN
        DELETE FROM private.sofia_confirmacoes_envio
         WHERE coalesce(consumido_em, vence_em) < v_corte;
        GET DIAGNOSTICS v_n = ROW_COUNT;
        DELETE FROM private.sofia_confirmacoes_acao
         WHERE coalesce(consumido_em, vence_em) < v_corte;
        GET DIAGNOSTICS v_m = ROW_COUNT;
        v_n := v_n + v_m;
        DELETE FROM private.sofia_propostas_whatsapp
         WHERE coalesce(encerrada_em, vence_em) < v_corte;
        GET DIAGNOSTICS v_m = ROW_COUNT;
        v_n := v_n + v_m;
      WHEN 'action_recommendations' THEN
        v_n := public.cleanup_sofia_action_recommendations(v_item.dias);
      WHEN 'audit_log' THEN
        v_n := public.cleanup_sofia_audit_log(v_item.dias);
      WHEN 'customer_profiles' THEN
        v_n := public.cleanup_sofia_customer_profiles();
      WHEN 'manager_snapshots' THEN
        v_n := public.cleanup_sofia_manager_snapshots(v_item.dias);
      WHEN 'opportunities' THEN
        v_n := public.cleanup_sofia_opportunities(v_item.dias);
      WHEN 'quality_events' THEN
        v_n := public.cleanup_sofia_quality_events(v_item.dias);
      WHEN 'relationship_health' THEN
        v_n := public.cleanup_sofia_relationship_health(v_item.dias);
      WHEN 'relationship_hint_events' THEN
        v_n := public.cleanup_sofia_relationship_hint_events(v_item.dias);
      WHEN 'return_drift_snapshots' THEN
        v_n := public.cleanup_sofia_return_drift_snapshots(v_item.dias);
      WHEN 'return_predictions' THEN
        v_n := public.cleanup_sofia_return_predictions(v_item.dias);
      WHEN 'threads_equipe' THEN
        -- sem mensagem nova no prazo (updated_at da conversa não acompanha as
        -- mensagens); mensagens e confirmações saem junto (CASCADE)
        DELETE FROM public.sofia_threads t
         WHERE t.created_at < v_corte
           AND NOT EXISTS (
             SELECT 1 FROM public.sofia_messages m
              WHERE m.thread_id = t.id AND m.created_at >= v_corte);
        GET DIAGNOSTICS v_n = ROW_COUNT;
      WHEN 'sofia_actions' THEN
        -- só as terminadas; as pendentes e em execução ficam
        DELETE FROM public.sofia_actions a
         WHERE a.status IN ('succeeded', 'failed', 'canceled')
           AND coalesce(a.executed_at, a.updated_at) < v_corte;
        GET DIAGNOSTICS v_n = ROW_COUNT;
    END CASE;
    v_res := v_res || jsonb_build_object(v_item.item, coalesce(v_n, 0));
  END LOOP;
  RETURN v_res;
END;
$fn$;

-- Titular dos dados: a proposta sai com a ficha. A lista é a da 20261124003275 e a
-- anonimização, a da 20261124003143, as duas mais a tabela nova.
CREATE OR REPLACE FUNCTION private.lgpd_decisao_por_tabela()
RETURNS TABLE (tabela text, coluna text, decisao text)
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $$
  VALUES
    -- dado pessoal sem obrigação legal: apagado
    ('public.appointment_holds', 'client_id', 'apagar'),
    ('public.barber_waiting_list', 'client_id', 'apagar'),
    ('public.before_after_photos', 'client_id', 'apagar'),
    ('public.brizu_observacoes_da_ficha', 'client_id', 'apagar'),
    ('public.brow_profiles', 'client_id', 'apagar'),
    ('public.client_google_contacts', 'client_id', 'apagar'),
    ('public.client_group_members', 'client_id', 'apagar'),
    ('public.client_photos', 'client_id', 'apagar'),
    ('public.hair_profiles', 'client_id', 'apagar'),
    ('public.lash_profiles', 'client_id', 'apagar'),
    ('public.loyalty_accounts', 'client_id', 'apagar'),
    ('public.loyalty_redemptions', 'client_id', 'apagar'),
    ('public.loyalty_transactions', 'client_id', 'apagar'),
    ('public.nail_profiles', 'client_id', 'apagar'),
    ('public.recommended_returns', 'client_id', 'apagar'),
    ('public.recovery_log', 'client_id', 'apagar'),
    ('public.referrals', 'referrer_client_id', 'apagar'),
    ('public.sofia_actions', 'customer_id', 'apagar'),
    ('public.whatsapp_campaign_recipients', 'client_id', 'apagar'),
    ('public.whatsapp_conversations', 'client_id', 'apagar'),
    ('private.sofia_propostas_whatsapp', 'client_id', 'apagar'),
    ('private.brizu_f23_telefone_antes', 'client_id', 'apagar'),
    ('private.brizu_canais_de_aviso', 'client_id', 'apagar'),
    ('private.brizu_links_de_saida', 'client_id', 'apagar'),
    ('private.brizu_comprovantes_por_email', 'client_id', 'apagar'),
    ('private.brizu_ficha_ligada', 'client_id', 'apagar'),
    ('private.brizu_r49_antes', 'client_id', 'apagar'),
    -- registro clínico, técnico ou de consentimento: imutável (guard_immutable),
    -- fica como está, ligado à ficha sem identificação (decisão (b) do
    -- orquestrador, 15/12/2026). Base: LGPD art. 16, I e art. 7, VI (prova em
    -- eventual ação; CDC art. 27, 5 anos) e art. 8, §2 (prova do consentimento).
    -- Textos livres dentro deles podem conter dado identificador e ficam pela
    -- mesma base. Prazo proposto: 5 anos (pendente de aprovação da dona; a F4 o
    -- usa como parâmetro).
    ('public.aesthetic_anamnesis', 'client_id', 'reter'),
    ('public.brow_mappings', 'client_id', 'reter'),
    ('public.brow_service_records', 'client_id', 'reter'),
    ('public.chemical_history', 'client_id', 'reter'),
    ('public.client_consents', 'client_id', 'reter'),
    ('public.color_formulas', 'client_id', 'reter'),
    ('public.lash_mappings', 'client_id', 'reter'),
    ('public.lash_service_records', 'client_id', 'reter'),
    ('public.nail_extension_records', 'client_id', 'reter'),
    ('public.nail_service_records', 'client_id', 'reter'),
    -- não é imutável, mas apagá-lo levaria junto protocol_executions, que é
    ('public.procedure_records', 'client_id', 'reter'),
    -- registro fiscal ou de negócio: mantido sem texto livre e sem identificação
    ('public.appointments', 'client_id', 'manter'),
    ('public.barber_no_show_events', 'client_id', 'manter'),
    ('public.client_packages', 'client_id', 'manter'),
    ('public.comandas', 'client_id', 'manter'),
    ('public.coupon_redemptions', 'client_id', 'manter'),
    ('public.nps_responses', 'client_id', 'manter'),
    ('public.subscriptions', 'client_id', 'manter'),
    -- ficam, sem o vínculo com a ficha
    ('public.clientes_telefone_conciliacao', 'titular_id', 'desligar'),
    ('public.marketplace_leads', 'client_id', 'desligar'),
    ('public.referrals', 'referred_client_id', 'desligar'),
    -- registro sem dado pessoal (carimbos e marcas internas) ou o próprio pedido
    ('private.brizu_ficha_criada', 'client_id', 'ficha'),
    ('private.brizu_fichas_com_pedido_de_exclusao', 'client_id', 'ficha'),
    ('public.lgpd_pedidos_titular', 'client_id', 'ficha');
$$;

CREATE OR REPLACE FUNCTION public.lgpd_anonimizar_ficha(_ator_id uuid, _pedido_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_loja uuid;
  v_titular_pedido uuid;
  v_titular_conta uuid;
  v_titular_user uuid;
  v_contas uuid[];
  v_ficha public.clients;
  v_pedido record;
  v_fone text;
  v_conversas uuid[];
  v_arquivos integer := 0;
  v_n integer;
BEGIN
  IF _ator_id IS NULL OR _pedido_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'parametros_obrigatorios';
  END IF;
  -- travas na ordem das exclusões em cascata: contas, loja, ficha, pedido.
  -- Contas: a de quem age (respondido_por, archived_by e actor_id têm FK para
  -- ela) e as do titular (dono do pedido e as duas contas da ficha), em ordem de
  -- id. Excluir a conta do titular trava o pedido (gatilho BEFORE DELETE) antes
  -- da ficha (cascata); travando a conta dele primeiro, a anonimização e a
  -- exclusão nunca se cruzam (uma espera a outra, sem deadlock).
  SELECT p.shop_id, p.user_id, c.auth_user_id, c.user_id
    INTO v_loja, v_titular_pedido, v_titular_conta, v_titular_user
    FROM public.lgpd_pedidos_titular AS p
    LEFT JOIN public.clients AS c ON c.id = p.client_id
   WHERE p.id = _pedido_id;
  v_contas := ARRAY(SELECT DISTINCT x FROM pg_catalog.unnest(ARRAY[
                _ator_id, v_titular_pedido, v_titular_conta, v_titular_user]) AS x
                WHERE x IS NOT NULL ORDER BY x);
  PERFORM 1 FROM auth.users AS u WHERE u.id = ANY (v_contas) ORDER BY u.id FOR KEY SHARE;
  IF NOT EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = _ator_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao_na_loja';
  END IF;
  IF v_loja IS NULL OR NOT private.lgpd_gerencia_loja(v_loja, _ator_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao_na_loja';
  END IF;
  PERFORM 1 FROM public.shops AS s WHERE s.id = v_loja FOR KEY SHARE;
  SELECT c.* INTO v_ficha
    FROM public.clients AS c
   WHERE c.id = (SELECT p.client_id FROM public.lgpd_pedidos_titular AS p WHERE p.id = _pedido_id)
     AND c.shop_id = v_loja
     FOR UPDATE;
  SELECT p.id, p.user_id, p.shop_id, p.client_id, p.status INTO v_pedido
    FROM public.lgpd_pedidos_titular AS p WHERE p.id = _pedido_id FOR UPDATE;
  -- releitura com as travas: o pedido pode ter mudado de loja (loja apagada) ou
  -- de situação (respondido, cancelado ou encerrado por outra transação)
  IF v_pedido.shop_id IS DISTINCT FROM v_loja THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao_na_loja';
  END IF;
  IF v_pedido.status <> 'aberto' OR v_ficha.id IS NULL
     OR v_pedido.client_id IS DISTINCT FROM v_ficha.id THEN
    RETURN pg_catalog.jsonb_build_object('situacao', 'ja_respondido');
  END IF;
  -- conta ligada à ficha ou ao pedido entre a leitura e a trava: sem a trava da
  -- conta nova, a ordem não vale; a transação desiste e o pedido segue aberto
  IF (v_ficha.auth_user_id IS NOT NULL AND NOT v_ficha.auth_user_id = ANY (v_contas))
     OR (v_ficha.user_id IS NOT NULL AND NOT v_ficha.user_id = ANY (v_contas))
     OR (v_pedido.user_id IS NOT NULL AND NOT v_pedido.user_id = ANY (v_contas)) THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'tente_de_novo';
  END IF;

  -- o pedido primeiro: limpar a conta da ficha dispara o gatilho de troca de
  -- dono, que encerraria um pedido ainda aberto
  UPDATE public.lgpd_pedidos_titular
     SET status = 'anonimizado', respondido_em = pg_catalog.now(), respondido_por = _ator_id
   WHERE id = _pedido_id;

  -- ficha já anonimizada (por outro pedido): o atendimento fica registrado e
  -- nada mais é apagado
  IF v_ficha.anonimizada_em IS NULL THEN
    v_fone := private.brizu_cadastro_fone_nacional(v_ficha.phone);

    -- arquivos: entram na fila ANTES de as linhas sumirem
    INSERT INTO private.lgpd_arquivos_a_apagar (bucket, caminho, prefixo, pedido_id)
    SELECT 'before-after', b.storage_path, false, _pedido_id
      FROM public.before_after_photos AS b
     WHERE b.client_id = v_ficha.id AND COALESCE(b.storage_path, '') <> ''
       AND b.storage_path !~ '\.\.' AND b.storage_path !~ '^/'
    ON CONFLICT (bucket, caminho) DO NOTHING;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_arquivos := v_arquivos + v_n;

    -- WhatsApp (D3): a conversa inteira, pela ficha ou pelo telefone dela na
    -- loja; pelo telefone só a conversa SEM ficha (a ligada a outra ficha, numa
    -- conciliação de telefone repetido, é da outra pessoa e fica)
    SELECT pg_catalog.array_agg(w.id) INTO v_conversas
      FROM public.whatsapp_conversations AS w
     WHERE w.shop_id = v_ficha.shop_id
       AND (w.client_id = v_ficha.id
            OR (w.client_id IS NULL AND v_fone IS NOT NULL
                AND private.brizu_cadastro_fone_nacional(w.phone) = v_fone));
    IF v_conversas IS NOT NULL THEN
      INSERT INTO private.lgpd_arquivos_a_apagar (bucket, caminho, prefixo, pedido_id)
      SELECT 'whatsapp-media', v_ficha.shop_id::text || '/' || c::text || '/', true, _pedido_id
        FROM pg_catalog.unnest(v_conversas) AS c
      ON CONFLICT (bucket, caminho) DO NOTHING;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_arquivos := v_arquivos + v_n;
      -- mensagens, registros, mídia e filas de envio saem pelo CASCADE
      DELETE FROM public.whatsapp_conversations WHERE id = ANY (v_conversas);
    END IF;
    DELETE FROM public.whatsapp_campaign_recipients WHERE client_id = v_ficha.id;

    -- Sofia: perfis, previsões, oportunidades, sinais e ações sobre a pessoa
    DELETE FROM public.sales_hint_events WHERE customer_id = v_ficha.id;
    DELETE FROM public.sofia_action_recommendations WHERE customer_id = v_ficha.id;
    DELETE FROM public.sofia_actions WHERE customer_id = v_ficha.id;
    DELETE FROM public.sofia_customer_profiles WHERE customer_id = v_ficha.id;
    DELETE FROM public.sofia_opportunities WHERE customer_id = v_ficha.id;
    DELETE FROM public.sofia_relationship_health WHERE customer_id = v_ficha.id;
    DELETE FROM public.sofia_relationship_hint_events WHERE customer_id = v_ficha.id;
    DELETE FROM public.sofia_return_predictions WHERE customer_id = v_ficha.id;

    -- dado pessoal sem obrigação legal (os registros clínicos, técnicos e de
    -- consentimento ficam: são imutáveis, ver "reter" em lgpd_decisao_por_tabela)
    DELETE FROM public.appointment_holds WHERE client_id = v_ficha.id;
    DELETE FROM public.barber_waiting_list WHERE client_id = v_ficha.id;
    DELETE FROM public.before_after_photos WHERE client_id = v_ficha.id;
    DELETE FROM public.brizu_observacoes_da_ficha WHERE client_id = v_ficha.id;
    DELETE FROM public.brow_profiles WHERE client_id = v_ficha.id;
    DELETE FROM public.client_google_contacts WHERE client_id = v_ficha.id;
    DELETE FROM public.client_group_members WHERE client_id = v_ficha.id;
    -- client_photos não tem bucket no Brizu (20261124002020, 20261124002590):
    -- o storage_path é de fora; sai o registro, não há arquivo nosso para apagar
    DELETE FROM public.client_photos WHERE client_id = v_ficha.id;
    DELETE FROM public.hair_profiles WHERE client_id = v_ficha.id;
    DELETE FROM public.lash_profiles WHERE client_id = v_ficha.id;
    DELETE FROM public.loyalty_redemptions WHERE client_id = v_ficha.id;
    DELETE FROM public.loyalty_transactions WHERE client_id = v_ficha.id;
    DELETE FROM public.loyalty_accounts WHERE client_id = v_ficha.id;
    DELETE FROM public.nail_profiles WHERE client_id = v_ficha.id;
    DELETE FROM public.recommended_returns WHERE client_id = v_ficha.id;
    DELETE FROM public.recovery_log WHERE client_id = v_ficha.id;
    DELETE FROM public.referrals WHERE referrer_client_id = v_ficha.id;
    DELETE FROM private.brizu_f23_telefone_antes WHERE client_id = v_ficha.id;
    DELETE FROM private.sofia_propostas_whatsapp WHERE client_id = v_ficha.id;

    -- ficam, sem o vínculo
    UPDATE public.referrals SET referred_client_id = NULL WHERE referred_client_id = v_ficha.id;
    -- lead do marketplace: fica a contagem (cidade, serviço, origem), sem nada
    -- que ligue à pessoa (metadata, utm e sessão aceitam qualquer coisa do anon)
    UPDATE public.marketplace_leads
       SET client_id = NULL, session_id = NULL, metadata = NULL, utm = NULL
     WHERE client_id = v_ficha.id;
    UPDATE public.clientes_telefone_conciliacao
       SET titular_id = NULL WHERE titular_id = v_ficha.id;
    UPDATE public.clientes_telefone_conciliacao
       SET client_ids = pg_catalog.array_remove(client_ids, v_ficha.id)
     WHERE v_ficha.id = ANY (client_ids);

    -- registro fiscal ou de negócio: fica, sem texto livre e sem nome
    UPDATE public.appointments SET notes = NULL, cancellation_reason = NULL
     WHERE client_id = v_ficha.id AND (notes IS NOT NULL OR cancellation_reason IS NOT NULL);
    UPDATE public.comandas SET notes = NULL WHERE client_id = v_ficha.id AND notes IS NOT NULL;
    UPDATE public.nps_responses SET comment = NULL WHERE client_id = v_ficha.id AND comment IS NOT NULL;
    UPDATE public.barber_no_show_events SET notes = NULL WHERE client_id = v_ficha.id AND notes IS NOT NULL;
    UPDATE public.customer_payments SET customer_name = 'Cliente removido'
     WHERE client_id = v_ficha.id AND customer_name IS DISTINCT FROM 'Cliente removido';

    -- a ficha
    UPDATE public.clients
       SET name = 'Cliente removido', phone = '', email = NULL, birthday = NULL, notes = NULL,
           stripe_customer_id = NULL, default_payment_method_id = NULL,
           preferred_professional_id = NULL, auth_user_id = NULL, user_id = NULL,
           loyalty_points = 0, cashback_balance = 0,
           archived_at = COALESCE(archived_at, pg_catalog.now()),
           archived_by = COALESCE(archived_by, _ator_id),
           anonimizada_em = pg_catalog.now()
     WHERE id = v_ficha.id;
  END IF;

  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
  VALUES ('lgpd.pedido.anonimizado', _ator_id, v_pedido.user_id, v_loja,
          pg_catalog.jsonb_build_object('pedido_id', _pedido_id, 'arquivos', v_arquivos));
  RETURN pg_catalog.jsonb_build_object('situacao', 'anonimizado', 'arquivos', v_arquivos);
END;
$$;

COMMIT;
