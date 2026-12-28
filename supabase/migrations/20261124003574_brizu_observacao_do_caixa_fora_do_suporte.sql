-- A sessão do suporte (20261124003453) lê os números do caixa, nunca o que a equipe escreveu (itens 1.165 e 1.216).
--
-- O que era: a política escolhe a linha, não a coluna. O suporte lia cash_register_sessions.notes, onde fica a explicação da
-- diferença no fechamento, e cash_movements.reason, o motivo da sangria. E os turnos (20261124003539) eram recusados a ele: sem caixa aberto, a tela inteira dava erro.
-- O que é:
--   * as tabelas não entregam mais as duas colunas à API. A observação e os motivos saem em brizu_turnos_do_caixa, a quem já lê
--     aquele turno;
--   * o suporte passa a ler os turnos, com a explicação, a observação e os motivos vazios. Contar, conferir, passar, fechar, abrir e
--     movimentar continuam recusados: não estão em private.brizu_suporte_portas;
--   * fechar o caixa sem informar a observação guarda a da abertura. Antes a apagava, e a tela pode não a conhecer.
--
-- ORDEM: banco e aplicativo juntos, o banco primeiro. A tela aberta desde antes pede a coluna: mostra o aviso de erro até recarregar.
-- Prova: tests/sql/sessao-de-suporte.sql e tests/sql/passar-o-turno.sql.
-- Desfazer: docs/deploy/rollback/20261124003574-desfaz-observacao-do-caixa-fora-do-suporte.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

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

SELECT pg_temp.trocar('public.brizu_turnos_do_caixa(uuid)',
$de$           'explicacao', CASE WHEN s.id <> ALL (v_a_conferir) THEN valeu.explicacao END,
$de$,
$para$           'explicacao', CASE WHEN s.id <> ALL (v_a_conferir) AND NOT (SELECT private.brizu_em_suporte()) THEN valeu.explicacao END,
           'observacao', CASE WHEN s.id <> ALL (v_a_conferir) AND NOT (SELECT private.brizu_em_suporte()) THEN s.notes END,
           -- o que foi escrito em cada sangria e suprimento, pelo id do movimento
           'motivos', CASE WHEN s.id <> ALL (v_a_conferir) AND NOT (SELECT private.brizu_em_suporte()) THEN (
             SELECT coalesce(jsonb_object_agg(m.id, m.reason), '{}'::jsonb)
               FROM public.cash_movements AS m WHERE m.session_id = s.id AND m.reason IS NOT NULL) ELSE '{}'::jsonb END,
$para$);
SELECT pg_temp.trocar('public.dz23_close_cash_session(uuid, integer, text)',
$de$         notes = NULLIF(btrim(_notes), '')
$de$,
$para$         notes = CASE WHEN _notes IS NULL THEN notes ELSE NULLIF(btrim(_notes), '') END
$para$);
SELECT pg_temp.trocar('private.brizu_suporte_portas(text)',
$de$      'salvar_expediente_cas'
$de$,
$para$      'salvar_expediente_cas',
      -- os turnos do caixa: números e nomes, sem o que a equipe escreveu
      'brizu_turnos_do_caixa'
$para$);
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

-- tirar da tabela tira também das colunas
REVOKE SELECT ON TABLE public.cash_register_sessions, public.cash_movements FROM PUBLIC, anon, authenticated;
DO $$
DECLARE
  t record;
BEGIN
  FOR t IN
    SELECT a.attrelid::pg_catalog.regclass AS tabela, pg_catalog.string_agg(pg_catalog.quote_ident(a.attname), ', ' ORDER BY a.attnum) AS colunas
      FROM pg_catalog.pg_attribute AS a
     WHERE a.attrelid IN ('public.cash_register_sessions'::pg_catalog.regclass, 'public.cash_movements'::pg_catalog.regclass)
       AND a.attnum > 0 AND NOT a.attisdropped
       AND (a.attrelid, a.attname) NOT IN (('public.cash_register_sessions'::pg_catalog.regclass, 'notes'),
                                           ('public.cash_movements'::pg_catalog.regclass, 'reason'))
     GROUP BY a.attrelid
  LOOP
    EXECUTE pg_catalog.format('GRANT SELECT (%s) ON TABLE %s TO authenticated', t.colunas, t.tabela);
  END LOOP;
END $$;
COMMENT ON COLUMN public.cash_register_sessions.notes IS
  'O que a equipe escreveu na abertura ou no fechamento. Fora da API: sai em brizu_turnos_do_caixa, vazia para o suporte. Coluna nova nesta tabela precisa de GRANT SELECT próprio.';
COMMENT ON COLUMN public.cash_movements.reason IS
  'O motivo escrito da sangria ou do suprimento. Fora da API: sai em brizu_turnos_do_caixa, vazio para o suporte. Coluna nova nesta tabela precisa de GRANT SELECT próprio.';
COMMIT;

NOTIFY pgrst, 'reload schema';
