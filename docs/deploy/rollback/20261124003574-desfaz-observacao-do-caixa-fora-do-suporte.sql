-- Desfaz 20261124003574 (observação do caixa fora do suporte). Primeiro o app volta, depois este arquivo, ANTES do da 003539.
-- Encerra toda sessão de suporte aberta: a observação e o motivo da sangria voltam a sair pelas tabelas, inclusive para quem entrar
-- depois. Para não abrir isso, volte também a 20261124003453.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- antes de reabrir a leitura, nenhuma sessão de suporte viva; a trava espera a que estiver sendo aberta agora
LOCK TABLE private.brizu_sessoes_de_suporte IN SHARE ROW EXCLUSIVE MODE;
DELETE FROM auth.sessions a USING private.brizu_sessoes_de_suporte s WHERE a.id = s.session_id;
UPDATE private.brizu_sessoes_de_suporte SET encerrada_em = now() WHERE encerrada_em IS NULL;

-- troca um trecho da definição em vigor. Trecho ausente ou repetido: para sem mudar nada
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
$de$           'explicacao', CASE WHEN s.id <> ALL (v_a_conferir) AND NOT (SELECT private.brizu_em_suporte()) THEN valeu.explicacao END,
           'observacao', CASE WHEN s.id <> ALL (v_a_conferir) AND NOT (SELECT private.brizu_em_suporte()) THEN s.notes END,
           -- o que foi escrito em cada sangria e suprimento, pelo id do movimento
           'motivos', CASE WHEN s.id <> ALL (v_a_conferir) AND NOT (SELECT private.brizu_em_suporte()) THEN (
             SELECT coalesce(jsonb_object_agg(m.id, m.reason), '{}'::jsonb)
               FROM public.cash_movements AS m WHERE m.session_id = s.id AND m.reason IS NOT NULL) ELSE '{}'::jsonb END,
$de$,
$para$           'explicacao', CASE WHEN s.id <> ALL (v_a_conferir) THEN valeu.explicacao END,
$para$);
SELECT pg_temp.trocar('public.dz23_close_cash_session(uuid, integer, text)',
$de$         notes = CASE WHEN _notes IS NULL THEN notes ELSE NULLIF(btrim(_notes), '') END
$de$,
$para$         notes = NULLIF(btrim(_notes), '')
$para$);
SELECT pg_temp.trocar('private.brizu_suporte_portas(text)',
$de$      'salvar_expediente_cas',
      -- os turnos do caixa: números e nomes, sem o que a equipe escreveu
      'brizu_turnos_do_caixa'
$de$,
$para$      'salvar_expediente_cas'
$para$);
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

-- tira os GRANTs por coluna antes
REVOKE SELECT ON TABLE public.cash_register_sessions, public.cash_movements FROM authenticated;
GRANT SELECT ON TABLE public.cash_register_sessions, public.cash_movements TO authenticated;
COMMENT ON COLUMN public.cash_register_sessions.notes IS NULL;
COMMENT ON COLUMN public.cash_movements.reason IS NULL;
COMMIT;

NOTIFY pgrst, 'reload schema';
