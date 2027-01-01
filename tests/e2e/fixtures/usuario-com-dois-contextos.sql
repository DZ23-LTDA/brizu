-- Um usuário de teste com DOIS contextos, só para a tela de escolha de contexto
-- (/escolher-contexto, tests/e2e/axe-escolher-contexto.spec.ts): com um contexto só a tela pula
-- sozinha e nenhuma conta da semente tem dois. Conta NOVA (ci-semente-multi), para não mudar a
-- entrada dos outros specs: é membro/profissional da loja B e cliente da loja A, e mais nada.
--
-- Roda DEPOIS do login-por-senha.sql, na MESMA conexão do psql (a função pg_temp some quando a
-- conexão fecha), com a senha da semente em :e2e_senha (a mesma das outras contas de teste; vem do
-- executor por stdin, nunca por argumento). Só roda em banco marcado como local, como o login.

\set ON_ERROR_STOP 1

-- A variável do psql não é expandida dentro de DO $$...$$ (string com cifrões): a senha vai para um
-- GUC desta sessão, que o bloco lê com current_setting, como as outras fixtures fazem.
SELECT set_config('dz23.e2e_senha_multi', :'e2e_senha', false) IS NOT NULL AS ok;

BEGIN;

DO $multi$
DECLARE
  v_multi uuid := 'c1000000-0000-4000-8000-0000000000e5';
  v_loja_a uuid;
  v_loja_b uuid;
BEGIN
  SELECT id INTO v_loja_a FROM public.shops WHERE slug = 'ci-semente-loja-a';
  SELECT id INTO v_loja_b FROM public.shops WHERE slug = 'ci-semente-loja-b';
  IF v_loja_a IS NULL OR v_loja_b IS NULL THEN
    RAISE EXCEPTION 'semente incompleta: as lojas A e B não existem';
  END IF;
  -- idempotente: a conta e o que ela deixou, de uma rodada anterior
  -- ordem inversa da criação: profissional, vínculo de membro, ficha de cliente, conta
  DELETE FROM public.professionals WHERE user_id = v_multi;
  DELETE FROM public.shop_members WHERE user_id = v_multi;
  DELETE FROM public.clients WHERE auth_user_id = v_multi;
  DELETE FROM auth.users WHERE id = v_multi;

  PERFORM pg_temp.e2e_login_por_senha(
    v_multi, 'ci-semente-multi@teste.invalid', current_setting('dz23.e2e_senha_multi'), true
  );

  -- contexto 1: profissional da loja B. O gatilho professionals_00_user_tenant_guard exige que a pessoa
  -- já seja dona ou membro da loja: o vínculo de membro vem ANTES, como o convite de profissional cria
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (v_loja_b, v_multi, 'professional')
  ON CONFLICT (shop_id, user_id) DO UPDATE SET role = EXCLUDED.role;
  INSERT INTO public.professionals (shop_id, name, user_id, active)
  VALUES (v_loja_b, 'CI Semente Multi (profissional)', v_multi, true);
  -- contexto 2: cliente da loja A (o vínculo é por auth_user_id, com user_id NULL, como em produção)
  INSERT INTO public.clients (shop_id, name, phone, auth_user_id)
  VALUES (v_loja_a, 'CI Semente Multi', '61900007701', v_multi);
END;
$multi$;

COMMIT;
