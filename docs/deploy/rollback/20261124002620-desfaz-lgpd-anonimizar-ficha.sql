-- Rollback da 20261124002620 (LGPD fase 2, F3: a loja anonimiza a ficha; a
-- exclusão da conta abre pedidos nas lojas).
-- A anonimização já feita é IRREVERSÍVEL: este script desfaz as funções, os
-- gatilhos e as colunas, não os dados apagados.
--  * Com ficha anonimizada no banco, o script RECUSA, a menos que a sessão
--    confirme: SET brizu.rollback_2620_fichas_anonimizadas = 'sim';
--    nesse caso a coluna clients.anonimizada_em FICA (é o único registro, na
--    ficha, de que ela foi anonimizada; o telefone vazio só é aceito por ela).
--  * Com arquivos ainda na fila (private.lgpd_arquivos_a_apagar), RECUSA, a
--    menos que: SET brizu.rollback_2620_fila_exportada = 'sim'; exporte a
--    fila antes e apague os arquivos à mão, ou eles ficam no Storage.
--  * Com pedido de origem conta_excluida, RECUSA, a menos que:
--    SET brizu.rollback_2620_pedidos_conta_excluida = 'sim'; sem a coluna
--    origem, eles viram pedidos comuns (sem titular).
-- Voltar o app JUNTO = reverter o commit da F3 inteiro. Rodar ANTES do
-- rollback da 20261124002610. Devolve o telefone canônico ao corpo da
-- 20261124002390 e o gatilho de encerramento e as duas listas ao da
-- 20261124002610, byte a byte.
BEGIN;
SET TRANSACTION ISOLATION LEVEL READ COMMITTED;
SET LOCAL lock_timeout = '10s';
SET LOCAL row_security = off;
DO $guarda$
DECLARE v_anon boolean := false; v_fila boolean := false; v_conta boolean := false;
BEGIN
  -- travas antes das conferências, até o COMMIT: nada novo entra no meio
  LOCK TABLE public.clients IN SHARE ROW EXCLUSIVE MODE;
  IF to_regclass('public.lgpd_pedidos_titular') IS NOT NULL THEN
    EXECUTE 'LOCK TABLE public.lgpd_pedidos_titular IN ACCESS EXCLUSIVE MODE';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.clients'::regclass
              AND attname = 'anonimizada_em' AND NOT attisdropped) THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.clients WHERE anonimizada_em IS NOT NULL)' INTO v_anon;
  END IF;
  IF to_regclass('private.lgpd_arquivos_a_apagar') IS NOT NULL THEN
    EXECUTE 'LOCK TABLE private.lgpd_arquivos_a_apagar IN ACCESS EXCLUSIVE MODE';
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM private.lgpd_arquivos_a_apagar)' INTO v_fila;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.lgpd_pedidos_titular')
              AND attname = 'origem' AND NOT attisdropped) THEN
    EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.lgpd_pedidos_titular WHERE origem = ''conta_excluida'')' INTO v_conta;
  END IF;
  IF v_anon AND current_setting('brizu.rollback_2620_fichas_anonimizadas', true) IS DISTINCT FROM 'sim' THEN
    RAISE EXCEPTION 'rollback da 2620: há fichas anonimizadas; confirme com SET brizu.rollback_2620_fichas_anonimizadas = ''sim'' (a coluna anonimizada_em fica)';
  END IF;
  IF v_fila AND current_setting('brizu.rollback_2620_fila_exportada', true) IS DISTINCT FROM 'sim' THEN
    RAISE EXCEPTION 'rollback da 2620: há arquivos na fila a apagar; exporte a fila e confirme com SET brizu.rollback_2620_fila_exportada = ''sim''';
  END IF;
  IF v_conta AND current_setting('brizu.rollback_2620_pedidos_conta_excluida', true) IS DISTINCT FROM 'sim' THEN
    RAISE EXCEPTION 'rollback da 2620: há pedidos de conta excluída; confirme com SET brizu.rollback_2620_pedidos_conta_excluida = ''sim''';
  END IF;
  -- sem ficha anonimizada, a coluna sai; com ela (confirmado), fica
  IF NOT v_anon THEN
    EXECUTE 'ALTER TABLE public.clients DROP COLUMN IF EXISTS anonimizada_em';
  END IF;
END $guarda$;

DO $cron$
BEGIN
  IF to_regclass('cron.job') IS NOT NULL
     AND EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'brizu-lgpd-arquivos') THEN
    PERFORM cron.unschedule('brizu-lgpd-arquivos');
  END IF;
END $cron$;
DROP FUNCTION IF EXISTS public.brizu_agendar_lgpd_arquivos();
DROP TRIGGER IF EXISTS brizu_lgpd_pedidos_ao_excluir_conta ON auth.users;
DROP FUNCTION IF EXISTS private.lgpd_pedidos_ao_excluir_conta();
DROP TRIGGER IF EXISTS a000_lgpd_ficha_anonimizada ON public.clients;
DROP FUNCTION IF EXISTS private.lgpd_ficha_anonimizada_so_servidor();
DROP FUNCTION IF EXISTS public.lgpd_anonimizar_ficha(uuid, uuid);
DROP FUNCTION IF EXISTS public.lgpd_arquivos_a_apagar(integer);
DROP FUNCTION IF EXISTS public.lgpd_arquivos_apagados(bigint[]);
DROP FUNCTION IF EXISTS private.lgpd_decisao_por_tabela();
DROP TABLE IF EXISTS private.lgpd_arquivos_a_apagar;

DO $colunas$
BEGIN
  IF to_regclass('public.lgpd_pedidos_titular') IS NOT NULL THEN
    ALTER TABLE public.lgpd_pedidos_titular DROP CONSTRAINT IF EXISTS lgpd_pedidos_titular_aberto_tem_titular;
    ALTER TABLE public.lgpd_pedidos_titular DROP CONSTRAINT IF EXISTS lgpd_pedidos_titular_origem_check;
    ALTER TABLE public.lgpd_pedidos_titular DROP COLUMN IF EXISTS origem;
  END IF;
END $colunas$;

-- o telefone canônico como na 20261124002390
CREATE OR REPLACE FUNCTION private.brizu_ficha_fone_canonico()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  -- "o mesmo número" = o mesmo texto, ou os dois lados números válidos do
  -- Brasil com a mesma forma canônica. Estrangeiro "+7 991…" e brasileiro
  -- "79911…" têm os mesmos dígitos e NÃO são o mesmo número: trocar um pelo
  -- outro passa pela validação abaixo (achado MÉDIO do Codex, rodada 3)
  IF TG_OP = 'UPDATE'
     AND (NEW.phone IS NOT DISTINCT FROM OLD.phone
          OR (private.brizu_fone_nacional_valido(NEW.phone)
              AND private.brizu_fone_nacional_valido(OLD.phone)
              AND private.brizu_cadastro_fone_nacional(NEW.phone)
                  = private.brizu_cadastro_fone_nacional(OLD.phone))) THEN
    NEW.phone := OLD.phone;
    RETURN NEW;
  END IF;
  IF NOT private.brizu_fone_nacional_valido(NEW.phone) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'telefone_invalido',
      HINT = 'Use um telefone do Brasil com DDD';
  END IF;
  NEW.phone := private.brizu_cadastro_fone_nacional(NEW.phone);
  IF TG_OP = 'UPDATE' THEN
    NEW.telefone_em_conciliacao := false;
  END IF;
  RETURN NEW;
END;
$$;

-- o gatilho de encerramento e as listas como na 20261124002610
CREATE OR REPLACE FUNCTION private.lgpd_encerra_pedidos_da_ficha()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  -- caminhos separados: no DELETE só OLD existe, no UPDATE só NEW interessa
  IF TG_OP = 'DELETE' THEN
    WITH fechados AS (
      UPDATE public.lgpd_pedidos_titular AS p
         SET status = 'encerrado', respondido_em = pg_catalog.now(), respondido_por = NULL
       WHERE p.client_id = OLD.id AND p.status = 'aberto'
      RETURNING p.id, p.user_id, p.shop_id)
    INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
    SELECT 'lgpd.pedido.encerrado', NULL, f.user_id, f.shop_id,
           pg_catalog.jsonb_build_object('pedido_id', f.id, 'motivo', 'ficha_apagada')
      FROM fechados AS f;
    RETURN OLD;
  END IF;
  WITH fechados AS (
    UPDATE public.lgpd_pedidos_titular AS p
       SET status = 'encerrado', respondido_em = pg_catalog.now(), respondido_por = NULL
     WHERE p.client_id = NEW.id AND p.status = 'aberto'
       AND p.user_id IS DISTINCT FROM NEW.auth_user_id
       AND p.user_id IS DISTINCT FROM NEW.user_id
    RETURNING p.id, p.user_id, p.shop_id)
  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
  SELECT 'lgpd.pedido.encerrado', NULL, f.user_id, f.shop_id,
         pg_catalog.jsonb_build_object('pedido_id', f.id, 'motivo', 'ficha_mudou_de_dono')
    FROM fechados AS f;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.lgpd_listar_pedidos_da_loja(_ator_id uuid, _shop_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF NOT private.lgpd_gerencia_loja(_shop_id, _ator_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao_na_loja';
  END IF;
  -- abertos primeiro, o de prazo mais curto antes; depois os respondidos,
  -- do mais recente; até 500, com o total para a tela avisar se cortou
  RETURN pg_catalog.jsonb_build_object(
    'total', (SELECT pg_catalog.count(*) FROM public.lgpd_pedidos_titular AS p WHERE p.shop_id = _shop_id),
    'pedidos', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'id', x.id, 'situacao', x.status, 'pedido_em', x.criado_em, 'prazo_em', x.prazo_em,
               'respondido_em', x.respondido_em, 'motivo_recusa', x.motivo_recusa,
               'ficha_id', x.client_id, 'cliente', x.nome)
               ORDER BY x.ordem), '[]'::jsonb)
        FROM (SELECT p.*, c.name AS nome,
                     pg_catalog.row_number() OVER (
                       ORDER BY (p.status = 'aberto') DESC,
                                CASE WHEN p.status = 'aberto' THEN p.prazo_em END ASC,
                                p.criado_em DESC, p.id) AS ordem
                FROM public.lgpd_pedidos_titular AS p
                LEFT JOIN public.clients AS c ON c.id = p.client_id AND c.shop_id = p.shop_id
               WHERE p.shop_id = _shop_id
               ORDER BY ordem
               LIMIT 500) AS x));
END;
$$;

CREATE OR REPLACE FUNCTION public.lgpd_listar_pedidos_plataforma(_ator_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  -- mesma fonte do assertSuperAdmin do servidor (has_role)
  IF _ator_id IS NULL OR NOT COALESCE(public.has_role(_ator_id, 'super_admin'::public.app_role), false) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'so_super_admin';
  END IF;
  -- loja excluída (shop_id NULL) não tem a quem cobrar, e ficha apagada
  -- (client_id NULL) já não tem dado a apagar: ficam de fora (o pedido continua
  -- na tela e na exportação de quem pediu, que pode cancelá-lo)
  -- contagens sobre TODOS os abertos; a lista traz até 500, os mais antigos
  -- (os mais perto de vencer ou já vencidos) primeiro
  RETURN pg_catalog.jsonb_build_object(
    'abertos', (SELECT pg_catalog.count(*) FROM public.lgpd_pedidos_titular AS p WHERE p.status = 'aberto' AND p.shop_id IS NOT NULL AND p.client_id IS NOT NULL),
    'atrasados', (SELECT pg_catalog.count(*) FROM public.lgpd_pedidos_titular AS p
                   WHERE p.status = 'aberto' AND p.shop_id IS NOT NULL AND p.client_id IS NOT NULL AND p.criado_em <= pg_catalog.now() - interval '10 days'
                     AND p.prazo_em > pg_catalog.now()),
    'vencidos', (SELECT pg_catalog.count(*) FROM public.lgpd_pedidos_titular AS p
                  WHERE p.status = 'aberto' AND p.shop_id IS NOT NULL AND p.client_id IS NOT NULL AND p.prazo_em <= pg_catalog.now()),
    'pedidos', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'id', x.id, 'loja', x.loja_nome, 'situacao', x.status,
               'pedido_em', x.criado_em, 'prazo_em', x.prazo_em,
               'idade_dias', x.idade,
               -- atrasado e vencido não se sobrepõem (o mesmo das contagens)
               'atrasado', x.idade >= 10 AND pg_catalog.now() < x.prazo_em,
               'vencido', pg_catalog.now() >= x.prazo_em)
               ORDER BY x.criado_em, x.id), '[]'::jsonb)
        FROM (SELECT p.id, p.loja_nome, p.status, p.criado_em, p.prazo_em,
                     EXTRACT(DAY FROM pg_catalog.now() - p.criado_em)::integer AS idade
                FROM public.lgpd_pedidos_titular AS p
               WHERE p.status = 'aberto' AND p.shop_id IS NOT NULL AND p.client_id IS NOT NULL
               ORDER BY p.criado_em, p.id
               LIMIT 500) AS x));
END;
$$;

COMMIT;
