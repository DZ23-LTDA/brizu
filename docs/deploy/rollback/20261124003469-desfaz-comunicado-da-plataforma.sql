-- Desfaz 20261124003469. Primeiro o app: o painel, a página pública e a rotina de cada minuto chamam as funções daqui.
-- APAGA os comunicados, quem tocou em "Li" e a lista de envio. Guarde antes (roteiro, item 1.209). A trilha fica.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3469: trecho não encontrado uma vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
'"comunicados_do_brizu" = avisos do Brizu que foram para o seu e-mail ou que você marcou como lidos, com a hora. Seus vínculos como dona ou equipe de uma loja',
'Seus vínculos como dona ou equipe de uma loja');

SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
$para$           'comunicados_do_brizu', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'titulo', c.titulo,
                      'email_enviado_em', e.enviado_em,
                      'lido_em', l.lido_em) ORDER BY c.publicado_em), '[]'::jsonb)
               FROM private.brizu_comunicados AS c
               LEFT JOIN private.brizu_comunicado_envios AS e ON e.comunicado_id = c.id AND e.user_id = _user_id
               LEFT JOIN private.brizu_comunicado_leituras AS l ON l.comunicado_id = c.id AND l.user_id = _user_id
              WHERE e.enviado_em IS NOT NULL OR l.lido_em IS NOT NULL),
           'lojas_de_que_e_dono', ($para$,
$de$           'lojas_de_que_e_dono', ($de$);

SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
'(''public.device_tokens'', ''NOT is_active''),
      (''private.brizu_comunicado_envios'', ''created_at < pg_catalog.now() - interval ''''180 days''''''),
      (''private.brizu_comunicado_leituras'', ''comunicado_id IN (SELECT c.id FROM private.brizu_comunicados AS c WHERE c.encerrado_em < pg_catalog.now() - interval ''''5 years'''')''),',
'(''public.device_tokens'', ''NOT is_active''),');

DROP FUNCTION public.brizu_comunicado_guardar(uuid, text, text, text, timestamptz, timestamptz, timestamptz, text, text, boolean, boolean);
DROP FUNCTION public.brizu_comunicado_apagar_rascunho(uuid);
DROP FUNCTION public.brizu_comunicado_publicar(uuid, boolean);
DROP FUNCTION public.brizu_comunicado_mudar_fim(uuid, timestamptz);
DROP FUNCTION public.brizu_comunicado_encerrar(uuid);
DROP FUNCTION public.brizu_comunicados_da_plataforma();
DROP FUNCTION public.brizu_comunicado_alcance(text, text);
DROP FUNCTION public.brizu_comunicado_quem_leu(uuid);
DROP FUNCTION public.brizu_comunicados_do_painel(uuid);
DROP FUNCTION public.brizu_comunicado_li(uuid, uuid);
DROP FUNCTION public.brizu_comunicados_ao_cliente(uuid);
DROP FUNCTION public.brizu_comunicados_a_enviar(integer);
DROP FUNCTION public.brizu_registrar_envio_do_comunicado(uuid, text, jsonb, text);
DROP FUNCTION private.brizu_comunicado_exigir_plataforma();
DROP FUNCTION private.brizu_comunicado_email_da_conta(uuid);
DROP FUNCTION private.brizu_comunicado_pessoas(text, text, uuid);
DROP FUNCTION private.brizu_comunicados_no_ar(uuid);
DROP FUNCTION private.brizu_comunicado_vale_para(text, text, uuid);
DROP TABLE private.brizu_comunicado_envios, private.brizu_comunicado_leituras, private.brizu_comunicados;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
