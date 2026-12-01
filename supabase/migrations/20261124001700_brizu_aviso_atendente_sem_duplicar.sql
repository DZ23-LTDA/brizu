-- Aviso "cliente pediu atendente humano" (platform_notifications, kind
-- 'whatsapp.human_handoff'): UM aviso por conversa por janela, para QUALQUER
-- escritor.
--
-- Dois escritores criam esse aviso, cada um com "procura e, se não achar,
-- insere":
--   * o gatilho detect_human_handoff (mensagem do cliente com palavra-chave);
--   * notifyHumanHandoff no webhook da Evolution
--     (src/routes/api/public/evolution-webhook/$instanceId.ts:137-180).
-- O gatilho já era seguro entre si (o UPDATE da conversa trava a linha antes
-- da checagem; prova em tests/sql/pedido-humano-concorrencia.sh). O webhook não
-- trava nada: duas requisições ao mesmo tempo (ex.: o TS detecta o pedido e a
-- regex do gatilho não) podem passar as duas pela checagem e inserir dois avisos.
--
-- Correção no banco, sem mexer em nenhum escritor: gatilho BEFORE INSERT que,
-- só para esse tipo de aviso, pega uma trava consultiva da conversa (até o fim
-- da transação), confere se já há aviso da mesma conversa na janela e, se
-- houver, descarta a linha (RETURN NULL). A janela é a MESMA do
-- detect_human_handoff: mesmo kind, mesma loja (source_shop_id), mesma conversa
-- e created_at > now() - 10 minutos.
--
-- O webhook não depende da linha devolvida pelo INSERT (não faz .select());
-- com a linha descartada o insert só não grava nada, sem erro.
-- Aviso sem conversa (metadata sem conversation_id) não trava nem é descartado.

CREATE OR REPLACE FUNCTION public.brizu_aviso_atendente_sem_duplicar()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_conversa text := NEW.metadata->>'conversation_id';
BEGIN
  IF NEW.kind IS DISTINCT FROM 'whatsapp.human_handoff' OR v_conversa IS NULL OR v_conversa = '' THEN
    RETURN NEW;
  END IF;

  -- uma conversa por vez; a outra transação espera o commit desta. Depois da
  -- trava, a consulta abaixo (função VOLATILE, READ COMMITTED) enxerga o aviso
  -- que a primeira gravou.
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu_handoff:' || v_conversa, 0));

  IF EXISTS (
    SELECT 1
      FROM public.platform_notifications pn
     WHERE pn.kind = 'whatsapp.human_handoff'
       AND pn.source_shop_id IS NOT DISTINCT FROM NEW.source_shop_id
       AND pn.metadata->>'conversation_id' = v_conversa
       AND pn.created_at > now() - interval '10 minutes'
  ) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.brizu_aviso_atendente_sem_duplicar() IS
  'Gatilho de platform_notifications: um aviso whatsapp.human_handoff por conversa por janela de 10 min (mesma regra do detect_human_handoff), atômico para qualquer escritor.';

-- função de gatilho: ninguém chama direto (o PostgreSQL só confere EXECUTE ao
-- criar o gatilho; ao disparar vale para qualquer papel que insira na tabela)
REVOKE ALL ON FUNCTION public.brizu_aviso_atendente_sem_duplicar() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.brizu_aviso_atendente_sem_duplicar() FROM anon, authenticated;

DROP TRIGGER IF EXISTS trg_platform_notifications_handoff_unico ON public.platform_notifications;
CREATE TRIGGER trg_platform_notifications_handoff_unico
  BEFORE INSERT ON public.platform_notifications
  FOR EACH ROW
  EXECUTE FUNCTION public.brizu_aviso_atendente_sem_duplicar();
