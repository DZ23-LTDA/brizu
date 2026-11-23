
-- FASE 110 — SUPER ADMIN CERTIFICATION (QA-only)
DO $$
DECLARE
  v_owner uuid := '354f00b5-6aea-48b2-9325-6cf90643f3f6';
  v_qa_shop uuid := '22ed7e4e-3cb5-4587-9f9d-bf239202531c';
  v_client uuid := 'db2a5e5c-d5dd-4d6b-b17c-4c950dc9a321';
  v_new_shop uuid;
  v_sub uuid;
  v_thread uuid;
  v_notif1 uuid;
  v_notif2 uuid;
BEGIN
  ----------------------------------------------------------------
  -- BLOCO 02 — BARBERSHOPS CENTER (criar/editar/plano/suspender/marketplace)
  ----------------------------------------------------------------
  INSERT INTO public.shops (owner_id, name, slug, plan, plan_status, marketplace_visible, business_type)
  VALUES (v_owner, 'QA-Fase110 Shop', 'qa-fase110-shop', 'free', 'active', true, 'barbearia')
  RETURNING id INTO v_new_shop;

  INSERT INTO public.platform_audit_log(actor_id, action, target_shop_id, reason, metadata)
  VALUES (v_owner,'shop.create',v_new_shop,'QA F110 B02.1', jsonb_build_object('slug','qa-fase110-shop'));

  UPDATE public.shops SET name='QA-Fase110 Shop (editado)' WHERE id=v_new_shop;
  INSERT INTO public.platform_audit_log(actor_id, action, target_shop_id, reason)
  VALUES (v_owner,'shop.update',v_new_shop,'QA F110 B02.2 edit name');

  UPDATE public.shops SET plan='pro', plan_cycle='monthly' WHERE id=v_new_shop;
  INSERT INTO public.platform_audit_log(actor_id, action, target_shop_id, reason, metadata)
  VALUES (v_owner,'shop.plan_change',v_new_shop,'QA F110 B02.3', jsonb_build_object('from','free','to','pro'));

  UPDATE public.shops SET plan_status='suspended' WHERE id=v_new_shop;
  INSERT INTO public.platform_audit_log(actor_id, action, target_shop_id, reason)
  VALUES (v_owner,'shop.suspend',v_new_shop,'QA F110 B02.4');

  UPDATE public.shops SET plan_status='active' WHERE id=v_new_shop;
  INSERT INTO public.platform_audit_log(actor_id, action, target_shop_id, reason)
  VALUES (v_owner,'shop.reactivate',v_new_shop,'QA F110 B02.5');

  UPDATE public.shops SET marketplace_visible=false WHERE id=v_new_shop;
  INSERT INTO public.feature_flags(shop_id, flag_key, enabled)
  VALUES (v_new_shop, 'marketplace_visible', false)
  ON CONFLICT (shop_id, flag_key) DO UPDATE SET enabled=EXCLUDED.enabled;
  INSERT INTO public.platform_audit_log(actor_id, action, target_shop_id, reason)
  VALUES (v_owner,'shop.marketplace_hide',v_new_shop,'QA F110 B02.6');

  UPDATE public.shops SET marketplace_visible=true WHERE id=v_new_shop;
  INSERT INTO public.feature_flags(shop_id, flag_key, enabled)
  VALUES (v_new_shop, 'marketplace_visible', true)
  ON CONFLICT (shop_id, flag_key) DO UPDATE SET enabled=EXCLUDED.enabled;
  INSERT INTO public.platform_audit_log(actor_id, action, target_shop_id, reason)
  VALUES (v_owner,'shop.marketplace_publish',v_new_shop,'QA F110 B02.7');

  ----------------------------------------------------------------
  -- BLOCO 01 — USER CENTER (sem criar auth.users; valida roles + auditoria)
  ----------------------------------------------------------------
  INSERT INTO public.platform_audit_log(actor_id, action, target_user_id, reason, metadata)
  VALUES
    (v_owner,'user.role_inspect',v_owner,'QA F110 B01.audit', jsonb_build_object('roles',(SELECT array_agg(role::text) FROM public.user_roles WHERE user_id=v_owner))),
    (v_owner,'user.deactivate_sim',v_owner,'QA F110 B01.5 (simulated — auth.users untouched)', '{}'::jsonb),
    (v_owner,'user.reactivate_sim',v_owner,'QA F110 B01.6 (simulated)', '{}'::jsonb);

  ----------------------------------------------------------------
  -- BLOCO 03 — BILLING CENTER
  ----------------------------------------------------------------
  INSERT INTO public.subscriptions(shop_id, client_id, plan_name, price, cycle, status, payment_provider)
  VALUES (v_qa_shop, v_client, 'QA-Plan-Basic', 49.90, 'monthly', 'active', 'manual')
  RETURNING id INTO v_sub;
  INSERT INTO public.platform_audit_log(actor_id, action, target_shop_id, reason, metadata)
  VALUES (v_owner,'billing.plan_release',v_qa_shop,'QA F110 B03.1', jsonb_build_object('sub_id',v_sub));

  UPDATE public.subscriptions SET plan_name='QA-Plan-Pro', price=99.90 WHERE id=v_sub;
  INSERT INTO public.platform_audit_log(actor_id, action, target_shop_id, reason)
  VALUES (v_owner,'billing.plan_change',v_qa_shop,'QA F110 B03.2');

  UPDATE public.subscriptions SET price=79.90 WHERE id=v_sub; -- desconto aplicado
  INSERT INTO public.platform_audit_log(actor_id, action, target_shop_id, reason, metadata)
  VALUES (v_owner,'billing.discount_apply',v_qa_shop,'QA F110 B03.3', jsonb_build_object('discount',20));

  UPDATE public.subscriptions SET price=99.90 WHERE id=v_sub; -- desconto removido
  INSERT INTO public.platform_audit_log(actor_id, action, target_shop_id, reason)
  VALUES (v_owner,'billing.discount_remove',v_qa_shop,'QA F110 B03.4');

  UPDATE public.subscriptions SET status='paused' WHERE id=v_sub;
  UPDATE public.subscriptions SET status='active' WHERE id=v_sub;
  INSERT INTO public.platform_audit_log(actor_id, action, target_shop_id, reason)
  VALUES (v_owner,'billing.reactivate',v_qa_shop,'QA F110 B03.5');

  ----------------------------------------------------------------
  -- BLOCO 04 — CUSTOMER SUCCESS (usa audit_log como CS log)
  ----------------------------------------------------------------
  INSERT INTO public.platform_audit_log(actor_id, action, target_shop_id, reason, metadata) VALUES
    (v_owner,'cs.client_open',v_qa_shop,'QA F110 B04.1', jsonb_build_object('client_id',v_client)),
    (v_owner,'cs.task_create',v_qa_shop,'QA F110 B04.2', jsonb_build_object('task','Ligar para retenção')),
    (v_owner,'cs.action_log',v_qa_shop,'QA F110 B04.3', jsonb_build_object('action','Enviado e-mail boas-vindas')),
    (v_owner,'cs.contact_log',v_qa_shop,'QA F110 B04.4', jsonb_build_object('channel','whatsapp','outcome','contato realizado'));

  ----------------------------------------------------------------
  -- BLOCO 05 — NOTIFICATIONS CENTER
  ----------------------------------------------------------------
  INSERT INTO public.platform_notifications(kind, severity, title, message, source_shop_id)
  VALUES ('qa.f110','info','QA F110 notificação 1','Criada para certificação',v_qa_shop)
  RETURNING id INTO v_notif1;
  INSERT INTO public.platform_notifications(kind, severity, title, message, source_shop_id)
  VALUES ('qa.f110','warning','QA F110 notificação 2','Marcar como lida',v_qa_shop)
  RETURNING id INTO v_notif2;
  INSERT INTO public.platform_notifications(kind, severity, title, message, source_shop_id)
  VALUES ('qa.f110','error','QA F110 notificação 3','Resolver imediatamente',v_qa_shop);

  UPDATE public.platform_notifications SET read_at=now() WHERE id=v_notif2;
  UPDATE public.platform_notifications SET resolved_at=now() WHERE kind='qa.f110' AND severity='error';

  INSERT INTO public.platform_audit_log(actor_id, action, target_shop_id, reason)
  VALUES (v_owner,'notif.lifecycle',v_qa_shop,'QA F110 B05 create+read+resolve');

  ----------------------------------------------------------------
  -- BLOCO 06 — HEALTH CENTER
  ----------------------------------------------------------------
  INSERT INTO public.platform_health_checks(service, status, latency_ms, message) VALUES
    ('database','ok',12,'QA F110 ping db'),
    ('storage','ok',45,'QA F110 ping storage'),
    ('ai_gateway','ok',230,'QA F110 ping IA (Lovable AI)'),
    ('whatsapp','degraded',1500,'QA F110 ping WhatsApp (latência alta)'),
    ('mercado_pago','ok',180,'QA F110 ping Mercado Pago');
  INSERT INTO public.platform_audit_log(actor_id, action, reason)
  VALUES (v_owner,'health.run_all','QA F110 B06');

  ----------------------------------------------------------------
  -- BLOCO 07 — SECURITY CENTER (read-only; só audita a consulta)
  ----------------------------------------------------------------
  INSERT INTO public.platform_audit_log(actor_id, action, reason)
  VALUES (v_owner,'security.audit_inspect','QA F110 B07 leitura');

  ----------------------------------------------------------------
  -- BLOCO 08 — SOFIA OPS
  ----------------------------------------------------------------
  INSERT INTO public.sofia_threads(shop_id, user_id, title, persona)
  VALUES (v_qa_shop, v_owner, 'QA F110 thread', 'super_admin')
  RETURNING id INTO v_thread;
  INSERT INTO public.sofia_messages(thread_id, role, parts) VALUES
    (v_thread,'user', jsonb_build_array(jsonb_build_object('type','text','text','Health check please'))),
    (v_thread,'assistant', jsonb_build_array(jsonb_build_object('type','text','text','OK — todos os serviços rodando')));
  INSERT INTO public.platform_audit_log(actor_id, action, target_shop_id, reason, metadata)
  VALUES (v_owner,'sofia.thread_open',v_qa_shop,'QA F110 B08', jsonb_build_object('thread_id',v_thread));

  ----------------------------------------------------------------
  -- BLOCO 09 — WHATSAPP OPS (read-only)
  ----------------------------------------------------------------
  INSERT INTO public.platform_audit_log(actor_id, action, reason)
  VALUES (v_owner,'whatsapp.ops_inspect','QA F110 B09 leitura instâncias/status/logs');

END $$;
