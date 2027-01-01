-- Fixture do e2e das passkeys (R111): um cliente comum, sem loja, que entra por
-- e-mail e senha. A senha é sorteada AQUI, no banco, e devolvida só na saída
-- (o executor scripts/e2e/passkeys-banco-local.sh a lê para uma variável;
-- nunca vai para o Git, argumento de processo ou log). Recria do zero.
-- O executor envia antes, na MESMA conexão, o trecho comum
-- tests/e2e/fixtures/login-por-senha.sql (pg_temp.e2e_login_por_senha, que
-- também confere as marcas de banco local).
-- Rodar só pelo executor.
SELECT set_config('brizu.e2e_senha', encode(extensions.gen_random_bytes(24), 'hex'), false);

DO $$
DECLARE
  v_id uuid := 'e2b11100-0000-4000-8000-000000000111';
  v_email text := 'e2e-passkeys-cliente@teste.invalid';
BEGIN
  DELETE FROM auth.users WHERE id = v_id OR email = v_email;
  DELETE FROM public.passkey_challenges WHERE user_id = v_id;
  PERFORM pg_temp.e2e_login_por_senha(v_id, v_email, current_setting('brizu.e2e_senha'), true);
END $$;
SELECT current_setting('brizu.e2e_senha');
