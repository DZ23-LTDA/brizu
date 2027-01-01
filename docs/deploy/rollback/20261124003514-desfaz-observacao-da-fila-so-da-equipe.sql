-- Rollback da 20261124003514 (observação da fila só da equipe, item 1.200, parte B).
-- VOLTE O APP ANTES: o app novo lê a fila pela visão fila_de_espera.
-- Encerra toda sessão de suporte aberta, e sem a 20261124003514 a entrada fica fechada sozinha (suporte_sem_trava): o passo 165 do
-- pós-voo bloqueia. Para tirar o suporte de vez, volte também a 20261124003453.
-- A política brizu_no_suporte fica nas tabelas: quem a tira é o rollback da 20261124003453.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- antes de reabrir a leitura, nenhuma sessão de suporte viva; a trava espera a que estiver sendo aberta agora
LOCK TABLE private.brizu_sessoes_de_suporte IN SHARE ROW EXCLUSIVE MODE;
DELETE FROM auth.sessions a USING private.brizu_sessoes_de_suporte s WHERE a.id = s.session_id;
UPDATE private.brizu_sessoes_de_suporte SET encerrada_em = now() WHERE encerrada_em IS NULL;

DROP VIEW public.fila_de_espera;

-- tira os GRANTs por coluna antes; os sete de baixo são os do esquema inicial
REVOKE SELECT ON TABLE public.barber_waiting_list FROM authenticated;
GRANT SELECT ON TABLE public.barber_waiting_list TO authenticated;
GRANT SELECT (id, shop_id, client_id, window_start, status, notes, created_at) ON TABLE public.barber_waiting_list TO authenticated;

DO $$
DECLARE
  v_def text := pg_get_functiondef('public.brizu_reconhecer_aparelho(text)'::regprocedure);
  v_meu constant text := ' OR private.brizu_em_suporte()';
BEGIN
  IF position(v_meu IN v_def) = 0 THEN
    RAISE EXCEPTION 'brizu_reconhecer_aparelho não tem mais o trecho da 3514: confira antes de voltar';
  END IF;
  EXECUTE replace(v_def, v_meu, '');
END $$;

DO $$
DECLARE
  v text;
  v_def text;
  v_meu constant text := '\s+AND\s+\(NOT\s+\(\s*SELECT\s+private\.brizu_em_suporte\(\)\s+AS\s+brizu_em_suporte\)\)';
BEGIN
  FOREACH v IN ARRAY ARRAY['client_booked_shops', 'client_booked_professionals', 'client_booked_services'] LOOP
    v_def := pg_get_viewdef(('public.' || v)::regclass);
    IF v_def !~ v_meu THEN
      RAISE EXCEPTION 'a visão % não tem mais o trecho da 3514: confira antes de voltar', v;
    END IF;
    EXECUTE format('CREATE OR REPLACE VIEW public.%I WITH (security_barrier = true, security_invoker = false) AS %s',
                   v, regexp_replace(v_def, v_meu, ''));
  END LOOP;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
