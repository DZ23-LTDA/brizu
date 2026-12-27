-- A observação da fila de espera só chega à equipe (roteiro, item 1.200, parte B), e a trava do suporte alcança o que faltava.
--
-- O que era: a sessão do suporte (20261124003453) lia barber_waiting_list.notes pela API. A política escolhe a linha, não a coluna.
-- O que é: a tabela não entrega mais a coluna à API. A equipe lê pela visão fila_de_espera, que mostra as mesmas linhas da política
-- "staff read waiting"; para o suporte, a observação vem vazia. Gravar continua na tabela, com as políticas de sempre.
--
-- E três coisas criadas ou recriadas por migrações de número maior que o da 20261124003453, que por isso só podem ser fechadas aqui:
--   * brizu_reconhecer_aparelho (20261124003479): o computador do suporte viraria aparelho provado da conta;
--   * client_booked_shops, client_booked_services e client_booked_professionals (20261124003496);
--   * tabela criada desde então sem private.brizu_suporte_fechar_tabelas().
--
-- ORDEM: banco e aplicativo juntos, o banco primeiro (roteiro, item 1.200).
-- Prova: tests/sql/anotacao-do-horario.sql e tests/sql/sessao-de-suporte.sql. Rollback: docs/deploy/rollback/20261124003514-desfaz-observacao-da-fila-so-da-equipe.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

-- ── a fila de espera ─────────────────────────────────────────────────────────────────────
-- roda com os direitos de quem a criou (a coluna não é da API), por isso a condição da equipe está aqui
CREATE VIEW public.fila_de_espera WITH (security_barrier = true, security_invoker = false) AS
SELECT f.id, f.shop_id, f.client_id, f.service_id, f.professional_id, f.window_start, f.window_end, f.status, f.offered_at,
       f.offered_appointment_id,
       CASE WHEN NOT (SELECT private.brizu_em_suporte()) THEN f.notes END AS notes,
       f.created_at, f.updated_at
  FROM public.barber_waiting_list f
 WHERE public.is_shop_staff(f.shop_id, (SELECT auth.uid()));
COMMENT ON VIEW public.fila_de_espera IS
  'Brizu 3514: a fila de espera para a equipe ler. Para o suporte a observação vem vazia. Gravar é em barber_waiting_list.';
-- visão simples aceita gravação, e esta passaria por cima das políticas da tabela
REVOKE ALL ON TABLE public.fila_de_espera FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.fila_de_espera TO authenticated;

-- tirar da tabela tira também das colunas
REVOKE SELECT ON TABLE public.barber_waiting_list FROM PUBLIC, anon, authenticated;
DO $$
DECLARE
  v_colunas text;
BEGIN
  SELECT pg_catalog.string_agg(pg_catalog.quote_ident(a.attname), ', ' ORDER BY a.attnum)
    INTO v_colunas
    FROM pg_catalog.pg_attribute AS a
   WHERE a.attrelid = 'public.barber_waiting_list'::pg_catalog.regclass
     AND a.attnum > 0 AND NOT a.attisdropped AND a.attname <> 'notes';
  EXECUTE pg_catalog.format('GRANT SELECT (%s) ON TABLE public.barber_waiting_list TO authenticated', v_colunas);
END $$;

-- ── a trava do suporte no que nasceu depois da 20261124003453 ────────────────────────────
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3514: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;
-- o gancho já recusa; aqui a função recusa por conta própria
SELECT pg_temp.trocar(
  'public.brizu_reconhecer_aparelho(text)',
  'IF NOT FOUND THEN',
  'IF NOT FOUND OR private.brizu_em_suporte() THEN');
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

-- visão com os direitos de quem a criou não passa pelas políticas: estas três mostram onde a pessoa é CLIENTE,
-- em qualquer estabelecimento, e isso não é do suporte
DO $$
DECLARE
  v text;
BEGIN
  FOREACH v IN ARRAY ARRAY['client_booked_shops', 'client_booked_professionals', 'client_booked_services'] LOOP
    EXECUTE format('CREATE OR REPLACE VIEW public.%I WITH (security_barrier = true, security_invoker = false) AS %s '
                   'AND NOT (SELECT private.brizu_em_suporte())', v, rtrim(pg_get_viewdef(('public.' || v)::regclass), '; '));
  END LOOP;
END $$;

SELECT private.brizu_suporte_fechar_tabelas();

-- ── prova ────────────────────────────────────────────────────────────────────────────────
DO $$
DECLARE
  v_faltam text;
BEGIN
  IF pg_catalog.has_column_privilege('authenticated', 'public.barber_waiting_list', 'notes', 'SELECT')
     OR pg_catalog.has_any_column_privilege('anon', 'public.barber_waiting_list', 'SELECT')
     OR pg_catalog.has_any_column_privilege('anon', 'public.fila_de_espera', 'SELECT') THEN
    RAISE EXCEPTION 'a observação da fila continua aberta à API';
  END IF;
  IF pg_catalog.has_any_column_privilege('authenticated', 'public.fila_de_espera', 'INSERT, UPDATE')
     OR pg_catalog.has_table_privilege('authenticated', 'public.fila_de_espera', 'DELETE') THEN
    RAISE EXCEPTION 'a visão da fila aceita gravação, por cima das políticas da tabela';
  END IF;
  SELECT pg_catalog.string_agg(a.attname, ', ') INTO v_faltam
    FROM pg_catalog.pg_attribute AS a
   WHERE a.attrelid = 'public.barber_waiting_list'::pg_catalog.regclass
     AND a.attnum > 0 AND NOT a.attisdropped AND a.attname <> 'notes'
     AND NOT pg_catalog.has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT');
  IF v_faltam IS NOT NULL THEN
    RAISE EXCEPTION 'colunas da fila que o aplicativo deixou de ler: %', v_faltam;
  END IF;
  IF NOT pg_catalog.has_column_privilege('service_role', 'public.barber_waiting_list', 'notes', 'SELECT') THEN
    RAISE EXCEPTION 'o servidor perdeu a leitura da observação da fila';
  END IF;
  SELECT pg_catalog.string_agg(c.relname, ', ') INTO v_faltam
    FROM pg_catalog.pg_class c
   WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('v', 'm')
     AND pg_catalog.has_table_privilege('authenticated', c.oid, 'SELECT') AND NOT pg_catalog.has_table_privilege('anon', c.oid, 'SELECT')
     AND NOT coalesce(c.reloptions::text, '') ~ 'security_invoker=(true|on)'
     AND pg_catalog.pg_get_viewdef(c.oid) NOT LIKE '%private.brizu_em_suporte()%';
  IF v_faltam IS NOT NULL THEN
    RAISE EXCEPTION 'visões abertas ao suporte: %', v_faltam;
  END IF;
END $$;

COMMIT;

NOTIFY pgrst, 'reload schema';
