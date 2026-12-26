-- Ninguém entra na equipe sem aceitar, e as fotos do estabelecimento são da gestão (auditoria de 25/12: A4, V3, A7).
--
-- Antes:
--   * "Members: primary owner write" deixava a dona gravar em shop_members, pela API, a conta de QUALQUER pessoa. O
--     gatilho trg_shop_members_papel dava a ela o papel global (user_roles), que ficava depois da saída e travava a
--     exclusão da própria conta (excluir_conta_de_cliente responde "vinculo" a quem tem papel que não é de cliente);
--   * o servidor fazia o mesmo no convite: quem já tinha conta entrava na hora, sem saber;
--   * qualquer pessoa da equipe, inclusive o profissional, trocava e apagava logotipo, capa e fotos (shop_photos e o
--     bucket shop-assets conferiam só is_shop_member).
-- Agora:
--   * shop_members não recebe INSERT nem UPDATE da API. Sai o DELETE da dona como antes (tela Acessos);
--   * o convite fica em public.convites_de_equipe, que só o servidor lê e grava. Guarda o hash do token e o e-mail
--     digitado; a linha é apagada quando o convite é aceito, cancelado ou trocado por outro. A pessoa só entra em
--     brizu_aceitar_convite_de_equipe, com a sessão dela e o MESMO e-mail do convite, já confirmado;
--   * quem convidou precisa ainda poder convidar na hora do aceite: convite de quem saiu ou foi rebaixado não vale;
--   * ao sair da equipe, sai também o papel global que nenhum outro vínculo da pessoa sustenta, e os que já tinham
--     sobrado são retirados aqui. O papel global de equipe não abre estabelecimento nenhum sozinho;
--   * shop_photos e shop-assets são gravados só pela gestão (is_shop_manager). A pasta assistente continua só da dona
--     (20261124001200), e a leitura não muda.
-- Rollback: docs/deploy/rollback/20261124003370-desfaz-equipe-so-com-aceite.sql (reabre as três falhas).
BEGIN;
SET LOCAL lock_timeout = '10s';

-- ── membro só pelo servidor ─────────────────────────────────────────────────
DROP POLICY "Members: primary owner write" ON public.shop_members;
CREATE POLICY "Members: primary owner removes" ON public.shop_members
  FOR DELETE TO authenticated
  USING (public.is_shop_primary_owner(shop_id, (SELECT auth.uid())));
REVOKE INSERT, UPDATE, TRUNCATE ON TABLE public.shop_members FROM PUBLIC, anon, authenticated;

-- ── o papel global sai com o último vínculo que o sustenta ──────────────────
CREATE FUNCTION private.brizu_retirar_papel_de_equipe(_user_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $$
  DELETE FROM public.user_roles AS r
   WHERE r.user_id = _user_id
     AND r.role::text IN ('owner', 'admin', 'manager', 'reception')
     AND NOT EXISTS (SELECT 1 FROM public.shop_members AS m
                      WHERE m.user_id = r.user_id AND m.role::text = r.role::text)
     AND NOT (r.role::text = 'owner'
              AND EXISTS (SELECT 1 FROM public.shops AS s WHERE s.owner_id = r.user_id));
$$;
COMMENT ON FUNCTION private.brizu_retirar_papel_de_equipe(uuid) IS
  'Retira de user_roles os papéis de equipe que nenhum vínculo da pessoa sustenta mais (20261124003370). super_admin e os papéis de cliente não são tocados.';
REVOKE ALL ON FUNCTION private.brizu_retirar_papel_de_equipe(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- a barreira da tabela (shop_members_00_tenant_mutation_barrier) já põe em fila toda gravação de membro: quem entra
-- numa equipe enquanto sai de outra não perde o papel no meio
CREATE FUNCTION private.brizu_saida_da_equipe()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  PERFORM private.brizu_retirar_papel_de_equipe(OLD.user_id);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_saida_da_equipe() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER shop_members_90_saida_da_equipe
  AFTER DELETE OR UPDATE OF user_id, role ON public.shop_members
  FOR EACH ROW EXECUTE FUNCTION private.brizu_saida_da_equipe();

-- quem deixa de ser dona (troca de dona ou estabelecimento excluído) pode não ter linha de owner em shop_members:
-- aí o gatilho acima não dispara. shops tem a mesma barreira de fila
CREATE FUNCTION private.brizu_deixou_de_ser_dona()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  PERFORM private.brizu_retirar_papel_de_equipe(OLD.owner_id);
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_deixou_de_ser_dona() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER shops_90_deixou_de_ser_dona
  AFTER DELETE OR UPDATE OF owner_id ON public.shops
  FOR EACH ROW EXECUTE FUNCTION private.brizu_deixou_de_ser_dona();

-- os que sobraram de saídas antigas
SELECT private.brizu_retirar_papel_de_equipe(sobra.user_id)
  FROM (SELECT DISTINCT r.user_id FROM public.user_roles AS r
         WHERE r.role::text IN ('owner', 'admin', 'manager', 'reception')) AS sobra;

-- ── convite de equipe ───────────────────────────────────────────────────────
CREATE TABLE public.convites_de_equipe (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  -- convite para ligar a conta a esta ficha; nulo = convite da tela Acessos
  professional_id uuid REFERENCES public.professionals (id) ON DELETE CASCADE,
  email text NOT NULL CHECK (email = lower(btrim(email)) AND length(email) BETWEEN 3 AND 254),
  papel public.member_role NOT NULL CHECK (papel::text <> 'owner'),
  token_hash text NOT NULL UNIQUE,
  criado_por uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  criado_em timestamptz NOT NULL DEFAULT now(),
  expira_em timestamptz NOT NULL,
  CHECK (professional_id IS NULL OR papel::text = 'professional')
);
COMMENT ON TABLE public.convites_de_equipe IS
  'Convites de equipe ainda não aceitos (20261124003370). Só o servidor lê e grava. A linha some no aceite, no cancelamento e na troca por outro convite; vencido há mais de 30 dias é apagado na próxima emissão.';
CREATE UNIQUE INDEX convites_de_equipe_um_por_email ON public.convites_de_equipe (shop_id, email)
  WHERE professional_id IS NULL;
CREATE UNIQUE INDEX convites_de_equipe_um_por_ficha ON public.convites_de_equipe (professional_id)
  WHERE professional_id IS NOT NULL;
CREATE INDEX convites_de_equipe_criado_por ON public.convites_de_equipe (criado_por);
CREATE INDEX convites_de_equipe_expira_em ON public.convites_de_equipe (expira_em);
ALTER TABLE public.convites_de_equipe ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.convites_de_equipe FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.convites_de_equipe TO service_role;

-- quem pode convidar: para uma ficha, dona ou administração; para um papel na equipe, só a dona principal
CREATE FUNCTION private.brizu_pode_convidar(_shop_id uuid, _ator uuid, _para_ficha boolean)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT CASE WHEN _para_ficha
              THEN EXISTS (SELECT 1 FROM public.shops AS s WHERE s.id = _shop_id AND s.owner_id = _ator)
                OR EXISTS (SELECT 1 FROM public.shop_members AS m
                            WHERE m.shop_id = _shop_id AND m.user_id = _ator AND m.role::text IN ('owner', 'admin'))
              ELSE EXISTS (SELECT 1 FROM public.shops AS s WHERE s.id = _shop_id AND s.owner_id = _ator) END;
$$;
REVOKE ALL ON FUNCTION private.brizu_pode_convidar(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;

-- A resposta nunca diz se o e-mail tem conta no Brizu: só o que já é visível neste estabelecimento (quem é da equipe).
CREATE FUNCTION public.brizu_emitir_convite_de_equipe(
  _shop_id uuid, _email text, _papel public.member_role, _professional_id uuid, _token_hash text,
  _expira_em timestamptz, _ator uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_email text := lower(btrim(_email));
  v_conta uuid;
  v_papel public.member_role;
  v_dona uuid;
  v_id uuid;
BEGIN
  -- o estabelecimento antes do convite, a mesma ordem do aceite
  SELECT s.owner_id INTO v_dona FROM public.shops AS s WHERE s.id = _shop_id FOR KEY SHARE;
  IF NOT FOUND OR NOT private.brizu_pode_convidar(_shop_id, _ator, _professional_id IS NOT NULL) THEN
    RAISE EXCEPTION 'sem_permissao' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = _ator AND lower(u.email) = v_email) THEN
    RETURN jsonb_build_object('situacao', 'propria_conta');
  END IF;

  -- só entre quem JÁ é da equipe deste estabelecimento
  SELECT m.user_id, m.role INTO v_conta, v_papel
    FROM public.shop_members AS m JOIN auth.users AS u ON u.id = m.user_id
   WHERE m.shop_id = _shop_id AND lower(u.email) = v_email
   LIMIT 1;

  IF _professional_id IS NULL THEN
    IF v_conta IS NOT NULL THEN
      RETURN jsonb_build_object('situacao', 'ja_e_da_equipe', 'papel', v_papel);
    END IF;
  ELSE
    IF NOT EXISTS (SELECT 1 FROM public.professionals AS p
                    WHERE p.id = _professional_id AND p.shop_id = _shop_id AND p.active AND p.user_id IS NULL) THEN
      RETURN jsonb_build_object('situacao', 'ficha_indisponivel');
    END IF;
    -- a dona pode atender em mais de uma ficha (20261124003120)
    IF v_conta IS DISTINCT FROM v_dona AND EXISTS (
         SELECT 1 FROM public.professionals AS p WHERE p.shop_id = _shop_id AND p.user_id = v_conta) THEN
      RETURN jsonb_build_object('situacao', 'conta_em_outra_ficha');
    END IF;
  END IF;

  DELETE FROM public.convites_de_equipe AS c
   WHERE (_professional_id IS NULL AND c.professional_id IS NULL AND c.shop_id = _shop_id AND c.email = v_email)
      OR (_professional_id IS NOT NULL AND c.professional_id = _professional_id)
      OR c.expira_em < now() - interval '30 days';
  INSERT INTO public.convites_de_equipe (shop_id, professional_id, email, papel, token_hash, criado_por, expira_em)
  VALUES (_shop_id, _professional_id, v_email,
          CASE WHEN _professional_id IS NULL THEN _papel ELSE 'professional'::public.member_role END,
          _token_hash, _ator, _expira_em)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('situacao', 'emitido', 'convite_id', v_id);
END;
$$;

-- O aceite. Toda recusa devolve o motivo e NÃO gasta o convite.
CREATE FUNCTION public.brizu_aceitar_convite_de_equipe(_token_hash text, _user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_loja uuid;
  v_convite public.convites_de_equipe%ROWTYPE;
  v_email text;
BEGIN
  SELECT c.shop_id INTO v_loja FROM public.convites_de_equipe AS c WHERE c.token_hash = _token_hash;
  PERFORM 1 FROM public.shops AS s WHERE s.id = v_loja FOR KEY SHARE;
  SELECT c.* INTO v_convite FROM public.convites_de_equipe AS c WHERE c.token_hash = _token_hash FOR UPDATE;
  IF v_convite.id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'convite_invalido');
  END IF;
  IF v_convite.expira_em <= now() THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'convite_vencido');
  END IF;

  -- a conta provou ser dona do e-mail convidado
  SELECT lower(btrim(u.email)) INTO v_email
    FROM auth.users AS u
   WHERE u.id = _user_id AND u.deleted_at IS NULL AND u.email_confirmed_at IS NOT NULL
     AND (u.banned_until IS NULL OR u.banned_until <= statement_timestamp());
  IF v_email IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'email_nao_confirmado');
  END IF;
  IF v_email <> v_convite.email THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'outra_conta');
  END IF;
  IF NOT private.brizu_pode_convidar(v_convite.shop_id, v_convite.criado_por, v_convite.professional_id IS NOT NULL) THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'convite_invalido');
  END IF;

  IF v_convite.professional_id IS NULL THEN
    -- quem entrou por outro caminho nesse meio-tempo fica com o papel que tem
    INSERT INTO public.shop_members (shop_id, user_id, role)
    VALUES (v_convite.shop_id, _user_id, v_convite.papel)
    ON CONFLICT (shop_id, user_id) DO NOTHING;
  ELSE
    BEGIN
      PERFORM public.ligar_conta_ao_profissional(
        v_convite.shop_id, v_convite.professional_id, _user_id, v_convite.criado_por);
    EXCEPTION
      -- ficha desativada, já com conta, ou conta já ligada a outra ficha daqui
      WHEN no_data_found OR object_not_in_prerequisite_state OR unique_violation OR invalid_parameter_value THEN
        RETURN jsonb_build_object('ok', false, 'erro', 'ficha_indisponivel');
    END;
  END IF;

  DELETE FROM public.convites_de_equipe WHERE id = v_convite.id;
  RETURN jsonb_build_object('ok', true, 'shop_id', v_convite.shop_id);
END;
$$;

-- true = cancelado; false = não havia mais convite (aceito, trocado ou já cancelado)
CREATE FUNCTION public.brizu_cancelar_convite_de_equipe(_shop_id uuid, _convite_id uuid, _ator uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  -- de fora não se sabe nem se o convite existe
  IF NOT private.brizu_pode_convidar(_shop_id, _ator, true) THEN
    RAISE EXCEPTION 'sem_permissao' USING ERRCODE = '42501';
  END IF;
  DELETE FROM public.convites_de_equipe AS c
   WHERE c.id = _convite_id AND c.shop_id = _shop_id
     AND private.brizu_pode_convidar(_shop_id, _ator, c.professional_id IS NOT NULL);
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_emitir_convite_de_equipe(uuid, text, public.member_role, uuid, text, timestamptz, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_emitir_convite_de_equipe(uuid, text, public.member_role, uuid, text, timestamptz, uuid)
  TO service_role;
REVOKE ALL ON FUNCTION public.brizu_aceitar_convite_de_equipe(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_aceitar_convite_de_equipe(text, uuid) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_cancelar_convite_de_equipe(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_cancelar_convite_de_equipe(uuid, uuid, uuid) TO service_role;

-- ── fotos, logotipo e capa: só a gestão grava ───────────────────────────────
DROP POLICY "Members manage shop photos" ON public.shop_photos;
CREATE POLICY "Gestao grava fotos" ON public.shop_photos
  TO authenticated
  USING (public.is_shop_manager(shop_id, (SELECT auth.uid())))
  WITH CHECK (public.is_shop_manager(shop_id, (SELECT auth.uid())));

DROP POLICY "DZ23 shop-assets member insert" ON storage.objects;
DROP POLICY "DZ23 shop-assets member update" ON storage.objects;
DROP POLICY "DZ23 shop-assets member delete" ON storage.objects;
CREATE POLICY "Brizu shop-assets gestao insere" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'shop-assets' AND public.is_shop_manager(private.storage_shop_id(bucket_id, name), auth.uid()));
CREATE POLICY "Brizu shop-assets gestao altera" ON storage.objects FOR UPDATE TO authenticated
  USING (bucket_id = 'shop-assets' AND public.is_shop_manager(private.storage_shop_id(bucket_id, name), auth.uid()))
  WITH CHECK (bucket_id = 'shop-assets' AND public.is_shop_manager(private.storage_shop_id(bucket_id, name), auth.uid()));
CREATE POLICY "Brizu shop-assets gestao apaga" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'shop-assets' AND public.is_shop_manager(private.storage_shop_id(bucket_id, name), auth.uid()));

DO $prova$
BEGIN
  IF has_any_column_privilege('authenticated', 'public.shop_members', 'INSERT, UPDATE')
     OR has_any_column_privilege('anon', 'public.shop_members', 'INSERT, UPDATE')
     OR has_any_column_privilege('authenticated', 'public.convites_de_equipe', 'SELECT, INSERT, UPDATE')
     OR has_any_column_privilege('anon', 'public.convites_de_equipe', 'SELECT, INSERT, UPDATE')
     OR has_table_privilege('authenticated', 'public.convites_de_equipe', 'DELETE') THEN
    RAISE EXCEPTION '20261124003370: a API ainda grava membro ou enxerga convite';
  END IF;
  IF NOT (has_table_privilege('authenticated', 'public.shop_members', 'SELECT')
      AND has_table_privilege('authenticated', 'public.shop_members', 'DELETE')
      AND has_table_privilege('service_role', 'public.shop_members', 'INSERT')) THEN
    RAISE EXCEPTION '20261124003370: a tela Acessos ou o servidor perdeu acesso a shop_members';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_policies
              WHERE schemaname = 'storage' AND tablename = 'objects' AND cmd <> 'SELECT' AND permissive = 'PERMISSIVE'
                AND concat(qual, with_check) LIKE '%shop-assets%' AND concat(qual, with_check) LIKE '%is_shop_member%') THEN
    RAISE EXCEPTION '20261124003370: ainda há política de shop-assets aberta a toda a equipe';
  END IF;
END $prova$;

COMMIT;

NOTIFY pgrst, 'reload schema';
