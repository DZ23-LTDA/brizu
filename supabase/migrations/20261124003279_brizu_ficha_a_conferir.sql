-- Ficha a conferir (número parado): quem herda o número e escreve pelo WhatsApp não recebe nome, pontos,
-- pacotes nem histórico de quem o usava antes, até a equipe confirmar o cadastro.
--   * parado = mais de 90 dias entre duas atividades da ficha (criação, agendamento, atendimento, mensagem
--     recebida) ou entre a última delas e agora. Olhar o INTERVALO, e não a última atividade, faz o "oi" e o
--     agendamento de quem acabou de chegar não liberarem nada.
--   * conta no site ou no app não libera, mesmo de e-mail verdadeiro ou com passkey: ela prova quem entra, não
--     quem está com o número agora. O que a própria conta marca pelo site também não conta como atividade do número.
--     Aqui só se decide o WhatsApp; no site e no app, com a conta aberta, nada muda.
--   * a equipe trocar o telefone recomeça a conferência para o número novo.
-- A pessoa segue agendando normalmente; só o que era de antes espera.
-- Prova: tests/sql/ficha-a-conferir.sql

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE TABLE private.brizu_ficha_numero (
  client_id uuid PRIMARY KEY REFERENCES public.clients(id) ON DELETE CASCADE,
  trocado_em timestamptz,
  confirmado_em timestamptz,
  confirmado_por uuid
);
REVOKE ALL ON TABLE private.brizu_ficha_numero FROM PUBLIC, anon, authenticated, service_role;

-- O prazo mora só aqui (o login usa a mesma, na 3377): parada = sem registro anterior, ou mais de 90 dias
-- entre os dois momentos.
CREATE OR REPLACE FUNCTION private.brizu_parada(_antes timestamptz, _depois timestamptz DEFAULT now())
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  SELECT _antes IS NULL OR _depois - _antes > interval '90 days'
$$;
REVOKE ALL ON FUNCTION private.brizu_parada(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated, service_role;

-- A regra num lugar só: NULL = ficha liberada; senão, a partir de quando vale o que é de quem tem o número
-- hoje. Ficha que não existe: agora (nada de antes).
CREATE OR REPLACE FUNCTION private.brizu_ficha_a_conferir_desde(_client uuid)
RETURNS timestamptz
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_ficha public.clients%ROWTYPE;
  v_numero private.brizu_ficha_numero%ROWTYPE;
  v_parada timestamptz;
BEGIN
  SELECT * INTO v_ficha FROM public.clients c WHERE c.id = _client;
  IF NOT FOUND THEN
    RETURN now();
  END IF;
  SELECT * INTO v_numero FROM private.brizu_ficha_numero n WHERE n.client_id = _client;

  IF v_numero.trocado_em > coalesce(v_numero.confirmado_em, '-infinity') THEN
    RETURN v_numero.trocado_em;
  END IF;

  -- começo do trecho atual: a primeira atividade depois da última parada longa
  WITH atividade AS (
    SELECT v_ficha.created_at AS em
    UNION ALL
    -- o que a própria conta marcou pelo site não é atividade do número
    SELECT a.created_at FROM public.appointments a
     WHERE a.client_id = _client
       AND NOT coalesce(a.agendado_por IN (v_ficha.auth_user_id, v_ficha.user_id), false)
    UNION ALL
    SELECT a.starts_at FROM public.appointments a
     WHERE a.client_id = _client AND a.starts_at <= now() AND a.status NOT IN ('canceled', 'no_show')
       AND NOT coalesce(a.agendado_por IN (v_ficha.auth_user_id, v_ficha.user_id), false)
    UNION ALL
    SELECT m.created_at
      FROM public.whatsapp_conversations w
      JOIN public.whatsapp_messages m ON m.conversation_id = w.id AND m.direction = 'inbound'
     WHERE w.shop_id = v_ficha.shop_id
       -- mensagem de antes de a ficha existir não é atividade dela (a ficha aberta hoje para um número
       -- antigo não nasce "a conferir")
       AND m.created_at >= v_ficha.created_at
       AND (w.client_id = _client
            OR private.brizu_cadastro_fone_nacional(w.phone) = private.brizu_cadastro_fone_nacional(v_ficha.phone))
    UNION ALL
    SELECT v_numero.confirmado_em WHERE v_numero.confirmado_em IS NOT NULL
    UNION ALL
    SELECT now()
  ), intervalos AS (
    SELECT em, lag(em) OVER (ORDER BY em) AS antes FROM atividade
  )
  SELECT max(i.em) INTO v_parada
    FROM intervalos i
   WHERE i.antes IS NOT NULL AND private.brizu_parada(i.antes, i.em)
     AND i.em > coalesce(v_numero.confirmado_em, '-infinity');

  IF v_parada IS NULL THEN
    RETURN NULL;
  END IF;
  -- conta no site, mesmo de e-mail verdadeiro, não libera: prova quem entra, não quem está com o número
  RETURN v_parada;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_ficha_a_conferir_desde(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- o servidor (Sofia, avisos, fila) lê por aqui
CREATE OR REPLACE FUNCTION public.brizu_fichas_a_conferir(_client_ids uuid[])
RETURNS TABLE (client_id uuid, desde timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT x.id, d.desde
    FROM unnest(_client_ids) AS x(id)
   CROSS JOIN LATERAL (SELECT private.brizu_ficha_a_conferir_desde(x.id) AS desde) d
   WHERE d.desde IS NOT NULL
$$;
COMMENT ON FUNCTION public.brizu_fichas_a_conferir(uuid[]) IS
  'Brizu 3279: quais destas fichas esperam conferência (número parado) e desde quando. Só o servidor.';
REVOKE ALL ON FUNCTION public.brizu_fichas_a_conferir(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_fichas_a_conferir(uuid[]) TO service_role;

-- a tela da equipe que monta a mensagem ("clientes que sumiram") precisa saber de quem tirar o nome
CREATE OR REPLACE FUNCTION public.brizu_fichas_sem_nome_na_mensagem(_client_ids uuid[])
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  -- na dúvida, sem nome: só sai da lista a ficha que quem pergunta atende E que está liberada
  SELECT x.id FROM unnest(_client_ids) AS x(id)
   WHERE NOT EXISTS (
     SELECT 1 FROM public.clients c
      WHERE c.id = x.id AND public.is_shop_staff(c.shop_id, auth.uid()) IS TRUE
        AND private.brizu_ficha_a_conferir_desde(c.id) IS NULL)
$$;
COMMENT ON FUNCTION public.brizu_fichas_sem_nome_na_mensagem(uuid[]) IS
  'Brizu 3279: destas fichas da loja, quais recebem a mensagem sem o nome. Só a equipe.';
REVOKE ALL ON FUNCTION public.brizu_fichas_sem_nome_na_mensagem(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_fichas_sem_nome_na_mensagem(uuid[]) TO authenticated, service_role;

-- o que a equipe vê na ficha: só quem pode editá-la
CREATE OR REPLACE FUNCTION public.brizu_numero_da_ficha(_client uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'a_conferir', private.brizu_ficha_a_conferir_desde(c.id) IS NOT NULL,
    'tem_pacote', EXISTS (SELECT 1 FROM public.client_packages p
                           WHERE p.client_id = c.id AND p.status = 'active' AND p.sessions_used < p.total_sessions
                             AND (p.expires_at IS NULL OR p.expires_at >= now())))
    FROM public.clients c
   WHERE c.id = _client AND c.anonimizada_em IS NULL
     AND auth.uid() IS NOT NULL AND public.is_shop_staff(c.shop_id, auth.uid()) IS TRUE
$$;
COMMENT ON FUNCTION public.brizu_numero_da_ficha(uuid) IS
  'Brizu 3279: se a ficha espera conferência do número e se há pacote com saldo. Só a equipe que edita a ficha.';
REVOKE ALL ON FUNCTION public.brizu_numero_da_ficha(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_numero_da_ficha(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.brizu_confirmar_numero_da_ficha(_client uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_loja uuid;
BEGIN
  SELECT c.shop_id INTO v_loja FROM public.clients c
   WHERE c.id = _client AND c.anonimizada_em IS NULL
     -- ninguém confirma a si mesmo
     AND auth.uid() IS DISTINCT FROM c.auth_user_id AND auth.uid() IS DISTINCT FROM c.user_id
     FOR UPDATE;
  IF auth.uid() IS NULL OR v_loja IS NULL OR public.is_shop_staff(v_loja, auth.uid()) IS NOT TRUE
     OR public.dz23_can_write(v_loja) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'sem_permissao';
  END IF;
  INSERT INTO private.brizu_ficha_numero (client_id, confirmado_em, confirmado_por)
  VALUES (_client, now(), auth.uid())
  ON CONFLICT (client_id) DO UPDATE SET confirmado_em = now(), confirmado_por = auth.uid();
  INSERT INTO public.platform_audit_log (action, actor_id, target_shop_id, metadata)
  VALUES ('ficha.numero_confirmado', auth.uid(), v_loja, jsonb_build_object('ficha_id', _client));
  RETURN public.brizu_numero_da_ficha(_client);
END;
$$;
COMMENT ON FUNCTION public.brizu_confirmar_numero_da_ficha(uuid) IS
  'Brizu 3279: a equipe confirma que o número continua sendo da pessoa da ficha.';
REVOKE ALL ON FUNCTION public.brizu_confirmar_numero_da_ficha(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_confirmar_numero_da_ficha(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION private.brizu_numero_da_ficha_trocado()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.anonimizada_em IS NOT NULL THEN
    DELETE FROM private.brizu_ficha_numero WHERE client_id = NEW.id;
  -- mesmo número escrito de outro jeito não conta; a própria conta trocando o seu número também não. Mesmo
  -- sem agendamento há o que esconder: nome, pontos, pacote
  ELSIF coalesce(private.brizu_cadastro_fone_nacional(NEW.phone), NEW.phone, '')
          IS DISTINCT FROM coalesce(private.brizu_cadastro_fone_nacional(OLD.phone), OLD.phone, '')
        AND (auth.uid() IS NULL
             OR (auth.uid() IS DISTINCT FROM OLD.auth_user_id AND auth.uid() IS DISTINCT FROM OLD.user_id)) THEN
    INSERT INTO private.brizu_ficha_numero (client_id, trocado_em) VALUES (NEW.id, now())
    ON CONFLICT (client_id) DO UPDATE SET trocado_em = now();
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_numero_da_ficha_trocado() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER zz_brizu_numero_da_ficha_trocado
  AFTER UPDATE OF phone, anonimizada_em ON public.clients
  FOR EACH ROW EXECUTE FUNCTION private.brizu_numero_da_ficha_trocado();

-- Duas funções vigentes ganham uma linha cada; a troca é por trecho e falha se o trecho não for o esperado.
-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3279: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

-- 1) a reserva pela Sofia não consome sessão de pacote de ficha a conferir
SELECT pg_temp.trocar(
  'public.sofia_reservar_por_mensagem(uuid,uuid,uuid,uuid,uuid,uuid,timestamptz,timestamptz,numeric,text,text,boolean)',
  'AND cp.client_id = _client_id',
  'AND cp.client_id = _client_id
     AND private.brizu_ficha_a_conferir_desde(_client_id) IS NULL');

-- 2) "baixar meus dados": quando o estabelecimento confirmou o número
SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
  '''confirmada_pelo_estabelecimento_em'',',
  '''numero_confirmado_pelo_estabelecimento_em'', (SELECT n.confirmado_em FROM private.brizu_ficha_numero AS n
                                                   WHERE n.client_id = c.id
                                                     AND private.brizu_ficha_corte(c.id, _user_id) = ''-infinity''),
           ''confirmada_pelo_estabelecimento_em'',');

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
