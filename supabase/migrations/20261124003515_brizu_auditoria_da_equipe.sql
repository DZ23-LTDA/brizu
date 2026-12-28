-- A mudança na equipe e a troca de dona gravam a auditoria na mesma transação.
--
-- Antes: retirar alguém, sair, aceitar convite, soltar a conta de um profissional e assumir por convite de posse não deixavam
-- registro. A troca de dona pela plataforma gravava depois, e o registro podia falhar com a troca já feita.
-- Agora um gatilho em shop_members registra quem entrou, saiu ou mudou de papel, por qualquer caminho, e a troca de dona passa
-- por uma rotina que troca e registra juntas. A posse que passa de uma pessoa a outra, por qualquer caminho, tem registro próprio,
-- com as duas: é ele que liga a saída de uma à entrada da outra. Se o registro falha, a mudança não acontece, e a pessoa lê que nada mudou.
-- Quem fez: a rotina do servidor informa, e sem ela vale a sessão. Sem nenhum dos dois, fica sem autor: nunca se inventa.
-- Ordem: depois da 20261124003158, da 003321, da 003340 e da 003375, e ANTES do app.
-- Roteiro: item 1.253. Rollback: docs/deploy/rollback/20261124003515-desfaz-auditoria-da-equipe.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

-- ── quem entrou, saiu ou mudou de papel ───────────────────────────────────────
CREATE FUNCTION private.brizu_auditar_equipe()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  -- quem fez: o que a rotina do servidor informou ou, sem ela, a sessão
  v_ator uuid := COALESCE(NULLIF(pg_catalog.current_setting('brizu.ator_da_equipe', true), '')::uuid, auth.uid());
BEGIN
  IF TG_TABLE_NAME = 'shop_members' AND TG_OP = 'UPDATE' THEN
    IF (OLD.shop_id, OLD.user_id, OLD.role) IS NOT DISTINCT FROM (NEW.shop_id, NEW.user_id, NEW.role) THEN
      RETURN NULL;
    END IF;
  END IF;
  -- a conta que fez pode já ter sido excluída, ou estar sendo agora: não se espera por ela, porque a exclusão espera a
  -- barreira da equipe e as duas se travariam. O registro ficaria sem autor de todo jeito (actor_id vira nulo)
  SELECT u.id INTO v_ator FROM auth.users AS u WHERE u.id = v_ator FOR KEY SHARE SKIP LOCKED;

  IF TG_TABLE_NAME = 'shops' THEN
    INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
    VALUES ('equipe.posse_passou', v_ator, NEW.owner_id, NEW.id, pg_catalog.jsonb_build_object('dona_anterior', OLD.owner_id));
    RETURN NULL;
  END IF;
  -- a exclusão do estabelecimento leva a equipe em cascata: ele já não existe, e não se registra saída de ninguém
  IF TG_OP = 'UPDATE' AND (OLD.shop_id, OLD.user_id) IS NOT DISTINCT FROM (NEW.shop_id, NEW.user_id) THEN
    INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
    SELECT 'equipe.papel_mudou', v_ator, NEW.user_id, s.id, pg_catalog.jsonb_build_object('de', OLD.role, 'para', NEW.role)
      FROM public.shops AS s WHERE s.id = NEW.shop_id;
    RETURN NULL;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
    SELECT 'equipe.saiu', v_ator, OLD.user_id, s.id, pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
             'papel', OLD.role,
             'por', CASE WHEN NOT EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = OLD.user_id) THEN 'conta_excluida' END))
      FROM public.shops AS s WHERE s.id = OLD.shop_id;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
    SELECT 'equipe.entrou', v_ator, NEW.user_id, s.id, pg_catalog.jsonb_build_object('papel', NEW.role)
      FROM public.shops AS s WHERE s.id = NEW.shop_id;
  END IF;
  RETURN NULL;
EXCEPTION
WHEN serialization_failure OR deadlock_detected THEN
  RAISE;
WHEN OTHERS THEN
  -- a tela mostra esta frase; o código do erro vai para quem investiga
  RAISE EXCEPTION USING ERRCODE = 'P0001', DETAIL = SQLSTATE,
    MESSAGE = 'Não foi possível registrar a mudança na equipe. Nada mudou. Tente de novo.';
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_auditar_equipe() FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.brizu_auditar_equipe() IS
  'Gatilho de shop_members e shops: registra em platform_audit_log quem entrou, saiu ou mudou de papel, e a posse que passou. Sem o registro, a mudança não acontece (20261124003515).';
CREATE TRIGGER zz_auditar_equipe AFTER INSERT OR UPDATE OR DELETE ON public.shop_members
  FOR EACH ROW EXECUTE FUNCTION private.brizu_auditar_equipe();
CREATE TRIGGER zz_auditar_posse AFTER UPDATE OF owner_id ON public.shops
  FOR EACH ROW WHEN (OLD.owner_id IS DISTINCT FROM NEW.owner_id) EXECUTE FUNCTION private.brizu_auditar_equipe();
-- antes deste instante as mudanças não eram gravadas: quem lê o histórico precisa saber disso
INSERT INTO public.platform_audit_log (action) VALUES ('equipe.historico_comecou');

-- ── quem fez, nos caminhos pelo servidor ──────────────────────────────────────
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '20261124003515: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

-- quem aceita o convite, quem assume o estabelecimento e quem solta a conta do profissional
SELECT pg_temp.trocar('public.brizu_aceitar_convite_de_equipe(text, uuid)',
  'IF v_convite.professional_id IS NULL THEN',
  'PERFORM pg_catalog.set_config(''brizu.ator_da_equipe'', _user_id::text, true); IF v_convite.professional_id IS NULL THEN');
SELECT pg_temp.trocar('public.redeem_shop_claim_invite(text, uuid, text[])',
  'UPDATE public.shops',
  'PERFORM pg_catalog.set_config(''brizu.ator_da_equipe'', _user_id::text, true); UPDATE public.shops');
SELECT pg_temp.trocar('public.revogar_acesso_do_profissional(uuid, uuid, uuid, uuid)',
  'DELETE FROM public.shop_members',
  'PERFORM pg_catalog.set_config(''brizu.ator_da_equipe'', _ator::text, true); DELETE FROM public.shop_members');
-- estabelecimento novo: quem reivindica o pré-cadastro, e quem cria pela plataforma
SELECT pg_temp.trocar('public.redeem_pre_registration_claim(text, uuid, text[])',
  'INSERT INTO public.shops',
  'PERFORM pg_catalog.set_config(''brizu.ator_da_equipe'', _user_id::text, true); INSERT INTO public.shops');
SELECT pg_temp.trocar('public.brizu_plataforma_concluir_loja(uuid, uuid, uuid)',
  'INSERT INTO public.shops',
  'PERFORM pg_catalog.set_config(''brizu.ator_da_equipe'', _ator::text, true); INSERT INTO public.shops');

-- ── a plataforma troca a dona ─────────────────────────────────────────────────
-- _caminho: 'trocar' (tela Estabelecimentos) ou 'recuperar' (Recriar owner). Respostas: trocada, nao_existe, dona_mudou.
-- A equipe segue pelos gatilhos de shops, na mesma transação. O estabelecimento só é travado pelo próprio UPDATE: travar antes
-- inverteria a ordem com a barreira da tabela.
CREATE FUNCTION public.brizu_plataforma_trocar_dona(
  _ator uuid, _shop_id uuid, _nova_dona uuid, _dona_esperada uuid, _caminho text,
  _motivo text DEFAULT NULL, _ator_email text DEFAULT NULL, _ip text DEFAULT NULL, _navegador text DEFAULT NULL)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF _ator IS NULL OR NOT COALESCE(public.has_role(_ator, 'super_admin'::public.app_role), false) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'so_super_admin';
  END IF;
  IF _nova_dona IS NULL OR _caminho IS NULL OR _caminho NOT IN ('trocar', 'recuperar') THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'pedido_invalido';
  END IF;
  PERFORM pg_catalog.set_config('brizu.ator_da_equipe', _ator::text, true);
  UPDATE public.shops SET owner_id = _nova_dona WHERE id = _shop_id AND owner_id = _dona_esperada;
  IF NOT FOUND THEN
    RETURN CASE WHEN EXISTS (SELECT 1 FROM public.shops AS s WHERE s.id = _shop_id) THEN 'dona_mudou' ELSE 'nao_existe' END;
  END IF;
  INSERT INTO public.platform_audit_log (action, actor_id, actor_email, target_user_id, target_shop_id, reason, metadata, ip_address, user_agent)
  VALUES (CASE _caminho WHEN 'trocar' THEN 'shop.change_owner' ELSE 'recovery.recreate_owner' END,
          _ator, _ator_email, _nova_dona, _shop_id, _motivo, pg_catalog.jsonb_build_object('from', _dona_esperada), _ip, _navegador);
  RETURN 'trocada';
END;
$$;
REVOKE ALL ON FUNCTION public.brizu_plataforma_trocar_dona(uuid, uuid, uuid, uuid, text, text, text, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_plataforma_trocar_dona(uuid, uuid, uuid, uuid, text, text, text, text, text) TO service_role;
COMMENT ON FUNCTION public.brizu_plataforma_trocar_dona(uuid, uuid, uuid, uuid, text, text, text, text, text) IS
  'Só o servidor, depois do segundo fator: troca a dona e grava a auditoria na mesma transação (20261124003515).';

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
