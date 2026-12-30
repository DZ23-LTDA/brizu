-- Notas do mês (R66, item 1.298).
--
--  - A dona, a sócia e a administração veem num lugar só as comandas fechadas do mês e em que pé está a nota de cada uma.
--    Nota de teste não conta: a comanda continua "sem nota".
--  - "Já resolvi fora do Brizu": a nota saiu direto no emissor, ou o contador dispensou. Fica quem, quando e quem desfez.
--    A comanda marcada não emite pelo app, para não sair nota em dobro. Com nota que o emissor já pode ter, não se marca.
--  - O dia em que o contador quer as notas é o que o estabelecimento informa. Sem ele, não há prazo na tela.
--  - O arquivo do contador (20261124003598) passa a dizer, em cada receita de comanda, o número e a situação da nota. Valores,
--    linhas e totais dele não mudam.
--  - A devolução continua impedindo a nota pelo app: o que fazer é resposta do contador.
--
-- Depende da 20261124003605 e da 20261124003598; sem elas, para com a mensagem abaixo.
-- Prova: tests/sql/notas-do-mes.sql e o caso 13 de tests/sql/nota-da-comanda-concorrencia.sh. Roteiro: item 1.298.
-- Rollback: docs/deploy/rollback/20261124003606-desfaz-notas-do-mes.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $antes$
BEGIN
  IF to_regclass('private.brizu_nota_respostas') IS NULL THEN
    RAISE EXCEPTION '20261124003606: aplique antes a 20261124003605 (Preciso emitir nota?). Nada mudou';
  END IF;
  IF to_regprocedure('public.brizu_exportar_para_o_contador(uuid,date,date)') IS NULL THEN
    RAISE EXCEPTION '20261124003606: aplique antes a 20261124003598 (arquivo do contador). Nada mudou';
  END IF;
END $antes$;

CREATE TABLE private.brizu_nota_resolvida_fora (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES public.shops(id) ON DELETE CASCADE,
  comanda_id uuid NOT NULL REFERENCES public.comandas(id) ON DELETE CASCADE,
  como text NOT NULL CHECK (como IN ('direto_no_emissor', 'contador_dispensou')),
  -- só algarismos: não há onde escrever dado do cliente
  numero text CHECK (numero ~ '^[0-9]{1,15}$'),
  marcada_em timestamptz NOT NULL DEFAULT now(),
  marcada_por uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  desfeita_em timestamptz,
  desfeita_por uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  CHECK (numero IS NULL OR como = 'direto_no_emissor')
);
COMMENT ON TABLE private.brizu_nota_resolvida_fora IS
  'Comandas cuja nota o estabelecimento resolveu fora do Brizu: quem marcou, quando e quem desfez (20261124003606). Só o servidor, por brizu_nota_resolver_fora e brizu_nota_resolver_fora_desfazer.';
CREATE UNIQUE INDEX brizu_nota_resolvida_fora_uma ON private.brizu_nota_resolvida_fora (comanda_id) WHERE desfeita_em IS NULL;
CREATE INDEX brizu_nota_resolvida_fora_da_loja ON private.brizu_nota_resolvida_fora (shop_id);
REVOKE ALL ON TABLE private.brizu_nota_resolvida_fora FROM PUBLIC, anon, authenticated, service_role;

ALTER TABLE private.brizu_nota_respostas ADD COLUMN dia_do_contador smallint CHECK (dia_do_contador BETWEEN 1 AND 28);
COMMENT ON COLUMN private.brizu_nota_respostas.dia_do_contador IS
  'Até que dia do mês seguinte o contador quer as notas, dito pelo estabelecimento (20261124003606). Nulo: não informou.';

CREATE INDEX comandas_fechadas_da_loja ON public.comandas (shop_id, closed_at DESC, id DESC) WHERE status = 'closed';

-- A comanda resolvida fora não emite. Entra na definição EM VIGOR, logo depois de "comanda aberta"
DO $conta$
DECLARE
  v_antes text := pg_get_functiondef('private.brizu_nota_conta(uuid)'::regprocedure);
  v_ancora constant text := E'\n    WHEN c.status <> ''closed'' THEN ''comanda_aberta''';
BEGIN
  IF length(v_antes) - length(replace(v_antes, v_ancora, '')) <> length(v_ancora) THEN
    RAISE EXCEPTION '20261124003606: private.brizu_nota_conta() mudou de forma. Nada mudou; acerte a âncora desta migração';
  END IF;
  EXECUTE replace(v_antes, v_ancora, v_ancora ||
    E'\n    WHEN EXISTS (SELECT 1 FROM private.brizu_nota_resolvida_fora f WHERE f.comanda_id = _comanda_id AND f.desfeita_em IS NULL) THEN ''resolvida_fora''');
END $conta$;

-- Em que pé está a nota desta comanda FECHADA. Conta única da tela e do arquivo do contador. Só a nota de verdade vale.
-- Em plpgsql, e não em sql: o plano fica guardado. Em sql ele seria refeito a cada comanda, e um ano de vendas não caberia
-- nos 8 segundos de quem está no app.
CREATE FUNCTION private.brizu_nota_resumo(_comanda_id uuid)
RETURNS TABLE(grupo text, recusa text, valor_centavos integer, nota_id uuid, estado text, motivo text, numero text,
              tem_xml boolean, tem_pdf boolean, cancelamento text, dinheiro_voltou boolean, canceladas text[], so_teste boolean,
              fora_id uuid, fora_como text, fora_numero text, fora_em timestamptz, fora_por uuid)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  RETURN QUERY
  WITH notas AS (
    SELECT n.id, n.estado, n.motivo, n.valor_centavos, n.primeira_em, n.mudou_em, a.numero,
           a.xml IS NOT NULL AS tem_xml, a.pdf IS NOT NULL AS tem_pdf,
           row_number() OVER (ORDER BY n.pedida_em DESC, n.estado <> 'recusada' DESC, n.id) AS ordem
      FROM private.brizu_notas n LEFT JOIN private.brizu_nota_arquivos a ON a.nota_id = n.id
     WHERE n.comanda_id = _comanda_id AND n.ambiente = 'producao'
  )
  SELECT CASE
           WHEN n.estado = 'emitida' AND (v.voltou OR k.estado = 'sem_definicao') THEN 'atencao'
           WHEN n.estado = 'emitida' THEN 'emitida'
           WHEN n.estado = 'enviando' THEN 'a_caminho'
           -- a rotina confere sozinha; passou de um dia, alguém precisa olhar
           WHEN n.estado = 'conferindo' AND coalesce(n.primeira_em, n.mudou_em) > now() - interval '24 hours' THEN 'a_caminho'
           WHEN n.estado = 'conferindo' THEN 'atencao'
           -- na fila com recusa, ela espera alguém ou vai ser recusada: não sai sozinha
           WHEN n.estado = 'na_fila' AND q.recusa IS NULL THEN 'a_caminho'
           WHEN f.id IS NOT NULL THEN 'fora'
           WHEN n.estado = 'cancelada' THEN 'cancelada'
           WHEN n.estado IS NOT NULL THEN 'atencao'
           -- só produto, ou serviço sem valor: não há nota de serviço a pedir
           WHEN q.valor_centavos <= 0 THEN 'sem_valor'
           ELSE 'sem_nota' END,
         q.recusa, coalesce(n.valor_centavos, q.valor_centavos), n.id, n.estado, n.motivo, n.numero,
         coalesce(n.tem_xml, false), coalesce(n.tem_pdf, false), k.estado, v.voltou,
         coalesce((SELECT array_agg(x.numero ORDER BY x.ordem) FROM notas x
                    WHERE x.ordem > 1 AND x.estado = 'cancelada' AND x.numero IS NOT NULL), '{}'),
         EXISTS (SELECT 1 FROM private.brizu_notas t
                  WHERE t.comanda_id = c.id AND t.ambiente <> 'producao' AND t.estado = 'emitida'),
         f.id, f.como, f.numero, f.marcada_em, f.marcada_por
    FROM public.comandas c
   CROSS JOIN LATERAL private.brizu_nota_conta(c.id) q
   CROSS JOIN LATERAL (
     SELECT EXISTS (SELECT 1 FROM private.brizu_devolucoes_de_balcao d WHERE d.comanda_id = c.id AND d.desfeita_em IS NULL)
         OR EXISTS (SELECT 1 FROM public.customer_payments p
                     WHERE p.appointment_id = c.appointment_id AND (p.refunded_cents > 0 OR p.status = 'CHARGEBACK')) AS voltou) v
    LEFT JOIN notas n ON n.ordem = 1
    LEFT JOIN LATERAL (
     SELECT x.estado FROM private.brizu_nota_cancelamentos x WHERE x.nota_id = n.id ORDER BY x.pedido_em DESC, x.id LIMIT 1) k ON true
    LEFT JOIN private.brizu_nota_resolvida_fora f ON f.comanda_id = c.id AND f.desfeita_em IS NULL
   WHERE c.id = _comanda_id;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_nota_resumo(uuid) FROM PUBLIC, anon, authenticated, service_role;

-- O que o arquivo do contador leva da nota de uma comanda. Nulo se a comanda não é deste estabelecimento.
CREATE FUNCTION private.brizu_nota_no_arquivo(_shop_id uuid, _comanda_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  RETURN (
  SELECT jsonb_build_object('grupo', r.grupo, 'estado', r.estado, 'numero', r.numero, 'canceladas', to_jsonb(r.canceladas),
                            'fora_como', r.fora_como, 'fora_numero', r.fora_numero)
    FROM public.comandas c CROSS JOIN LATERAL private.brizu_nota_resumo(c.id) r
   WHERE c.id = _comanda_id AND c.shop_id = _shop_id);
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_nota_no_arquivo(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

-- Só a receita ligada a uma comanda ganha a chave "nota". Nenhum valor, linha ou total muda
DO $arquivo$
DECLARE
  v_antes text := pg_get_functiondef('public.brizu_exportar_para_o_contador(uuid,date,date)'::regprocedure);
  v_ancora constant text := E'''comanda'', pg_catalog.left(l.comanda::text, 8)\n                    ) ORDER BY l.entry_date';
BEGIN
  IF length(v_antes) - length(replace(v_antes, v_ancora, '')) <> length(v_ancora) THEN
    RAISE EXCEPTION '20261124003606: public.brizu_exportar_para_o_contador() mudou de forma. Nada mudou; acerte a âncora desta migração';
  END IF;
  EXECUTE replace(v_antes, v_ancora, E'''comanda'', pg_catalog.left(l.comanda::text, 8)\n                    )'
    || E' || CASE WHEN l.tipo = ''receita'' AND l.comanda IS NOT NULL\n'
    || E'                              THEN pg_catalog.jsonb_build_object(''nota'', private.brizu_nota_no_arquivo(_shop_id, l.comanda))\n'
    || E'                              ELSE ''{}''::jsonb END ORDER BY l.entry_date');
END $arquivo$;

-- As comandas fechadas de um mês, no relógio do estabelecimento. Nulo para quem não é dona, sócia ou administração.
--  - _mes nulo: o mês de hoje; até o dia combinado com o contador, o mês passado, que é o que ainda falta entregar;
--  - _grupo nulo: o primeiro que tiver comanda, na ordem da tela;
--  - 50 por vez, da mais nova para a mais antiga; _antes_de e _antes_id são os da última linha recebida.
CREATE FUNCTION public.brizu_notas_do_mes(
  _shop_id uuid, _quem uuid, _mes date, _grupo text, _antes_de timestamptz, _antes_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_ordem constant text[] := ARRAY['atencao', 'sem_nota', 'a_caminho', 'emitida', 'fora', 'cancelada'];
  v_fuso text;
  v_dia smallint;
  v_situacao text;
  v_hoje date := private.brizu_dia_da_loja(_shop_id, now());
  v_mes date;
  v_resposta jsonb;
BEGIN
  IF public.is_shop_owner(_shop_id, _quem) IS NOT TRUE THEN
    RETURN NULL;
  END IF;
  IF (_mes IS NOT NULL AND NOT isfinite(_mes)) OR (_grupo IS NOT NULL AND _grupo <> ALL (v_ordem))
     OR (_antes_de IS NULL) <> (_antes_id IS NULL) THEN
    RAISE EXCEPTION 'pedido inválido' USING ERRCODE = '22023';
  END IF;
  SELECT s.timezone, r.dia_do_contador, r.situacao INTO v_fuso, v_dia, v_situacao
    FROM public.shops s LEFT JOIN private.brizu_nota_respostas r ON r.shop_id = s.id WHERE s.id = _shop_id;
  v_mes := date_trunc('month', coalesce(_mes, CASE WHEN extract(day FROM v_hoje) <= v_dia
                                                   THEN v_hoje - interval '1 month' ELSE v_hoje END)::timestamp)::date;

  WITH do_mes AS MATERIALIZED (
    SELECT c.id, c.closed_at, c.appointment_id, r.*
      FROM public.comandas c CROSS JOIN LATERAL private.brizu_nota_resumo(c.id) r
     WHERE c.shop_id = _shop_id AND c.status = 'closed'
       AND c.closed_at >= v_mes::timestamp AT TIME ZONE v_fuso
       AND c.closed_at < (v_mes + interval '1 month') AT TIME ZONE v_fuso
  ), contagem AS (
    SELECT m.grupo, count(*) AS quantas FROM do_mes m GROUP BY m.grupo
  ), escolhido AS (
    SELECT coalesce(_grupo, (SELECT k.grupo FROM contagem k WHERE k.grupo = ANY (v_ordem)
                              ORDER BY array_position(v_ordem, k.grupo) LIMIT 1), 'sem_nota') AS grupo
  ), pagina AS MATERIALIZED (
    SELECT m.* FROM do_mes m JOIN escolhido e ON e.grupo = m.grupo
     WHERE _antes_de IS NULL OR (m.closed_at, m.id) < (_antes_de, _antes_id)
     ORDER BY m.closed_at DESC, m.id DESC LIMIT 51
  ), linhas AS (
    SELECT p.*, row_number() OVER (ORDER BY p.closed_at DESC, p.id DESC) AS n FROM pagina p
  )
  SELECT jsonb_build_object(
    'mes', v_mes, 'hoje', v_hoje, 'dia_do_contador', v_dia, 'situacao', v_situacao,
    'usa_emissor', EXISTS (SELECT 1 FROM private.brizu_emissor_da_loja e WHERE e.shop_id = _shop_id),
    'grupo', (SELECT e.grupo FROM escolhido e),
    'contagens', coalesce((SELECT jsonb_object_agg(k.grupo, k.quantas) FROM contagem k), '{}'::jsonb),
    'tem_mais', (SELECT count(*) > 50 FROM pagina),
    'linhas', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'comanda_id', l.id, 'fechada_em', l.closed_at, 'valor_centavos', l.valor_centavos, 'recusa', l.recusa,
               'nota_id', l.nota_id, 'estado', l.estado, 'motivo', l.motivo, 'numero', l.numero,
               'tem_xml', l.tem_xml, 'tem_pdf', l.tem_pdf, 'cancelamento', l.cancelamento,
               'dinheiro_voltou', l.dinheiro_voltou, 'canceladas', to_jsonb(l.canceladas), 'so_teste', l.so_teste,
               'fora', CASE WHEN l.fora_id IS NOT NULL THEN jsonb_build_object(
                 'id', l.fora_id, 'como', l.fora_como, 'numero', l.fora_numero, 'em', l.fora_em,
                 'por', (SELECT p.full_name FROM public.profiles p WHERE p.id = l.fora_por)) END,
               -- pela receita gravada: o que voltou ANTES de a comanda fechar já não estava nela
               'dinheiro', CASE WHEN l.dinheiro_voltou THEN (
                 SELECT jsonb_build_object('pago', e.amount_cents, 'voltou', sum(d.amount_cents))
                   FROM public.finance_entries e
                   JOIN public.finance_entries d ON d.devolve_receita_id = e.id AND d.shop_id = e.shop_id
                  WHERE e.shop_id = _shop_id AND e.kind = 'income' AND e.comanda_id = l.id
                  GROUP BY e.id, e.amount_cents) END) ORDER BY l.n)
        FROM linhas l WHERE l.n <= 50), '[]'::jsonb))
    INTO v_resposta;
  RETURN v_resposta;
END;
$$;

-- "Já resolvi fora do Brizu". A nota que ainda não chegou ao emissor sai da fila junto; a que ele pode ter, não deixa marcar.
CREATE FUNCTION public.brizu_nota_resolver_fora(_shop_id uuid, _comanda_id uuid, _quem uuid, _como text, _numero text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  v_status text;
BEGIN
  IF public.is_shop_owner(_shop_id, _quem) IS NOT TRUE THEN
    RETURN 'nao_encontrada';
  END IF;
  -- a mesma trava de quem pede a nota: um espera o outro
  SELECT k.status INTO v_status FROM public.comandas k WHERE k.id = _comanda_id AND k.shop_id = _shop_id FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN 'nao_encontrada';
  END IF;
  IF v_status <> 'closed' THEN
    RETURN 'comanda_aberta';
  END IF;
  -- e a da rotina, que pode estar levando a nota agora: depois da espera, o estado lido é o novo
  PERFORM 1 FROM private.brizu_notas n WHERE n.comanda_id = _comanda_id ORDER BY n.id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM private.brizu_notas n
              WHERE n.comanda_id = _comanda_id AND n.ambiente = 'producao'
                AND (n.estado IN ('enviando', 'conferindo', 'emitida')
                     OR (n.id_no_emissor IS NOT NULL AND n.estado NOT IN ('recusada', 'cancelada')))) THEN
    RETURN 'nota_no_emissor';
  END IF;
  INSERT INTO private.brizu_nota_resolvida_fora (shop_id, comanda_id, como, numero, marcada_por)
  VALUES (_shop_id, _comanda_id, _como, _numero, _quem)
  ON CONFLICT (comanda_id) WHERE desfeita_em IS NULL DO NOTHING;
  IF NOT FOUND THEN
    RETURN 'ja_marcada';
  END IF;
  UPDATE private.brizu_notas n SET estado = 'recusada', motivo = 'comanda_mudou', mudou_em = now()
   WHERE n.comanda_id = _comanda_id AND n.id_no_emissor IS NULL AND n.estado IN ('na_fila', 'falta_configurar', 'emissor_fora');
  RETURN 'ok';
END;
$$;

-- Desfaz a marca que a pessoa viu na tela, e só ela. O registro fica.
CREATE FUNCTION public.brizu_nota_resolver_fora_desfazer(_shop_id uuid, _id uuid, _quem uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF public.is_shop_owner(_shop_id, _quem) IS NOT TRUE THEN
    RETURN 'nao_encontrada';
  END IF;
  UPDATE private.brizu_nota_resolvida_fora f SET desfeita_em = now(), desfeita_por = _quem
   WHERE f.id = _id AND f.shop_id = _shop_id AND f.desfeita_em IS NULL;
  RETURN CASE WHEN FOUND THEN 'ok' ELSE 'nao_encontrada' END;
END;
$$;

-- Nulo apaga o dia. Não mexe nas outras respostas nem em quem as deu.
CREATE FUNCTION public.brizu_nota_dia_do_contador_gravar(_shop_id uuid, _quem uuid, _dia integer)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF public.is_shop_owner(_shop_id, _quem) IS NOT TRUE THEN
    RETURN false;
  END IF;
  INSERT INTO private.brizu_nota_respostas (shop_id, dia_do_contador) VALUES (_shop_id, _dia)
  ON CONFLICT (shop_id) DO UPDATE SET dia_do_contador = excluded.dia_do_contador;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.brizu_notas_do_mes(uuid, uuid, date, text, timestamptz, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_nota_resolver_fora(uuid, uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_nota_resolver_fora_desfazer(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.brizu_nota_dia_do_contador_gravar(uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.brizu_notas_do_mes(uuid, uuid, date, text, timestamptz, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_nota_resolver_fora(uuid, uuid, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_nota_resolver_fora_desfazer(uuid, uuid, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.brizu_nota_dia_do_contador_gravar(uuid, uuid, integer) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
