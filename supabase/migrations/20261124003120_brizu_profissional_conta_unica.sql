-- =============================================================================
-- BRIZU — CONVIDAR E REVOGAR O ACESSO DO PROFISSIONAL NUMA TRANSAÇÃO (uma conta, uma ficha no convite)
--
-- Por quê: o convite do profissional (servidor, acesso-do-profissional.functions.ts) cria o membro da loja e liga
-- a conta a professionals.user_id em passos separados. Duas chamadas simultâneas podiam ligar a MESMA conta a
-- duas fichas, e o "desfazer" do servidor (apagar o membro criado) podia soltar, pelo gatilho de limpeza, a
-- ligação de um convite vencedor. Aqui cada fluxo vira UMA função transacional.
--
-- NÃO há índice único em (shop_id, user_id): o produto permite a conta do DONO em mais de uma ficha da mesma
-- loja (a rotina private.brizu_profissional_contatos_google escolhe "a ficha com user_id = dono", e o dono pode
-- passar os Contatos do Google para a outra ficha dele; tests/sql/google-contatos-concorrencia.sh). A regra "uma
-- conta, uma ficha" vale no CONVITE, dentro da função.
--
-- A TRAVA: pg_advisory_xact_lock(hashtextextended('brizu-ligar-conta:' || loja || ':' || conta, 0)), a MESMA chave
-- e a MESMA função (as duas abaixo) em todo caminho do servidor que grava professionals.user_id. A trava vem
-- ANTES do UPDATE da ficha (a ordem do gatilho de barreira: trava da conta, barreira, ficha, membro).
-- A EXCEÇÃO escrita: a conta do DONO PRIMÁRIO da loja (shops.owner_id) pode estar em mais de uma ficha (é o
-- fluxo antigo e o do Google Contatos); qualquer outra conta só pode estar em UMA ficha da loja.
--
-- 1) public.ligar_conta_ao_profissional(_shop_id, _professional_id, _user_id, _ator): o convite numa transação.
--    Serializa por (loja, conta) com pg_advisory_xact_lock; recusa (23505) se a conta (que não é a do dono
--    primário) já está em outra ficha da loja. Cria o membro 'professional' (ON CONFLICT DO NOTHING: quem já é membro mantém o papel, convidar nunca
--    rebaixa) e liga a conta à ficha ativa e sem conta (55000 se a ficha já tem conta ou foi desativada no
--    meio). Qualquer falha desfaz TUDO, inclusive o membro: o servidor não tem "desfazer" a fazer. Reconfere
--    dono/administrador do _ator (42501) e recusa a própria conta (22023). Só service_role executa.
-- 2) public.revogar_acesso_do_profissional(_shop_id, _professional_id, _conta_esperada, _ator): solta a conta da
--    ficha e, na MESMA transação e com as linhas travadas (na ordem do gatilho de barreira da tabela: sem
--    deadlock), remove o membro da loja só se o papel dele era apenas 'professional' e nenhuma outra ficha da loja
--    usa a conta. _conta_esperada é a conta que o servidor leu e autorizou revogar: se a ficha já tem outra,
--    recusa (40001). _ator é quem pediu: reconfere is_shop_owner (42501). Pega a MESMA trava (loja, conta), então
--    um convite da mesma conta espera o fim da revogação (e vice-versa). Se a conta está em mais de uma ficha
--    (a do dono), solta SÓ esta ficha e o membro fica. Devolve jsonb { soltou, removeu_membro }. Só service_role.
-- Limite aceito: dono/administrador ainda gravam professionals.user_id direto pela API (política "Pro: owner
-- write", schema inicial linha 26499); eles já veem todas as agendas da loja. Nenhuma tela grava user_id.
-- Rollback: docs/deploy/rollback/20261124003120-desfaz-profissional-conta-unica.sql.
-- =============================================================================
BEGIN;

CREATE FUNCTION public.revogar_acesso_do_profissional(_shop_id uuid, _professional_id uuid, _conta_esperada uuid, _ator uuid)
  RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path TO ''
  AS $$
DECLARE
  v_user uuid;
  v_papel public.member_role;
  v_outras integer;
  v_removeu boolean := false;
BEGIN
  IF _conta_esperada IS NULL THEN
    RAISE EXCEPTION 'conta_invalida' USING ERRCODE = '22023';
  END IF;
  -- Confere o papel de quem pede AQUI, na transação, e não só no servidor. Não trava a loja nem o vínculo dele
  -- (FOR SHARE): isso inverteria a ordem das travas do gatilho de barreira de professionals e abriria
  -- deadlock com troca de dono e convites. Quem perder o papel exatamente entre esta linha e o fim da função
  -- ainda conclui este pedido: o mesmo limite de toda checagem de papel do app, agora de milissegundos.
  IF _ator IS NULL OR NOT public.is_shop_owner(_shop_id, _ator) THEN
    RAISE EXCEPTION 'sem_permissao' USING ERRCODE = '42501';
  END IF;

  -- a mesma trava do convite, tomada ANTES de qualquer linha (ordem: trava da conta, barreira, ficha, membro)
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu-ligar-conta:' || _shop_id::text || ':' || _conta_esperada::text, 0));

  -- O PRIMEIRO acesso à ficha é o UPDATE: o gatilho de instrução da tabela
  -- (professionals_00_tenant_mutation_barrier) pega a trava global da barreira ANTES da linha, e todo
  -- convite/edição de ficha segue a mesma ordem (barreira, depois ficha). Travar a ficha com um SELECT
  -- FOR UPDATE antes inverteria a ordem e poderia dar deadlock. O valor antigo sai da CTE, lida na
  -- mesma instrução, com a linha travada.
  WITH antes AS (
    SELECT professional.user_id
      FROM public.professionals professional
     WHERE professional.id = _professional_id
       AND professional.shop_id = _shop_id
     FOR UPDATE
  )
  UPDATE public.professionals professional
     SET user_id = NULL
    FROM antes
   WHERE professional.id = _professional_id
     AND professional.shop_id = _shop_id
  RETURNING antes.user_id INTO v_user;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'profissional_nao_encontrado' USING ERRCODE = 'P0002';
  END IF;
  IF v_user IS NULL THEN
    RETURN jsonb_build_object('soltou', false, 'removeu_membro', false);
  END IF;
  -- a ficha trocou de conta depois que o servidor leu: desfaz tudo (a exceção desfaz o UPDATE acima)
  IF v_user IS DISTINCT FROM _conta_esperada THEN
    RAISE EXCEPTION 'conta_mudou' USING ERRCODE = '40001';
  END IF;

  -- o membro: travado depois da ficha (a ordem do gatilho de guarda: ficha, depois membro)
  SELECT member.role
    INTO v_papel
    FROM public.shop_members member
   WHERE member.shop_id = _shop_id
     AND member.user_id = v_user
   FOR UPDATE;

  SELECT count(*)
    INTO v_outras
    FROM public.professionals other
   WHERE other.shop_id = _shop_id
     AND other.user_id = v_user;

  IF v_papel = 'professional'::public.member_role AND v_outras = 0 THEN
    DELETE FROM public.shop_members
     WHERE shop_id = _shop_id
       AND user_id = v_user
       AND role = 'professional'::public.member_role;
    v_removeu := true;
  END IF;

  RETURN jsonb_build_object('soltou', true, 'removeu_membro', v_removeu);
END
$$;

REVOKE ALL ON FUNCTION public.revogar_acesso_do_profissional(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revogar_acesso_do_profissional(uuid, uuid, uuid, uuid) TO service_role;
COMMENT ON FUNCTION public.revogar_acesso_do_profissional(uuid, uuid, uuid, uuid) IS
  'Solta a conta da ficha do profissional e remove o membro (só se era apenas professional e nenhuma outra ficha usa a conta) numa transação. Só service_role: o servidor confere dono/administrador antes.';

CREATE FUNCTION public.ligar_conta_ao_profissional(_shop_id uuid, _professional_id uuid, _user_id uuid, _ator uuid)
  RETURNS jsonb
  LANGUAGE plpgsql
  SET search_path TO ''
  AS $$
DECLARE
  v_criou integer := 0;
  v_dono uuid;
BEGIN
  IF _ator IS NULL OR NOT public.is_shop_owner(_shop_id, _ator) THEN
    RAISE EXCEPTION 'sem_permissao' USING ERRCODE = '42501';
  END IF;
  IF _user_id IS NULL OR _user_id = _ator THEN
    RAISE EXCEPTION 'conta_invalida' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.professionals professional
     WHERE professional.id = _professional_id
       AND professional.shop_id = _shop_id
       AND professional.active
  ) THEN
    RAISE EXCEPTION 'profissional_nao_encontrado' USING ERRCODE = 'P0002';
  END IF;

  -- serializa por (loja, conta) e recusa a conta que já está em outra ficha da loja (convites simultâneos)
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu-ligar-conta:' || _shop_id::text || ':' || _user_id::text, 0));
  SELECT shop.owner_id INTO v_dono FROM public.shops shop WHERE shop.id = _shop_id;
  IF _user_id IS DISTINCT FROM v_dono AND EXISTS (
    SELECT 1 FROM public.professionals other
     WHERE other.shop_id = _shop_id AND other.user_id = _user_id
  ) THEN
    RAISE EXCEPTION 'conta_ja_ligada' USING ERRCODE = '23505';
  END IF;

  -- membro primeiro (sem a barreira da tabela de fichas); quem já é membro fica com o papel que tem
  INSERT INTO public.shop_members (shop_id, user_id, role)
  VALUES (_shop_id, _user_id, 'professional'::public.member_role)
  ON CONFLICT (shop_id, user_id) DO NOTHING;
  GET DIAGNOSTICS v_criou = ROW_COUNT;

  UPDATE public.professionals
     SET user_id = _user_id
   WHERE id = _professional_id
     AND shop_id = _shop_id
     AND active
     AND user_id IS NULL;
  IF NOT FOUND THEN
    -- ficha que já tem conta, ou que foi desativada entre a conferência e aqui: a transação toda volta
    RAISE EXCEPTION 'ficha_ja_tem_conta' USING ERRCODE = '55000';
  END IF;

  RETURN jsonb_build_object('membro_criado', v_criou > 0);
END
$$;

REVOKE ALL ON FUNCTION public.ligar_conta_ao_profissional(uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ligar_conta_ao_profissional(uuid, uuid, uuid, uuid) TO service_role;
COMMENT ON FUNCTION public.ligar_conta_ao_profissional(uuid, uuid, uuid, uuid) IS
  'Convite do profissional numa transação: cria o membro professional (sem trocar o papel de quem já é membro) e liga a conta à ficha; qualquer falha desfaz tudo. Só service_role: o servidor confere dono/administrador antes e a função reconfere.';

COMMIT;
