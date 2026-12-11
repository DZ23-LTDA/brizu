-- Compensação da instância da Evolution só com o lease garantido (achado ALTO
-- do Codex na auditoria do lote Evolution adf6928; lote próprio por decisão do
-- orquestrador, 2026-12-07).
--
-- Antes: quando conectar ou reconectar falhava, o servidor LIBERAVA o lease da
-- operação e só depois apagava a instância na Evolution, pelo nome. Entre os
-- dois passos, outra geração "present" podia tomar a loja e criar a instância
-- com o mesmo nome; o delete atrasado apagava a instância nova.
--
-- Agora o servidor chama evolution_reservar_compensacao ANTES de liberar. Ela
-- trava a linha do lease (FOR UPDATE) e só autoriza o delete em dois casos:
--   (a) o lease ainda é da tentativa que falhou (mesmo token, mesma geração, no
--       prazo). O prazo é estendido para cobrir o delete.
--   (b) um DELETE da loja já terminou: intenção "absent", nenhum lease vivo e a
--       loja sem vínculo. A compensação toma um lease "absent" próprio (geração
--       nova, o token da tentativa).
-- Em qualquer outro caso (por exemplo, uma geração "present" nova tomou a
-- loja), devolve pode_apagar = false e o servidor NÃO apaga nada.
--
-- Nos dois casos o nome tem de ser o registrado na operação (o da tentativa, ou
-- o que o DELETE concluído apagou); nome diferente não é autorizado.
--
-- Teto curto: o prazo do lease passa a ser exatamente now() + _lease_seconds
-- (30 s por padrão, 15 a 60 s), mesmo que o claim original tenha pedido mais; o
-- delete na Evolution tem tempo-limite de 15 s. Se o processo morrer entre a
-- reserva e o delete, o lease vence sozinho e NADA apaga depois (o servidor
-- registra no log, antes do delete, a instância que pode ter ficado órfã). Se o
-- delete termina sem resultado confirmado (recusa 4xx, tempo-limite, rede, 5xx), o
-- servidor NÃO libera o lease: sob ele (renovado antes de cada passo) confirma
-- até 2 vezes no provedor (ausente = aplicado, libera; viva = repete o delete).
--
-- RISCO RESIDUAL ACEITO (decisão do orquestrador, 2026-12-07): se o provedor
-- ficar sem resposta nas 3 tentativas (~75 s), o lease vence (logger.error com
-- a loja, o nome e a geração). Se depois o provedor aplicar um DELETE que ficou
-- na fila, ele apaga a instância de uma geração nova com o mesmo nome. O efeito
-- é recuperável (novo QR) e o Brizu está antes da produção. O fechamento
-- definitivo (compensação pendente persistente, claim recusando "present"
-- enquanto pendente e reconciliação que confirma a ausência) é o lote seguinte,
-- obrigatório antes de qualquer produção.
-- A liberação final (release_evolution_instance_operation) exige o mesmo token
-- E a mesma geração: não solta o lease de outra geração.
--
-- Enquanto o lease da compensação vale, claim_evolution_instance_operation
-- recusa "present" (operation_in_progress / delete_in_progress), então nenhuma
-- instância nova nasce entre a reserva e o delete. O servidor libera o lease
-- (release_evolution_instance_operation) só DEPOIS do delete, com a geração
-- que esta função devolveu.
BEGIN;

CREATE OR REPLACE FUNCTION public.evolution_reservar_compensacao(
  _shop_id uuid,
  _token uuid,
  _generation bigint,
  _instance_name text,
  _lease_seconds integer DEFAULT 30
) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
DECLARE
  op public.evolution_instance_operation_leases%ROWTYPE;
  vinculo text;
BEGIN
  IF NOT (coalesce(auth.role(), '') = 'service_role' OR session_user IN ('supabase_admin', 'postgres')) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF _shop_id IS NULL OR _token IS NULL OR _generation IS NULL
     OR nullif(btrim(_instance_name), '') IS NULL
     OR _lease_seconds IS NULL OR _lease_seconds < 15 OR _lease_seconds > 60 THEN
    RAISE EXCEPTION 'invalid evolution compensation' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO op
  FROM public.evolution_instance_operation_leases
  WHERE shop_id = _shop_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('pode_apagar', false, 'motivo', 'sem_operacao');
  END IF;

  -- (a) o lease ainda é desta tentativa, para o mesmo nome: o prazo passa a ser
  -- exatamente now() + _lease_seconds (teto absoluto de 60 s, mesmo que o claim
  -- tenha pedido mais)
  IF op.lease_token = _token AND op.generation = _generation
     AND op.lease_expires_at > now()
     AND op.instance_name IS NOT DISTINCT FROM _instance_name THEN
    UPDATE public.evolution_instance_operation_leases
    SET lease_expires_at = now() + make_interval(secs => _lease_seconds),
        updated_at = now()
    WHERE shop_id = _shop_id;
    RETURN jsonb_build_object('pode_apagar', true, 'generation', op.generation, 'caso', 'lease_proprio');
  END IF;

  -- (b) um DELETE já terminou e ninguém tomou a loja: a compensação toma um
  -- lease "absent" próprio (nenhuma geração "present" nasce enquanto ele vale).
  -- Só para o MESMO nome que o DELETE concluído registrou: um nome diferente
  -- pode ser de outra geração e não é apagado.
  SELECT whatsapp_instance_name INTO vinculo FROM public.shops WHERE id = _shop_id;
  IF op.desired_state = 'absent'
     AND (op.lease_token IS NULL OR op.lease_expires_at <= now())
     AND vinculo IS NULL
     AND op.instance_name IS NOT DISTINCT FROM _instance_name THEN
    UPDATE public.evolution_instance_operation_leases
    SET generation = generation + 1,
        lease_token = _token,
        lease_expires_at = now() + make_interval(secs => _lease_seconds),
        updated_at = now()
    WHERE shop_id = _shop_id
    RETURNING * INTO op;
    RETURN jsonb_build_object('pode_apagar', true, 'generation', op.generation, 'caso', 'apos_delete');
  END IF;

  RETURN jsonb_build_object(
    'pode_apagar', false,
    'motivo', CASE
      -- a própria tentativa (mesmo token e geração): o prazo venceu, ou o nome difere
      WHEN op.lease_token = _token AND op.generation = _generation
           AND op.lease_expires_at <= now() THEN 'lease_vencido'
      WHEN op.lease_token = _token AND op.generation = _generation THEN 'nome_diferente'
      WHEN op.lease_token IS NOT NULL AND op.lease_expires_at > now() THEN 'outra_operacao_em_curso'
      WHEN op.desired_state = 'present' THEN 'nova_geracao_present'
      WHEN vinculo IS NOT NULL THEN 'vinculo_presente'
      ELSE 'nome_diferente'
    END
  );
END;
$$;

COMMENT ON FUNCTION public.evolution_reservar_compensacao(uuid, uuid, bigint, text, integer) IS
  'Autoriza (sob FOR UPDATE do lease) o delete da instância de uma tentativa de conectar/reconectar que falhou: só com o lease da própria tentativa ou depois de um DELETE concluído sem nova geração. Só service_role. Ver migração 20261124002060.';

REVOKE EXECUTE ON FUNCTION public.evolution_reservar_compensacao(uuid, uuid, bigint, text, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.evolution_reservar_compensacao(uuid, uuid, bigint, text, integer)
  TO service_role;

COMMIT;
