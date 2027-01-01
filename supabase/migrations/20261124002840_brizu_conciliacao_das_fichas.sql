-- R40, F23 passo 3 (fatia 1 de 2): a dona resolve, pelo painel, as fichas que a
-- forma canônica do telefone (20261124002390) e a troca verificada
-- (20261124002420) mandaram para a conciliação.
--
-- 1. Revisão automática dos grupos abertos: um gatilho em public.clients revê
--    os grupos de uma ficha sempre que o telefone ou a marca de conciliação dela
--    muda, ou quando ela é apagada. Vale para qualquer caminho (o painel, a
--    troca verificada, a anonimização da LGPD, o servidor). Um grupo fecha
--    quando já não há problema:
--      - 'invalido': a ficha sumiu ou ganhou um telefone válido (o gatilho a01
--        só aceita número do Brasil e tira a marca);
--      - 'duplicada' e 'troca_conflito': entre as fichas vivas do grupo, nenhum
--        número se repete (ou sobrou uma ficha só).
--    Ficha viva = existe, é da loja do grupo e não foi anonimizada. O id órfão
--    no array (client_ids não tem chave estrangeira) é ignorado.
--    Titular apagada com irmãs marcadas: a primeira irmã viva perde a marca e
--    vira a titular, se nenhuma outra ficha da loja sem marca já tiver o
--    número (BAIXO do DeepSeek, rodada 4 da 2390).
-- 2. public.brizu_ficha_corrigir_telefone(ficha, telefone): só a gestão da loja
--    (dona, admin, gerente), só com a loja aceitando escrita. Grava o número
--    (o a01 normaliza, recusa fora do padrão e tira a marca) e devolve erro
--    próprio para número inválido, igual ao atual e já cadastrado em outra
--    ficha, em vez do 23505 cru.
-- 3. public.brizu_conciliacao_da_loja(loja): os grupos abertos da loja com as
--    fichas vivas (nome, telefone, marca, titular, atendimentos concluídos,
--    última visita), só para a gestão. Telefone inteiro: a gestão já vê a ficha
--    (decisão do orquestrador, 2026-12-17).
-- 4. Achar os grupos abertos de uma ficha usa índice (GIN parcial). Não há
--    único por grupo aberto: a anonimização da LGPD (20261124002620) tira o id
--    da ficha dos arrays e pode deixar dois grupos iguais; a revisão fecha o
--    que ficar sem problema.
-- 5. Varredura única: os grupos abertos de antes passam pela revisão (fecha os
--    que ficaram órfãos ou com uma ficha só).
-- 6. O grupo que perde uma ficha: a anonimização da LGPD (20261124002620) tira
--    o id do array ANTES de anonimizar a ficha, e o gatilho da ficha já não acha
--    o grupo. Um gatilho adiado (fim da transação, com a anonimização
--    terminada) revê o grupo que perdeu ficha. E a regra da 2390 "ao menos uma
--    ficha" passa a valer só para grupo aberto: anonimizar a única ficha de um
--    grupo 'invalido' estourava essa regra e a LGPD falhava; o grupo que fica
--    sem fichas fecha sozinho (achados do DeepSeek, rodada final).
--
-- Juntar fichas ("mesma pessoa") fica para um G0 próprio: 37 tabelas apontam
-- para clients(id).
--
-- Rollback: docs/deploy/rollback/20261124002840-desfaz-conciliacao-das-fichas.sql
-- Prova: tests/sql/conciliacao-das-fichas.sql
BEGIN;

-- 4. índice ----------------------------------------------------------------
CREATE INDEX IF NOT EXISTS clientes_telefone_conciliacao_fichas_idx
  ON public.clientes_telefone_conciliacao USING gin (client_ids)
  WHERE resolvido_em IS NULL;

-- 1. revisão dos grupos de uma ficha ----------------------------------------
-- guarda de reentrância: a transação que está revendo fica registrada aqui
-- (esquema privado; a sessão não forja, ao contrário de um parâmetro de
-- sessão: MÉDIO do Codex, rodada final)
CREATE UNLOGGED TABLE IF NOT EXISTS private.brizu_conciliacao_revendo (
  transacao text PRIMARY KEY
);
ALTER TABLE private.brizu_conciliacao_revendo OWNER TO postgres;
ALTER TABLE private.brizu_conciliacao_revendo ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.brizu_conciliacao_revendo FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_conciliacao_revendo IS
  'Brizu R40: transações no meio de uma revisão da conciliação (o gatilho de clients não revê de novo o que a revisão muda). Linha só dentro da transação.';

CREATE OR REPLACE FUNCTION private.brizu_conciliacao_tirar_marca(_ficha uuid, _loja uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_marcada boolean;
  v_fone text;
  v_nac text;
  v_dona uuid;
BEGIN
  -- tira a marca da ficha se ela é a única da loja com o número. Devolve:
  --   'livre'   ficha sem marca (ou fora do caso): nada a fazer
  --   'tirou'   a marca saiu
  --   'travada' outra transação está com a linha (SKIP LOCKED: nunca espera)
  --   'invalido' marcada com telefone fora do padrão
  --   'ocupado:<id>' o número é de outra ficha da loja sem marca (a dona)
  -- A ficha anonimizada (LGPD) tem telefone vazio e nunca ocupa número.
  SELECT c.telefone_em_conciliacao, c.phone
    INTO v_marcada, v_fone
    FROM public.clients AS c
   WHERE c.id = _ficha AND c.shop_id = _loja AND c.anonimizada_em IS NULL
     FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN CASE WHEN EXISTS (
      SELECT 1 FROM public.clients AS c
       WHERE c.id = _ficha AND c.shop_id = _loja AND c.anonimizada_em IS NULL)
      THEN 'travada' ELSE 'livre' END;
  END IF;
  IF NOT v_marcada THEN
    RETURN 'livre';
  END IF;
  IF NOT private.brizu_fone_nacional_valido(v_fone) THEN
    RETURN 'invalido';
  END IF;
  v_nac := private.brizu_cadastro_fone_nacional(v_fone);
  SELECT o.id INTO v_dona
    FROM public.clients AS o
   WHERE o.shop_id = _loja
     AND o.id <> _ficha
     AND NOT o.telefone_em_conciliacao
     AND o.anonimizada_em IS NULL
     AND private.brizu_cadastro_fone_nacional(o.phone) = v_nac
   LIMIT 1;
  IF FOUND THEN
    RETURN 'ocupado:' || v_dona::text;
  END IF;
  BEGIN
    UPDATE public.clients SET telefone_em_conciliacao = false WHERE id = _ficha;
  EXCEPTION WHEN unique_violation THEN
    -- outra gravação tomou o número no meio do caminho: a dona aparece na
    -- próxima revisão; por ora a ficha segue marcada
    RETURN 'travada';
  END;
  RETURN 'tirou';
END;
$$;

COMMENT ON FUNCTION private.brizu_conciliacao_tirar_marca(uuid, uuid) IS
  'Brizu R40 (20261124002840): tira a marca de conciliação de uma ficha que ficou como a única da loja com o número e diz por que não tirou (livre, travada, invalido, ocupado:<id>). Só a revisão e a correção chamam.';
ALTER FUNCTION private.brizu_conciliacao_tirar_marca(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_conciliacao_tirar_marca(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- garante um grupo aberto para a ficha que segue marcada depois de fechar o
-- grupo dela: toda ficha marcada fica em algum grupo aberto (senão some da
-- tela marcada para sempre; achado ALTO do DeepSeek, rodada 3)
CREATE OR REPLACE FUNCTION private.brizu_conciliacao_garantir_grupo(_ficha uuid, _loja uuid, _situacao text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_dona uuid;
BEGIN
  IF _situacao = 'invalido' THEN
    IF NOT EXISTS (SELECT 1 FROM public.clientes_telefone_conciliacao
                    WHERE resolvido_em IS NULL AND shop_id = _loja AND motivo = 'invalido'
                      AND client_ids @> ARRAY[_ficha]) THEN
      INSERT INTO public.clientes_telefone_conciliacao (shop_id, motivo, client_ids, titular_id)
      VALUES (_loja, 'invalido', ARRAY[_ficha], NULL);
    END IF;
  ELSIF _situacao LIKE 'ocupado:%' THEN
    v_dona := substr(_situacao, 9)::uuid;
    -- titular_id aponta para a dona: a chave estrangeira trava a linha dela
    -- (FOR KEY SHARE); com a dona presa por outra transação, não espera
    PERFORM 1 FROM public.clients WHERE id = v_dona FOR KEY SHARE SKIP LOCKED;
    IF NOT FOUND THEN
      RETURN false;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.clientes_telefone_conciliacao
                    WHERE resolvido_em IS NULL AND shop_id = _loja
                      AND motivo IN ('duplicada', 'troca_conflito')
                      AND client_ids @> ARRAY[v_dona, _ficha]) THEN
      INSERT INTO public.clientes_telefone_conciliacao (shop_id, motivo, client_ids, titular_id)
      VALUES (_loja, 'duplicada', ARRAY[v_dona, _ficha], v_dona);
    END IF;
  END IF;
  RETURN true;
END;
$$;

COMMENT ON FUNCTION private.brizu_conciliacao_garantir_grupo(uuid, uuid, text) IS
  'Brizu R40 (20261124002840): grupo aberto para a ficha que segue marcada (inválida, ou com o número de outra ficha sem marca). Só a revisão chama.';
ALTER FUNCTION private.brizu_conciliacao_garantir_grupo(uuid, uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_conciliacao_garantir_grupo(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;

-- versão anterior desta migração (só em bancos de desenvolvimento): sem ela a
-- chamada rever(ficha) ficaria ambígua
DROP FUNCTION IF EXISTS private.brizu_conciliacao_rever(uuid);
DROP FUNCTION IF EXISTS private.brizu_conciliacao_rever(uuid, boolean);
CREATE OR REPLACE FUNCTION private.brizu_conciliacao_rever(
  _ficha uuid, _sem_esperar boolean DEFAULT false, _loja uuid DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  g record;
  v_loja uuid;
  v_vivas uuid[];
  v_repetido boolean;
  v_nova uuid;
  v_f uuid;
  v_r text;
  v_travada boolean;
  v_promovidas uuid[] := '{}';
  v_p uuid;
  v_n integer;
  v_dono boolean;
  v_alvo uuid;
BEGIN
  -- só os grupos da loja da ficha (ou da loja dada): a revisão nunca pega a
  -- trava de uma segunda loja depois da primeira, nem na recursão das fichas
  -- promovidas (alto do Codex). Ficha apagada sem loja dada (a varredura da
  -- migração, um id órfão): todas as lojas que a citam
  v_alvo := coalesce(_loja, (SELECT c.shop_id FROM public.clients AS c WHERE c.id = _ficha));
  -- uma revisão por loja de cada vez (trava da transação): duas revisões não
  -- trancam grupos em ordens diferentes; a ficha de outra pessoa nunca é
  -- esperada (SKIP LOCKED em brizu_conciliacao_tirar_marca; travada, o grupo
  -- fica aberto)
  FOR v_loja IN
    SELECT DISTINCT k.shop_id
      FROM public.clientes_telefone_conciliacao AS k
     WHERE k.resolvido_em IS NULL AND k.client_ids @> ARRAY[_ficha]
       AND (v_alvo IS NULL OR k.shop_id = v_alvo)
     ORDER BY k.shop_id
  LOOP
    -- _sem_esperar: quem já segura a linha de um grupo (a anonimização da
    -- LGPD, no fim da transação) ou quem só quer mostrar a lista não espera a
    -- trava da loja: espera invertida contra uma revisão em curso daria impasse
    -- (ALTO do DeepSeek). Ocupada, a revisão fica para a próxima abertura da lista
    IF _sem_esperar THEN
      IF NOT pg_try_advisory_xact_lock(hashtextextended('brizu-conciliacao:' || v_loja::text, 0)) THEN
        RETURN;
      END IF;
    ELSE
      PERFORM pg_advisory_xact_lock(hashtextextended('brizu-conciliacao:' || v_loja::text, 0));
    END IF;
  END LOOP;

  -- o gatilho não revê de novo o que esta revisão mesma muda (a ficha que perde
  -- a marca dispara o gatilho dela)
  INSERT INTO private.brizu_conciliacao_revendo (transacao)
  VALUES (pg_current_xact_id()::text)
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  v_dono := v_n = 1;

  FOR g IN
    SELECT k.*
      FROM public.clientes_telefone_conciliacao AS k
     WHERE k.resolvido_em IS NULL
       AND k.client_ids @> ARRAY[_ficha]
       AND (v_alvo IS NULL OR k.shop_id = v_alvo)
     ORDER BY k.criado_em, k.id
       -- grupo preso por outra transação (a anonimização da LGPD segura o
       -- grupo antes da ficha) não é esperado: fica para a próxima abertura da
       -- lista (MÉDIO do DeepSeek, rodada final)
       FOR UPDATE SKIP LOCKED
  LOOP
    -- as vivas, na ordem do grupo
    SELECT coalesce(array_agg(c.id ORDER BY u.ordem), '{}')
      INTO v_vivas
      FROM unnest(g.client_ids) WITH ORDINALITY AS u(id, ordem)
      JOIN public.clients AS c ON c.id = u.id
     WHERE c.shop_id = g.shop_id
       AND c.anonimizada_em IS NULL;

    IF g.motivo = 'invalido' THEN
      -- fecha quando não sobra ficha viva com telefone fora do padrão ou marcada
      IF NOT EXISTS (
           SELECT 1 FROM public.clients AS c
            WHERE c.id = ANY (v_vivas)
              AND (c.telefone_em_conciliacao OR NOT private.brizu_fone_nacional_valido(c.phone))) THEN
        UPDATE public.clientes_telefone_conciliacao
           SET resolvido_em = now(), resolvido_por = auth.uid()
         WHERE id = g.id;
      END IF;
      CONTINUE;
    END IF;

    -- 'duplicada': titular apagada (ou anonimizada): a primeira viva assume e,
    -- se ficou como a única da loja com o número, perde a marca
    v_travada := false;
    IF g.motivo = 'duplicada'
       AND (g.titular_id IS NULL OR NOT g.titular_id = ANY (v_vivas))
       AND cardinality(v_vivas) > 0 THEN
      v_nova := v_vivas[1];
      v_r := private.brizu_conciliacao_tirar_marca(v_nova, g.shop_id);
      IF v_r = 'travada' THEN
        -- titular_id apontaria para a ficha presa (a chave estrangeira esperaria
        -- a outra transação): o grupo fica como está para a próxima revisão
        v_travada := true;
      ELSE
        IF v_r = 'tirou' THEN
          v_promovidas := v_promovidas || v_nova;
        END IF;
        BEGIN
          UPDATE public.clientes_telefone_conciliacao SET titular_id = v_nova WHERE id = g.id;
        EXCEPTION WHEN foreign_key_violation THEN
          -- a ficha foi apagada no meio da revisão: o grupo fica para depois
          v_travada := true;
        END;
      END IF;
    END IF;

    -- ainda há número repetido entre as vivas?
    SELECT EXISTS (
      SELECT 1
        FROM public.clients AS c
       WHERE c.id = ANY (v_vivas)
         -- telefone vazio ou inválido não é "o mesmo número" (os nulos cairiam
         -- todos num grupo só do GROUP BY; MÉDIO do DeepSeek, rodada final)
         AND private.brizu_fone_nacional_valido(c.phone)
       GROUP BY private.brizu_cadastro_fone_nacional(c.phone)
      HAVING count(*) > 1)
      INTO v_repetido;
    IF NOT v_repetido AND NOT v_travada THEN
      -- as que ficaram marcadas: a única da loja com o número perde a marca
      -- (achado ALTO do DeepSeek, rodada 2); a inválida ou com o número de
      -- outra ficha vai para um grupo aberto próprio (rodada 3); a travada por
      -- outra transação deixa este grupo aberto, para a próxima revisão
      FOREACH v_f IN ARRAY v_vivas LOOP
        v_r := private.brizu_conciliacao_tirar_marca(v_f, g.shop_id);
        IF v_r = 'tirou' THEN
          v_promovidas := v_promovidas || v_f;
        ELSIF v_r = 'travada' THEN
          v_travada := true;
        ELSIF (v_r = 'invalido' OR v_r LIKE 'ocupado:%')
              AND NOT private.brizu_conciliacao_garantir_grupo(v_f, g.shop_id, v_r) THEN
          v_travada := true;
        END IF;
      END LOOP;
      -- nenhuma ficha marcada fica sem grupo aberto: se alguma viva segue
      -- marcada e não está em outro grupo aberto, este fica aberto (achado do
      -- Codex: não confiar só no motivo devolvido por tirar_marca)
      IF NOT v_travada AND EXISTS (
           SELECT 1
             FROM public.clients AS c
            WHERE c.id = ANY (v_vivas)
              AND c.telefone_em_conciliacao
              AND c.anonimizada_em IS NULL
              AND NOT EXISTS (
                SELECT 1 FROM public.clientes_telefone_conciliacao AS o
                 WHERE o.resolvido_em IS NULL AND o.id <> g.id
                   AND o.client_ids @> ARRAY[c.id])) THEN
        v_travada := true;
      END IF;
      IF NOT v_travada THEN
        UPDATE public.clientes_telefone_conciliacao
           SET resolvido_em = now(), resolvido_por = auth.uid()
         WHERE id = g.id;
      END IF;
    END IF;
  END LOOP;

  IF v_dono THEN
    DELETE FROM private.brizu_conciliacao_revendo WHERE transacao = pg_current_xact_id()::text;
  END IF;

  -- a ficha que perdeu a marca pode estar em outros grupos abertos: a guarda
  -- acima impediu o gatilho dela de revê-los, então a revisão faz isso agora
  -- (achado MÉDIO do Codex, rodada 1)
  FOREACH v_p IN ARRAY v_promovidas LOOP
    PERFORM private.brizu_conciliacao_rever(v_p, _sem_esperar);
  END LOOP;
END;
$$;

COMMENT ON FUNCTION private.brizu_conciliacao_rever(uuid, boolean, uuid) IS
  'Brizu R40 (20261124002840): revê os grupos abertos de conciliação de uma ficha e fecha os que já não têm problema. Só o gatilho de clients, a correção do telefone e a migração chamam.';
ALTER FUNCTION private.brizu_conciliacao_rever(uuid, boolean, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_conciliacao_rever(uuid, boolean, uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.brizu_ficha_rever_conciliacao()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.brizu_conciliacao_revendo
              WHERE transacao = pg_current_xact_id()::text) THEN
    RETURN NULL;
  END IF;
  -- a linha da ficha já está gravada: esperar a trava da loja agora seria a
  -- ordem invertida; ocupada, a revisão fica para a próxima abertura da lista
  IF TG_OP = 'DELETE' THEN
    PERFORM private.brizu_conciliacao_rever(OLD.id, true, OLD.shop_id);
  ELSE
    PERFORM private.brizu_conciliacao_rever(NEW.id, true, NEW.shop_id);
    IF NEW.shop_id IS DISTINCT FROM OLD.shop_id THEN
      PERFORM private.brizu_conciliacao_rever(NEW.id, true, OLD.shop_id);
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION private.brizu_ficha_rever_conciliacao() IS
  'Brizu R40: depois de mudar o telefone, a marca de conciliação ou a anonimização de uma ficha, ou de apagá-la, revê os grupos abertos dela.';
ALTER FUNCTION private.brizu_ficha_rever_conciliacao() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_ficha_rever_conciliacao() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS z_brizu_ficha_rever_conciliacao ON public.clients;
CREATE TRIGGER z_brizu_ficha_rever_conciliacao
  AFTER UPDATE OF phone, telefone_em_conciliacao, anonimizada_em, shop_id OR DELETE ON public.clients
  FOR EACH ROW EXECUTE FUNCTION private.brizu_ficha_rever_conciliacao();

-- 2. a gestão corrige o telefone de uma ficha --------------------------------
CREATE OR REPLACE FUNCTION public.brizu_ficha_corrigir_telefone(_ficha uuid, _telefone text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_loja uuid;
  v_atual text;
  v_marcada boolean;
  v_com_conta boolean;
  v_nac text;
  v_restricao text;
  v_m uuid;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao';
  END IF;
  -- a loja sem travar nada: quem não é da gestão não tranca a ficha de ninguém
  SELECT c.shop_id INTO v_loja
    FROM public.clients AS c
   WHERE c.id = _ficha AND c.anonimizada_em IS NULL;
  -- ficha de outra loja responde igual a ficha inexistente
  IF NOT FOUND OR public.is_shop_manager(v_loja, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao';
  END IF;
  IF public.dz23_can_write(v_loja) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'loja_somente_leitura';
  END IF;
  -- a trava da loja ANTES de travar a ficha e de gravar: a mesma ordem da
  -- revisão (trava da loja, depois as linhas); gravar primeiro e esperar a
  -- trava depois dava impasse contra uma revisão em curso (ALTO do DeepSeek)
  PERFORM pg_advisory_xact_lock(hashtextextended('brizu-conciliacao:' || v_loja::text, 0));
  SELECT c.phone, c.telefone_em_conciliacao,
         (c.auth_user_id IS NOT NULL OR c.user_id IS NOT NULL)
    INTO v_atual, v_marcada, v_com_conta
    FROM public.clients AS c
   WHERE c.id = _ficha AND c.shop_id = v_loja AND c.anonimizada_em IS NULL
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao';
  END IF;
  IF _telefone IS NULL OR NOT private.brizu_fone_nacional_valido(_telefone) THEN
    RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'telefone_invalido',
      HINT = 'Use um telefone do Brasil com DDD';
  END IF;
  v_nac := private.brizu_cadastro_fone_nacional(_telefone);
  IF private.brizu_fone_nacional_valido(v_atual)
     AND private.brizu_cadastro_fone_nacional(v_atual) = v_nac THEN
    IF v_marcada THEN
      -- marcada com o próprio número: se nenhuma outra ficha da loja sem marca
      -- tem ele, a dona confirma e a marca sai; se tem, o número é de outra
      IF private.brizu_conciliacao_tirar_marca(_ficha, v_loja) <> 'tirou' THEN
        RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'telefone_ja_cadastrado';
      END IF;
    END IF;
    RETURN; -- já é o número da ficha
  END IF;
  -- ficha ligada à conta do cliente: só o titular troca o número, com código
  -- (regra do R4, gatilho a0 da 20261124002250). A recusa vem aqui, explícita,
  -- e não só do gatilho (ALTO da sessão visual). Confirmar o próprio número,
  -- acima, não troca o telefone e segue permitido.
  IF v_com_conta THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'telefone_de_ficha_com_conta_exige_codigo';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.clients AS o
     WHERE o.shop_id = v_loja
       AND o.id <> _ficha
       AND NOT o.telefone_em_conciliacao
       AND o.anonimizada_em IS NULL
       AND private.brizu_cadastro_fone_nacional(o.phone) = v_nac) THEN
    RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'telefone_ja_cadastrado';
  END IF;
  BEGIN
    UPDATE public.clients SET phone = _telefone WHERE id = _ficha;
  EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS v_restricao = CONSTRAINT_NAME;
    -- outra gravação levou o número entre a conferência e a escrita; outra
    -- violação de unicidade sobe como veio
    IF v_restricao = 'clients_shop_fone_nacional_uniq' THEN
      RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'telefone_ja_cadastrado';
    END IF;
    RAISE;
  END;
  -- a própria ficha, com a trava da loja já em mãos (MÉDIO do Codex)
  PERFORM private.brizu_conciliacao_rever(_ficha, false, v_loja);
  -- as fichas marcadas com o número que esta ficha acabou de tomar: os grupos
  -- delas não contêm esta ficha e o gatilho não os alcança (MÉDIO do DeepSeek,
  -- rodada final); a revisão as leva a um grupo aberto com a nova dona
  FOR v_m IN
    SELECT o.id
      FROM public.clients AS o
     WHERE o.shop_id = v_loja
       AND o.id <> _ficha
       AND o.telefone_em_conciliacao
       AND o.anonimizada_em IS NULL
       AND private.brizu_cadastro_fone_nacional(o.phone) = v_nac
     ORDER BY o.id
  LOOP
    PERFORM private.brizu_conciliacao_rever(v_m, false, v_loja);
  END LOOP;
END;
$$;

COMMENT ON FUNCTION public.brizu_ficha_corrigir_telefone(uuid, text) IS
  'Brizu R40: a gestão da loja corrige o telefone de uma ficha sem conta de cliente (forma canônica pelo gatilho a01); erros: sem_permissao, loja_somente_leitura, telefone_invalido, telefone_de_ficha_com_conta_exige_codigo, telefone_ja_cadastrado.';
ALTER FUNCTION public.brizu_ficha_corrigir_telefone(uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.brizu_ficha_corrigir_telefone(uuid, text) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_ficha_corrigir_telefone(uuid, text) TO authenticated;

-- 3. os grupos abertos da loja, para a tela ----------------------------------
CREATE OR REPLACE FUNCTION public.brizu_conciliacao_da_loja(_loja uuid)
RETURNS TABLE (grupo uuid, motivo text, criado_em timestamptz, fichas jsonb)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_ficha uuid;
BEGIN
  IF auth.uid() IS NULL OR public.is_shop_manager(_loja, auth.uid()) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao';
  END IF;
  -- revisão sob demanda: um grupo que ficou aberto porque uma ficha estava
  -- presa por outra transação (SKIP LOCKED) é revisto quando a gestão abre a
  -- lista, e o que já não tem problema não aparece (MÉDIO do Codex, rodada de
  -- confirmação). Por isso a função não é STABLE: chamar por POST.
  FOR v_ficha IN
    SELECT k.client_ids[1]
      FROM public.clientes_telefone_conciliacao AS k
     WHERE k.shop_id = _loja AND k.resolvido_em IS NULL
       AND public.dz23_can_write(_loja) IS TRUE -- loja em modo de leitura: só mostra
     ORDER BY k.criado_em, k.id
  LOOP
    PERFORM private.brizu_conciliacao_rever(v_ficha, true, _loja);
  END LOOP;
  RETURN QUERY
  SELECT k.id, k.motivo, k.criado_em,
         jsonb_agg(jsonb_build_object(
           'id', c.id,
           'nome', c.name,
           'telefone', c.phone,
           'marcada', c.telefone_em_conciliacao,
           'titular', c.id IS NOT DISTINCT FROM k.titular_id,
           'arquivada', c.archived_at IS NOT NULL,
           'atendimentos', coalesce(c.total_completed, 0),
           'ultima_visita', (SELECT max(a.starts_at) FROM public.appointments AS a
                              WHERE a.client_id = c.id AND a.status = 'completed')
         ) ORDER BY u.ordem)
    FROM public.clientes_telefone_conciliacao AS k
    CROSS JOIN LATERAL unnest(k.client_ids) WITH ORDINALITY AS u(id, ordem)
    JOIN public.clients AS c
      ON c.id = u.id AND c.shop_id = k.shop_id AND c.anonimizada_em IS NULL
   WHERE k.shop_id = _loja AND k.resolvido_em IS NULL
   GROUP BY k.id, k.motivo, k.criado_em
   ORDER BY k.criado_em, k.id;
END;
$$;

COMMENT ON FUNCTION public.brizu_conciliacao_da_loja(uuid) IS
  'Brizu R40: grupos abertos de conciliação da loja com as fichas vivas, só para a gestão (dona, admin, gerente).';
ALTER FUNCTION public.brizu_conciliacao_da_loja(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.brizu_conciliacao_da_loja(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_conciliacao_da_loja(uuid) TO authenticated;

-- 6. o grupo que perde uma ficha ---------------------------------------------
-- a regra da 2390 é o CHECK da coluna client_ids (nome automático do Postgres)
ALTER TABLE public.clientes_telefone_conciliacao
  DROP CONSTRAINT IF EXISTS clientes_telefone_conciliacao_client_ids_check;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_constraint AS c
              WHERE c.conrelid = 'public.clientes_telefone_conciliacao'::regclass
                AND c.contype = 'c'
                AND pg_catalog.pg_get_constraintdef(c.oid) LIKE '%cardinality(client_ids)%') THEN
    RAISE EXCEPTION 'a regra antiga de client_ids da 2390 tem outro nome: confira antes de seguir';
  END IF;
END;
$$;
ALTER TABLE public.clientes_telefone_conciliacao
  ADD CONSTRAINT clientes_telefone_conciliacao_client_ids_check
  CHECK (cardinality(client_ids) >= 1 OR resolvido_em IS NOT NULL);

CREATE OR REPLACE FUNCTION private.brizu_grupo_sem_fichas_fecha()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF NEW.resolvido_em IS NULL AND cardinality(NEW.client_ids) = 0 THEN
    NEW.resolvido_em := now();
  END IF;
  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION private.brizu_grupo_sem_fichas_fecha() IS
  'Brizu R40: o grupo de conciliação que fica sem nenhuma ficha (a anonimização da LGPD tirou a última) fecha sozinho.';
ALTER FUNCTION private.brizu_grupo_sem_fichas_fecha() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_grupo_sem_fichas_fecha() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS a00_brizu_grupo_sem_fichas_fecha ON public.clientes_telefone_conciliacao;
CREATE TRIGGER a00_brizu_grupo_sem_fichas_fecha
  BEFORE UPDATE OF client_ids ON public.clientes_telefone_conciliacao
  FOR EACH ROW EXECUTE FUNCTION private.brizu_grupo_sem_fichas_fecha();

CREATE OR REPLACE FUNCTION private.brizu_grupo_rever_conciliacao()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_ficha uuid;
  v_loja uuid;
BEGIN
  -- adiado para o fim da transação: a anonimização já gravou o telefone vazio
  -- e anonimizada_em, e a revisão vê o estado final. Revisa por uma ficha que
  -- ficou no grupo (rever cobre todos os grupos abertos dela)
  SELECT k.client_ids[1], k.shop_id
    INTO v_ficha, v_loja
    FROM public.clientes_telefone_conciliacao AS k
   WHERE k.id = NEW.id AND k.resolvido_em IS NULL;
  IF v_ficha IS NOT NULL THEN
    PERFORM private.brizu_conciliacao_rever(v_ficha, true, v_loja);
  END IF;
  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION private.brizu_grupo_rever_conciliacao() IS
  'Brizu R40: no fim da transação, revê o grupo de conciliação aberto que perdeu uma ficha (a anonimização da LGPD tira o id do array antes de anonimizar a ficha).';
ALTER FUNCTION private.brizu_grupo_rever_conciliacao() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_grupo_rever_conciliacao() FROM PUBLIC, anon, authenticated, service_role;

DROP TRIGGER IF EXISTS z_brizu_grupo_rever_conciliacao ON public.clientes_telefone_conciliacao;
CREATE CONSTRAINT TRIGGER z_brizu_grupo_rever_conciliacao
  AFTER UPDATE OF client_ids ON public.clientes_telefone_conciliacao
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (NOT (OLD.client_ids <@ NEW.client_ids))
  EXECUTE FUNCTION private.brizu_grupo_rever_conciliacao();

-- 5. varredura única: os grupos abertos de antes passam pela revisão ----------
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT DISTINCT u.id, k.shop_id
      FROM public.clientes_telefone_conciliacao AS k
     CROSS JOIN LATERAL unnest(k.client_ids) AS u(id)
     WHERE k.resolvido_em IS NULL
  LOOP
    PERFORM private.brizu_conciliacao_rever(r.id, false, r.shop_id);
  END LOOP;
END;
$$;

COMMIT;
