-- Grupos do cliente: incluir e remover numa transação só.
--
-- Antes, o diálogo "Grupos de <cliente>" (src/components/admin/client-groups-dialog.tsx)
-- fazia duas escritas soltas em client_group_members: um upsert dos grupos
-- marcados e um delete dos desmarcados. Se o delete falhava depois do upsert, a
-- tela tentava desfazer a inclusão com um terceiro delete; se esse também
-- falhasse (rede caída, sessão expirada), o cliente ficava com os grupos pela
-- metade. Além disso, nada no banco conferia que o grupo e o cliente eram da
-- loja do vínculo: a RLS só olha client_group_members.shop_id.
--
-- brizu_atualizar_grupos_do_cliente faz as duas coisas numa chamada (uma
-- transação: ou tudo, ou nada) e recusa, antes de escrever:
--   * quem não é da equipe da loja (is_shop_staff: dono, owner, admin, manager,
--     reception) ou loja sem escrita liberada (dz23_can_write);
--   * cliente que não é da loja;
--   * grupo a incluir que não é da loja ou está inativo;
--   * lista com item nulo ou o mesmo grupo para incluir e remover.
-- Continua sendo uma DIFERENÇA (o que incluir, o que remover), não "a lista
-- final": um grupo que outra aba mexeu e esta não tocou fica como está.
-- Incluir o que já existe e remover o que não existe não é erro (idempotente).
--
-- SECURITY INVOKER: roda com a sessão de quem chama, então a RLS de
-- client_group_members, client_groups e clients continua valendo por baixo das
-- conferências explícitas (que existem para dar erro claro, e não "zero linhas").
-- Devolve os grupos do cliente na loja depois da gravação.
--
-- Fora da RPC (escrita direta pela API, ou qualquer outro escritor):
--   * gatilho brizu_grupo_do_cliente_mesma_loja: grupo e cliente têm de ser da
--     loja do vínculo, no INSERT e no UPDATE;
--   * a política única "shop members" (qualquer membro gravava) vira leitura
--     para membros e escrita só para a equipe de gestão (is_shop_staff) com a
--     loja liberada no plano (dz23_can_write, também no DELETE);
--   * gatilho brizu_loja_fixa_com_grupos: cliente e grupo não mudam de loja
--     enquanto tiverem vínculos;
--   * a migração para se já houver vínculo misturando lojas (pré-voo, passo 4).

-- Transação explícita: LOCK TABLE e SET LOCAL só valem dentro de uma, e o CI
-- aplica cada arquivo com psql -f simples (sem a transação que o Supabase CLI
-- põe em volta). Nada aqui é proibido em transação.
BEGIN;

-- Antes de tudo: nenhum vínculo já gravado pode misturar lojas. Se houver, a
-- migração para (nada é aplicado) e o pré-voo (passo 4 de
-- docs/deploy/pre-voo-migracoes.sql) lista as linhas para corrigir à mão.
-- Trava as três tabelas contra escrita até o fim da migração: entre a conferência
-- abaixo e a criação dos gatilhos, nenhum escritor (ainda com a política antiga)
-- grava um vínculo misturando lojas nem troca a loja de cliente ou grupo.
-- Leituras continuam; a migração é curta. lock_timeout: se uma transação longa
-- segurar alguma das tabelas, a migração falha em 10 s (sem fila de escritas
-- atrás dela) e o deploy repete depois (docs/deploy/pre-voo.md).
SET LOCAL lock_timeout = '10s';
LOCK TABLE public.client_group_members, public.clients, public.client_groups
  IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE v_n bigint;
BEGIN
  SELECT count(*) INTO v_n
    FROM public.client_group_members m
   WHERE NOT EXISTS (SELECT 1 FROM public.client_groups g WHERE g.id = m.group_id AND g.shop_id = m.shop_id)
      OR NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.id = m.client_id AND c.shop_id = m.shop_id);
  IF v_n > 0 THEN
    RAISE EXCEPTION 'há % vínculo(s) de grupo com loja diferente da do cliente ou do grupo; rode o passo 4 do pré-voo e corrija antes', v_n;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.brizu_atualizar_grupos_do_cliente(
  p_shop_id uuid,
  p_client_id uuid,
  p_incluir uuid[],
  p_remover uuid[]
)
RETURNS uuid[]
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_incluir uuid[] := coalesce(p_incluir, ARRAY[]::uuid[]);
  v_remover uuid[] := coalesce(p_remover, ARRAY[]::uuid[]);
  v_resultado uuid[];
BEGIN
  IF p_shop_id IS NULL OR p_client_id IS NULL THEN
    RAISE EXCEPTION 'loja e cliente são obrigatórios' USING ERRCODE = '22023';
  END IF;

  IF NOT public.is_shop_staff(p_shop_id, auth.uid()) THEN
    RAISE EXCEPTION 'sem permissão para mudar os grupos de clientes desta loja'
      USING ERRCODE = '42501';
  END IF;

  IF NOT public.dz23_can_write(p_shop_id) THEN
    RAISE EXCEPTION 'a loja está sem escrita liberada no plano' USING ERRCODE = '42501';
  END IF;

  IF array_position(v_incluir, NULL) IS NOT NULL OR array_position(v_remover, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'lista de grupos com item vazio' USING ERRCODE = '22023';
  END IF;

  IF v_incluir && v_remover THEN
    RAISE EXCEPTION 'o mesmo grupo não pode ser incluído e removido ao mesmo tempo'
      USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.clients c WHERE c.id = p_client_id AND c.shop_id = p_shop_id
  ) THEN
    RAISE EXCEPTION 'o cliente não é desta loja' USING ERRCODE = 'P0001';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM unnest(v_incluir) AS g(id)
     WHERE NOT EXISTS (
       SELECT 1
         FROM public.client_groups cg
        WHERE cg.id = g.id AND cg.shop_id = p_shop_id AND cg.active
     )
  ) THEN
    RAISE EXCEPTION 'grupo que não é desta loja ou está inativo' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.client_group_members (shop_id, client_id, group_id)
  SELECT DISTINCT p_shop_id, p_client_id, g.id
    FROM unnest(v_incluir) AS g(id)
  ON CONFLICT (group_id, client_id) DO NOTHING;

  -- a chave única é (group_id, client_id), sem a loja: um vínculo antigo do
  -- mesmo par gravado com OUTRA loja faria o INSERT acima não gravar nada.
  -- Nesse caso, erro (nunca "salvo" sem o vínculo na loja pedida).
  IF EXISTS (
    SELECT 1
      FROM unnest(v_incluir) AS g(id)
     WHERE NOT EXISTS (
       SELECT 1 FROM public.client_group_members m
        WHERE m.shop_id = p_shop_id AND m.client_id = p_client_id AND m.group_id = g.id
     )
  ) THEN
    RAISE EXCEPTION 'vínculo do cliente com o grupo gravado em outra loja; corrija antes de salvar'
      USING ERRCODE = 'P0001';
  END IF;

  DELETE FROM public.client_group_members m
   WHERE m.shop_id = p_shop_id
     AND m.client_id = p_client_id
     AND m.group_id = ANY (v_remover);

  SELECT coalesce(array_agg(m.group_id ORDER BY m.group_id), ARRAY[]::uuid[])
    INTO v_resultado
    FROM public.client_group_members m
   WHERE m.shop_id = p_shop_id AND m.client_id = p_client_id;

  RETURN v_resultado;
END;
$$;

COMMENT ON FUNCTION public.brizu_atualizar_grupos_do_cliente(uuid, uuid, uuid[], uuid[]) IS
  'Inclui e remove grupos de um cliente numa transação só (equipe da loja; cliente e grupos da mesma loja). Devolve os grupos do cliente na loja.';

REVOKE ALL ON FUNCTION public.brizu_atualizar_grupos_do_cliente(uuid, uuid, uuid[], uuid[])
  FROM PUBLIC, anon, authenticated;
-- service_role recebe EXECUTE como toda rotina do corte, mas a RPC é de sessão de
-- usuário: sem auth.uid() o is_shop_staff recusa (não há uso no servidor).
GRANT EXECUTE ON FUNCTION public.brizu_atualizar_grupos_do_cliente(uuid, uuid, uuid[], uuid[])
  TO authenticated, service_role;

-- Integridade para QUALQUER escritor (RPC, PostgREST direto, service_role):
-- o vínculo só existe se o grupo e o cliente forem da mesma loja do vínculo.
-- SECURITY DEFINER só para ler client_groups e clients sem depender da RLS de
-- quem grava; não escreve nada.
CREATE OR REPLACE FUNCTION public.brizu_grupo_do_cliente_mesma_loja()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  -- FOR SHARE trava o cliente e o grupo até o fim da transação: uma troca de
  -- loja simultânea (UPDATE de shop_id, que pega trava de linha) espera este
  -- vínculo terminar e então o enxerga (brizu_loja_fixa_com_grupos recusa); ou,
  -- se ela veio antes, este SELECT espera e relê a loja nova (e recusa aqui).
  IF NOT EXISTS (
       SELECT 1 FROM public.client_groups g WHERE g.id = NEW.group_id AND g.shop_id = NEW.shop_id
          FOR SHARE)
     OR NOT EXISTS (
       SELECT 1 FROM public.clients c WHERE c.id = NEW.client_id AND c.shop_id = NEW.shop_id
          FOR SHARE) THEN
    RAISE EXCEPTION 'grupo, cliente e vínculo têm de ser da mesma loja' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_grupo_do_cliente_mesma_loja() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_grupo_do_cliente_mesma_loja() TO service_role;

DROP TRIGGER IF EXISTS brizu_grupo_do_cliente_mesma_loja ON public.client_group_members;
CREATE TRIGGER brizu_grupo_do_cliente_mesma_loja
  BEFORE INSERT OR UPDATE OF shop_id, client_id, group_id ON public.client_group_members
  FOR EACH ROW EXECUTE FUNCTION public.brizu_grupo_do_cliente_mesma_loja();

-- Escrita direta na tabela: só a equipe de gestão (a mesma régua da RPC). Antes,
-- uma política única deixava qualquer membro (inclusive profissional) gravar.
-- A leitura continua para os membros da loja.
DROP POLICY IF EXISTS "client_group_members shop members" ON public.client_group_members;
DROP POLICY IF EXISTS "client_group_members membros leem" ON public.client_group_members;
DROP POLICY IF EXISTS "client_group_members gestao inclui" ON public.client_group_members;
DROP POLICY IF EXISTS "client_group_members gestao altera" ON public.client_group_members;
DROP POLICY IF EXISTS "client_group_members gestao remove" ON public.client_group_members;
CREATE POLICY "client_group_members membros leem" ON public.client_group_members
  FOR SELECT TO authenticated USING (public.is_shop_member(shop_id, auth.uid()));
-- dz23_can_write também aqui: a RESTRICTIVE dz23_write_gate só cobre o WITH CHECK
-- (INSERT/UPDATE); sem isto o DELETE direto passaria com a loja sem plano.
CREATE POLICY "client_group_members gestao inclui" ON public.client_group_members
  FOR INSERT TO authenticated
  WITH CHECK (public.is_shop_staff(shop_id, auth.uid()) AND public.dz23_can_write(shop_id));
CREATE POLICY "client_group_members gestao altera" ON public.client_group_members
  FOR UPDATE TO authenticated
  USING (public.is_shop_staff(shop_id, auth.uid()) AND public.dz23_can_write(shop_id))
  WITH CHECK (public.is_shop_staff(shop_id, auth.uid()) AND public.dz23_can_write(shop_id));
CREATE POLICY "client_group_members gestao remove" ON public.client_group_members
  FOR DELETE TO authenticated
  USING (public.is_shop_staff(shop_id, auth.uid()) AND public.dz23_can_write(shop_id));

-- Nenhuma OUTRA política permissiva de escrita pode sobrar na tabela (permissivas
-- se somam por OR: uma de nome diferente, de instalação antiga, anularia a régua).
DO $$
DECLARE v_sobra text;
BEGIN
  SELECT string_agg(policyname, ', ') INTO v_sobra
    FROM pg_catalog.pg_policies
   WHERE schemaname = 'public' AND tablename = 'client_group_members'
     AND permissive = 'PERMISSIVE' AND cmd IN ('ALL', 'INSERT', 'UPDATE', 'DELETE')
     AND policyname NOT IN ('client_group_members gestao inclui',
                            'client_group_members gestao altera',
                            'client_group_members gestao remove');
  IF v_sobra IS NOT NULL THEN
    RAISE EXCEPTION 'client_group_members ainda tem política permissiva de escrita: %', v_sobra;
  END IF;
END $$;

-- A outra borda da mesma regra: cliente ou grupo não trocam de loja enquanto
-- tiverem vínculos (senão o vínculo fica numa loja e o cliente/grupo em outra).
CREATE OR REPLACE FUNCTION public.brizu_loja_fixa_com_grupos()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.shop_id IS DISTINCT FROM OLD.shop_id AND EXISTS (
       SELECT 1 FROM public.client_group_members m
        WHERE (TG_TABLE_NAME = 'clients' AND m.client_id = OLD.id)
           OR (TG_TABLE_NAME = 'client_groups' AND m.group_id = OLD.id)
     ) THEN
    RAISE EXCEPTION 'não dá para mudar a loja de % com vínculos de grupo', TG_TABLE_NAME
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_loja_fixa_com_grupos() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_loja_fixa_com_grupos() TO service_role;

DROP TRIGGER IF EXISTS brizu_loja_fixa_com_grupos ON public.clients;
CREATE TRIGGER brizu_loja_fixa_com_grupos
  BEFORE UPDATE OF shop_id ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.brizu_loja_fixa_com_grupos();
DROP TRIGGER IF EXISTS brizu_loja_fixa_com_grupos ON public.client_groups;
CREATE TRIGGER brizu_loja_fixa_com_grupos
  BEFORE UPDATE OF shop_id ON public.client_groups
  FOR EACH ROW EXECUTE FUNCTION public.brizu_loja_fixa_com_grupos();

COMMIT;
