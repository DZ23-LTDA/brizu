-- Desfaz 20261124003375 (o convite anterior só cai quando o e-mail do novo é aceito).
-- Volte ANTES o app: o novo chama brizu_concluir_envio_do_convite. Volta a falha: reenvio cujo e-mail não sai apaga o
-- convite anterior. Perde-se: de cada pessoa com mais de um convite fica um, o enviado (ou, sem nenhum enviado, o último).
BEGIN;
SET LOCAL lock_timeout = '10s';

DELETE FROM public.convites_de_equipe AS c
 USING (SELECT x.id, row_number() OVER (
                 PARTITION BY x.shop_id, x.professional_id, CASE WHEN x.professional_id IS NULL THEN x.email END
                 ORDER BY x.enviado_em DESC NULLS LAST, x.criado_em DESC) AS ordem
          FROM public.convites_de_equipe AS x) AS t
 WHERE t.id = c.id AND t.ordem > 1;

DROP INDEX public.convites_de_equipe_um_por_email;
DROP INDEX public.convites_de_equipe_um_por_ficha;
ALTER TABLE public.convites_de_equipe DROP COLUMN enviado_em;
CREATE UNIQUE INDEX convites_de_equipe_um_por_email ON public.convites_de_equipe (shop_id, email)
  WHERE professional_id IS NULL;
CREATE UNIQUE INDEX convites_de_equipe_um_por_ficha ON public.convites_de_equipe (professional_id)
  WHERE professional_id IS NOT NULL;
COMMENT ON TABLE public.convites_de_equipe IS
  'Convites de equipe ainda não aceitos (20261124003370). Só o servidor lê e grava. A linha some no aceite, no cancelamento e na troca por outro convite; vencido há mais de 30 dias é apagado na próxima emissão.';

CREATE OR REPLACE FUNCTION public.brizu_emitir_convite_de_equipe(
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

CREATE OR REPLACE FUNCTION public.brizu_aceitar_convite_de_equipe(_token_hash text, _user_id uuid)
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

CREATE OR REPLACE FUNCTION public.brizu_cancelar_convite_de_equipe(_shop_id uuid, _convite_id uuid, _ator uuid)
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

DROP FUNCTION public.brizu_concluir_envio_do_convite(uuid, boolean);
DROP FUNCTION public.brizu_devolver_tentativa(text[]);
DROP FUNCTION private.brizu_travar_convites_da_pessoa(uuid);
COMMIT;

NOTIFY pgrst, 'reload schema';
