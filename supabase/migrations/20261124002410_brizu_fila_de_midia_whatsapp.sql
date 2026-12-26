-- Fila de saída atômica para MÍDIA no atendimento humano do WhatsApp
-- (item novo do rascunho do Atendimento, 2026-12-09; estratégia 2, G0-2360-E2,
-- em 2026-12-10; regra sem relógio decidida pelo orquestrador em 2026-12-11).
--
-- Antes: a server function sendWhatsAppMedia conferia a posse da conversa,
-- subia o arquivo e chamava o provedor NA HORA, e só depois gravava a
-- mensagem, sem idempotência.
--
-- Agora o PEDIDO de mídia mora no banco (public.whatsapp_media_pedidos) e é a
-- fonte da verdade do envio:
--   1. abrir_pedido_de_midia_whatsapp gera a chave do pedido NO BANCO. A
--      identidade de um envio é (conversa, pessoa, SHA-256 do arquivo,
--      número do reenvio), sem relógio: abrir de novo devolve o pedido aberto
--      da pessoa, ou o pedido não cancelado do mesmo arquivo (aberto ou já
--      enfileirado), em qualquer estado e em qualquer tempo. Só o cancelado
--      libera. Mandar o mesmo arquivo outra vez é o clique explícito em
--      "Enviar de novo" (_de_novo), que grava reenvio = último + 1. Recarga
--      da página, duas abas, tela antiga ou abertura atrasada batem todas nos
--      índices UNIQUE: uma segunda chave para o mesmo envio não existe;
--   2. enqueue_whatsapp_media(pedido) faz para a mídia o que
--      enqueue_whatsapp_reply faz para o texto, numa transação, com a conversa
--      e o pedido TRAVADOS: só quem ASSUMIU a conversa (human_active e
--      assigned_to = quem chama), o arquivo no caminho do pedido
--      <loja>/<conversa>/<pedido> do bucket privado whatsapp-media, a mensagem
--      'queued' (id = id do pedido) com a referência opaca do arquivo (nunca
--      URL), o evento WHATSAPP_REPLY_REQUESTED (kind 'media') e o outbox; o
--      pedido passa de 'aberto' para 'enfileirado'. Repetir devolve a mesma
--      mensagem, mesmo depois de a posse mudar;
--   3. cancelar_pedido_de_midia_whatsapp, com as mesmas travas: 'aberto' vira
--      'cancelado' (nunca mais entra na fila; só então o arquivo pode sair);
--      'enfileirado' responde enfileirado (o arquivo fica);
--   4. a varredura de hora em hora cancela pedido 'aberto' há mais de 24 h
--      (o arquivo, se subiu, sai pela retenção do bucket).
-- A pessoa vê e mexe só no próprio pedido, e só na loja dela (RLS e conferência
-- nas funções).
BEGIN;

CREATE TABLE IF NOT EXISTS public.whatsapp_media_pedidos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL REFERENCES public.whatsapp_conversations(id) ON DELETE CASCADE,
  criado_por uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  estado text NOT NULL DEFAULT 'aberto'
    CHECK (estado IN ('aberto', 'enfileirado', 'cancelado')),
  file_name text NOT NULL CHECK (length(btrim(file_name)) BETWEEN 1 AND 200),
  mime_type text NOT NULL CHECK (length(mime_type) BETWEEN 1 AND 100),
  media_type text NOT NULL CHECK (media_type IN ('image', 'video', 'document', 'audio')),
  -- impressão (SHA-256) do arquivo ORIGINAL escolhido: é a identidade do
  -- envio, e "Repetir" depois de recarregar a página só aceita o mesmo arquivo
  sha256_original text NOT NULL CHECK (sha256_original ~ '^[0-9a-f]{64}$'),
  -- 0 no primeiro envio do arquivo; cada "Enviar de novo" soma 1
  reenvio integer NOT NULL DEFAULT 0 CHECK (reenvio >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- um pedido aberto por (conversa, pessoa)
CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_media_pedidos_um_aberto
  ON public.whatsapp_media_pedidos (conversation_id, criado_por)
  WHERE estado = 'aberto';
-- um envio por (conversa, pessoa, arquivo, reenvio) fora os cancelados: a
-- garantia contra a segunda chave do mesmo envio, sem janela de tempo
-- (também serve à chave estrangeira da conversa)
CREATE UNIQUE INDEX IF NOT EXISTS whatsapp_media_pedidos_um_envio
  ON public.whatsapp_media_pedidos (conversation_id, criado_por, sha256_original, reenvio)
  WHERE estado <> 'cancelado';
-- a varredura de 24 h
CREATE INDEX IF NOT EXISTS whatsapp_media_pedidos_abertos_por_idade
  ON public.whatsapp_media_pedidos (created_at)
  WHERE estado = 'aberto';

ALTER TABLE public.whatsapp_media_pedidos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.whatsapp_media_pedidos FROM PUBLIC, anon, authenticated;
-- a tela só LÊ o próprio pedido; toda escrita passa pelas funções abaixo
GRANT SELECT ON TABLE public.whatsapp_media_pedidos TO authenticated;
DROP POLICY IF EXISTS whatsapp_media_pedidos_proprio ON public.whatsapp_media_pedidos;
CREATE POLICY whatsapp_media_pedidos_proprio ON public.whatsapp_media_pedidos
  FOR SELECT TO authenticated
  USING (criado_por = auth.uid() AND public.is_shop_staff(shop_id, auth.uid()));
COMMENT ON TABLE public.whatsapp_media_pedidos IS
  'Brizu: pedidos de mídia do atendimento (um aberto por conversa e pessoa; um envio por arquivo e reenvio); a chave é gerada aqui e vira o id da mensagem na fila.';

-- Abrir o pedido (regra sem relógio):
--   * há pedido aberto da pessoa na conversa: é ele (a tela mostra Repetir /
--     Descartar), mesmo sem a posse agora;
--   * sem _de_novo: há pedido não cancelado do MESMO arquivo (mesmo SHA-256),
--     da mesma pessoa, na conversa: é ele (novo = false, com o estado; se já
--     foi para a fila, a tela avisa e oferece "Enviar de novo");
--   * com _de_novo: cria o reenvio seguinte (último + 1). É a única forma de
--     haver duas linhas vivas com o mesmo SHA-256.
CREATE OR REPLACE FUNCTION public.abrir_pedido_de_midia_whatsapp(
  _conversation_id uuid,
  _file_name text,
  _mime_type text,
  _media_type text,
  _sha256 text,
  _de_novo boolean DEFAULT false
)
RETURNS TABLE(
  pedido_id uuid,
  novo boolean,
  pedido_estado text,
  nome_do_arquivo text,
  tipo_mime text,
  tipo_midia text,
  impressao text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
DECLARE
  _uid uuid := auth.uid();
  _conversation public.whatsapp_conversations%ROWTYPE;
  _existente public.whatsapp_media_pedidos%ROWTYPE;
  _reenvio integer := 0;
  _id uuid;
BEGIN
  IF _uid IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '42501';
  END IF;
  IF _media_type IS NULL OR _media_type NOT IN ('image', 'video', 'document', 'audio')
     OR _mime_type IS NULL OR length(_mime_type) = 0 OR length(_mime_type) > 100
     OR _file_name IS NULL OR length(btrim(_file_name)) = 0 OR length(btrim(_file_name)) > 200
     OR _sha256 IS NULL OR _sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid media request' USING ERRCODE = '22023';
  END IF;

  -- a mesma trava do enqueue e do cancelamento
  SELECT * INTO _conversation
    FROM public.whatsapp_conversations
   WHERE id = _conversation_id
   FOR UPDATE;
  IF _conversation.id IS NULL THEN
    RAISE EXCEPTION 'conversation not found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT public.is_shop_staff(_conversation.shop_id, _uid) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  -- o pedido aberto da pessoa nesta conversa
  SELECT * INTO _existente
    FROM public.whatsapp_media_pedidos p
   WHERE p.conversation_id = _conversation.id
     AND p.criado_por = _uid
     AND p.estado = 'aberto';
  IF _existente.id IS NULL THEN
    -- o último envio vivo deste MESMO arquivo, em qualquer estado e tempo
    SELECT * INTO _existente
      FROM public.whatsapp_media_pedidos p
     WHERE p.conversation_id = _conversation.id
       AND p.criado_por = _uid
       AND p.sha256_original = _sha256
       AND p.estado <> 'cancelado'
     ORDER BY p.reenvio DESC
     LIMIT 1;
    IF _existente.id IS NOT NULL AND coalesce(_de_novo, false) THEN
      -- "Enviar de novo": o reenvio seguinte, nunca o mesmo envio
      _reenvio := _existente.reenvio + 1;
      _existente := NULL;
    END IF;
  END IF;
  IF _existente.id IS NOT NULL THEN
    RETURN QUERY SELECT _existente.id, false, _existente.estado, _existente.file_name,
      _existente.mime_type, _existente.media_type, _existente.sha256_original;
    RETURN;
  END IF;

  IF _conversation.pipeline_status <> 'human_active'
     OR _conversation.assigned_to IS DISTINCT FROM _uid THEN
    RAISE EXCEPTION 'conversation must be assumed by the current user'
      USING ERRCODE = '55000';
  END IF;

  INSERT INTO public.whatsapp_media_pedidos (
    shop_id, conversation_id, criado_por, file_name, mime_type, media_type,
    sha256_original, reenvio
  ) VALUES (
    _conversation.shop_id, _conversation.id, _uid, btrim(_file_name), _mime_type, _media_type,
    _sha256, _reenvio
  )
  ON CONFLICT DO NOTHING
  RETURNING id INTO _id;

  IF _id IS NULL THEN
    -- defesa dos índices (não deveria acontecer, com a trava): devolve o que
    -- já existe em vez de criar outra chave
    SELECT * INTO _existente
      FROM public.whatsapp_media_pedidos p
     WHERE p.conversation_id = _conversation.id
       AND p.criado_por = _uid
       AND p.estado <> 'cancelado'
       AND (p.estado = 'aberto' OR (p.sha256_original = _sha256 AND p.reenvio = _reenvio))
     ORDER BY (p.estado = 'aberto') DESC
     LIMIT 1;
    IF _existente.id IS NULL THEN
      RAISE EXCEPTION 'media request conflict' USING ERRCODE = '40001';
    END IF;
    RETURN QUERY SELECT _existente.id, false, _existente.estado, _existente.file_name,
      _existente.mime_type, _existente.media_type, _existente.sha256_original;
    RETURN;
  END IF;

  RETURN QUERY SELECT _id, true, 'aberto'::text, btrim(_file_name), _mime_type, _media_type, _sha256;
END;
$$;

COMMENT ON FUNCTION public.abrir_pedido_de_midia_whatsapp(uuid, text, text, text, text, boolean) IS
  'Brizu: abre o pedido de mídia do atendimento (chave gerada no banco) ou devolve o aberto da pessoa ou o envio vivo do mesmo arquivo; só o clique Enviar de novo (_de_novo) cria o reenvio seguinte; só quem assumiu abre um novo.';

REVOKE ALL ON FUNCTION public.abrir_pedido_de_midia_whatsapp(uuid, text, text, text, text, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.abrir_pedido_de_midia_whatsapp(uuid, text, text, text, text, boolean)
  TO authenticated;

-- O tipo e o nome FINAIS do arquivo (a imagem pode ser convertida no navegador
-- depois de o pedido ser aberto) vêm no envio; a família (imagem, vídeo,
-- áudio, documento) tem de ser a do pedido.
CREATE OR REPLACE FUNCTION public.enqueue_whatsapp_media(
  _pedido_id uuid,
  _mime_type text,
  _file_name text,
  _caption text DEFAULT NULL
)
RETURNS TABLE(message_id uuid, event_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
DECLARE
  _uid uuid := auth.uid();
  _conversation_id uuid;
  _conversation public.whatsapp_conversations%ROWTYPE;
  _pedido public.whatsapp_media_pedidos%ROWTYPE;
  _familia text;
  _event_id uuid;
  _path text;
  _referencia text;
  _legenda text := nullif(btrim(coalesce(_caption, '')), '');
  _payload jsonb;
BEGIN
  IF _uid IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '42501';
  END IF;
  IF _pedido_id IS NULL OR length(coalesce(_caption, '')) > 1024
     OR _mime_type IS NULL OR length(_mime_type) = 0 OR length(_mime_type) > 100
     OR _file_name IS NULL OR length(btrim(_file_name)) = 0 OR length(btrim(_file_name)) > 200 THEN
    RAISE EXCEPTION 'invalid message' USING ERRCODE = '22023';
  END IF;

  SELECT p.conversation_id INTO _conversation_id
    FROM public.whatsapp_media_pedidos p
   WHERE p.id = _pedido_id;
  IF _conversation_id IS NULL THEN
    RAISE EXCEPTION 'media request not found' USING ERRCODE = 'P0002';
  END IF;

  -- trava a conversa ANTES do pedido (mesma ordem no cancelamento e na abertura)
  SELECT * INTO _conversation
    FROM public.whatsapp_conversations
   WHERE id = _conversation_id
   FOR UPDATE;
  SELECT * INTO _pedido
    FROM public.whatsapp_media_pedidos
   WHERE id = _pedido_id
   FOR UPDATE;

  IF _pedido.criado_por IS DISTINCT FROM _uid
     OR NOT public.is_shop_staff(_conversation.shop_id, _uid) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  -- repetição do pedido que já entrou: a mesma mensagem e o mesmo evento,
  -- mesmo depois de a posse mudar
  IF _pedido.estado = 'enfileirado' THEN
    SELECT d.id INTO _event_id
      FROM public.domain_events d
     WHERE d.aggregate_id = _pedido.id
       AND d.event_type = 'WHATSAPP_REPLY_REQUESTED'::public.domain_event_type;
    RETURN QUERY SELECT _pedido.id, _event_id;
    RETURN;
  END IF;
  IF _pedido.estado = 'cancelado' THEN
    RAISE EXCEPTION 'media request cancelled' USING ERRCODE = '55000';
  END IF;

  -- o arquivo final é da mesma família do pedido aberto
  _familia := CASE
    WHEN _mime_type LIKE 'image/%' THEN 'image'
    WHEN _mime_type LIKE 'video/%' THEN 'video'
    WHEN _mime_type LIKE 'audio/%' THEN 'audio'
    ELSE 'document'
  END;
  IF _familia <> _pedido.media_type THEN
    RAISE EXCEPTION 'media type does not match the request' USING ERRCODE = '22023';
  END IF;

  IF _conversation.pipeline_status <> 'human_active'
     OR _conversation.assigned_to IS DISTINCT FROM _uid THEN
    RAISE EXCEPTION 'conversation must be assumed by the current user'
      USING ERRCODE = '55000';
  END IF;

  -- o caminho é montado aqui: o arquivo é desta loja, desta conversa e deste pedido
  _path := _conversation.shop_id::text || '/' || _conversation.id::text || '/' || _pedido.id::text;
  IF NOT EXISTS (
    SELECT 1 FROM storage.objects o
     WHERE o.bucket_id = 'whatsapp-media' AND o.name = _path
  ) THEN
    RAISE EXCEPTION 'media not uploaded' USING ERRCODE = 'P0002';
  END IF;

  -- a mesma referência opaca de createWhatsAppStorageReference
  -- (src/lib/whatsapp-media-reference.ts): prefixo + JSON em base64url
  _referencia := 'dz23-media:v1:' || rtrim(
    translate(
      encode(convert_to(json_build_object(
        'version', 1, 'bucket', 'whatsapp-media',
        'shopId', _conversation.shop_id::text, 'path', _path)::text, 'UTF8'), 'base64'),
      E'+/\n', '-_'),
    '=');

  INSERT INTO public.whatsapp_messages (
    id, conversation_id, shop_id, direction, body, media_type, media_url, status, sent_by
  ) VALUES (
    _pedido.id, _conversation.id, _conversation.shop_id, 'outbound',
    _legenda, _pedido.media_type, _referencia, 'queued', _uid
  );

  -- sem URL no evento: o worker assina o arquivo na hora do envio
  _payload := jsonb_build_object(
    'shop_id', _conversation.shop_id,
    'conversation_id', _conversation.id,
    'message_id', _pedido.id,
    'to', _conversation.phone,
    'kind', 'media',
    'media_type', _pedido.media_type,
    'mime_type', _mime_type,
    'file_name', btrim(_file_name),
    'caption', _legenda
  );

  INSERT INTO public.domain_events (
    tenant_id, aggregate_type, aggregate_id, event_type, source,
    idempotency_key, payload
  ) VALUES (
    _conversation.shop_id, 'whatsapp_message', _pedido.id,
    'WHATSAPP_REPLY_REQUESTED'::public.domain_event_type, 'admin',
    'whatsapp-reply:' || _pedido.id::text, _payload
  ) RETURNING id INTO _event_id;

  INSERT INTO public.outbox_events (
    tenant_id, event_id, event_type, aggregate_id, channel, status, payload
  ) VALUES (
    _conversation.shop_id, _event_id,
    'WHATSAPP_REPLY_REQUESTED'::public.domain_event_type,
    _pedido.id, 'whatsapp', 'PENDING', _payload
  );

  UPDATE public.whatsapp_media_pedidos
     SET estado = 'enfileirado', mime_type = _mime_type, file_name = btrim(_file_name),
         updated_at = now()
   WHERE id = _pedido.id;

  RETURN QUERY SELECT _pedido.id, _event_id;
END;
$$;

COMMENT ON FUNCTION public.enqueue_whatsapp_media(uuid, text, text, text) IS
  'Brizu: põe o pedido de mídia do atendimento na fila de saída (mensagem queued + evento + outbox numa transação), só para quem assumiu a conversa; idempotente pelo pedido.';

-- os privilégios padrão do Supabase dão EXECUTE a anon, authenticated e
-- service_role em toda função nova de public: tira de todos e devolve o mínimo
-- (a server function chama com a sessão de quem envia)
REVOKE ALL ON FUNCTION public.enqueue_whatsapp_media(uuid, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.enqueue_whatsapp_media(uuid, text, text, text)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.cancelar_pedido_de_midia_whatsapp(
  _conversation_id uuid,
  _pedido_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
DECLARE
  _uid uuid := auth.uid();
  _conversation public.whatsapp_conversations%ROWTYPE;
  _pedido public.whatsapp_media_pedidos%ROWTYPE;
BEGIN
  IF _uid IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '42501';
  END IF;
  IF _conversation_id IS NULL OR _pedido_id IS NULL THEN
    RAISE EXCEPTION 'invalid request' USING ERRCODE = '22023';
  END IF;

  -- as mesmas travas e a mesma ordem do enqueue: os dois nunca se cruzam
  SELECT * INTO _conversation
    FROM public.whatsapp_conversations
   WHERE id = _conversation_id
   FOR UPDATE;
  SELECT * INTO _pedido
    FROM public.whatsapp_media_pedidos
   WHERE id = _pedido_id
   FOR UPDATE;

  -- só o próprio pedido, desta conversa, de quem é da equipe da loja (pedido
  -- de outra pessoa ou de outra loja: a mesma recusa, sem revelar se existe)
  IF _conversation.id IS NULL OR _pedido.id IS NULL
     OR _pedido.conversation_id <> _conversation.id
     OR _pedido.criado_por IS DISTINCT FROM _uid
     OR NOT public.is_shop_staff(_conversation.shop_id, _uid) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  IF _pedido.estado = 'aberto' THEN
    UPDATE public.whatsapp_media_pedidos
       SET estado = 'cancelado', updated_at = now()
     WHERE id = _pedido.id;
    RETURN 'cancelado';
  END IF;
  RETURN _pedido.estado;
END;
$$;

COMMENT ON FUNCTION public.cancelar_pedido_de_midia_whatsapp(uuid, uuid) IS
  'Brizu: cancela o próprio pedido de mídia do atendimento que ainda não entrou na fila (responde enfileirado ou cancelado).';

REVOKE ALL ON FUNCTION public.cancelar_pedido_de_midia_whatsapp(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancelar_pedido_de_midia_whatsapp(uuid, uuid)
  TO authenticated;

-- Varredura: pedido aberto há mais de 24 h (preparo abandonado, aba fechada)
-- vira cancelado e libera a pessoa para outro anexo. O UPDATE espera a trava
-- de linha de um enqueue em curso e reconfere o estado (não cancela o que
-- acabou de entrar na fila).
CREATE OR REPLACE FUNCTION public.brizu_expirar_pedidos_de_midia_whatsapp()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $$
DECLARE
  _n integer;
BEGIN
  UPDATE public.whatsapp_media_pedidos
     SET estado = 'cancelado', updated_at = now()
   WHERE estado = 'aberto'
     AND created_at < now() - interval '24 hours';
  GET DIAGNOSTICS _n = ROW_COUNT;
  RETURN _n;
END;
$$;
REVOKE ALL ON FUNCTION public.brizu_expirar_pedidos_de_midia_whatsapp()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_expirar_pedidos_de_midia_whatsapp() TO service_role;

-- Rotina de hora em hora (só SQL, sem segredo), no padrão de
-- brizu_agendar_retencao_indicacoes (20261124002190). Sem pg_cron, só avisa.
CREATE OR REPLACE FUNCTION public.brizu_agendar_expiracao_pedidos_de_midia()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE WARNING 'brizu_agendar_expiracao_pedidos_de_midia: pg_cron ausente; NÃO agendada. Configure e chame de novo.';
    RETURN false;
  END IF;

  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-expirar-pedidos-de-midia') THEN
    PERFORM cron.unschedule('brizu-expirar-pedidos-de-midia');
  END IF;

  PERFORM cron.schedule(
    'brizu-expirar-pedidos-de-midia',
    '41 * * * *',
    'SELECT public.brizu_expirar_pedidos_de_midia_whatsapp();'
  );
  RETURN true;
END;
$fn$;
REVOKE ALL ON FUNCTION public.brizu_agendar_expiracao_pedidos_de_midia()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_agendar_expiracao_pedidos_de_midia() TO service_role;

-- Com pg_cron (PC e produção), a rotina TEM de ficar ativa: sem ela, um pedido
-- abandonado barra a pessoa naquela conversa até ela descartar. Sem pg_cron
-- (banco de teste), só avisa; o deploy confere em
-- supabase/verificacoes/deploy-rotinas-agendadas.sql.
DO $agenda$
BEGIN
  IF public.brizu_agendar_expiracao_pedidos_de_midia() IS NOT TRUE
     AND EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE EXCEPTION 'rotina brizu-expirar-pedidos-de-midia não ficou agendada';
  END IF;
END $agenda$;

COMMIT;
