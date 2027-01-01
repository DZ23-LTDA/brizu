-- Observação do cliente ao agendar (003405): quem grava, quem lê, exportação e
-- anonimização. Roda numa transação e DESFAZ tudo (ROLLBACK).
BEGIN;
SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, email) VALUES
  ('00000000-0000-4000-8000-000000340501', 'dona-3405@teste.invalid'),
  ('00000000-0000-4000-8000-000000340502', 'cliente-3405@teste.invalid'),
  ('00000000-0000-4000-8000-000000340503', 'herdou-3405@teste.invalid'),
  ('00000000-0000-4000-8000-000000340504', 'pro-3405@teste.invalid'),
  ('00000000-0000-4000-8000-000000340505', 'outro-pro-3405@teste.invalid'),
  ('00000000-0000-4000-8000-000000340506', 'recepcao-3405@teste.invalid'),
  ('00000000-0000-4000-8000-000000340507', 'estranho-3405@teste.invalid'),
  ('00000000-0000-4000-8000-000000340508', 'socia-3405@teste.invalid'),
  ('00000000-0000-4000-8000-000000340509', 'gerencia-3405@teste.invalid'),
  ('00000000-0000-4000-8000-000000340511', 'administracao-3405@teste.invalid'),
  ('00000000-0000-4000-8000-000000340512', 'ex-membro-3405@teste.invalid');
INSERT INTO public.shops (ramos, id, owner_id, name, slug, timezone, plan_status, bookings_enabled, city) VALUES
  (ARRAY['barbearia'], '00000000-0000-4000-8000-000000340510', '00000000-0000-4000-8000-000000340501', 'Loja 3405', 'loja-3405', 'America/Sao_Paulo', 'active', true, 'Prova');
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
  ('00000000-0000-4000-8000-000000340510', '00000000-0000-4000-8000-000000340501', 'owner')
  ON CONFLICT DO NOTHING;
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES
  ('00000000-0000-4000-8000-000000340510', '00000000-0000-4000-8000-000000340504', 'professional'),
  ('00000000-0000-4000-8000-000000340510', '00000000-0000-4000-8000-000000340505', 'professional'),
  ('00000000-0000-4000-8000-000000340510', '00000000-0000-4000-8000-000000340506', 'reception'),
  ('00000000-0000-4000-8000-000000340510', '00000000-0000-4000-8000-000000340508', 'owner'),
  ('00000000-0000-4000-8000-000000340510', '00000000-0000-4000-8000-000000340511', 'admin'),
  ('00000000-0000-4000-8000-000000340510', '00000000-0000-4000-8000-000000340509', 'manager');
INSERT INTO public.professionals (id, shop_id, user_id, name, active) VALUES
  ('00000000-0000-4000-8000-000000340520', '00000000-0000-4000-8000-000000340510', '00000000-0000-4000-8000-000000340504', 'Pro 3405', true),
  ('00000000-0000-4000-8000-000000340521', '00000000-0000-4000-8000-000000340510', '00000000-0000-4000-8000-000000340505', 'Outro 3405', true),
  -- ex-membro: a ficha de profissional ficou, o vínculo com o estabelecimento saiu
  ('00000000-0000-4000-8000-000000340522', '00000000-0000-4000-8000-000000340510', '00000000-0000-4000-8000-000000340512', 'Ex 3405', true);
INSERT INTO public.services (id, shop_id, name, price, duration_minutes, active) VALUES
  ('00000000-0000-4000-8000-000000340530', '00000000-0000-4000-8000-000000340510', 'Corte 3405', 50, 30, true);
-- a ficha está ligada à conta de quem HERDOU o número
INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id) VALUES
  ('00000000-0000-4000-8000-000000340540', '00000000-0000-4000-8000-000000340510', 'Ficha 3405', '11900003405', '00000000-0000-4000-8000-000000340503');
INSERT INTO public.appointments (id, shop_id, client_id, professional_id, service_id, starts_at, ends_at, status, price, agendado_por) VALUES
  ('00000000-0000-4000-8000-000000340550', '00000000-0000-4000-8000-000000340510', '00000000-0000-4000-8000-000000340540', '00000000-0000-4000-8000-000000340520', '00000000-0000-4000-8000-000000340530', now() + interval '1 day', now() + interval '1 day 30 minutes', 'confirmed', 50, '00000000-0000-4000-8000-000000340502'),
  ('00000000-0000-4000-8000-000000340551', '00000000-0000-4000-8000-000000340510', '00000000-0000-4000-8000-000000340540', '00000000-0000-4000-8000-000000340522', '00000000-0000-4000-8000-000000340530', now() + interval '2 days', now() + interval '2 days 30 minutes', 'confirmed', 50, NULL);
INSERT INTO public.idempotency_keys (key, scope, response_status, response_body) VALUES
  ('chave-3405-convidado', 'public_booking', 201, '{"appointment_id":"00000000-0000-4000-8000-000000340551"}');
INSERT INTO public.appointments (id, shop_id, client_id, professional_id, service_id, starts_at, ends_at, status, price, agendado_por) VALUES
  ('00000000-0000-4000-8000-000000340552', '00000000-0000-4000-8000-000000340510', '00000000-0000-4000-8000-000000340540', '00000000-0000-4000-8000-000000340521', '00000000-0000-4000-8000-000000340530', now() + interval '3 days', now() + interval '3 days 30 minutes', 'canceled', 50, '00000000-0000-4000-8000-000000340502');
INSERT INTO public.lgpd_pedidos_titular (id, user_id, shop_id, loja_nome, client_id, prazo_em) VALUES
  ('00000000-0000-4000-8000-000000340560', '00000000-0000-4000-8000-000000340503', '00000000-0000-4000-8000-000000340510', 'Loja 3405', '00000000-0000-4000-8000-000000340540', now() + interval '15 days');
SET LOCAL session_replication_role = origin;

CREATE FUNCTION pg_temp.confere(_ok boolean, _msg text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF _ok IS NOT TRUE THEN RAISE EXCEPTION 'FALHOU: %', _msg; END IF;
END $$;

DO $$
DECLARE
  a1 constant uuid := '00000000-0000-4000-8000-000000340550';
  a2 constant uuid := '00000000-0000-4000-8000-000000340551';
  conta constant uuid := '00000000-0000-4000-8000-000000340502';
  herdou constant uuid := '00000000-0000-4000-8000-000000340503';
BEGIN
  -- horário alheio: nem outra conta, nem a chave de outro pedido, nem sem prova
  PERFORM pg_temp.confere(NOT public.brizu_gravar_observacao_do_cliente(a1, 'x', herdou), 'outra conta gravou');
  PERFORM pg_temp.confere(NOT public.brizu_gravar_observacao_do_cliente(a1, 'x', NULL, 'chave-3405-convidado'), 'chave de outro horário gravou');
  PERFORM pg_temp.confere(NOT public.brizu_gravar_observacao_do_cliente(a1, 'x'), 'gravou sem prova');
  PERFORM pg_temp.confere(NOT public.brizu_gravar_observacao_do_cliente(a1, '   ', conta), 'texto vazio gravou');
  PERFORM pg_temp.confere(NOT public.brizu_gravar_observacao_do_cliente(a1, repeat('a', 281), conta), 'texto longo gravou');
  PERFORM pg_temp.confere(NOT public.brizu_gravar_observacao_do_cliente('00000000-0000-4000-8000-000000340552', 'x', conta), 'gravou em horário cancelado');
  -- a conta que agendou e o pedido do convidado gravam, uma vez
  PERFORM pg_temp.confere(public.brizu_gravar_observacao_do_cliente(a1, '  tenho alergia  ', conta), 'quem agendou não gravou');
  PERFORM pg_temp.confere(public.brizu_gravar_observacao_do_cliente(a1, 'outra', conta), 'o pedido repetido falhou');
  PERFORM pg_temp.confere(public.brizu_gravar_observacao_do_cliente(a2, 'prefiro tesoura', NULL, 'chave-3405-convidado'), 'o convidado não gravou');
  PERFORM pg_temp.confere((SELECT texto = 'tenho alergia' FROM public.brizu_observacoes_do_cliente WHERE appointment_id = a1), 'texto gravado errado');
  PERFORM pg_temp.confere(NOT has_function_privilege('authenticated', 'public.brizu_gravar_observacao_do_cliente(uuid,text,uuid,text)', 'EXECUTE'), 'API executa a gravação');
END $$;

-- sessão de suporte da plataforma: texto livre do cliente fica fechado (003453)
SELECT pg_temp.confere(EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = 'public.brizu_observacoes_do_cliente'::regclass
    AND p.polname = 'brizu_no_suporte' AND NOT p.polpermissive
    AND pg_get_expr(p.polqual, p.polrelid) LIKE '%brizu_em_suporte%'), 'o suporte alcança a observação');

-- quem herdou o número (a ficha é dele pela API) não lê nada
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000340503","role":"authenticated"}', true);
SELECT pg_temp.confere(EXISTS (SELECT 1 FROM public.appointments WHERE client_id = '00000000-0000-4000-8000-000000340540'), 'controle: quem herdou não vê nem o horário');
SELECT pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.brizu_observacoes_do_cliente), 'quem herdou leu a observação');
-- a equipe lê
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000340501","role":"authenticated"}', true);
SELECT pg_temp.confere((SELECT count(*) = 2 FROM public.brizu_observacoes_do_cliente), 'a dona não lê');
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000340506","role":"authenticated"}', true);
SELECT pg_temp.confere((SELECT count(*) = 2 FROM public.brizu_observacoes_do_cliente), 'a recepção não lê');
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000340508","role":"authenticated"}', true);
SELECT pg_temp.confere((SELECT count(*) = 2 FROM public.brizu_observacoes_do_cliente), 'a sócia não lê');
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000340511","role":"authenticated"}', true);
SELECT pg_temp.confere((SELECT count(*) = 2 FROM public.brizu_observacoes_do_cliente), 'a administração não lê');
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000340509","role":"authenticated"}', true);
SELECT pg_temp.confere((SELECT count(*) = 2 FROM public.brizu_observacoes_do_cliente), 'a gerência não lê');
-- quem agendou vê o próprio horário, não esta tabela
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000340502","role":"authenticated"}', true);
SELECT pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.brizu_observacoes_do_cliente), 'o cliente leu pela API');
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000340504","role":"authenticated"}', true);
SELECT pg_temp.confere((SELECT count(*) = 1 FROM public.brizu_observacoes_do_cliente), 'o profissional lê só o do próprio horário');
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000340505","role":"authenticated"}', true);
SELECT pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.brizu_observacoes_do_cliente), 'outro profissional leu horário alheio');
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000340507","role":"authenticated"}', true);
SELECT pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.brizu_observacoes_do_cliente), 'estranho leu');
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000340512","role":"authenticated"}', true);
SELECT pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.brizu_observacoes_do_cliente), 'ex-membro leu');
RESET ROLE;

-- exportação, três casos: conta própria, sem conta e conta de outra pessoa
CREATE TEMP TABLE exportado ON COMMIT DROP AS
SELECT u AS conta, public.exportar_dados_do_titular(u::uuid)::text AS arquivo
  FROM unnest(ARRAY['00000000-0000-4000-8000-000000340502', '00000000-0000-4000-8000-000000340503']) AS u;
SELECT pg_temp.confere((SELECT arquivo LIKE '%tenho alergia%' FROM exportado WHERE conta LIKE '%502'), 'quem escreveu não recebeu o texto');
SELECT pg_temp.confere((SELECT arquivo LIKE '%escrito ao agendar sem conta%' AND arquivo NOT LIKE '%prefiro tesoura%' FROM exportado WHERE conta LIKE '%503'), 'sem conta: falta o aviso ou o texto saiu');
SELECT pg_temp.confere((SELECT arquivo NOT LIKE '%tenho alergia%' FROM exportado WHERE conta LIKE '%503'), 'o texto de outra conta saiu');
-- guarda: 12 meses e 1 dia some, 11 meses fica, e os dois horários continuam
SET LOCAL session_replication_role = replica;
INSERT INTO public.appointments (id, shop_id, client_id, professional_id, service_id, starts_at, ends_at, status, price) VALUES
  ('00000000-0000-4000-8000-000000340553', '00000000-0000-4000-8000-000000340510', '00000000-0000-4000-8000-000000340540', '00000000-0000-4000-8000-000000340520', '00000000-0000-4000-8000-000000340530', now() - interval '12 months 1 day', now() - interval '12 months 1 day' + interval '30 minutes', 'completed', 50),
  ('00000000-0000-4000-8000-000000340554', '00000000-0000-4000-8000-000000340510', '00000000-0000-4000-8000-000000340540', '00000000-0000-4000-8000-000000340520', '00000000-0000-4000-8000-000000340530', now() - interval '11 months', now() - interval '11 months' + interval '30 minutes', 'completed', 50);
INSERT INTO public.brizu_observacoes_do_cliente (appointment_id, shop_id, texto) VALUES
  ('00000000-0000-4000-8000-000000340553', '00000000-0000-4000-8000-000000340510', 'venceu'),
  ('00000000-0000-4000-8000-000000340554', '00000000-0000-4000-8000-000000340510', 'ainda vale');
SET LOCAL session_replication_role = origin;
CREATE TEMP TABLE descarte ON COMMIT DROP AS SELECT private.brizu_descartar_vencidos() AS r;
SELECT pg_temp.confere((SELECT NOT (r -> 'falhas') ? 'public.brizu_observacoes_do_cliente' FROM descarte), 'o descarte da observação falhou');
SELECT pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.brizu_observacoes_do_cliente WHERE texto = 'venceu'), 'a observação de 12 meses e 1 dia ficou');
SELECT pg_temp.confere((SELECT count(*) = 3 FROM public.brizu_observacoes_do_cliente), 'saiu observação dentro do prazo');
SELECT pg_temp.confere((SELECT count(*) = 2 FROM public.appointments WHERE id IN ('00000000-0000-4000-8000-000000340553', '00000000-0000-4000-8000-000000340554')), 'o descarte levou o horário');

-- anonimizar a ficha apaga o que foi escrito
SELECT public.lgpd_anonimizar_ficha('00000000-0000-4000-8000-000000340501', '00000000-0000-4000-8000-000000340560');
SELECT pg_temp.confere(NOT EXISTS (SELECT 1 FROM public.brizu_observacoes_do_cliente), 'a anonimização não apagou a observação');
ROLLBACK;
