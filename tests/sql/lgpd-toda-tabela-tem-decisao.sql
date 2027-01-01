-- Trava da LGPD (R64, migração 20261124003350): nenhuma tabela com dado de titular
-- fica sem decisão, e nenhuma tabela da ficha some da exportação sem explicação.
-- Quem recria private.lgpd_decisao_por_tabela() a partir de um texto antigo apaga as
-- linhas das migrações do meio: este teste compara a lista com o CATÁLOGO do banco.
--   Entra na conta (public e private):
--     ficha    chave estrangeira para public.clients ou coluna com nome de id de cliente;
--     conta    chave estrangeira para auth.users ou uuid com nome de pessoa (user_id, _by, _por);
--     contato  coluna de texto com nome de e-mail, telefone ou nome de pessoa.
--   Está decidida a coluna que:
--     ficha    está na lista, pela própria coluna;
--     conta    cai ou é desligada pela chave quando a conta é excluída;
--     conta e contato: a linha está na lista por outra coluna, ou cai com a conta.
--   O resto precisa de exceção NOMEADA aqui, com o motivo. As exceções também são
--   conferidas: a que perdeu o sentido (coluna que não existe ou já decidida) reprova.
--   'lacuna' é o que NÃO tem tratamento hoje: está escrito para ninguém ler como resolvido.
--   Limite: coluna com nome que não segue o padrão, id de conta guardado como texto e dado
--   dentro de jsonb não são vistos.
-- Só lê o catálogo. Roda numa transação e DESFAZ tudo (ROLLBACK):
--   npm run test:db-local
BEGIN;

CREATE TEMP TABLE excecao (
  regra text NOT NULL CHECK (regra IN ('apagar', 'exportar')),
  tabela text NOT NULL,
  colunas text[] NOT NULL,
  -- anonimizar: public.lgpd_anonimizar_ficha mexe na tabela (conferido no texto dela; o que sai
  -- de cada coluna é prova de lgpd-anonimizar-ficha.sql)
  -- cascata: a linha cai com a tabela de "prova" (conferido na chave estrangeira)
  -- so_id: só o uuid de quem fez; sem a conta, não leva a ninguém (conferido no tipo)
  -- declarada: a exportação avisa que não inclui, na categoria de "prova" (conferido no texto dela)
  -- coberta: o motivo diz que o dado sai pela tabela de "prova" (conferido só que a exportação a lê)
  -- funcao: a função de "prova" apaga ou troca o dado (conferido que ela tem DELETE ou UPDATE da tabela, ou a tabela na lista do descarte;
  -- o que sai de verdade é prova de descarte-do-que-venceu.sql)
  -- empresa, prova, interno, lacuna: o banco NÃO confere; vale o motivo escrito, que a revisão lê
  tipo text NOT NULL CHECK (tipo IN ('anonimizar', 'cascata', 'so_id', 'declarada', 'coberta', 'funcao', 'empresa', 'prova', 'interno', 'lacuna')),
  prova text,
  motivo text NOT NULL CHECK (length(motivo) > 15),
  PRIMARY KEY (regra, tabela, colunas)
) ON COMMIT DROP;

INSERT INTO excecao (regra, tabela, colunas, tipo, prova, motivo) VALUES
  -- ligadas à ficha sem chave estrangeira
  ('apagar', 'public.clientes_telefone_conciliacao', '{client_ids}', 'anonimizar', NULL, 'a ficha sai da lista de repetidas'),
  ('apagar', 'public.customer_payments', '{client_id,customer_name}', 'anonimizar', NULL, 'registro financeiro: fica sem o nome'),
  ('apagar', 'public.sales_hint_events', '{customer_id}', 'anonimizar', NULL, 'apagada com a ficha'),
  ('apagar', 'public.sofia_action_recommendations', '{customer_id,reviewed_by}', 'anonimizar', NULL, 'apagada com a ficha'),
  ('apagar', 'public.sofia_customer_profiles', '{customer_id}', 'anonimizar', NULL, 'apagada com a ficha'),
  ('apagar', 'public.sofia_opportunities', '{customer_id}', 'anonimizar', NULL, 'apagada com a ficha'),
  ('apagar', 'public.sofia_relationship_health', '{customer_id}', 'anonimizar', NULL, 'apagada com a ficha'),
  ('apagar', 'public.sofia_relationship_hint_events', '{customer_id}', 'anonimizar', NULL, 'apagada com a ficha'),
  ('apagar', 'public.sofia_return_predictions', '{customer_id}', 'anonimizar', NULL, 'apagada com a ficha'),
  ('apagar', 'public.brizu_tentativas_cobranca_falta', '{customer_id}', 'cascata', 'public.barber_no_show_events', 'id do cliente na Stripe, prova contra cobrança em dobro'),
  ('apagar', 'private.brizu_sessoes_do_aparelho', '{user_id}', 'cascata', 'private.brizu_aparelhos', 'o aparelho apagado com a conta leva as sessões dele'),
  ('apagar', 'public.whatsapp_delivery_outbox', '{phone}', 'cascata', 'public.whatsapp_messages', 'a conversa apagada leva a mensagem e a fila dela'),
  ('apagar', 'public.stripe_subscriptions', '{stripe_customer_id}', 'empresa', NULL, 'assinatura do estabelecimento no Brizu; cai com a conta de quem assina'),
  ('apagar', 'private.brizu_emissor_historico', '{feito_por}', 'so_id', NULL, 'quem mexeu na chave da nota fiscal (migração 3600): só o id, para o estabelecimento apurar'),
  ('apagar', 'private.brizu_r43_fichas_desligadas', '{client_id,user_id}', 'so_id', NULL, 'conferência da migração 2440: só ids e data'),
  ('apagar', 'private.brizu_fora_a_apagar', '{client_id}', 'so_id', NULL, 'fila do que falta apagar na Stripe e no Google; a linha sai quando eles confirmam'),
  ('apagar', 'private.lgpd_descarte_em_curso', '{client_id}', 'so_id', NULL, 'controle do próprio descarte'),
  ('apagar', 'private.lgpd_descarte_falhas', '{client_id}', 'so_id', NULL, 'controle do próprio descarte'),
  ('apagar', 'private.lgpd_fichas_descartadas', '{client_id}', 'so_id', NULL, 'prova de que o descarte foi feito'),
  -- só o uuid da pessoa da equipe ou do titular, sem chave estrangeira
  ('apagar', 'private.limpeza_de_fotos_pendente', '{user_id}', 'so_id', NULL, 'fila que apaga as fotos da conta excluída'),
  ('apagar', 'private.brizu_leitura_de_contato', '{user_id}', 'so_id', NULL, 'quantos contatos a pessoa da equipe leu por dia (teto da 20261124003661): só o id de quem leu, para o limite e a auditoria'),
  ('apagar', 'private.sofia_confirmacoes_acao', '{user_id}', 'so_id', NULL, 'vence em 10 minutos e a limpeza da Sofia apaga'),
  ('apagar', 'private.sofia_confirmacoes_envio', '{user_id}', 'so_id', NULL, 'vence em 10 minutos e a limpeza da Sofia apaga'),
  ('apagar', 'public.account_deletion_requests', '{user_id}', 'so_id', NULL, 'prova de que a exclusão foi atendida'),
  ('apagar', 'public.actual_consumptions', '{recorded_by}', 'so_id', NULL, 'estoque: quem da equipe registrou'),
  ('apagar', 'public.ai_usage_logs', '{user_id}', 'so_id', NULL, 'consumo de IA: contagem e custo, sem a conversa'),
  ('apagar', 'public.appointment_consumption_runs', '{recorded_by}', 'so_id', NULL, 'estoque: quem da equipe registrou'),
  ('apagar', 'public.appointment_status_history', '{feito_por}', 'so_id', NULL, 'histórico do horário: quem mudou'),
  ('apagar', 'public.audit_logs', '{actor_id}', 'so_id', NULL, 'auditoria do estabelecimento: quem fez'),
  ('apagar', 'public.brizu_checkout_intencoes', '{user_id}', 'so_id', NULL, 'assinatura do estabelecimento: quem abriu'),
  ('apagar', 'public.brizu_historico_do_livro', '{feito_por}', 'so_id', NULL, 'histórico do caixa: quem fez'),
  ('apagar', 'public.cash_register_sessions', '{closed_by,opened_by}', 'so_id', NULL, 'caixa: quem abriu e fechou'),
  ('apagar', 'private.brizu_contagens_do_caixa', '{contado_por}', 'so_id', NULL, 'contagem do caixa: quem contou'),
  ('apagar', 'private.brizu_adiantamentos', '{dado_por,cancelado_por}', 'so_id', NULL, 'adiantamento do profissional: quem deu e quem cancelou'),
  ('apagar', 'private.brizu_baixas_de_adiantamento', '{feita_por}', 'so_id', NULL, 'baixa do adiantamento do profissional: quem descontou ou encerrou'),
  ('apagar', 'private.brizu_comissoes_devolvidas', '{feita_por}', 'so_id', NULL, 'comissão tirada por serviço devolvido: quem tirou'),
  ('apagar', 'private.brizu_pagamentos_de_comissao', '{pago_por}', 'so_id', NULL, 'pagamento de comissão: quem pagou'),
  ('apagar', 'public.catalog_removal_requests', '{resolvido_por}', 'so_id', NULL, 'quem da plataforma resolveu; o contato do pedido vence em 6 meses'),
  ('apagar', 'public.comanda_items', '{incluido_por}', 'so_id', NULL, 'comanda: quem da equipe incluiu o item'),
  ('apagar', 'public.ficha_config_loja', '{updated_by}', 'so_id', NULL, 'configuração da ficha: quem da equipe mudou'),
  ('apagar', 'public.customer_payment_refunds', '{conferida_por,requested_by}', 'so_id', NULL, 'financeiro: quem pediu o estorno e quem ficou com o valor'),
  ('apagar', 'public.financial_ledger_entries', '{recorded_by}', 'so_id', NULL, 'financeiro: quem registrou'),
  ('apagar', 'public.google_connect_invites', '{created_by}', 'so_id', NULL, 'convite de agenda: quem criou'),
  ('apagar', 'public.integration_providers', '{phone_ownership_verified_by}', 'so_id', NULL, 'integração do estabelecimento: quem conferiu'),
  ('apagar', 'public.payment_refunds', '{requested_by}', 'so_id', NULL, 'financeiro: quem pediu o estorno'),
  ('apagar', 'public.protocol_executions', '{executed_by}', 'so_id', NULL, 'quem da equipe executou; a linha segue o prazo do descarte'),
  ('apagar', 'public.sofia_action_review_log', '{reviewed_by}', 'so_id', NULL, 'quem da equipe revisou'),
  ('apagar', 'public.sofia_quality_events', '{user_id}', 'so_id', NULL, 'nota da conversa, sem o texto; tem limpeza própria'),
  ('apagar', 'public.subscription_overrides', '{granted_by}', 'so_id', NULL, 'cortesia de plano: quem da plataforma concedeu'),
  ('apagar', 'public.whatsapp_campaign_delivery_reconciliations', '{resolved_by}', 'so_id', NULL, 'campanha: quem da equipe resolveu'),
  ('apagar', 'public.whatsapp_campaigns', '{created_by}', 'so_id', NULL, 'campanha: quem da equipe criou'),
  -- contato que é do estabelecimento, da equipe ou da plataforma
  ('apagar', 'public.shops', '{email,owner_id,phone,whatsapp}', 'empresa', NULL, 'contato público do estabelecimento; a conta dona não é excluída com ele no ar'),
  ('apagar', 'public.suppliers', '{contact_name,email,phone}', 'empresa', NULL, 'fornecedor do estabelecimento; cai com ele'),
  ('apagar', 'public.pre_registered_businesses', '{email,phone,phone_e164}', 'empresa', NULL, 'dado público de estabelecimento; sai pelo pedido de remoção'),
  ('apagar', 'public.platform_shop_creations', '{owner_email}', 'empresa', NULL, 'criação de estabelecimento pela plataforma'),
  ('apagar', 'public.evolution_instances', '{phone_jid}', 'empresa', NULL, 'número de WhatsApp do estabelecimento'),
  ('apagar', 'public.integration_providers', '{phone_ownership_waba_id}', 'empresa', NULL, 'id da conta de WhatsApp do estabelecimento'),
  ('apagar', 'public.google_calendar_connections', '{google_email}', 'empresa', NULL, 'agenda que o profissional ligou; cai com o estabelecimento'),
  ('apagar', 'public.professional_calendar_tokens', '{email}', 'empresa', NULL, 'agenda que o profissional ligou; cai com o estabelecimento'),
  ('apagar', 'public.blog_posts', '{author_name}', 'empresa', NULL, 'assinatura de texto público da plataforma'),
  -- fila do aviso de exclusão (003522): as colunas dela são conferidas em avisos-de-exclusao.sql
  ('apagar', 'private.brizu_avisos_de_exclusao', '{email}', 'funcao', 'private.brizu_descartar_vencidos(integer)', 'sai ao enviar, desistir, cancelar ou concluir; com 35 horas, pela rotina'),
  -- prova que fica
  ('apagar', 'public.account_deletion_requests', '{email}', 'prova', NULL, 'concluir o pedido apaga o e-mail e o motivo'),
  ('apagar', 'private.brizu_termos_aceites', '{user_id}', 'so_id', NULL, 'prova do aceite dos termos: só ids, versão e data; o prazo de guarda é da dona e do advogado'),
  ('apagar', 'public.platform_audit_log', '{actor_email,target_user_id}', 'prova', NULL, 'auditoria da plataforma: quem fez e sobre qual conta'),
  -- denúncia de perfil (003466): quem agiu é a conta da plataforma; a linha sai com a denúncia ou ao voltar a mostrar
  ('apagar', 'private.denuncias_de_perfil_atos', '{ator_id}', 'so_id', NULL, 'quem da plataforma agiu; sai com a denúncia, 12 meses depois de encerrada'),
  ('apagar', 'private.perfis_escondidos', '{escondido_por}', 'so_id', NULL, 'quem da plataforma escondeu; sai quando o perfil volta a aparecer'),
  -- some no prazo, com a conta ou a pedido (20261124003382)
  ('apagar', 'public.wa_otp_codes', '{phone}', 'funcao', 'private.brizu_descartar_vencidos(integer)', 'código de entrada: sai 1 hora depois de vencer'),
  ('apagar', 'public.passkey_challenges', '{email,user_id}', 'funcao', 'private.brizu_descartar_vencidos(integer)', 'desafio de passkey: sai 1 hora depois de vencer, ou com a conta'),
  ('apagar', 'public.shop_reviews', '{author_name}', 'funcao', 'private.brizu_descartar_dados_da_conta()', 'conta excluída ou ficha anonimizada: o nome vira "Cliente"'),
  ('apagar', 'public.newsletter_subscribers', '{email}', 'funcao', 'public.lgpd_apagar_da_newsletter(uuid,text,boolean)', 'fica até a pessoa sair, sem prazo (decisão da dona, 26/12/2026); ainda não há envio, e a saída é a pedido'),
  ('apagar', 'public.error_logs', '{user_id}', 'funcao', 'private.brizu_descartar_vencidos(integer)', 'a linha sai com 90 dias; excluir a conta já solta o id'),
  ('apagar', 'private.brizu_r49_provas_antes', '{user_id}', 'funcao', 'private.brizu_descartar_vencidos(integer)', 'cópia do telefone antigo (migração 2880): sai com a conta ou em 30 dias');

-- Toda coluna do catálogo com cara de dado de titular. _sem tira uma linha da lista
-- (tabela.coluna), para provar que a trava reprova quem a esquecer.
CREATE FUNCTION pg_temp.sem_decisao(_sem text DEFAULT NULL)
RETURNS TABLE (tabela text, coluna text, classe text) LANGUAGE sql STABLE AS $f$
  WITH lista AS (
    SELECT d.tabela, d.coluna FROM private.lgpd_decisao_por_tabela() AS d
     WHERE _sem IS NULL OR d.tabela || '.' || d.coluna <> _sem
  ), chave AS (
    SELECT c.conrelid, unnest(c.conkey) AS attnum, c.confrelid, c.confdeltype FROM pg_constraint AS c
     WHERE c.contype = 'f' AND c.confrelid IN ('public.clients'::regclass, 'auth.users'::regclass)
  ), coluna AS (
    SELECT c.oid, n.nspname || '.' || c.relname AS tabela, a.attname::text AS coluna,
           CASE WHEN a.attname ~ '(^|_)(client|customer|titular|ficha)_ids?$'
                  OR EXISTS (SELECT 1 FROM chave AS k WHERE k.conrelid = c.oid AND k.attnum = a.attnum AND k.confrelid = 'public.clients'::regclass)
                  THEN 'ficha'
                WHEN EXISTS (SELECT 1 FROM chave AS k WHERE k.conrelid = c.oid AND k.attnum = a.attnum)
                  OR (a.atttypid = 'uuid'::regtype AND a.attname ~ '(user_id|_by$|_por$|actor|ator_|owner_id|invited|autor)')
                  THEN 'conta'
                WHEN a.atttypid IN ('text'::regtype, 'varchar'::regtype)
                  AND a.attname ~ '(e_?mail|phone|telefone|whatsapp$|celular|cpf|document_number|contact_name|customer_name|client_name|author_name|full_name)'
                  THEN 'contato' END AS classe,
           EXISTS (SELECT 1 FROM chave AS k WHERE k.conrelid = c.oid AND k.attnum = a.attnum
                     AND k.confrelid = 'auth.users'::regclass AND k.confdeltype IN ('c', 'n')) AS a_chave_resolve,
           EXISTS (SELECT 1 FROM chave AS k WHERE k.conrelid = c.oid
                     AND k.confrelid = 'auth.users'::regclass AND k.confdeltype = 'c') AS cai_com_a_conta
      FROM pg_class AS c
      JOIN pg_namespace AS n ON n.oid = c.relnamespace
      JOIN pg_attribute AS a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
     WHERE n.nspname IN ('public', 'private') AND c.relkind IN ('r', 'p') AND NOT c.relispartition
       -- a própria ficha: é ela que a anonimização limpa
       AND c.oid <> 'public.clients'::regclass
  )
  SELECT x.tabela, x.coluna, x.classe FROM coluna AS x
   WHERE x.classe IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM lista AS l WHERE l.tabela = x.tabela AND (x.classe <> 'ficha' OR l.coluna = x.coluna))
     AND NOT (x.classe = 'conta' AND x.a_chave_resolve)
     AND NOT (x.classe <> 'ficha' AND x.cai_com_a_conta)
$f$;

-- Tabelas da ficha que a exportação do titular não lê
CREATE FUNCTION pg_temp.sem_exportacao() RETURNS TABLE (tabela text) LANGUAGE sql STABLE AS $f$
  SELECT DISTINCT t.tabela FROM (
    SELECT d.tabela FROM private.lgpd_decisao_por_tabela() AS d
    UNION ALL SELECT e.tabela FROM excecao AS e WHERE e.regra = 'apagar' AND e.tipo IN ('anonimizar', 'cascata')) AS t
   WHERE NOT EXISTS (SELECT 1 FROM pg_proc AS p WHERE p.oid IN ('public.exportar_dados_do_titular(uuid, text, text)'::regprocedure,
                                      'private.brizu_exportar_oito_fontes(uuid, uuid[])'::regprocedure)
                       AND p.prosrc ~ ('(FROM|JOIN)\s+' || replace(t.tabela, '.', '\.') || '\M'))
$f$;

-- as que a exportação não lê
INSERT INTO excecao (regra, tabela, colunas, tipo, prova, motivo) VALUES
  ('exportar', 'private.brizu_links_de_saida', '{}', 'declarada', 'Credenciais e identificadores técnicos', 'links de saída dos e-mails'),
  ('exportar', 'public.client_google_contacts', '{}', 'declarada', 'Credenciais e identificadores técnicos', 'só o id do contato na agenda ligada'),
  ('exportar', 'public.brizu_observacoes_da_ficha', '{}', 'declarada', 'Notas internas da loja', 'anotação da equipe na ficha'),
  ('exportar', 'public.client_group_members', '{}', 'declarada', 'Notas internas da loja', 'etiqueta posta pela equipe'),
  ('exportar', 'public.sofia_actions', '{}', 'declarada', 'Ações operacionais da assistente', 'tarefa da equipe no painel'),
  ('exportar', 'public.sales_hint_events', '{}', 'declarada', 'Ações operacionais da assistente', 'dica dada à equipe'),
  ('exportar', 'public.sofia_relationship_hint_events', '{}', 'declarada', 'Ações operacionais da assistente', 'dica dada à equipe'),
  ('exportar', 'public.recovery_log', '{}', 'declarada', 'Ações operacionais da assistente', 'registro de recuperação do painel'),
  ('exportar', 'private.brizu_f23_telefone_antes', '{}', 'coberta', 'public.clients', 'cópia do telefone antes da padronização; o atual está na ficha'),
  ('exportar', 'private.brizu_r49_antes', '{}', 'coberta', 'public.clients', 'cópia do telefone antes do nono dígito; o atual está na ficha'),
  ('exportar', 'private.brizu_sessoes_do_aparelho', '{}', 'interno', NULL, 'marca de controle: em que aparelho cada sessão está'),
  ('exportar', 'private.brizu_fichas_do_aparelho', '{}', 'interno', NULL, 'marca de controle: qual aparelho o estabelecimento liberou para ver a ficha'),
  ('exportar', 'private.brizu_ficha_criada', '{}', 'interno', NULL, 'marca de controle da própria ficha'),
  ('exportar', 'private.brizu_fichas_importadas', '{}', 'interno', NULL, 'marca de controle: de qual importação a ficha veio, para poder desfazer'),
  ('exportar', 'private.brizu_fichas_com_pedido_de_exclusao', '{}', 'coberta', 'public.lgpd_pedidos_titular', 'marca de controle; o pedido em si é exportado'),
  ('exportar', 'private.sofia_propostas_whatsapp', '{}', 'coberta', 'public.whatsapp_messages', 'ids, horário, preço e duração do que foi proposto, por até 30 dias; o resumo e o "sim" estão nas conversas'),
  ('exportar', 'public.clientes_telefone_conciliacao', '{}', 'interno', NULL, 'conferência de telefone repetido; cita ficha de outra pessoa'),
  ('exportar', 'public.appointment_holds', '{}', 'interno', NULL, 'reserva temporária, vence em minutos; ainda não é agendamento'),
  ('exportar', 'public.loyalty_accounts', '{}', 'coberta', 'public.loyalty_transactions', 'saldo; os pontos da ficha e os movimentos são exportados'),
  ('exportar', 'public.brizu_tentativas_cobranca_falta', '{}', 'declarada', 'Credenciais e identificadores técnicos', 'identificador do provedor de pagamento'),
  ('exportar', 'public.whatsapp_delivery_outbox', '{}', 'coberta', 'public.whatsapp_messages', 'fila de envio; o texto está nas conversas'),
  -- sem tratamento hoje: o titular não recebe e o arquivo não avisa
  ('exportar', 'private.brizu_notas', '{}', 'interno', NULL, 'a nota de verdade sai no arquivo por public.brizu_minhas_notas (20261124003603), que o servidor junta; a de teste não é do titular'),
  ('exportar', 'public.ficha_acessos', '{}', 'lacuna', NULL, 'quem da equipe abriu a ficha de saúde e quando');

DO $$
DECLARE
  v_erro text;
  v_lacunas text;
  d record;
BEGIN
  -- 1. toda coluna está decidida ou tem exceção com motivo
  SELECT string_agg(s.tabela || '.' || s.coluna || ' (' || s.classe || ')', ', ' ORDER BY s.tabela, s.coluna) INTO v_erro
    FROM pg_temp.sem_decisao() AS s
   WHERE NOT EXISTS (SELECT 1 FROM excecao AS e WHERE e.regra = 'apagar' AND e.tabela = s.tabela AND s.coluna = ANY (e.colunas));
  IF v_erro IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU: dado de titular sem decisão em private.lgpd_decisao_por_tabela() nem exceção: %', v_erro;
  END IF;

  -- 2. nenhuma exceção velha
  SELECT string_agg(e.tabela || '.' || c, ', ' ORDER BY e.tabela, c) INTO v_erro
    FROM excecao AS e, unnest(e.colunas) AS c
   WHERE NOT EXISTS (SELECT 1 FROM pg_temp.sem_decisao() AS s WHERE s.tabela = e.tabela AND s.coluna = c);
  IF v_erro IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU: exceção que perdeu o sentido (coluna que não existe ou já decidida): %', v_erro;
  END IF;

  -- 3. o que a exceção afirma é verdade no banco
  SELECT string_agg(e.tabela || ' (' || e.tipo || ')', ', ' ORDER BY e.tabela) INTO v_erro
    FROM excecao AS e
   WHERE CASE e.tipo
           WHEN 'anonimizar' THEN NOT EXISTS (
             SELECT 1 FROM pg_proc AS p WHERE p.oid = 'public.lgpd_anonimizar_ficha(uuid, uuid)'::regprocedure
                AND p.prosrc ~ ('(DELETE FROM|UPDATE)\s+' || replace(e.tabela, '.', '\.') || '\M'))
           WHEN 'cascata' THEN NOT EXISTS (
             SELECT 1 FROM pg_constraint AS c WHERE c.contype = 'f' AND c.confdeltype = 'c'
                AND c.conrelid = to_regclass(e.tabela) AND c.confrelid = to_regclass(e.prova))
           WHEN 'so_id' THEN EXISTS (
             SELECT 1 FROM pg_attribute AS a WHERE a.attrelid = to_regclass(e.tabela)
                AND a.attname = ANY (e.colunas) AND a.atttypid <> 'uuid'::regtype)
           WHEN 'declarada' THEN NOT EXISTS (
             SELECT 1 FROM pg_proc AS p WHERE p.oid = 'public.exportar_dados_do_titular(uuid, text, text)'::regprocedure
                AND strpos(p.prosrc, '''categoria'', ''' || e.prova || '''') > 0)
           WHEN 'coberta' THEN NOT EXISTS (
             SELECT 1 FROM pg_proc AS p WHERE p.oid = 'public.exportar_dados_do_titular(uuid, text, text)'::regprocedure
                AND p.prosrc ~ ('(FROM|JOIN)\s+' || replace(e.prova, '.', '\.') || '\M'))
           WHEN 'funcao' THEN NOT EXISTS (
             SELECT 1 FROM pg_proc AS p WHERE p.oid = to_regprocedure(e.prova)
                AND p.prosrc ~ ('((DELETE FROM|UPDATE)\s+|\('')' || replace(e.tabela, '.', '\.') || '\M'))
           ELSE false END;
  IF v_erro IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU: a exceção afirma o que o banco não faz: %', v_erro;
  END IF;

  -- 4. toda tabela da ficha está na exportação ou tem exceção, e nenhuma exceção sobra
  SELECT string_agg(COALESCE(s.tabela, e.tabela || ' (exceção sobrando)'), ', ') INTO v_erro
    FROM pg_temp.sem_exportacao() AS s
    FULL JOIN (SELECT x.tabela FROM excecao AS x WHERE x.regra = 'exportar') AS e ON e.tabela = s.tabela
   WHERE s.tabela IS NULL OR e.tabela IS NULL;
  IF v_erro IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU: tabela da ficha fora da exportação do titular sem exceção: %', v_erro;
  END IF;

  -- 5. o ataque: esquecer QUALQUER linha da lista tem de aparecer no passo 1
  FOR d IN SELECT l.tabela, l.coluna FROM private.lgpd_decisao_por_tabela() AS l WHERE l.tabela <> 'public.clients' LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_temp.sem_decisao(d.tabela || '.' || d.coluna) AS s
                    WHERE s.tabela = d.tabela AND s.coluna = d.coluna
                      AND NOT EXISTS (SELECT 1 FROM excecao AS e WHERE e.regra = 'apagar' AND e.tabela = s.tabela AND s.coluna = ANY (e.colunas))) THEN
      RAISE EXCEPTION 'FALHOU: esquecer %.% passaria despercebido', d.tabela, d.coluna;
    END IF;
  END LOOP;

  SELECT string_agg(e.regra || ' ' || e.tabela, ', ' ORDER BY e.regra, e.tabela) INTO v_lacunas FROM excecao AS e WHERE e.tipo = 'lacuna';
  RAISE NOTICE 'lacunas conhecidas, sem tratamento: %', COALESCE(v_lacunas, 'nenhuma');
END $$;

ROLLBACK;
