-- REQ-TOTP-05: o poder de super_admin exige o SEGUNDO FATOR também no banco.
--
-- As server functions da /platform já exigem aal2 (src/lib/platform-auth.server.ts),
-- mas a RLS e as funções SECURITY DEFINER liberavam super_admin só pelo papel:
-- quem tivesse apenas a SENHA de um super_admin (sessão aal1) escrevia e lia
-- direto pelo PostgREST, sem passar pelas server functions.
--
-- Regra única: para a PRÓPRIA sessão (_user_id = auth.uid()), o papel
-- super_admin só vale com a claim aal = 'aal2' no JWT. Sem a claim (NULL) também
-- nega. Nada muda para:
--   * o servidor (service_role) e as sessões diretas postgres/supabase_admin
--     (rotinas, jobs, funções de serviço como brizu_plataforma_* e
--     brizu_emitir_convite_pre_cadastro, que recebem o ator por parâmetro e já
--     são chamadas depois da guarda aal2 da server function);
--   * os outros papéis (dono, membro, cliente).
--
-- Inventário (banco vigente, 2026-12-07) das checagens de super_admin:
--   * policies: 66; todas usam has_role(auth.uid(), 'super_admin') ou
--     is_super_admin(auth.uid()), que delega para has_role -> cobertas aqui;
--   * views: nenhuma cita super_admin;
--   * funções que citam super_admin: as que usam has_role/is_super_admin ficam
--     cobertas; duas liam public.user_roles DIRETO e passam a usar has_role:
--     dz23_can_manage_beauty_schedule e lock_appointment_actor_scope;
--     get_primary_role só ordena papéis para exibição (não autoriza).
BEGIN;

CREATE OR REPLACE FUNCTION public.has_role(_user_id uuid, _role public.app_role)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
  SELECT (
    coalesce(auth.role(), '') = 'service_role'
    OR session_user IN ('postgres', 'supabase_admin')
    OR (
      auth.uid() IS NOT NULL
      AND _user_id IS NOT NULL
      AND _user_id = auth.uid()
      -- super_admin da própria sessão só com o segundo fator (aal2)
      AND (
        _role IS DISTINCT FROM 'super_admin'::public.app_role
        OR (auth.jwt() ->> 'aal') IS NOT DISTINCT FROM 'aal2'
      )
    )
  )
  AND EXISTS (
    SELECT 1
      FROM public.user_roles
     WHERE user_id = _user_id
       AND role = _role
  );
$function$;

-- Agenda de salão/estética: o super_admin passa a valer pelo has_role (com aal2).
CREATE OR REPLACE FUNCTION public.dz23_can_manage_beauty_schedule(_shop_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
  select exists (
    select 1
    from public.shops shop
    where shop.id = _shop_id
      and shop.business_type in ('salao', 'estetica')
      and (
        coalesce(auth.role(), '') = 'service_role'
        or session_user in ('postgres', 'supabase_admin')
        or (
          (
            shop.owner_id = auth.uid()
            or exists (
              select 1
              from public.shop_members member
              where member.shop_id = shop.id
                and member.user_id = auth.uid()
                and member.role in ('owner', 'admin', 'manager')
            )
            or public.has_role(auth.uid(), 'super_admin'::public.app_role)
          )
          and (
            public.dz23_can_write(shop.id)
            or public.has_role(auth.uid(), 'super_admin'::public.app_role)
          )
        )
      )
  );
$function$;

-- Escopo do ator no agendamento: o papel continua travado (FOR SHARE) como
-- antes, e agora também tem de valer pelo has_role (aal2 para a própria sessão;
-- e o papel de OUTRA pessoa passada como ator não conta mais para quem chama).
CREATE OR REPLACE FUNCTION public.lock_appointment_actor_scope(_actor_id uuid, _shop_id uuid, _professional_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
declare
  v_owner_id uuid;
  v_professional_user_id uuid;
  v_professional_active boolean := false;
  v_member_role public.member_role;
  v_platform_admin boolean := false;
begin
  if _actor_id is null or _shop_id is null or _professional_id is null then
    raise exception using errcode = '42501', message = 'not_authorized';
  end if;

  select shop.owner_id
    into v_owner_id
  from public.shops shop
  where shop.id = _shop_id
  for share;

  if not found then
    raise exception using errcode = '42501', message = 'not_authorized';
  end if;

  select professional.user_id, professional.active
    into v_professional_user_id, v_professional_active
  from public.professionals professional
  where professional.id = _professional_id
    and professional.shop_id = _shop_id
  for share;

  select member.role
    into v_member_role
  from public.shop_members member
  where member.shop_id = _shop_id
    and member.user_id = _actor_id
  for share;

  select true
    into v_platform_admin
  from public.user_roles user_role
  where user_role.user_id = _actor_id
    and user_role.role = 'super_admin'::public.app_role
  for share;
  v_platform_admin := coalesce(v_platform_admin, false)
    and coalesce(public.has_role(_actor_id, 'super_admin'::public.app_role), false);

  if v_owner_id = _actor_id
     or v_member_role in ('owner', 'admin', 'manager', 'reception')
     or v_platform_admin then
    return 'operator';
  end if;

  if v_member_role = 'professional'
     and v_professional_user_id = _actor_id
     and v_professional_active then
    return 'professional';
  end if;

  raise exception using errcode = '42501', message = 'not_authorized';
end;
$function$;

COMMIT;
