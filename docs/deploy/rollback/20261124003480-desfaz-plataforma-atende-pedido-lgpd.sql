-- Rollback da 20261124003480 (a plataforma atende o Pedido LGPD sem gestão). Volte o app ANTES. Tanto faz antes ou depois do rollback da 20261124003507.
-- O que a plataforma já respondeu continua respondido. Se há algum, este arquivo PARA: apagar as colunas tiraria do
-- estabelecimento a prova de quem respondeu e por quê (a auditoria da plataforma fica).
-- As datas em que a gestão mudou se perdem: ao refazer a migração, todas passam a ser a dela, e pedido anterior pede justificativa.
BEGIN;
SET LOCAL lock_timeout = '10s';
LOCK TABLE public.lgpd_pedidos_titular IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.lgpd_pedidos_titular WHERE pela_plataforma) THEN
    RAISE EXCEPTION 'há pedido respondido pela plataforma; veja o começo deste arquivo';
  END IF;
END
$$;

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '20261124003480: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar('public.lgpd_anonimizar_ficha(uuid, uuid)',
  'NOT (private.lgpd_gerencia_loja(v_loja, _ator_id) OR private.lgpd_plataforma_atendendo(_pedido_id, _ator_id))',
  'NOT private.lgpd_gerencia_loja(v_loja, _ator_id)');
SELECT pg_temp.trocar('public.lgpd_recusar_pedido(uuid, uuid, text)',
  'NOT (private.lgpd_gerencia_loja(v_pedido.shop_id, _ator_id) OR private.lgpd_plataforma_atendendo(_pedido_id, _ator_id))',
  'NOT private.lgpd_gerencia_loja(v_pedido.shop_id, _ator_id)');
SELECT pg_temp.trocar('public.lgpd_listar_pedidos_plataforma(uuid)',
  '''sem_gestao'', private.lgpd_gestao_ausente(x.shop_id, x.prazo_em), ''vencido'', pg_catalog.now()', '''vencido'', pg_catalog.now()');
SELECT pg_temp.trocar('public.lgpd_listar_pedidos_plataforma(uuid)',
  'SELECT p.id, p.shop_id, p.loja_nome,', 'SELECT p.id, p.loja_nome,');
SELECT pg_temp.trocar('public.lgpd_listar_pedidos_da_loja(uuid, uuid)',
  '''horarios_sem_nome'', x.horarios_sem_nome,
               ''pela_plataforma'', x.pela_plataforma, ''plataforma_justificativa'', x.plataforma_justificativa)',
  '''horarios_sem_nome'', x.horarios_sem_nome)');

SELECT pg_temp.trocar('public.lgpd_meus_pedidos(uuid)',
  '''motivo_recusa'', p.motivo_recusa, ''pela_plataforma'', p.pela_plataforma)', '''motivo_recusa'', p.motivo_recusa)');
SELECT pg_temp.trocar('public.lgpd_meus_pedidos(uuid)',
  '''motivo_recusa'', o.motivo_recusa, ''pela_plataforma'', o.pela_plataforma)', '''motivo_recusa'', o.motivo_recusa)');

DROP FUNCTION public.lgpd_plataforma_atender(uuid, uuid, text, text, text, text);
DROP FUNCTION public.lgpd_plataforma_abrir_pedido(uuid, uuid);
DROP FUNCTION private.lgpd_plataforma_atendendo(uuid, uuid);
DROP TABLE private.lgpd_atendimentos_da_plataforma;
DROP FUNCTION private.lgpd_gestao_mudou_depois(uuid, timestamptz);
DROP FUNCTION private.lgpd_gestao_ausente(uuid, timestamptz);
DROP FUNCTION private.lgpd_contas_da_gestao(uuid);
DROP TRIGGER zz_lgpd_gestao_mudou ON public.shops;
DROP TRIGGER zz_lgpd_gestao_mudou ON public.shop_members;
DROP FUNCTION private.lgpd_marcar_mudanca_da_gestao();
DROP FUNCTION private.lgpd_papel_de_gestao(text);
DROP TABLE private.lgpd_gestao_mudou;
ALTER TABLE public.lgpd_pedidos_titular
  DROP CONSTRAINT lgpd_pedidos_titular_justificativa_check,
  DROP COLUMN plataforma_justificativa,
  DROP COLUMN pela_plataforma;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
