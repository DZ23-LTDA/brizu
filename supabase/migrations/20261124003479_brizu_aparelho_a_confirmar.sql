-- Conta só de WhatsApp: o aparelho que ela não conhece só enxerga o que foi criado depois da entrada dele.
--
--   1. Aparelho provado: aquele em que a conta nasceu, e os que já eram dela no dia desta migração. O resto fica a confirmar.
--   2. A sessão de um aparelho a confirmar não lê cadastro, pontos, pacotes, assinatura nem horário de antes, e não mexe neles, nem no
--      que "a própria conta marcou": quem herda o número entra na MESMA conta.
--   3. Pôr e-mail num aparelho a confirmar não vira prova: a conta continua com a regra (private.brizu_contas_por_aparelho). Posto num
--      aparelho provado, ou por um resgate aprovado, quem entra depois disso vê tudo: passou pelo e-mail ou pela senha.
--   4. O código do WhatsApp só basta em aparelho provado, e só ele responde "fui eu" (20261124003447).
-- Na dúvida, esconde: token sem sessão viva não vê nada de antes. O tempo sozinho não libera.
-- Quem tem e-mail verdadeiro desde o começo, a equipe e o servidor não mudam.
-- Depois das 20261124003336, 20261124003434 e 20261124003447.
-- Prova: tests/sql/aparelho-a-confirmar.sql. Roteiro: item 1.220.
-- Rollback: docs/deploy/rollback/20261124003479-desfaz-aparelho-a-confirmar.sql.
BEGIN;

SET LOCAL lock_timeout = '10s';

-- ── tabelas ──────────────────────────────────────────────────────────────────────────────
ALTER TABLE private.brizu_aparelhos ADD COLUMN provado_em timestamptz, ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX brizu_aparelhos_id ON private.brizu_aparelhos (id);
UPDATE private.brizu_aparelhos SET provado_em = now();

CREATE TABLE private.brizu_sessoes_do_aparelho (
  session_id uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  segredo_hash text NOT NULL,
  FOREIGN KEY (user_id, segredo_hash) REFERENCES private.brizu_aparelhos (user_id, segredo_hash) ON DELETE CASCADE
);
CREATE INDEX brizu_sessoes_do_aparelho_aparelho ON private.brizu_sessoes_do_aparelho (user_id, segredo_hash);
REVOKE ALL ON TABLE private.brizu_sessoes_do_aparelho FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_sessoes_do_aparelho IS
  'Brizu 3479: em que aparelho cada sessão está. Uma sessão não troca de aparelho.';

CREATE TABLE private.brizu_fichas_do_aparelho (
  aparelho_id uuid NOT NULL REFERENCES private.brizu_aparelhos (id) ON DELETE CASCADE,
  client_id uuid NOT NULL REFERENCES public.clients (id) ON DELETE CASCADE,
  confirmada_em timestamptz NOT NULL DEFAULT now(),
  confirmada_por uuid,
  PRIMARY KEY (aparelho_id, client_id)
);
CREATE INDEX brizu_fichas_do_aparelho_ficha ON private.brizu_fichas_do_aparelho (client_id);
REVOKE ALL ON TABLE private.brizu_fichas_do_aparelho FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_fichas_do_aparelho IS
  'Brizu 3479: fichas que o estabelecimento abriu para um aparelho a confirmar. Quem grava é a 20261124003497.';

-- ficha anonimizada não deixa rastro de quem a abriu
CREATE FUNCTION private.brizu_ficha_anonimizada_fecha_aparelhos()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  DELETE FROM private.brizu_fichas_do_aparelho WHERE client_id = NEW.id;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_ficha_anonimizada_fecha_aparelhos() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER zz_brizu_ficha_anonimizada_fecha_aparelhos
  AFTER UPDATE ON public.clients
  FOR EACH ROW WHEN (NEW.anonimizada_em IS NOT NULL)
  EXECUTE FUNCTION private.brizu_ficha_anonimizada_fecha_aparelhos();
-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3479: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;
SELECT pg_temp.trocar(
  'private.lgpd_decisao_por_tabela()',
  '(''private.brizu_ficha_ligada'', ''client_id'', ''apagar''),',
  '(''private.brizu_ficha_ligada'', ''client_id'', ''apagar''),
    (''private.brizu_fichas_do_aparelho'', ''client_id'', ''apagar''),');

CREATE TABLE private.brizu_contas_por_aparelho (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  -- sessão aberta antes disto já era da pessoa
  livre_ate timestamptz,
  -- e-mail posto por quem provou: sessão aberta depois disto passou por ele
  livre_desde timestamptz
);
REVOKE ALL ON TABLE private.brizu_contas_por_aparelho FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON TABLE private.brizu_contas_por_aparelho IS
  'Brizu 3479: contas que nasceram só de WhatsApp e continuam com o corte por aparelho, mesmo depois de ganhar e-mail.';
INSERT INTO private.brizu_contas_por_aparelho (user_id, livre_ate)
SELECT u.id, now() FROM auth.users u WHERE private.brizu_conta_so_de_whatsapp(u.id);

-- ── o corte ──────────────────────────────────────────────────────────────────────────────
-- -infinity = vê tudo; infinity = nada de antes
CREATE FUNCTION private.brizu_sessao_da_conta_ve_desde(_conta uuid, _sessao text)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN _conta IS NULL THEN '-infinity'::timestamptz
    WHEN NOT private.brizu_conta_so_de_whatsapp(_conta)
         AND NOT EXISTS (SELECT 1 FROM private.brizu_contas_por_aparelho c WHERE c.user_id = _conta) THEN '-infinity'::timestamptz
    ELSE coalesce((
      SELECT CASE WHEN a.provado_em IS NOT NULL OR s.created_at < c.livre_ate OR s.created_at > c.livre_desde
                       -- a conta nasceu nesta sessão, e nenhum aparelho se apresentou ainda
                       OR (s.created_at < u.created_at + interval '1 hour'
                           AND NOT EXISTS (SELECT 1 FROM private.brizu_aparelhos o WHERE o.user_id = s.user_id))
                  THEN '-infinity'::timestamptz
                  -- entrar de novo no mesmo aparelho não esconde o que a pessoa fez nele
                  ELSE least(s.created_at, a.estreia) END
        FROM auth.sessions s
        JOIN auth.users u ON u.id = s.user_id
        LEFT JOIN private.brizu_sessoes_do_aparelho x ON x.session_id = s.id AND x.user_id = s.user_id
        LEFT JOIN private.brizu_aparelhos a ON a.user_id = x.user_id AND a.segredo_hash = x.segredo_hash
        LEFT JOIN private.brizu_contas_por_aparelho c ON c.user_id = s.user_id
       WHERE s.user_id = _conta
         AND s.id = CASE WHEN _sessao ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN _sessao::uuid END
    ), 'infinity'::timestamptz) END
$$;
REVOKE ALL ON FUNCTION private.brizu_sessao_da_conta_ve_desde(uuid, text) FROM PUBLIC, anon, authenticated, service_role;

-- a política de leitura roda como o cliente, que não alcança o esquema private
CREATE FUNCTION public.brizu_sessao_ve_desde()
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT private.brizu_sessao_da_conta_ve_desde(auth.uid(), auth.jwt() ->> 'session_id')
$$;
COMMENT ON FUNCTION public.brizu_sessao_ve_desde() IS
  'Brizu 3479: a partir de quando a sessão de quem chama enxerga a própria conta. -infinity = tudo.';
REVOKE ALL ON FUNCTION public.brizu_sessao_ve_desde() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sessao_ve_desde() TO authenticated, service_role;

-- o que entrou nesta ficha, nesta data, aparece para esta sessão: é de depois da entrada, ou o estabelecimento abriu a ficha
CREATE FUNCTION public.brizu_sessao_ve(_client uuid, _em timestamptz)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(_em >= public.brizu_sessao_ve_desde(), false)
         OR EXISTS (SELECT 1 FROM private.brizu_sessoes_do_aparelho x
                      JOIN private.brizu_aparelhos a ON a.user_id = x.user_id AND a.segredo_hash = x.segredo_hash
                      JOIN private.brizu_fichas_do_aparelho f ON f.aparelho_id = a.id
                      JOIN auth.sessions s ON s.id = x.session_id AND s.user_id = x.user_id
                      JOIN public.clients c ON c.id = f.client_id AND x.user_id IN (c.auth_user_id, c.user_id)
                     WHERE x.user_id = auth.uid() AND x.session_id::text = auth.jwt() ->> 'session_id' AND f.client_id = _client)
$$;
COMMENT ON FUNCTION public.brizu_sessao_ve(uuid, timestamptz) IS
  'Brizu 3479: a sessão de quem chama enxerga o que entrou nesta ficha nesta data.';
REVOKE ALL ON FUNCTION public.brizu_sessao_ve(uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_sessao_ve(uuid, timestamptz) TO authenticated, service_role;

-- a regra da 20261124003336 e, junto, a da sessão; _desde nulo = o cadastro inteiro, que vale pela data da ficha
CREATE OR REPLACE FUNCTION public.brizu_ficha_mostra(_client uuid, _desde timestamptz)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM private.brizu_ficha_ligada l
     WHERE l.client_id = _client AND l.user_id = auth.uid()
       AND l.so_telefone AND l.confirmada_em IS NULL
       AND (_desde IS NULL OR _desde < coalesce(l.ligada_em, 'infinity'::timestamptz))
  ) AND public.brizu_sessao_ve(_client, coalesce(_desde, (SELECT c.created_at FROM public.clients c WHERE c.id = _client), '-infinity'))
$$;

CREATE OR REPLACE FUNCTION public.brizu_horario_mostra(_appointment_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT NOT private.brizu_horario_a_conferir(_appointment_id)
         AND NOT EXISTS (SELECT 1 FROM public.appointments a
                          WHERE a.id = _appointment_id AND NOT public.brizu_sessao_ve(a.client_id, a.created_at))
$$;

DROP POLICY "customers read own appointments" ON public.appointments;
CREATE POLICY "customers read own appointments" ON public.appointments
  FOR SELECT TO authenticated
  USING (public.eh_agendamento_do_usuario(client_id, agendado_por)
     -- vale também para o que a própria conta marcou
     AND (created_at >= (SELECT public.brizu_sessao_ve_desde()) OR public.brizu_sessao_ve(client_id, created_at))
     AND (agendado_por = (SELECT auth.uid()) OR public.brizu_horario_mostra(id)));

CREATE OR REPLACE FUNCTION private.brizu_horario_de_antes_nao_muda()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_marquei constant boolean := auth.uid() IS NOT NULL AND OLD.agendado_por IS NOT DISTINCT FROM auth.uid();
BEGIN
  IF auth.uid() IS NOT NULL
     AND (v_marquei OR EXISTS (SELECT 1 FROM public.clients c
                                WHERE c.id = OLD.client_id AND (c.auth_user_id = auth.uid() OR c.user_id = auth.uid())))
     AND NOT public.is_shop_member(OLD.shop_id, auth.uid())
     AND (NOT public.brizu_sessao_ve(OLD.client_id, OLD.created_at)
          OR (NOT v_marquei AND private.brizu_horario_a_conferir(OLD.id))) THEN
    RAISE EXCEPTION 'horario_a_conferir' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

-- ── o aparelho ───────────────────────────────────────────────────────────────────────────
-- a da 20261124003434 e, junto, a prova do aparelho e a ligação dele com a sessão
CREATE OR REPLACE FUNCTION public.brizu_reconhecer_aparelho(_segredo text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_conta constant uuid := auth.uid();
  v_sessao auth.sessions%ROWTYPE;
  v_hash text;
  v_estreia timestamptz;
  v_provado boolean;
BEGIN
  IF _segredo IS NULL OR _segredo !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'aparelho inválido' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_sessao FROM auth.sessions s
   WHERE s.id::text = auth.jwt() ->> 'session_id' AND s.user_id = v_conta;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'sem sessão' USING ERRCODE = '42501';
  END IF;
  v_hash := private.brizu_hash_do_aparelho(_segredo);
  -- dois aparelhos ao mesmo tempo: só um é o primeiro da conta
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('brizu-aparelho:' || v_conta, 0));

  -- provado: a sessão já vê tudo. Lido antes de guardar o aparelho
  v_provado := private.brizu_sessao_da_conta_ve_desde(v_conta, v_sessao.id::text) = '-infinity';

  INSERT INTO private.brizu_aparelhos AS a (user_id, segredo_hash, estreia, provado_em)
  VALUES (v_conta, v_hash, v_sessao.created_at, CASE WHEN v_provado THEN pg_catalog.now() END)
  ON CONFLICT (user_id, segredo_hash) DO UPDATE
    SET visto_em = pg_catalog.now(), provado_em = coalesce(a.provado_em, EXCLUDED.provado_em)
  RETURNING a.estreia INTO v_estreia;
  DELETE FROM private.brizu_sessoes_do_aparelho x
   WHERE x.user_id = v_conta AND NOT EXISTS (SELECT 1 FROM auth.sessions s WHERE s.id = x.session_id);
  INSERT INTO private.brizu_sessoes_do_aparelho (session_id, user_id, segredo_hash) VALUES (v_sessao.id, v_conta, v_hash)
  ON CONFLICT (session_id) DO NOTHING;

  -- só vale o que estreou numa sessão ANTERIOR a esta. Data de sessão com data de sessão, do mesmo relógio: com o do banco, uma
  -- diferença entre os dois calaria o aviso; e duas sessões novas, trocando segredos, não se avalizam
  IF v_estreia < v_sessao.created_at THEN
    UPDATE private.brizu_avisos_por_email e SET estado = 'desistido', motivo = 'aparelho_conhecido'
     WHERE e.user_id = v_conta AND e.tipo = 'conta.entrada_nova' AND e.dados ->> 'sessao' = v_sessao.id::text
       AND e.estado = 'pendente' AND e.primeira_tentativa_em IS NULL;
    RETURN;
  END IF;
  -- os 20 usados por último bastam, e ninguém enche a tabela com segredos inventados. Os provados primeiro: quem herdou o número
  -- não empurra para fora o aparelho da pessoa
  DELETE FROM private.brizu_aparelhos a
   WHERE a.user_id = v_conta
     AND a.segredo_hash NOT IN (SELECT n.segredo_hash FROM private.brizu_aparelhos n WHERE n.user_id = v_conta
                                 ORDER BY (n.provado_em IS NOT NULL) DESC, n.visto_em DESC, n.estreia DESC, n.segredo_hash LIMIT 20);
END;
$$;

-- só aparelho provado responde pelo número. Dois aparelhos de quem herdou não se avalizam
CREATE OR REPLACE FUNCTION private.brizu_responde_pelo_numero(_user_id uuid, _segredo text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM private.brizu_pedidos_do_numero p
                   JOIN private.brizu_aparelhos quem ON quem.user_id = p.user_id AND quem.segredo_hash = private.brizu_hash_do_aparelho(_segredo)
                  WHERE p.user_id = _user_id AND quem.segredo_hash <> p.aparelho_hash AND quem.provado_em IS NOT NULL);
$$;

-- ── o primeiro e-mail ────────────────────────────────────────────────────────────────────
-- na mesma transação da troca: se isto falhar, o e-mail não entra
CREATE FUNCTION private.brizu_primeiro_email_da_conta()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_provado constant boolean :=
    EXISTS (SELECT 1 FROM private.brizu_pedidos_do_numero p
              JOIN private.brizu_aparelhos a ON a.user_id = p.user_id AND a.segredo_hash = p.aparelho_hash
             WHERE p.user_id = NEW.id AND p.acao = 'email' AND p.liberacao_ate > pg_catalog.now() AND a.provado_em IS NOT NULL)
    OR EXISTS (SELECT 1 FROM private.brizu_resgates r
                WHERE r.user_id = NEW.id AND r.estado = 'liberado' AND r.liberacao_ate > pg_catalog.now());
BEGIN
  INSERT INTO private.brizu_contas_por_aparelho AS c (user_id, livre_desde)
  VALUES (NEW.id, CASE WHEN v_provado THEN pg_catalog.clock_timestamp() END)
  ON CONFLICT (user_id) DO UPDATE SET livre_desde = EXCLUDED.livre_desde;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_primeiro_email_da_conta() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER zz_brizu_primeiro_email_da_conta
  AFTER UPDATE OF email ON auth.users
  FOR EACH ROW WHEN (OLD.email ~* '^wa_.*@dz23\.local$' AND NEW.email !~* '@dz23\.local$')
  EXECUTE FUNCTION private.brizu_primeiro_email_da_conta();

-- a entrada pelo WhatsApp numa conta com e-mail: o aparelho de quem herdou não vale como conhecido
SELECT pg_temp.trocar(
  'public.brizu_entrada_whatsapp(text,text,uuid,text)',
  'AND a.visto_em > pg_catalog.now() - interval ''90 days''',
  'AND a.provado_em IS NOT NULL AND a.visto_em > pg_catalog.now() - interval ''90 days''');

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;

NOTIFY pgrst, 'reload schema';
