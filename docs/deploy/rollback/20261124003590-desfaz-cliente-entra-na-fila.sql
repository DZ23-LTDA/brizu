-- Desfaz 20261124003590 (o cliente entra na lista de espera). Primeiro o app, que chama as quatro rotinas; depois este arquivo,
-- ANTES dos da 20261124003565 e da 20261124003417. Depois, regere a ACL do corte.
-- Ninguém sai da lista: os pedidos feitos pelo app continuam nela, e a equipe os tira. Só some a marca de quem pediu.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3590: o trecho não aparece uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
  $de$   WHERE (w.client_id = ANY (v_fichas) AND w.created_at >= private.brizu_ficha_corte(w.client_id, _user_id)) OR w.pedido_por = _user_id;$de$,
  $para$   WHERE w.client_id = ANY (v_fichas) AND w.created_at >= private.brizu_ficha_corte(w.client_id, _user_id);$para$);

DROP FUNCTION public.brizu_sair_da_fila(uuid);
DROP FUNCTION public.brizu_minhas_esperas();
DROP FUNCTION public.brizu_entrar_na_fila(uuid, date, uuid, uuid);
DROP FUNCTION public.brizu_fila_disponivel(uuid);
DROP FUNCTION private.brizu_limites_da_fila();
DROP TRIGGER brizu_fila_quem_pediu_nao_muda ON public.barber_waiting_list;
DROP FUNCTION private.brizu_fila_quem_pediu_nao_muda();
-- a visão volta a ser a da 20261124003514 (uma coluna não sai por OR REPLACE)
DROP VIEW public.fila_de_espera;
ALTER TABLE public.barber_waiting_list DROP COLUMN pedido_por;
CREATE VIEW public.fila_de_espera WITH (security_barrier = true, security_invoker = false) AS
SELECT f.id, f.shop_id, f.client_id, f.service_id, f.professional_id, f.window_start, f.window_end, f.status, f.offered_at,
       f.offered_appointment_id,
       CASE WHEN NOT (SELECT private.brizu_em_suporte()) THEN f.notes END AS notes,
       f.created_at, f.updated_at
  FROM public.barber_waiting_list f
 WHERE public.is_shop_staff(f.shop_id, (SELECT auth.uid()));
COMMENT ON VIEW public.fila_de_espera IS
  'Brizu 3514: a fila de espera para a equipe ler. Para o suporte a observação vem vazia. Gravar é em barber_waiting_list.';
-- visão simples aceita gravação, e esta passaria por cima das políticas da tabela
REVOKE ALL ON TABLE public.fila_de_espera FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.fila_de_espera TO authenticated;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;

NOTIFY pgrst, 'reload schema';
