-- PLANO-BRIZU LGPD fase 2, fatia F2 (migração 20261124002610).
-- Também recria public.exportar_dados_do_titular (da 20261124002590) para o
-- arquivo trazer "pedidos_lgpd" (os pedidos do titular às lojas). O resto da
-- função é igual ao da 2590.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- PLANO-BRIZU LGPD fase 2, fatia F2: registro dos pedidos do titular e pedido
-- de exclusão dos dados numa loja (LGPD art. 18, VI). O prazo de 15 dias para
-- a loja responder é regra do Brizu (a mesma da exclusão de conta), não um
-- prazo fixado em lei para a eliminação.
--
-- public.lgpd_pedidos_titular guarda o PEDIDO, nunca o conteúdo da ficha:
-- quem pediu, em qual loja, sobre qual ficha, situação, prazo e a resposta.
-- Só service_role lê e grava; tudo passa pelas funções abaixo, chamadas pelas
-- server fns com o id do JWT verificado (titular ou quem responde).
--
-- Nesta fatia a loja só RECUSA (com motivo). Atender (anonimizar a ficha) é
-- a F3 (20261124002620), que leva o pedido a 'anonimizado'. F2 e F3 vão juntas
-- para produção. Enquanto isso as telas mostram o pedido como "recebido, a
-- loja tem até dd/mm", sem promessa nem botão sem efeito.
--
-- Funções (SECURITY DEFINER, search_path vazio, EXECUTE só service_role):
--  * lgpd_pedir_exclusao_na_loja(_user, _client_id): a ficha tem de ser do
--    titular (mesmo predicado de eh_cliente_do_usuario); repetir devolve o
--    pedido aberto (um aberto por ficha); no máximo 10 pedidos novos por
--    titular em 24 h;
--  * lgpd_cancelar_pedido(_user, _pedido_id): só quem fez o pedido, enquanto
--    aberto (o pedido é de quem pediu, mesmo que a ficha mude de dono);
--  * lgpd_recusar_pedido(_ator, _pedido_id, _motivo): só dona, admin ou
--    gerente DA LOJA DO PEDIDO; motivo de 10 a 500 caracteres; devolve
--    'recusado' só quando gravou ('ja_respondido' se o pedido não estava aberto);
--  * lgpd_meus_pedidos(_user): cada loja onde o titular tem ficha, com os
--    pedidos que ELE fez a ela (o mais recente primeiro), e os pedidos dele cuja
--    ficha deixou de existir ou de ser dele (pelo nome copiado da loja);
--  * lgpd_listar_pedidos_da_loja(_ator, _shop_id): os pedidos da loja, para
--    quem a gerencia;
--  * lgpd_listar_pedidos_plataforma(_ator): contagens de todos os abertos e
--    até 500 deles (os mais antigos primeiro), para super_admin (has_role),
--    com idade, atrasado (>= 10 dias) e vencido (prazo passou), sem dado da
--    ficha.
-- AMARRAÇÃO DE DEPLOY: só vai para produção JUNTO com a 20261124002620 (F3,
-- atender o pedido). Sem ela a loja só poderia recusar.
-- Toda mudança grava em platform_audit_log ('lgpd.pedido.*'), sem conteúdo.
-- Ficha apagada ou passada a outra conta: o pedido aberto dela é encerrado
-- (situação 'encerrado'), por gatilho.

CREATE TABLE IF NOT EXISTS public.lgpd_pedidos_titular (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tipo text NOT NULL DEFAULT 'exclusao_na_loja' CHECK (tipo IN ('exclusao_na_loja')),
  -- o pedido sobrevive à exclusão da conta e da ficha (prova de atendimento)
  user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  -- a loja pode deixar de existir: o pedido fica, com o nome copiado
  shop_id uuid REFERENCES public.shops(id) ON DELETE SET NULL,
  loja_nome text NOT NULL,
  client_id uuid REFERENCES public.clients(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'aberto'
    CHECK (status IN ('aberto', 'recusado', 'cancelado', 'anonimizado', 'encerrado')),
  criado_em timestamptz NOT NULL DEFAULT now(),
  prazo_em timestamptz NOT NULL,
  respondido_em timestamptz,
  respondido_por uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  motivo_recusa text,
  CONSTRAINT lgpd_pedidos_recusa_tem_motivo CHECK (
    status <> 'recusado'
    OR (motivo_recusa IS NOT NULL AND char_length(motivo_recusa) BETWEEN 10 AND 500)),
  CONSTRAINT lgpd_pedidos_fechado_tem_data CHECK (status = 'aberto' OR respondido_em IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS lgpd_pedidos_um_aberto_por_ficha
  ON public.lgpd_pedidos_titular (client_id) WHERE status = 'aberto';
CREATE INDEX IF NOT EXISTS lgpd_pedidos_por_ficha
  ON public.lgpd_pedidos_titular (client_id, criado_em);
CREATE INDEX IF NOT EXISTS lgpd_pedidos_por_loja
  ON public.lgpd_pedidos_titular (shop_id, status, criado_em);
CREATE INDEX IF NOT EXISTS lgpd_pedidos_abertos_por_data
  ON public.lgpd_pedidos_titular (criado_em, id) WHERE status = 'aberto';
CREATE INDEX IF NOT EXISTS lgpd_pedidos_por_titular
  ON public.lgpd_pedidos_titular (user_id, criado_em);

ALTER TABLE public.lgpd_pedidos_titular ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.lgpd_pedidos_titular FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.lgpd_pedidos_titular TO service_role;

COMMENT ON TABLE public.lgpd_pedidos_titular IS
  'LGPD: pedidos do titular (exclusão dos dados numa loja), prazo de resposta de 15 dias (regra do Brizu). Sem conteúdo da ficha. Só service_role, pelas funções lgpd_*.';

-- quem gerencia a loja: dona (shops.owner_id) ou membro owner/admin/manager
-- (mesma regra de is_shop_manager, sem depender do JWT da sessão)
CREATE OR REPLACE FUNCTION private.lgpd_gerencia_loja(_shop_id uuid, _user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT _shop_id IS NOT NULL AND _user_id IS NOT NULL AND (
    EXISTS (SELECT 1 FROM public.shops AS s WHERE s.id = _shop_id AND s.owner_id = _user_id)
    OR EXISTS (SELECT 1 FROM public.shop_members AS m
                WHERE m.shop_id = _shop_id AND m.user_id = _user_id
                  AND m.role::text IN ('owner', 'admin', 'manager')));
$$;
REVOKE ALL ON FUNCTION private.lgpd_gerencia_loja(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- Pedido aberto só existe enquanto a ficha é de quem pediu. Se a ficha for
-- apagada, ou desligada / passada a outra conta, o pedido aberto é ENCERRADO
-- (não vira pendência da loja sobre os dados da nova dona, nem pedido órfão
-- que ninguém atende). Quem pediu continua vendo o pedido, encerrado.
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
REVOKE ALL ON FUNCTION private.lgpd_encerra_pedidos_da_ficha() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS zzz_lgpd_encerra_pedidos_ao_mudar_dono ON public.clients;
CREATE TRIGGER zzz_lgpd_encerra_pedidos_ao_mudar_dono
  AFTER UPDATE OF auth_user_id, user_id ON public.clients
  FOR EACH ROW
  WHEN (OLD.auth_user_id IS DISTINCT FROM NEW.auth_user_id OR OLD.user_id IS DISTINCT FROM NEW.user_id)
  EXECUTE FUNCTION private.lgpd_encerra_pedidos_da_ficha();
DROP TRIGGER IF EXISTS zzz_lgpd_encerra_pedidos_ao_apagar ON public.clients;
CREATE TRIGGER zzz_lgpd_encerra_pedidos_ao_apagar
  BEFORE DELETE ON public.clients
  FOR EACH ROW
  EXECUTE FUNCTION private.lgpd_encerra_pedidos_da_ficha();

CREATE OR REPLACE FUNCTION public.lgpd_pedir_exclusao_na_loja(_user_id uuid, _client_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_ficha record;
  v_loja uuid;
  v_aberto record;
  v_recentes integer;
  v_id uuid;
  v_prazo timestamptz;
BEGIN
  IF _user_id IS NULL OR _client_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'parametros_obrigatorios';
  END IF;
  -- ordem dos travamentos igual à das exclusões em cascata: conta e loja antes da
  -- ficha. O INSERT abaixo pede FOR KEY SHARE nelas pela FK; pedir só depois de
  -- travar a ficha faria ciclo (deadlock) com a exclusão da conta ou da loja,
  -- que trava a conta ou a loja primeiro e depois a ficha
  PERFORM 1 FROM auth.users AS u WHERE u.id = _user_id FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ficha_nao_e_do_titular';
  END IF;
  SELECT c.shop_id INTO v_loja
    FROM public.clients AS c
   WHERE c.id = _client_id AND (c.auth_user_id = _user_id OR c.user_id = _user_id);
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ficha_nao_e_do_titular';
  END IF;
  PERFORM 1 FROM public.shops AS s WHERE s.id = v_loja FOR KEY SHARE;
  -- FOR SHARE: troca de dono ou exclusão da ficha espera este pedido terminar, e o
  -- gatilho de encerramento então o enxerga; se a troca veio antes, a releitura
  -- da linha já não casa com o titular (nem com a loja travada) e o pedido é recusado
  SELECT c.id, c.shop_id, s.name AS loja INTO v_ficha
    FROM public.clients AS c
    JOIN public.shops AS s ON s.id = c.shop_id
   WHERE c.id = _client_id AND c.shop_id = v_loja
     AND (c.auth_user_id = _user_id OR c.user_id = _user_id)
     FOR SHARE OF c;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ficha_nao_e_do_titular';
  END IF;

  -- um pedido por vez por ficha, sem corrida
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('lgpd.pedido:' || _client_id::text, 0));
  SELECT p.id, p.prazo_em INTO v_aberto
    FROM public.lgpd_pedidos_titular AS p
   WHERE p.client_id = _client_id AND p.status = 'aberto';
  IF FOUND THEN
    -- sem o id: o aberto pode ser de outra conta ligada à mesma ficha
    RETURN pg_catalog.jsonb_build_object('situacao', 'ja_aberto', 'prazo_em', v_aberto.prazo_em);
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('lgpd.pedido.titular:' || _user_id::text, 0));
  SELECT pg_catalog.count(*) INTO v_recentes
    FROM public.lgpd_pedidos_titular AS p
   WHERE p.user_id = _user_id AND p.criado_em > pg_catalog.now() - interval '24 hours';
  IF v_recentes >= 10 THEN
    RETURN pg_catalog.jsonb_build_object('situacao', 'limite');
  END IF;

  v_prazo := pg_catalog.now() + interval '15 days';
  INSERT INTO public.lgpd_pedidos_titular (user_id, shop_id, loja_nome, client_id, prazo_em)
  VALUES (_user_id, v_ficha.shop_id, v_ficha.loja, _client_id, v_prazo)
  RETURNING id INTO v_id;

  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
  VALUES ('lgpd.pedido.criado', _user_id, _user_id, v_ficha.shop_id,
          pg_catalog.jsonb_build_object('pedido_id', v_id, 'tipo', 'exclusao_na_loja'));

  RETURN pg_catalog.jsonb_build_object('situacao', 'criado', 'id', v_id, 'prazo_em', v_prazo);
END;
$$;

CREATE OR REPLACE FUNCTION public.lgpd_cancelar_pedido(_user_id uuid, _pedido_id uuid)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_pedido record;
BEGIN
  -- o pedido é de quem o fez (user_id): a ficha pode ser apagada, desligada
  -- ou passar a outra conta depois, e o pedido continua só de quem pediu.
  -- A conta antes do pedido (respondido_por e actor_id têm FK para ela):
  -- mesma ordem da exclusão da conta, sem deadlock
  PERFORM 1 FROM auth.users AS u WHERE u.id = _user_id FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'pedido_nao_e_do_titular';
  END IF;
  SELECT p.id, p.user_id, p.shop_id, p.status INTO v_pedido
    FROM public.lgpd_pedidos_titular AS p
   WHERE p.id = _pedido_id AND _user_id IS NOT NULL AND p.user_id = _user_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'pedido_nao_e_do_titular';
  END IF;
  IF v_pedido.status <> 'aberto' THEN
    RETURN v_pedido.status;
  END IF;
  UPDATE public.lgpd_pedidos_titular
     SET status = 'cancelado', respondido_em = pg_catalog.now(), respondido_por = _user_id
   WHERE id = _pedido_id;
  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
  VALUES ('lgpd.pedido.cancelado', _user_id, _user_id, v_pedido.shop_id,
          pg_catalog.jsonb_build_object('pedido_id', _pedido_id));
  RETURN 'cancelado';
END;
$$;

CREATE OR REPLACE FUNCTION public.lgpd_recusar_pedido(_ator_id uuid, _pedido_id uuid, _motivo text)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_pedido record;
  v_motivo text := pg_catalog.btrim(_motivo);
BEGIN
  -- a conta de quem recusa antes do pedido (respondido_por e actor_id têm FK
  -- para ela): mesma ordem da exclusão da conta, sem deadlock
  PERFORM 1 FROM auth.users AS u WHERE u.id = _ator_id FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao_na_loja';
  END IF;
  SELECT p.id, p.user_id, p.shop_id, p.status INTO v_pedido
    FROM public.lgpd_pedidos_titular AS p WHERE p.id = _pedido_id FOR UPDATE;
  IF NOT FOUND OR NOT private.lgpd_gerencia_loja(v_pedido.shop_id, _ator_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao_na_loja';
  END IF;
  -- já respondido (ou cancelado) por outra pessoa: nada é gravado e a tela
  -- não pode dizer que a recusa foi registrada (antes do motivo: a resposta
  -- certa é "já respondido", não "motivo inválido")
  IF v_pedido.status <> 'aberto' THEN
    RETURN 'ja_respondido';
  END IF;
  IF v_motivo IS NULL OR pg_catalog.char_length(v_motivo) NOT BETWEEN 10 AND 500 THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'motivo_invalido';
  END IF;
  UPDATE public.lgpd_pedidos_titular
     SET status = 'recusado', respondido_em = pg_catalog.now(), respondido_por = _ator_id,
         motivo_recusa = v_motivo
   WHERE id = _pedido_id;
  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
  VALUES ('lgpd.pedido.recusado', _ator_id, v_pedido.user_id, v_pedido.shop_id,
          pg_catalog.jsonb_build_object('pedido_id', _pedido_id));
  RETURN 'recusado';
END;
$$;

CREATE OR REPLACE FUNCTION public.lgpd_meus_pedidos(_user_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT COALESCE(pg_catalog.jsonb_agg(x.item ORDER BY x.ordem_loja, x.ordem_ficha), '[]'::jsonb)
    FROM (
      -- cada ficha do titular, com o histórico inteiro dela (o mesmo que a
      -- exportação traz), o mais recente primeiro
      SELECT pg_catalog.jsonb_build_object(
               'ficha_id', c.id,
               'loja', s.name,
               'sem_cadastro', false,
               'pedidos', (
                 SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                          'id', p.id, 'situacao', p.status, 'pedido_em', p.criado_em,
                          'prazo_em', p.prazo_em, 'respondido_em', p.respondido_em,
                          'motivo_recusa', p.motivo_recusa)
                          ORDER BY p.criado_em DESC, (p.status = 'aberto') DESC, p.id DESC), '[]'::jsonb)
                   FROM public.lgpd_pedidos_titular AS p
                  WHERE p.client_id = c.id AND p.user_id = _user_id)) AS item,
             s.name AS ordem_loja, c.created_at AS ordem_ficha
        FROM public.clients AS c
        JOIN public.shops AS s ON s.id = c.shop_id
       WHERE _user_id IS NOT NULL AND (c.auth_user_id = _user_id OR c.user_id = _user_id)
      UNION ALL
      -- pedidos que o titular fez e cuja ficha deixou de existir ou deixou de
      -- ser dele (apagada, desligada, passada a outra conta, loja excluída):
      -- continuam visíveis só para ele, pelo nome copiado da loja, para
      -- acompanhar e, se ainda abertos, cancelar
      SELECT pg_catalog.jsonb_build_object(
               'ficha_id', NULL,
               'loja', o.loja_nome,
               'sem_cadastro', true,
               'pedidos', pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                          'id', o.id, 'situacao', o.status, 'pedido_em', o.criado_em,
                          'prazo_em', o.prazo_em, 'respondido_em', o.respondido_em,
                          'motivo_recusa', o.motivo_recusa)
                          ORDER BY o.criado_em DESC, (o.status = 'aberto') DESC, o.id DESC)),
             o.loja_nome, pg_catalog.min(o.criado_em)
        FROM public.lgpd_pedidos_titular AS o
       WHERE _user_id IS NOT NULL AND o.user_id = _user_id
         AND NOT EXISTS (SELECT 1 FROM public.clients AS c2
                          WHERE c2.id = o.client_id
                            AND (c2.auth_user_id = _user_id OR c2.user_id = _user_id))
       GROUP BY o.loja_nome
    ) AS x;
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

DO $acl$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.lgpd_pedir_exclusao_na_loja(uuid, uuid)',
    'public.lgpd_cancelar_pedido(uuid, uuid)',
    'public.lgpd_recusar_pedido(uuid, uuid, text)',
    'public.lgpd_meus_pedidos(uuid)',
    'public.lgpd_listar_pedidos_da_loja(uuid, uuid)',
    'public.lgpd_listar_pedidos_plataforma(uuid)']
  LOOP
    EXECUTE pg_catalog.format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE pg_catalog.format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $acl$;

-- exportação: a 2590 com a seção pedidos_lgpd
CREATE OR REPLACE FUNCTION public.exportar_dados_do_titular(
  _user_id uuid,
  _ip text DEFAULT NULL,
  _user_agent text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_limite constant integer := 3;
  v_janela constant interval := interval '1 hour';
  v_recentes integer;
  v_mais_antigo timestamptz;
  v_email text;
  v_fichas uuid[];
  v_conta jsonb;
  v_lojas jsonb;
  v_fichas_json jsonb;
  v_agendamentos jsonb;
  v_consentimentos jsonb;
  v_nps jsonb;
  v_avaliacoes jsonb;
  v_pagamentos jsonb;
  v_pacotes jsonb;
  v_assinaturas jsonb;
  v_fidelidade jsonb;
  v_fila jsonb;
  v_canais jsonb;
  v_equipe jsonb;
  v_exclusao jsonb;
  v_anamnese jsonb;
  v_fichas_tecnicas jsonb;
  v_fotos jsonb;
  v_conversas jsonb;
  v_qtd_mensagens integer;
  v_sofia jsonb;
  v_pedidos_lgpd jsonb;
  -- teto por conversa: as mais recentes; o total vem junto (o resto, peça à loja)
  v_teto_de_mensagens constant integer := 2000;
  v_arquivo jsonb;
BEGIN
  IF _user_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'titular_obrigatorio';
  END IF;

  SELECT u.email INTO v_email FROM auth.users AS u WHERE u.id = _user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = 'P0002', MESSAGE = 'titular_inexistente';
  END IF;

  -- limite, sem corrida: dois pedidos da mesma conta esperam um pelo outro
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('lgpd.exportacao_dados:' || _user_id::text, 0));
  SELECT pg_catalog.count(*), pg_catalog.min(l.created_at)
    INTO v_recentes, v_mais_antigo
    FROM public.platform_audit_log AS l
   WHERE l.action = 'lgpd.exportacao_dados'
     AND l.target_user_id = _user_id
     AND l.created_at > pg_catalog.now() - v_janela;
  IF v_recentes >= v_limite THEN
    RETURN pg_catalog.jsonb_build_object(
      'situacao', 'limite',
      'tentar_em_segundos', GREATEST(1, pg_catalog.ceil(EXTRACT(EPOCH FROM
        (v_mais_antigo + v_janela) - pg_catalog.now())))::integer);
  END IF;

  -- fichas do titular (mesmo predicado de public.eh_cliente_do_usuario)
  SELECT COALESCE(pg_catalog.array_agg(c.id), ARRAY[]::uuid[]) INTO v_fichas
    FROM public.clients AS c
   WHERE c.auth_user_id = _user_id OR c.user_id = _user_id;

  -- conta
  SELECT pg_catalog.jsonb_build_object(
           'email', u.email,
           'email_confirmado_em', u.email_confirmed_at,
           'telefone', u.phone,
           'telefone_confirmado_em', u.phone_confirmed_at,
           'criada_em', u.created_at,
           'ultimo_acesso_em', u.last_sign_in_at,
           'nome', p.full_name,
           'telefone_do_perfil', p.phone,
           'idioma', p.locale,
           'preferencias_de_aviso', p.notification_preferences,
           'tem_foto_de_perfil', (p.avatar_url IS NOT NULL
                                  OR p.foto_cliente_caminho IS NOT NULL
                                  OR p.foto_profissional_caminho IS NOT NULL),
           'papeis_na_plataforma', (SELECT COALESCE(pg_catalog.jsonb_agg(r.role::text ORDER BY r.role::text), '[]'::jsonb)
                                      FROM public.user_roles AS r WHERE r.user_id = _user_id))
    INTO v_conta
    FROM auth.users AS u
    LEFT JOIN public.profiles AS p ON p.id = u.id
   WHERE u.id = _user_id;

  -- lojas onde há ficha, com o contato público (para pedir o que fica de fora)
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'endereco', NULLIF(pg_catalog.concat_ws(', ', s.address, s.neighborhood, s.city, s.state), ''),
           'telefone', s.phone,
           'whatsapp', s.whatsapp,
           'email', s.email) ORDER BY s.name), '[]'::jsonb)
    INTO v_lojas
    FROM public.shops AS s
   WHERE s.id IN (SELECT c.shop_id FROM public.clients AS c WHERE c.id = ANY (v_fichas));

  -- fichas
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'ficha_id', c.id,
           'loja', s.name,
           'nome_cadastrado', c.name,
           'telefone_cadastrado', c.phone,
           'email_cadastrado', c.email,
           'aniversario', c.birthday,
           'cadastrada_em', c.created_at,
           'pontos_de_fidelidade', c.loyalty_points,
           'saldo_de_cashback', c.cashback_balance,
           'pontuacao_de_confiabilidade', c.reliability_score,
           'atendimentos_concluidos', c.total_completed,
           'cancelamentos', c.total_canceled,
           'faltas', c.total_no_shows,
           'profissional_preferido', pp.name,
           'situacao', CASE WHEN c.archived_at IS NULL THEN 'ativa' ELSE 'arquivada' END,
           'arquivada_em', c.archived_at) ORDER BY s.name, c.created_at), '[]'::jsonb)
    INTO v_fichas_json
    FROM public.clients AS c
    JOIN public.shops AS s ON s.id = c.shop_id
    LEFT JOIN public.professionals AS pp ON pp.id = c.preferred_professional_id AND pp.shop_id = c.shop_id
   WHERE c.id = ANY (v_fichas);

  -- agendamentos: os das fichas e os que o titular fez logado (agendado_por);
  -- nenhum dado da ficha sai aqui (a de outra pessoa nunca aparece)
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'agendamento_id', a.id,
           'vinculo', CASE WHEN a.client_id = ANY (v_fichas) THEN 'sua_ficha' ELSE 'agendado_por_voce' END,
           'ficha_id', CASE WHEN a.client_id = ANY (v_fichas) THEN a.client_id END,
           'loja', s.name,
           'inicio', a.starts_at,
           'fim', a.ends_at,
           'duracao_minutos', (EXTRACT(EPOCH FROM (a.ends_at - a.starts_at)) / 60)::integer,
           'servico', sv.name,
           'profissional', pr.name,
           'preco', a.price,
           'situacao', a.status::text,
           'origem', a.source,
           'criado_em', a.created_at,
           'cancelado_em', a.cancelled_at,
           'cancelado_por', CASE WHEN a.cancelled_by IS NULL THEN NULL
                                 WHEN a.cancelled_by = _user_id THEN 'voce' ELSE 'a_loja' END,
           'remarcado_em', a.rescheduled_at,
           'remarcado_por', CASE WHEN a.rescheduled_by IS NULL THEN NULL
                                 WHEN a.rescheduled_by = _user_id THEN 'voce' ELSE 'a_loja' END,
           'check_in_em', a.checked_in_at,
           'repeticao_de', a.recurrence_parent_id) ORDER BY a.starts_at), '[]'::jsonb)
    INTO v_agendamentos
    FROM public.appointments AS a
    JOIN public.shops AS s ON s.id = a.shop_id
    LEFT JOIN public.services AS sv ON sv.id = a.service_id
    LEFT JOIN public.professionals AS pr ON pr.id = a.professional_id
   WHERE a.client_id = ANY (v_fichas) OR a.agendado_por = _user_id;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'ficha_id', cc.client_id,
           'tipo', cc.consent_type,
           'documento', cc.document_reference,
           'versao', cc.document_version,
           'situacao', cc.status,
           'aceito_em', cc.accepted_at,
           'revogado_em', cc.revoked_at,
           'expira_em', cc.expires_at,
           'registrado_em', cc.created_at) ORDER BY cc.created_at), '[]'::jsonb)
    INTO v_consentimentos
    FROM public.client_consents AS cc
    JOIN public.shops AS s ON s.id = cc.shop_id
   WHERE cc.client_id = ANY (v_fichas);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'agendamento_id', n.appointment_id,
           'nota', n.score,
           'comentario', n.comment,
           'respondida_em', n.created_at) ORDER BY n.created_at), '[]'::jsonb)
    INTO v_nps
    FROM public.nps_responses AS n
    JOIN public.shops AS s ON s.id = n.shop_id
   WHERE n.client_id = ANY (v_fichas);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'nome_exibido', r.author_name,
           'nota', r.rating,
           'comentario', r.comment,
           'escrita_em', r.created_at,
           'atualizada_em', r.updated_at,
           'resposta_publica_da_loja', r.owner_reply,
           'loja_respondeu_em', r.owner_replied_at,
           'sua_resposta', r.customer_reply,
           'voce_respondeu_em', r.customer_replied_at) ORDER BY r.created_at), '[]'::jsonb)
    INTO v_avaliacoes
    FROM public.shop_reviews AS r
    JOIN public.shops AS s ON s.id = r.shop_id
   WHERE r.user_id = _user_id;

  -- pagamentos: só valores e datas; nenhum id, URL ou código do provedor
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'agendamento_id', cp.appointment_id,
           'servico', cp.service_name,
           'valor_centavos', cp.amount_cents,
           'sinal_centavos', cp.deposit_amount_cents,
           'estornado_centavos', cp.refunded_cents,
           'moeda', cp.currency,
           'forma', cp.method,
           'situacao', cp.status,
           'criado_em', cp.created_at,
           'pago_em', cp.paid_at) ORDER BY cp.created_at), '[]'::jsonb)
    INTO v_pagamentos
    FROM public.customer_payments AS cp
    JOIN public.shops AS s ON s.id = cp.shop_id
   WHERE cp.client_id = ANY (v_fichas);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'pacote', sp.name,
           'sessoes_total', k.total_sessions,
           'sessoes_usadas', k.sessions_used,
           'valor_pago_centavos', k.price_paid_cents,
           'comprado_em', k.purchased_at,
           'expira_em', k.expires_at,
           'situacao', k.status) ORDER BY k.purchased_at), '[]'::jsonb)
    INTO v_pacotes
    FROM public.client_packages AS k
    JOIN public.shops AS s ON s.id = k.shop_id
    LEFT JOIN public.service_packages AS sp ON sp.id = k.package_id
   WHERE k.client_id = ANY (v_fichas);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'plano', sb.plan_name,
           'valor_centavos', sb.price_cents,
           'ciclo', sb.cycle,
           'situacao', sb.status,
           'beneficios', sb.benefits_snapshot,
           'iniciada_em', sb.started_at,
           'proxima_cobranca_em', sb.next_billing_at,
           'cancelada_em', sb.canceled_at) ORDER BY sb.started_at), '[]'::jsonb)
    INTO v_assinaturas
    FROM public.subscriptions AS sb
    JOIN public.shops AS s ON s.id = sb.shop_id
   WHERE sb.client_id = ANY (v_fichas);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'tipo', lt.kind,
           'pontos', lt.points_delta,
           'cashback_centavos', lt.cashback_delta_cents,
           'agendamento_id', lt.appointment_id,
           'em', lt.created_at) ORDER BY lt.created_at), '[]'::jsonb)
    INTO v_fidelidade
    FROM public.loyalty_transactions AS lt
    JOIN public.shops AS s ON s.id = lt.shop_id
   WHERE lt.client_id = ANY (v_fichas);

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'servico', sv.name,
           'profissional', pr.name,
           'janela_inicio', w.window_start,
           'janela_fim', w.window_end,
           'situacao', w.status,
           'oferecido_em', w.offered_at,
           'entrou_em', w.created_at) ORDER BY w.created_at), '[]'::jsonb)
    INTO v_fila
    FROM public.barber_waiting_list AS w
    JOIN public.shops AS s ON s.id = w.shop_id
    LEFT JOIN public.services AS sv ON sv.id = w.service_id
    LEFT JOIN public.professionals AS pr ON pr.id = w.professional_id
   WHERE w.client_id = ANY (v_fichas);

  -- canais: nenhum endpoint, chave ou token (são credenciais de entrega)
  SELECT pg_catalog.jsonb_build_object(
           'navegadores_com_aviso', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'navegador', ps.user_agent,
                      'loja', s.name,
                      'cadastrado_em', ps.created_at,
                      'visto_por_ultimo_em', ps.last_seen_at) ORDER BY ps.created_at), '[]'::jsonb)
               FROM public.push_subscriptions AS ps
               LEFT JOIN public.shops AS s ON s.id = ps.shop_id
              WHERE ps.user_id = _user_id),
           'aparelhos_com_aviso', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'plataforma', d.platform,
                      'ativo', d.is_active,
                      'cadastrado_em', d.created_at,
                      'atualizado_em', d.updated_at) ORDER BY d.created_at), '[]'::jsonb)
               FROM public.device_tokens AS d
              WHERE d.user_id = _user_id),
           'chaves_de_acesso', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'aparelho', k.device_name,
                      'criada_em', k.created_at,
                      'usada_por_ultimo_em', k.last_used_at) ORDER BY k.created_at), '[]'::jsonb)
               FROM public.user_passkeys AS k
              WHERE k.user_id = _user_id))
    INTO v_canais;

  -- equipe: só o vínculo do titular; nenhum dado de clientes da loja
  SELECT pg_catalog.jsonb_build_object(
           'vinculos', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'loja', s.name,
                      'papel', m.role::text,
                      'desde', m.created_at) ORDER BY m.created_at), '[]'::jsonb)
               FROM public.shop_members AS m
               JOIN public.shops AS s ON s.id = m.shop_id
              WHERE m.user_id = _user_id),
           'cadastros_de_profissional', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'loja', s.name,
                      'nome', pr.name,
                      'especialidade', pr.specialty,
                      'comissao_percentual', pr.commission_pct,
                      'ativo', pr.active,
                      'cadastrado_em', pr.created_at) ORDER BY pr.created_at), '[]'::jsonb)
               FROM public.professionals AS pr
               JOIN public.shops AS s ON s.id = pr.shop_id
              WHERE pr.user_id = _user_id),
           'lojas_de_que_e_dono', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'loja', s.name,
                      'criada_em', s.created_at) ORDER BY s.created_at), '[]'::jsonb)
               FROM public.shops AS s
              WHERE s.owner_id = _user_id))
    INTO v_equipe;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'tipo', x.tipo,
           'situacao', x.status,
           'motivo', x.motivo,
           'pedido_em', x.requested_at,
           'concluido_em', x.completed_at,
           'desistencia', x.desistencia) ORDER BY x.requested_at), '[]'::jsonb)
    INTO v_exclusao
    FROM public.account_deletion_requests AS x
   WHERE x.user_id = _user_id;


  -- ===== formato 2: dado sensível, fotos, conversas e análises =====
  -- Em todas: a ficha é do titular E a loja da linha é a loja da ficha.

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'ficha_id', x.client_id,
           'respostas', x.answers,
           'preenchida_em', x.performed_at,
           'registrada_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
    INTO v_anamnese
    FROM public.aesthetic_anamnesis AS x
    JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
    JOIN public.shops AS s ON s.id = x.shop_id
   WHERE c.id = ANY (v_fichas);

  SELECT pg_catalog.jsonb_build_object(
    'cabelo', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'tipo', x.hair_type, 'textura', x.texture, 'porosidade', x.porosity,
               'densidade', x.density, 'couro_cabeludo', x.scalp_condition,
               'alergias', x.allergies, 'observacoes', x.notes,
               'criado_em', x.created_at, 'atualizado_em', x.updated_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.hair_profiles AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'cilios', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'condicao', x.lash_condition, 'alergias', x.allergies, 'observacoes', x.notes,
               'criado_em', x.created_at, 'atualizado_em', x.updated_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.lash_profiles AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'mapeamentos_de_cilios', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'mapeamento', x.mapping, 'versao', x.version,
               'criado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.lash_mappings AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'atendimentos_de_cilios', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id, 'agendamento_id', x.appointment_id,
               'detalhes', x.metadata, 'observacoes', x.notes,
               'registrado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.lash_service_records AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'sobrancelha', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'condicao', x.brow_condition, 'alergias', x.allergies, 'observacoes', x.notes,
               'criado_em', x.created_at, 'atualizado_em', x.updated_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.brow_profiles AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'mapeamentos_de_sobrancelha', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'mapeamento', x.mapping, 'versao', x.version,
               'criado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.brow_mappings AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'atendimentos_de_sobrancelha', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id, 'agendamento_id', x.appointment_id,
               'detalhes', x.metadata, 'observacoes', x.notes,
               'registrado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.brow_service_records AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'unhas', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'condicao', x.nail_condition, 'formato', x.shape,
               'alergias', x.allergies, 'observacoes', x.notes,
               'criado_em', x.created_at, 'atualizado_em', x.updated_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.nail_profiles AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'atendimentos_de_unhas', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id, 'agendamento_id', x.appointment_id,
               'servico', sv.name, 'detalhes', x.metadata, 'manutencao_em', x.maintenance_due_at,
               'observacoes', x.notes, 'registrado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.nail_service_records AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
        LEFT JOIN public.services AS sv ON sv.id = x.service_id AND sv.shop_id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'alongamentos_de_unhas', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'tipo', x.extension_type, 'detalhes', x.metadata,
               'aplicado_em', x.applied_at, 'registrado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.nail_extension_records AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'historico_quimico', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'categoria', x.category, 'produto', x.product_name, 'observacoes', x.notes,
               'feito_em', x.performed_at, 'registrado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.chemical_history AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'formulas_de_cor', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id,
               'nome', x.name, 'componentes', x.components, 'versao', x.version,
               'observacoes', x.notes, 'criada_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.color_formulas AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'procedimentos', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id, 'agendamento_id', x.appointment_id,
               'servico', sv.name, 'profissional', pr.name, 'sessao', x.session_number,
               'detalhes', x.metadata, 'observacoes', x.notes,
               'feito_em', x.performed_at, 'registrado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.procedure_records AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
        LEFT JOIN public.services AS sv ON sv.id = x.service_id AND sv.shop_id = x.shop_id
        LEFT JOIN public.professionals AS pr ON pr.id = x.professional_id AND pr.shop_id = x.shop_id
       WHERE c.id = ANY (v_fichas)))
    INTO v_fichas_tecnicas;

  -- fotos: o caminho só vai em "arquivo_interno" (a server fn troca por link
  -- assinado e o apaga) e só quando o arquivo está no bucket before-after
  -- na pasta <loja da foto>/<ficha da foto>/
  SELECT COALESCE(pg_catalog.jsonb_agg(f.foto ORDER BY f.em), '[]'::jsonb)
    INTO v_fotos
    FROM (
      SELECT x.created_at AS em, pg_catalog.jsonb_build_object(
               'origem', 'ficha',
               'loja', s.name, 'ficha_id', x.client_id, 'agendamento_id', x.appointment_id,
               'tipo', x.kind, 'legenda', x.caption,
               'tirada_em', x.taken_at, 'registrada_em', x.created_at,
               'arquivo', 'A loja registrou esta foto fora do Brizu: peça o arquivo à loja.') AS foto
        FROM public.client_photos AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)
      UNION ALL
      SELECT x.created_at, pg_catalog.jsonb_build_object(
               'origem', 'antes_e_depois',
               'loja', s.name, 'ficha_id', x.client_id, 'agendamento_id', x.appointment_id,
               'fase', x.phase, 'tipo_de_arquivo', x.mime_type, 'tamanho_bytes', x.size_bytes,
               'registrada_em', x.created_at,
               'arquivo_interno', CASE
                 WHEN x.storage_path IS NOT NULL
                  AND pg_catalog.split_part(x.storage_path, '/', 1) = x.shop_id::text
                  AND pg_catalog.split_part(x.storage_path, '/', 2) = x.client_id::text
                  AND pg_catalog.split_part(x.storage_path, '/', 3) <> ''
                  AND pg_catalog.strpos(x.storage_path, '..') = 0
                  AND pg_catalog.strpos(x.storage_path, '//') = 0
                  AND x.storage_path ~ '^[A-Za-z0-9._/-]+$'
                 THEN pg_catalog.jsonb_build_object('bucket', 'before-after', 'caminho', x.storage_path)
               END)
        FROM public.before_after_photos AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)
    ) AS f;

  -- conversas do WhatsApp: texto dos dois lados e a análise automática
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'ficha_id', w.client_id,
           'telefone', w.phone,
           'nome_do_contato', w.contact_name,
           'situacao', w.status,
           'iniciada_em', w.created_at,
           'ultima_mensagem_em', w.last_message_at,
           'encerrada_em', w.closed_at,
           'analise_automatica', pg_catalog.jsonb_build_object(
             'pontuacao', w.ai_score,
             'temperatura', w.ai_temperature,
             'faixa', w.ai_tier,
             'resumo', w.ai_memory_summary,
             'analisada_em', w.ai_last_analyzed_at),
           'mensagens_no_total', (
             SELECT pg_catalog.count(*) FROM public.whatsapp_messages AS m
              WHERE m.conversation_id = w.id AND m.shop_id = w.shop_id),
           'mensagens', (
             SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'em', u.created_at,
                      'de', CASE u.direction WHEN 'inbound' THEN 'voce' ELSE 'loja' END,
                      'texto', u.body,
                      'tipo_de_midia', u.media_type,
                      'situacao', u.status,
                      'entregue_em', u.delivered_at,
                      'lida_em', u.read_at) ORDER BY u.created_at, u.id), '[]'::jsonb)
               FROM (SELECT m.* FROM public.whatsapp_messages AS m
                      WHERE m.conversation_id = w.id AND m.shop_id = w.shop_id
                      ORDER BY m.created_at DESC, m.id DESC
                      LIMIT v_teto_de_mensagens) AS u))
           ORDER BY w.created_at), '[]'::jsonb)
    INTO v_conversas
    FROM public.whatsapp_conversations AS w
    JOIN public.clients AS c ON c.id = w.client_id AND c.shop_id = w.shop_id
    JOIN public.shops AS s ON s.id = w.shop_id
   WHERE c.id = ANY (v_fichas);

  SELECT COALESCE(pg_catalog.sum(pg_catalog.jsonb_array_length(e->'mensagens')), 0)::integer
    INTO v_qtd_mensagens
    FROM pg_catalog.jsonb_array_elements(v_conversas) AS e;

  -- análises da Sofia (customer_id é o id da ficha, sem chave estrangeira)
  SELECT pg_catalog.jsonb_build_object(
    'perfis', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.customer_id,
               'tipo_de_cliente', x.customer_type, 'perfil_de_compra', x.sales_profile,
               'perfil_de_recomendacao', x.recommendation_profile,
               'participa_da_fidelidade', x.loyalty_member, 'candidato_a_vip', x.vip_candidate,
               'vip', x.vip, 'primeira_visita', x.first_visit, 'cliente_que_volta', x.returning_customer,
               'frequencia_de_agendamentos', x.appointment_frequency,
               'media_de_dias_entre_visitas', x.average_days_between_visits,
               'servico_preferido', sv.name, 'profissional_preferido', pr.name,
               'faixa_de_valor_estimada', x.estimated_ltv_band, 'confianca', x.confidence,
               'calculado_em', x.created_at, 'atualizado_em', x.updated_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.sofia_customer_profiles AS x
        JOIN public.clients AS c ON c.id = x.customer_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
        LEFT JOIN public.services AS sv ON sv.id = x.preferred_service_id AND sv.shop_id = x.shop_id
        LEFT JOIN public.professionals AS pr ON pr.id = x.preferred_professional_id AND pr.shop_id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'saude_do_relacionamento', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.customer_id,
               'pontuacao', x.relationship_score, 'faixa', x.relationship_band,
               'forca_da_fidelidade', x.loyalty_strength, 'engajamento', x.engagement_level,
               'recorrencia', x.recurrence_level, 'risco_de_inatividade', x.inactivity_risk,
               'risco_de_nao_voltar', x.churn_risk, 'prioridade_de_retorno', x.recovery_priority,
               'recomendacao', x.recommendation, 'confianca', x.confidence,
               'calculada_em', x.created_at, 'atualizada_em', x.updated_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.sofia_relationship_health AS x
        JOIN public.clients AS c ON c.id = x.customer_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'previsoes_de_retorno', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.customer_id,
               'data_prevista', x.predicted_return_date,
               'janela_inicio', x.return_window_start, 'janela_fim', x.return_window_end,
               'confianca', x.prediction_confidence, 'padrao', x.recurrence_pattern,
               'urgencia', x.urgency, 'atrasado', x.overdue, 'recomendacao', x.recommendation,
               'calculada_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.sofia_return_predictions AS x
        JOIN public.clients AS c ON c.id = x.customer_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'oportunidades', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.customer_id,
               'tipo', x.opportunity_type, 'prioridade', x.priority, 'pontuacao', x.score,
               'faixa', x.band, 'confianca', x.confidence, 'motivo', x.reason_code,
               'situacao', x.status, 'criada_em', x.created_at, 'atualizada_em', x.updated_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.sofia_opportunities AS x
        JOIN public.clients AS c ON c.id = x.customer_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'recomendacoes', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.customer_id,
               'acao', x.action_type, 'prioridade', x.priority, 'confianca', x.confidence,
               'pontuacao_do_relacionamento', x.relationship_score, 'risco_de_nao_voltar', x.churn_risk,
               'urgencia', x.urgency, 'motivo', x.recommendation_reason, 'quando', x.suggested_timing,
               'precisa_de_pessoa', x.requires_human, 'situacao', x.status,
               'expira_em', x.expires_at, 'criada_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.sofia_action_recommendations AS x
        JOIN public.clients AS c ON c.id = x.customer_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)),
    'retornos_recomendados', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'loja', s.name, 'ficha_id', x.client_id, 'agendamento_id', x.appointment_id,
               'para', x.recommended_for, 'motivo', x.reason, 'situacao', x.status,
               'criado_em', x.created_at) ORDER BY x.created_at), '[]'::jsonb)
        FROM public.recommended_returns AS x
        JOIN public.clients AS c ON c.id = x.client_id AND c.shop_id = x.shop_id
        JOIN public.shops AS s ON s.id = x.shop_id
       WHERE c.id = ANY (v_fichas)))
    INTO v_sofia;

  -- pedidos do titular às lojas (20261124002610): situação, prazo e resposta
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', p.loja_nome,
           'tipo', p.tipo,
           'situacao', p.status,
           'pedido_em', p.criado_em,
           'prazo_em', p.prazo_em,
           'respondido_em', p.respondido_em,
           'motivo_da_recusa', p.motivo_recusa) ORDER BY p.criado_em), '[]'::jsonb)
    INTO v_pedidos_lgpd
    FROM public.lgpd_pedidos_titular AS p
   WHERE p.user_id = _user_id;

  v_arquivo := pg_catalog.jsonb_build_object(
    'sobre', pg_catalog.jsonb_build_object(
      'formato', 'brizu-dados-do-titular',
      'versao', 2,
      'gerado_em', pg_catalog.now(),
      'o_que_e', 'Cópia dos dados pessoais que o Brizu guarda sobre a sua conta (LGPD, art. 18). Datas em UTC (ISO 8601). Valores "_centavos" estão em centavos de real.',
      'aviso_dado_sensivel', 'As seções "anamnese", "fichas_tecnicas" e "fotos" podem ter dados de saúde e imagens suas. Guarde este arquivo com cuidado e não o envie a quem você não confia.',
      'secoes', pg_catalog.jsonb_build_object(
        'conta', 'Sua conta no Brizu: e-mail, telefone, datas de acesso, nome, idioma e preferências de aviso.',
        'fichas', 'Seu cadastro em cada loja (ficha), como a loja o mantém. Uma ficha por loja.',
        'agendamentos', 'Agendamentos das suas fichas e os que você fez logado. "agendado_por_voce" = você marcou na ficha de outra pessoa: só os fatos do horário aparecem, nada da ficha dela.',
        'consentimentos', 'Autorizações registradas pelas lojas (tipo, documento, versão e datas).',
        'avaliacoes_nps', 'Suas notas e comentários nas pesquisas de satisfação.',
        'avaliacoes_das_lojas', 'Avaliações públicas que você escreveu.',
        'pagamentos', 'Pagamentos ligados às suas fichas: valores, forma, situação e datas.',
        'pacotes', 'Pacotes de sessões comprados.',
        'assinaturas', 'Planos de assinatura com as lojas.',
        'fidelidade', 'Movimentos de pontos e cashback.',
        'fila_de_espera', 'Pedidos de encaixe na fila de espera.',
        'canais', 'Onde você recebe avisos e suas chaves de acesso (sem credenciais).',
        'equipe', 'Seus vínculos como dona ou equipe de uma loja (sem dados de clientes da loja).',
        'pedidos_de_exclusao', 'Pedidos de exclusão da conta.',
        'anamnese', 'Respostas da sua ficha de saúde e estética, como cada loja registrou.',
        'fichas_tecnicas', 'Perfis, mapeamentos e atendimentos de cabelo, cílios, sobrancelha e unhas, alongamentos, histórico químico, fórmulas de cor e registros de procedimento, com as observações da loja sobre cada um.',
        'fotos', 'Fotos registradas pelas lojas. As de antes e depois guardadas no Brizu vêm com um link para baixar o arquivo, que vale por 24 horas a partir de "gerado_em"; depois disso, gere um arquivo novo.',
        'conversas_whatsapp', 'Suas conversas de WhatsApp com cada loja, com o texto das mensagens dos dois lados ("de": "voce" ou "loja"). Cada conversa traz as 2.000 mensagens mais recentes e o total ("mensagens_no_total"); para as mais antigas, peça à loja. As respostas automáticas da assistente Sofia aparecem como mensagens da loja. "analise_automatica" é a avaliação que o sistema faz da conversa para a loja.',
        'analises_da_sofia', 'O que a assistente Sofia calculou sobre você para a loja: perfil, saúde do relacionamento, previsões de retorno, oportunidades, recomendações e retornos recomendados.',
        'pedidos_lgpd', 'Pedidos que você fez a uma loja para apagar seus dados nela: situação, prazo de resposta e, se a loja recusou, o motivo.'),
      'pontuacao_de_confiabilidade', 'Número calculado automaticamente a partir de comparecimentos, cancelamentos e faltas na loja. Pode influenciar regras de agendamento da loja (por exemplo, exigir sinal). Você pode pedir revisão à loja (LGPD, art. 20).',
      'analises_automaticas', 'A "analise_automatica" das conversas e as "analises_da_sofia" são calculadas por sistema, a partir dos seus agendamentos e conversas, para ajudar a loja a lembrar você de voltar e a priorizar o atendimento. Não decidem sozinhas se você pode agendar. Você pode pedir à loja que explique ou revise qualquer uma (LGPD, art. 20).',
      'nao_incluido', pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object('categoria', 'Notas internas da loja',
          'motivo', 'Anotações que a equipe faz para uso interno (na ficha, no agendamento, no consentimento, na fila de espera e na fidelidade), os motivos de cancelamento escritos pela loja e as etiquetas, o responsável, a prioridade e o setor das conversas.'),
        pg_catalog.jsonb_build_object('categoria', 'Dados de outras pessoas',
          'motivo', 'Fichas de terceiros, inclusive a de quem você agendou, e quem da equipe fez cada registro.'),
        pg_catalog.jsonb_build_object('categoria', 'Credenciais e identificadores técnicos',
          'motivo', 'Chaves de aviso (push), tokens de aparelho, chaves de acesso, códigos de check-in e identificadores do provedor de pagamento e do WhatsApp: são segredos de entrega e cobrança, não dados sobre você.'),
        pg_catalog.jsonb_build_object('categoria', 'Arquivos de mídia das conversas',
          'motivo', 'Fotos, áudios e documentos trocados no WhatsApp. O arquivo recebido fica com o WhatsApp, cifrado e por pouco tempo; o enviado pela loja fica guardado por tempo limitado (de 14 a 90 dias, conforme o tipo). O tipo de cada mídia aparece na mensagem.',
          'como_pedir', 'Peça à loja, pelos contatos em "lojas".'),
        pg_catalog.jsonb_build_object('categoria', 'Arquivos das fotos que não estão no Brizu',
          'motivo', 'Fotos da ficha registradas pela loja e fotos de antes e depois cujo arquivo não está guardado na sua pasta, dentro da pasta da loja no Brizu: o registro aparece em "fotos", sem link.',
          'como_pedir', 'Peça à loja, pelos contatos em "lojas".'),
        pg_catalog.jsonb_build_object('categoria', 'Ações operacionais da assistente',
          'motivo', 'Tarefas que a Sofia executa no painel da loja (por exemplo, rascunhos e lembretes da equipe). O que ela calcula sobre você está em "analises_da_sofia" e o que ela respondeu está em "conversas_whatsapp".')),
      'lojas', v_lojas),
    'conta', v_conta,
    'fichas', v_fichas_json,
    'agendamentos', v_agendamentos,
    'consentimentos', v_consentimentos,
    'avaliacoes_nps', v_nps,
    'avaliacoes_das_lojas', v_avaliacoes,
    'pagamentos', v_pagamentos,
    'pacotes', v_pacotes,
    'assinaturas', v_assinaturas,
    'fidelidade', v_fidelidade,
    'fila_de_espera', v_fila,
    'canais', v_canais,
    'equipe', v_equipe,
    'pedidos_de_exclusao', v_exclusao,
    'anamnese', v_anamnese,
    'fichas_tecnicas', v_fichas_tecnicas,
    'fotos', v_fotos,
    'conversas_whatsapp', v_conversas,
    'analises_da_sofia', v_sofia,
    'pedidos_lgpd', v_pedidos_lgpd);

  -- registro do pedido: tamanho e contagens, nunca o conteúdo
  INSERT INTO public.platform_audit_log
    (action, actor_id, actor_email, target_user_id, metadata, ip_address, user_agent)
  VALUES (
    'lgpd.exportacao_dados', _user_id, v_email, _user_id,
    pg_catalog.jsonb_build_object(
      'versao', 2,
      'bytes', pg_catalog.octet_length(v_arquivo::text),
      'contagens', pg_catalog.jsonb_build_object(
        'fichas', pg_catalog.jsonb_array_length(v_fichas_json),
        'agendamentos', pg_catalog.jsonb_array_length(v_agendamentos),
        'consentimentos', pg_catalog.jsonb_array_length(v_consentimentos),
        'avaliacoes_nps', pg_catalog.jsonb_array_length(v_nps),
        'avaliacoes_das_lojas', pg_catalog.jsonb_array_length(v_avaliacoes),
        'pagamentos', pg_catalog.jsonb_array_length(v_pagamentos),
        'pacotes', pg_catalog.jsonb_array_length(v_pacotes),
        'assinaturas', pg_catalog.jsonb_array_length(v_assinaturas),
        'fidelidade', pg_catalog.jsonb_array_length(v_fidelidade),
        'fila_de_espera', pg_catalog.jsonb_array_length(v_fila),
        'anamnese', pg_catalog.jsonb_array_length(v_anamnese),
        'fotos', pg_catalog.jsonb_array_length(v_fotos),
        'conversas_whatsapp', pg_catalog.jsonb_array_length(v_conversas),
        'mensagens_whatsapp', v_qtd_mensagens,
        'pedidos_lgpd', pg_catalog.jsonb_array_length(v_pedidos_lgpd))),
    pg_catalog.left(_ip, 64),
    pg_catalog.left(_user_agent, 512));

  RETURN pg_catalog.jsonb_build_object('situacao', 'ok', 'arquivo', v_arquivo);
END;
$$;

COMMENT ON FUNCTION public.exportar_dados_do_titular(uuid, text, text) IS
  'LGPD art. 18 (formato 2, 20261124002590; pedidos às lojas desde 20261124002610): arquivo com os dados do titular _user_id, inclusive anamnese, fichas técnicas, fotos, conversas do WhatsApp e análises da Sofia (só os dele, só da loja da própria ficha; sem nota interna da ficha, credencial, id de provedor ou ficha alheia). Foto de antes e depois sai com "arquivo_interno" para a server fn trocar por link assinado. Limite de 3 por hora e registro em platform_audit_log (sem conteúdo) na mesma transação. Só service_role (server fn baixarMeusDados, id do JWT).';

-- CREATE OR REPLACE mantém a ACL; repetida aqui para o arquivo valer sozinho
REVOKE ALL ON FUNCTION public.exportar_dados_do_titular(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.exportar_dados_do_titular(uuid, text, text) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.exportar_dados_do_titular(uuid, text, text) TO service_role;

COMMIT;
