-- Observação da ficha só para a equipe, e e-mail digitado pela equipe que não
-- liga ficha a conta (R62 onda 1, A3).
--
-- 1. OBSERVAÇÃO. Quem tem conta lia, pela API, a nota interna da própria ficha:
--    SELECT da tabela inteira + a política "Cli: public booking self read"
--    (provado no descartável em 24/12; a escrita já era recusada pela
--    20261124002250). RLS não separa coluna, então a nota sai de clients.notes e
--    vai para public.brizu_observacoes_da_ficha, que só a equipe da loja
--    (is_shop_staff) lê e grava. O profissional entra depois, com o registro de
--    acesso da 20261124003170. A coluna clients.notes fica VAZIA e sem leitor (o
--    DROP é de outra migração); gravar nela é recusado com frase para a tela, para
--    um app aberto na versão antiga não perder texto em silêncio.
-- 2. SALVAR A FICHA. public.brizu_salvar_ficha grava ficha e observação na mesma
--    transação e só sobre a versão lida (updated_at). SECURITY INVOKER: valem as
--    políticas e os gatilhos de sempre.
-- 3. E-MAIL. clients.email_informado_pelo_cliente diz se foi o próprio cliente que
--    informou o e-mail (agendamento público). Só esse e-mail, e ainda com a posse
--    provada pela conta, liga ficha a conta. Antes, um e-mail digitado pela equipe
--    entregava a ficha a quem provasse aquele e-mail. Fichas que já têm e-mail:
--    origem desconhecida = não informado pelo cliente. As já ligadas continuam
--    ligadas; as outras seguem ligando pelo telefone provado. Em ficha com conta a
--    equipe não troca mais o e-mail.
-- 4. LGPD. Anonimizar apaga a observação. A exportação NÃO passa a trazê-la
--    (decisão pendente da dona do produto); nela muda só o aniversário sem ano,
--    que sairia com 1904.
--
-- As funções recriadas têm o corpo vigente mais o trecho marcado 20261124003143.
-- Desfazer: docs/deploy/rollback/20261124003143-desfaz-observacao-da-equipe.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

-- ------------------------------------------------------- 1. a observação
CREATE TABLE public.brizu_observacoes_da_ficha (
  client_id uuid PRIMARY KEY REFERENCES public.clients(id) ON DELETE CASCADE,
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  texto text NOT NULL CHECK (char_length(btrim(texto)) > 0),
  atualizada_em timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX brizu_observacoes_da_ficha_loja_idx ON public.brizu_observacoes_da_ficha (shop_id);
COMMENT ON TABLE public.brizu_observacoes_da_ficha IS
  'Observação geral da ficha (preferências e combinados), só para a equipe da loja. Dado de saúde não entra aqui. O cliente não lê; apagada na anonimização.';

ALTER TABLE public.brizu_observacoes_da_ficha ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.brizu_observacoes_da_ficha FROM PUBLIC, anon, authenticated;
GRANT SELECT, DELETE, INSERT (client_id, shop_id, texto), UPDATE (texto)
  ON public.brizu_observacoes_da_ficha TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.brizu_observacoes_da_ficha TO service_role;

CREATE POLICY "observacao: equipe le" ON public.brizu_observacoes_da_ficha
  FOR SELECT TO authenticated
  USING (public.is_shop_staff(shop_id, (SELECT auth.uid())));
CREATE POLICY "observacao: equipe cria" ON public.brizu_observacoes_da_ficha
  FOR INSERT TO authenticated
  WITH CHECK (public.is_shop_staff(shop_id, (SELECT auth.uid())) AND public.dz23_can_write(shop_id));
CREATE POLICY "observacao: equipe muda" ON public.brizu_observacoes_da_ficha
  FOR UPDATE TO authenticated
  USING (public.is_shop_staff(shop_id, (SELECT auth.uid())))
  WITH CHECK (public.is_shop_staff(shop_id, (SELECT auth.uid())) AND public.dz23_can_write(shop_id));
CREATE POLICY "observacao: equipe apaga" ON public.brizu_observacoes_da_ficha
  FOR DELETE TO authenticated
  USING (public.is_shop_staff(shop_id, (SELECT auth.uid())) AND public.dz23_can_write(shop_id));

-- a loja é sempre a da ficha (quem grava não escolhe), e ficha anonimizada não
-- volta a ter texto. FOR KEY SHARE: espera uma anonimização em curso. Só ao
-- criar: na alteração a linha já existe, e a anonimização (que trava a ficha
-- antes de apagar a linha) não pode esperar por quem espera por ela.
CREATE FUNCTION private.brizu_observacao_da_ficha()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog'
AS $$
DECLARE
  v_loja uuid;
  v_anonimizada timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.client_id IS DISTINCT FROM OLD.client_id OR NEW.shop_id IS DISTINCT FROM OLD.shop_id THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'observacao_nao_muda_de_ficha';
    END IF;
  ELSE
    SELECT c.shop_id, c.anonimizada_em INTO v_loja, v_anonimizada
      FROM public.clients AS c WHERE c.id = NEW.client_id FOR KEY SHARE;
    IF v_loja IS NULL OR v_loja IS DISTINCT FROM NEW.shop_id THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ficha_de_outra_loja';
    END IF;
    IF v_anonimizada IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ficha_anonimizada';
    END IF;
  END IF;
  NEW.texto := btrim(NEW.texto);
  NEW.atualizada_em := clock_timestamp();
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_observacao_da_ficha() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER brizu_observacao_da_ficha
  BEFORE INSERT OR UPDATE ON public.brizu_observacoes_da_ficha
  FOR EACH ROW EXECUTE FUNCTION private.brizu_observacao_da_ficha();

-- muda de lugar o que existe. Os gatilhos da ficha ficam parados: esvaziar a
-- coluna não pode mexer em updated_at nem pôr a loja inteira na fila do Google.
-- Texto que tenha sobrado em ficha anonimizada não é movido: é apagado.
LOCK TABLE public.clients IN SHARE ROW EXCLUSIVE MODE;
DO $mover$
DECLARE
  v_antes bigint;
  v_movidas bigint;
BEGIN
  SELECT count(*) INTO v_antes FROM public.clients
   WHERE btrim(coalesce(notes, '')) <> '' AND anonimizada_em IS NULL;
  INSERT INTO public.brizu_observacoes_da_ficha (client_id, shop_id, texto)
  SELECT c.id, c.shop_id, c.notes FROM public.clients AS c
   WHERE btrim(coalesce(c.notes, '')) <> '' AND c.anonimizada_em IS NULL;
  GET DIAGNOSTICS v_movidas = ROW_COUNT;
  IF v_movidas <> v_antes THEN
    RAISE EXCEPTION 'observações movidas (%) diferente das que existiam (%)', v_movidas, v_antes;
  END IF;
  ALTER TABLE public.clients DISABLE TRIGGER USER;
  UPDATE public.clients SET notes = NULL WHERE notes IS NOT NULL;
  ALTER TABLE public.clients ENABLE TRIGGER USER;
  RAISE NOTICE 'observações movidas: %', v_movidas;
END $mover$;
-- texto novo tem o limite da tela; um antigo mais longo foi movido inteiro
ALTER TABLE public.brizu_observacoes_da_ficha
  ADD CONSTRAINT brizu_observacoes_da_ficha_tamanho CHECK (char_length(texto) <= 1000) NOT VALID;

COMMENT ON COLUMN public.clients.notes IS
  'VAZIA desde a 20261124003143: a observação mora em brizu_observacoes_da_ficha. Sem leitor; sai numa migração própria.';
CREATE FUNCTION private.brizu_nota_saiu_da_ficha()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  -- a frase aparece como está no app aberto na versão antiga
  RAISE EXCEPTION USING ERRCODE = 'P0001',
    MESSAGE = 'Nada foi salvo. Atualize a página para gravar a observação.';
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_nota_saiu_da_ficha() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER a1_brizu_nota_saiu_da_ficha
  BEFORE INSERT OR UPDATE OF notes ON public.clients
  FOR EACH ROW WHEN (NEW.notes IS NOT NULL)
  EXECUTE FUNCTION private.brizu_nota_saiu_da_ficha();

-- ------------------------------------------------- 2. salvar a ficha
CREATE FUNCTION public.brizu_salvar_ficha(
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
COMMENT ON FUNCTION public.brizu_salvar_ficha(uuid, timestamptz, text, text, date, text) IS
  'A equipe grava a ficha e a observação numa transação, sobre a versão lida (clients.updated_at). Devolve ok, mudou ou sem_permissao.';
REVOKE ALL ON FUNCTION public.brizu_salvar_ficha(uuid, timestamptz, text, text, date, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_salvar_ficha(uuid, timestamptz, text, text, date, text) TO authenticated;

COMMENT ON COLUMN public.clients.birthday IS
  'Aniversário. Ano 1904 = ano NÃO informado: nenhuma tela, exportação ou cálculo usa esse ano (src/lib/clientes/ficha-do-cliente.ts).';

-- ------------------------------------------------- 3. a origem do e-mail
ALTER TABLE public.clients
  ADD COLUMN email_informado_pelo_cliente boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.clients.email_informado_pelo_cliente IS
  'O próprio cliente informou este e-mail (agendamento público). Só assim ele serve para ligar a ficha a uma conta, e ainda com a posse provada. Falso = digitado pela equipe ou origem desconhecida.';

CREATE FUNCTION private.brizu_origem_do_email()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- pela API quem cria a ficha é a equipe; o servidor diz a origem
    IF current_user IN ('authenticated', 'anon') THEN
      NEW.email_informado_pelo_cliente := false;
    END IF;
  ELSIF NEW.email IS DISTINCT FROM OLD.email THEN
    -- e-mail trocado perde a origem, por quem quer que seja
    NEW.email_informado_pelo_cliente := false;
  ELSIF current_user IN ('authenticated', 'anon') THEN
    NEW.email_informado_pelo_cliente := OLD.email_informado_pelo_cliente;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_origem_do_email() FROM PUBLIC, anon, authenticated;
-- a2_: depois do a0_ (quem pode mudar o quê) e antes do zz_brizu_ficha_liga_conta
CREATE TRIGGER a2_brizu_origem_do_email
  BEFORE INSERT OR UPDATE ON public.clients
  FOR EACH ROW EXECUTE FUNCTION private.brizu_origem_do_email();

-- a equipe também não troca o e-mail de ficha com conta
CREATE OR REPLACE FUNCTION private.brizu_ficha_telefone_e_conta()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO 'pg_catalog'
AS $$
BEGIN
  -- só a escrita direta pela API (PostgREST como authenticated/anon, ou função
  -- SECURITY INVOKER chamada por eles). Dentro de função SECURITY DEFINER do
  -- servidor (agendamento, desarquivar ao agendar, contadores de presença,
  -- vínculo de conta), current_user é o dono da função e a regra de negócio
  -- dela vale; service_role e os papéis de sistema também passam por aqui.
  -- Por isso esta função é SECURITY INVOKER: current_user aqui é quem escreve.
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;

  -- INSERT pela API (achado da rodada r4-3): a ficha nasce sem conta. A
  -- política "Cli: staff write" deixava a equipe criar ficha já com
  -- auth_user_id/user_id de qualquer pessoa (a conta passava a ver os
  -- agendamentos daquele telefone). A ligação na criação é só do servidor
  -- (book_appointment_guest, com o telefone provado) e do gatilho
  -- zz_brizu_ficha_liga_conta, que roda depois deste (ordem alfabética) com
  -- as regras de prova da 20261124002020.
  IF TG_OP = 'INSERT' THEN
    IF NEW.auth_user_id IS NOT NULL OR NEW.user_id IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ficha_nasce_sem_conta';
    END IF;
    RETURN NEW;
  END IF;

  -- quem não é da equipe da loja (o cliente, dono da ficha): lista do que é
  -- permitido, não do que é proibido. Só o nome muda; qualquer outra coluna,
  -- inclusive as que vierem a existir, fica como estava. updated_at fica de
  -- fora da comparação: é carimbo mantido por gatilho, e um gatilho que o
  -- carimbe antes deste (ordem alfabética) não pode recusar o nome.
  IF auth.uid() IS NULL OR public.is_shop_staff(OLD.shop_id, auth.uid()) IS NOT TRUE THEN
    IF (to_jsonb(NEW) - 'name' - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'name' - 'updated_at') THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ficha_do_cliente_so_muda_o_nome';
    END IF;
    RETURN NEW;
  END IF;

  -- a equipe: a conta da ficha nunca muda, e o telefone de ficha com conta
  -- também não (F23: só o titular, com código)
  IF NEW.auth_user_id IS DISTINCT FROM OLD.auth_user_id
     OR NEW.user_id IS DISTINCT FROM OLD.user_id THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'ficha_conta_imutavel';
  END IF;

  IF NEW.phone IS DISTINCT FROM OLD.phone
     AND (OLD.auth_user_id IS NOT NULL OR OLD.user_id IS NOT NULL) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'telefone_de_ficha_com_conta_exige_codigo';
  END IF;

  -- 20261124003143: o e-mail de ficha com conta também é só do titular
  IF NEW.email IS DISTINCT FROM OLD.email
     AND (OLD.auth_user_id IS NOT NULL OR OLD.user_id IS NOT NULL) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'email_de_ficha_com_conta';
  END IF;

  RETURN NEW;
END;
$$;

-- a ligação por e-mail exige a origem, nos três caminhos
CREATE OR REPLACE FUNCTION private.brizu_cadastro_ligar_canal(_user_id uuid, _canal text, _ate timestamptz DEFAULT NULL)
RETURNS TABLE(ligados integer, lojas_ambiguas integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _email text;
  _fone text;
  _n integer;
  _amb integer;
BEGIN
  IF _canal IS NULL OR _canal NOT IN ('email', 'phone') THEN
    RAISE EXCEPTION 'canal de ligação inválido: %', _canal USING ERRCODE = '22023';
  END IF;
  -- a mesma trava consultiva de public.link_clients_to_auth_user; o valor do
  -- canal é lido DEPOIS dela (uma troca concorrente já terminou)
  PERFORM pg_advisory_xact_lock(hashtextextended('dz23-client-link:' || _user_id::text, 0));
  SELECT CASE WHEN _canal = 'email' AND u.email_confirmed_at IS NOT NULL
              THEN nullif(lower(btrim(u.email)), '') END,
         CASE WHEN _canal = 'phone' AND u.phone_confirmed_at IS NOT NULL
              THEN private.brizu_cadastro_fone_da_conta(u.phone) END
    INTO _email, _fone
    FROM auth.users AS u
   -- conta de SSO corporativo nunca é alvo (a guarda de cada caminho repete)
   WHERE u.id = _user_id AND u.is_sso_user IS NOT TRUE;
  IF _email IS NULL AND _fone IS NULL THEN
    RETURN QUERY SELECT 0, 0; RETURN;
  END IF;

  SELECT count(*) INTO _amb FROM (
    SELECT c.shop_id
      FROM public.clients AS c
     WHERE c.auth_user_id IS NULL
       AND (c.user_id IS NULL OR c.user_id = _user_id)
       -- o corte pelo carimbo do banco (o created_at da ficha é de quem a cria)
       AND (_ate IS NULL OR EXISTS (SELECT 1 FROM private.brizu_ficha_criada AS f
                                     WHERE f.client_id = c.id AND f.criado_em <= _ate))
       AND ((_email IS NOT NULL AND c.email_informado_pelo_cliente
             AND lower(btrim(c.email)) = _email)
         OR (_fone IS NOT NULL AND private.brizu_cadastro_fone_nacional(c.phone) = _fone))
       AND NOT EXISTS (
         SELECT 1 FROM public.clients AS ja
          WHERE ja.shop_id = c.shop_id AND ja.auth_user_id = _user_id)
       -- identidade em conflito: um canal da ficha pertence a OUTRA conta
       -- confirmada (com ou sem senha, inclusive SSO); essa ficha não liga por aqui
       AND NOT EXISTS (
         SELECT 1 FROM auth.users AS o
          WHERE o.id <> _user_id AND o.deleted_at IS NULL
            AND ((private.brizu_cadastro_fone_nacional(c.phone) IS NOT NULL
                  AND o.phone = ANY (private.brizu_fone_na_conta(private.brizu_cadastro_fone_nacional(c.phone)))
                  AND o.phone_confirmed_at IS NOT NULL)
              OR (nullif(lower(btrim(c.email)), '') IS NOT NULL
                  AND o.email = lower(btrim(c.email))
                  AND o.email_confirmed_at IS NOT NULL)))
     GROUP BY c.shop_id
    HAVING count(*) > 1
  ) AS ambiguas;
  WITH candidatos AS (
    SELECT c.id, count(*) OVER (PARTITION BY c.shop_id) AS na_loja
      FROM public.clients AS c
     WHERE c.auth_user_id IS NULL
       AND (c.user_id IS NULL OR c.user_id = _user_id)
       AND (_ate IS NULL OR EXISTS (SELECT 1 FROM private.brizu_ficha_criada AS f
                                     WHERE f.client_id = c.id AND f.criado_em <= _ate))
       AND ((_email IS NOT NULL AND c.email_informado_pelo_cliente
             AND lower(btrim(c.email)) = _email)
         OR (_fone IS NOT NULL AND private.brizu_cadastro_fone_nacional(c.phone) = _fone))
       AND NOT EXISTS (
         SELECT 1 FROM public.clients AS ja
          WHERE ja.shop_id = c.shop_id AND ja.auth_user_id = _user_id)
       -- identidade em conflito: um canal da ficha pertence a OUTRA conta
       -- confirmada (com ou sem senha); essa ficha não liga por aqui
       AND NOT EXISTS (
         SELECT 1 FROM auth.users AS o
          WHERE o.id <> _user_id AND o.deleted_at IS NULL
            AND ((private.brizu_cadastro_fone_nacional(c.phone) IS NOT NULL
                  AND o.phone = ANY (private.brizu_fone_na_conta(private.brizu_cadastro_fone_nacional(c.phone)))
                  AND o.phone_confirmed_at IS NOT NULL)
              OR (nullif(lower(btrim(c.email)), '') IS NOT NULL
                  AND o.email = lower(btrim(c.email))
                  AND o.email_confirmed_at IS NOT NULL)))
  )
  UPDATE public.clients AS c
     SET auth_user_id = _user_id, updated_at = now()
    FROM candidatos AS k
   WHERE k.id = c.id AND k.na_loja = 1
     -- ficha parada não liga sozinha a prova por WhatsApp (20261124002870);
     -- a 2880 recria esta função e mantém a regra (o ensaio da F23 pegou a perda)
     AND (_fone IS NULL OR private.brizu_ficha_liga_sozinha(c.id, _user_id))
     AND c.auth_user_id IS NULL
     AND (c.user_id IS NULL OR c.user_id = _user_id);
  GET DIAGNOSTICS _n = ROW_COUNT;
  RETURN QUERY SELECT _n, _amb;
END;
$$;

CREATE OR REPLACE FUNCTION private.brizu_cadastro_ficha_decidir(
  _shop uuid, _ficha uuid, _ficha_user uuid, _uid uuid, _canal text, _email text, _fone text
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  -- a MESMA ordem de travas da ligação e da confirmação do Auth: primeiro a
  -- linha da conta (FOR SHARE: uma senha, troca ou exclusão concorrente espera
  -- o fim desta transação), depois a consultiva da conta
  PERFORM 1 FROM auth.users AS u WHERE u.id = _uid FOR SHARE OF u;
  PERFORM pg_advisory_xact_lock(hashtextextended('dz23-client-link:' || _uid::text, 0));
  -- depois das travas, a conta é conferida DE NOVO: só liga com evidência de
  -- posse do valor ATUAL do canal — prova de envio gravada (código/link enviado
  -- e confirmado, com o envio antes da confirmação) ou, no e-mail, OAuth da
  -- lista sem senha. Carimbo de envio sozinho (por exemplo um reenvio depois
  -- de uma confirmação automática) não basta
  IF NOT EXISTS (
    SELECT 1 FROM auth.users AS u
     WHERE u.id = _uid
       AND u.deleted_at IS NULL AND NOT coalesce(u.is_anonymous, false) AND u.is_sso_user IS NOT TRUE
       AND ((_canal = 'email' AND u.email_confirmed_at IS NOT NULL AND u.email = _email
             AND ((private.brizu_cadastro_oauth_confiavel(u.raw_app_meta_data)
                   AND coalesce(u.encrypted_password, '') = '')
                  OR private.brizu_cadastro_tem_prova(u.id, 'email', _email)))
         OR (_canal = 'phone' AND u.phone_confirmed_at IS NOT NULL
             AND private.brizu_cadastro_fone_da_conta(u.phone) = _fone
             AND private.brizu_cadastro_tem_prova(u.id, 'phone', _fone)))
  ) THEN
    RETURN 'conta mudou';
  END IF;
  -- pendência desistida (requer prova nova / 50 falhas) não liga por aqui
  IF EXISTS (SELECT 1 FROM private.brizu_cadastro_ligacao_pendente AS p
              WHERE p.user_id = _uid AND p.canal = _canal AND p.desistiu_em IS NOT NULL) THEN
    RETURN 'desistida';
  END IF;
  IF _ficha_user IS NOT NULL AND _ficha_user IS DISTINCT FROM _uid THEN
    RETURN 'ficha de outra pessoa';
  END IF;
  IF EXISTS (SELECT 1 FROM public.clients AS ja
              WHERE ja.shop_id = _shop AND ja.auth_user_id = _uid) THEN
    RETURN 'conta já tem ficha na loja';
  END IF;
  IF EXISTS (SELECT 1 FROM public.clients AS c
              WHERE c.shop_id = _shop AND c.id IS DISTINCT FROM _ficha
                AND c.auth_user_id IS NULL
                AND (c.user_id IS NULL OR c.user_id = _uid)
                AND ((_canal = 'email' AND c.email_informado_pelo_cliente AND lower(btrim(c.email)) = _email)
                  OR (_canal = 'phone' AND private.brizu_cadastro_fone_nacional(c.phone) = _fone))) THEN
    INSERT INTO private.brizu_cadastro_ligacao_pendente AS p (user_id, canal, tentativas, ultimo_erro, valor)
    VALUES (_uid, _canal, 0, 'ambiguo: 1 loja(s) com mais de um cliente compatível',
            CASE WHEN _canal = 'email' THEN _email ELSE _fone END)
    ON CONFLICT (user_id, canal) DO UPDATE
      SET tentativas = 0, ultimo_erro = EXCLUDED.ultimo_erro, atualizado_em = now(),
          valor = coalesce(p.valor, EXCLUDED.valor);
    RETURN 'ambiguo';
  END IF;
  IF _canal = 'phone' AND NOT private.brizu_ficha_liga_sozinha(_ficha, _uid) THEN
    RETURN 'ficha parada';
  END IF;
  RETURN 'liga';
END;
$$;

CREATE OR REPLACE FUNCTION private.brizu_cadastro_ficha_liga_conta()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  _lt text;
  _email text;
  _fone text;
  _uid uuid;
  _uid_email uuid;
  _uid_fone uuid;
  _canal text;
  _n integer;
  _sessao uuid;
  _passo integer;
BEGIN
  IF NEW.auth_user_id IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.email IS NOT DISTINCT FROM OLD.email
     AND NEW.phone IS NOT DISTINCT FROM OLD.phone THEN
    RETURN NEW;
  END IF;
  _lt := current_setting('lock_timeout');
  PERFORM set_config('lock_timeout', '3s', true);
  BEGIN
    -- decisão B do orquestrador: só liga quando quem grava a ficha é o próprio
    -- titular, logado (auth.uid() = a conta achada)
    _sessao := auth.uid();
    IF _sessao IS NULL THEN
      PERFORM set_config('lock_timeout', _lt, true);
      RETURN NEW;
    END IF;
    _email := nullif(lower(btrim(NEW.email)), '');
    _fone := private.brizu_cadastro_fone_nacional(NEW.phone);
    -- os DOIS canais por igualdade nos índices únicos de auth.users; só conta
    -- com evidência de posse do valor atual (prova de envio gravada ou, no
    -- e-mail, OAuth da lista sem senha)
    -- 20261124003143: e-mail digitado pela equipe não é prova
    IF _email IS NOT NULL AND NEW.email_informado_pelo_cliente THEN
      SELECT u.id INTO _uid_email
        FROM auth.users AS u
       WHERE u.email = _email AND u.is_sso_user = false
         AND u.email_confirmed_at IS NOT NULL
         AND ((private.brizu_cadastro_oauth_confiavel(u.raw_app_meta_data)
               AND coalesce(u.encrypted_password, '') = '')
              OR private.brizu_cadastro_tem_prova(u.id, 'email', _email))
         AND u.deleted_at IS NULL AND NOT coalesce(u.is_anonymous, false);
    END IF;
    IF _fone IS NOT NULL THEN
      SELECT count(*), min(u.id::text)::uuid INTO _n, _uid_fone
        FROM auth.users AS u
       WHERE u.phone = ANY (private.brizu_fone_na_conta(_fone))
         AND u.phone_confirmed_at IS NOT NULL AND u.is_sso_user IS NOT TRUE
         AND private.brizu_cadastro_tem_prova(u.id, 'phone', _fone)
         AND u.deleted_at IS NULL AND NOT coalesce(u.is_anonymous, false);
      IF _n <> 1 THEN _uid_fone := NULL; END IF;
    END IF;
    IF _uid_email IS NOT NULL THEN
      _uid := _uid_email; _canal := 'email';
    ELSIF _uid_fone IS NOT NULL THEN
      _uid := _uid_fone; _canal := 'phone';
    END IF;
    -- identidade em conflito: um canal da ficha pertence a OUTRA conta
    -- confirmada, com ou sem senha, inclusive de SSO corporativo. Não liga
    -- ninguém; fica para a conciliação manual.
    IF _uid IS NOT NULL AND EXISTS (
         SELECT 1 FROM auth.users AS o
          WHERE o.id <> _uid AND o.deleted_at IS NULL
            AND ((_email IS NOT NULL AND o.email = _email
                  AND o.email_confirmed_at IS NOT NULL)
              OR (_fone IS NOT NULL AND o.phone = ANY (private.brizu_fone_na_conta(_fone))
                  AND o.phone_confirmed_at IS NOT NULL))) THEN
      RAISE WARNING 'brizu_cadastro: ficha % tem e-mail e telefone de contas diferentes; não ligada', NEW.id;
      _uid := NULL;
    END IF;
    -- a conta achada tem de ser a da sessão
    IF _uid IS DISTINCT FROM _sessao THEN
      _uid := NULL;
    END IF;
    IF _uid IS NOT NULL
       AND private.brizu_cadastro_ficha_decidir(NEW.shop_id, NEW.id, NEW.user_id, _uid, _canal, _email, _fone) = 'liga' THEN
      NEW.auth_user_id := _uid;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    _passo := CASE WHEN SQLSTATE IN ('55P03', '40001', '40P01') THEN 0 ELSE 1 END;
    IF _uid IS NOT NULL THEN
      BEGIN
        INSERT INTO private.brizu_cadastro_ligacao_pendente AS p (user_id, canal, tentativas, ultimo_erro, valor)
        VALUES (_uid, _canal, _passo, SQLSTATE || ': ' || left(SQLERRM, 200),
                CASE WHEN _canal = 'email' THEN _email ELSE _fone END)
        ON CONFLICT (user_id, canal) DO UPDATE
          SET tentativas = least(p.tentativas + _passo, 50), ultimo_erro = EXCLUDED.ultimo_erro, atualizado_em = now(),
              valor = coalesce(p.valor, EXCLUDED.valor),
              desistiu_em = coalesce(p.desistiu_em, CASE WHEN p.tentativas + _passo >= 50 THEN now() END);
      EXCEPTION WHEN OTHERS THEN
        NULL;
      END;
    END IF;
    RAISE WARNING 'brizu_cadastro: ligação da ficha % à conta falhou (%); a ficha foi gravada', NEW.id, SQLSTATE;
  END;
  PERFORM set_config('lock_timeout', _lt, true);
  RETURN NEW;
END;
$$;

-- o agendamento público marca a origem
CREATE OR REPLACE FUNCTION public.book_appointment_guest(_shop_id uuid, _professional_id uuid, _service_id uuid, _starts_at timestamp with time zone, _ends_at timestamp with time zone, _guest_name text, _guest_phone text, _guest_email text DEFAULT NULL::text, _notes text DEFAULT NULL::text, _idempotency_key text DEFAULT NULL::text)
 RETURNS TABLE(ok boolean, appointment_id uuid, client_id uuid, error text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  _validation record;
  _client uuid;
  _appointment uuid;
  _stored record;
  _request_hash text;
  _normalized_email text;
  -- 20261124002390: forma canônica do telefone (DDD + número)
  _fone text;
  _fone_provado boolean := false;
  _conta_logada uuid;
  _agendado_por uuid;
  _telefone_da_conversa boolean := false;
  _restricao text;
  _gravada uuid;
  -- NULL = não se aplica (sem chave, vencida, outro escopo, resposta de erro
  -- ou reserva de outra loja)
  _viva boolean;
  _da_loja boolean;
  _achou boolean := false;
BEGIN
  _guest_name := nullif(trim(coalesce(_guest_name, '')), '');
  _guest_phone := nullif(regexp_replace(coalesce(_guest_phone, ''), '[^0-9+]', '', 'g'), '');
  _normalized_email := nullif(lower(trim(coalesce(_guest_email, ''))), '');
  -- 20261124002390: a ficha é procurada e gravada na forma canônica. O
  -- _guest_phone acima (dígitos e "+") continua no hash da chave de
  -- idempotência, como antes: repetição de pedido feito antes do deploy
  -- não vira idempotency_key_reused.
  _fone := private.brizu_cadastro_fone_nacional(_guest_phone);
  -- 20261124002330: a conta logada (validada pela rota web, marcada por
  -- book_appointment_guest_com_reserva só nesta transação) é lida logo no
  -- início: vira agendado_por do agendamento, também quando a ficha já existia
  _conta_logada := nullif(current_setting('brizu.agendamento_conta', true), '')::uuid;
  -- agendado_por só com conta que existe e não foi apagada. Quem garante que a
  -- conta é a de quem chama é a rota web (valida o Bearer com auth.getUser antes
  -- de book_appointment_guest_com_reserva, que só service_role executa); aqui o
  -- banco recusa ao menos id inexistente ou de conta apagada (achado MÉDIO do
  -- Codex, rodada 1)
  SELECT u.id INTO _agendado_por
    FROM auth.users AS u
   WHERE u.id = _conta_logada
     AND u.deleted_at IS NULL;

  IF _guest_name IS NULL OR length(_guest_name) < 2 THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'guest_name_invalid'::text;
    RETURN;
  END IF;
  IF _guest_phone IS NULL OR length(_guest_phone) < 8 THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'guest_phone_invalid'::text;
    RETURN;
  END IF;

  _request_hash := encode(
    extensions.digest(
      concat_ws(chr(31), _shop_id::text, _professional_id::text, _service_id::text,
        _starts_at::text, _ends_at::text, _guest_name, _guest_phone,
        coalesce(_normalized_email, ''), coalesce(_notes, '')),
      'sha256'
    ),
    'hex'
  );

  IF _idempotency_key IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('public_booking:' || _idempotency_key, 0));

    SELECT i.scope, i.response_body, i.expires_at
    INTO _stored
    FROM public.idempotency_keys i
    WHERE i.key = _idempotency_key
    FOR UPDATE;
    -- guardado: a leitura da reserva abaixo muda FOUND
    _achou := FOUND;

    -- 20261124001760: a chave de uma reserva DESTA loja que foi ENCERRADA
    -- (cancelada, com falta) ou APAGADA não segura mais nada — conferido ANTES
    -- do hash: no WhatsApp, "qualquer profissional" usa a mesma chave para todos
    -- os candidatos e o hash leva o profissional resolvido; a recompra depois do
    -- cancelamento pode cair noutro profissional e não pode virar
    -- idempotency_key_reused. A chave é GLOBAL (sem loja): chave de OUTRA loja
    -- nunca é apagada nem reaproveitada (_viva NULL -> a regra de sempre: hash
    -- diferente = idempotency_key_reused). Só chaves de reserva (escopo
    -- public_booking) com resposta de sucesso.
    --   true  = reserva desta loja, fora de canceled/no_show;
    --   false = reserva desta loja encerrada, ou apagada e comprovadamente
    --           desta loja (shop_id gravado na chave a partir desta migração;
    --           nas chaves antigas, só se o pedido for o mesmo: o hash leva a loja);
    --   NULL  = de outra loja, ou apagada sem prova de ser desta.
    IF _achou AND _stored.expires_at > now() AND _stored.scope = 'public_booking'
       AND coalesce((_stored.response_body ->> 'ok')::boolean, false) THEN
      _gravada := nullif(_stored.response_body ->> 'appointment_id', '')::uuid;
      SELECT a.shop_id = _shop_id, a.status NOT IN ('canceled', 'no_show')
        INTO _da_loja, _viva
        FROM public.appointments a
       WHERE a.id = _gravada
         -- trava a reserva até o fim desta transação: um cancelamento
         -- concorrente espera, e a decisão "viva" não fica velha antes da resposta
         FOR SHARE;
      IF _da_loja IS NULL THEN
        -- reserva apagada (a leitura acima não achou linha)
        _viva := CASE
          WHEN _stored.response_body ->> 'shop_id' = _shop_id::text THEN false
          WHEN _stored.response_body ->> 'shop_id' IS NULL
               AND _stored.response_body ->> 'request_hash' = _request_hash THEN false
          ELSE NULL
        END;
      ELSIF NOT _da_loja THEN
        _viva := NULL;
      END IF;
    END IF;

    IF _achou AND _stored.expires_at > now() AND _viva IS DISTINCT FROM false THEN
      IF _stored.scope <> 'public_booking'
         OR _stored.response_body ->> 'request_hash' IS DISTINCT FROM _request_hash THEN
        RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'idempotency_key_reused'::text;
        RETURN;
      END IF;
      RETURN QUERY SELECT
        coalesce((_stored.response_body ->> 'ok')::boolean, false),
        nullif(_stored.response_body ->> 'appointment_id', '')::uuid,
        nullif(_stored.response_body ->> 'client_id', '')::uuid,
        _stored.response_body ->> 'error';
      RETURN;
    END IF;

    -- chave VENCIDA sem prova de ser desta loja: não é apagada nem
    -- reaproveitada (a chave é global; o contrato vale mesmo depois do
    -- vencimento). Prova = shop_id registrado igual a esta loja, ou, nas chaves
    -- de reserva (public_booking) sem shop_id, as antigas, o MESMO pedido (o hash leva a
    -- loja). O preenchimento no fim desta migração grava o shop_id das chaves
    -- antigas cuja reserva ainda existe.
    IF _achou AND _stored.expires_at <= now()
       AND NOT (
         coalesce(_stored.scope = 'public_booking'
                  AND _stored.response_body ->> 'shop_id' = _shop_id::text, false)
         OR coalesce(_stored.scope = 'public_booking'
                     AND _stored.response_body ->> 'shop_id' IS NULL
             AND _stored.response_body ->> 'request_hash' = _request_hash, false)
       ) THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'idempotency_key_reused'::text;
      RETURN;
    END IF;

    -- chave vencida (desta loja, ou antiga sem loja registrada), ou de reserva
    -- encerrada/apagada desta loja: sai (sob a trava da chave e o FOR UPDATE)
    -- e a reserva nova grava a chave de novo no fim
    IF _achou THEN
      DELETE FROM public.idempotency_keys WHERE key = _idempotency_key;
    END IF;
  END IF;

  -- 20261124002390: só telefone do Brasil com DDD (decisão Q1 da F23).
  -- Conferido DEPOIS da chave de idempotência: a repetição de um pedido
  -- gravado antes do deploy recebe a resposta gravada (achado MÉDIO do
  -- DeepSeek, rodada 1)
  IF NOT private.brizu_fone_nacional_valido(_guest_phone) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'guest_phone_invalid'::text;
    RETURN;
  END IF;

  SELECT * INTO _validation
  FROM public.dz23_validate_public_booking(
    _shop_id, _professional_id, _service_id, _starts_at, _ends_at
  );
  IF _validation.reason IS NOT NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, _validation.reason;
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('booking-professional:' || _professional_id::text, 0));

  IF EXISTS (
    SELECT 1 FROM public.appointments a
    WHERE a.professional_id = _professional_id
      AND a.status NOT IN ('canceled', 'no_show')
      AND tstzrange(a.starts_at, a.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) OR EXISTS (
    SELECT 1 FROM public.appointment_holds h
    WHERE h.professional_id = _professional_id
      AND h.expires_at > now()
      AND tstzrange(h.starts_at, h.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) OR EXISTS (
    SELECT 1 FROM public.barber_schedule_blocks b
    WHERE b.shop_id = _shop_id
      AND (b.professional_id IS NULL OR b.professional_id = _professional_id)
      AND tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(_starts_at, _ends_at, '[)')
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'slot_taken'::text;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.calendar_busy_blocks c
    WHERE c.professional_id = _professional_id
      AND c.start_time < _ends_at AND c.end_time > _starts_at
  ) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'professional_busy_google_calendar'::text;
    RETURN;
  END IF;

  SELECT c.id INTO _client
  FROM public.clients c
  WHERE c.shop_id = _shop_id
    -- 20261124002390: pela forma canônica (índice clients_shop_fone_nacional_uniq);
    -- ficha marcada para conciliação não é reaproveitada (a titular é)
    AND private.brizu_cadastro_fone_nacional(c.phone) = _fone
    AND NOT c.telefone_em_conciliacao
    AND c.auth_user_id IS NULL
  ORDER BY c.created_at
  LIMIT 1
  FOR UPDATE;

  -- O telefone já é de uma ficha com conta (vinculada por link_clients_to_auth_user).
  -- Ela só é usada quando quem agenda ESTÁ LOGADO nessa conta: a rota web valida
  -- o token e book_appointment_guest_com_reserva põe o id da conta em
  -- brizu.agendamento_conta, só nesta transação. Saber o telefone (ou o e-mail)
  -- não basta para agendar em nome de uma conta. Nome e e-mail dela não mudam.
  -- WhatsApp (20261124001620): book_appointment_whatsapp marca
  -- brizu.telefone_da_conversa SÓ quando a conversa informada é desta loja e o
  -- telefone dela (gravado pelo webhook de entrada, número do remetente) é o do
  -- pedido; aí a ficha desse telefone é da pessoa que está conversando.
  IF _client IS NULL THEN
    _telefone_da_conversa := coalesce(current_setting('brizu.telefone_da_conversa', true), '') = 'sim';
    IF _conta_logada IS NOT NULL OR _telefone_da_conversa THEN
      SELECT c.id INTO _client
      FROM public.clients c
      WHERE c.shop_id = _shop_id
        AND (
          (_conta_logada IS NOT NULL
           AND private.brizu_cadastro_fone_nacional(c.phone) = _fone
           AND private.brizu_fone_nacional_valido(c.phone)
           AND c.auth_user_id = _conta_logada)
          -- pela conversa: a mesma forma canônica da prova (20261124002390:
          -- a função no lugar do regex equivalente)
          OR (_telefone_da_conversa
              AND private.brizu_cadastro_fone_nacional(c.phone) = _fone
              AND NOT c.telefone_em_conciliacao)
        )
      ORDER BY c.created_at
      LIMIT 1
      FOR UPDATE;
    END IF;

    IF _client IS NULL AND EXISTS (
      SELECT 1 FROM public.clients c
      -- 20261124002390: qualquer ficha da loja com o número, em qualquer
      -- formato gravado (trocar "11…" por "5511…" não contorna a recusa)
      -- Só fichas com número válido: a estrangeira "+7 999…" não bloqueia o
      -- brasileiro "79…" de mesmos dígitos (decisão do orquestrador)
      WHERE c.shop_id = _shop_id
        AND private.brizu_cadastro_fone_nacional(c.phone) = _fone
        AND private.brizu_fone_nacional_valido(c.phone)
        -- 20261124002930 (F23, rodadas 5 a 8): a irmã marcada para conciliação,
        -- sem conta, não recusa o número (a titular trocou de número e ela
        -- ficou com o antigo); a ficha nova entra e a conciliação a revê
        AND (NOT c.telefone_em_conciliacao OR c.auth_user_id IS NOT NULL OR c.user_id IS NOT NULL)
    ) THEN
      -- antes: o INSERT abaixo batia em clients_shop_id_phone_key e virava
      -- 'slot_taken' ("esse horário acabou de ser ocupado") com o horário livre
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'phone_linked_to_account'::text;
      RETURN;
    END IF;
  END IF;

  -- 20261124002250 (R4, F23 D1): ficha que JÁ existe não recebe nome,
  -- telefone nem e-mail de quem agenda. Antes o e-mail entrava quando a ficha
  -- não tinha: quem agendava com o telefone de outra pessoa e o próprio
  -- e-mail punha esse e-mail na ficha dela, e a ligação por canal
  -- (brizu_cadastro_ligar_canal, ao confirmar o e-mail) a ligava à conta de
  -- quem agendou. Só a ficha nova nasce com os dados do pedido.
  -- Ficha CRIADA aqui com quem agenda logado (a rota validou o token e
  -- book_appointment_guest_com_reserva marcou brizu.agendamento_conta) nasce
  -- ligada à conta SÓ quando o telefone do pedido é o telefone PROVADO da
  -- própria conta: prova de envio gravada para o valor ATUAL
  -- (private.brizu_cadastro_tem_prova, a mesma regra da ligação vigente,
  -- 20261124002130: carimbo *_sent_at sozinho não basta), comparado na forma
  -- nacional (brizu_cadastro_fone_nacional). Sem essa prova a ficha nasce sem conta: o token
  -- prova a conta, não o telefone digitado, e ligar sem prova deixava um
  -- usuário logado tomar o telefone de outra pessoa nesta loja (ela passava a
  -- receber phone_linked_to_account, e a reserva dela pelo WhatsApp caía na
  -- ficha ligada a ele). Achado ALTO do DeepSeek, rodada r4-2; decisão do
  -- orquestrador, 2026-12-09. Se a conta já tem ficha NESTA loja (outro
  -- telefone), a nova nasce sem conta, como antes (clients_shop_auth_user_uniq).
  -- O gatilho zz_brizu_ficha_liga_conta (ligação pelo e-mail do pedido) não
  -- liga esta ficha: só age com auth.uid() igual à conta achada, e esta função
  -- só é executável por service_role (a rota chama pelo supabaseAdmin, sem
  -- sessão de usuário: auth.uid() nulo). Rodada r4-3, achado do Codex; a
  -- verificação agendamento-cliente-com-conta cobre (caso 8d).
  -- 20261124002390 (decisão Q2 da F23): a ficha NOVA criada por conta logada
  -- com telefone SEM prova nasce sem e-mail: o e-mail da conta não vai para a
  -- ficha de um número que ela não provou ser dela (e a ligação por canal não
  -- tem por onde religá-la depois). Sem login, o e-mail digitado entra, como
  -- antes.
  IF _client IS NULL THEN
    _fone_provado := _conta_logada IS NOT NULL
                  AND EXISTS (
                    SELECT 1 FROM auth.users u
                     WHERE u.id = _conta_logada
                       AND u.phone_confirmed_at IS NOT NULL
                       AND u.deleted_at IS NULL
                       AND NOT coalesce(u.is_anonymous, false)
                       AND u.is_sso_user IS NOT TRUE
                       AND private.brizu_cadastro_fone_da_conta(u.phone) = _fone
                       AND private.brizu_cadastro_tem_prova(u.id, 'phone', _fone));
    INSERT INTO public.clients (shop_id, name, phone, email, email_informado_pelo_cliente,
                                user_id, auth_user_id)
    VALUES (_shop_id, _guest_name, _fone,
            CASE WHEN _conta_logada IS NOT NULL AND NOT _fone_provado THEN NULL
                 ELSE _normalized_email END,
            -- 20261124003143: aqui quem digita o e-mail é quem agenda
            _normalized_email IS NOT NULL AND (_conta_logada IS NULL OR _fone_provado),
            NULL,
            CASE WHEN _fone_provado
                  AND NOT EXISTS (
                    SELECT 1 FROM public.clients c
                     WHERE c.shop_id = _shop_id AND c.auth_user_id = _conta_logada)
                 THEN _conta_logada END)
    RETURNING id INTO _client;
  END IF;

  INSERT INTO public.appointments (
    shop_id, professional_id, service_id, client_id,
    starts_at, ends_at, status, price, notes, agendado_por
  ) VALUES (
    _shop_id, _professional_id, _service_id, _client,
    _starts_at, _ends_at, 'pending', _validation.authoritative_price,
    nullif(left(trim(coalesce(_notes, '')), 500), ''),
    -- 20261124002330: quem agendou logado vê, remarca e cancela pelo /app
    -- (eh_agendamento_do_usuario) sem ganhar a ficha; WhatsApp e visitante: NULL
    _agendado_por
  ) RETURNING id INTO _appointment;
  -- 20261124001760: sinal explícito de "reserva criada NESTA chamada" para quem
  -- envolve esta função (book_appointment_guest_com_reserva), só nesta
  -- transação; desfeito junto se o bloco abaixo cair na exceção
  PERFORM set_config('brizu.reserva_criada', _appointment::text, true);

  IF _idempotency_key IS NOT NULL THEN
    INSERT INTO public.idempotency_keys (
      key, scope, response_status, response_body, expires_at
    ) VALUES (
      _idempotency_key,
      'public_booking',
      201,
      jsonb_build_object(
        'ok', true,
        'appointment_id', _appointment,
        'client_id', _client,
        'error', NULL,
        'request_hash', _request_hash,
        -- 20261124001760: a loja da reserva (a chave é global)
        'shop_id', _shop_id
      ),
      now() + interval '24 hours'
    );
  END IF;

  RETURN QUERY SELECT true, _appointment, _client, NULL::text;
EXCEPTION
  WHEN unique_violation OR exclusion_violation THEN
    -- duas primeiras reservas simultâneas com o mesmo telefone novo: a segunda
    -- bate no índice do telefone; isso não é horário ocupado, é tentar de novo
    GET STACKED DIAGNOSTICS _restricao = CONSTRAINT_NAME;
    -- clients_shop_auth_user_uniq: duas fichas novas da mesma conta ao mesmo
    -- tempo nesta loja; também é tentar de novo
    -- 20261124002390: o único do telefone passou a ser clients_shop_fone_nacional_uniq
    IF _restricao IN ('clients_shop_fone_nacional_uniq', 'clients_shop_auth_user_uniq') THEN
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'client_conflict'::text;
    ELSE
      RETURN QUERY SELECT false, NULL::uuid, NULL::uuid, 'slot_taken'::text;
    END IF;
END;
$function$;

-- ------------------------------------------------------------ 4. LGPD
CREATE OR REPLACE FUNCTION private.lgpd_decisao_por_tabela()
RETURNS TABLE (tabela text, coluna text, decisao text)
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $$
  VALUES
    -- dado pessoal sem obrigação legal: apagado
    ('public.appointment_holds', 'client_id', 'apagar'),
    ('public.barber_waiting_list', 'client_id', 'apagar'),
    ('public.before_after_photos', 'client_id', 'apagar'),
    ('public.brizu_observacoes_da_ficha', 'client_id', 'apagar'),
    ('public.brow_profiles', 'client_id', 'apagar'),
    ('public.client_google_contacts', 'client_id', 'apagar'),
    ('public.client_group_members', 'client_id', 'apagar'),
    ('public.client_photos', 'client_id', 'apagar'),
    ('public.hair_profiles', 'client_id', 'apagar'),
    ('public.lash_profiles', 'client_id', 'apagar'),
    ('public.loyalty_accounts', 'client_id', 'apagar'),
    ('public.loyalty_redemptions', 'client_id', 'apagar'),
    ('public.loyalty_transactions', 'client_id', 'apagar'),
    ('public.nail_profiles', 'client_id', 'apagar'),
    ('public.recommended_returns', 'client_id', 'apagar'),
    ('public.recovery_log', 'client_id', 'apagar'),
    ('public.referrals', 'referrer_client_id', 'apagar'),
    ('public.sofia_actions', 'customer_id', 'apagar'),
    ('public.whatsapp_campaign_recipients', 'client_id', 'apagar'),
    ('public.whatsapp_conversations', 'client_id', 'apagar'),
    ('private.brizu_f23_telefone_antes', 'client_id', 'apagar'),
    ('private.brizu_r49_antes', 'client_id', 'apagar'),
    -- registro clínico, técnico ou de consentimento: imutável (guard_immutable),
    -- fica como está, ligado à ficha sem identificação (decisão (b) do
    -- orquestrador, 15/12/2026). Base: LGPD art. 16, I e art. 7, VI (prova em
    -- eventual ação; CDC art. 27, 5 anos) e art. 8, §2 (prova do consentimento).
    -- Textos livres dentro deles podem conter dado identificador e ficam pela
    -- mesma base. Prazo proposto: 5 anos (pendente de aprovação da dona; a F4 o
    -- usa como parâmetro).
    ('public.aesthetic_anamnesis', 'client_id', 'reter'),
    ('public.brow_mappings', 'client_id', 'reter'),
    ('public.brow_service_records', 'client_id', 'reter'),
    ('public.chemical_history', 'client_id', 'reter'),
    ('public.client_consents', 'client_id', 'reter'),
    ('public.color_formulas', 'client_id', 'reter'),
    ('public.lash_mappings', 'client_id', 'reter'),
    ('public.lash_service_records', 'client_id', 'reter'),
    ('public.nail_extension_records', 'client_id', 'reter'),
    ('public.nail_service_records', 'client_id', 'reter'),
    -- não é imutável, mas apagá-lo levaria junto protocol_executions, que é
    ('public.procedure_records', 'client_id', 'reter'),
    -- registro fiscal ou de negócio: mantido sem texto livre e sem identificação
    ('public.appointments', 'client_id', 'manter'),
    ('public.barber_no_show_events', 'client_id', 'manter'),
    ('public.client_packages', 'client_id', 'manter'),
    ('public.comandas', 'client_id', 'manter'),
    ('public.coupon_redemptions', 'client_id', 'manter'),
    ('public.nps_responses', 'client_id', 'manter'),
    ('public.subscriptions', 'client_id', 'manter'),
    -- ficam, sem o vínculo com a ficha
    ('public.clientes_telefone_conciliacao', 'titular_id', 'desligar'),
    ('public.marketplace_leads', 'client_id', 'desligar'),
    ('public.referrals', 'referred_client_id', 'desligar'),
    -- registro sem dado pessoal (carimbos e marcas internas) ou o próprio pedido
    ('private.brizu_ficha_criada', 'client_id', 'ficha'),
    ('private.brizu_fichas_com_pedido_de_exclusao', 'client_id', 'ficha'),
    ('public.lgpd_pedidos_titular', 'client_id', 'ficha');
$$;

CREATE OR REPLACE FUNCTION public.lgpd_anonimizar_ficha(_ator_id uuid, _pedido_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_loja uuid;
  v_titular_pedido uuid;
  v_titular_conta uuid;
  v_titular_user uuid;
  v_contas uuid[];
  v_ficha public.clients;
  v_pedido record;
  v_fone text;
  v_conversas uuid[];
  v_arquivos integer := 0;
  v_n integer;
BEGIN
  IF _ator_id IS NULL OR _pedido_id IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = '22004', MESSAGE = 'parametros_obrigatorios';
  END IF;
  -- travas na ordem das exclusões em cascata: contas, loja, ficha, pedido.
  -- Contas: a de quem age (respondido_por, archived_by e actor_id têm FK para
  -- ela) e as do titular (dono do pedido e as duas contas da ficha), em ordem de
  -- id. Excluir a conta do titular trava o pedido (gatilho BEFORE DELETE) antes
  -- da ficha (cascata); travando a conta dele primeiro, a anonimização e a
  -- exclusão nunca se cruzam (uma espera a outra, sem deadlock).
  SELECT p.shop_id, p.user_id, c.auth_user_id, c.user_id
    INTO v_loja, v_titular_pedido, v_titular_conta, v_titular_user
    FROM public.lgpd_pedidos_titular AS p
    LEFT JOIN public.clients AS c ON c.id = p.client_id
   WHERE p.id = _pedido_id;
  v_contas := ARRAY(SELECT DISTINCT x FROM pg_catalog.unnest(ARRAY[
                _ator_id, v_titular_pedido, v_titular_conta, v_titular_user]) AS x
                WHERE x IS NOT NULL ORDER BY x);
  PERFORM 1 FROM auth.users AS u WHERE u.id = ANY (v_contas) ORDER BY u.id FOR KEY SHARE;
  IF NOT EXISTS (SELECT 1 FROM auth.users AS u WHERE u.id = _ator_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao_na_loja';
  END IF;
  IF v_loja IS NULL OR NOT private.lgpd_gerencia_loja(v_loja, _ator_id) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao_na_loja';
  END IF;
  PERFORM 1 FROM public.shops AS s WHERE s.id = v_loja FOR KEY SHARE;
  SELECT c.* INTO v_ficha
    FROM public.clients AS c
   WHERE c.id = (SELECT p.client_id FROM public.lgpd_pedidos_titular AS p WHERE p.id = _pedido_id)
     AND c.shop_id = v_loja
     FOR UPDATE;
  SELECT p.id, p.user_id, p.shop_id, p.client_id, p.status INTO v_pedido
    FROM public.lgpd_pedidos_titular AS p WHERE p.id = _pedido_id FOR UPDATE;
  -- releitura com as travas: o pedido pode ter mudado de loja (loja apagada) ou
  -- de situação (respondido, cancelado ou encerrado por outra transação)
  IF v_pedido.shop_id IS DISTINCT FROM v_loja THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao_na_loja';
  END IF;
  IF v_pedido.status <> 'aberto' OR v_ficha.id IS NULL
     OR v_pedido.client_id IS DISTINCT FROM v_ficha.id THEN
    RETURN pg_catalog.jsonb_build_object('situacao', 'ja_respondido');
  END IF;
  -- conta ligada à ficha ou ao pedido entre a leitura e a trava: sem a trava da
  -- conta nova, a ordem não vale; a transação desiste e o pedido segue aberto
  IF (v_ficha.auth_user_id IS NOT NULL AND NOT v_ficha.auth_user_id = ANY (v_contas))
     OR (v_ficha.user_id IS NOT NULL AND NOT v_ficha.user_id = ANY (v_contas))
     OR (v_pedido.user_id IS NOT NULL AND NOT v_pedido.user_id = ANY (v_contas)) THEN
    RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'tente_de_novo';
  END IF;

  -- o pedido primeiro: limpar a conta da ficha dispara o gatilho de troca de
  -- dono, que encerraria um pedido ainda aberto
  UPDATE public.lgpd_pedidos_titular
     SET status = 'anonimizado', respondido_em = pg_catalog.now(), respondido_por = _ator_id
   WHERE id = _pedido_id;

  -- ficha já anonimizada (por outro pedido): o atendimento fica registrado e
  -- nada mais é apagado
  IF v_ficha.anonimizada_em IS NULL THEN
    v_fone := private.brizu_cadastro_fone_nacional(v_ficha.phone);

    -- arquivos: entram na fila ANTES de as linhas sumirem
    INSERT INTO private.lgpd_arquivos_a_apagar (bucket, caminho, prefixo, pedido_id)
    SELECT 'before-after', b.storage_path, false, _pedido_id
      FROM public.before_after_photos AS b
     WHERE b.client_id = v_ficha.id AND COALESCE(b.storage_path, '') <> ''
       AND b.storage_path !~ '\.\.' AND b.storage_path !~ '^/'
    ON CONFLICT (bucket, caminho) DO NOTHING;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_arquivos := v_arquivos + v_n;

    -- WhatsApp (D3): a conversa inteira, pela ficha ou pelo telefone dela na
    -- loja; pelo telefone só a conversa SEM ficha (a ligada a outra ficha, numa
    -- conciliação de telefone repetido, é da outra pessoa e fica)
    SELECT pg_catalog.array_agg(w.id) INTO v_conversas
      FROM public.whatsapp_conversations AS w
     WHERE w.shop_id = v_ficha.shop_id
       AND (w.client_id = v_ficha.id
            OR (w.client_id IS NULL AND v_fone IS NOT NULL
                AND private.brizu_cadastro_fone_nacional(w.phone) = v_fone));
    IF v_conversas IS NOT NULL THEN
      INSERT INTO private.lgpd_arquivos_a_apagar (bucket, caminho, prefixo, pedido_id)
      SELECT 'whatsapp-media', v_ficha.shop_id::text || '/' || c::text || '/', true, _pedido_id
        FROM pg_catalog.unnest(v_conversas) AS c
      ON CONFLICT (bucket, caminho) DO NOTHING;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      v_arquivos := v_arquivos + v_n;
      -- mensagens, registros, mídia e filas de envio saem pelo CASCADE
      DELETE FROM public.whatsapp_conversations WHERE id = ANY (v_conversas);
    END IF;
    DELETE FROM public.whatsapp_campaign_recipients WHERE client_id = v_ficha.id;

    -- Sofia: perfis, previsões, oportunidades, sinais e ações sobre a pessoa
    DELETE FROM public.sales_hint_events WHERE customer_id = v_ficha.id;
    DELETE FROM public.sofia_action_recommendations WHERE customer_id = v_ficha.id;
    DELETE FROM public.sofia_actions WHERE customer_id = v_ficha.id;
    DELETE FROM public.sofia_customer_profiles WHERE customer_id = v_ficha.id;
    DELETE FROM public.sofia_opportunities WHERE customer_id = v_ficha.id;
    DELETE FROM public.sofia_relationship_health WHERE customer_id = v_ficha.id;
    DELETE FROM public.sofia_relationship_hint_events WHERE customer_id = v_ficha.id;
    DELETE FROM public.sofia_return_predictions WHERE customer_id = v_ficha.id;

    -- dado pessoal sem obrigação legal (os registros clínicos, técnicos e de
    -- consentimento ficam: são imutáveis, ver "reter" em lgpd_decisao_por_tabela)
    DELETE FROM public.appointment_holds WHERE client_id = v_ficha.id;
    DELETE FROM public.barber_waiting_list WHERE client_id = v_ficha.id;
    DELETE FROM public.before_after_photos WHERE client_id = v_ficha.id;
    DELETE FROM public.brizu_observacoes_da_ficha WHERE client_id = v_ficha.id;
    DELETE FROM public.brow_profiles WHERE client_id = v_ficha.id;
    DELETE FROM public.client_google_contacts WHERE client_id = v_ficha.id;
    DELETE FROM public.client_group_members WHERE client_id = v_ficha.id;
    -- client_photos não tem bucket no Brizu (20261124002020, 20261124002590):
    -- o storage_path é de fora; sai o registro, não há arquivo nosso para apagar
    DELETE FROM public.client_photos WHERE client_id = v_ficha.id;
    DELETE FROM public.hair_profiles WHERE client_id = v_ficha.id;
    DELETE FROM public.lash_profiles WHERE client_id = v_ficha.id;
    DELETE FROM public.loyalty_redemptions WHERE client_id = v_ficha.id;
    DELETE FROM public.loyalty_transactions WHERE client_id = v_ficha.id;
    DELETE FROM public.loyalty_accounts WHERE client_id = v_ficha.id;
    DELETE FROM public.nail_profiles WHERE client_id = v_ficha.id;
    DELETE FROM public.recommended_returns WHERE client_id = v_ficha.id;
    DELETE FROM public.recovery_log WHERE client_id = v_ficha.id;
    DELETE FROM public.referrals WHERE referrer_client_id = v_ficha.id;
    DELETE FROM private.brizu_f23_telefone_antes WHERE client_id = v_ficha.id;

    -- ficam, sem o vínculo
    UPDATE public.referrals SET referred_client_id = NULL WHERE referred_client_id = v_ficha.id;
    -- lead do marketplace: fica a contagem (cidade, serviço, origem), sem nada
    -- que ligue à pessoa (metadata, utm e sessão aceitam qualquer coisa do anon)
    UPDATE public.marketplace_leads
       SET client_id = NULL, session_id = NULL, metadata = NULL, utm = NULL
     WHERE client_id = v_ficha.id;
    UPDATE public.clientes_telefone_conciliacao
       SET titular_id = NULL WHERE titular_id = v_ficha.id;
    UPDATE public.clientes_telefone_conciliacao
       SET client_ids = pg_catalog.array_remove(client_ids, v_ficha.id)
     WHERE v_ficha.id = ANY (client_ids);

    -- registro fiscal ou de negócio: fica, sem texto livre e sem nome
    UPDATE public.appointments SET notes = NULL, cancellation_reason = NULL
     WHERE client_id = v_ficha.id AND (notes IS NOT NULL OR cancellation_reason IS NOT NULL);
    UPDATE public.comandas SET notes = NULL WHERE client_id = v_ficha.id AND notes IS NOT NULL;
    UPDATE public.nps_responses SET comment = NULL WHERE client_id = v_ficha.id AND comment IS NOT NULL;
    UPDATE public.barber_no_show_events SET notes = NULL WHERE client_id = v_ficha.id AND notes IS NOT NULL;
    UPDATE public.customer_payments SET customer_name = 'Cliente removido'
     WHERE client_id = v_ficha.id AND customer_name IS DISTINCT FROM 'Cliente removido';

    -- a ficha
    UPDATE public.clients
       SET name = 'Cliente removido', phone = '', email = NULL, birthday = NULL, notes = NULL,
           stripe_customer_id = NULL, default_payment_method_id = NULL,
           preferred_professional_id = NULL, auth_user_id = NULL, user_id = NULL,
           loyalty_points = 0, cashback_balance = 0,
           archived_at = COALESCE(archived_at, pg_catalog.now()),
           archived_by = COALESCE(archived_by, _ator_id),
           anonimizada_em = pg_catalog.now()
     WHERE id = v_ficha.id;
  END IF;

  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, metadata)
  VALUES ('lgpd.pedido.anonimizado', _ator_id, v_pedido.user_id, v_loja,
          pg_catalog.jsonb_build_object('pedido_id', _pedido_id, 'arquivos', v_arquivos));
  RETURN pg_catalog.jsonb_build_object('situacao', 'anonimizado', 'arquivos', v_arquivos);
END;
$$;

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
           -- 1904 = ano não informado (convenção da coluna): o titular nunca recebe o ano cru
           'aniversario', CASE WHEN pg_catalog.date_part('year', c.birthday) = 1904
                               THEN pg_catalog.to_char(c.birthday, 'DD/MM') || ' (ano não informado)'
                               ELSE pg_catalog.to_char(c.birthday, 'YYYY-MM-DD') END,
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
           'origem', cc.origem,
           'texto_aceito', CASE WHEN cc.status = 'accepted' THEN cc.texto_apresentado END,
           'registrado_em', cc.created_at) ORDER BY cc.created_at, cc.id), '[]'::jsonb)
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
        'consentimentos', 'Autorizações e recusas registradas (tipo, documento, versão e datas), de onde veio cada decisão (origem: app, link, equipe ou whatsapp; vazio nos registros mais antigos) e, no aceite feito por você, o texto exato que você viu (texto_aceito).',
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

NOTIFY pgrst, 'reload schema';
COMMIT;
