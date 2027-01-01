-- A anotação do horário (appointments.notes) deixa de sair pela API (roteiro, item 1.200, parte A).
--
-- O que era: authenticated tinha SELECT na tabela inteira, e as políticas liberam a linha para o cliente
-- ("customers read own appointments") e para o profissional. Pela API, o cliente lia a anotação interna: o
-- motivo do cancelamento, a marca de sessão paga por pacote e o que a equipe escreveu. O tempo real mandava
-- a mesma coluna.
--
-- O que é: authenticated lê todas as colunas, menos notes. As políticas não mudam. As funções do banco
-- (SECURITY DEFINER) e o servidor (service_role) seguem lendo e gravando a anotação.
--
-- Daqui em diante, coluna nova em appointments só aparece para o aplicativo com GRANT SELECT (coluna) TO
-- authenticated na migração que a cria: tests/sql/anotacao-do-horario.sql e o passo 200 do pós-voo acusam.
--
-- ORDEM: o aplicativo que não pede mais a coluna sobe ANTES desta migração (roteiro, item 1.200).
BEGIN;

-- tirar da tabela tira também das colunas
REVOKE SELECT ON TABLE public.appointments FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  v_colunas text;
BEGIN
  SELECT pg_catalog.string_agg(pg_catalog.quote_ident(a.attname), ', ' ORDER BY a.attnum)
    INTO v_colunas
    FROM pg_catalog.pg_attribute AS a
   WHERE a.attrelid = 'public.appointments'::pg_catalog.regclass
     AND a.attnum > 0 AND NOT a.attisdropped AND a.attname <> 'notes';
  EXECUTE pg_catalog.format('GRANT SELECT (%s) ON TABLE public.appointments TO authenticated', v_colunas);
END $$;

DO $$
DECLARE
  v_faltam text;
BEGIN
  IF pg_catalog.has_column_privilege('authenticated', 'public.appointments', 'notes', 'SELECT')
     OR pg_catalog.has_any_column_privilege('anon', 'public.appointments', 'SELECT') THEN
    RAISE EXCEPTION 'a anotação do horário continua aberta à API';
  END IF;
  SELECT pg_catalog.string_agg(a.attname, ', ') INTO v_faltam
    FROM pg_catalog.pg_attribute AS a
   WHERE a.attrelid = 'public.appointments'::pg_catalog.regclass
     AND a.attnum > 0 AND NOT a.attisdropped AND a.attname <> 'notes'
     AND NOT pg_catalog.has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT');
  IF v_faltam IS NOT NULL THEN
    RAISE EXCEPTION 'colunas do horário que o aplicativo deixou de ler: %', v_faltam;
  END IF;
  IF NOT pg_catalog.has_column_privilege('service_role', 'public.appointments', 'notes', 'SELECT') THEN
    RAISE EXCEPTION 'o servidor perdeu a leitura da anotação do horário';
  END IF;
END $$;

COMMIT;
