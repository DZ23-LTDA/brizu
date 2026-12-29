-- Desfaz 20261124003559 (comissão de serviço devolvido). Primeiro o app volta, depois este arquivo, ANTES do da 003555.
-- Só roda enquanto nenhuma comissão foi tirada: o motivo, o saldo e a conta das despesas moram aqui, e apagá-los mudaria o que as pessoas
-- devem. Se já houve alguma, volte só o app: o de antes funciona com esta migração aplicada.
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

DO $guarda$
BEGIN
  -- travada antes da pergunta: quem está tirando uma agora ou já aparece aqui ou falha sem a tabela
  LOCK TABLE private.brizu_comissoes_devolvidas IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT 1 FROM private.brizu_comissoes_devolvidas) THEN
    RAISE EXCEPTION 'já há comissão tirada por serviço devolvido: volte só o app, e deixe esta migração aplicada';
  END IF;
END;
$guarda$;

DROP FUNCTION public.brizu_tirar_comissao_devolvida(uuid, text, bigint, text);

SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid, text, text)',
$de$               FROM (SELECT v.id, v.shop_id, v.profissional_id, v.valor_cents,
                            CASE v.forma WHEN 'comissao' THEN 'comissão de serviço devolvido' ELSE 'adiantamento' END AS tipo,$de$,
$para$               FROM (SELECT v.id, v.shop_id, v.profissional_id, v.valor_cents, 'adiantamento' AS tipo,$para$);
SELECT pg_temp.trocar('private.brizu_tirar_dados_do_profissional(uuid, uuid)',
$de$  UPDATE private.brizu_comissoes_devolvidas AS dv SET motivo = 'Apagado'
    FROM public.commissions AS c WHERE c.id = dv.comissao_id AND c.professional_id IN (SELECT private.brizu_fichas_da_conta(_user_id));
  UPDATE private.brizu_gorjetas AS g SET profissional_nome = 'Profissional que saiu'
$de$,
$para$  UPDATE private.brizu_gorjetas AS g SET profissional_nome = 'Profissional que saiu'
$para$);
SELECT pg_temp.trocar('public.brizu_comissoes_pagas(uuid)', $de$ AT TIME ZONE v_fuso) AS t
        CROSS JOIN LATERAL (
          SELECT coalesce(sum(x.devolvida_cents), 0)::bigint AS devolvida FROM private.brizu_pagamentos_de_comissao AS x
           WHERE x.shop_id = _shop_id AND x.pago_em >= m.mes::timestamp AT TIME ZONE v_fuso
             AND x.pago_em < (m.mes + interval '1 month') AT TIME ZONE v_fuso) AS g),$de$, $para$ AT TIME ZONE v_fuso) AS t),$para$);
SELECT pg_temp.trocar('public.brizu_comissoes_pagas(uuid)', $de$'pago_cents', t.pago - g.devolvida, 'devolvida_cents', g.devolvida, $de$,
$para$'pago_cents', t.pago, $para$);
DO $pagar$
DECLARE f CONSTANT regprocedure := 'public.brizu_pagar_comissoes(uuid, uuid, bigint, bigint, bigint, uuid, bigint, text, timestamptz, uuid[])';
BEGIN
  PERFORM pg_temp.trocar(f, $de$          _total_cents, _desconto_cents, _forma, v_sessao, v_lancamento, auth.uid(), v_devolvida);$de$,
$para$          _total_cents, _desconto_cents, _forma, v_sessao, v_lancamento, auth.uid());$para$);
  PERFORM pg_temp.trocar(f, $de$total_cents, desconto_cents, forma, sessao_id, lancamento_id, pago_por, devolvida_cents)
$de$, $para$total_cents, desconto_cents, forma, sessao_id, lancamento_id, pago_por)
$para$);
  PERFORM pg_temp.trocar(f, $de$'expense', '#a855f7'), 'expense', _total_cents - v_devolvida, _forma,$de$,
$para$'expense', '#a855f7'), 'expense', _total_cents, _forma,$para$);
  PERFORM pg_temp.trocar(f, $de$  -- a parte do desconto que é comissão devolvida já entrou nas despesas quando foi paga
  v_devolvida := private.brizu_comissao_devolvida_ja_descontada(_shop_id, _profissional_id) - v_devolvida;
  IF _total_cents > v_devolvida THEN
$de$, $para$  IF _total_cents > 0 THEN
$para$);
  PERFORM pg_temp.trocar(f, $de$  v_devolvida := private.brizu_comissao_devolvida_ja_descontada(_shop_id, _profissional_id);
  r := public.brizu_pagar_comissoes_com_adiantamento($de$,
$para$  r := public.brizu_pagar_comissoes_com_adiantamento($para$);
  PERFORM pg_temp.trocar(f, $de$  v_lancamento uuid;
  v_devolvida bigint;
$de$, $para$  v_lancamento uuid;
$para$);
END;
$pagar$;
DROP FUNCTION private.brizu_comissao_devolvida_ja_descontada(uuid, uuid);
SELECT pg_temp.trocar('public.brizu_comissoes_lista(uuid, uuid, text, timestamptz, uuid, integer)',
$de$                 'atendimento', p.appointment_id,
                 'devolvida', (
                   SELECT jsonb_build_object('motivo', d.motivo, 'em', to_char(d.feita_em AT TIME ZONE v_fuso, 'DD/MM/YYYY'))
                     FROM private.brizu_comissoes_devolvidas AS d
                     LEFT JOIN private.brizu_adiantamentos AS v ON v.id = d.adiantamento_id
                    WHERE d.comissao_id = p.id AND CASE WHEN d.adiantamento_id IS NULL THEN p.status = 'canceled' ELSE v.cancelado_em IS NULL END
                    ORDER BY d.feita_em DESC LIMIT 1),
$de$,
$para$                 'atendimento', p.appointment_id,
$para$);
SELECT pg_temp.trocar('private.brizu_comissao_da_sessao(uuid, integer, uuid, uuid, uuid)',
$de$   WHERE c.status = 'canceled'
     AND NOT private.brizu_comissao_foi_tirada(c.id);$de$,
$para$   WHERE c.status = 'canceled';$para$);
SELECT pg_temp.trocar('private.brizu_comissao_segue_o_clube()',
$de$     WHERE c.status = 'canceled'
       AND NOT private.brizu_comissao_foi_tirada(c.id);$de$,
$para$     WHERE c.status = 'canceled';$para$);
SELECT pg_temp.trocar('private.brizu_atendimentos_sem_comissao(uuid, timestamptz, uuid)',
$de$     AND NOT EXISTS (SELECT 1 FROM public.commissions c WHERE c.appointment_id = a.id
                       AND (c.status <> 'canceled'
                            OR EXISTS (SELECT 1 FROM private.brizu_comissoes_devolvidas AS d WHERE d.comissao_id = c.id)))$de$,
$para$     AND NOT EXISTS (SELECT 1 FROM public.commissions c WHERE c.appointment_id = a.id AND c.status <> 'canceled')$para$);
DROP FUNCTION private.brizu_comissao_foi_tirada(uuid);

DROP TABLE private.brizu_comissoes_devolvidas;
ALTER TABLE private.brizu_pagamentos_de_comissao DROP COLUMN devolvida_cents;
COMMENT ON COLUMN private.brizu_pagamentos_de_comissao.lancamento_id IS NULL;
ALTER TABLE private.brizu_adiantamentos
  DROP COLUMN na_despesa,
  DROP CONSTRAINT brizu_adiantamentos_forma_check,
  ADD CONSTRAINT brizu_adiantamentos_forma_check CHECK (forma IN ('cash', 'pix', 'other'));
COMMENT ON COLUMN private.brizu_adiantamentos.forma IS NULL;

DROP FUNCTION pg_temp.trocar(regprocedure, text, text);
COMMIT;

NOTIFY pgrst, 'reload schema';
