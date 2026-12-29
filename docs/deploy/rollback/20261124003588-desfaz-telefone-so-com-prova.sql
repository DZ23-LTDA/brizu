-- Rollback da 20261124003588 (telefone só com prova). O app não precisa voltar. Depois dele, o Auth volta a aceitar telefone sem código
-- (se a confirmação automática estiver ligada ou alguém editar pelo painel), e essas contas ficam sem conseguir confirmar o número:
-- rode de novo o passo 319 do pre-voo-migracoes.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3588: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar(
  'public.link_newly_verified_auth_user()',
  '    ELSIF session_user = ''supabase_auth_admin'' AND coalesce(NEW.phone, '''') <> '''' AND NEW.deleted_at IS NULL
          AND (OLD.phone_confirmed_at IS NULL OR regexp_replace(coalesce(OLD.phone, ''''), ''[^0-9]'', '''', ''g'') IS DISTINCT FROM regexp_replace(NEW.phone, ''[^0-9]'', '''', ''g''))
          -- 20261124003588: sem código não há prova. As marcas de banco de teste são gravadas no banco; as da sessão não valem
          AND NOT (to_regclass(''private.ambiente_local'') IS NOT NULL
                   AND EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting AS s
                                 JOIN pg_catalog.pg_database AS d ON d.oid = s.setdatabase
                                WHERE d.datname = current_database() AND s.setrole = 0 AND ''app.ambiente=local'' = ANY (s.setconfig))) THEN
      RAISE EXCEPTION ''telefone_sem_codigo'' USING ERRCODE = ''42501'';
', '');

SELECT pg_temp.trocar(
  'public.brizu_confirmar_telefone_whatsapp(uuid,text)',
  '    -- 20261124003588: o telefone já foi gravado acima; o erro desfaz tudo
    RAISE EXCEPTION ''sem_desarme'' USING ERRCODE = ''55000'';
',
  '    RETURN ''sem_desarme'';
');

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
