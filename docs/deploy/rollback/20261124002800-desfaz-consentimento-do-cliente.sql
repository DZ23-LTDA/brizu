-- Desfaz a 20261124002800 (consentimento do cliente, F27-8).
--
-- Os registros já gravados em client_consents FICAM, com a coluna origem: são a
-- prova do aceite e da recusa.
--
-- A escrita direta da equipe em client_consents NÃO volta: o app anterior nunca
-- escreveu na tabela (só brizu_nao_chamar_mais, por função), e reabri-la
-- deixaria gravar aceite por cima de recusa. Publicar antes o app sem o cartão
-- "Avisos e ofertas".
--
-- DEPOIS de desfazer, para o próximo push não reaplicar a 2800 enquanto o
-- arquivo dela estiver no repositório:
--   supabase migration repair --status applied 20261124002800
-- ("applied" grava a versão no histórico; "reverted" a apaga e o push reaplica.)
BEGIN;
SET LOCAL lock_timeout = '15s';

DROP FUNCTION IF EXISTS public.brizu_definir_meu_consentimento(uuid, boolean, text);
DROP FUNCTION IF EXISTS public.brizu_meus_consentimentos();
DROP FUNCTION IF EXISTS private.brizu_telefone_e_do_titular(text);
DROP TRIGGER IF EXISTS zz_brizu_aceite_cai_com_a_ficha ON public.clients;
DROP FUNCTION IF EXISTS private.brizu_aceite_cai_com_a_ficha();
DROP TRIGGER IF EXISTS dz23_zz_brizu_aceite_cai_com_a_conta ON auth.users;
DROP FUNCTION IF EXISTS private.brizu_aceite_cai_com_a_conta();
-- FALHA FECHADO: a regra antiga não volta. Sem o cartão no app o cliente não
-- tem como revogar, e ela reativaria aceites sem prova (os que a equipe podia
-- gravar antes e os de texto não aprovado). Depois do rollback a campanha não
-- considera ninguém; reaplicar a 2800 devolve a regra dela
CREATE OR REPLACE FUNCTION private.dz23_has_active_marketing_consent(_shop_id uuid, _client_id uuid, _at timestamp with time zone DEFAULT transaction_timestamp()) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT false;
$$;

DROP FUNCTION IF EXISTS private.brizu_texto_do_aceite_de_marketing();

-- brizu_nao_chamar_mais como na 20261124002490
CREATE OR REPLACE FUNCTION public.brizu_nao_chamar_mais(_shop_id uuid, _client_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NOT coalesce(public.brizu_gerencia_da_loja(_shop_id, auth.uid()), false) THEN
    RAISE EXCEPTION 'só quem gerencia a loja registra este pedido' USING ERRCODE = '42501';
  END IF;

  -- a trava na ficha serializa dois cliques: um registro só
  PERFORM 1 FROM public.clients c
    WHERE c.id = _client_id AND c.shop_id = _shop_id
      FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'cliente não é desta loja' USING ERRCODE = '42501';
  END IF;

  IF (SELECT m.status FROM public.client_consents m
       WHERE m.shop_id = _shop_id AND m.client_id = _client_id
         AND m.consent_type = 'marketing'
       ORDER BY m.created_at DESC, (m.status = 'revoked') DESC, m.id DESC
       LIMIT 1) = 'revoked' THEN
    RETURN;
  END IF;

  INSERT INTO public.client_consents
    (shop_id, client_id, consent_type, document_reference, document_version,
     status, revoked_at, actor_user_id, notes)
  VALUES
    (_shop_id, _client_id, 'marketing', 'pedido-para-nao-ser-chamado', '1',
     'revoked', now(), auth.uid(), 'Marcado em Clientes que sumiram: não chamar mais.');
END $$;

REVOKE ALL ON FUNCTION public.brizu_nao_chamar_mais(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_nao_chamar_mais(uuid, uuid) TO authenticated, service_role;

DO $$
BEGIN
  IF to_regclass('supabase_migrations.schema_migrations') IS NOT NULL THEN
    DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261124002800';
  END IF;
END $$;

NOTIFY pgrst, 'reload schema';
COMMIT;
