-- Rollback da 20261124003417 (lista de espera que continua).
-- Ordem OBRIGATÓRIA: primeiro volte o app, que chama as duas funções; só então rode este SQL. Depois, regere a ACL do corte
-- (scripts/cutover/gerar-reconciliar-acl-funcoes.sql).
-- VOLTA A FALHA: quem já foi avisado uma vez volta para "oferecida" e não é mais avisado. Ninguém sai da lista.
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP POLICY "equipe poe na lista de espera" ON public.barber_waiting_list;
DROP POLICY "equipe muda a lista de espera" ON public.barber_waiting_list;
DROP POLICY "equipe tira da lista de espera" ON public.barber_waiting_list;
CREATE POLICY "staff write waiting" ON public.barber_waiting_list TO authenticated
  USING ((public.is_shop_staff(shop_id, auth.uid()) AND public.dz23_can_write(shop_id)))
  WITH CHECK ((public.is_shop_staff(shop_id, auth.uid()) AND public.dz23_can_write(shop_id)));

DROP FUNCTION public.brizu_fila_quem_reservou(uuid);
DROP FUNCTION public.brizu_ofertas_da_vaga(uuid, uuid);

UPDATE public.barber_waiting_list SET status = 'offered' WHERE status = 'waiting' AND offered_at IS NOT NULL;

COMMIT;

NOTIFY pgrst, 'reload schema';
