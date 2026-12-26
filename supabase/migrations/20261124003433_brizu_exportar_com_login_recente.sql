-- Exportar clientes pede login recente, e a dona fica sabendo quando outra pessoa exporta.
--
--   1. private.brizu_login_recente(): a sessão de quem chama entrou nos últimos 15 minutos? Lê o amr do token, a mesma
--      régua da tela (src/lib/conta/login-recente.ts). É a única conferência do banco para ação sensível: recusa nova
--      (por exemplo, a sessão aberta pela plataforma) entra nela, na âncora [encaixe:recusa].
--   2. brizu_exportar_clientes recusa com LOGIN_RECENTE_NECESSARIO; a tela pede para entrar de novo e volta ao mesmo lugar.
--   3. Toda exportação avisa a dona por e-mail, mesmo a feita pela conta dela: quem, quando e quantos, sem dado de cliente. Ele
--      entra na fila na mesma transação da lista: nem quem chama a API direto exporta sem avisar.
--   4. A fila private.brizu_avisos_por_email serve a outros avisos de conta. A linha sai em 30 dias, ou com a conta.
-- Estabelecimento suspenso ou com o plano vencido continua exportando: os dados são dele.
-- Prova: tests/sql/exportar-clientes.sql e tests/sql/aviso-de-exportacao.sql. Roteiro: item 1.173.
-- Rollback: docs/deploy/rollback/20261124003433-desfaz-exportar-com-login-recente.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

CREATE FUNCTION private.brizu_login_recente()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_array_elements(
             CASE WHEN pg_catalog.jsonb_typeof(auth.jwt() -> 'amr') = 'array' THEN auth.jwt() -> 'amr' ELSE '[]'::jsonb END) AS m
     WHERE CASE WHEN pg_catalog.jsonb_typeof(m -> 'timestamp') = 'number'
                THEN (m ->> 'timestamp')::numeric
                     -- 1 minuto à frente: diferença de relógio entre o Auth e o banco; mais que isso não é login
                     BETWEEN extract(epoch FROM pg_catalog.clock_timestamp() - interval '15 minutes')
                         AND extract(epoch FROM pg_catalog.clock_timestamp() + interval '1 minute')
                ELSE false END) /* [encaixe:recusa] */;
$$;
COMMENT ON FUNCTION private.brizu_login_recente() IS
  'Brizu 3433: quem chama entrou na conta nos últimos 15 minutos (amr do token). A conferência única das ações sensíveis no banco.';
REVOKE ALL ON FUNCTION private.brizu_login_recente() FROM PUBLIC, anon, authenticated, service_role;

CREATE TABLE private.brizu_avisos_por_email (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  tipo text NOT NULL,
  -- o que o texto precisa: nunca dado de cliente
  dados jsonb NOT NULL DEFAULT '{}'::jsonb,
  estado text NOT NULL DEFAULT 'pendente' CHECK (estado IN ('pendente', 'enviado', 'desistido')),
  -- montada na primeira tentativa: a repetição manda o MESMO corpo (Idempotency-Key)
  mensagem jsonb,
  primeira_tentativa_em timestamptz,
  reservado_ate timestamptz,
  motivo text,
  criado_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX brizu_avisos_por_email_pendentes ON private.brizu_avisos_por_email (criado_em) WHERE estado = 'pendente';
CREATE INDEX brizu_avisos_por_email_conta ON private.brizu_avisos_por_email (user_id);
REVOKE ALL ON TABLE private.brizu_avisos_por_email FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_avisos_por_email IS
  'Brizu 3433: avisos de segurança à espera de envio. O endereço é lido na hora de enviar, nunca guardado antes.';

-- Reserva por 5 minutos os próximos. Desiste depois de 3 dias sem tentar, ou 23 h depois da primeira tentativa (a chave que
-- impede o envio repetido vale 24 h no provedor). Conta sem e-mail verdadeiro e confirmado sai sem destino.
CREATE FUNCTION public.brizu_avisos_a_enviar(_limite integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_lista jsonb;
BEGIN
  UPDATE private.brizu_avisos_por_email a
     SET estado = 'desistido', motivo = 'prazo', mensagem = NULL
   WHERE a.estado = 'pendente'
     AND (a.primeira_tentativa_em < pg_catalog.now() - interval '23 hours'
          OR (a.primeira_tentativa_em IS NULL AND a.criado_em < pg_catalog.now() - interval '3 days'))
     AND (a.reservado_ate IS NULL OR a.reservado_ate < pg_catalog.now());

  WITH c AS (
    SELECT a.id FROM private.brizu_avisos_por_email a
     WHERE a.estado = 'pendente' AND (a.reservado_ate IS NULL OR a.reservado_ate < pg_catalog.now())
     ORDER BY a.criado_em, a.id
     LIMIT least(greatest(coalesce(_limite, 0), 0), 50)
     FOR UPDATE SKIP LOCKED
  ), r AS (
    UPDATE private.brizu_avisos_por_email a
       SET reservado_ate = pg_catalog.now() + interval '5 minutes'
      FROM c WHERE a.id = c.id
    RETURNING a.*
  )
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', r.id, 'tipo', r.tipo, 'dados', r.dados, 'mensagem', r.mensagem,
           'destino', (SELECT u.email FROM auth.users u
                        WHERE u.id = r.user_id AND u.deleted_at IS NULL AND u.email_confirmed_at IS NOT NULL
                          AND u.email !~* '@dz23\.local$')
         ) ORDER BY r.criado_em, r.id), '[]'::jsonb)
    INTO v_lista FROM r;
  RETURN v_lista;
END;
$$;
COMMENT ON FUNCTION public.brizu_avisos_a_enviar(integer) IS
  'Brizu 3433: reserva os próximos avisos de segurança por e-mail e diz para onde vão. Só o servidor.';
REVOKE ALL ON FUNCTION public.brizu_avisos_a_enviar(integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_avisos_a_enviar(integer) TO service_role;

-- 'tentando' grava a mensagem ANTES de chamar o provedor; 'enviado' e 'desistido' encerram e apagam o texto
CREATE FUNCTION public.brizu_registrar_envio_do_aviso(_id uuid, _resultado text, _mensagem jsonb DEFAULT NULL, _motivo text DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF _resultado IS NULL OR _resultado NOT IN ('tentando', 'enviado', 'desistido') THEN
    RAISE EXCEPTION 'resultado inválido' USING ERRCODE = '22023';
  END IF;
  UPDATE private.brizu_avisos_por_email a SET
    estado = CASE WHEN _resultado = 'tentando' THEN a.estado ELSE _resultado END,
    mensagem = CASE WHEN _resultado = 'tentando' THEN coalesce(a.mensagem, _mensagem) END,
    primeira_tentativa_em = CASE WHEN _resultado = 'tentando' THEN coalesce(a.primeira_tentativa_em, pg_catalog.now())
                                 ELSE a.primeira_tentativa_em END,
    motivo = _motivo
   WHERE a.id = _id AND a.estado = 'pendente';
  RETURN FOUND;
END;
$$;
COMMENT ON FUNCTION public.brizu_registrar_envio_do_aviso(uuid, text, jsonb, text) IS
  'Brizu 3433: anota a tentativa, o envio ou a desistência de um aviso de segurança. Só o servidor.';
REVOKE ALL ON FUNCTION public.brizu_registrar_envio_do_aviso(uuid, text, jsonb, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_registrar_envio_do_aviso(uuid, text, jsonb, text) TO service_role;

-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3433: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

-- depois da conferência de quem pede: quem não é dona nem sócia continua sem saber de nada
SELECT pg_temp.trocar(
  'public.brizu_exportar_clientes(uuid,boolean)',
  '  IF _so_ativos IS NULL THEN',
  '  IF NOT private.brizu_login_recente() THEN
    RAISE EXCEPTION ''LOGIN_RECENTE_NECESSARIO'' USING ERRCODE = ''P0001'';
  END IF;
  IF _so_ativos IS NULL THEN');
SELECT pg_temp.trocar(
  'public.brizu_exportar_clientes(uuid,boolean)',
  '  RETURN pg_catalog.jsonb_build_object(''quantidade'', v_quantos, ''clientes'', v_lista);',
  '  -- a dona recebe quem, quando e quantos, também quando a saída foi pela conta dela: pode não ter sido ela
  INSERT INTO private.brizu_avisos_por_email (user_id, tipo, dados)
  SELECT s.owner_id, ''clientes.exportados'',
         pg_catalog.jsonb_build_object(
           ''estabelecimento'', s.name, ''fuso'', s.timezone, ''quando'', pg_catalog.clock_timestamp(), ''quantidade'', v_quantos,
           ''com_arquivados'', NOT _so_ativos, ''pela_dona'', s.owner_id = v_quem,
           ''quem'', (SELECT p.full_name FROM public.profiles p WHERE p.id = v_quem))
    FROM public.shops s
   WHERE s.id = _shop_id AND s.owner_id IS NOT NULL;

  RETURN pg_catalog.jsonb_build_object(''quantidade'', v_quantos, ''clientes'', v_lista);');

COMMENT ON FUNCTION public.brizu_exportar_clientes(uuid, boolean) IS
  'Lista inteira de clientes para o arquivo da dona ou da sócia, gravando antes o registro da saída em audit_logs. Pede login dos últimos 15 minutos e avisa a dona por e-mail, também quando saiu pela conta dela. 5 por hora, por pessoa e estabelecimento. Estabelecimento suspenso ou com o plano vencido também exporta: os dados são dele.';

-- o prazo, na lista única (20261124003382)
SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
  '(''public.device_tokens'', ''NOT is_active''),',
  '(''public.device_tokens'', ''NOT is_active''),
      (''private.brizu_avisos_por_email'', ''criado_em < pg_catalog.now() - interval ''''30 days''''''),');

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;

NOTIFY pgrst, 'reload schema';
