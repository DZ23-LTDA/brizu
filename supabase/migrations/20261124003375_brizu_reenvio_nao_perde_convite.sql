-- PLANO-BRIZU R64, sobre a 20261124003370: o convite anterior só deixa de valer quando o e-mail do novo foi aceito
-- pelo provedor.
--
-- Antes, emitir apagava o convite anterior e, se o e-mail não saísse, o novo também era apagado: a pessoa sumia da
-- lista e o link que ela já tinha parava de valer. Agora o convite nasce "não enviado" (enviado_em nulo) ao lado do
-- anterior, e brizu_concluir_envio_do_convite decide: enviado, apaga os anteriores; não enviado, apaga só o novo.
-- Cancelar o convite enviado, ou aceitar, encerra também os reenvios em curso, para nenhum link esquecido continuar
-- valendo. O da tela Acessos e o de uma ficha são convites diferentes: um não encerra o outro, como antes.
--
-- Falha do provedor não gasta a vez: brizu_devolver_tentativa desfaz a contagem do endereço no limite diário.
--
-- Estabelecimento suspenso pela plataforma (20261124003333) não convida nem recebe ninguém na equipe. A recusa ao
-- convidado não diz o motivo nem gasta o convite: acabada a suspensão, ele volta a valer até o prazo.
BEGIN;
SET LOCAL lock_timeout = '10s';

ALTER TABLE public.convites_de_equipe ADD COLUMN enviado_em timestamptz;
UPDATE public.convites_de_equipe SET enviado_em = criado_em;
COMMENT ON COLUMN public.convites_de_equipe.enviado_em IS
  'Quando o provedor aceitou o e-mail (20261124003375). Nulo = envio em curso ou sem conclusão; o link, se chegou, vale.';
COMMENT ON TABLE public.convites_de_equipe IS
  'Convites de equipe ainda não aceitos (20261124003370). Só o servidor lê e grava. Um enviado por pessoa ou ficha; a linha some no aceite, no cancelamento e quando o envio de outro convite é aceito (20261124003375); vencido há mais de 30 dias é apagado na próxima emissão.';

DROP INDEX public.convites_de_equipe_um_por_email;
DROP INDEX public.convites_de_equipe_um_por_ficha;
CREATE UNIQUE INDEX convites_de_equipe_um_por_email ON public.convites_de_equipe (shop_id, email)
  WHERE professional_id IS NULL AND enviado_em IS NOT NULL;
CREATE UNIQUE INDEX convites_de_equipe_um_por_ficha ON public.convites_de_equipe (professional_id)
  WHERE professional_id IS NOT NULL AND enviado_em IS NOT NULL;

-- Trava, sempre na mesma ordem, os convites da mesma pessoa (tela Acessos) ou da mesma ficha, incluindo o próprio.
CREATE FUNCTION private.brizu_travar_convites_da_pessoa(_convite_id uuid)
RETURNS uuid[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_ids uuid[];
BEGIN
  SELECT array_agg(t.id) INTO v_ids
    FROM (SELECT c.id
            FROM public.convites_de_equipe AS c
            JOIN public.convites_de_equipe AS este ON este.id = _convite_id
           WHERE c.shop_id = este.shop_id
             AND c.professional_id IS NOT DISTINCT FROM este.professional_id
             AND (este.professional_id IS NOT NULL OR c.email = este.email)
           ORDER BY c.id
             FOR UPDATE OF c) AS t;
  RETURN coalesce(v_ids, '{}');
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_travar_convites_da_pessoa(uuid) FROM PUBLIC, anon, authenticated, service_role;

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
  IF EXISTS (SELECT 1 FROM public.shops AS s WHERE s.id = _shop_id AND s.suspensa_em IS NOT NULL) THEN
    RETURN jsonb_build_object('situacao', 'estabelecimento_suspenso');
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

  -- o anterior fica até o provedor aceitar o e-mail deste (brizu_concluir_envio_do_convite)
  DELETE FROM public.convites_de_equipe AS c WHERE c.expira_em < now() - interval '30 days';
  INSERT INTO public.convites_de_equipe (shop_id, professional_id, email, papel, token_hash, criado_por, expira_em)
  VALUES (_shop_id, _professional_id, v_email,
          CASE WHEN _professional_id IS NULL THEN _papel ELSE 'professional'::public.member_role END,
          _token_hash, _ator, _expira_em)
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('situacao', 'emitido', 'convite_id', v_id);
END;
$$;

-- Depois do envio. true = a pessoa tem um convite valendo: este, se foi enviado, ou o anterior, se não foi.
-- false = não tem: era o primeiro, o anterior venceu, ou tudo foi cancelado ou aceito durante o envio.
CREATE FUNCTION public.brizu_concluir_envio_do_convite(_convite_id uuid, _enviado boolean)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_ids uuid[];
BEGIN
  v_ids := private.brizu_travar_convites_da_pessoa(_convite_id);
  IF _enviado IS NOT TRUE THEN
    DELETE FROM public.convites_de_equipe AS c WHERE c.id = _convite_id AND c.enviado_em IS NULL;
    RETURN EXISTS (SELECT 1 FROM public.convites_de_equipe AS c
                    WHERE c.id = ANY (v_ids) AND c.enviado_em IS NOT NULL AND c.expira_em > now());
  END IF;
  -- saem os enviados e os mais velhos que este, até um que ficou sem conclusão; um envio mais novo ainda vai concluir
  DELETE FROM public.convites_de_equipe AS c
   USING public.convites_de_equipe AS este
   WHERE este.id = _convite_id AND c.id = ANY (v_ids) AND c.id <> este.id
     AND (c.enviado_em IS NOT NULL OR c.criado_em < este.criado_em);
  UPDATE public.convites_de_equipe AS c SET enviado_em = now() WHERE c.id = _convite_id;
  RETURN FOUND;
END;
$$;
COMMENT ON FUNCTION public.brizu_concluir_envio_do_convite(uuid, boolean) IS
  'Só o servidor, logo após o envio (20261124003375): enviado, o convite novo substitui os anteriores; não enviado, só o novo é apagado. Diz se a pessoa tem convite valendo.';
REVOKE ALL ON FUNCTION public.brizu_concluir_envio_do_convite(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_concluir_envio_do_convite(uuid, boolean) TO service_role;

-- o par de rate_limit_check: num comando só, para duas devoluções juntas não se perderem
CREATE FUNCTION public.brizu_devolver_tentativa(_chaves text[])
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $$
  UPDATE public.rate_limit_buckets AS b SET count = b.count - 1 WHERE b.key = ANY (_chaves) AND b.count > 0;
$$;
COMMENT ON FUNCTION public.brizu_devolver_tentativa(text[]) IS
  'Só o servidor (20261124003375): devolve uma tentativa a cada limite, quando a falha não foi de quem tentou.';
REVOKE ALL ON FUNCTION public.brizu_devolver_tentativa(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_devolver_tentativa(text[]) TO service_role;

CREATE OR REPLACE FUNCTION public.brizu_aceitar_convite_de_equipe(_token_hash text, _user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_loja uuid;
  v_id uuid;
  v_ids uuid[];
  v_convite public.convites_de_equipe%ROWTYPE;
  v_email text;
BEGIN
  SELECT c.shop_id, c.id INTO v_loja, v_id FROM public.convites_de_equipe AS c WHERE c.token_hash = _token_hash;
  PERFORM 1 FROM public.shops AS s WHERE s.id = v_loja FOR KEY SHARE;
  v_ids := private.brizu_travar_convites_da_pessoa(v_id);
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
  -- depois de provada a conta; quem recebe não fica sabendo da suspensão
  IF EXISTS (SELECT 1 FROM public.shops AS s WHERE s.id = v_convite.shop_id AND s.suspensa_em IS NOT NULL) THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'indisponivel_agora');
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

  -- aceito por um link, o anterior ou o reenvio em curso não continua valendo
  DELETE FROM public.convites_de_equipe AS c WHERE c.id = ANY (v_ids);
  RETURN jsonb_build_object('ok', true, 'shop_id', v_convite.shop_id);
END;
$$;

-- true = cancelado; false = não havia mais convite (aceito, trocado ou já cancelado)
CREATE OR REPLACE FUNCTION public.brizu_cancelar_convite_de_equipe(_shop_id uuid, _convite_id uuid, _ator uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_ids uuid[];
BEGIN
  -- de fora não se sabe nem se o convite existe
  IF NOT private.brizu_pode_convidar(_shop_id, _ator, true) THEN
    RAISE EXCEPTION 'sem_permissao' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.convites_de_equipe AS c
                  WHERE c.id = _convite_id AND c.shop_id = _shop_id
                    AND private.brizu_pode_convidar(_shop_id, _ator, c.professional_id IS NOT NULL)) THEN
    RETURN false;
  END IF;
  -- o enviado leva junto os reenvios em curso; um não enviado sai sozinho (é como o app anterior desfaz o que falhou)
  v_ids := private.brizu_travar_convites_da_pessoa(_convite_id);
  DELETE FROM public.convites_de_equipe AS c
   WHERE c.id = _convite_id
      OR (c.id = ANY (v_ids) AND EXISTS (SELECT 1 FROM public.convites_de_equipe AS este
                                          WHERE este.id = _convite_id AND este.enviado_em IS NOT NULL));
  RETURN FOUND;
END;
$$;

DO $prova$
BEGIN
  IF has_function_privilege('anon', 'public.brizu_concluir_envio_do_convite(uuid, boolean)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_concluir_envio_do_convite(uuid, boolean)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.brizu_devolver_tentativa(text[])', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.brizu_devolver_tentativa(text[])', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.brizu_travar_convites_da_pessoa(uuid)', 'EXECUTE')
     OR has_any_column_privilege('authenticated', 'public.convites_de_equipe', 'SELECT, INSERT, UPDATE')
     OR has_any_column_privilege('anon', 'public.convites_de_equipe', 'SELECT, INSERT, UPDATE')
     OR has_table_privilege('authenticated', 'public.convites_de_equipe', 'DELETE')
     OR has_table_privilege('anon', 'public.convites_de_equipe', 'DELETE') THEN
    RAISE EXCEPTION '20261124003375: a API alcança o convite de equipe ou o limite';
  END IF;
END $prova$;

COMMIT;

NOTIFY pgrst, 'reload schema';
