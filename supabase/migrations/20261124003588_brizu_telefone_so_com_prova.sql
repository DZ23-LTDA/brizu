-- Item 1.319: telefone confirmado na conta termina com a prova gravada, ou não termina. Antes, dois caminhos deixavam a pessoa com um
-- número que ela não conseguia mais confirmar pelo app:
--   * o Auth trocando ou confirmando o telefone sem código (confirmação automática ligada, ou edição pelo painel do Supabase): recusado;
--   * a primeira entrada pelo WhatsApp quando o desarme falha: desfaz tudo, e a próxima tentativa começa do zero.
-- Banco de teste é exceção: o ensaio liga a confirmação automática de propósito. Quem diz que é de teste são as duas marcas gravadas no
-- banco, as mesmas da semente (scripts/ci/semear-banco-descartavel.sql). A configuração da sessão não conta: um SET qualquer a muda.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  -- aplicar de novo não muda nada
  IF strpos(v_def, _para) > 0 THEN RETURN; END IF;
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3588: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar(
  'public.link_newly_verified_auth_user()',
  '    ELSIF regexp_replace(coalesce(OLD.phone, ''''), ''[^0-9]'', '''', ''g'') IS DISTINCT FROM regexp_replace(coalesce(NEW.phone, ''''), ''[^0-9]'', '''', ''g'') THEN
      -- telefone trocado sem código para ele (confirmação automática): não liga
',
  '    ELSIF session_user = ''supabase_auth_admin'' AND coalesce(NEW.phone, '''') <> '''' AND NEW.deleted_at IS NULL
          AND (OLD.phone_confirmed_at IS NULL OR regexp_replace(coalesce(OLD.phone, ''''), ''[^0-9]'', '''', ''g'') IS DISTINCT FROM regexp_replace(NEW.phone, ''[^0-9]'', '''', ''g''))
          -- 20261124003588: sem código não há prova. As marcas de banco de teste são gravadas no banco; as da sessão não valem
          AND NOT (to_regclass(''private.ambiente_local'') IS NOT NULL
                   AND EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting AS s
                                 JOIN pg_catalog.pg_database AS d ON d.oid = s.setdatabase
                                WHERE d.datname = current_database() AND s.setrole = 0 AND ''app.ambiente=local'' = ANY (s.setconfig))) THEN
      RAISE EXCEPTION ''telefone_sem_codigo'' USING ERRCODE = ''42501'';
    ELSIF regexp_replace(coalesce(OLD.phone, ''''), ''[^0-9]'', '''', ''g'') IS DISTINCT FROM regexp_replace(coalesce(NEW.phone, ''''), ''[^0-9]'', '''', ''g'') THEN
      -- telefone trocado sem código para ele (confirmação automática): não liga
');

SELECT pg_temp.trocar(
  'public.brizu_confirmar_telefone_whatsapp(uuid,text)',
  '    RETURN ''sem_desarme'';
',
  '    -- 20261124003588: o telefone já foi gravado acima; o erro desfaz tudo
    RAISE EXCEPTION ''sem_desarme'' USING ERRCODE = ''55000'';
');

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
