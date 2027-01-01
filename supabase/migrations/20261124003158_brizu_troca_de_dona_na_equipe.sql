-- PLANO-BRIZU R63: na troca de dona, a anterior sai da equipe e a nova entra, na mesma gravação.
--
-- Antes: os caminhos que trocam shops.owner_id (platformChangeShopOwner, platformRecoveryRecreateOwner
-- e redeem_shop_claim_invite) incluíam a nova dona e deixavam a anterior em shop_members com papel
-- owner. Pela régua brizu_dona_da_loja (20261124003146) ela seguia lendo e pagando comissões, lendo e
-- lançando no financeiro, e pelas outras políticas seguia na gestão da loja. E a nova entrava numa
-- segunda gravação: se ela falhasse, a loja ficava com dona fora da equipe; com duas trocas ao mesmo
-- tempo, quem já tinha deixado de ser a dona podia entrar depois, como owner.
--
-- Agora um gatilho faz as duas coisas na própria troca, seja qual for o caminho:
-- 1. sai a linha de papel owner de quem era shops.owner_id, só naquela loja. O sócio, a mesma pessoa
--    em outra loja e um papel que ela já tivesse na equipe (admin, gerente, recepção, profissional)
--    não mudam;
-- 2. entra a nova como owner; se ela já era da equipe com outro papel, passa a owner. Gravar de novo a
--    mesma dona só faz esta parte: é o que "Recriar owner" usa para consertar a loja cuja dona está
--    fora da equipe.
--
-- O resto segue pelos gatilhos que já existem: sem vínculo, a ficha de profissional da anterior perde
-- o login (shop_members_99_professional_link_cleanup) e continua na loja com o histórico e as
-- comissões, e os tokens de aparelho daquela loja são desativados. O papel global owner em user_roles
-- fica: sozinho não abre loja nenhuma, e a pessoa pode ser dona de outra.
--
-- Trocas antigas não são desfeitas, porque o banco não distingue sócio de ex-dona: o passo 38 do
-- pre-voo-migracoes.sql lista os casos para conferir.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION private.brizu_troca_de_dona_na_equipe()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  DELETE FROM public.shop_members m
   WHERE m.shop_id = NEW.id
     AND m.user_id = OLD.owner_id
     AND m.user_id <> NEW.owner_id
     AND m.role = 'owner';
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (NEW.id, NEW.owner_id, 'owner')
  ON CONFLICT (shop_id, user_id) DO UPDATE SET role = excluded.role;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_troca_de_dona_na_equipe() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER shops_50_troca_de_dona_na_equipe
  AFTER UPDATE OF owner_id ON public.shops
  FOR EACH ROW WHEN (NEW.owner_id IS NOT NULL)
  EXECUTE FUNCTION private.brizu_troca_de_dona_na_equipe();

COMMIT;
