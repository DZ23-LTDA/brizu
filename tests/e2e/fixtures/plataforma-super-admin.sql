-- Fixture do e2e da área da PLATAFORMA (axe e teclado do /platform).
--
-- Cria, com IDs FIXOS (e2500000-…), um super_admin SÓ DE TESTE e o segundo fator
-- dele (TOTP verificado, com um segredo de teste):
--   - usuário e2e-plataforma@teste.invalid, com o papel super_admin;
--   - um fator TOTP "verified" cujo segredo é o que o executor sorteou
--     (scripts/e2e/plataforma-banco-local.sh), para o spec calcular o código de
--     6 dígitos como um aplicativo autenticador faria.
-- Nada disto é uma conta real: o e-mail é .invalid, a senha é sorteada AQUI, no
-- banco (nenhum comando a leva como texto), e o segredo do fator nasce no
-- executor e só existe neste banco local. Sai tudo no fim por
-- scripts/e2e/remover-plataforma.sql, pelos mesmos IDs.
--
-- A ÚNICA saída é a senha, lida pelo executor, que a guarda numa variável e não
-- a imprime. Só roda em banco marcado como local (o trecho login-por-senha.sql,
-- enviado antes na mesma conexão, recusa banco sem as marcas) e recusa se o
-- usuário ou o fator já existirem (sobra de execução interrompida: rode a
-- remoção antes).

\set ON_ERROR_STOP 1
\if :{?e2e_totp}
\else
  \echo 'e2e_totp é obrigatório; a fixture não foi aplicada'
  \quit 3
\endif

\o /dev/null
SELECT set_config('brizu.e2e_senha', encode(extensions.gen_random_bytes(24), 'hex'), false);
SELECT set_config('brizu.e2e_totp', :'e2e_totp', false);
\o

DO $fixture$
DECLARE
  v_id uuid := 'e2500000-0000-4000-8000-0000000000d1';
  v_fator uuid := 'e2500000-0000-4000-8000-0000000000d2';
  v_email text := 'e2e-plataforma@teste.invalid';
BEGIN
  IF EXISTS (SELECT 1 FROM auth.users WHERE id = v_id OR email = v_email)
     OR EXISTS (SELECT 1 FROM auth.mfa_factors WHERE id = v_fator) THEN
    RAISE EXCEPTION 'sobra do e2e da plataforma no banco: rode scripts/e2e/remover-plataforma.sql';
  END IF;
  PERFORM pg_temp.e2e_login_por_senha(v_id, v_email, current_setting('brizu.e2e_senha'), true);
  INSERT INTO public.user_roles (user_id, role) VALUES (v_id, 'super_admin');
  INSERT INTO auth.mfa_factors (id, user_id, friendly_name, factor_type, status,
                                created_at, updated_at, secret)
  VALUES (v_fator, v_id, 'e2e-plataforma', 'totp', 'verified', now(), now(),
          current_setting('brizu.e2e_totp'));
  RAISE NOTICE 'fixture do e2e da plataforma pronta';
END $fixture$;

-- a única saída: a senha, para o executor (que a guarda e não a imprime)
SELECT current_setting('brizu.e2e_senha');
RESET brizu.e2e_senha;
RESET brizu.e2e_totp;
