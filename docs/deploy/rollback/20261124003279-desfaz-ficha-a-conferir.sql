-- Desfaz 20261124003279 (ficha a conferir). Voltar o app ANTES: ele chama as funções que saem aqui.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3279 (volta): trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar(
  'public.sofia_reservar_por_mensagem(uuid,uuid,uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text,text,boolean)',
  '
     AND private.brizu_ficha_a_conferir_desde(_client_id) IS NULL', '');
SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
  '''numero_confirmado_pelo_estabelecimento_em'', (SELECT n.confirmado_em FROM private.brizu_ficha_numero AS n
                                                   WHERE n.client_id = c.id
                                                     AND private.brizu_ficha_corte(c.id, _user_id) = ''-infinity''),
           ', '');

DROP TRIGGER zz_brizu_numero_da_ficha_trocado ON public.clients;
DROP FUNCTION private.brizu_numero_da_ficha_trocado();
DROP FUNCTION public.brizu_confirmar_numero_da_ficha(uuid);
DROP FUNCTION public.brizu_numero_da_ficha(uuid);
DROP FUNCTION public.brizu_fichas_sem_nome_na_mensagem(uuid[]);
DROP FUNCTION public.brizu_fichas_a_conferir(uuid[]);
DROP FUNCTION private.brizu_ficha_a_conferir_desde(uuid);
DROP FUNCTION private.brizu_parada(timestamptz, timestamptz);
DROP TABLE private.brizu_ficha_numero;

COMMIT;
