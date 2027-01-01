-- Brizu 003581 (item 1.309): a troca de fuso (003548) passa a levar o que entrou depois dela.
--   * ausência do profissional (003473): anda como o bloqueio dela, na mesma hora do relógio;
--   * atraso (003527): a linha, que guarda a hora combinada, muda junto em vez de ser apagada;
--   * aviso de atraso na fila: a hora vai na chave "para" e passa a ser convertida.
-- Desfazer: docs/deploy/rollback/20261124003581-desfaz-fuso-leva-ausencia-e-atraso.sql
-- Provas: tests/sql/fuso-ausencia-e-atraso.sql e tests/sql/fuso-colunas-decididas.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

-- OR REPLACE e o DROP no fim: o supabase db push aplica todas as migrações na mesma conexão
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3581: trecho não encontrado uma vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar('private.brizu_fuso_o_que_muda(uuid, text, text)',
$de$    FROM public.shop_news n WHERE n.shop_id = _shop AND (n.published_at > now() OR n.expires_at > now());$de$,
$para$    FROM public.shop_news n WHERE n.shop_id = _shop AND (n.published_at > now() OR n.expires_at > now())
  UNION ALL
  -- a ausência anda pela mesma conta do bloqueio que ela criou, e os dois continuam iguais
  SELECT 'ausencia', u.id, u.inicio, u.fim, m.i,
         CASE WHEN u.inicio > now() THEN greatest(m.f, m.i + interval '1 minute') ELSE greatest(m.f, now()) END
    FROM private.brizu_ausencias u
   CROSS JOIN LATERAL (
     SELECT CASE WHEN u.inicio > now() THEN private.brizu_mesma_hora(u.inicio, _de, _para) ELSE u.inicio END AS i,
            private.brizu_mesma_hora(u.fim, _de, _para) AS f) m
   WHERE u.shop_id = _shop AND u.situacao IN ('pedida', 'ativa') AND u.fim > now();$para$);

SELECT pg_temp.trocar('private.brizu_fuso_previa(uuid, text, text)',
$de$count(*) FILTER (WHERE tipo = 'novidade') AS novidades,$de$,
$para$count(*) FILTER (WHERE tipo = 'novidade') AS novidades,
           count(*) FILTER (WHERE tipo = 'ausencia') AS ausencias,$para$);

SELECT pg_temp.trocar('private.brizu_fuso_previa(uuid, text, text)',
$de$'novidades', n.novidades,$de$,
$para$'novidades', n.novidades, 'ausencias', n.ausencias,$para$);

SELECT pg_temp.trocar('public.brizu_trocar_fuso_da_loja(uuid, text, text)',
$de$  -- a Sofia: o que esperava um "sim" pergunta de novo$de$,
$para$  UPDATE private.brizu_ausencias u SET inicio = m.novo_inicio, fim = m.novo_fim
    FROM private.brizu_fuso_o_que_muda(_shop_id, v_de, _fuso) m WHERE m.tipo = 'ausencia' AND u.id = m.id;

  -- a Sofia: o que esperava um "sim" pergunta de novo$para$);

-- o aviso de atraso que espera na fila guarda a hora nova em "para"; sem converter, ele não sai
SELECT pg_temp.trocar('private.brizu_fuso_no_aviso(jsonb, text, text, boolean)',
$de$'slot_end', 'horarios'))$de$,
$para$'slot_end', 'horarios', 'para'))$para$);

-- a troca não é um novo combinado: o limite de 30 minutos continua contado da mesma hora do relógio
SELECT pg_temp.trocar('private.brizu_atraso_termina()',
$de$  IF coalesce(current_setting('brizu.atraso', true), '') <> 'on' THEN$de$,
$para$  IF private.brizu_fuso_em_troca(NEW.shop_id) THEN
    UPDATE private.brizu_atrasos_do_horario AS a
       SET inicio_original = private.brizu_mesma_hora(a.inicio_original, t.de, t.para),
           inicio_avisado = private.brizu_mesma_hora(a.inicio_avisado, t.de, t.para)
      FROM (SELECT f.de, f.para FROM private.brizu_troca_de_fuso AS f
             WHERE f.shop_id = NEW.shop_id ORDER BY f.feita_em DESC LIMIT 1) AS t
     WHERE a.appointment_id = NEW.id;
  ELSIF coalesce(current_setting('brizu.atraso', true), '') <> 'on' THEN$para$);

-- folga pedida com o fuso lido antes da troca repete, como a reserva
CREATE TRIGGER a0_fuso_antigo BEFORE INSERT OR UPDATE OF inicio, fim ON private.brizu_ausencias
  FOR EACH ROW EXECUTE FUNCTION private.brizu_horario_no_fuso_antigo();

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
