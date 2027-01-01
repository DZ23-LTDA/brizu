-- Portão do deploy (SÓ LEITURA): REPROVA se houver super_admin sem segundo fator verificado (R64-A).
--
-- Por quê: a conta com o papel e sem fator cadastra o próprio TOTP só com a senha (é o primeiro acesso
-- da plataforma). Quem descobrir a senha antes dela vira super_admin. O papel só pode existir em conta
-- que já ativou o fator em /conta/segundo-fator; o app recusa conceder sem isso, e este arquivo pega o
-- papel gravado direto no banco.
--
-- Como rodar: psql -X -v ON_ERROR_STOP=1 -f scripts/deploy/conferir-super-admin.sql
-- Saída 0 com "ok: ..." = pode seguir; "REPROVADO" (saída 3) = BLOQUEADOR. Roteiro de deploy, 0.3.
DO $conferir$
DECLARE
  _sem_fator text;
  _total integer;
BEGIN
  SELECT count(*), string_agg(r.user_id::text, ', ' ORDER BY r.user_id) FILTER (WHERE NOT EXISTS (
           SELECT 1 FROM auth.mfa_factors f
            WHERE f.user_id = r.user_id
              AND f.factor_type::text = 'totp'
              AND f.status::text = 'verified'))
    INTO _total, _sem_fator
    FROM public.user_roles r
   WHERE r.role::text = 'super_admin';
  IF _sem_fator IS NOT NULL THEN
    RAISE EXCEPTION 'REPROVADO: super_admin sem segundo fator verificado: %', _sem_fator
      USING HINT = 'Única conta com o papel, ou a dona: ela ativa o fator ao abrir /platform; NÃO retire o papel. Outra pessoa: retire o papel, ela ativa em /conta/segundo-fator, e só então devolva.';
  END IF;
  RAISE NOTICE 'ok: % super_admin, todos com segundo fator verificado', _total;
END $conferir$;
