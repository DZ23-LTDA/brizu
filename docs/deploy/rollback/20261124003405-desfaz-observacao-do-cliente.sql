-- Desfaz a 20261124003405. Volte o app ANTES (ele grava e lê a tabela).
-- APAGA as observações já escritas. Faz as trocas ao contrário; se um trecho
-- tiver mudado depois, o desfazer inteiro aborta.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3405 (desfazer): trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
  '''repeticao_de'', a.recurrence_parent_id,
           ''sua_observacao'', (SELECT o.texto FROM public.brizu_observacoes_do_cliente AS o
                                 WHERE o.appointment_id = a.id AND a.agendado_por = _user_id),
           ''observacao_escrita_sem_conta'', (SELECT ''Há um texto escrito ao agendar sem conta. Você pode pedi-lo ao estabelecimento.''
                                 FROM public.brizu_observacoes_do_cliente AS o
                                 WHERE o.appointment_id = a.id AND a.agendado_por IS NULL))',
  '''repeticao_de'', a.recurrence_parent_id)');
SELECT pg_temp.trocar(
  'public.lgpd_anonimizar_ficha(uuid,uuid)',
  'UPDATE public.comandas SET notes = NULL WHERE client_id = v_ficha.id AND notes IS NOT NULL;
    DELETE FROM public.brizu_observacoes_do_cliente AS o USING public.appointments AS a
     WHERE o.appointment_id = a.id AND a.client_id = v_ficha.id;',
  'UPDATE public.comandas SET notes = NULL WHERE client_id = v_ficha.id AND notes IS NOT NULL;');
SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
  $de$('private.brizu_r49_provas_antes', 'gravado_em < pg_catalog.now() - interval ''30 days'''),
      ('public.brizu_observacoes_do_cliente', 'appointment_id IN (SELECT a.id FROM public.appointments AS a WHERE a.starts_at < pg_catalog.now() - interval ''12 months'')')$de$,
  $para$('private.brizu_r49_provas_antes', 'gravado_em < pg_catalog.now() - interval ''30 days''')$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
DROP FUNCTION public.brizu_gravar_observacao_do_cliente(uuid, text, uuid, text);
DROP TABLE public.brizu_observacoes_do_cliente;

COMMIT;
