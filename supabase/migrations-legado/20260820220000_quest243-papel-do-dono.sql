-- Migration 243: criar uma loja nao tornava a pessoa administradora dela.
--
-- O acesso ao painel e decidido por `public.user_roles` (assertAdminAccess em
-- src/lib/rbac-matrix.ts exige super_admin, owner, admin ou manager). Quem cria
-- a loja entra em `shops.owner_id` e em `shop_members` com papel `owner` — mas
-- NADA escreve em `user_roles`. Nao ha codigo que insira, nao ha trigger, nao ha
-- RPC.
--
-- Resultado medido no ensaio, com o app rodando de verdade: o dono faz login,
-- escolhe o contexto da propria loja e e devolvido para `/app`, a area do
-- CLIENTE. Ele nao alcanca o painel da loja que acabou de criar. E nao e caso
-- isolado — dos 6 donos no banco, 4 tinham apenas `user, customer`:
--
--   QA-Fase110 Base          user, customer          <- nao entra no painel
--   QA-Fase110 Shop          user, customer          <- nao entra no painel
--   Tenant A Barber          user, customer          <- nao entra no painel
--   Tenant B Barber          user, customer          <- nao entra no painel
--   DZ23 Beauty              ... owner, admin        <- concedido a mao
--   Barbearia Leandro Teste  ... owner, admin        <- concedido a mao
--
-- Os dois que funcionam receberam o papel manualmente. Ou seja: hoje o produto
-- depende de alguem rodar SQL para cada cliente novo conseguir usar o que
-- comprou.
--
-- A correcao mora no BANCO, e nao na tela de onboarding, de proposito: a loja
-- pode nascer pelo painel, pela API, pela importacao de marketplace ou pela
-- Sofia. Um trigger cobre todos os caminhos; um `insert` no formulario cobriria
-- um so.

-- ============================================================
-- [A] Quem vira dono de uma loja ganha o papel de dono
-- ============================================================
CREATE OR REPLACE FUNCTION public.conceder_papel_ao_dono()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF NEW.owner_id IS NULL THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.user_roles (user_id, role)
  VALUES (NEW.owner_id, 'owner'::app_role)
  ON CONFLICT DO NOTHING;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_shops_papel_do_dono ON public.shops;
CREATE TRIGGER trg_shops_papel_do_dono
  AFTER INSERT OR UPDATE OF owner_id ON public.shops
  FOR EACH ROW
  EXECUTE FUNCTION public.conceder_papel_ao_dono();

-- ============================================================
-- [B] Equipe com papel administrativo tambem precisa entrar
-- ============================================================
-- `shop_members.role` e por LOJA; `user_roles.role` e global e e o que o painel
-- consulta. O mapeamento aqui cobre so os papeis que o assertAdminAccess ja
-- reconhece. `professional` NAO entra: o destino dele e a propria agenda, nao o
-- painel administrativo.
CREATE OR REPLACE FUNCTION public.conceder_papel_ao_membro()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  papel app_role;
BEGIN
  papel := CASE NEW.role
             WHEN 'owner'     THEN 'owner'::app_role
             WHEN 'admin'     THEN 'admin'::app_role
             WHEN 'manager'   THEN 'manager'::app_role
             WHEN 'reception' THEN 'reception'::app_role
             ELSE NULL
           END;

  IF papel IS NULL THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.user_roles (user_id, role)
  VALUES (NEW.user_id, papel)
  ON CONFLICT DO NOTHING;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_shop_members_papel ON public.shop_members;
CREATE TRIGGER trg_shop_members_papel
  AFTER INSERT OR UPDATE OF role ON public.shop_members
  FOR EACH ROW
  EXECUTE FUNCTION public.conceder_papel_ao_membro();

-- ============================================================
-- [C] Corrigir quem ja esta preso do lado de fora
-- ============================================================
-- Sem isto, o trigger so ajuda lojas futuras — e as que existem hoje continuam
-- com o dono sem acesso.
INSERT INTO public.user_roles (user_id, role)
SELECT DISTINCT s.owner_id, 'owner'::app_role
  FROM public.shops s
 WHERE s.owner_id IS NOT NULL
   AND NOT EXISTS (
     SELECT 1 FROM public.user_roles ur
      WHERE ur.user_id = s.owner_id AND ur.role = 'owner'::app_role
   )
ON CONFLICT DO NOTHING;

INSERT INTO public.user_roles (user_id, role)
SELECT DISTINCT sm.user_id,
       (CASE sm.role
          WHEN 'owner'     THEN 'owner'
          WHEN 'admin'     THEN 'admin'
          WHEN 'manager'   THEN 'manager'
          WHEN 'reception' THEN 'reception'
        END)::app_role
  FROM public.shop_members sm
 WHERE sm.role IN ('owner','admin','manager','reception')
   AND NOT EXISTS (
     SELECT 1 FROM public.user_roles ur
      WHERE ur.user_id = sm.user_id
        AND ur.role = (CASE sm.role
                         WHEN 'owner'     THEN 'owner'
                         WHEN 'admin'     THEN 'admin'
                         WHEN 'manager'   THEN 'manager'
                         WHEN 'reception' THEN 'reception'
                       END)::app_role
   )
ON CONFLICT DO NOTHING;
