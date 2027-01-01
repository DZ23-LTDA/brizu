-- Desfaz 20261124003396 (contestação perdida). Primeiro o app volta, depois este arquivo. Sai antes da 20261124003311.
-- FICAM quando guardam algo, e a migração reaplicada os reaproveita (vazios, saem, e o esquema volta a ser o de antes):
--   - private.brizu_repasses: o que já foi tirado e devolvido na Stripe. Sem ela, reaplicar moveria o mesmo valor outra vez;
--   - customer_payments.termos_versao: a versão que valia na venda não se deduz depois.
-- A regra volta DESLIGADA quando a migração for reaplicada: ligue de novo pelo roteiro (1.126).
-- O livro não muda. Mas, desfeita, a comanda e o retido voltam a contar o valor que saiu: os casos aparecem abaixo.
BEGIN;
SET LOCAL lock_timeout = '10s';
-- as duas travas já no início: se alguém estiver no meio de um repasse, para aqui, sem mudar nada. É só rodar de novo
LOCK TABLE public.customer_payments, private.brizu_repasses IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE v_ids text;
BEGIN
  SELECT string_agg(x.tipo || ' ' || x.id || ' (' || x.situacao || ')', ', ' ORDER BY x.created_at) INTO v_ids
    FROM private.brizu_repasses AS x WHERE x.situacao IN ('reservado', 'enviado');
  IF v_ids IS NOT NULL THEN
    RAISE WARNING 'repasses ainda sem confirmação, a conferir na Stripe pela marca brizu_repasse: %', v_ids;
  END IF;
  SELECT string_agg(x.payment_id::text, ', ' ORDER BY x.feito_em) INTO v_ids
    FROM private.brizu_repasses AS x WHERE x.tipo = 'tirar' AND x.situacao = 'feito' AND private.brizu_saiu_por_contestacao(x.payment_id) > 0;
  IF v_ids IS NOT NULL THEN
    RAISE WARNING 'pagamentos com valor tirado por contestação, que a comanda volta a contar: %', v_ids;
  END IF;
END $$;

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

SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid,text,text)',
'''contestacoes'', ''Pagamentos online que você contestou no banco ou no cartão: valor, situação e datas.'',
        ''pedidos_lgpd'', ''Pedidos que você fez',
'''pedidos_lgpd'', ''Pedidos que você fez');
SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid,text,text)',
'''pagamentos'', pg_catalog.jsonb_array_length(v_pagamentos),
        ''contestacoes'', pg_catalog.jsonb_array_length(v_arquivo -> ''contestacoes''),',
'''pagamentos'', pg_catalog.jsonb_array_length(v_pagamentos),');
SELECT pg_temp.trocar('public.exportar_dados_do_titular(uuid,text,text)',
'''pagamentos'', v_pagamentos,
    ''contestacoes'', private.brizu_exportar_contestacoes(_user_id, v_fichas) -> ''contestacoes'',',
'''pagamentos'', v_pagamentos,');
SELECT pg_temp.trocar('public.brizu_reservar_estorno(uuid, integer, text, uuid, boolean)',
'IF private.brizu_repasse_em_movimento(_payment_id) THEN',
'IF private.brizu_repasse_a_refazer(_payment_id) > 0 THEN');
SELECT pg_temp.trocar('public.brizu_devolucoes_que_falharam(uuid)',
'AND p.amount_cents - p.refunded_cents > private.brizu_saiu_por_contestacao(p.id)',
'AND p.amount_cents > p.refunded_cents');
SELECT pg_temp.trocar('public.brizu_devolucoes_que_falharam(uuid)',
'least(r.amount_cents, p.amount_cents - p.refunded_cents - private.brizu_saiu_por_contestacao(p.id))',
'least(r.amount_cents, p.amount_cents - p.refunded_cents)');
SELECT pg_temp.trocar('public.brizu_sofia_devolvido(uuid, timestamp with time zone)',
'AND f.devolve_receita_id IS NOT NULL AND f.external_ref NOT LIKE ''contestacao:%''',
'AND f.devolve_receita_id IS NOT NULL');
SELECT pg_temp.trocar('public.brizu_cobranca_pendencias(integer)',
$de$f.amount_cents - private.brizu_devolvido_no_livro(f.id)
                      + (SELECT coalesce(sum(m.valor_cents), 0) FROM private.brizu_mantido_no_livro(a.id) AS m)$de$,
$para$f.amount_cents - (SELECT coalesce(sum(d.amount_cents), 0) FROM public.finance_entries d
                                            WHERE d.devolve_receita_id = f.id AND d.external_ref LIKE 'estorno:%')$para$);
SELECT pg_temp.trocar('private.brizu_online_fora_do_livro(uuid)',
$de$private.brizu_devolvido_no_livro(f.id)$de$,
$para$(SELECT coalesce(sum(d.amount_cents), 0) FROM public.finance_entries AS d
                    WHERE d.devolve_receita_id = f.id AND d.external_ref LIKE 'estorno:%')$para$);
SELECT pg_temp.trocar('private.brizu_reter_pago_online(uuid)',
$de$  -- o que voltou já tem linha própria: sem descontar, entraria no retido outra vez
  v_devolvido := private.brizu_devolvido_no_livro(l.id)
    - (SELECT coalesce(sum(m.valor_cents), 0) FROM private.brizu_mantido_no_livro(_appointment_id) AS m);
$de$,
$para$  SELECT coalesce(sum(f.amount_cents), 0) INTO v_devolvido
    FROM public.finance_entries AS f WHERE f.devolve_receita_id = l.id AND f.external_ref LIKE 'estorno:%';
$para$);
SELECT pg_temp.trocar('private.brizu_acertar_devolucoes(uuid, uuid)',
$de$  v_lancado := private.brizu_devolvido_no_livro(l.id);
$de$,
$para$  SELECT coalesce(sum(f.amount_cents), 0) INTO v_lancado
    FROM public.finance_entries AS f
   WHERE f.devolve_receita_id = l.id AND f.external_ref LIKE 'estorno:%';
$para$);
SELECT pg_temp.trocar('private.brizu_mantido_no_livro(uuid)',
$de$   WHERE p.appointment_id = _appointment_id AND f.appointment_id IS NULL
  UNION ALL
  -- o repasse tirado por uma contestação que depois foi ganha
  SELECT f.id, f.amount_cents
    FROM public.customer_payments AS p
    JOIN private.brizu_repasses AS m ON m.payment_id = p.id
    JOIN public.finance_entries AS f ON f.shop_id = p.shop_id AND f.external_ref = 'contestacao_revertida:' || m.id
   WHERE p.appointment_id = _appointment_id
$de$,
$para$   WHERE p.appointment_id = _appointment_id AND f.appointment_id IS NULL
$para$);
SELECT pg_temp.trocar('private.brizu_diferenca_do_repasse(uuid)',
'- private.brizu_repasse_a_refazer(_payment_id) - private.brizu_saiu_por_contestacao(_payment_id))::integer',
'- private.brizu_repasse_a_refazer(_payment_id))::integer');
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

DROP FUNCTION public.brizu_plataforma_contestacoes(integer);
DROP FUNCTION public.brizu_saldo_negativo_da_loja(uuid);
DROP FUNCTION public.brizu_contestacoes_da_loja(uuid);
CREATE FUNCTION public.brizu_contestacoes_da_loja(_shop_id uuid)
    RETURNS TABLE (contestacao_id uuid, atendimento_id uuid, cliente text, inicio timestamptz, valor_cents integer,
                   situacao text, pede_provas boolean, provas_ate timestamptz)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
  SELECT d.id, a.id, coalesce(nullif(c.name, ''), nullif(p.customer_name, '')), a.starts_at, d.amount_cents,
         d.situacao, d.stripe_status IN ('needs_response', 'warning_needs_response') AND coalesce(d.prazo > statement_timestamp(), false),
         -- quem responde à Stripe é o Brizu: sobram 3 dias para montar a resposta. Dentro deles, é para hoje
         greatest(d.prazo - interval '3 days', least(d.prazo, statement_timestamp()))
    FROM public.customer_payment_disputes AS d
    JOIN public.customer_payments AS p ON p.id = d.payment_id
    LEFT JOIN public.appointments AS a ON a.id = p.appointment_id AND a.shop_id = p.shop_id
    LEFT JOIN public.clients AS c ON c.id = a.client_id
   WHERE d.shop_id = _shop_id AND public.brizu_dona_da_loja(_shop_id, auth.uid())
     AND (d.situacao IN ('consulta', 'aberta')
          OR (d.situacao IN ('ganha', 'perdida') AND d.encerrada_em > statement_timestamp() - interval '7 days'))
   ORDER BY d.encerrada_em IS NOT NULL, d.prazo NULLS LAST, d.aberta_em, d.id
$$;
COMMENT ON FUNCTION public.brizu_contestacoes_da_loja(uuid) IS
  'Contestações abertas, consultas do banco e resultados dos últimos 7 dias. Só a dona e a sócia (brizu_dona_da_loja); para os outros, nenhuma linha.';
REVOKE ALL ON FUNCTION public.brizu_contestacoes_da_loja(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_contestacoes_da_loja(uuid) TO authenticated;

DROP FUNCTION public.brizu_pago_online_da_comanda(uuid, uuid);
CREATE FUNCTION public.brizu_pago_online_da_comanda(_shop_id uuid, _comanda_id uuid)
    RETURNS TABLE(pago_cents integer, contestado boolean)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_shop_staff(_shop_id, auth.uid()) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT private.brizu_pago_online_do_atendimento(c.appointment_id),
           EXISTS (SELECT 1 FROM public.customer_payments AS p
                    WHERE p.appointment_id = c.appointment_id AND p.provider <> 'LOCAL'
                      AND p.status = 'CHARGEBACK')
      FROM public.comandas AS c
     WHERE c.id = _comanda_id AND c.shop_id = _shop_id;
END;
$$;
COMMENT ON FUNCTION public.brizu_pago_online_da_comanda(uuid, uuid) IS
  'Quanto o atendimento da comanda já tem pago online, em centavos, e se há pagamento contestado. Equipe de atendimento (is_shop_staff).';
REVOKE ALL ON FUNCTION public.brizu_pago_online_da_comanda(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_pago_online_da_comanda(uuid, uuid) TO authenticated;

DROP FUNCTION private.brizu_contestacao_ou_divida(uuid);
DROP FUNCTION private.brizu_situacao_do_repasse(text);
DROP FUNCTION public.brizu_segurar_conversas_contestadas();
DROP FUNCTION public.brizu_gravar_saldo(uuid, integer);
DROP FUNCTION public.brizu_saldos_a_ler(integer);
DROP FUNCTION public.brizu_repasse_recusado(uuid, text);
DROP FUNCTION public.brizu_repasse_feito(uuid, text, integer, integer);
DROP FUNCTION public.brizu_repasse_vai_sair(uuid);
DROP FUNCTION public.brizu_repasses_a_fazer(integer);
DROP FUNCTION private.brizu_travar_repasse(uuid);
DROP FUNCTION private.brizu_lancar_contestacao(uuid, uuid);
DROP FUNCTION private.brizu_repasse_em_movimento(uuid);
DROP FUNCTION private.brizu_devolvido_no_livro(uuid);
DROP FUNCTION private.brizu_saiu_por_contestacao(uuid);
DROP FUNCTION public.brizu_anotar_contestacao(text, integer, boolean);
DROP FUNCTION private.brizu_contestacao_sai_do_repasse(uuid, timestamptz);
DROP TRIGGER brizu_termos_na_venda ON public.customer_payments;
DROP FUNCTION private.brizu_termos_na_venda();
DROP FUNCTION private.brizu_termos_aceitos(uuid, timestamptz);
DROP TABLE private.brizu_saldo_do_estabelecimento;
DROP TABLE private.brizu_regra_da_contestacao;
ALTER TABLE public.customer_payment_disputes
  DROP COLUMN tarifa_cents,
  DROP COLUMN provas_enviadas_em,
  DROP COLUMN sem_ficha_em;

-- nenhuma conversa fica segura sem quem a solte
UPDATE public.whatsapp_conversations SET segurar_ate = NULL WHERE segurar_ate IS NOT NULL;
DROP INDEX public.whatsapp_conversations_seguradas_idx;
CREATE OR REPLACE TRIGGER trg_wa_conv_updated BEFORE UPDATE ON public.whatsapp_conversations
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
COMMENT ON COLUMN public.whatsapp_conversations.segurar_ate IS
  'Até quando a conversa não entra no apagamento por prazo (contestação de cartão aberta; quem preenche é a 003310). Sempre com data de fim.';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.brizu_repasses) THEN
    RAISE WARNING 'private.brizu_repasses ficou: guarda o que já se moveu na Stripe';
  ELSE
    DROP TABLE private.brizu_repasses;
  END IF;
  IF EXISTS (SELECT 1 FROM public.customer_payments WHERE termos_versao IS NOT NULL) THEN
    RAISE WARNING 'customer_payments.termos_versao ficou: guarda os termos que valiam em cada venda';
  ELSE
    ALTER TABLE public.customer_payments DROP COLUMN termos_versao;
  END IF;
END $$;
COMMIT;
