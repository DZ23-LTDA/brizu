-- Desfaz a 20261124003581 (item 1.309): a troca de fuso deixa de levar ausência e atraso, como na 003548.
-- Não desfaz trocas já feitas: o que foi movido fica na hora nova. Rode antes de desfazer a 003527, a 003473 ou a 003548.
-- Depois disto, uma nova troca volta a mover o bloqueio sem a ausência e a apagar a linha do atraso: é o defeito que a 3581 fecha.
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION 'desfaz 3581: trecho não encontrado uma vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

DROP TRIGGER a0_fuso_antigo ON private.brizu_ausencias;

SELECT pg_temp.trocar('private.brizu_atraso_termina()',
$de$  IF private.brizu_fuso_em_troca(NEW.shop_id) THEN
    UPDATE private.brizu_atrasos_do_horario AS a
       SET inicio_original = private.brizu_mesma_hora(a.inicio_original, t.de, t.para),
           inicio_avisado = private.brizu_mesma_hora(a.inicio_avisado, t.de, t.para)
      FROM (SELECT f.de, f.para FROM private.brizu_troca_de_fuso AS f
             WHERE f.shop_id = NEW.shop_id ORDER BY f.feita_em DESC LIMIT 1) AS t
     WHERE a.appointment_id = NEW.id;
  ELSIF coalesce(current_setting('brizu.atraso', true), '') <> 'on' THEN$de$,
$para$  IF coalesce(current_setting('brizu.atraso', true), '') <> 'on' THEN$para$);

SELECT pg_temp.trocar('private.brizu_fuso_no_aviso(jsonb, text, text, boolean)',
$de$'slot_end', 'horarios', 'para'))$de$,
$para$'slot_end', 'horarios'))$para$);

SELECT pg_temp.trocar('public.brizu_trocar_fuso_da_loja(uuid, text, text)',
$de$  UPDATE private.brizu_ausencias u SET inicio = m.novo_inicio, fim = m.novo_fim
    FROM private.brizu_fuso_o_que_muda(_shop_id, v_de, _fuso) m WHERE m.tipo = 'ausencia' AND u.id = m.id;

  -- a Sofia: o que esperava um "sim" pergunta de novo$de$,
$para$  -- a Sofia: o que esperava um "sim" pergunta de novo$para$);

SELECT pg_temp.trocar('private.brizu_fuso_previa(uuid, text, text)',
$de$'novidades', n.novidades, 'ausencias', n.ausencias,$de$,
$para$'novidades', n.novidades,$para$);

SELECT pg_temp.trocar('private.brizu_fuso_previa(uuid, text, text)',
$de$count(*) FILTER (WHERE tipo = 'novidade') AS novidades,
           count(*) FILTER (WHERE tipo = 'ausencia') AS ausencias,$de$,
$para$count(*) FILTER (WHERE tipo = 'novidade') AS novidades,$para$);

SELECT pg_temp.trocar('private.brizu_fuso_o_que_muda(uuid, text, text)',
$de$    FROM public.shop_news n WHERE n.shop_id = _shop AND (n.published_at > now() OR n.expires_at > now())
  UNION ALL
  -- a ausência anda pela mesma conta do bloqueio que ela criou, e os dois continuam iguais
  SELECT 'ausencia', u.id, u.inicio, u.fim, m.i,
         CASE WHEN u.inicio > now() THEN greatest(m.f, m.i + interval '1 minute') ELSE greatest(m.f, now()) END
    FROM private.brizu_ausencias u
   CROSS JOIN LATERAL (
     SELECT CASE WHEN u.inicio > now() THEN private.brizu_mesma_hora(u.inicio, _de, _para) ELSE u.inicio END AS i,
            private.brizu_mesma_hora(u.fim, _de, _para) AS f) m
   WHERE u.shop_id = _shop AND u.situacao IN ('pedida', 'ativa') AND u.fim > now();$de$,
$para$    FROM public.shop_news n WHERE n.shop_id = _shop AND (n.published_at > now() OR n.expires_at > now());$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
