-- A trava do fuso (item 1.309): coluna nova que guarda hora marcada não entra sem alguém decidir se a troca de fuso a leva.
--
-- O que ela olha: tabelas de public e private com shop_id, tenant_id, appointment_id ou professional_id, e public.shops.
-- O que passa sozinho:
--   * date, daterange e time: já são a hora ou o dia do relógio, e a troca conserva o relógio. Nada a mover;
--   * timestamptz com DEFAULT now(), clock_timestamp() ou statement_timestamp(): instante de registro.
-- O resto (timestamptz sem isso, timestamp, timetz, tstzrange, tsrange) precisa de uma linha abaixo, agrupada por tabela:
--   'acompanha' = a troca move (a tabela tem de aparecer na troca); 'derivada' = é cópia de outra que anda; 'nao' = fica parada.
--
-- O QUE ELA NÃO ENXERGA:
--   * hora guardada em jsonb ou em texto. No outbox, brizu_fuso_no_aviso converte as chaves starts_at, ends_at, slot_start,
--     slot_end, horarios e para: chave nova com hora precisa entrar lá, e não há prova que a ache sozinha;
--   * coluna de hora marcada criada com DEFAULT now() (shop_news.published_at é assim, e está na lista).
-- Tabela da lista que ainda não existe é ignorada (as frentes entram em ordens diferentes); coluna que sumiu de uma reprova.
-- Roda numa transação e DESFAZ tudo (ROLLBACK): npm run test:db-local
BEGIN;
CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $f$;
CREATE TEMP TABLE decisoes (
  esquema text NOT NULL, tabela text NOT NULL, colunas text[] NOT NULL,
  decisao text NOT NULL CHECK (decisao IN ('acompanha', 'derivada', 'nao')), motivo text NOT NULL CHECK (btrim(motivo) <> '')
) ON COMMIT DROP;
INSERT INTO decisoes VALUES
  ('private', 'brizu_adiantamentos', '{cancelado_em}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('private', 'brizu_atrasos_do_horario', '{inicio_original,inicio_avisado}', 'acompanha', 'a hora combinada e a avisada (003581)'),
  ('private', 'brizu_ausencias', '{inicio,fim}', 'acompanha', 'a ausência marcada (003581)'),
  ('private', 'brizu_ausencias', '{decidida_em}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('private', 'brizu_avisos_de_saida', '{enviado_em}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('private', 'brizu_cancelamentos_do_pacote', '{cancelado_em}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('private', 'brizu_cobranca_a_encerrar', '{encerrada_em,escrevendo_ate}', 'nao', 'fila, reserva e rotina do servidor: instante de máquina'),
  ('private', 'brizu_destaque_marcas', '{anterior_ate}', 'nao', 'prazo correndo: vale o instante, não a hora do relógio'),
  ('private', 'brizu_destaques', '{encerrado_em,fim,inicio}', 'nao', 'prazo correndo: vale o instante, não a hora do relógio'),
  ('private', 'brizu_devolucoes_de_balcao', '{desfeita_em,feita_em}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('private', 'brizu_emissor_da_loja', '{testada_em}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('private', 'brizu_fora_a_apagar', '{esperando_desde,reservado_ate,sem_acesso_em}', 'nao', 'fila, reserva e rotina do servidor: instante de máquina'),
  ('private', 'brizu_google_a_encerrar', '{access_expira_em,eventos_limpos_em,reservado_ate,sem_acesso_em}', 'nao', 'fila, reserva e rotina do servidor: instante de máquina'),
  ('private', 'brizu_gorjetas', '{devolvida_em,entregue_em,registrada_em}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('private', 'brizu_importacoes_de_clientes', '{desfeita_em}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('private', 'brizu_links_do_horario', '{revogado_em}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('private', 'brizu_movimentos_do_vale', '{feito_em}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('private', 'brizu_nota_cancelamentos', '{avisada_em,avisar_em,reservada_ate}', 'nao', 'fila, reserva e rotina do servidor: instante de máquina'),
  ('private', 'brizu_nota_resolvida_fora', '{desfeita_em}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('private', 'brizu_nota_respostas', '{parceiro_em}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('private', 'brizu_notas', '{avisada_em,avisar_em,emitida_em,primeira_em,reservada_ate}', 'nao', 'fila, reserva e rotina do servidor: instante de máquina'),
  ('private', 'brizu_pagamentos_de_comissao', '{ate}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('private', 'brizu_pedidos_de_comissao', '{desfeito_em,respondido_em}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('private', 'brizu_prontidao_loja', '{reavaliar_em}', 'nao', 'fila, reserva e rotina do servidor: instante de máquina'),
  ('private', 'brizu_prova_do_numero', '{confirmada_em,outro_numero_em,sem_numero_em,usada_em,vence_em}', 'nao', 'prazo correndo: vale o instante, não a hora do relógio'),
  ('private', 'brizu_prova_ligada', '{caiu_em,conferida_em}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('private', 'brizu_questionamentos_de_comissao', '{desfeito_em,respondido_em}', 'nao', 'registro: instante do servidor, não anda com o fuso'),
  ('private', 'brizu_repasses', '{enviado_em,feito_em}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('private', 'brizu_saldo_do_estabelecimento', '{falhou_em,lido_em}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('private', 'brizu_sessoes_de_suporte', '{encerrada_em,ultimo_acesso_antes,vale_ate}', 'nao', 'prazo correndo: vale o instante, não a hora do relógio'),
  ('private', 'brizu_termos_avisos', '{prazo}', 'nao', 'prazo correndo: vale o instante, não a hora do relógio'),
  ('private', 'brizu_termos_dona_desde', '{desde}', 'nao', 'prazo correndo: vale o instante, não a hora do relógio'),
  ('private', 'brizu_vales', '{criado_em,saldo_zerado_em}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('private', 'brizu_vales_do_profissional', '{cancelado_em}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('private', 'brizu_vendas_sem_estoque', '{conferida_em}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('private', 'denuncias_de_perfil', '{encerrada_em}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('private', 'lgpd_gestao_mudou', '{mudou_em}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('private', 'sobras_da_visita', '{avisada_em,aviso_pego_em,decidida_em,falhou_em,lembrada_em}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('private', 'sofia_confirmacoes_acao', '{consumido_em,resultado_em,vence_em}', 'nao', 'prazo correndo: vale o instante, não a hora do relógio'),
  ('private', 'sofia_confirmacoes_envio', '{consumido_em,vence_em}', 'nao', 'prazo correndo: vale o instante, não a hora do relógio'),
  ('private', 'sofia_propostas_whatsapp', '{encerrada_em,enviada_em}', 'nao', 'prazo correndo: vale o instante, não a hora do relógio'),
  ('public', 'agenda_ocupacoes', '{periodo}', 'derivada', 'cópia de appointments, refeita por gatilho (003488)'),
  ('public', 'appointment_holds', '{starts_at,ends_at}', 'acompanha', 'o horário sendo pago (003548)'),
  ('public', 'appointment_holds', '{expires_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'appointments', '{starts_at,ends_at}', 'acompanha', 'o horário combinado (003548)'),
  ('public', 'appointments', '{atendido_declaracao_em,cancelled_at,checked_in_at,client_confirmed_at,confirmation_sent_at,last_synced_at,payment_hold_until,reminder_24h_sent_at,reminder_2h_sent_at,rescheduled_at,review_request_sent_at,survey_sent_at}', 'nao', 'registro e prazo de pagamento do horário; a presença confirmada é mantida pela troca'),
  ('public', 'atendidos_da_ficha', '{archived_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'automations', '{last_run_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'barber_no_show_events', '{charged_at,desfeita_em,scheduled_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'barber_schedule_blocks', '{starts_at,ends_at}', 'acompanha', 'folga, férias e bloqueio; o do Google não anda (003548)'),
  ('public', 'barber_waiting_list', '{window_start,window_end}', 'acompanha', 'a janela que o cliente pediu (003548)'),
  ('public', 'barber_waiting_list', '{offered_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'brizu_ativacao_pix_trava', '{ate}', 'nao', 'fila, reserva e rotina do servidor: instante de máquina'),
  ('public', 'brizu_bloqueios_semanais', '{encerrada_em}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'brizu_checkout_intencoes', '{criando_ate}', 'nao', 'fila, reserva e rotina do servidor: instante de máquina'),
  ('public', 'brizu_checkout_meio', '{ate}', 'nao', 'fila, reserva e rotina do servidor: instante de máquina'),
  ('public', 'brizu_dominios', '{conferido_em,tentado_em,verificado_em}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'brizu_devolucoes_do_plano', '{periodo_fim,periodo_inicio,plano_em}', 'nao', 'instante dado por fora (Google, provedor de pagamento ou de mensagem)'),
  ('public', 'brizu_lembretes_cobranca', '{entregue_em,vencimento}', 'nao', 'instante dado por fora (Google, provedor de pagamento ou de mensagem)'),
  ('public', 'calendar_busy_blocks', '{end_time,start_time}', 'nao', 'instante dado por fora (Google, provedor de pagamento ou de mensagem)'),
  ('public', 'campaigns', '{scheduled_at}', 'nao', 'nenhuma tela nem rotina agenda envio por aqui (G0 1.309); quando houver, decidir de novo'),
  ('public', 'cash_register_sessions', '{closed_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'client_consents', '{accepted_at,expires_at,revoked_at}', 'nao', 'prazo correndo: vale o instante, não a hora do relógio'),
  ('public', 'client_google_contacts', '{synced_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'client_packages', '{expires_at}', 'nao', 'prazo correndo: vale o instante, não a hora do relógio'),
  ('public', 'clientes_telefone_conciliacao', '{resolvido_em}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'clients', '{anonimizada_em,archived_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'comandas', '{closed_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'commissions', '{desfeita_em,paid_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'convites_de_equipe', '{enviado_em,expira_em}', 'nao', 'prazo correndo: vale o instante, não a hora do relógio'),
  ('public', 'coupons', '{expires_at}', 'acompanha', 'a validade escolhida na tela (003548)'),
  ('public', 'customer_payment_disputes', '{aberta_em,conferir_em,encerrada_em,lida_em,prazo,provas_enviadas_em,sem_ficha_em}', 'nao', 'prazo correndo: vale o instante, não a hora do relógio'),
  ('public', 'customer_payment_refund_attempts', '{confirmed_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'customer_payment_refunds', '{conferida_em,repasse_refeito_em}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'customer_payments', '{paid_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'domain_events', '{published_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'domain_events_arquivo_b9', '{published_at}', 'nao', 'arquivo da fila antiga (001440): instante do servidor, não anda com o fuso'),
  ('public', 'evolution_instance_operation_leases', '{lease_expires_at}', 'nao', 'fila, reserva e rotina do servidor: instante de máquina'),
  ('public', 'evolution_instances', '{connected_at,last_qr_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'ficha_saude_retiradas', '{reautorizada_em}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'google_busy_intervals', '{ends_at,starts_at}', 'nao', 'instante dado por fora (Google, provedor de pagamento ou de mensagem)'),
  ('public', 'google_calendar_connections', '{gcal_expiration,last_sync_at}', 'nao', 'instante dado por fora (Google, provedor de pagamento ou de mensagem)'),
  ('public', 'google_connect_invites', '{expires_at,used_at}', 'nao', 'prazo correndo: vale o instante, não a hora do relógio'),
  ('public', 'integration_providers', '{last_checked_at,phone_ownership_verified_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'lgpd_pedidos_titular', '{prazo_em,respondido_em}', 'nao', 'prazo correndo: vale o instante, não a hora do relógio'),
  ('public', 'nail_service_records', '{maintenance_due_at}', 'nao', 'prazo correndo: vale o instante, não a hora do relógio'),
  ('public', 'outbox_events', '{claimed_at,delivery_started_at,lease_expires_at,next_attempt_at,processed_at}', 'nao', 'fila, reserva e rotina do servidor: instante de máquina'),
  ('public', 'outbox_events_arquivo_b9', '{claimed_at,delivery_started_at,lease_expires_at,next_attempt_at,processed_at}', 'nao', 'arquivo da fila antiga (001440): instante do servidor, não anda com o fuso'),
  ('public', 'payment_provider_events', '{processed_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'payment_refunds', '{processed_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'pix_charges', '{ativa_ate,ativado_em,expires_at,paid_at}', 'nao', 'instante dado por fora (Google, provedor de pagamento ou de mensagem)'),
  ('public', 'platform_shop_creations', '{concluida_em}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'professional_calendar_tokens', '{contatos_importados_em,expires_at,gcal_expiration,gcal_releitura_ate,gcal_releitura_inicio,gcal_reler_pendente_desde,gcal_renovar_apos,last_synced_at}', 'nao', 'instante dado por fora (Google, provedor de pagamento ou de mensagem)'),
  ('public', 'public_services_cache', '{expires_at,last_hit_at}', 'nao', 'fila, reserva e rotina do servidor: instante de máquina'),
  ('public', 'recommended_returns', '{reserved_until,send_started_at}', 'nao', 'fila, reserva e rotina do servidor: instante de máquina'),
  ('public', 'recovery_log', '{converted_at,responded_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'referrals', '{expires_at}', 'nao', 'prazo correndo: vale o instante, não a hora do relógio'),
  ('public', 'shop_claim_invites', '{expires_at,used_at}', 'nao', 'prazo correndo: vale o instante, não a hora do relógio'),
  ('public', 'shop_news', '{published_at,expires_at}', 'acompanha', 'quando a novidade aparece e some (003548)'),
  ('public', 'shop_onboarding_state', '{completed_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'shop_reviews', '{customer_replied_at,owner_replied_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'shops', '{ai_paused_until,claimed_at,excesso_avisado_em,fuso_confirmado_em,marketplace_premium_until,oculta_em,onboarding_completed_at,plan_estado_versao,plan_expires_at,suspensa_em}', 'nao', 'prazo correndo: vale o instante, não a hora do relógio'),
  ('public', 'sofia_action_recommendations', '{expires_at,reviewed_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'sofia_actions', '{executed_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'sofia_dispatch_outbox', '{acao_feita_em,dispatched_at,enviando_desde,locked_at}', 'nao', 'fila, reserva e rotina do servidor: instante de máquina'),
  ('public', 'sofia_manager_snapshots', '{generated_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'sofia_reserva_da_mensagem', '{starts_at}', 'acompanha', 'o horário que a Sofia marcou (003548)'),
  ('public', 'stripe_subscriptions', '{consultado_em,current_period_end,current_period_start}', 'nao', 'instante dado por fora (Google, provedor de pagamento ou de mensagem)'),
  ('public', 'subscription_overrides', '{expires_at}', 'nao', 'prazo correndo: vale o instante, não a hora do relógio'),
  ('public', 'subscriptions', '{canceled_at,next_billing_at}', 'nao', 'instante dado por fora (Google, provedor de pagamento ou de mensagem)'),
  ('public', 'tenant_credentials', '{activated_at,disabled_at,rotated_at,validated_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'tenant_payment_accounts', '{stripe_details_submitted_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'user_messages', '{sent_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'webhook_events', '{processed_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'whatsapp_campaign_delivery_reconciliations', '{created_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'whatsapp_campaign_recipients', '{sent_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'whatsapp_campaigns', '{scheduled_at}', 'nao', 'nenhuma tela nem rotina agenda envio por aqui (G0 1.309); quando houver, decidir de novo'),
  ('public', 'whatsapp_campaigns', '{completed_at,started_at}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'whatsapp_conversations', '{ai_last_analyzed_at,ai_paused_until,aviso_para_equipe_em,closed_at,human_requested_at,segurar_ate}', 'nao', 'registro: o instante em que algo aconteceu'),
  ('public', 'whatsapp_delivery_outbox', '{delivered_at,locked_at}', 'nao', 'fila, reserva e rotina do servidor: instante de máquina'),
  ('public', 'whatsapp_messages', '{apagada_em,delivered_at,read_at}', 'nao', 'registro: o instante em que algo aconteceu');

CREATE FUNCTION pg_temp.sem_decisao() RETURNS SETOF text LANGUAGE sql STABLE AS $f$
  SELECT n.nspname || '.' || c.relname || '.' || a.attname
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
   WHERE n.nspname IN ('public', 'private') AND c.relkind IN ('r', 'p') AND NOT c.relispartition
     AND (c.oid = 'public.shops'::regclass OR EXISTS (
       SELECT 1 FROM pg_attribute k WHERE k.attrelid = c.oid AND NOT k.attisdropped
          AND k.attname IN ('shop_id', 'tenant_id', 'appointment_id', 'professional_id')))
     AND format_type(a.atttypid, NULL) IN ('timestamp with time zone', 'timestamp without time zone',
                                           'time with time zone', 'tstzrange', 'tsrange')
     AND NOT (format_type(a.atttypid, NULL) = 'timestamp with time zone'
              AND coalesce(pg_get_expr(d.adbin, d.adrelid), '') ~* '^\(?(now\(\)|clock_timestamp\(\)|statement_timestamp\(\)|CURRENT_TIMESTAMP)')
     AND NOT EXISTS (SELECT 1 FROM decisoes x WHERE x.esquema = n.nspname AND x.tabela = c.relname AND a.attname = ANY (x.colunas))
$f$;

DO $$
DECLARE
  v text;
BEGIN
  SELECT string_agg(s, ', ' ORDER BY s) INTO v FROM pg_temp.sem_decisao() s;
  PERFORM pg_temp.confere(v IS NULL, 'coluna de hora sem decisão sobre a troca de fuso: ' || v);

  SELECT string_agg(x.esquema || '.' || x.tabela || '.' || c, ', ') INTO v
    FROM decisoes x CROSS JOIN unnest(x.colunas) c
   WHERE to_regclass(x.esquema || '.' || x.tabela) IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass(x.esquema || '.' || x.tabela)
                        AND a.attname = c AND NOT a.attisdropped);
  PERFORM pg_temp.confere(v IS NULL, 'a lista cita coluna que não existe: ' || v);

  -- quem "acompanha" tem de aparecer no que a troca lê ou grava
  SELECT string_agg(x.esquema || '.' || x.tabela, ', ') INTO v
    FROM decisoes x
   WHERE x.decisao = 'acompanha' AND to_regclass(x.esquema || '.' || x.tabela) IS NOT NULL
     AND position(x.esquema || '.' || x.tabela IN
           pg_get_functiondef('private.brizu_fuso_o_que_muda(uuid,text,text)'::regprocedure)
           || pg_get_functiondef('public.brizu_trocar_fuso_da_loja(uuid,text,text)'::regprocedure)
           || coalesce(pg_get_functiondef(to_regprocedure('private.brizu_atraso_termina()')), '')) = 0;
  PERFORM pg_temp.confere(v IS NULL, 'marcada como "acompanha" e a troca não a toca: ' || v);
END $$;

-- contraprova: coluna de hora marcada criada sem decisão reprova; a de registro passa
ALTER TABLE public.coupons ADD COLUMN prova_hora_marcada timestamptz;
ALTER TABLE public.coupons ADD COLUMN prova_registro timestamptz NOT NULL DEFAULT now();
SELECT pg_temp.confere((SELECT array_agg(s) FROM pg_temp.sem_decisao() s) = ARRAY['public.coupons.prova_hora_marcada'],
  'contraprova: a trava não apontou só a coluna nova');
ROLLBACK;
