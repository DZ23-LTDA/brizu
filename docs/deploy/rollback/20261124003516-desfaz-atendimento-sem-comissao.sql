-- Desfaz 20261124003516. Primeiro o app: as telas de comissão chamam as cinco rotinas daqui. Rode ANTES do da 20261124003474.
-- As comissões já criadas ficam, com a explicação no histórico delas. Somem os pedidos e as respostas "sem comissão".
-- Depois, regere a ACL do corte: o roteiro atual cita as funções que saem daqui.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- com pedido guardado, só segue quem disser que já copiou: SET brizu.historico_guardado = 'sim'; na mesma sessão
DO $$
BEGIN
  IF coalesce(current_setting('brizu.historico_guardado', true), '') <> 'sim'
     AND EXISTS (SELECT 1 FROM private.brizu_pedidos_de_comissao) THEN
    RAISE EXCEPTION '3516: há pedidos. Guarde-os (roteiro, item 1.254) e rode antes: SET brizu.historico_guardado = ''sim'';';
  END IF;
END $$;

DROP TRIGGER zz_pedido_de_comissao_segue_o_atendimento ON public.appointments;
DROP FUNCTION private.brizu_pedido_segue_o_atendimento();
DROP FUNCTION public.brizu_responder_pedido_de_comissao(bigint, text, integer);
DROP FUNCTION public.brizu_retirar_pedido_de_comissao(bigint);
DROP FUNCTION public.brizu_pedir_comissao(uuid, text);
DROP FUNCTION public.brizu_sem_comissao_da_loja(uuid);
DROP FUNCTION public.brizu_sem_comissao_minhas(uuid);
DROP FUNCTION private.brizu_bloqueio_do_pedido_de_comissao(uuid, text);
DROP FUNCTION private.brizu_desde_do_pedido_de_comissao();
DROP FUNCTION private.brizu_atendimentos_sem_comissao(uuid, timestamp with time zone, uuid);
DROP TABLE private.brizu_pedidos_de_comissao;

COMMIT;

NOTIFY pgrst, 'reload schema';
