-- O cliente comum 1 passa a ter o telefone da ficha da loja A confirmado por
-- código na conta, como depois da verificação por SMS: sem isso o aceite de
-- marketing não é oferecido (tests/e2e/avisos-e-ofertas.spec.ts). Sai com a
-- semente (scripts/e2e/remover-semente-local.sql). Só em banco marcado como local.

\set ON_ERROR_STOP 1

BEGIN;

DO $avisos$
DECLARE
  v_comum1 uuid := 'c1000000-0000-4000-8000-0000000000c1';
  v_fone text;
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_catalog.pg_db_role_setting s
                      JOIN pg_catalog.pg_database d ON d.oid = s.setdatabase
                     WHERE d.datname = current_database()
                       AND s.setrole = 0
                       AND 'app.ambiente=local' = ANY (s.setconfig)) THEN
    RAISE EXCEPTION 'recusado: este banco não tem as marcas de banco local';
  END IF;

  -- a ficha que o cliente-fidelidade.sql garantiu na loja A
  SELECT private.brizu_cadastro_fone_nacional(c.phone) INTO v_fone
    FROM public.clients c
    JOIN public.shops s ON s.id = c.shop_id AND s.slug = 'ci-semente-loja-a'
   WHERE c.auth_user_id = v_comum1;
  IF v_fone IS NULL THEN
    RAISE EXCEPTION 'o cliente comum 1 não tem ficha com telefone válido na loja A';
  END IF;

  UPDATE auth.users SET phone = '55' || v_fone, phone_confirmed_at = now()
   WHERE id = v_comum1;
  DELETE FROM private.brizu_cadastro_prova_canal WHERE user_id = v_comum1 AND canal = 'phone';
  INSERT INTO private.brizu_cadastro_prova_canal (user_id, canal, valor)
  VALUES (v_comum1, 'phone', v_fone);
END
$avisos$;

COMMIT;
