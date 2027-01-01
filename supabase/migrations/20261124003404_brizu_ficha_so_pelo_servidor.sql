-- R64: sai a política "Cli: public booking self insert", que deixava qualquer conta logada criar a própria
-- ficha direto pela API em qualquer loja que aceita agendamento. Com ela, a unicidade do telefone responderia
-- se aquele número já é cliente da loja, e daria para criar ficha falsa em série.
--
-- Hoje o ataque já é barrado por duas defesas da 20261124002250 (o gatilho a0_brizu_ficha_telefone_e_conta e a
-- trava dz23_write_gate_insert). A política não servia mais a ninguém e era o que sobraria aberto se uma
-- mudança futura tirasse as duas. O cliente só ganha ficha por book_appointment_guest; a equipe segue criando
-- pela "Cli: staff write"; o servidor, por service_role.
--
-- Rollback: docs/deploy/rollback/20261124003404-desfaz-ficha-so-pelo-servidor.sql
-- Prova: tests/sql/ficha-nao-revela-telefone.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP POLICY IF EXISTS "Cli: public booking self insert" ON public.clients;

DO $prova$
DECLARE
  v_sobra text;
BEGIN
  -- quem cria ficha direto pela API: só a equipe da loja
  SELECT string_agg(polname, ', ') INTO v_sobra
    FROM pg_policy
   WHERE polrelid = 'public.clients'::regclass AND polpermissive AND polcmd IN ('a', '*')
     AND polname <> 'Cli: staff write';
  IF v_sobra IS NOT NULL THEN
    RAISE EXCEPTION '3404: outra política deixa criar ficha pela API: %', v_sobra;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = 'public.clients'::regclass AND polpermissive
                  AND polcmd IN ('a', '*') AND polname = 'Cli: staff write') THEN
    RAISE EXCEPTION '3404: a política da equipe ("Cli: staff write") sumiu ou não deixa mais criar ficha';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.clients'::regclass) THEN
    RAISE EXCEPTION '3404: a segurança por linha está desligada em clients';
  END IF;
END $prova$;

COMMIT;
