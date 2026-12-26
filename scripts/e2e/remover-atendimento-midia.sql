-- Parte SQL da remoção do e2e da mídia do Atendimento: o outbox e os eventos dos
-- pedidos, as mensagens, os pedidos e as duas conversas de IDs fixos
-- (e2410000-…), numa transação só. NÃO apaga arquivo: eles saem antes, pela API
-- do Storage, e este roteiro RECUSA enquanto houver arquivo dessas conversas no
-- bucket (apagar só a linha de storage.objects deixaria os bytes órfãos e
-- perderia a lista para removê-los). Não rode este arquivo sozinho: use
-- scripts/e2e/remover-atendimento-midia.sh, que faz as duas partes na ordem.
--
-- Só apaga conversa que é da fixture por inteiro: o ID fixo com o telefone do
-- par (c1 com 5511900024101, c2 com 5511900024102), o nome de contato da fixture
-- e, se o token da execução vier (`\set e2e_token '<token>'`), o token no nome.
-- Qualquer conversa nesses IDs ou telefones que não bata recusa tudo, antes de
-- apagar qualquer coisa. Sem nada da fixture, não faz nada.
\set ON_ERROR_STOP 1
\if :{?e2e_token}
\else
  \set e2e_token ''
\endif
SELECT set_config('brizu.e2e_token', :'e2e_token', false) \g /dev/null
BEGIN;
DO $remover$
DECLARE
  v_conversas uuid[] := ARRAY['e2410000-0000-4000-8000-0000000000c1',
                              'e2410000-0000-4000-8000-0000000000c2']::uuid[];
  v_token text := current_setting('brizu.e2e_token');
  v_pedidos uuid[];
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database() AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)) THEN
    RAISE EXCEPTION 'recusado: este banco não tem as marcas de banco local';
  END IF;
  IF v_token <> '' AND v_token !~ '^[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'recusado: token da execução inválido';
  END IF;
  -- a identidade inteira da fixture, em toda conversa-alvo, antes de apagar
  IF EXISTS (SELECT 1 FROM public.whatsapp_conversations c
              WHERE (c.id = ANY (v_conversas) OR c.phone IN ('5511900024101', '5511900024102'))
                -- IS NOT TRUE: nome ou telefone nulo também recusa (NOT de NULL
                -- seria NULL e a linha escaparia da conferência)
                AND (
                  ((c.id = 'e2410000-0000-4000-8000-0000000000c1' AND c.phone = '5511900024101'
                    AND c.contact_name ~ '^Mídia e2e desktop [0-9a-f]{12}$')
                   OR (c.id = 'e2410000-0000-4000-8000-0000000000c2' AND c.phone = '5511900024102'
                       AND c.contact_name ~ '^Mídia e2e celular [0-9a-f]{12}$'))
                  AND (v_token = '' OR right(c.contact_name, 12) = v_token)) IS NOT TRUE) THEN
    RAISE EXCEPTION 'recusado: há conversa nos IDs ou telefones do e2e da mídia que não é desta fixture; nada apagado';
  END IF;
  IF EXISTS (SELECT 1 FROM storage.objects
              WHERE bucket_id = 'whatsapp-media'
                AND split_part(name, '/', 2) IN (SELECT unnest(v_conversas)::text)) THEN
    RAISE EXCEPTION 'recusado: ainda há arquivos do e2e da mídia no Storage; use scripts/e2e/remover-atendimento-midia.sh';
  END IF;

  SELECT coalesce(array_agg(p.id), '{}') INTO v_pedidos
    FROM public.whatsapp_media_pedidos p
   WHERE p.conversation_id = ANY (v_conversas);

  DELETE FROM public.outbox_events WHERE aggregate_id = ANY (v_pedidos);
  DELETE FROM public.domain_events WHERE aggregate_id = ANY (v_pedidos);
  DELETE FROM public.whatsapp_messages WHERE conversation_id = ANY (v_conversas);
  -- os pedidos saem junto (ON DELETE CASCADE da conversa)
  DELETE FROM public.whatsapp_conversations WHERE id = ANY (v_conversas);
  -- a loja da semente volta ao padrão (desconectada, sem instância) depois da
  -- Evolution simulada da fixture
  UPDATE public.shops
     SET whatsapp_instance_name = NULL,
         whatsapp_status = 'disconnected',
         active_whatsapp_provider = 'evolution'
   WHERE slug = 'ci-semente-loja-a' AND owner_id = 'c1000000-0000-4000-8000-0000000000a1';
  -- devolve a fila isolada pela fixture (next_attempt_at = infinity volta a NULL,
  -- elegível como antes); só o que a fixture marcou tem esse valor
  UPDATE public.outbox_events SET next_attempt_at = NULL
   WHERE status = 'PENDING' AND next_attempt_at = 'infinity'::timestamptz;

  IF EXISTS (SELECT 1 FROM public.whatsapp_conversations WHERE id = ANY (v_conversas))
     OR EXISTS (SELECT 1 FROM public.whatsapp_media_pedidos WHERE conversation_id = ANY (v_conversas)) THEN
    RAISE EXCEPTION 'a remoção do e2e da mídia deixou sobra';
  END IF;
END
$remover$;
COMMIT;
