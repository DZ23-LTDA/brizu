-- O convite de posse só vale para conta de e-mail provado e para loja sem dona (R64-A, commit 1).
--
-- Antes, public.redeem_shop_claim_invite entregava a loja a qualquer conta:
--   * de e-mail não confirmado (a página do convite criava a conta já confirmada, com o e-mail que a
--     pessoa digitasse: dava para registrar o e-mail de outra pessoa e virar dona com ele);
--   * mesmo com a loja já reivindicada: um segundo convite ainda ativo tirava a loja da dona nova.
-- E o servidor do app emitia e revogava em gravações soltas, sem conferir a situação: revogar pela tela
-- antiga devolvia para "imported" uma loja que já tinha dona, e o próximo convite a entregava a outra pessoa.
-- Agora tudo passa por três rotinas, só do servidor, que prendem primeiro a linha da LOJA (a mesma ordem
-- nas três: duas ao mesmo tempo esperam, não se travam em cruz):
--   * redeem_shop_claim_invite recusa SEM gastar o convite: loja com dona (already_claimed) ou fora do
--     catálogo (invite_inactive), e conta sem e-mail provado, excluída ou banida (email_not_confirmed). A
--     entrega encerra os outros convites da loja na mesma transação;
--   * brizu_emitir_convite_de_posse encerra o convite anterior e grava o novo; loja com dona é recusada;
--   * brizu_revogar_convite_de_posse só mexe em loja imported ou invited; loja com dona é recusada.
-- O e-mail é exigido mesmo com telefone provado: é por ele que a dona recupera o acesso. A conta criada pelo
-- código do WhatsApp tem um endereço interno (wa_<telefone>@dz23.local), que não é e-mail de ninguém.
BEGIN;
CREATE OR REPLACE FUNCTION public.redeem_shop_claim_invite(_token_hash text, _user_id uuid)
RETURNS TABLE(ok boolean, shop_id uuid, error text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_loja uuid;
  v_situacao text;
  v_inv public.shop_claim_invites%ROWTYPE;
BEGIN
  SELECT i.shop_id INTO v_loja FROM public.shop_claim_invites AS i WHERE i.token_hash = _token_hash;
  IF v_loja IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, 'invite_not_found'; RETURN;
  END IF;

  -- a loja e depois o convite: de dois resgates da mesma loja ao mesmo tempo, só o primeiro vale
  -- já entregue e devolvida ao catálogo pela revogação antiga: a dona dela continua sendo a dona
  SELECT CASE WHEN s.claimed_at IS NOT NULL AND s.claim_status IN ('imported', 'invited') THEN 'claimed' ELSE s.claim_status END
    INTO v_situacao FROM public.shops AS s WHERE s.id = v_loja FOR UPDATE;
  SELECT i.* INTO v_inv FROM public.shop_claim_invites AS i WHERE i.token_hash = _token_hash FOR UPDATE;

  IF v_situacao = 'claimed' THEN
    RETURN QUERY SELECT false, NULL::uuid, 'already_claimed'; RETURN;
  END IF;
  IF v_inv.id IS NULL OR v_inv.status <> 'active'
     OR v_situacao IS NULL OR v_situacao NOT IN ('imported', 'invited') THEN
    RETURN QUERY SELECT false, NULL::uuid, 'invite_inactive'; RETURN;
  END IF;
  IF v_inv.expires_at < now() THEN
    UPDATE public.shop_claim_invites SET status = 'expired' WHERE id = v_inv.id;
    RETURN QUERY SELECT false, NULL::uuid, 'invite_expired'; RETURN;
  END IF;

  -- quem resgata provou o e-mail da conta: o convite não é gasto antes disso
  IF NOT EXISTS (
    SELECT 1
      FROM auth.users AS conta
     WHERE conta.id = _user_id
       AND conta.deleted_at IS NULL
       AND (conta.banned_until IS NULL OR conta.banned_until <= statement_timestamp())
       AND nullif(btrim(conta.email), '') IS NOT NULL
       AND conta.email !~* '@dz23\.local$'
       AND conta.email_confirmed_at IS NOT NULL
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, 'email_not_confirmed'; RETURN;
  END IF;

  UPDATE public.shops
     SET owner_id    = _user_id,
         claim_status = 'claimed',
         claimed_at   = now(),
         updated_at   = now()
   WHERE id = v_loja;

  INSERT INTO public.shop_members(shop_id, user_id, role)
    VALUES (v_loja, _user_id, 'owner')
    ON CONFLICT DO NOTHING;

  UPDATE public.shop_claim_invites AS i
     SET status  = CASE WHEN i.id = v_inv.id THEN 'used' ELSE 'revoked' END,
         used_at = CASE WHEN i.id = v_inv.id THEN now() END,
         used_by = CASE WHEN i.id = v_inv.id THEN _user_id END
   WHERE i.shop_id = v_loja AND i.status = 'active';

  RETURN QUERY SELECT true, v_loja, NULL::text;
END;
$$;

-- A situação da loja, com a linha dela presa. Recusa a que tem dona e a que saiu do catálogo.
CREATE FUNCTION private.brizu_prender_loja_a_reivindicar(_shop_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_situacao text;
BEGIN
  SELECT CASE WHEN s.claimed_at IS NOT NULL AND s.claim_status IN ('imported', 'invited') THEN 'claimed' ELSE s.claim_status END
    INTO v_situacao FROM public.shops AS s WHERE s.id = _shop_id FOR UPDATE;
  IF v_situacao = 'claimed' THEN
    RAISE EXCEPTION 'Este negócio já tem dona. Atualize a página.' USING ERRCODE = '55000';
  END IF;
  IF v_situacao IS NULL OR v_situacao NOT IN ('imported', 'invited') THEN
    RAISE EXCEPTION 'Este negócio não está no catálogo a reivindicar. Atualize a página.' USING ERRCODE = '55000';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_prender_loja_a_reivindicar(uuid) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.brizu_emitir_convite_de_posse(
  _shop_id uuid, _token_hash text, _expira_em timestamptz, _ator uuid, _enviado_para text DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  PERFORM private.brizu_prender_loja_a_reivindicar(_shop_id);
  UPDATE public.shop_claim_invites SET status = 'revoked' WHERE shop_id = _shop_id AND status = 'active';
  INSERT INTO public.shop_claim_invites (shop_id, token_hash, expires_at, created_by, sent_to, status)
  VALUES (_shop_id, _token_hash, _expira_em, _ator, _enviado_para, 'active');
  UPDATE public.shops SET claim_status = 'invited' WHERE id = _shop_id;
END;
$$;

CREATE FUNCTION public.brizu_revogar_convite_de_posse(_shop_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_n integer;
BEGIN
  PERFORM private.brizu_prender_loja_a_reivindicar(_shop_id);
  UPDATE public.shop_claim_invites SET status = 'revoked' WHERE shop_id = _shop_id AND status = 'active';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  UPDATE public.shops SET claim_status = 'imported' WHERE id = _shop_id;
  RETURN v_n;
END;
$$;

REVOKE ALL ON FUNCTION public.redeem_shop_claim_invite(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_shop_claim_invite(text, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_emitir_convite_de_posse(uuid, text, timestamptz, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_emitir_convite_de_posse(uuid, text, timestamptz, uuid, text) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_revogar_convite_de_posse(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_revogar_convite_de_posse(uuid) TO service_role;
COMMIT;

NOTIFY pgrst, 'reload schema';
