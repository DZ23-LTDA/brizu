-- Rollback da 20261124003404: devolve a política que deixava o cliente inserir a própria ficha pela API. Nada no
-- app a usa: só rode se algo de fora depender dela. O gatilho e a trava da 20261124002250 continuam barrando.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP POLICY IF EXISTS "Cli: public booking self insert" ON public.clients;
CREATE POLICY "Cli: public booking self insert" ON public.clients FOR INSERT TO authenticated
  WITH CHECK (
    (auth_user_id = (SELECT auth.uid()) OR user_id = (SELECT auth.uid()))
    AND private.shop_is_bookable(shop_id)
  );

COMMIT;
