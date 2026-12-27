-- Estabelecimento suspenso ou bloqueado pela plataforma não fecha comanda, igual a concluir, tirar item e cancelar
-- (20261124003389). Plano só vencido continua fechando, e o caixa fecha nos dois casos (dz23_close_cash_session não muda).
-- A comanda fica aberta, com os itens. O que foi pago online é recalculado ao fechar, então nada fica preso.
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

SELECT pg_temp.trocar('public.dz23_close_comanda(uuid, uuid, text, integer, text, uuid, integer)',
$de$  -- o atendimento foi apagado entre a leitura e a trava: segue como comanda avulsa
  v_atendimento := c.appointment_id;$de$,
$para$  -- suspenso ou bloqueado pela plataforma não fecha comanda; plano só vencido fecha (20261124003389). Depois da trava: a
  -- suspensão pode ter chegado enquanto esta esperava. Antes do cupom, do livro e do caixa: a recusa não deixa rastro
  IF private.brizu_pode_encerrar(_shop_id) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'shop_is_read_only';
  END IF;
  -- o atendimento foi apagado entre a leitura e a trava: segue como comanda avulsa
  v_atendimento := c.appointment_id;$para$);

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;
