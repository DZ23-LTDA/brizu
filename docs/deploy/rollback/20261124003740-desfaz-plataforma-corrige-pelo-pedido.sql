-- Rollback da 20261124003740 (a plataforma corrige pelo pedido). Volte o app ANTES.
-- As correções já feitas nas fichas e a auditoria ficam. Somem o valor pedido e o registro de aviso dos pedidos; do pedido
-- corrigido em parte, saem os campos já corrigidos, e o estabelecimento vê só o que falta.
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE public.lgpd_pedidos_titular IN ACCESS EXCLUSIVE MODE;

UPDATE public.lgpd_pedidos_titular AS p
   SET campos = ARRAY(SELECT x.campo FROM pg_catalog.unnest(p.campos) WITH ORDINALITY AS x (campo, n)
                       WHERE NOT x.campo = ANY (p.corrigidos) ORDER BY x.n),
       corrigidos = NULL  -- na mesma instrução: a trava exige corrigidos dentro de campos
 WHERE p.status = 'aberto' AND p.corrigidos IS NOT NULL;

DROP FUNCTION public.lgpd_avisos_de_correcao_sem_entrega(uuid);
DROP FUNCTION public.lgpd_aviso_de_correcao_entregue(uuid);
DROP FUNCTION public.lgpd_reservar_aviso_de_correcao();
DROP FUNCTION public.lgpd_plataforma_corrigir(uuid, uuid, text, text, text);
DROP FUNCTION public.lgpd_plataforma_abrir_correcao(uuid, uuid);
DROP FUNCTION private.lgpd_situacao_do_campo(public.lgpd_pedidos_titular, public.clients, text);
DROP FUNCTION public.lgpd_anotar_valores_do_pedido(text, text, jsonb);
DROP TRIGGER zzz_lgpd_apagar_valores_pedidos ON public.lgpd_pedidos_titular;
DROP FUNCTION private.lgpd_apagar_valores_pedidos();
DROP INDEX public.lgpd_pedidos_titular_aviso_pendente_idx;
ALTER TABLE public.lgpd_pedidos_titular
  DROP CONSTRAINT lgpd_pedidos_titular_aviso_check,
  DROP CONSTRAINT lgpd_pedidos_titular_corrigidos_check,
  DROP CONSTRAINT lgpd_pedidos_titular_valores_check,
  DROP COLUMN aviso_situacao,
  DROP COLUMN aviso,
  DROP COLUMN corrigidos,
  DROP COLUMN valores;

NOTIFY pgrst, 'reload schema';
COMMIT;
