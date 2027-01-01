-- =============================================================================
-- BRIZU — A CONTA DO PROFISSIONAL (professionals.user_id) SÓ É LIGADA OU SOLTA PELO SERVIDOR
--
-- Por quê: a 20261124003120 pôs a regra "uma conta, uma ficha" no convite (funções
-- ligar_conta_ao_profissional e revogar_acesso_do_profissional), mas deixou um limite aceito: dono e
-- administrador ainda gravavam professionals.user_id direto pela API (política "Pro: owner write", schema
-- inicial linha 26499) e pela função save_professional_with_services (SECURITY DEFINER, com EXECUTE para
-- authenticated, que grava user_id = _user_id). Com isso um cliente podia ligar uma conta a uma segunda ficha
-- sem passar pela trava do convite. Nenhuma tela grava user_id: o formulário de profissionais não manda o campo.
--
-- 1) Gatilho zz_professionals_conta_so_pelo_servidor (BEFORE INSERT OR UPDATE, por linha): recusa (42501) quando
--    current_user é 'authenticated' ou 'anon' e a gravação MUDA a conta: INSERT com user_id preenchido, ou UPDATE
--    com NEW.user_id diferente de OLD.user_id. UPDATE que repete a mesma conta (junto de nome e foto) passa.
--    Também recusa o UPDATE que leva para OUTRA loja (shop_id) uma ficha com conta: quem é dono ou administrador
--    das duas lojas ligaria a conta na loja de destino sem convite, e até em duplicidade com a ficha que ela já
--    tem lá (o guarda de loja só exige que a conta pertença ao destino). Ficha sem conta segue como era.
--    A EXCEÇÃO, a mesma que a 3120 já escreveu (a conta do DONO PRIMÁRIO da loja pode estar em mais de uma
--    ficha): authenticated pode INSERIR uma ficha ligada à PRÓPRIA conta quando é o dono primário da loja da
--    ficha. O teste é public.is_shop_primary_owner(NEW.shop_id, NEW.user_id), o predicado único de "dono
--    primário" (exige NEW.user_id = auth.uid() e shops.owner_id = NEW.user_id; é o mesmo da política de
--    shop_members). É o caminho do onboarding: public.brizu_assistente_equipe é SECURITY INVOKER e, com "eu
--    atendo", insere a ficha do dono com user_id = auth.uid(). UPDATE de user_id segue recusado a todo cliente,
--    o dono inclusive.
--    COMO DISTINGUE O SERVIDOR DO CLIENTE: pelo current_user, que o cliente do PostgREST não controla (o papel
--    vem do JWT assinado; SET ROLE e set_config não passam pela API). Não há GUC nem claim na decisão.
--    Passam, por rodarem com outro papel:
--    - o servidor (service_role): ligar_conta_ao_profissional e revogar_acesso_do_profissional (3120);
--    - funções SECURITY DEFINER, que rodam como a dona delas: os gatilhos de desligar a conta
--      (private.detach_invalid_professional_after_membership_change e _after_owner_change);
--    - a FK professionals_user_id_fkey ON DELETE SET NULL (a ação referencial roda como dona da tabela).
--    A função do gatilho é SECURITY INVOKER de propósito: como DEFINER, current_user seria sempre a dona dela.
--    LIMITE: função SECURITY DEFINER NOVA que grave user_id passa sem esta checagem. A lista fechada das rotinas
--    que gravam professionals.user_id está em tests/unit/conta-do-profissional-so-pelo-servidor.test.ts: uma
--    nova não entra calada.
-- 2) REVOKE EXECUTE de public.save_professional_with_services de PUBLIC, anon, authenticated e service_role: era o atalho de cliente que
--    gravava user_id passando no gatilho (roda como a dona da função). Ninguém a chama (zero usos em src, tests
--    e scripts). Fica sem grant a ninguém; a remoção vai em lote próprio, depois da homologação.
-- A política "Pro: owner write" fica como está: dona e administrador seguem gravando nome, foto, ativo e
-- comissão. Só a conta sai do alcance do cliente.
-- Rollback: docs/deploy/rollback/20261124003145-desfaz-conta-do-profissional-so-pelo-servidor.sql.
-- =============================================================================
BEGIN;

CREATE FUNCTION private.brizu_conta_do_profissional_so_pelo_servidor()
  RETURNS trigger
  LANGUAGE plpgsql
  SECURITY INVOKER
  SET search_path TO ''
  AS $$
BEGIN
  IF current_user IN ('authenticated', 'anon')
     AND ((TG_OP = 'INSERT'
           AND NEW.user_id IS NOT NULL
           -- a exceção da 3120: o dono primário pode criar ficha ligada à própria conta (onboarding)
           AND NOT (current_user = 'authenticated' AND public.is_shop_primary_owner(NEW.shop_id, NEW.user_id)))
          OR (TG_OP = 'UPDATE'
              AND (NEW.user_id IS DISTINCT FROM OLD.user_id
                   -- levar a ficha com conta para outra loja ligaria a conta lá sem convite
                   OR (NEW.user_id IS NOT NULL AND NEW.shop_id IS DISTINCT FROM OLD.shop_id)))) THEN
    RAISE EXCEPTION 'O vínculo da conta com o profissional é feito pelo convite: use Convidar ou Revogar acesso.'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION private.brizu_conta_do_profissional_so_pelo_servidor() FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.brizu_conta_do_profissional_so_pelo_servidor() IS
  'Recusa (42501) mudar professionals.user_id, ou levar para outra loja uma ficha com conta, como authenticated ou anon (exceção: o dono primário inserindo ficha ligada à própria conta, is_shop_primary_owner); o servidor (service_role), as funções SECURITY DEFINER e a FK passam. SECURITY INVOKER de propósito. Função SECURITY DEFINER nova que grave user_id passa sem checagem: a lista fechada fica em tests/unit/conta-do-profissional-so-pelo-servidor.test.ts.';

-- Nome com "zz_" e sem "OF user_id", de propósito: os gatilhos BEFORE da mesma tabela disparam em ordem
-- alfabética, e "UPDATE OF user_id" só dispara quando o próprio comando cita a coluna. Assim este é o último
-- gatilho BEFORE de linha de public.professionals e vê o NEW.user_id final, inclusive se um gatilho anterior o
-- trocar. tests/sql/conta-do-profissional-so-pelo-servidor.sql prova que nenhum outro vem depois dele.
CREATE TRIGGER zz_professionals_conta_so_pelo_servidor
  BEFORE INSERT OR UPDATE ON public.professionals
  FOR EACH ROW EXECUTE FUNCTION private.brizu_conta_do_profissional_so_pelo_servidor();

COMMENT ON TRIGGER zz_professionals_conta_so_pelo_servidor ON public.professionals IS
  'A conta do profissional só é ligada ou solta pelo servidor (convite e revogação, 20261124003120), pelos gatilhos de desligar e pela FK. Decide pelo current_user, que o cliente do PostgREST não controla. Último gatilho BEFORE de linha da tabela (nome zz_), em todo UPDATE: vê o NEW.user_id final. Função SECURITY DEFINER nova que grave user_id passa: lista fechada em tests/unit/conta-do-profissional-so-pelo-servidor.test.ts.';

REVOKE EXECUTE ON FUNCTION public.save_professional_with_services(uuid, uuid, text, text, text, numeric, boolean, uuid, uuid[]) FROM PUBLIC, anon, authenticated, service_role;

COMMIT;
