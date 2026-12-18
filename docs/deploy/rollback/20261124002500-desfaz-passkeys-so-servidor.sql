-- Rollback da 20261124002500 (public.user_passkeys só do servidor).
-- ATENÇÃO: este rollback REABRE o furo A1 do R111 (token de sessão roubado
-- planta passkey do atacante pelo PostgREST). Só em emergência e por pouco
-- tempo; o app não depende destes grants (usa service_role), então desfazer o
-- deploy do app NÃO exige rodar este SQL.
-- O que volta: os grants do schema inicial para authenticated e as quatro
-- políticas "passkeys: owner *"; o gatilho do teto (private.brizu_passkeys_teto)
-- sai (o servidor ainda confere o teto antes do cadastro, sem trava), e a
-- função public.brizu_passkey_conta_por_email e o índice de expires_at dos
-- desafios também. Os dados não mudam.
BEGIN;

GRANT SELECT, INSERT, DELETE, UPDATE ON TABLE public.user_passkeys TO authenticated;

CREATE POLICY "passkeys: owner delete" ON public.user_passkeys FOR DELETE TO authenticated USING ((auth.uid() = user_id));
CREATE POLICY "passkeys: owner insert" ON public.user_passkeys FOR INSERT TO authenticated WITH CHECK ((auth.uid() = user_id));
CREATE POLICY "passkeys: owner read" ON public.user_passkeys FOR SELECT TO authenticated USING ((auth.uid() = user_id));
CREATE POLICY "passkeys: owner update" ON public.user_passkeys FOR UPDATE TO authenticated USING ((auth.uid() = user_id)) WITH CHECK ((auth.uid() = user_id));

-- o app desta versão chama a função no login por passkey: só desfaça junto com o app
DROP FUNCTION IF EXISTS public.brizu_passkey_conta_por_email(text);
DROP INDEX IF EXISTS public.idx_passkey_challenges_expires_at;

DROP TRIGGER IF EXISTS brizu_passkeys_teto ON public.user_passkeys;
DROP FUNCTION IF EXISTS private.brizu_passkeys_teto();

COMMENT ON TABLE public.user_passkeys IS NULL;

COMMIT;
