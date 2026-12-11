-- Gravação ATÔMICA do estado da assinatura (status + vencimento) em shops.
--
-- Por quê (auditorias Codex/Qwen, 2026-11-25): o webhook da Stripe lia o
-- vencimento e depois gravava; a rotina de cobrança gravava o atraso a partir
-- de uma lista lida antes. Duas gravações concorrentes (ou um evento antigo)
-- podiam marcar como atrasada uma loja que acabou de pagar. Aqui a decisão e a
-- escrita acontecem num único UPDATE (a linha fica travada durante ele).
--
-- Regras do vencimento (plan_expires_at), base da carência de 3 dias:
--   * atraso (past_due): a carência conta do vencimento NÃO PAGO — o início do
--     período informado (na Stripe o fim do período já é o do período novo).
--     Nunca avança: fica a data mais antiga entre ela, o vencimento já vencido
--     gravado e agora. Assim eventos repetidos não reiniciam a carência.
--   * demais situações: o fim do período informado; sem ele, mantém o atual.
--   * _versao (webhook da Stripe): o instante em que o estado foi CONSULTADO na
--     Stripe. Só grava se for mais novo que o último gravado
--     (shops.plan_estado_versao): duas consultas simultâneas que chegam fora de
--     ordem não deixam o retrato velho ("atrasado") apagar o novo ("pago").
--   * _esperado_status/_esperado_vencimento: só grava se a loja ainda está como
--     o chamador leu (a rotina de cobrança usa para não sobrescrever uma
--     renovação que chegou no meio). Nada gravado: gravado = false.
ALTER TABLE public.shops ADD COLUMN IF NOT EXISTS plan_estado_versao timestamptz;
COMMENT ON COLUMN public.shops.plan_estado_versao IS
  'Instante da consulta à Stripe que gerou o estado gravado (brizu_gravar_estado_assinatura). Estados mais antigos são recusados.';

DROP FUNCTION IF EXISTS public.brizu_gravar_estado_assinatura(uuid, text, text, text, timestamptz, timestamptz, text, timestamptz);
CREATE OR REPLACE FUNCTION public.brizu_gravar_estado_assinatura(
  _shop_id uuid,
  _status text,
  _plan text,
  _cycle text,
  _inicio_periodo timestamptz,
  _fim_periodo timestamptz,
  _esperado_status text DEFAULT NULL,
  _esperado_vencimento timestamptz DEFAULT NULL,
  _versao timestamptz DEFAULT NULL
)
RETURNS TABLE(gravado boolean, vencimento timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fn$
DECLARE
  v_venc timestamptz;
BEGIN
  IF _status NOT IN ('active', 'past_due', 'canceled', 'unpaid', 'trialing') THEN
    RAISE EXCEPTION 'brizu_gravar_estado_assinatura: status invalido';
  END IF;

  UPDATE public.shops s
  SET plan = _plan,
      plan_status = _status,
      plan_cycle = _cycle,
      plan_expires_at = CASE
        WHEN _status = 'past_due' THEN
          -- least ignora NULL; o gravado só conta se já venceu. A fatura de
          -- renovação falha ~1 h ANTES do fim do período pago: o início do
          -- período novo (= fim do pago) ainda é futuro e vale como vencimento
          -- — nada é cortado antes do que foi pago.
          -- Sem início de período não pago (sem fatura em aberto): mantém o
          -- vencimento gravado; só sem nenhum, começa agora.
          CASE WHEN _inicio_periodo IS NULL THEN coalesce(s.plan_expires_at, now())
               ELSE least(
                 _inicio_periodo,
                 CASE WHEN s.plan_expires_at <= now() THEN s.plan_expires_at END
               )
          END
        ELSE coalesce(_fim_periodo, s.plan_expires_at)
      END,
      plan_estado_versao = CASE WHEN _versao IS NULL THEN s.plan_estado_versao
                                ELSE greatest(coalesce(s.plan_estado_versao, '-infinity'::timestamptz), _versao) END,
      updated_at = now()
  WHERE s.id = _shop_id
    AND (_versao IS NULL OR s.plan_estado_versao IS NULL OR s.plan_estado_versao <= _versao)
    AND (_esperado_status IS NULL OR s.plan_status IS NOT DISTINCT FROM _esperado_status)
    AND (_esperado_vencimento IS NULL OR s.plan_expires_at = _esperado_vencimento)
  RETURNING s.plan_expires_at INTO v_venc;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, NULL::timestamptz;
    RETURN;
  END IF;
  RETURN QUERY SELECT true, v_venc;
END;
$fn$;

REVOKE ALL ON FUNCTION public.brizu_gravar_estado_assinatura(uuid, text, text, text, timestamptz, timestamptz, text, timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_gravar_estado_assinatura(uuid, text, text, text, timestamptz, timestamptz, text, timestamptz, timestamptz)
  TO service_role;
