-- Cada mudança que o suporte faz deixa rastro (item 1.390; decisão da dona em 29/12: "Rastrear cada mudança").
--
-- Era: a sessão de suporte (20261124003453) gravava em platform_audit_log só a abertura e o fim. O que ela mudava nas cinco tabelas
-- liberadas (private.brizu_suporte_portas('gravacao')), direto ou por salvar_expediente_cas, não ficava em lugar nenhum. E as mensalidades
-- de um estabelecimento eram lidas pela plataforma sem registro.
-- É:
--   * um gatilho por linha em cada uma das cinco grava 'support.change': tabela, linha, ação, quem abriu o suporte, em quem, o
--     estabelecimento, o instante e o NOME das colunas mudadas. O conteúdo não: modelo de mensagem é texto livre;
--   * sem o registro não há mudança: o gatilho não trata erro, então a falha dele desfaz o comando inteiro;
--   * a entrada do suporte não abre se faltar o gatilho em alguma tabela da lista, ou se entrar nela (ou mudar) função que grava e ninguém conferiu;
--   * ler as mensalidades grava antes 'shop.billing_viewed', uma linha por leitura.
-- Sem sessão de suporte nada muda: o gatilho procura a sessão do token pelo índice único e sai.
--
-- Por que gatilho e não função no lugar da tabela: vale para todo caminho (API, função, cascata da chave estrangeira) e a tela não muda.
-- Travas: o gatilho é AFTER, não trava a sessão de suporte e só acrescenta linha ao registro. A chave estrangeira de actor_id pede
-- KEY SHARE na conta de quem abriu, que nunca é a conta visitada; encerrar a sessão não espera a gravação, nem o contrário.
--
-- ORDEM: depois da 20261124003401 e da 20261124003453. O banco primeiro, o app depois.
-- Prova: tests/sql/rastro-do-suporte.sql e tests/sql/rastro-do-suporte-conexao-nova.sh.
-- Desfazer: docs/deploy/rollback/20261124003596-desfaz-rastro-do-suporte.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regprocedure('private.brizu_suporte_exigir_papel(uuid)') IS NULL OR to_regprocedure('private.brizu_suporte_portas(text)') IS NULL THEN
    RAISE EXCEPTION 'aplique antes a 20261124003401 (ficha do suporte) e a 20261124003453 (sessão de suporte)';
  END IF;
END $$;

CREATE FUNCTION private.brizu_rastro_do_suporte()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
DECLARE
  s private.brizu_sessoes_de_suporte;
  v_antes jsonb;
  v_depois jsonb;
  v_linha jsonb;
  v_linha_nova jsonb;
  v_campos jsonb;
BEGIN
  -- vale também para a sessão já encerrada: o que ela conseguir gravar fica registrado
  SELECT x.* INTO s FROM private.brizu_sessoes_de_suporte AS x WHERE x.session_id = private.brizu_sessao_de_agora();
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_antes := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  v_depois := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
  -- a chave da linha, como ela era; se a mudança trocou a chave, as duas
  SELECT jsonb_object_agg(a.attname, coalesce(v_antes, v_depois) -> a.attname),
         jsonb_object_agg(a.attname, v_depois -> a.attname)
    INTO v_linha, v_linha_nova
    FROM pg_index AS i
    JOIN pg_attribute AS a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
   WHERE i.indrelid = TG_RELID AND i.indisprimary;
  IF v_linha IS NULL THEN
    RAISE EXCEPTION 'rastro do suporte: % não tem chave primária', TG_TABLE_NAME;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    SELECT coalesce(jsonb_agg(d.key ORDER BY d.key), '[]'::jsonb) INTO v_campos
      FROM jsonb_each(v_depois) AS d
     WHERE d.value IS DISTINCT FROM v_antes -> d.key AND d.key <> 'updated_at';
  END IF;

  INSERT INTO public.platform_audit_log (action, actor_id, target_user_id, target_shop_id, reason, metadata)
  VALUES ('support.change', s.ator, s.user_id, (coalesce(v_antes, v_depois) ->> 'shop_id')::uuid, s.motivo,
          jsonb_strip_nulls(jsonb_build_object(
            'suporte_id', s.id, 'tabela', TG_TABLE_NAME, 'acao', TG_OP, 'linha', v_linha,
            'linha_nova', CASE WHEN TG_OP = 'UPDATE' AND v_linha_nova <> v_linha THEN v_linha_nova END,
            'campos', v_campos)));
  RETURN NULL;
END;
$fn$;
COMMENT ON FUNCTION private.brizu_rastro_do_suporte() IS
  'Grava em platform_audit_log cada linha que a sessão de suporte muda. Não trate erro aqui: sem registro, a mudança tem de falhar.';

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY private.brizu_suporte_portas('gravacao') LOOP
    EXECUTE format('CREATE TRIGGER zz_brizu_rastro_do_suporte AFTER INSERT OR UPDATE OR DELETE ON public.%I
                    FOR EACH ROW EXECUTE FUNCTION private.brizu_rastro_do_suporte()', t);
  END LOOP;
END $$;

CREATE FUNCTION private.brizu_suporte_sem_rastro()
RETURNS text[]
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $fn$
  SELECT coalesce(array_agg(f.porta ORDER BY f.porta), '{}')
    FROM (
      SELECT 'tabela ' || n AS porta
        FROM unnest(private.brizu_suporte_portas('gravacao')) AS n
       WHERE NOT EXISTS (
         SELECT 1 FROM pg_trigger AS g
          WHERE g.tgrelid = to_regclass('public.' || quote_ident(n)) AND g.tgname = 'zz_brizu_rastro_do_suporte'
            -- por linha, depois, em INSERT, UPDATE e DELETE, sem condição nem lista de colunas.
            -- 29 = linha 1 + INSERT 4 + DELETE 8 + UPDATE 16; o 2 seria BEFORE
            AND g.tgenabled IN ('O', 'A') AND g.tgqual IS NULL AND g.tgtype = 29 AND g.tgattr::text = ''
            AND g.tgfoid = to_regprocedure('private.brizu_rastro_do_suporte()'))
      UNION ALL
      SELECT 'função ' || p.proname
        FROM pg_proc AS p
       WHERE p.pronamespace = 'public'::regnamespace AND p.proname = ANY (private.brizu_suporte_portas('funcao'))
         AND p.provolatile = 'v'
         -- conferida: só grava em business_hours, que tem o gatilho. Vale para este corpo: se ele mudar, confira de novo e troque o resumo
         AND NOT (p.proname = 'salvar_expediente_cas'
                  AND md5(btrim(regexp_replace(p.prosrc, '\s+', ' ', 'g'))) = '4b6f1cc94f0731bdd5ae42c311128648')
    ) AS f;
$fn$;
COMMENT ON FUNCTION private.brizu_suporte_sem_rastro() IS
  'O que o suporte grava sem deixar rastro. Tem de vir vazio: com algo aqui, a entrada do suporte não abre. Tabela nova na lista de gravação pede o gatilho zz_brizu_rastro_do_suporte; função que grava, nova ou mudada, pede conferir onde ela grava e pôr aqui o resumo do corpo.';

-- troca um trecho da definição em vigor. Trecho ausente ou repetido: a migração para
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
    LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) <> length(_de) THEN
    RAISE EXCEPTION 'trecho não encontrado uma única vez em %: %', _funcao, _de;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END;
$$;
SELECT pg_temp.trocar('private.brizu_suporte_protegido()',
$de$     AND NOT has_column_privilege('authenticated', 'public.barber_waiting_list', 'notes', 'SELECT')$de$,
$para$     AND private.brizu_suporte_sem_rastro() = '{}'
     AND NOT has_column_privilege('authenticated', 'public.barber_waiting_list', 'notes', 'SELECT')$para$);
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

-- as mensalidades vêm da Stripe, pelo servidor: ele chama esta antes de ler, e sem ela não lê
CREATE FUNCTION public.brizu_suporte_consultou_cobranca(_shop_id uuid, _ator uuid, _ip text, _navegador text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $fn$
BEGIN
  PERFORM private.brizu_suporte_exigir_papel(_ator);
  PERFORM 1 FROM public.shops AS s WHERE s.id = _shop_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'estabelecimento nao encontrado' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO public.platform_audit_log (action, actor_id, target_shop_id, ip_address, user_agent)
  VALUES ('shop.billing_viewed', _ator, _shop_id, _ip, _navegador);
END;
$fn$;
COMMENT ON FUNCTION public.brizu_suporte_consultou_cobranca(uuid, uuid, text, text) IS
  'Registra que alguém da plataforma leu as mensalidades de um estabelecimento. O servidor chama antes de ler.';

REVOKE ALL ON FUNCTION private.brizu_rastro_do_suporte(), private.brizu_suporte_sem_rastro(),
  public.brizu_suporte_consultou_cobranca(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_suporte_consultou_cobranca(uuid, uuid, text, text) TO service_role;

DO $$
BEGIN
  IF private.brizu_suporte_sem_rastro() <> '{}' THEN
    RAISE EXCEPTION '3596: o suporte ainda grava sem rastro em: %', private.brizu_suporte_sem_rastro();
  END IF;
END $$;
COMMIT;

NOTIFY pgrst, 'reload schema';
