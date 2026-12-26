-- Prova da migração 20261124001850 (brizu_atualizar_grupos_do_cliente).
-- A RPC é CHAMADA como anon, como usuário de fora, como profissional da loja e
-- como o dono, e a prova confere o que ficou gravado em client_group_members:
--   * incluir e remover na mesma chamada; incluir o que já existe e remover o
--     que não existe não é erro;
--   * se a remoção falha DEPOIS da inclusão, nada fica gravado (uma transação);
--   * recusa (sem gravar nada): anon, alguém de fora, profissional (não é da
--     equipe de gestão), cliente de outra loja, grupo de outra loja (pedidos
--     por quem é da gestão das DUAS lojas), grupo inativo, o mesmo grupo para
--     incluir e remover, item nulo;
--   * remover um grupo de outra loja não mexe em nada da outra loja;
--   * escrita DIRETA na tabela (fora da RPC): grupo ou cliente de outra loja e
--     mudar a loja de um vínculo são recusados pelo gatilho; profissional não
--     grava nem apaga;
--   * vínculo antigo do mesmo par gravado em outra loja: a RPC dá erro em vez
--     de "salvar" sem o vínculo;
--   * cliente e grupo com vínculos não mudam de loja.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
BEGIN;

-- Cenário (como postgres): duas lojas com dono e escrita liberada; na loja A,
-- um cliente, três grupos ativos (g1, g2, g3) e um inativo; na loja B, um
-- cliente e um grupo (com o cliente de B dentro dele). O dono de A também é
-- GERENTE da loja B: a RLS deixa ele ver o cliente e o grupo de B, então só as
-- conferências da RPC impedem misturar as lojas (é o caso que importa).
DO $$
DECLARE
  v_loja uuid; v_dono uuid; v_loja_b uuid; v_dono_b uuid;
  v_fora uuid; v_prof uuid;
  v_cli uuid; v_cli_b uuid; v_cli_a2 uuid;
  v_g1 uuid; v_g2 uuid; v_g3 uuid; v_ginativo uuid; v_gb uuid;
BEGIN
  SELECT s.id, s.owner_id INTO v_loja, v_dono FROM public.shops s
   WHERE s.owner_id IS NOT NULL AND public.dz23_can_write(s.id)
   ORDER BY s.created_at LIMIT 1;
  SELECT s.id, s.owner_id INTO v_loja_b, v_dono_b FROM public.shops s
   WHERE s.owner_id IS NOT NULL AND s.owner_id <> v_dono AND s.id <> v_loja
     AND public.dz23_can_write(s.id)
     AND NOT public.is_shop_member(v_loja, s.owner_id)
   ORDER BY s.created_at LIMIT 1;
  IF v_loja IS NULL OR v_loja_b IS NULL THEN
    RAISE EXCEPTION 'pré-condição: faltam duas lojas com dono e escrita liberada no banco local';
  END IF;
  SELECT u.id INTO v_fora FROM auth.users u
   WHERE u.id NOT IN (v_dono, v_dono_b) AND NOT public.is_shop_member(v_loja, u.id) LIMIT 1;
  SELECT u.id INTO v_prof FROM auth.users u
   WHERE u.id NOT IN (v_dono, v_dono_b, v_fora)
     AND NOT EXISTS (SELECT 1 FROM public.shop_members m WHERE m.shop_id = v_loja AND m.user_id = u.id)
   LIMIT 1;
  IF v_fora IS NULL OR v_prof IS NULL THEN
    RAISE EXCEPTION 'pré-condição: faltam usuários alheios à loja no banco local';
  END IF;
  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja, v_prof, 'professional');
  IF public.is_shop_staff(v_loja, v_prof) OR NOT public.is_shop_member(v_loja, v_prof) THEN
    RAISE EXCEPTION 'pré-condição: o profissional deveria ser membro e não ser da equipe de gestão';
  END IF;

  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja, 'Cliente Grupos A', '5511900001850') RETURNING id INTO v_cli;
  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja_b, 'Cliente Grupos B', '5511900001851') RETURNING id INTO v_cli_b;
  INSERT INTO public.client_groups (shop_id, name) VALUES (v_loja, 'prova-1850-g1') RETURNING id INTO v_g1;
  INSERT INTO public.client_groups (shop_id, name) VALUES (v_loja, 'prova-1850-g2') RETURNING id INTO v_g2;
  INSERT INTO public.client_groups (shop_id, name) VALUES (v_loja, 'prova-1850-g3') RETURNING id INTO v_g3;
  INSERT INTO public.client_groups (shop_id, name, active) VALUES (v_loja, 'prova-1850-inativo', false)
    RETURNING id INTO v_ginativo;
  INSERT INTO public.client_groups (shop_id, name) VALUES (v_loja_b, 'prova-1850-gb') RETURNING id INTO v_gb;
  INSERT INTO public.client_group_members (shop_id, client_id, group_id) VALUES (v_loja_b, v_cli_b, v_gb);
  -- outro cliente da loja A já no g1: remover g1 do cliente da prova não o tira
  INSERT INTO public.clients (shop_id, name, phone)
  VALUES (v_loja, 'Cliente Grupos A2', '5511900001852') RETURNING id INTO v_cli_a2;
  INSERT INTO public.client_group_members (shop_id, client_id, group_id) VALUES (v_loja, v_cli_a2, v_g1);
  PERFORM set_config('brizu_teste.cli_a2', v_cli_a2::text, true);

  INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (v_loja_b, v_dono, 'manager');
  IF NOT public.is_shop_staff(v_loja_b, v_dono) THEN
    RAISE EXCEPTION 'pré-condição: o dono de A deveria ser da equipe de gestão de B';
  END IF;

  PERFORM set_config('brizu_teste.loja', v_loja::text, true);
  PERFORM set_config('brizu_teste.loja_b', v_loja_b::text, true);
  PERFORM set_config('brizu_teste.dono', v_dono::text, true);
  PERFORM set_config('brizu_teste.fora', v_fora::text, true);
  PERFORM set_config('brizu_teste.prof', v_prof::text, true);
  PERFORM set_config('brizu_teste.cli', v_cli::text, true);
  PERFORM set_config('brizu_teste.cli_b', v_cli_b::text, true);
  PERFORM set_config('brizu_teste.g1', v_g1::text, true);
  PERFORM set_config('brizu_teste.g2', v_g2::text, true);
  PERFORM set_config('brizu_teste.g3', v_g3::text, true);
  PERFORM set_config('brizu_teste.ginativo', v_ginativo::text, true);
  PERFORM set_config('brizu_teste.gb', v_gb::text, true);
END $$;

-- grupos do cliente da loja A, lidos como postgres (sem RLS)
CREATE FUNCTION pg_temp.grupos() RETURNS uuid[] LANGUAGE sql AS $$
  SELECT coalesce(array_agg(group_id ORDER BY group_id), ARRAY[]::uuid[])
    FROM public.client_group_members
   WHERE client_id = current_setting('brizu_teste.cli')::uuid
     AND shop_id = current_setting('brizu_teste.loja')::uuid;
$$;
CREATE FUNCTION pg_temp.ids(VARIADIC x text[]) RETURNS uuid[] LANGUAGE sql AS $$
  SELECT coalesce(array_agg(current_setting('brizu_teste.' || n)::uuid ORDER BY current_setting('brizu_teste.' || n)::uuid), ARRAY[]::uuid[])
    FROM unnest(x) n;
$$;
GRANT EXECUTE ON FUNCTION pg_temp.ids(text[]) TO anon, authenticated;

-- 1) ACL: anon (e PUBLIC) não executam; authenticated executa. E anon chamando
-- de fato é barrado.
DO $$ BEGIN
  IF has_function_privilege('anon', 'public.brizu_atualizar_grupos_do_cliente(uuid, uuid, uuid[], uuid[])', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.brizu_atualizar_grupos_do_cliente(uuid, uuid, uuid[], uuid[])', 'EXECUTE') THEN
    RAISE EXCEPTION 'FALHOU: ACL da RPC errada';
  END IF;
END $$;
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SET LOCAL ROLE anon;
DO $$
BEGIN
  PERFORM public.brizu_atualizar_grupos_do_cliente(
    current_setting('brizu_teste.loja')::uuid, current_setting('brizu_teste.cli')::uuid,
    ARRAY[current_setting('brizu_teste.g1')::uuid], NULL);
  RAISE EXCEPTION 'FALHOU: anon executou a RPC';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
RESET ROLE;

-- 2) alguém de fora e 3) profissional da loja: recusados
DO $$
DECLARE u text;
BEGIN
  FOREACH u IN ARRAY ARRAY['fora', 'prof'] LOOP
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', current_setting('brizu_teste.' || u), 'role', 'authenticated')::text, true);
    SET LOCAL ROLE authenticated;
    BEGIN
      PERFORM public.brizu_atualizar_grupos_do_cliente(
        current_setting('brizu_teste.loja')::uuid, current_setting('brizu_teste.cli')::uuid,
        ARRAY[current_setting('brizu_teste.g1')::uuid], NULL);
      RAISE EXCEPTION 'FALHOU: % mudou os grupos', u;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    RESET ROLE;
  END LOOP;
END $$;
DO $$ BEGIN
  IF cardinality(pg_temp.grupos()) <> 0 THEN RAISE EXCEPTION 'FALHOU: recusa gravou grupo'; END IF;
END $$;

-- 4) o dono: inclui g1 e g2; depois inclui g3 e remove g1 na MESMA chamada
SELECT set_config('request.jwt.claims',
  json_build_object('sub', current_setting('brizu_teste.dono'), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE r uuid[];
BEGIN
  r := public.brizu_atualizar_grupos_do_cliente(
    current_setting('brizu_teste.loja')::uuid, current_setting('brizu_teste.cli')::uuid,
    pg_temp.ids('g1', 'g2'), ARRAY[]::uuid[]);
  IF r IS DISTINCT FROM pg_temp.ids('g1', 'g2') THEN
    RAISE EXCEPTION 'FALHOU: inclusão devolveu %', r;
  END IF;
  r := public.brizu_atualizar_grupos_do_cliente(
    current_setting('brizu_teste.loja')::uuid, current_setting('brizu_teste.cli')::uuid,
    pg_temp.ids('g3'), pg_temp.ids('g1'));
  IF r IS DISTINCT FROM pg_temp.ids('g2', 'g3') THEN
    RAISE EXCEPTION 'FALHOU: troca devolveu %', r;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.client_group_members
                  WHERE group_id = current_setting('brizu_teste.g1')::uuid
                    AND client_id = current_setting('brizu_teste.cli_a2')::uuid) THEN
    RAISE EXCEPTION 'FALHOU: remover g1 do cliente tirou outro cliente do g1';
  END IF;
  -- 5) idempotente: incluir o que já existe (g2, repetido) e remover o que não existe (g1)
  r := public.brizu_atualizar_grupos_do_cliente(
    current_setting('brizu_teste.loja')::uuid, current_setting('brizu_teste.cli')::uuid,
    pg_temp.ids('g2', 'g2'), pg_temp.ids('g1'));
  IF r IS DISTINCT FROM pg_temp.ids('g2', 'g3') THEN
    RAISE EXCEPTION 'FALHOU: repetição devolveu %', r;
  END IF;
END $$;

-- 6) recusas do dono: nada muda (continua g2 e g3)
DO $$
DECLARE
  caso text;
  v_incluir uuid[];
  v_remover uuid[];
  v_cliente uuid;
  v_esperado text;
BEGIN
  FOR caso IN SELECT unnest(ARRAY['outra_loja', 'inativo', 'cliente_b', 'sobreposto', 'nulo']) LOOP
    v_cliente := current_setting('brizu_teste.cli')::uuid;
    v_remover := pg_temp.ids('g2');
    v_esperado := 'grupo que não é desta loja ou está inativo';
    CASE caso
      WHEN 'outra_loja' THEN v_incluir := pg_temp.ids('gb');
      WHEN 'inativo' THEN v_incluir := pg_temp.ids('ginativo');
      WHEN 'cliente_b' THEN
        v_incluir := pg_temp.ids('g1');
        v_cliente := current_setting('brizu_teste.cli_b')::uuid;
        v_esperado := 'o cliente não é desta loja';
      WHEN 'sobreposto' THEN
        v_incluir := pg_temp.ids('g1');
        v_remover := pg_temp.ids('g1');
        v_esperado := 'o mesmo grupo não pode ser incluído e removido ao mesmo tempo';
      WHEN 'nulo' THEN
        v_incluir := ARRAY[current_setting('brizu_teste.g1')::uuid, NULL];
        v_esperado := 'lista de grupos com item vazio';
    END CASE;
    BEGIN
      PERFORM public.brizu_atualizar_grupos_do_cliente(
        current_setting('brizu_teste.loja')::uuid, v_cliente, v_incluir, v_remover);
      RAISE EXCEPTION 'FALHOU: caso % foi aceito', caso;
    EXCEPTION WHEN OTHERS THEN
      IF SQLERRM <> v_esperado THEN
        RAISE EXCEPTION 'FALHOU: caso % deu "%" (esperado "%")', caso, SQLERRM, v_esperado;
      END IF;
    END;
  END LOOP;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF pg_temp.grupos() IS DISTINCT FROM pg_temp.ids('g2', 'g3') THEN
    RAISE EXCEPTION 'FALHOU: uma recusa mudou os grupos: %', pg_temp.grupos();
  END IF;
END $$;

-- 7) remover o grupo da loja B, pedindo na loja A: a loja B fica intacta
SET LOCAL ROLE authenticated;
SELECT public.brizu_atualizar_grupos_do_cliente(
  current_setting('brizu_teste.loja')::uuid, current_setting('brizu_teste.cli')::uuid,
  ARRAY[]::uuid[], pg_temp.ids('gb')) IS NOT NULL AS ok_remover_alheio \gset
RESET ROLE;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.client_group_members
                  WHERE group_id = current_setting('brizu_teste.gb')::uuid
                    AND client_id = current_setting('brizu_teste.cli_b')::uuid) THEN
    RAISE EXCEPTION 'FALHOU: o vínculo da loja B sumiu';
  END IF;
END $$;

-- 8) ATOMICIDADE: a remoção falha depois da inclusão (gatilho que derruba o
-- DELETE, criado aqui e desfeito no ROLLBACK). A inclusão de g1 NÃO pode ficar.
CREATE FUNCTION pg_temp.derruba_delete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'falha simulada na remoção'; END $$;
CREATE TRIGGER prova_1850_derruba_delete BEFORE DELETE ON public.client_group_members
  FOR EACH ROW EXECUTE FUNCTION pg_temp.derruba_delete();
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  BEGIN
    PERFORM public.brizu_atualizar_grupos_do_cliente(
      current_setting('brizu_teste.loja')::uuid, current_setting('brizu_teste.cli')::uuid,
      pg_temp.ids('g1'), pg_temp.ids('g2'));
    RAISE EXCEPTION 'FALHOU: a remoção derrubada não deu erro';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'falha simulada na remoção' THEN RAISE; END IF;
  END;
END $$;
RESET ROLE;
DROP TRIGGER prova_1850_derruba_delete ON public.client_group_members;
DO $$ BEGIN
  IF pg_temp.grupos() IS DISTINCT FROM pg_temp.ids('g2', 'g3') THEN
    RAISE EXCEPTION 'FALHOU: ficou pela metade depois da remoção falhar: %', pg_temp.grupos();
  END IF;
END $$;

-- 9) escrita DIRETA na tabela, como o dono (gerente das duas lojas): o gatilho
-- recusa misturar lojas; e o profissional não grava nem apaga
SET LOCAL ROLE authenticated;
DO $$
DECLARE caso text;
BEGIN
  FOREACH caso IN ARRAY ARRAY['cliente_b', 'grupo_b', 'mover'] LOOP
    BEGIN
      CASE caso
        WHEN 'cliente_b' THEN
          INSERT INTO public.client_group_members (shop_id, client_id, group_id) VALUES (
            current_setting('brizu_teste.loja')::uuid, current_setting('brizu_teste.cli_b')::uuid,
            current_setting('brizu_teste.g1')::uuid);
        WHEN 'grupo_b' THEN
          INSERT INTO public.client_group_members (shop_id, client_id, group_id) VALUES (
            current_setting('brizu_teste.loja')::uuid, current_setting('brizu_teste.cli')::uuid,
            current_setting('brizu_teste.gb')::uuid);
        WHEN 'mover' THEN
          UPDATE public.client_group_members SET shop_id = current_setting('brizu_teste.loja_b')::uuid
           WHERE client_id = current_setting('brizu_teste.cli')::uuid
             AND group_id = current_setting('brizu_teste.g2')::uuid;
      END CASE;
      RAISE EXCEPTION 'FALHOU: escrita direta % aceita', caso;
    EXCEPTION WHEN check_violation THEN NULL;
    END;
  END LOOP;
END $$;
RESET ROLE;
SELECT set_config('request.jwt.claims',
  json_build_object('sub', current_setting('brizu_teste.prof'), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  BEGIN
    INSERT INTO public.client_group_members (shop_id, client_id, group_id) VALUES (
      current_setting('brizu_teste.loja')::uuid, current_setting('brizu_teste.cli')::uuid,
      current_setting('brizu_teste.g1')::uuid);
    RAISE EXCEPTION 'FALHOU: profissional gravou vínculo direto';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  DELETE FROM public.client_group_members
   WHERE shop_id = current_setting('brizu_teste.loja')::uuid
     AND client_id = current_setting('brizu_teste.cli')::uuid;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF pg_temp.grupos() IS DISTINCT FROM pg_temp.ids('g2', 'g3') THEN
    RAISE EXCEPTION 'FALHOU: escrita direta mudou os grupos: %', pg_temp.grupos();
  END IF;
END $$;

-- 10) vínculo ANTIGO incoerente (de antes do gatilho): o par (g1, cliente)
-- gravado com a loja B, montado como postgres com o gatilho desligado só para
-- essa linha. Incluir g1 pela RPC na loja A tem de dar erro, não "salvar" sem
-- o vínculo.
ALTER TABLE public.client_group_members DISABLE TRIGGER brizu_grupo_do_cliente_mesma_loja;
INSERT INTO public.client_group_members (shop_id, client_id, group_id)
VALUES (current_setting('brizu_teste.loja_b')::uuid, current_setting('brizu_teste.cli')::uuid,
        current_setting('brizu_teste.g1')::uuid);
ALTER TABLE public.client_group_members ENABLE TRIGGER brizu_grupo_do_cliente_mesma_loja;
SELECT set_config('brizu_teste.cli_legado', current_setting('brizu_teste.cli'), true);
SELECT set_config('brizu_teste.g_legado', current_setting('brizu_teste.g1'), true);
SELECT set_config('request.jwt.claims',
  json_build_object('sub', current_setting('brizu_teste.dono'), 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  BEGIN
    PERFORM public.brizu_atualizar_grupos_do_cliente(
      current_setting('brizu_teste.loja')::uuid, current_setting('brizu_teste.cli_legado')::uuid,
      pg_temp.ids('g_legado'), ARRAY[]::uuid[]);
    RAISE EXCEPTION 'FALHOU: vínculo legado de outra loja virou "salvo"';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'vínculo do cliente com o grupo gravado em outra loja; corrija antes de salvar' THEN
      RAISE;
    END IF;
  END;
END $$;
RESET ROLE;
DELETE FROM public.client_group_members
 WHERE shop_id = current_setting('brizu_teste.loja_b')::uuid
   AND client_id = current_setting('brizu_teste.cli')::uuid;

-- 11) cliente e grupo com vínculos não mudam de loja (nem como postgres, nem
-- como gestão das duas lojas); sem vínculos, mudam
DO $$
DECLARE v_livre uuid;
BEGIN
  BEGIN
    UPDATE public.clients SET shop_id = current_setting('brizu_teste.loja_b')::uuid
     WHERE id = current_setting('brizu_teste.cli')::uuid;
    RAISE EXCEPTION 'FALHOU: cliente com grupos mudou de loja';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE public.client_groups SET shop_id = current_setting('brizu_teste.loja_b')::uuid
     WHERE id = current_setting('brizu_teste.g2')::uuid;
    RAISE EXCEPTION 'FALHOU: grupo com vínculos mudou de loja';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  INSERT INTO public.client_groups (shop_id, name)
  VALUES (current_setting('brizu_teste.loja')::uuid, 'prova-1850-livre') RETURNING id INTO v_livre;
  UPDATE public.client_groups SET shop_id = current_setting('brizu_teste.loja_b')::uuid WHERE id = v_livre;
END $$;
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  UPDATE public.client_groups SET shop_id = current_setting('brizu_teste.loja_b')::uuid
   WHERE id = current_setting('brizu_teste.g3')::uuid;
  RAISE EXCEPTION 'FALHOU: gestão mudou a loja de grupo com vínculos';
EXCEPTION WHEN check_violation THEN NULL;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF pg_temp.grupos() IS DISTINCT FROM pg_temp.ids('g2', 'g3') THEN
    RAISE EXCEPTION 'FALHOU: os grupos mudaram no fim: %', pg_temp.grupos();
  END IF;
  RAISE NOTICE 'grupos do cliente atômicos OK';
END $$;

ROLLBACK;
