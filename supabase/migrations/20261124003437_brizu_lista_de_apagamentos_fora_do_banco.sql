-- R64-C (003437): a lista do que foi apagado também fica fora do banco. Um backup restaurado volta no tempo, e
-- com o banco perdido não há de onde exportar: a rotina de hora em hora grava a lista num arquivo no servidor.
-- Só identificador, tipo e data. Precisa da 003369.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- o índice de apagada_em é criado fora daqui (docs/deploy/indices-pos-deploy.sql), sem travar as mensagens

-- 35 dias cobrem o maior prazo de cópia de segurança (30)
CREATE FUNCTION public.brizu_lista_de_apagamentos() RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT private.brizu_exportar_apagamentos(now() - interval '35 days');
$$;
REVOKE ALL ON FUNCTION public.brizu_lista_de_apagamentos() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_lista_de_apagamentos() TO service_role;

DO $prova$
BEGIN
  IF has_function_privilege('anon', 'public.brizu_lista_de_apagamentos()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_lista_de_apagamentos()', 'EXECUTE') THEN
    RAISE EXCEPTION 'lista de apagamentos aberta ao navegador';
  END IF;
END
$prova$;

SELECT private.brizu_agendar_rotina_do_app('brizu-lista-de-apagamentos', '7 * * * *', 'lista-de-apagamentos');
COMMIT;
