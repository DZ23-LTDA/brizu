-- Comprovante do sinal para quem pagou COMO CONVIDADO, sem conta (R62, cliente final).
--
-- Quem agenda pelo site sem conta é quem mais precisa de prova do sinal. A tela do pagamento
-- (agendamento.pagamento.tsx) já prova a posse por um token assinado de 2 horas, emitido pela rota de
-- agendamento e guardado só na sessão do navegador (src/lib/quest/token-agendamento.server.ts); o
-- servidor confere o token e chama esta função com a loja e o cliente que SAÍRAM DO TOKEN.
--
-- public.brizu_comprovante_do_convidado(_appointment_id, _shop_id, _client_id): confere que o
-- agendamento é daquela loja e daquela ficha e devolve o MESMO comprovante da conta
-- (private.brizu_montar_comprovante, 20261124003270): mesmas chaves, sem id do provedor, com CNPJ e razão
-- social sem CPF quando cadastrados. NULL para qualquer outra combinação (a mesma resposta). Só o
-- servidor (service_role) executa: navegador anônimo e logado não chamam esta função, porque ela confia
-- nos ids que recebe; quem prova a posse é o token.
-- Desfazer: docs/deploy/rollback/20261124003271-desfaz-comprovante-do-convidado.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.brizu_comprovante_do_convidado(
  _appointment_id uuid,
  _shop_id uuid,
  _client_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF _appointment_id IS NULL OR _shop_id IS NULL OR _client_id IS NULL THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM public.appointments ap
     WHERE ap.id = _appointment_id
       AND ap.shop_id = _shop_id
       AND ap.client_id = _client_id
  ) THEN
    RETURN NULL;
  END IF;
  RETURN private.brizu_montar_comprovante(_appointment_id);
END;
$$;
COMMENT ON FUNCTION public.brizu_comprovante_do_convidado(uuid, uuid, uuid) IS
  'Comprovante do pagamento para quem pagou sem conta: o servidor prova a posse pelo token e passa loja e ficha; só service_role executa (20261124003271).';
REVOKE ALL ON FUNCTION public.brizu_comprovante_do_convidado(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_comprovante_do_convidado(uuid, uuid, uuid) TO service_role;

DO $$
BEGIN
  IF has_function_privilege('anon', 'public.brizu_comprovante_do_convidado(uuid,uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_comprovante_do_convidado(uuid,uuid,uuid)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.brizu_comprovante_do_convidado(uuid,uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'permissões erradas em brizu_comprovante_do_convidado';
  END IF;
END $$;

COMMIT;
