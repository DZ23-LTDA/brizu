-- Encerrar o clube "no fim do período" (public.brizu_encerrar_clube, ramo agendado _agora = false) deixava de respeitar a
-- regra de carência quando o pagamento estava atrasado. acaba_em recebia private.brizu_clube_pago_ate(x.id), que é o fim do
-- último ciclo pago (max(fim) dos períodos). Num clube atrasado essa data já passou, então acaba_em caía no passado: a situação
-- virava 'encerrado' na hora (_hoje >= acaba_em) e o benefício parava no mesmo instante (v_dia >= s.acaba_em em
-- private.brizu_usar_o_clube), em vez de valer até o fim da carência já documentada do clube (7 dias vale, pausa, 30 dias acaba).
--
-- Decisão de produto: "no fim do período" = o fim do último ciclo efetivamente pago; o atraso NÃO antecipa o encerramento para
-- agora. Em dia (pago_ate ainda no futuro) o encerramento agendado continua caindo no fim do ciclo. Atrasado (pago_ate já passou)
-- passa a cair no fim da carência a partir do último ciclo pago — a MESMA expressão pago_ate + 30 que a situação e o uso já usam
-- para o lapso automático (private.brizu_situacao_do_clube e private.brizu_usar_o_clube: _hoje >= pago_ate + 30). Assim o
-- agendado nunca cai no passado, o clube lapsa sozinho no dia em que já lapsaria, e o benefício segue valendo até acaba_em,
-- cortando exatamente nele. O ramo "na hora" (_agora = true) não muda: encerra já, com acaba_em = v_hoje, como a dona do clube pede.
--
-- Ordem: depois da 003486 (que define a função). Só troca de trecho, sem função, coluna, grant ou ACL nova.
-- Rollback: docs/deploy/rollback/20261124003646-desfaz-clube-encerra-no-fim-da-carencia.sql.
BEGIN;
SET LOCAL lock_timeout = '10s';

DO $$
BEGIN
  IF to_regprocedure('public.brizu_encerrar_clube(uuid, boolean, integer, text, text, uuid)') IS NULL THEN
    RAISE EXCEPTION 'aplique antes a 20261124003486: falta public.brizu_encerrar_clube';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3646: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;
SELECT pg_temp.trocar('public.brizu_encerrar_clube(uuid, boolean, integer, text, text, uuid)',
$de$SET acaba_em = private.brizu_clube_pago_ate(x.id), encerramento_id = _pedido_id$de$,
$para$SET acaba_em = CASE WHEN private.brizu_clube_pago_ate(x.id) > v_hoje THEN private.brizu_clube_pago_ate(x.id) ELSE private.brizu_clube_pago_ate(x.id) + 30 END, encerramento_id = _pedido_id$para$);
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

COMMIT;
