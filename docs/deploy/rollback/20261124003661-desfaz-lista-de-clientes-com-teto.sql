-- Rollback da 20261124003661 (lista de clientes com teto).
-- Devolve a leitura direta de contato a authenticated (volta ao estado da 3582: só os 3 da Stripe/arquivador
-- escondidos), a view client_intelligence com phone, brizu_salvar_ficha como SECURITY INVOKER, e tira as funções
-- de contato e o registro de volume. O app novo chama as funções que somem aqui: só volte com o app antigo (ou
-- antes de subir o app novo). Nenhum dado de cliente muda; o registro de leitura some com a tabela.
-- Regere a ACL do corte (scripts/cutover/gerar-reconciliar-acl-funcoes.sql) ou reverta o commit junto.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- 0) GUARDA DE DEPENDÊNCIA: a 20261124003662 pôs brizu_clientes_que_sumiram sob o teto
--    (PERFORM private.brizu_exige_contato). Este rollback apaga private.brizu_exige_contato (passo 5);
--    se a 3662 ainda estiver aplicada, clientes_que_sumiram passaria a chamar uma função inexistente.
--    Reverta a 20261124003662 ANTES desta. (A reversão em ordem reversa já faz isso; a guarda pega o uso fora de ordem.)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND p.proname = 'brizu_clientes_que_sumiram'
       AND p.prosrc ~ 'brizu_exige_contato'
  ) THEN
    RAISE EXCEPTION 'A 20261124003662 ainda está aplicada: brizu_clientes_que_sumiram usa private.brizu_exige_contato, que este rollback apaga. Reverta a 20261124003662 antes de reverter a 20261124003661.'
      USING ERRCODE = 'P0001';
  END IF;
END $$;

-- 1) tira as funções de contato (dependem das funções/tabelas privadas e da view)
DROP FUNCTION IF EXISTS public.brizu_contatos_das_fichas(uuid, uuid[]);
DROP FUNCTION IF EXISTS public.brizu_lista_de_clientes(uuid, text, text, jsonb, integer);
DROP FUNCTION IF EXISTS public.brizu_meu_contato();
DROP FUNCTION IF EXISTS public.brizu_contas_de_fidelidade(uuid, text, integer);
DROP FUNCTION IF EXISTS public.brizu_ficha_por_telefone(uuid, text);

-- 2) brizu_salvar_ficha volta a SECURITY INVOKER (corpo idêntico ao da 20261124003143)
CREATE OR REPLACE FUNCTION public.brizu_salvar_ficha(
  _ficha_id uuid,
  _versao timestamptz,
  _nome text,
  _email text DEFAULT NULL,
  _aniversario date DEFAULT NULL,
  _observacao text DEFAULT NULL
) RETURNS text
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_loja uuid;
  v_observacao text := btrim(coalesce(_observacao, ''));
BEGIN
  -- o cliente também enxerga a própria ficha: aqui só a equipe da loja
  SELECT c.shop_id INTO v_loja FROM public.clients AS c
   WHERE c.id = _ficha_id AND public.is_shop_staff(c.shop_id, auth.uid());
  IF v_loja IS NULL THEN
    RETURN 'sem_permissao';
  END IF;
  -- em ficha com conta o e-mail é do titular: o que veio da tela é ignorado
  UPDATE public.clients AS c
     SET name = _nome,
         birthday = _aniversario,
         email = CASE WHEN c.auth_user_id IS NOT NULL OR c.user_id IS NOT NULL THEN c.email
                      ELSE nullif(lower(btrim(coalesce(_email, ''))), '') END
   WHERE c.id = _ficha_id AND c.updated_at = _versao;
  IF NOT FOUND THEN
    RETURN 'mudou';
  END IF;
  IF v_observacao = '' THEN
    DELETE FROM public.brizu_observacoes_da_ficha WHERE client_id = _ficha_id;
  ELSE
    INSERT INTO public.brizu_observacoes_da_ficha (client_id, shop_id, texto)
    VALUES (_ficha_id, v_loja, v_observacao)
    ON CONFLICT (client_id) DO UPDATE SET texto = EXCLUDED.texto;
  END IF;
  RETURN 'ok';
END;
$$;

-- 3) a view volta a expor phone (recria, pois a coluna volta ao meio; devolve os GRANTs)
DROP VIEW IF EXISTS public.client_intelligence;
CREATE VIEW public.client_intelligence WITH (security_invoker='on') AS
 SELECT c.id AS client_id,
    c.shop_id,
    c.name,
    c.phone,
    c.reliability_score,
    COALESCE(sum(a.price) FILTER (WHERE (a.status = 'completed'::public.appointment_status)), (0)::numeric) AS ltv,
    COALESCE(avg(a.price) FILTER (WHERE (a.status = 'completed'::public.appointment_status)), (0)::numeric) AS ticket_medio,
    (count(*) FILTER (WHERE (a.status = 'completed'::public.appointment_status)))::integer AS visits,
    max(a.starts_at) FILTER (WHERE (a.status = 'completed'::public.appointment_status)) AS last_visit,
        CASE
            WHEN ((COALESCE(sum(a.price) FILTER (WHERE (a.status = 'completed'::public.appointment_status)), (0)::numeric) >= (1000)::numeric) AND (max(a.starts_at) FILTER (WHERE (a.status = 'completed'::public.appointment_status)) > (now() - '60 days'::interval))) THEN 'vip'::text
            WHEN ((count(*) FILTER (WHERE (a.status = 'completed'::public.appointment_status)) >= 5) AND (max(a.starts_at) FILTER (WHERE (a.status = 'completed'::public.appointment_status)) > (now() - '45 days'::interval))) THEN 'frequente'::text
            WHEN ((count(*) FILTER (WHERE (a.status = 'completed'::public.appointment_status)) <= 1) AND (c.created_at > (now() - '30 days'::interval))) THEN 'novo'::text
            WHEN (COALESCE(c.reliability_score, 100) < 60) THEN 'em_risco'::text
            WHEN (max(a.starts_at) FILTER (WHERE (a.status = 'completed'::public.appointment_status)) < (now() - '60 days'::interval)) THEN 'dormente'::text
            ELSE 'ativo'::text
        END AS segment
   FROM (public.clients c
     LEFT JOIN public.appointments a ON ((a.client_id = c.id)))
  GROUP BY c.id;
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.client_intelligence TO service_role;
GRANT SELECT ON TABLE public.client_intelligence TO authenticated;

-- 4) devolve a leitura por coluna ao estado da 3582 (só os 3 escondidos) e restaura os comentários de antes
REVOKE SELECT ON public.clients FROM PUBLIC, anon, authenticated;
DO $$
DECLARE v_colunas text;
BEGIN
  SELECT string_agg(format('%I', a.attname), ', ' ORDER BY a.attnum)
    INTO v_colunas
    FROM pg_catalog.pg_attribute a
   WHERE a.attrelid = 'public.clients'::regclass
     AND a.attnum > 0
     AND NOT a.attisdropped
     AND a.attname NOT IN ('stripe_customer_id', 'default_payment_method_id', 'archived_by');
  EXECUTE format('GRANT SELECT (%s) ON public.clients TO authenticated', v_colunas);
END $$;

COMMENT ON COLUMN public.clients.phone IS NULL;
COMMENT ON COLUMN public.clients.email IS NULL;
COMMENT ON COLUMN public.clients.birthday IS
  'Aniversário. Ano 1904 = ano NÃO informado: nenhuma tela, exportação ou cálculo usa esse ano (src/lib/clientes/ficha-do-cliente.ts).';
COMMENT ON COLUMN public.clients.telefone_em_conciliacao IS
  'Brizu F23: ficha com o mesmo telefone (forma canônica) de outra ficha da loja, '
  'deixada de fora do único até a conciliação. Só o servidor grava.';
COMMENT ON COLUMN public.clients.email_informado_pelo_cliente IS
  'O próprio cliente informou este e-mail (agendamento público). Só assim ele serve para ligar a ficha a uma conta, e ainda com a posse provada. Falso = digitado pela equipe ou origem desconhecida.';

-- 4b) brizu_exportar_clientes volta ao corpo da 20261124003433 (sem o PERFORM private.brizu_exige_contato),
--     ANTES de dropar brizu_exige_contato abaixo, senão o exportar ficaria chamando uma função que não existe mais.
CREATE OR REPLACE FUNCTION public.brizu_exportar_clientes(_shop_id uuid, _so_ativos boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_quem constant uuid := auth.uid();
  v_quantos integer;
  v_lista jsonb;
BEGIN
  IF v_quem IS NULL OR public.brizu_dona_da_loja(_shop_id, v_quem) IS NOT TRUE THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  IF NOT private.brizu_login_recente() THEN
    RAISE EXCEPTION 'LOGIN_RECENTE_NECESSARIO' USING ERRCODE = 'P0001';
  END IF;
  -- resgate de conta (20261124003445)
  IF private.brizu_loja_travada_por_resgate(_shop_id) IS NOT NULL THEN
    RAISE EXCEPTION 'resgate_em_andamento' USING ERRCODE = '42501', DETAIL = private.brizu_loja_travada_por_resgate(_shop_id)::text;
  END IF;
  IF _so_ativos IS NULL THEN
    RAISE EXCEPTION 'invalid filter' USING ERRCODE = '22023';
  END IF;

  -- dois pedidos juntos da mesma pessoa: o segundo espera e já conta o registro do primeiro
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('exportar-clientes:' || _shop_id::text || ':' || v_quem::text, 0));
  IF (SELECT pg_catalog.count(*)
        FROM public.audit_logs a
       WHERE a.shop_id = _shop_id
         AND a.actor_id = v_quem
         AND a.action = 'clientes.exportados'
         AND a.created_at > pg_catalog.clock_timestamp() - interval '1 hour') >= 5 THEN
    RAISE EXCEPTION 'LIMITE_DE_EXPORTACOES' USING ERRCODE = 'P0001';
  END IF;

  -- a posse vai de novo na leitura: ela pode ter mudado durante a espera
  SELECT pg_catalog.count(*)::integer,
         pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'nome', c.name,
           'telefone', c.phone,
           'email', c.email,
           'aniversario', c.birthday,
           'cliente_desde', c.created_at,
           -- sem conta ligada não há aceite que valha: poupa a conta na maioria das fichas
           'aceita_ofertas', c.auth_user_id IS NOT NULL
             AND private.dz23_has_active_marketing_consent(c.shop_id, c.id, pg_catalog.clock_timestamp())
         ) ORDER BY pg_catalog.lower(c.name), c.id)
    INTO v_quantos, v_lista
    FROM public.clients c
   WHERE c.shop_id = _shop_id
     AND c.anonimizada_em IS NULL
     AND (NOT _so_ativos OR c.archived_at IS NULL)
     AND (SELECT public.brizu_dona_da_loja(_shop_id, v_quem));

  -- sem cliente não há arquivo, e não há o que registrar; quem perdeu a posse durante a espera ouve a recusa, não "vazio"
  IF v_quantos = 0 THEN
    IF public.brizu_dona_da_loja(_shop_id, v_quem) IS NOT TRUE THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
    END IF;
    RETURN pg_catalog.jsonb_build_object('quantidade', 0, 'clientes', '[]'::jsonb);
  END IF;

  INSERT INTO public.audit_logs (shop_id, actor_id, action, entity_type, metadata, created_at)
  VALUES (_shop_id, v_quem, 'clientes.exportados', 'clients',
          pg_catalog.jsonb_build_object('filtro', CASE WHEN _so_ativos THEN 'ativos' ELSE 'todos' END,
                                        'quantidade', v_quantos),
          pg_catalog.clock_timestamp());

  -- a dona recebe quem, quando e quantos, também quando a saída foi pela conta dela: pode não ter sido ela
  INSERT INTO private.brizu_avisos_por_email (user_id, tipo, dados)
  SELECT s.owner_id, 'clientes.exportados',
         pg_catalog.jsonb_build_object(
           'estabelecimento', s.name, 'fuso', s.timezone, 'quando', pg_catalog.clock_timestamp(), 'quantidade', v_quantos,
           'com_arquivados', NOT _so_ativos, 'pela_dona', s.owner_id = v_quem,
           'quem', (SELECT p.full_name FROM public.profiles p WHERE p.id = v_quem))
    FROM public.shops s
   WHERE s.id = _shop_id AND s.owner_id IS NOT NULL;
  RETURN pg_catalog.jsonb_build_object('quantidade', v_quantos, 'clientes', v_lista);
END;
$function$;

-- 5) tira as funções e as tabelas do registro de volume (funções SQL dependem das tabelas: funções primeiro)
DROP FUNCTION IF EXISTS private.brizu_exige_contato(uuid, integer);
DROP FUNCTION IF EXISTS private.brizu_somar_contato(uuid, integer, boolean);
DROP FUNCTION IF EXISTS private.brizu_total_de_contato(uuid);
DROP FUNCTION IF EXISTS private.brizu_tetos_de_contato();
DROP FUNCTION IF EXISTS private.brizu_sem_acento(text);
DROP TABLE IF EXISTS private.brizu_leitura_de_contato;
DROP TABLE IF EXISTS private.brizu_config_leitura_contato;

COMMIT;

NOTIFY pgrst, 'reload schema';
