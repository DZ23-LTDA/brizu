-- Ficha do estabelecimento para o suporte (item 1.139, fatia 1; junta o 1.282).
--
-- Antes: para atender um estabelecimento, a plataforma abria cinco telas da plataforma inteira, e quem responde por ele não sabia quando
-- alguém do Brizu olhava os dados dele.
-- Agora:
--   * brizu_suporte_abrir: super_admin diz o motivo, e a abertura e a auditoria são gravadas juntas, ANTES da leitura. Vale 30 minutos,
--     para aquela pessoa e aquele estabelecimento; abrir de novo nesse tempo não cria outro registro;
--   * brizu_suporte_ficha: só lê com abertura válida, e confere o papel de novo. Situação, cobrança, limite, última atividade, envios que
--     falharam e pedidos sobre dados pessoais abertos: contagens e datas. Nada de cliente, conversa, saúde nem valor de venda; o texto do
--     erro também não sai, porque pode trazer dado de cliente. Bloco que falha volta em "falhou";
--   * brizu_fichas_da_conta e "Baixar meus dados": quem é responsável vê a data e o motivo. Quem abriu fica só na auditoria.
-- As três funções são do servidor (service_role). O segundo fator de quem abre é conferido lá: assertSuperAdmin.
-- Prova: tests/sql/ficha-do-suporte.sql. Rollback: docs/deploy/rollback/20261124003401-desfaz-ficha-do-suporte.sql.
BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE TABLE private.brizu_aberturas_da_ficha (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops (id) ON DELETE CASCADE,
  -- quem é da plataforma e abriu
  ator uuid NOT NULL,
  motivo text NOT NULL CHECK (motivo IN ('pedido_de_ajuda', 'cobranca', 'falha_de_envio', 'dados_pessoais', 'outro')),
  aberta_em timestamptz NOT NULL DEFAULT now(),
  vale_ate timestamptz NOT NULL DEFAULT now() + interval '30 minutes'
);
COMMENT ON TABLE private.brizu_aberturas_da_ficha IS
  'Cada vez que a equipe do Brizu abriu a ficha de um estabelecimento, e por quê. Sem uma abertura válida a ficha não é lida.';
CREATE INDEX brizu_aberturas_da_ficha_loja ON private.brizu_aberturas_da_ficha (shop_id, aberta_em DESC);
ALTER TABLE private.brizu_aberturas_da_ficha ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON private.brizu_aberturas_da_ficha FROM PUBLIC, anon, authenticated, service_role;

-- até quando vale a abertura dessa pessoa para esse estabelecimento; nulo = não há
CREATE FUNCTION private.brizu_suporte_vale_ate(_shop_id uuid, _ator uuid) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT max(a.vale_ate) FROM private.brizu_aberturas_da_ficha AS a
   WHERE a.shop_id = _shop_id AND a.ator = _ator AND a.vale_ate > pg_catalog.now()
$$;

CREATE FUNCTION private.brizu_suporte_exigir_papel(_ator uuid) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.user_roles AS r WHERE r.user_id = _ator AND r.role = 'super_admin') THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
END;
$$;

CREATE FUNCTION public.brizu_suporte_abrir(_shop_id uuid, _ator uuid, _motivo text, _ip text, _navegador text)
RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_vale_ate timestamptz;
BEGIN
  PERFORM private.brizu_suporte_exigir_papel(_ator);
  IF _motivo IS NULL OR _motivo NOT IN ('pedido_de_ajuda', 'cobranca', 'falha_de_envio', 'dados_pessoais', 'outro') THEN
    RAISE EXCEPTION 'motivo invalido' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.shops AS s WHERE s.id = _shop_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'estabelecimento nao encontrado' USING ERRCODE = 'P0002';
  END IF;
  -- dois cliques ao mesmo tempo: um registro só
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('suporte-abrir:' || _shop_id::text || ':' || _ator::text, 0));
  v_vale_ate := private.brizu_suporte_vale_ate(_shop_id, _ator);
  IF v_vale_ate IS NOT NULL THEN
    RETURN v_vale_ate;
  END IF;
  INSERT INTO private.brizu_aberturas_da_ficha (shop_id, ator, motivo) VALUES (_shop_id, _ator, _motivo) RETURNING vale_ate INTO v_vale_ate;
  INSERT INTO public.platform_audit_log (action, actor_id, target_shop_id, metadata, ip_address, user_agent)
  VALUES ('shop.support_open', _ator, _shop_id, pg_catalog.jsonb_build_object('motivo', _motivo), _ip, _navegador);
  RETURN v_vale_ate;
END;
$$;

CREATE FUNCTION public.brizu_suporte_ficha(_shop_id uuid, _ator uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_vale_ate timestamptz;
  v_desde constant timestamptz := pg_catalog.now() - interval '7 days';
  v_ficha jsonb;
  v_bloco jsonb;
  v_falhou text[] := '{}';
BEGIN
  PERFORM private.brizu_suporte_exigir_papel(_ator);
  v_vale_ate := private.brizu_suporte_vale_ate(_shop_id, _ator);
  IF v_vale_ate IS NULL THEN
    RAISE EXCEPTION 'SUPORTE_SEM_ABERTURA' USING ERRCODE = '42501';
  END IF;

  SELECT pg_catalog.jsonb_build_object(
           'nome', s.name, 'criado_em', s.created_at, 'suspenso_em', s.suspensa_em, 'oculto_em', s.oculta_em,
           'motivo_da_suspensao', f.motivo_da_suspensao, 'motivo_da_ocultacao', f.motivo_da_ocultacao)
    INTO v_ficha
    FROM public.shops AS s
    LEFT JOIN private.brizu_fora_do_ar AS f ON f.shop_id = s.id
   WHERE s.id = _shop_id;
  v_ficha := pg_catalog.jsonb_build_object(
    'segundos_restantes', pg_catalog.floor(extract(epoch FROM v_vale_ate - pg_catalog.now())), 'estabelecimento', v_ficha);

  BEGIN
    SELECT pg_catalog.jsonb_build_object('nome', p.full_name, 'email', u.email)
      INTO v_bloco
      FROM public.shops AS s
      JOIN auth.users AS u ON u.id = s.owner_id
      LEFT JOIN public.profiles AS p ON p.id = u.id
     WHERE s.id = _shop_id;
    -- sem conta responsável: o bloco vem nulo
    v_ficha := v_ficha || pg_catalog.jsonb_build_object('responsavel', v_bloco);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'suporte: responsavel falhou (%)', SQLSTATE;
    v_falhou := v_falhou || 'responsavel'::text;
  END;

  BEGIN
    SELECT pg_catalog.jsonb_build_object(
             'plano', p.tier, 'acesso', p.access, 'situacao', s.plan_status, 'pago_ate', s.plan_expires_at,
             'em_teste', p.in_trial, 'teste_ate', p.trial_ends_at,
             'concessao', (
               SELECT pg_catalog.jsonb_build_object('acao', o.action, 'ate', o.expires_at)
                 FROM public.subscription_overrides AS o
                WHERE o.shop_id = s.id AND o.active AND (o.expires_at IS NULL OR o.expires_at > pg_catalog.now())
                ORDER BY o.action IN ('cancel', 'block') DESC, o.granted_at DESC
                LIMIT 1),
             'recebimentos', EXISTS (
               SELECT 1 FROM public.tenant_payment_accounts AS c
                WHERE c.shop_id = s.id AND c.stripe_status = 'ACTIVE'))
      INTO v_bloco
      FROM public.shops AS s
      CROSS JOIN LATERAL private.brizu_plano_acesso(s.id) AS p
     WHERE s.id = _shop_id;
    v_ficha := v_ficha || pg_catalog.jsonb_build_object('cobranca', v_bloco);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'suporte: cobranca falhou (%)', SQLSTATE;
    v_falhou := v_falhou || 'cobranca'::text;
  END;

  BEGIN
    v_bloco := pg_catalog.jsonb_build_object(
      'profissionais_ativos', (SELECT count(*) FROM public.professionals AS p WHERE p.shop_id = _shop_id AND p.active),
      'limite', private.brizu_teto_de_profissionais(_shop_id));
    v_ficha := v_ficha || pg_catalog.jsonb_build_object('uso', v_bloco);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'suporte: uso falhou (%)', SQLSTATE;
    v_falhou := v_falhou || 'uso'::text;
  END;

  BEGIN
    v_bloco := pg_catalog.jsonb_build_object(
      'ultimo_acesso', (
        SELECT max(u.last_sign_in_at)
          FROM auth.users AS u
         WHERE u.id IN (SELECT s.owner_id FROM public.shops AS s WHERE s.id = _shop_id
                        UNION ALL
                        SELECT m.user_id FROM public.shop_members AS m WHERE m.shop_id = _shop_id AND m.role = 'owner')),
      'ultimo_agendamento', (SELECT max(a.created_at) FROM public.appointments AS a WHERE a.shop_id = _shop_id));
    v_ficha := v_ficha || pg_catalog.jsonb_build_object('atividade', v_bloco);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'suporte: atividade falhou (%)', SQLSTATE;
    v_falhou := v_falhou || 'atividade'::text;
  END;

  -- só o que desistiu de vez; o que ainda vai tentar de novo não é falha
  BEGIN
    SELECT pg_catalog.jsonb_build_object(
             'whatsapp', (
               SELECT pg_catalog.jsonb_build_object('situacao', i.status, 'em', i.updated_at)
                 FROM public.evolution_instances AS i
                WHERE i.shop_id = _shop_id AND i.status <> 'deleted' ORDER BY i.updated_at DESC LIMIT 1),
             'falhas', coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object('canal', t.canal, 'tipo', t.tipo, 'quantas', t.quantas, 'ultima', t.ultima)
               ORDER BY t.ultima DESC), '[]'::jsonb))
      INTO v_bloco
      FROM (
        SELECT f.canal, f.tipo, count(*) AS quantas, max(f.quando) AS ultima
          FROM (
            SELECT 'whatsapp', 'mensagem', w.updated_at
              FROM public.whatsapp_delivery_outbox AS w
             WHERE w.shop_id = _shop_id AND w.status = 'dead' AND w.updated_at >= v_desde
            UNION ALL
            SELECT CASE WHEN e.event_type::text LIKE 'GOOGLE%' THEN 'google_agenda'
                        WHEN e.event_type::text LIKE 'WHATSAPP%' THEN 'whatsapp'
                        ELSE 'avisos' END, e.event_type::text, e.created_at
              FROM public.outbox_events AS e
             WHERE e.tenant_id = _shop_id AND e.status = 'DEAD_LETTER' AND e.created_at >= v_desde
            UNION ALL
            SELECT 'email', 'comprovante', c.created_at
              FROM private.brizu_comprovantes_por_email AS c
              JOIN public.customer_payments AS cp ON cp.id = c.payment_id
             WHERE cp.shop_id = _shop_id AND c.estado = 'desistido' AND c.created_at >= v_desde
          ) AS f (canal, tipo, quando)
         GROUP BY f.canal, f.tipo
      ) AS t;
    v_ficha := v_ficha || pg_catalog.jsonb_build_object('envios', v_bloco);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'suporte: envios falhou (%)', SQLSTATE;
    v_falhou := v_falhou || 'envios'::text;
  END;

  BEGIN
    SELECT pg_catalog.jsonb_build_object('abertos', count(*), 'prazo', min(l.prazo_em))
      INTO v_bloco
      FROM public.lgpd_pedidos_titular AS l
     WHERE l.shop_id = _shop_id AND l.status = 'aberto';
    v_ficha := v_ficha || pg_catalog.jsonb_build_object('lgpd', v_bloco);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'suporte: lgpd falhou (%)', SQLSTATE;
    v_falhou := v_falhou || 'lgpd'::text;
  END;

  RETURN v_ficha || pg_catalog.jsonb_build_object('falhou', pg_catalog.to_jsonb(v_falhou));
END;
$$;

-- o que a pessoa vê: a ficha de estabelecimento de que ela é responsável. Quem abriu não sai daqui
CREATE FUNCTION private.brizu_fichas_abertas(_quem uuid)
RETURNS TABLE (loja text, motivo text, aberta_em timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT s.name,
         CASE a.motivo WHEN 'pedido_de_ajuda' THEN 'Pedido de ajuda' WHEN 'cobranca' THEN 'Problema de cobrança'
                       WHEN 'falha_de_envio' THEN 'Falha de envio' WHEN 'dados_pessoais' THEN 'Pedido sobre dados pessoais'
                       ELSE 'Outro' END,
         a.aberta_em
    FROM private.brizu_aberturas_da_ficha AS a
    JOIN public.shops AS s ON s.id = a.shop_id
   WHERE s.owner_id = _quem
      OR EXISTS (SELECT 1 FROM public.shop_members AS m WHERE m.shop_id = s.id AND m.user_id = _quem AND m.role = 'owner')
$$;

CREATE FUNCTION public.brizu_fichas_da_conta(_quem uuid)
RETURNS TABLE (loja text, motivo text, aberta_em timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT f.loja, f.motivo, f.aberta_em FROM private.brizu_fichas_abertas(_quem) AS f ORDER BY f.aberta_em DESC LIMIT 50
$$;

CREATE FUNCTION private.brizu_exportar_fichas_abertas(_user_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object('fichas_abertas_pelo_suporte', coalesce(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object('estabelecimento', f.loja, 'motivo', f.motivo, 'aberta_em', f.aberta_em)
           ORDER BY f.aberta_em), '[]'::jsonb))
    FROM private.brizu_fichas_abertas(_user_id) AS f
$$;

-- só a troca do trecho, na definição em vigor
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3401: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;
SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
  '/* [encaixe:secao] */',
  'v_oito := v_oito || private.brizu_exportar_fichas_abertas(_user_id);
  /* [encaixe:secao] */');
SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
  '/* [encaixe:explicacao] */',
  ', ''fichas_abertas_pelo_suporte'', ''Quando a equipe do Brizu abriu a ficha do seu estabelecimento para atender você, e por quê.''
        /* [encaixe:explicacao] */');
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

REVOKE ALL ON FUNCTION
  private.brizu_suporte_vale_ate(uuid, uuid), private.brizu_suporte_exigir_papel(uuid), private.brizu_fichas_abertas(uuid),
  private.brizu_exportar_fichas_abertas(uuid), public.brizu_suporte_abrir(uuid, uuid, text, text, text),
  public.brizu_suporte_ficha(uuid, uuid), public.brizu_fichas_da_conta(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.brizu_suporte_abrir(uuid, uuid, text, text, text), public.brizu_suporte_ficha(uuid, uuid), public.brizu_fichas_da_conta(uuid)
  TO service_role;

DO $prova$
DECLARE
  v_papel text; v_funcao text;
BEGIN
  FOREACH v_papel IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH v_funcao IN ARRAY ARRAY['public.brizu_suporte_abrir(uuid,uuid,text,text,text)', 'public.brizu_suporte_ficha(uuid,uuid)',
                                    'public.brizu_fichas_da_conta(uuid)'] LOOP
      IF has_function_privilege(v_papel, v_funcao, 'EXECUTE') THEN RAISE EXCEPTION '3401: % chama %', v_papel, v_funcao; END IF;
    END LOOP;
  END LOOP;
END
$prova$;

NOTIFY pgrst, 'reload schema';
COMMIT;
