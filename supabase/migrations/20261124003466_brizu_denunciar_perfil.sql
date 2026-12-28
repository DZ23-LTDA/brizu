-- Brizu 1.206: "Denunciar este perfil".
--
--   * qualquer pessoa denuncia, pelo servidor (captcha e limite por IP lá; aqui nenhuma é recusada por volume);
--     a resposta é a mesma para perfil inexistente ou repetido; nada é descartado por volume;
--   * a super administração (logada, com o segundo fator conferido no banco) vê a fila, pede correção,
--     encerra, esconde e volta a mostrar; todo ato fica registrado; esconder e voltar exigem motivo;
--   * nada some sozinho por número de denúncias;
--   * perfil escondido sai da vitrine, da página, da busca e do mapa do site; opcionalmente para de receber
--     agendamento novo pelo site. O que já está marcado continua, e o estabelecimento segue atendendo;
--   * o estabelecimento (dona, administração, gerência) lê o que a plataforma escreveu, nunca quem denunciou;
--   * guarda: o contato sai 90 dias depois de encerrada (sem encerramento, 12 meses depois de recebido), o resto
--     12 meses depois de encerrada, na rotina brizu_descartar_vencidos.
--
-- Depende de 003256 (régua do expediente), 003352 (listas sem telefone) e 003382 (descarte).
-- Rollback: docs/deploy/rollback/20261124003466-desfaz-denunciar-perfil.sql

BEGIN;
SET LOCAL lock_timeout = '10s';

-- troca um trecho da definição em vigor. Trecho ausente ou repetido: a migração para
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
    LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) <> length(_de) THEN
    RAISE EXCEPTION 'trecho não encontrado uma única vez em %: %', _funcao, _de;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END;
$$;

-- 1) tabelas ------------------------------------------------------------------
CREATE TABLE private.denuncias_de_perfil (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  profile_id uuid NOT NULL,
  shop_id uuid REFERENCES public.shops (id) ON DELETE CASCADE,
  slug text NOT NULL,
  motivo text NOT NULL CHECK (motivo IN ('nome_ou_foto', 'endereco', 'conteudo_improprio', 'golpe')),
  texto text CHECK (length(texto) <= 500),
  -- pseudônimo do IP no dia, só para não contar a mesma pessoa duas vezes
  chave text NOT NULL,
  situacao text NOT NULL DEFAULT 'aberta' CHECK (situacao IN ('aberta', 'aguardando_correcao', 'encerrada')),
  desfecho text CHECK (desfecho IN ('procedente', 'improcedente')),
  criada_em timestamptz NOT NULL DEFAULT now(),
  encerrada_em timestamptz,
  CHECK ((situacao = 'encerrada') = (encerrada_em IS NOT NULL AND desfecho IS NOT NULL))
);
CREATE INDEX denuncias_de_perfil_fila_idx ON private.denuncias_de_perfil (situacao, criada_em);
CREATE INDEX denuncias_de_perfil_perfil_idx ON private.denuncias_de_perfil (profile_id, criada_em);
CREATE INDEX denuncias_de_perfil_loja_idx ON private.denuncias_de_perfil (shop_id);

-- à parte para sair antes do resto (90 dias), pela rotina de limpeza que só apaga linhas
CREATE TABLE private.denuncias_de_perfil_contatos (
  denuncia_id uuid PRIMARY KEY REFERENCES private.denuncias_de_perfil (id) ON DELETE CASCADE,
  contato text NOT NULL CHECK (length(contato) <= 254),
  consentido_em timestamptz NOT NULL DEFAULT now(),
  -- prazo de quem nunca teve a denúncia encerrada: ÚNICO lugar do número (encerrar passa para 90 dias)
  apagar_apos timestamptz NOT NULL DEFAULT now() + interval '12 months'
);

CREATE TABLE private.denuncias_de_perfil_atos (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  denuncia_id uuid NOT NULL REFERENCES private.denuncias_de_perfil (id) ON DELETE CASCADE,
  -- sem chave para auth.users: o registro fica se a conta da plataforma sair
  ator_id uuid NOT NULL,
  ato text NOT NULL CHECK (ato IN ('pedir_correcao', 'encerrar_procedente', 'encerrar_improcedente', 'esconder', 'mostrar')),
  texto text CHECK (length(texto) <= 1000),
  feito_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX denuncias_de_perfil_atos_idx ON private.denuncias_de_perfil_atos (denuncia_id, id);

-- o que está escondido agora; a história fica nos atos. Marca própria: a dona não religa
CREATE TABLE private.perfis_escondidos (
  profile_id uuid PRIMARY KEY,
  shop_id uuid REFERENCES public.shops (id) ON DELETE CASCADE,
  -- a denúncia sai no prazo dela; o que está escondido continua, e volta pela lista de escondidos
  denuncia_id uuid REFERENCES private.denuncias_de_perfil (id) ON DELETE SET NULL,
  slug text NOT NULL,
  bloqueia_agendamento boolean NOT NULL,
  motivo text NOT NULL CHECK (motivo IN ('nome_ou_foto', 'endereco', 'conteudo_improprio', 'golpe')),
  -- escrito pela plataforma para o estabelecimento ler
  o_que_corrigir text NOT NULL CHECK (length(btrim(o_que_corrigir)) BETWEEN 10 AND 1000),
  escondido_por uuid NOT NULL,
  escondido_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX perfis_escondidos_loja_idx ON private.perfis_escondidos (shop_id);

ALTER TABLE private.denuncias_de_perfil ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.denuncias_de_perfil_contatos ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.denuncias_de_perfil_atos ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.perfis_escondidos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.denuncias_de_perfil, private.denuncias_de_perfil_contatos,
  private.denuncias_de_perfil_atos, private.perfis_escondidos FROM PUBLIC, anon, authenticated, service_role;

-- 2) enviar -------------------------------------------------------------------
CREATE FUNCTION public.brizu_denunciar_perfil(_slug text, _motivo text, _texto text, _contato text, _chave text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_profile uuid;
  v_shop uuid;
  v_texto text := nullif(btrim(_texto), '');
  v_contato text := nullif(btrim(_contato), '');
  v_id uuid;
  v_resposta constant jsonb := jsonb_build_object('ok', true);
BEGIN
  IF _motivo IS NULL OR _motivo NOT IN ('nome_ou_foto', 'endereco', 'conteudo_improprio', 'golpe')
     OR coalesce(length(v_texto), 0) > 500 OR coalesce(length(v_contato), 0) > 254
     OR coalesce(btrim(_chave), '') = '' OR _slug IS NULL OR _slug !~ '^[a-z0-9-]{1,160}$' THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'denuncia_invalida';
  END IF;

  SELECT p.profile_id, p.shop_id INTO v_profile, v_shop
    FROM dz23_public_projection.barber_catalog_profiles p
   WHERE p.slug = _slug AND p.published
   ORDER BY p.profile_id LIMIT 1;
  IF v_profile IS NULL THEN
    SELECT s.id, s.id INTO v_profile, v_shop
      FROM public.shops s
     WHERE s.slug = _slug AND s.claim_status = 'claimed' AND s.marketplace_visible;
  END IF;
  IF v_profile IS NULL THEN
    RETURN v_resposta;
  END IF;

  -- só é repetida a que tem a mesma rede no dia, o mesmo motivo, o MESMO texto e o MESMO contato (duas pessoas
  -- dividem o IP da operadora ou do wi-fi do salão). Não há teto que recuse denúncia: volume é contido pelo
  -- captcha e pelo limite por IP no servidor
  PERFORM pg_advisory_xact_lock(hashtextextended('denuncia:' || v_profile::text, 0));
  IF EXISTS (SELECT 1 FROM private.denuncias_de_perfil d
              WHERE d.profile_id = v_profile AND d.chave = _chave AND d.motivo = _motivo AND d.situacao <> 'encerrada'
                AND d.texto IS NOT DISTINCT FROM v_texto
                AND (SELECT c.contato FROM private.denuncias_de_perfil_contatos c WHERE c.denuncia_id = d.id)
                    IS NOT DISTINCT FROM v_contato)
     THEN
    RETURN v_resposta;
  END IF;
  INSERT INTO private.denuncias_de_perfil (profile_id, shop_id, slug, motivo, texto, chave)
  VALUES (v_profile, v_shop, _slug, _motivo, v_texto, _chave)
  RETURNING id INTO v_id;
  IF v_contato IS NOT NULL THEN
    INSERT INTO private.denuncias_de_perfil_contatos (denuncia_id, contato) VALUES (v_id, v_contato);
  END IF;
  -- nada é descartado por volume (a fila agrupa por perfil); acima de 20 no dia a tela diz que já está em análise
  IF (SELECT count(*) FROM private.denuncias_de_perfil d
       WHERE d.profile_id = v_profile AND d.criada_em > now() - interval '1 day') > 20 THEN
    RETURN v_resposta || jsonb_build_object('em_analise', true);
  END IF;
  RETURN v_resposta;
END;
$$;

-- a página diz "não disponível no momento" em vez de "não existe"; não diz por quê
CREATE FUNCTION public.brizu_perfil_indisponivel(_slug text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM private.perfis_escondidos e
      JOIN dz23_public_projection.barber_catalog_profiles p ON p.profile_id = e.profile_id
        OR p.shop_id = e.shop_id
     WHERE p.slug = _slug)
  OR EXISTS (
    SELECT 1 FROM private.perfis_escondidos e
      JOIN public.shops s ON s.id = e.shop_id
     WHERE s.slug = _slug)
$$;

-- 3) a fila da plataforma ------------------------------------------------------
-- quem age é quem está logado, com o segundo fator: nenhum id de ator entra por parâmetro
CREATE FUNCTION private.brizu_exige_super_admin() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ator uuid := auth.uid();
BEGIN
  IF v_ator IS NULL OR (auth.jwt() ->> 'aal') IS DISTINCT FROM 'aal2'
     OR NOT coalesce(public.has_role(v_ator, 'super_admin'::public.app_role), false) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'so_super_admin';
  END IF;
  RETURN v_ator;
END;
$$;

-- quem pagou sinal e ainda vem: a tela mostra antes de confirmar que o perfil sai do ar
CREATE FUNCTION private.brizu_horarios_com_sinal(_shop_id uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT count(DISTINCT a.id)
    FROM public.appointments a
    JOIN public.customer_payments p ON p.appointment_id = a.id AND p.shop_id = a.shop_id
   WHERE a.shop_id = _shop_id AND a.starts_at > now() AND a.status IN ('pending', 'confirmed')
     AND p.status IN ('PAID', 'PARTIALLY_REFUNDED')
$$;

-- as denúncias de UM perfil, da mais antiga para a mais nova, 20 por vez, continuando do último item (cursor):
-- encerrar uma no meio da leitura não faz pular outra
CREATE FUNCTION private.brizu_denuncias_pagina(_profile uuid, _encerradas boolean, _depois_em timestamptz, _depois_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  WITH linhas AS (
    SELECT d.id, d.criada_em, row_number() OVER (ORDER BY d.criada_em, d.id) AS n
      FROM private.denuncias_de_perfil d
     WHERE d.profile_id = _profile AND (d.situacao = 'encerrada') = _encerradas
       AND (_depois_em IS NULL OR (d.criada_em, d.id) > (_depois_em, _depois_id))
     ORDER BY d.criada_em, d.id
     LIMIT 21)
  SELECT jsonb_build_object(
    'denuncias', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'id', d.id, 'motivo', d.motivo, 'texto', d.texto, 'contato', c.contato, 'situacao', d.situacao,
               -- aviso nos 30 dias antes, para a plataforma não perder o contato por esquecimento
               'contato_apaga_em', CASE WHEN c.apagar_apos <= now() + interval '30 days' THEN c.apagar_apos END,
               'desfecho', d.desfecho, 'criada_em', d.criada_em, 'encerrada_em', d.encerrada_em,
               'atos', coalesce((SELECT jsonb_agg(jsonb_build_object('ato', t.ato, 'texto', t.texto, 'feito_em', t.feito_em,
                                                                     'por', nullif(btrim(f.full_name), ''))
                                                  ORDER BY t.id)
                                   FROM private.denuncias_de_perfil_atos t
                                   LEFT JOIN public.profiles f ON f.id = t.ator_id
                                  WHERE t.denuncia_id = d.id), '[]'::jsonb))
             ORDER BY l.n)
        FROM linhas l
        JOIN private.denuncias_de_perfil d ON d.id = l.id
        LEFT JOIN private.denuncias_de_perfil_contatos c ON c.denuncia_id = d.id
       WHERE l.n <= 20), '[]'::jsonb),
    'proxima', (SELECT jsonb_build_object('em', l.criada_em, 'id', l.id) FROM linhas l
                 WHERE l.n = 20 AND EXISTS (SELECT 1 FROM linhas m WHERE m.n = 21)))
$$;

-- a fila agrupada por perfil, com a contagem: volume sobre um perfil ocupa um lugar só. Cursor pela data da
-- denúncia mais antiga (das encerradas, a mais antiga de todas do perfil): a chave não anda para trás, então um
-- perfil pode repetir, nunca ser pulado
CREATE FUNCTION public.brizu_denuncias_listar(_encerradas boolean DEFAULT false, _depois_em timestamptz DEFAULT NULL,
                                              _depois_perfil uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ator uuid;
  v_encerradas boolean := coalesce(_encerradas, false);
BEGIN
  v_ator := private.brizu_exige_super_admin();
  RETURN (
    WITH grupos AS (
      SELECT d.profile_id, count(*) AS total,
             CASE WHEN v_encerradas
                  THEN (SELECT min(o.criada_em) FROM private.denuncias_de_perfil o WHERE o.profile_id = d.profile_id)
                  ELSE min(d.criada_em) END AS chave_em
        FROM private.denuncias_de_perfil d
       WHERE (d.situacao = 'encerrada') = v_encerradas
       GROUP BY d.profile_id),
    pagina AS (
      SELECT g.*, row_number() OVER (ORDER BY g.chave_em, g.profile_id) AS n
        FROM grupos g
       WHERE _depois_em IS NULL OR (g.chave_em, g.profile_id) > (_depois_em, _depois_perfil)
       ORDER BY g.chave_em, g.profile_id
       LIMIT 51)
    SELECT jsonb_build_object(
      'perfis', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'profile_id', p.profile_id, 'total', p.total, 'slug', u.slug, 'shop_id', u.shop_id,
                 'estabelecimento', s.name,
                 'escondido', EXISTS (SELECT 1 FROM private.perfis_escondidos e
                                       WHERE e.profile_id = p.profile_id OR e.shop_id = u.shop_id),
                 'horarios_com_sinal', private.brizu_horarios_com_sinal(u.shop_id))
               || private.brizu_denuncias_pagina(p.profile_id, v_encerradas, NULL, NULL)
               ORDER BY p.n)
          FROM pagina p
          CROSS JOIN LATERAL (SELECT o.slug, o.shop_id FROM private.denuncias_de_perfil o
                               WHERE o.profile_id = p.profile_id ORDER BY o.criada_em DESC LIMIT 1) u
          LEFT JOIN public.shops s ON s.id = u.shop_id
         WHERE p.n <= 50), '[]'::jsonb),
      'proxima', (SELECT jsonb_build_object('em', p.chave_em, 'perfil', p.profile_id) FROM pagina p
                   WHERE p.n = 50 AND EXISTS (SELECT 1 FROM pagina q WHERE q.n = 51))));
END;
$$;

CREATE FUNCTION public.brizu_denuncias_do_perfil(_profile_id uuid, _encerradas boolean, _depois_em timestamptz,
                                                 _depois_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ator uuid;
BEGIN
  v_ator := private.brizu_exige_super_admin();
  RETURN private.brizu_denuncias_pagina(_profile_id, coalesce(_encerradas, false), _depois_em, _depois_id);
END;
$$;

-- o que está escondido agora, sem depender da denúncia (que sai no prazo dela)
CREATE FUNCTION public.brizu_perfis_escondidos(_depois_em timestamptz DEFAULT NULL, _depois_perfil uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ator uuid;
BEGIN
  v_ator := private.brizu_exige_super_admin();
  RETURN (
    WITH pagina AS (
      SELECT e.*, row_number() OVER (ORDER BY e.escondido_em, e.profile_id) AS n
        FROM private.perfis_escondidos e
       WHERE _depois_em IS NULL OR (e.escondido_em, e.profile_id) > (_depois_em, _depois_perfil)
       ORDER BY e.escondido_em, e.profile_id
       LIMIT 51)
    SELECT jsonb_build_object(
      'perfis', coalesce((
        SELECT jsonb_agg(jsonb_build_object(
                 'profile_id', p.profile_id, 'slug', p.slug, 'estabelecimento', s.name, 'motivo', p.motivo,
                 'o_que_corrigir', p.o_que_corrigir, 'bloqueia_agendamento', p.bloqueia_agendamento,
                 'desde', p.escondido_em, 'por', nullif(btrim(f.full_name), ''),
                 'horarios_com_sinal', private.brizu_horarios_com_sinal(p.shop_id))
               ORDER BY p.n)
          FROM pagina p
          LEFT JOIN public.shops s ON s.id = p.shop_id
          LEFT JOIN public.profiles f ON f.id = p.escondido_por
         WHERE p.n <= 50), '[]'::jsonb),
      'proxima', (SELECT jsonb_build_object('em', p.escondido_em, 'perfil', p.profile_id) FROM pagina p
                   WHERE p.n = 50 AND EXISTS (SELECT 1 FROM pagina q WHERE q.n = 51))));
END;
$$;

CREATE FUNCTION public.brizu_denuncia_agir(_denuncia_id uuid, _ato text, _texto text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ator uuid;
  d private.denuncias_de_perfil%ROWTYPE;
  v_texto text := nullif(btrim(_texto), '');
BEGIN
  v_ator := private.brizu_exige_super_admin();
  IF _ato IS NULL OR _ato NOT IN ('pedir_correcao', 'encerrar_procedente', 'encerrar_improcedente')
     OR coalesce(length(v_texto), 0) > 1000 OR (_ato = 'pedir_correcao' AND coalesce(length(v_texto), 0) < 10) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'ato_invalido';
  END IF;
  SELECT * INTO d FROM private.denuncias_de_perfil WHERE id = _denuncia_id FOR UPDATE;
  IF NOT FOUND OR d.situacao = 'encerrada' THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'denuncia_indisponivel');
  END IF;

  IF _ato = 'pedir_correcao' THEN
    UPDATE private.denuncias_de_perfil SET situacao = 'aguardando_correcao' WHERE id = d.id;
  ELSE
    UPDATE private.denuncias_de_perfil
       SET situacao = 'encerrada', encerrada_em = now(),
           desfecho = CASE _ato WHEN 'encerrar_procedente' THEN 'procedente' ELSE 'improcedente' END
     WHERE id = d.id;
    UPDATE private.denuncias_de_perfil_contatos SET apagar_apos = now() + interval '90 days' WHERE denuncia_id = d.id;
  END IF;
  INSERT INTO private.denuncias_de_perfil_atos (denuncia_id, ator_id, ato, texto) VALUES (d.id, v_ator, _ato, v_texto);
  INSERT INTO public.platform_audit_log (action, actor_id, metadata)
  VALUES ('denuncia.' || _ato, v_ator, jsonb_build_object('denuncia_id', d.id, 'shop_id', d.shop_id));
  RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE FUNCTION public.brizu_perfil_esconder(_denuncia_id uuid, _bloquear_agendamento boolean, _o_que_corrigir text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ator uuid;
  d private.denuncias_de_perfil%ROWTYPE;
  v_texto text := btrim(coalesce(_o_que_corrigir, ''));
BEGIN
  v_ator := private.brizu_exige_super_admin();
  IF _bloquear_agendamento IS NULL OR length(v_texto) NOT BETWEEN 10 AND 1000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'motivo_obrigatorio';
  END IF;
  SELECT * INTO d FROM private.denuncias_de_perfil WHERE id = _denuncia_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'denuncia_indisponivel');
  END IF;
  -- caso decidido não esconde: quem quiser esconder de novo parte de uma denúncia aberta
  IF d.situacao = 'encerrada' THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'denuncia_encerrada');
  END IF;
  INSERT INTO private.perfis_escondidos (profile_id, shop_id, denuncia_id, slug, bloqueia_agendamento, motivo,
                                         o_que_corrigir, escondido_por)
  VALUES (d.profile_id, d.shop_id, d.id, d.slug, _bloquear_agendamento, d.motivo, v_texto, v_ator)
  ON CONFLICT (profile_id) DO UPDATE
    SET bloqueia_agendamento = excluded.bloqueia_agendamento, o_que_corrigir = excluded.o_que_corrigir,
        denuncia_id = excluded.denuncia_id, motivo = excluded.motivo, escondido_por = excluded.escondido_por,
        shop_id = coalesce(excluded.shop_id, private.perfis_escondidos.shop_id);
  INSERT INTO private.denuncias_de_perfil_atos (denuncia_id, ator_id, ato, texto) VALUES (d.id, v_ator, 'esconder', v_texto);
  INSERT INTO public.platform_audit_log (action, actor_id, metadata)
  VALUES ('perfil.escondido', v_ator, jsonb_build_object('denuncia_id', d.id, 'shop_id', d.shop_id,
                                                           'bloqueia_agendamento', _bloquear_agendamento));
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- volta a mostrar pelo perfil: a denúncia que o escondeu pode já ter saído no prazo
CREATE FUNCTION public.brizu_perfil_mostrar(_profile_id uuid, _motivo text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ator uuid;
  v_shop uuid;
  v_denuncias uuid[];
  v_texto text := btrim(coalesce(_motivo, ''));
BEGIN
  v_ator := private.brizu_exige_super_admin();
  IF length(v_texto) NOT BETWEEN 10 AND 1000 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'motivo_obrigatorio';
  END IF;
  SELECT e.shop_id INTO v_shop FROM private.perfis_escondidos e WHERE e.profile_id = _profile_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'erro', 'ja_visivel');
  END IF;
  -- o site esconde pelo estabelecimento: voltar tira todas as marcas dele, senão a resposta mentiria
  WITH saiu AS (
    DELETE FROM private.perfis_escondidos WHERE profile_id = _profile_id OR shop_id = v_shop
    RETURNING denuncia_id)
  SELECT coalesce(array_agg(denuncia_id) FILTER (WHERE denuncia_id IS NOT NULL), ARRAY[]::uuid[])
    INTO v_denuncias FROM saiu;
  INSERT INTO private.denuncias_de_perfil_atos (denuncia_id, ator_id, ato, texto)
  SELECT DISTINCT x, v_ator, 'mostrar', v_texto FROM unnest(v_denuncias) x;
  INSERT INTO public.platform_audit_log (action, actor_id, metadata)
  VALUES ('perfil.mostrado', v_ator,
          jsonb_build_object('profile_id', _profile_id, 'shop_id', v_shop, 'motivo', v_texto));
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- pedido LGPD de quem denunciou: acha pelo contato; apaga o contato e o texto, a denúncia fica sem pessoa
CREATE FUNCTION public.lgpd_denuncias_do_contato(_contato text, _apagar boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  v_ator uuid;
  v_contato text := lower(btrim(coalesce(_contato, '')));
  v_achadas jsonb;
  v_ids uuid[];
BEGIN
  v_ator := private.brizu_exige_super_admin();
  IF v_contato = '' OR _apagar IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'contato_obrigatorio';
  END IF;
  SELECT coalesce(array_agg(d.id), ARRAY[]::uuid[]),
         coalesce(jsonb_agg(jsonb_build_object('perfil', d.slug, 'motivo', d.motivo, 'texto', d.texto,
                                               'criada_em', d.criada_em, 'situacao', d.situacao)
                            ORDER BY d.criada_em), '[]'::jsonb)
    INTO v_ids, v_achadas
    FROM private.denuncias_de_perfil d
    JOIN private.denuncias_de_perfil_contatos c ON c.denuncia_id = d.id
   WHERE lower(c.contato) = v_contato;
  IF _apagar AND cardinality(v_ids) > 0 THEN
    DELETE FROM private.denuncias_de_perfil_contatos WHERE denuncia_id = ANY (v_ids);
    UPDATE private.denuncias_de_perfil SET texto = NULL, chave = 'apagada:' || id::text WHERE id = ANY (v_ids);
    INSERT INTO public.platform_audit_log (action, actor_id, metadata)
    VALUES ('lgpd.denuncia.apagada', v_ator, jsonb_build_object('linhas', cardinality(v_ids)));
  END IF;
  RETURN v_achadas;
END;
$$;

-- 4) o que o estabelecimento lê ------------------------------------------------
CREATE FUNCTION public.brizu_aviso_do_perfil(_shop_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT jsonb_build_object(
    'escondido', (SELECT jsonb_build_object('motivo', e.motivo, 'o_que_corrigir', e.o_que_corrigir,
                                            'bloqueia_agendamento', e.bloqueia_agendamento, 'desde', e.escondido_em)
                    FROM private.perfis_escondidos e WHERE e.shop_id = _shop_id
                   ORDER BY e.escondido_em DESC LIMIT 1),
    -- só o que a plataforma escreveu; nada de quem denunciou, nem o dia em que denunciou
    'correcoes', coalesce((
      SELECT jsonb_agg(jsonb_build_object('motivo', d.motivo, 'o_que_corrigir', t.texto, 'pedido_em', t.feito_em) ORDER BY t.id)
        FROM private.denuncias_de_perfil d
        JOIN private.denuncias_de_perfil_atos t ON t.denuncia_id = d.id AND t.ato = 'pedir_correcao'
       WHERE d.shop_id = _shop_id AND d.situacao = 'aguardando_correcao'), '[]'::jsonb))
  WHERE auth.uid() IS NOT NULL AND public.is_shop_manager(_shop_id, auth.uid())
$$;

-- 5) a vitrine não mostra o escondido ------------------------------------------
CREATE OR REPLACE VIEW dz23_public_projection.barber_catalog_profiles_scoped WITH (security_barrier='true') AS
 SELECT profile.profile_id,
    profile.pre_registration_id,
    profile.shop_id,
    profile.slug,
    profile.name,
    profile.description,
    profile.address,
    profile.neighborhood,
    profile.city,
    profile.state,
    NULL::text AS phone,
    profile.services,
    profile.opening_hours,
    profile.image_path,
    profile.claim_state,
    profile.published,
    profile.booking_enabled,
    profile.seo_indexable,
    profile.source_kind,
    profile.updated_at,
    profile.latitude,
    profile.longitude,
    profile.professionals,
    profile.payment_methods,
    profile.amenities,
    profile.social_links,
    profile.instagram_url,
    profile.facebook_url,
    profile.tiktok_url,
    profile.website_url,
    profile.ramos,
    profile.cidade_busca,
    profile.bairro_busca
   FROM (dz23_public_projection.barber_catalog_profiles profile
     LEFT JOIN public.pre_registered_businesses preregistration ON ((preregistration.id = profile.pre_registration_id)))
  WHERE (((preregistration.id IS NULL) OR (preregistration.vertical = 'BARBER'::text)) AND ((profile.shop_id IS NULL) OR (EXISTS ( SELECT 1
           FROM public.shops public_shop
          WHERE ((public_shop.id = profile.shop_id) AND (public_shop.marketplace_visible = true) AND (public_shop.claim_status = 'claimed'::text))))) AND (NOT (EXISTS ( SELECT 1
           FROM private.perfis_escondidos escondido
          WHERE ((escondido.profile_id = profile.profile_id) OR (escondido.shop_id = profile.shop_id))))));

CREATE OR REPLACE VIEW dz23_public_projection.marketplace_shops WITH (security_barrier='true') AS
 SELECT id,
    slug,
    name,
    business_type,
    logo_url,
    cover_url,
    primary_color,
    NULL::jsonb AS branding,
    address,
    city,
    state,
    zip,
    latitude,
    longitude,
    NULL::text AS phone,
    NULL::text AS whatsapp_status,
    instagram_url,
    facebook_url,
    tiktok_url,
    website_url,
    public_domain,
    business_hours,
    marketplace_premium,
    NULL::timestamp with time zone AS created_at,
    updated_at,
    amenities,
    payment_methods,
    description,
    seo_indexable,
    ramos,
    public.brizu_slug_cidade(city) AS city_slug,
    booking_start_with_professional
   FROM (public.shops shop
     LEFT JOIN private.brizu_prontidao_loja pr ON ((pr.shop_id = shop.id)))
  WHERE ((shop.marketplace_visible = true) AND (shop.plan_status = 'active'::text) AND CASE WHEN (pr.reavaliar_em > now()) THEN pr.pronta ELSE public.dz23_shop_ready_for_booking(shop.id) END AND (NOT (EXISTS ( SELECT 1
           FROM private.perfis_escondidos escondido
          WHERE (escondido.shop_id = shop.id)))));

-- 6) agendamento novo pelo site -------------------------------------------------
SELECT pg_temp.trocar(
  'public.dz23_validate_public_booking(uuid,uuid,uuid,timestamptz,timestamptz)',
  $de$IF NOT FOUND OR NOT public.dz23_shop_ready_for_booking(_shop_id) THEN$de$,
  $para$IF NOT FOUND OR NOT public.dz23_shop_ready_for_booking(_shop_id)
     OR EXISTS (SELECT 1 FROM private.perfis_escondidos e WHERE e.shop_id = _shop_id AND e.bloqueia_agendamento) THEN$para$);

-- 7) guarda ------------------------------------------------------------------------
SELECT pg_temp.trocar(
  'private.brizu_descartar_vencidos(integer)',
  $de$('public.error_logs', 'created_at < pg_catalog.now() - interval ''90 days'''),$de$,
  $para$('public.error_logs', 'created_at < pg_catalog.now() - interval ''90 days'''),
      ('private.denuncias_de_perfil_contatos', 'apagar_apos < pg_catalog.now()'),
      ('private.denuncias_de_perfil', 'encerrada_em < pg_catalog.now() - interval ''12 months'''),$para$);

-- 8) quem executa ---------------------------------------------------------------
REVOKE ALL ON FUNCTION public.brizu_denunciar_perfil(text, text, text, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_denunciar_perfil(text, text, text, text, text) TO service_role;
REVOKE ALL ON FUNCTION public.brizu_perfil_indisponivel(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_perfil_indisponivel(text) TO anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_exige_super_admin() FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_horarios_com_sinal(uuid) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.brizu_denuncias_pagina(uuid, boolean, timestamptz, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.brizu_denuncias_listar(boolean, timestamptz, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_denuncias_listar(boolean, timestamptz, uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_denuncias_do_perfil(uuid, boolean, timestamptz, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_denuncias_do_perfil(uuid, boolean, timestamptz, uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_perfis_escondidos(timestamptz, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_perfis_escondidos(timestamptz, uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_denuncia_agir(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_denuncia_agir(uuid, text, text) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_perfil_esconder(uuid, boolean, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_perfil_esconder(uuid, boolean, text) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_perfil_mostrar(uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_perfil_mostrar(uuid, text) TO authenticated;
REVOKE ALL ON FUNCTION public.lgpd_denuncias_do_contato(text, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.lgpd_denuncias_do_contato(text, boolean) TO authenticated;
REVOKE ALL ON FUNCTION public.brizu_aviso_do_perfil(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_aviso_do_perfil(uuid) TO authenticated;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;

NOTIFY pgrst, 'reload schema';
