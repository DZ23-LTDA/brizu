-- Item 1.306 (20261124003578): toda coluna de texto que a sessão de suporte lê tem decisão escrita. Lê o catálogo: cada coluna
-- text, varchar, json ou jsonb (e as listas delas) das tabelas de private.brizu_suporte_portas, menos as que um CHECK limita a
-- valores fixos. Tabela ou coluna nova sem decisão reprova; decisão que sobrou também.
-- Reprovou? Texto que a equipe ou o cliente escreve livremente: feche ao suporte (veja a 20261124003578). Outro: escreva o motivo aqui.
BEGIN;
CREATE TEMP TABLE decisao(tabela text, colunas text, motivo text NOT NULL CHECK (length(motivo) > 15), PRIMARY KEY (tabela, motivo)) ON COMMIT DROP;
INSERT INTO decisao(tabela, colunas, motivo) VALUES
  ('actual_consumptions', 'unit', 'valor gravado pelo próprio sistema: situação, medida, cor, canal ou nome de um conjunto fechado'),
  ('appointment_reminders', 'template', 'valor gravado pelo próprio sistema: situação, medida, cor, canal ou nome de um conjunto fechado'),
  ('appointments', 'recurrence_rule source cancellation_reason atendido_declaracao_versao', 'valor gravado pelo próprio sistema: situação, medida, cor, canal ou nome de um conjunto fechado'),
  ('barber_no_show_events', 'dispute_status', 'valor gravado pelo próprio sistema: situação, medida, cor, canal ou nome de um conjunto fechado'),
  ('brizu_feriados_regionais', 'nome uf', 'valor gravado pelo próprio sistema: situação, medida, cor, canal ou nome de um conjunto fechado'),
  ('brizu_municipios', 'nome uf nome_normalizado fuso', 'valor gravado pelo próprio sistema: situação, medida, cor, canal ou nome de um conjunto fechado'),
  ('customer_payments', 'currency', 'valor gravado pelo próprio sistema: situação, medida, cor, canal ou nome de um conjunto fechado'),
  ('feature_flags', 'flag_key', 'valor gravado pelo próprio sistema: situação, medida, cor, canal ou nome de um conjunto fechado'),
  ('finance_categories', 'color', 'valor gravado pelo próprio sistema: situação, medida, cor, canal ou nome de um conjunto fechado'),
  ('marketplace_analytics', 'source', 'valor gravado pelo próprio sistema: situação, medida, cor, canal ou nome de um conjunto fechado'),
  ('pix_charges', 'plan_code ativacao_resultado', 'valor gravado pelo próprio sistema: situação, medida, cor, canal ou nome de um conjunto fechado'),
  ('plan_entitlements', 'feature promise_ref', 'valor gravado pelo próprio sistema: situação, medida, cor, canal ou nome de um conjunto fechado'),
  ('products', 'unit', 'valor gravado pelo próprio sistema: situação, medida, cor, canal ou nome de um conjunto fechado'),
  ('service_categories', 'color icon', 'valor gravado pelo próprio sistema: situação, medida, cor, canal ou nome de um conjunto fechado'),
  ('service_consumption_templates', 'unit', 'valor gravado pelo próprio sistema: situação, medida, cor, canal ou nome de um conjunto fechado'),
  ('services', 'category', 'valor gravado pelo próprio sistema: situação, medida, cor, canal ou nome de um conjunto fechado'),
  ('shop_photos', 'category media_type', 'valor gravado pelo próprio sistema: situação, medida, cor, canal ou nome de um conjunto fechado'),
  ('shops', 'plan plan_status plan_cycle source source_platform ai_plan ai_voice_provider timezone fuso_escolhido cidade_busca ramos payment_methods primary_color', 'valor gravado pelo próprio sistema: situação, medida, cor, canal ou nome de um conjunto fechado'),
  ('stripe_subscriptions', 'status environment', 'valor gravado pelo próprio sistema: situação, medida, cor, canal ou nome de um conjunto fechado'),
  ('barber_no_show_events', 'stripe_payment_intent_id stripe_error', 'código ou referência de pagamento, gerado pela Stripe ou pelo sistema'),
  ('clients', 'stripe_customer_id default_payment_method_id', 'código ou referência de pagamento, gerado pela Stripe ou pelo sistema'),
  ('customer_payments', 'provider_payment_id idempotency_key provider_checkout_session_id provider_charge_id provider_checkout_url provider_br_code failure_reason stripe_destination_account stripe_checkout_params', 'código ou referência de pagamento, gerado pela Stripe ou pelo sistema'),
  ('loyalty_rewards', 'idempotency_key', 'código ou referência de pagamento, gerado pela Stripe ou pelo sistema'),
  ('pix_charges', 'correlation_id gateway_charge_id br_code qr_code_image', 'código ou referência de pagamento, gerado pela Stripe ou pelo sistema'),
  ('shops', 'mp_preapproval_id', 'código ou referência de pagamento, gerado pela Stripe ou pelo sistema'),
  ('stripe_subscriptions', 'stripe_subscription_id stripe_customer_id product_id price_id event_id', 'código ou referência de pagamento, gerado pela Stripe ou pelo sistema'),
  ('appointments', 'check_in_token google_event_id', 'identificador ou endereço técnico, sem frase escrita por pessoa'),
  ('coupons', 'code', 'identificador ou endereço técnico, sem frase escrita por pessoa'),
  ('marketplace_analytics', 'city state user_agent', 'identificador ou endereço técnico, sem frase escrita por pessoa'),
  ('shops', 'whatsapp_instance whatsapp_instance_name ai_voice_id', 'identificador ou endereço técnico, sem frase escrita por pessoa'),
  ('whatsapp_campaign_recipients', 'external_id error', 'identificador ou endereço técnico, sem frase escrita por pessoa'),
  ('appointment_reminders', 'name', 'nome ou contato de quem o suporte está ajudando a atender: a sessão existe para isso'),
  ('appointments', 'atendido_nome', 'nome ou contato de quem o suporte está ajudando a atender: a sessão existe para isso'),
  ('clients', 'name phone email', 'nome ou contato de quem o suporte está ajudando a atender: a sessão existe para isso'),
  ('customer_payments', 'customer_name', 'nome ou contato de quem o suporte está ajudando a atender: a sessão existe para isso'),
  ('professionals', 'name photo_url', 'nome ou contato de quem o suporte está ajudando a atender: a sessão existe para isso'),
  ('profiles', 'full_name phone avatar_url locale foto_profissional_caminho foto_cliente_caminho', 'nome ou contato de quem o suporte está ajudando a atender: a sessão existe para isso'),
  ('whatsapp_campaign_recipients', 'phone', 'nome ou contato de quem o suporte está ajudando a atender: a sessão existe para isso'),
  ('comanda_items', 'name', 'nome de item do catálogo ou do cadastro do estabelecimento, que o suporte ajuda a arrumar'),
  ('customer_payments', 'service_name', 'nome de item do catálogo ou do cadastro do estabelecimento, que o suporte ajuda a arrumar'),
  ('finance_categories', 'name', 'nome de item do catálogo ou do cadastro do estabelecimento, que o suporte ajuda a arrumar'),
  ('loyalty_rewards', 'name description', 'nome de item do catálogo ou do cadastro do estabelecimento, que o suporte ajuda a arrumar'),
  ('products', 'name sku description', 'nome de item do catálogo ou do cadastro do estabelecimento, que o suporte ajuda a arrumar'),
  ('professionals', 'specialty', 'nome de item do catálogo ou do cadastro do estabelecimento, que o suporte ajuda a arrumar'),
  ('service_categories', 'name', 'nome de item do catálogo ou do cadastro do estabelecimento, que o suporte ajuda a arrumar'),
  ('service_packages', 'name description', 'nome de item do catálogo ou do cadastro do estabelecimento, que o suporte ajuda a arrumar'),
  ('services', 'name', 'nome de item do catálogo ou do cadastro do estabelecimento, que o suporte ajuda a arrumar'),
  ('subscription_plans', 'name description', 'nome de item do catálogo ou do cadastro do estabelecimento, que o suporte ajuda a arrumar'),
  ('blog_categories', 'name slug description', 'página pública: qualquer visitante já lê'),
  ('blog_posts', 'title slug excerpt content_md cover_url cover_alt author_name seo_title seo_description og_image_url canonical_url content_origin brand vertical', 'página pública: qualquer visitante já lê'),
  ('shop_news', 'title body image_url', 'página pública: qualquer visitante já lê'),
  ('shop_photos', 'url caption storage_path', 'página pública: qualquer visitante já lê'),
  ('shop_reviews', 'author_name comment owner_reply customer_reply', 'página pública: qualquer visitante já lê'),
  ('blog_posts', 'failure_reason generation_metadata', 'texto do próprio Brizu sobre a geração do blog, sem dado de estabelecimento'),
  ('shops', 'name phone logo_url address cnpj legal_name email cover_url city state zip neighborhood description whatsapp instagram_url facebook_url tiktok_url website_url source_url public_domain business_hours branding amenities automations', 'cadastro e página do estabelecimento, que o suporte ajuda a preencher'),
  ('whatsapp_auto_replies', 'name trigger_keywords response_body', 'mensagem pronta que o estabelecimento manda a muitos clientes: o suporte ajuda a configurar'),
  ('whatsapp_campaigns', 'name message segment_filter', 'mensagem pronta que o estabelecimento manda a muitos clientes: o suporte ajuda a configurar'),
  ('whatsapp_templates', 'name body variables', 'mensagem pronta que o estabelecimento manda a muitos clientes: o suporte ajuda a configurar'),
  ('marketplace_analytics', 'metadata', 'ajuste gravado pelas telas em campos fechados'),
  ('profiles', 'notification_preferences', 'ajuste gravado pelas telas em campos fechados'),
  ('shop_onboarding_state', 'completed_steps integrations_state business_segments', 'ajuste gravado pelas telas em campos fechados'),
  ('subscription_plans', 'benefits', 'ajuste gravado pelas telas em campos fechados'),
  ('comandas', 'notes', 'coluna sem escrita pela API; a prova 5 de textos-fora-do-suporte.sql cobra se ela abrir'),
  ('clients', 'notes', 'coluna esvaziada pela 20261124003143, que apaga o que tentarem gravar');

CREATE FUNCTION pg_temp.sem_decisao() RETURNS text LANGUAGE sql AS $f$
  SELECT string_agg(c.relname || '.' || a.attname, E'\n' ORDER BY c.relname, a.attname)
    FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
   WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
     AND c.relname = ANY (private.brizu_suporte_portas('leitura_da_loja') || private.brizu_suporte_portas('leitura_sem_loja') || ARRAY['shops'])
     AND a.atttypid IN ('text'::regtype, 'varchar'::regtype, 'json'::regtype, 'jsonb'::regtype,
                        'text[]'::regtype, 'varchar[]'::regtype, 'json[]'::regtype, 'jsonb[]'::regtype)
     AND has_column_privilege('authenticated', c.oid, a.attnum, 'SELECT')
     AND NOT EXISTS (SELECT 1 FROM pg_constraint k WHERE k.conrelid = c.oid AND k.contype = 'c' AND k.conkey = ARRAY[a.attnum]
                        AND pg_get_constraintdef(k.oid) ~ '= ANY \(+ARRAY\[')
     AND NOT EXISTS (SELECT 1 FROM decisao d WHERE d.tabela = c.relname AND a.attname = ANY (string_to_array(d.colunas, ' ')))
$f$;

DO $$
DECLARE v text;
BEGIN
  v := pg_temp.sem_decisao();
  IF v IS NOT NULL THEN
    RAISE EXCEPTION E'FALHOU: texto que o suporte lê sem decisão. Feche ao suporte ou escreva o motivo na lista:\n%', v; END IF;
  SELECT string_agg(d.tabela || '.' || n.coluna, E'\n' ORDER BY d.tabela, n.coluna) INTO v
    FROM decisao d, unnest(string_to_array(d.colunas, ' ')) AS n(coluna)
   WHERE d.tabela <> ALL (private.brizu_suporte_portas('leitura_da_loja') || private.brizu_suporte_portas('leitura_sem_loja') || ARRAY['shops'])
      OR NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = to_regclass('public.' || d.tabela) AND a.attname = n.coluna
                        AND NOT a.attisdropped AND has_column_privilege('authenticated', a.attrelid, a.attnum, 'SELECT'));
  IF v IS NOT NULL THEN RAISE EXCEPTION E'FALHOU: sobra na lista (fechada, mudou de nome ou não existe mais):\n%', v; END IF;

  -- a prova enxerga: coluna nova de texto livre reprova, e a de valores fixos não
  ALTER TABLE public.products ADD COLUMN prova_livre text, ADD COLUMN prova_fixa text CHECK (prova_fixa IN ('a', 'b'));
  v := pg_temp.sem_decisao();
  IF v IS DISTINCT FROM 'products.prova_livre' THEN RAISE EXCEPTION 'FALHOU: a prova não acusa só a coluna nova de texto livre: %', v; END IF;
END $$;
SELECT 'todo texto que o suporte lê tem decisão: OK' AS resultado;
ROLLBACK;
