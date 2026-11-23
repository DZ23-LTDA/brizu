-- quest254 — device_tokens: tenant forjável pelo caminho do servidor (service_role)
--
-- A RLS de `device_tokens` (migration 236) exige, no INSERT/UPDATE, que o chamador
-- pertença à loja: `caller_belongs_to_shop(tenant_id)`. Mas o registro real de
-- token não passa por RLS — vai por `/api/push/register-token`, que usa
-- `supabaseAdmin` (service_role) e escreve direto. O endpoint autenticava o JWT
-- (o user_id é confiável) mas gravava `tenant_id = body.shop_id` sem checar nada.
-- Qualquer usuário logado (um cliente, por exemplo) registrava o próprio aparelho
-- sob a loja de OUTRO tenant — e passava a receber o push daquela loja (nome de
-- cliente, detalhe de agendamento) no telefone dele. A trava do banco existia e
-- era contornada por completo pelo caminho de service_role.
--
-- Correção em duas frentes:
--   1) Uma fonte de verdade parametrizada por user_id — `user_belongs_to_shop` —
--      que o servidor pode chamar com o id do JWT (o `caller_belongs_to_shop`
--      usa `auth.uid()`, que é NULL sob service_role, então não servia ao backend).
--      O `caller_belongs_to_shop` passa a DELEGAR nela: uma definição só, sem
--      risco de as duas divergirem.
--   2) FK de `tenant_id` para `shops` — defesa em profundidade contra tenant
--      inexistente/dangling (não impede loja válida-mas-alheia; isso é a checagem
--      de autorização acima, aplicada agora também no endpoint).

-- 1) helper parametrizado (mesma lógica do caller_belongs_to_shop: membro/dono OU cliente)
CREATE OR REPLACE FUNCTION public.user_belongs_to_shop(_shop_id uuid, _user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT _shop_id IS NOT NULL
     AND _user_id IS NOT NULL
     AND (
       public.is_shop_member(_shop_id, _user_id)
       OR EXISTS (
         SELECT 1 FROM public.clients c
          WHERE c.shop_id = _shop_id
            AND (c.user_id = _user_id OR c.auth_user_id = _user_id)
       )
     );
$function$;

REVOKE ALL ON FUNCTION public.user_belongs_to_shop(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.user_belongs_to_shop(uuid, uuid) TO authenticated, service_role;

-- caller_belongs_to_shop delega — comportamento idêntico, uma fonte só
CREATE OR REPLACE FUNCTION public.caller_belongs_to_shop(_shop_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT public.user_belongs_to_shop(_shop_id, auth.uid());
$function$;

-- 2) FK de integridade (idempotente): tenant_id tem que apontar para uma loja real
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.device_tokens'::regclass
       AND conname = 'device_tokens_tenant_id_fkey'
  ) THEN
    ALTER TABLE public.device_tokens
      ADD CONSTRAINT device_tokens_tenant_id_fkey
      FOREIGN KEY (tenant_id) REFERENCES public.shops(id) ON DELETE CASCADE;
  END IF;
END $$;
