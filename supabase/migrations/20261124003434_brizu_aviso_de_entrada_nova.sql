-- E-mail quando alguém entra na conta por um aparelho ou navegador que ela ainda não usou.
--
--   1. Toda sessão nova (auth.sessions) põe um aviso na fila da 20261124003433, reservado por 3 minutos. Nasce no banco: quem
--      entra chamando o Auth direto, sem abrir o app, também gera o aviso.
--   2. O app, em qualquer página com sessão, apresenta o segredo guardado naquele navegador (brizu_reconhecer_aparelho). Se a
--      conta já o conhecia ANTES desta sessão, o aviso é cancelado. Senão, o aparelho passa a ser conhecido e o aviso sai.
--      Na dúvida, avisa: quem não prova que é aparelho conhecido não consegue calar o aviso.
--   3. Sem endereço de IP. Do segredo, só o resumo (sha256). Aparelho sem uso há 12 meses sai da lista.
-- Não avisa: conta sem e-mail verdadeiro e confirmado (não há para onde), a primeira hora da conta, e mais de 5 em 24 horas.
-- Troca de senha, de telefone e de e-mail: quem avisa é o próprio Auth (roteiro 0.6a), para não chegarem dois pelo mesmo fato.
-- Prova: tests/sql/aviso-de-entrada-nova.sql. Roteiro: item 1.174.
-- Rollback: docs/deploy/rollback/20261124003434-desfaz-aviso-de-entrada-nova.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

CREATE TABLE private.brizu_aparelhos (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  segredo_hash text NOT NULL,
  -- a data da sessão em que ele apareceu pela primeira vez, no relógio do Auth
  estreia timestamptz NOT NULL,
  visto_em timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, segredo_hash)
);
REVOKE ALL ON TABLE private.brizu_aparelhos FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_aparelhos IS
  'Brizu 3434: navegadores que a conta já usou, pelo resumo de um segredo guardado neles. Sem IP e sem nome do aparelho.';

CREATE FUNCTION private.brizu_entrada_nova()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_hoje int;
BEGIN
  SELECT count(*) INTO v_hoje FROM private.brizu_avisos_por_email a
   WHERE a.user_id = NEW.user_id AND a.tipo = 'conta.entrada_nova' AND a.motivo IS DISTINCT FROM 'aparelho_conhecido'
     AND a.criado_em > pg_catalog.now() - interval '24 hours';
  IF v_hoje >= 5 THEN RETURN NULL; END IF;
  INSERT INTO private.brizu_avisos_por_email (user_id, tipo, dados, reservado_ate)
  SELECT u.id, 'conta.entrada_nova',
         -- o quinto diz que é o último: gastar o limite não pode esconder a entrada seguinte
         pg_catalog.jsonb_build_object('sessao', NEW.id, 'quando', pg_catalog.clock_timestamp(), 'ultimo_do_dia', v_hoje = 4,
                                       'navegador', pg_catalog.left(NEW.user_agent, 300)),
         -- o tempo de o app dizer que aparelho é
         pg_catalog.now() + interval '3 minutes'
    FROM auth.users u
   WHERE u.id = NEW.user_id AND u.created_at < pg_catalog.now() - interval '1 hour'
     AND u.email_confirmed_at IS NOT NULL AND u.email !~* '@dz23\.local$';
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- aviso nenhum vale impedir a pessoa de entrar
  RAISE WARNING 'brizu 3434: aviso de entrada nova não gravado (%)', SQLSTATE;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_entrada_nova() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER zz_brizu_entrada_nova
  AFTER INSERT ON auth.sessions
  FOR EACH ROW EXECUTE FUNCTION private.brizu_entrada_nova();

CREATE FUNCTION public.brizu_reconhecer_aparelho(_segredo text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_conta constant uuid := auth.uid();
  v_sessao auth.sessions%ROWTYPE;
  v_hash text;
  v_estreia timestamptz;
BEGIN
  IF _segredo IS NULL OR _segredo !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'aparelho inválido' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_sessao FROM auth.sessions s
   WHERE s.id::text = auth.jwt() ->> 'session_id' AND s.user_id = v_conta;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'sem sessão' USING ERRCODE = '42501';
  END IF;
  v_hash := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(_segredo, 'UTF8')), 'hex');

  INSERT INTO private.brizu_aparelhos AS a (user_id, segredo_hash, estreia) VALUES (v_conta, v_hash, v_sessao.created_at)
  ON CONFLICT (user_id, segredo_hash) DO UPDATE SET visto_em = pg_catalog.now()
  RETURNING a.estreia INTO v_estreia;

  -- só vale o que estreou numa sessão ANTERIOR a esta. Data de sessão com data de sessão, do mesmo relógio: com o do banco, uma
  -- diferença entre os dois calaria o aviso; e duas sessões novas, trocando segredos, não se avalizam
  IF v_estreia < v_sessao.created_at THEN
    UPDATE private.brizu_avisos_por_email e SET estado = 'desistido', motivo = 'aparelho_conhecido'
     WHERE e.user_id = v_conta AND e.tipo = 'conta.entrada_nova' AND e.dados ->> 'sessao' = v_sessao.id::text
       AND e.estado = 'pendente' AND e.primeira_tentativa_em IS NULL;
    RETURN;
  END IF;
  -- os 20 usados por último bastam, e ninguém enche a tabela com segredos inventados
  DELETE FROM private.brizu_aparelhos a
   WHERE a.user_id = v_conta
     AND a.segredo_hash NOT IN (SELECT n.segredo_hash FROM private.brizu_aparelhos n WHERE n.user_id = v_conta
                                 ORDER BY n.visto_em DESC, n.estreia DESC, n.segredo_hash LIMIT 20);
END;
$$;
COMMENT ON FUNCTION public.brizu_reconhecer_aparelho(text) IS
  'Brizu 3434: o app apresenta o segredo deste navegador. Conhecido antes da sessão cancela o aviso de entrada nova; novo, passa a ser conhecido.';
REVOKE ALL ON FUNCTION public.brizu_reconhecer_aparelho(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_reconhecer_aparelho(text) TO authenticated;

-- a conferência do código da passkey abre e encerra uma sessão no servidor: não é entrada de ninguém. Só vale para sessão que já
-- acabou: por aqui ninguém cala o aviso de uma sessão viva
CREATE FUNCTION public.brizu_sessao_da_conferencia(_sessao uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  UPDATE private.brizu_avisos_por_email e SET estado = 'desistido', motivo = 'aparelho_conhecido'
   WHERE e.tipo = 'conta.entrada_nova' AND e.dados ->> 'sessao' = _sessao::text
     AND e.estado = 'pendente' AND e.primeira_tentativa_em IS NULL
     AND NOT EXISTS (SELECT 1 FROM auth.sessions s WHERE s.id = _sessao);
$$;
COMMENT ON FUNCTION public.brizu_sessao_da_conferencia(uuid) IS
  'Brizu 3434: tira da fila o aviso da sessão que o servidor abriu só para conferir um código. Só o servidor.';
REVOKE ALL ON FUNCTION public.brizu_sessao_da_conferencia(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sessao_da_conferencia(uuid) TO service_role;

-- o prazo, na lista única (20261124003382)
-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3434: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;
SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
  '(''public.device_tokens'', ''NOT is_active''),',
  '(''public.device_tokens'', ''NOT is_active''),
      (''private.brizu_aparelhos'', ''visto_em < pg_catalog.now() - interval ''''12 months''''''),');

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;

NOTIFY pgrst, 'reload schema';
