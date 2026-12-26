-- R64 (LGPD): remove public.demo_requests, tabela com nome, telefone e e-mail que nada no
-- app nem nas edge functions lê ou grava. Dado que ninguém usa não tem por que ter onde
-- ficar. A escrita pela API já saiu na 20261124003382.
--
-- Com qualquer linha na tabela, a migração PARA e não apaga nada. O passo 118 do pré-voo
-- mostra a contagem antes do push.
-- Rollback: docs/deploy/rollback/20261124003384-recria-pedidos-de-demonstracao.sql
-- Prova: tests/sql/pedidos-de-demonstracao-removidos.sh

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $guarda$
DECLARE
  v_linhas bigint;
BEGIN
  IF to_regclass('public.demo_requests') IS NULL THEN
    RETURN;
  END IF;
  -- trava antes de contar: nenhuma linha entra entre a contagem e o DROP
  EXECUTE 'LOCK TABLE public.demo_requests IN ACCESS EXCLUSIVE MODE';
  EXECUTE 'SELECT count(*) FROM public.demo_requests' INTO v_linhas;
  IF v_linhas > 0 THEN
    RAISE EXCEPTION '3384: demo_requests tem % linha(s) e nada foi apagado; olhe com a dona antes de remover (passo 118 do pré-voo, item 1.118 do roteiro)',
      v_linhas;
  END IF;
  -- por nome, com a tabela de pé: a paridade de políticas do test-db-local só conta DROP POLICY
  DROP POLICY IF EXISTS "Admins manage demos" ON public.demo_requests;
  DROP POLICY IF EXISTS "Admins read demos" ON public.demo_requests;
  -- aqui dentro, só a tabela que foi travada e contada; sem CASCADE, para falhar se algo depender dela
  DROP TABLE public.demo_requests;
END $guarda$;

DO $prova$
BEGIN
  IF to_regclass('public.demo_requests') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'demo_requests') THEN
    RAISE EXCEPTION '3384: sobrou objeto de demo_requests';
  END IF;
END $prova$;

COMMIT;
