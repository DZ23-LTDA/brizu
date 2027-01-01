-- R64 (LGPD, art. 18, II e V): "baixar meus dados" não trazia faltas, comandas, cupons,
-- prêmios resgatados, indicações, interesses pela vitrine, campanhas recebidas nem
-- comprovantes por e-mail. A pessoa recebia um arquivo que dizia ser completo.
--
-- As oito fontes saem numa função própria, com o corte da 20261124003276
-- (private.brizu_ficha_corte): quem herdou o número não recebe o que é anterior à ligação
-- da conta, até o estabelecimento confirmar quem é.
-- Atendimento de outra pessoa da mesma ficha aparece pelo horário, sem repetir o nome dela.
-- Fica como aviso, com o motivo: anotação interna da equipe, quem mais entrou numa
-- indicação, os dados técnicos do interesse pela vitrine e o erro técnico de um envio.
--
-- Seção nova: não copie public.exportar_dados_do_titular. Leia a definição em vigor com
-- pg_get_functiondef, troque as duas âncoras (cada uma aparece uma vez; falhe se não) e mantenha-as:
--   [encaixe:secao]      -> v_oito := v_oito || private.sua_funcao(_user_id, v_fichas);
--                           a função devolve {"secao": [linhas]}, sempre lista: a contagem do registro sai dela
--   [encaixe:explicacao] -> , 'secao', 'O que é, em uma frase.'
-- Quem herdou o número: use private.brizu_ficha_corte, como aqui.
--
-- Rollback: docs/deploy/rollback/20261124003383-desfaz-exportacao-oito-fontes.sql
-- Prova: tests/sql/lgpd-exportacao-oito-fontes.sql

BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE FUNCTION private.brizu_exportar_oito_fontes(_user_id uuid, _fichas uuid[])
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $fn$
DECLARE
  v_cortes timestamptz[];
  v_lojas uuid[];
  v_email text;
  v_faltas jsonb;
  v_comandas jsonb;
  v_cupons jsonb;
  v_premios jsonb;
  v_indicacoes jsonb;
  v_interesses jsonb;
  v_campanhas jsonb;
  v_comprovantes jsonb;
BEGIN
  -- o corte e o estabelecimento são um por ficha: lidos uma vez, e não por linha de histórico.
  -- Buscar também pelo estabelecimento usa os índices que existem
  SELECT pg_catalog.array_agg(private.brizu_ficha_corte(c.id, _user_id) ORDER BY x.ordem),
         pg_catalog.array_agg(c.shop_id ORDER BY x.ordem)
    INTO v_cortes, v_lojas
    FROM pg_catalog.unnest(_fichas) WITH ORDINALITY AS x (id, ordem)
    LEFT JOIN public.clients AS c ON c.id = x.id;
  SELECT pg_catalog.lower(u.email) INTO v_email FROM auth.users AS u WHERE u.id = _user_id;
  -- `unnest` de várias listas só existe sem o prefixo do esquema

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'agendamento_id', e.appointment_id,
           'horario', e.scheduled_at,
           'servico', sv.name,
           'profissional', pr.name,
           'valor_do_servico', e.service_value,
           'cobranca_percentual', e.charge_percent,
           'cobranca_valor', e.charge_amount,
           'cobranca_situacao', e.charge_status,
           'cobrada_em', e.charged_at,
           'estornado_centavos', e.refunded_amount_cents,
           'contestacao_situacao', e.dispute_status,
           'registrada_em', e.created_at,
           'desfeita_em', e.desfeita_em) ORDER BY e.scheduled_at, e.id), '[]'::jsonb)
    INTO v_faltas
    FROM unnest(_fichas, v_cortes, v_lojas) AS f (id, corte, loja)
    JOIN public.barber_no_show_events AS e ON e.client_id = f.id AND e.shop_id = f.loja AND e.created_at >= f.corte
     -- registrada depois da ligação, mas de um horário de antes: é de quem usava o número
     AND e.scheduled_at >= f.corte
    JOIN public.shops AS s ON s.id = e.shop_id
    LEFT JOIN public.services AS sv ON sv.id = e.service_id
    LEFT JOIN public.professionals AS pr ON pr.id = e.professional_id;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'comanda_id', c.id,
           'loja', s.name,
           'agendamento_id', c.appointment_id,
           'horario', a.starts_at,
           'profissional', pr.name,
           'situacao', c.status,
           'forma_de_pagamento', c.payment_method,
           'desconto_centavos', c.discount_cents,
           'pago_online_centavos', c.pago_online_cents,
           'total_centavos', c.total_cents,
           'aberta_em', c.opened_at,
           'fechada_em', c.closed_at,
           'itens', (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                              'tipo', i.kind,
                              'item', i.name,
                              'quantidade', i.quantity,
                              'valor_unitario_centavos', i.unit_price_cents,
                              'total_centavos', i.total_cents) ORDER BY i.created_at, i.id), '[]'::jsonb)
                       FROM public.comanda_items AS i WHERE i.comanda_id = c.id)) ORDER BY c.opened_at, c.id), '[]'::jsonb)
    INTO v_comandas
    FROM unnest(_fichas, v_cortes, v_lojas) AS f (id, corte, loja)
    JOIN public.comandas AS c ON c.client_id = f.id AND c.shop_id = f.loja AND c.created_at >= f.corte
    JOIN public.shops AS s ON s.id = c.shop_id
    LEFT JOIN public.appointments AS a ON a.id = c.appointment_id
    LEFT JOIN public.professionals AS pr ON pr.id = c.professional_id
   WHERE a.starts_at IS NULL OR a.starts_at >= f.corte;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'cupom', k.code,
           'comanda_id', r.comanda_id,
           'agendamento_id', r.appointment_id,
           'subtotal_centavos', r.subtotal_cents,
           'desconto_centavos', r.discount_cents,
           'usado_em', r.redeemed_at) ORDER BY r.redeemed_at, r.id), '[]'::jsonb)
    INTO v_cupons
    FROM unnest(_fichas, v_cortes, v_lojas) AS f (id, corte, loja)
    JOIN public.coupon_redemptions AS r ON r.client_id = f.id AND r.shop_id = f.loja AND r.redeemed_at >= f.corte
    JOIN public.shops AS s ON s.id = r.shop_id
    LEFT JOIN public.coupons AS k ON k.id = r.coupon_id
    LEFT JOIN public.comandas AS c ON c.id = r.comanda_id
    LEFT JOIN public.appointments AS a ON a.id = COALESCE(r.appointment_id, c.appointment_id)
   WHERE a.starts_at IS NULL OR a.starts_at >= f.corte;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'premio', w.name,
           'agendamento_id', r.appointment_id,
           'pontos_gastos', r.points_spent,
           'cashback_gasto_centavos', r.cashback_spent_cents,
           'valor_aplicado_centavos', r.applied_value_cents,
           'resgatado_em', r.created_at) ORDER BY r.created_at, r.id), '[]'::jsonb)
    INTO v_premios
    FROM unnest(_fichas, v_cortes, v_lojas) AS f (id, corte, loja)
    JOIN public.loyalty_redemptions AS r ON r.client_id = f.id AND r.shop_id = f.loja AND r.created_at >= f.corte
    JOIN public.shops AS s ON s.id = r.shop_id
    LEFT JOIN public.loyalty_rewards AS w ON w.id = r.reward_id
    LEFT JOIN public.appointments AS a ON a.id = r.appointment_id
   WHERE a.starts_at IS NULL OR a.starts_at >= f.corte;

  -- de quem foi indicado sai só que houve indicação: o código e a recompensa são de quem indicou
  SELECT COALESCE(pg_catalog.jsonb_agg(x.linha ORDER BY x.em, x.id), '[]'::jsonb)
    INTO v_indicacoes
    FROM (
      SELECT r.created_at AS em, r.id, pg_catalog.jsonb_build_object(
               'loja', s.name,
               'papel', 'voce_indicou',
               'codigo', r.code,
               'situacao', r.status,
               'pontos_de_recompensa', r.reward_points,
               'cashback_de_recompensa_centavos', r.reward_cashback_cents,
               'criada_em', r.created_at,
               'expira_em', r.expires_at) AS linha
        FROM unnest(_fichas, v_cortes, v_lojas) AS f (id, corte, loja)
        JOIN public.referrals AS r ON r.referrer_client_id = f.id AND r.shop_id = f.loja AND r.created_at >= f.corte
        JOIN public.shops AS s ON s.id = r.shop_id
      UNION ALL
      SELECT r.created_at, r.id, pg_catalog.jsonb_build_object(
               'loja', s.name,
               'papel', 'voce_foi_indicado',
               'situacao', r.status,
               'criada_em', r.created_at)
        FROM unnest(_fichas, v_cortes, v_lojas) AS f (id, corte, loja)
        JOIN public.referrals AS r ON r.referred_client_id = f.id AND r.shop_id = f.loja AND r.created_at >= f.corte
        JOIN public.shops AS s ON s.id = r.shop_id
    ) AS x;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'origem', l.source,
           'cidade', l.city,
           'servico', sv.name,
           'profissional', pr.name,
           'situacao', l.status,
           'pontuacao', l.score,
           'virou_agendamento_id', l.converted_appointment_id,
           'registrado_em', l.created_at) ORDER BY l.created_at, l.id), '[]'::jsonb)
    INTO v_interesses
    FROM unnest(_fichas, v_cortes, v_lojas) AS f (id, corte, loja)
    JOIN public.marketplace_leads AS l ON l.client_id = f.id AND l.shop_id = f.loja AND l.created_at >= f.corte
    JOIN public.shops AS s ON s.id = l.shop_id
    LEFT JOIN public.services AS sv ON sv.id = l.service_id
    LEFT JOIN public.professionals AS pr ON pr.id = l.professional_id;

  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'campanha', k.name,
           'texto', k.message,
           'telefone', r.phone,
           'situacao', r.status,
           'incluida_em', r.created_at,
           'enviada_em', r.sent_at) ORDER BY r.created_at, r.id), '[]'::jsonb)
    INTO v_campanhas
    FROM unnest(_fichas, v_cortes, v_lojas) AS f (id, corte, loja)
    JOIN public.whatsapp_campaigns AS k ON k.shop_id = f.loja
    JOIN public.whatsapp_campaign_recipients AS r ON r.campaign_id = k.id AND r.shop_id = k.shop_id AND r.client_id = f.id
     AND r.created_at >= f.corte
    JOIN public.shops AS s ON s.id = r.shop_id;

  -- a mesma regra da seção de pagamentos: o pagamento é de quem agendou logado; sem isso, da ficha.
  -- O e-mail do pagador pode ser de outra pessoa: só sai se for o da própria conta
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'loja', s.name,
           'agendamento_id', cp.appointment_id,
           'servico', cp.service_name,
           'valor_centavos', cp.amount_cents,
           'devolvido_centavos', e.devolvido_centavos,
           'situacao', e.estado,
           'enviado_para', CASE WHEN e.email_do_pagador IS NULL THEN NULL
                                WHEN pg_catalog.lower(e.email_do_pagador) = v_email THEN e.email_do_pagador
                                ELSE 'outro e-mail, informado no pagamento' END,
           'registrado_em', e.created_at,
           'confirmado_em', e.confirmado_em) ORDER BY e.created_at, e.id), '[]'::jsonb)
    INTO v_comprovantes
    FROM private.brizu_comprovantes_por_email AS e
    JOIN public.customer_payments AS cp ON cp.id = e.payment_id
    JOIN public.shops AS s ON s.id = cp.shop_id
    LEFT JOIN public.appointments AS ap ON ap.id = cp.appointment_id
    LEFT JOIN unnest(_fichas, v_cortes, v_lojas) AS f (id, corte, loja) ON f.id = cp.client_id
   WHERE ap.agendado_por = _user_id
      OR (ap.agendado_por IS NULL AND cp.created_at >= f.corte);

  RETURN pg_catalog.jsonb_build_object(
    'faltas', v_faltas,
    'comandas', v_comandas,
    'cupons', v_cupons,
    'premios_resgatados', v_premios,
    'indicacoes', v_indicacoes,
    'interesses_pela_vitrine', v_interesses,
    'campanhas_recebidas', v_campanhas,
    'comprovantes_por_email', v_comprovantes);
END;
$fn$;
COMMENT ON FUNCTION private.brizu_exportar_oito_fontes(uuid, uuid[]) IS
  'LGPD (R64): as seções da exportação do titular que faltavam. Só exportar_dados_do_titular chama, com as fichas que ela já conferiu.';
ALTER FUNCTION private.brizu_exportar_oito_fontes(uuid, uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.brizu_exportar_oito_fontes(uuid, uuid[]) FROM PUBLIC, anon, authenticated, service_role;

-- A exportação ganha as oito seções, a explicação de cada uma e o que fica de fora. Só os trechos: a função inteira aqui
-- apagaria o que a 20261124003279 e a 20261124003378 puseram nela.
CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3383: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;
SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
  '  v_arquivo jsonb;',
  '  v_arquivo jsonb;
  v_oito jsonb;');
SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
  '   WHERE p.user_id = _user_id;
',
  '   WHERE p.user_id = _user_id;

  v_oito := private.brizu_exportar_oito_fontes(_user_id, v_fichas);
  /* [encaixe:secao] */
');
SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
  '        ''pedidos_lgpd'', ''Pedidos que você fez a uma loja para apagar seus dados nela: situação, prazo de resposta e, se a loja recusou, o motivo.''),',
  '        ''pedidos_lgpd'', ''Pedidos que você fez a uma loja para apagar seus dados nela: situação, prazo de resposta e, se a loja recusou, o motivo.'',
        ''faltas'', ''Horários em que o estabelecimento registrou que você não foi: valor cobrado, se houve contestação ou devolução e se a falta foi desfeita.'',
        ''comandas'', ''O que foi consumido e pago em cada atendimento: itens, desconto, total, forma de pagamento e datas. O horário pode ser de alguém que você agenda pela sua ficha.'',
        ''cupons'', ''Cupons de desconto que você usou, com o valor descontado.'',
        ''premios_resgatados'', ''Prêmios que você trocou por pontos ou por dinheiro de volta (cashback).'',
        ''indicacoes'', ''Indicações que você fez ("voce_indicou"), com o seu código e a recompensa, e as que trouxeram você ("voce_foi_indicado").'',
        ''interesses_pela_vitrine'', ''Quando você demonstrou interesse por um estabelecimento na busca do Brizu: cidade, serviço e situação. "pontuacao" é uma nota calculada pelo sistema que estima a chance de você agendar.'',
        ''campanhas_recebidas'', ''Mensagens de divulgação enviadas a você pelos estabelecimentos: o texto, a data e se chegou.'',
        ''comprovantes_por_email'', ''Comprovantes de pagamento enviados por e-mail: valor, situação e datas.''
        /* [encaixe:explicacao] */),');
SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
  '          ''motivo'', ''Fotos da ficha registradas pela loja e fotos de antes e depois cujo arquivo não está guardado na sua pasta, dentro da pasta da loja no Brizu: o registro aparece em "fotos", sem link.'',
          ''como_pedir'', ''Peça à loja, pelos contatos em "lojas".''),',
  '          ''motivo'', ''Fotos da ficha registradas pela loja e fotos de antes e depois cujo arquivo não está guardado na sua pasta, dentro da pasta da loja no Brizu: o registro aparece em "fotos", sem link.'',
          ''como_pedir'', ''Peça à loja, pelos contatos em "lojas".''),
        pg_catalog.jsonb_build_object(''categoria'', ''Anotações da equipe nas faltas, nas comandas e nos resgates'',
          ''motivo'', ''O que a equipe escreveu para uso interno sobre uma falta (inclusive o motivo de registrar ou desfazer), uma comanda ou um prêmio.'',
          ''como_pedir'', ''Peça ao estabelecimento, pelos contatos em "lojas".''),
        pg_catalog.jsonb_build_object(''categoria'', ''A outra pessoa de cada indicação'',
          ''motivo'', ''Quem você indicou e quem indicou você: é dado de outra pessoa.''),
        pg_catalog.jsonb_build_object(''categoria'', ''Dados técnicos do interesse pela vitrine e dos envios'',
          ''motivo'', ''O endereço de campanha e os códigos da visita guardados com o interesse pela vitrine, e a mensagem de erro de um envio que falhou. O e-mail de outra pessoa que pagou por você também não aparece.'',
          ''como_pedir'', ''Peça ao Brizu, pelo contato em "contato_brizu".''),');
SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
  '    ''pedidos_lgpd'', v_pedidos_lgpd);',
  '    ''pedidos_lgpd'', v_pedidos_lgpd) || v_oito;');
SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
  '        ''pedidos_lgpd'', pg_catalog.jsonb_array_length(v_pedidos_lgpd))),',
  '        ''pedidos_lgpd'', pg_catalog.jsonb_array_length(v_pedidos_lgpd))
      || (SELECT pg_catalog.jsonb_object_agg(x.secao, pg_catalog.jsonb_array_length(x.linhas)) FROM pg_catalog.jsonb_each(v_oito) AS x (secao, linhas))),');
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

NOTIFY pgrst, 'reload schema';
COMMIT;
