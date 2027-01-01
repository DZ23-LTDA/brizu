-- Confirmação por botão de agendar, cancelar e remarcar pela Sofia (migração
-- 20261124001990), pelas RPCs reais:
--   * só o servidor executa as funções; a tabela é privada;
--   * emitir exige o contexto valer (dona/gerência = owner/admin/manager;
--     recepção = reception; cliente = clients.auth_user_id) e a conversa ser
--     da pessoa e da loja; ação, contexto ou pedido inválidos são recusados;
--   * o mesmo pedido de novo reaproveita o nonce pendente; outro pedido, outra
--     ação ou outra conversa: nonce novo; perto do vencimento, o antigo é
--     cancelado antes do novo (nunca dois válidos);
--   * consumir: o primeiro vence e devolve contexto, ação e pedido GRAVADOS;
--     reusado -> ja_usada; vencido -> vencida; de outro usuário, loja ou
--     conversa -> nao_encontrada (sem consumir); pedido trocado no banco ->
--     pedido_alterado; contexto perdido -> sem_permissao;
--   * cancelar queima o nonce (depois, consumir -> ja_usada);
--   * o desfecho fica gravado: logo depois do consumo, sem resultado ->
--     em_andamento; com resultado -> ja_usada + resultado; sem resultado há
--     mais de 2 min -> resultado_desconhecido (nunca executa de novo);
--     resultado só se grava uma vez e só pelo dono.
-- Roda numa transação e DESFAZ tudo (ROLLBACK). Só em banco local/de teste.
BEGIN;

SET LOCAL session_replication_role = replica;
INSERT INTO auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at) VALUES
  ('00000000-0000-4000-8000-00000000f991', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'dona-1990@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-00000000f992', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'recepcao-1990@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-00000000f993', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'cliente-1990@teste.invalid', now(), now(), now()),
  ('00000000-0000-4000-8000-00000000f994', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'estranho-1990@teste.invalid', now(), now(), now());
SET LOCAL session_replication_role = origin;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-00000000f991","role":"authenticated"}', true);
SELECT public.brizu_criar_empresa('Loja 1990', 'loja-1990', ARRAY['salao']) AS loja \gset
SELECT public.brizu_criar_empresa('Outra 1990', 'outra-1990', ARRAY['salao']) AS outra \gset
RESET ROLE;
SET LOCAL session_replication_role = replica;
INSERT INTO public.shop_members (shop_id, user_id, role) VALUES (:'loja', '00000000-0000-4000-8000-00000000f992', 'reception')
  ON CONFLICT DO NOTHING;
INSERT INTO public.clients (id, shop_id, name, phone, auth_user_id) VALUES
  ('00000000-0000-4000-8000-00000000f9a0', :'loja', 'Cliente 1990', '5511900001990', '00000000-0000-4000-8000-00000000f993');
INSERT INTO public.sofia_threads (id, shop_id, user_id) VALUES
  ('00000000-0000-4000-8000-00000000f9b1', :'loja', '00000000-0000-4000-8000-00000000f991'),
  ('00000000-0000-4000-8000-00000000f9b2', :'loja', '00000000-0000-4000-8000-00000000f991'),
  ('00000000-0000-4000-8000-00000000f9b3', :'loja', '00000000-0000-4000-8000-00000000f992'),
  ('00000000-0000-4000-8000-00000000f9b4', :'loja', '00000000-0000-4000-8000-00000000f993'),
  ('00000000-0000-4000-8000-00000000f9b5', :'outra', '00000000-0000-4000-8000-00000000f991'),
  ('00000000-0000-4000-8000-00000000f9b6', :'loja', '00000000-0000-4000-8000-00000000f994');
SET LOCAL session_replication_role = origin;

-- ACL: só o servidor; a tabela é privada
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.brizu_sofia_hash_pedido_acao(text,jsonb)',
    'public.brizu_sofia_contexto_da_acao_valido(uuid,uuid,uuid,text)',
    'public.brizu_sofia_emitir_confirmacao_acao(uuid,uuid,uuid,text,text,jsonb)',
    'public.brizu_sofia_consumir_confirmacao_acao(uuid,uuid,uuid,uuid)',
    'public.brizu_sofia_cancelar_confirmacao_acao(uuid,uuid,uuid,uuid)',
    'public.brizu_sofia_registrar_resultado_acao(uuid,uuid,uuid,uuid,jsonb)'] LOOP
    IF has_function_privilege('anon', f, 'EXECUTE') OR has_function_privilege('authenticated', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'só o servidor pode executar %', f;
    END IF;
    IF NOT has_function_privilege('service_role', f, 'EXECUTE') THEN
      RAISE EXCEPTION 'o servidor precisa executar %', f;
    END IF;
  END LOOP;
  IF has_table_privilege('anon', 'private.sofia_confirmacoes_acao', 'SELECT')
     OR has_table_privilege('authenticated', 'private.sofia_confirmacoes_acao', 'SELECT')
     OR has_table_privilege('authenticated', 'private.sofia_confirmacoes_acao', 'UPDATE') THEN
    RAISE EXCEPTION 'a tabela de confirmações tem de ser privada';
  END IF;
END $$;

-- emite e diz se aceitou (false = recusou por permissão ou pedido inválido)
CREATE FUNCTION pg_temp.emite(_loja uuid, _quem uuid, _t uuid, _ctx text, _acao text, _pedido jsonb) RETURNS boolean
LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM public.brizu_sofia_emitir_confirmacao_acao(_loja, _quem, _t, _ctx, _acao, _pedido);
  RETURN true;
EXCEPTION WHEN insufficient_privilege OR invalid_parameter_value THEN
  RETURN false;
END $f$;

DO $$
DECLARE
  loja uuid := (SELECT id FROM public.shops WHERE slug = 'loja-1990');
  outra uuid := (SELECT id FROM public.shops WHERE slug = 'outra-1990');
  dona uuid := '00000000-0000-4000-8000-00000000f991';
  rec uuid := '00000000-0000-4000-8000-00000000f992';
  cli uuid := '00000000-0000-4000-8000-00000000f993';
  estranho uuid := '00000000-0000-4000-8000-00000000f994';
  t1 uuid := '00000000-0000-4000-8000-00000000f9b1';
  t2 uuid := '00000000-0000-4000-8000-00000000f9b2';
  tr uuid := '00000000-0000-4000-8000-00000000f9b3';
  tc uuid := '00000000-0000-4000-8000-00000000f9b4';
  tx uuid := '00000000-0000-4000-8000-00000000f9b5';
  te uuid := '00000000-0000-4000-8000-00000000f9b6';
  pd jsonb := '{"appointment_id":"00000000-0000-4000-8000-00000000f9c0","reason":null}';
  e record;
  c record;
  n uuid;
BEGIN
  -- contextos: cada um só vale para quem é
  IF NOT pg_temp.emite(loja, dona, t1, 'owner', 'cancelar', pd) THEN RAISE EXCEPTION 'dona como owner'; END IF;
  IF pg_temp.emite(loja, dona, t1, 'reception', 'cancelar', pd) THEN RAISE EXCEPTION 'dona não é reception'; END IF;
  IF pg_temp.emite(loja, dona, t1, 'customer', 'cancelar', pd) THEN RAISE EXCEPTION 'dona não é cliente'; END IF;
  IF NOT pg_temp.emite(loja, rec, tr, 'reception', 'cancelar', pd) THEN RAISE EXCEPTION 'recepção como reception'; END IF;
  IF pg_temp.emite(loja, rec, tr, 'owner', 'cancelar', pd) THEN RAISE EXCEPTION 'recepção não é owner'; END IF;
  IF NOT pg_temp.emite(loja, cli, tc, 'customer', 'cancelar', pd) THEN RAISE EXCEPTION 'cliente como customer'; END IF;
  IF pg_temp.emite(loja, cli, tc, 'owner', 'cancelar', pd) THEN RAISE EXCEPTION 'cliente não é owner'; END IF;
  IF pg_temp.emite(loja, estranho, te, 'customer', 'cancelar', pd) THEN RAISE EXCEPTION 'estranho sem vínculo'; END IF;
  -- conversa de outra pessoa ou de outra loja
  IF pg_temp.emite(loja, dona, tr, 'owner', 'cancelar', pd) THEN RAISE EXCEPTION 'conversa alheia'; END IF;
  IF pg_temp.emite(loja, dona, tx, 'owner', 'cancelar', pd) THEN RAISE EXCEPTION 'conversa de outra loja'; END IF;
  -- ação, contexto e pedido inválidos
  IF pg_temp.emite(loja, dona, t1, 'owner', 'apagar', pd) THEN RAISE EXCEPTION 'ação inválida'; END IF;
  IF pg_temp.emite(loja, dona, t1, 'platform_admin', 'cancelar', pd) THEN RAISE EXCEPTION 'contexto inválido'; END IF;
  IF pg_temp.emite(loja, dona, t1, 'owner', 'cancelar', '[1]'::jsonb) THEN RAISE EXCEPTION 'pedido não objeto'; END IF;
  IF pg_temp.emite(loja, dona, t1, 'owner', 'cancelar', jsonb_build_object('x', repeat('a', 5000))) THEN
    RAISE EXCEPTION 'pedido grande demais';
  END IF;

  -- reaproveita o pendente equivalente; outro pedido/ação/conversa: novo
  SELECT * INTO e FROM public.brizu_sofia_emitir_confirmacao_acao(loja, dona, t1, 'owner', 'cancelar', pd);
  IF e.vence_em NOT BETWEEN now() + interval '9 minutes' AND now() + interval '11 minutes' THEN
    RAISE EXCEPTION 'prazo de 10 min: %', e.vence_em;
  END IF;
  SELECT nonce INTO n FROM public.brizu_sofia_emitir_confirmacao_acao(loja, dona, t1, 'owner', 'cancelar', pd);
  IF n <> e.nonce THEN RAISE EXCEPTION 'o mesmo pedido devia reaproveitar'; END IF;
  SELECT nonce INTO n FROM public.brizu_sofia_emitir_confirmacao_acao(loja, dona, t1, 'owner', 'remarcar', pd);
  IF n = e.nonce THEN RAISE EXCEPTION 'outra ação: outro nonce'; END IF;
  SELECT nonce INTO n FROM public.brizu_sofia_emitir_confirmacao_acao(loja, dona, t2, 'owner', 'cancelar', pd);
  IF n = e.nonce THEN RAISE EXCEPTION 'outra conversa: outro nonce'; END IF;
  SELECT nonce INTO n FROM public.brizu_sofia_emitir_confirmacao_acao(loja, dona, t1, 'owner', 'cancelar',
    jsonb_set(pd, '{reason}', '"outro"'));
  IF n = e.nonce THEN RAISE EXCEPTION 'outro pedido: outro nonce'; END IF;
  IF (SELECT count(*) FROM private.sofia_confirmacoes_acao
       WHERE thread_id = t1 AND pedido_hash = e.pedido_hash AND consumido_em IS NULL) <> 1 THEN
    RAISE EXCEPTION 'o mesmo pedido não pode ter dois nonces válidos';
  END IF;

  -- de outro usuário, loja ou conversa: não acha e NÃO consome
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_acao(e.nonce, loja, rec, t1);
  IF c.ok OR c.motivo <> 'nao_encontrada' THEN RAISE EXCEPTION 'outro usuário: %', row_to_json(c); END IF;
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_acao(e.nonce, outra, dona, t1);
  IF c.ok OR c.motivo <> 'nao_encontrada' THEN RAISE EXCEPTION 'outra loja: %', row_to_json(c); END IF;
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_acao(e.nonce, loja, dona, t2);
  IF c.ok OR c.motivo <> 'nao_encontrada' THEN RAISE EXCEPTION 'outra conversa: %', row_to_json(c); END IF;
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_acao(gen_random_uuid(), loja, dona, t1);
  IF c.ok OR c.motivo <> 'nao_encontrada' THEN RAISE EXCEPTION 'nonce inventado: %', row_to_json(c); END IF;
  IF (SELECT consumido_em FROM private.sofia_confirmacoes_acao WHERE nonce = e.nonce) IS NOT NULL THEN
    RAISE EXCEPTION 'tentativa recusada não pode consumir';
  END IF;

  -- o dono consome: devolve contexto, ação e pedido gravados, uma vez só
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_acao(e.nonce, loja, dona, t1);
  IF NOT c.ok OR c.contexto <> 'owner' OR c.acao <> 'cancelar' OR c.pedido <> pd THEN
    RAISE EXCEPTION 'consumo errado: %', row_to_json(c);
  END IF;
  -- logo depois, sem resultado: em andamento (não repete)
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_acao(e.nonce, loja, dona, t1);
  IF c.ok OR c.motivo <> 'em_andamento' OR c.pedido IS NOT NULL THEN RAISE EXCEPTION 'em andamento: %', row_to_json(c); END IF;
  -- sem resultado há mais de 2 min (o processo caiu): NUNCA executa de novo;
  -- o desfecho é desconhecido (a tela pede para conferir na Agenda)
  UPDATE private.sofia_confirmacoes_acao SET consumido_em = now() - interval '3 minutes' WHERE nonce = e.nonce;
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_acao(e.nonce, loja, dona, t1);
  IF c.ok OR c.motivo <> 'resultado_desconhecido' OR c.pedido IS NOT NULL THEN
    RAISE EXCEPTION 'sem desfecho, nunca executa de novo: %', row_to_json(c);
  END IF;
  IF (SELECT consumido_em FROM private.sofia_confirmacoes_acao WHERE nonce = e.nonce) > now() - interval '2 minutes' THEN
    RAISE EXCEPTION 'consultar não pode renovar o consumo';
  END IF;
  -- outro usuário não grava resultado; o dono grava uma vez
  IF public.brizu_sofia_registrar_resultado_acao(e.nonce, loja, rec, t1, '{"ok":true}') THEN
    RAISE EXCEPTION 'outro usuário não grava resultado';
  END IF;
  IF NOT public.brizu_sofia_registrar_resultado_acao(e.nonce, loja, dona, t1, '{"ok":true,"error":null}') THEN
    RAISE EXCEPTION 'o dono grava o resultado';
  END IF;
  IF public.brizu_sofia_registrar_resultado_acao(e.nonce, loja, dona, t1, '{"ok":false}') THEN
    RAISE EXCEPTION 'resultado só uma vez';
  END IF;
  -- com resultado: ja_usada + o resultado gravado (mesmo depois de 2 min)
  UPDATE private.sofia_confirmacoes_acao SET consumido_em = now() - interval '3 minutes' WHERE nonce = e.nonce;
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_acao(e.nonce, loja, dona, t1);
  IF c.ok OR c.motivo <> 'ja_usada' OR c.pedido IS NOT NULL
     OR c.resultado IS DISTINCT FROM '{"ok":true,"error":null}'::jsonb THEN
    RAISE EXCEPTION 'reuso: %', row_to_json(c);
  END IF;
  -- usado: o mesmo pedido de novo é outro nonce
  SELECT nonce INTO n FROM public.brizu_sofia_emitir_confirmacao_acao(loja, dona, t1, 'owner', 'cancelar', pd);
  IF n = e.nonce THEN RAISE EXCEPTION 'nonce usado não pode ser reaproveitado'; END IF;

  -- perto do vencimento: o antigo é cancelado antes do novo
  UPDATE private.sofia_confirmacoes_acao
     SET criado_em = now() - interval '10 minutes', vence_em = now() + interval '30 seconds'
   WHERE nonce = n;
  SELECT * INTO e FROM public.brizu_sofia_emitir_confirmacao_acao(loja, dona, t1, 'owner', 'cancelar', pd);
  IF e.nonce = n THEN RAISE EXCEPTION 'perto do fim devia emitir outro'; END IF;
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_acao(n, loja, dona, t1);
  IF c.ok OR c.motivo <> 'ja_usada' THEN RAISE EXCEPTION 'o antigo devia estar cancelado: %', row_to_json(c); END IF;

  -- vencido
  UPDATE private.sofia_confirmacoes_acao
     SET criado_em = now() - interval '20 minutes', vence_em = now() - interval '1 minute'
   WHERE nonce = e.nonce;
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_acao(e.nonce, loja, dona, t1);
  IF c.ok OR c.motivo <> 'vencida' THEN RAISE EXCEPTION 'vencido: %', row_to_json(c); END IF;

  -- pedido trocado no banco depois da prévia
  SELECT * INTO e FROM public.brizu_sofia_emitir_confirmacao_acao(loja, dona, t2, 'owner', 'remarcar', pd);
  UPDATE private.sofia_confirmacoes_acao SET pedido = jsonb_set(sofia_confirmacoes_acao.pedido, '{reason}', '"trocado"') WHERE nonce = e.nonce;
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_acao(e.nonce, loja, dona, t2);
  IF c.ok OR c.motivo <> 'pedido_alterado' THEN RAISE EXCEPTION 'pedido trocado: %', row_to_json(c); END IF;
  UPDATE private.sofia_confirmacoes_acao SET pedido = sofia_confirmacoes_acao.pedido - 'reason', acao = 'cancelar' WHERE nonce = e.nonce;
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_acao(e.nonce, loja, dona, t2);
  IF c.ok OR c.motivo <> 'pedido_alterado' THEN RAISE EXCEPTION 'ação trocada: %', row_to_json(c); END IF;

  -- a recepção emite e perde o papel antes do clique
  SELECT * INTO e FROM public.brizu_sofia_emitir_confirmacao_acao(loja, rec, tr, 'reception', 'remarcar', pd);
  DELETE FROM public.shop_members WHERE shop_id = loja AND user_id = rec;
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_acao(e.nonce, loja, rec, tr);
  IF c.ok OR c.motivo <> 'sem_permissao' THEN RAISE EXCEPTION 'papel perdido: %', row_to_json(c); END IF;

  -- o cliente emite e deixa de ser cliente da loja pela conta
  SELECT * INTO e FROM public.brizu_sofia_emitir_confirmacao_acao(loja, cli, tc, 'customer', 'remarcar', pd);
  UPDATE public.clients SET auth_user_id = NULL WHERE id = '00000000-0000-4000-8000-00000000f9a0';
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_acao(e.nonce, loja, cli, tc);
  IF c.ok OR c.motivo <> 'sem_permissao' THEN RAISE EXCEPTION 'cliente desvinculado: %', row_to_json(c); END IF;

  -- cancelar queima o nonce; outro usuário não cancela; depois não executa
  SELECT * INTO e FROM public.brizu_sofia_emitir_confirmacao_acao(loja, dona, t2, 'owner', 'agendar', pd);
  IF public.brizu_sofia_cancelar_confirmacao_acao(e.nonce, loja, rec, t2) THEN RAISE EXCEPTION 'outro usuário não cancela'; END IF;
  IF NOT public.brizu_sofia_cancelar_confirmacao_acao(e.nonce, loja, dona, t2) THEN RAISE EXCEPTION 'o dono cancela'; END IF;
  IF public.brizu_sofia_cancelar_confirmacao_acao(e.nonce, loja, dona, t2) THEN RAISE EXCEPTION 'cancelar de novo: false'; END IF;
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_acao(e.nonce, loja, dona, t2);
  IF c.ok OR c.motivo <> 'ja_usada' THEN RAISE EXCEPTION 'cancelado e depois confirmado: %', row_to_json(c); END IF;
  -- cancelado nunca é executado nem recebe resultado
  UPDATE private.sofia_confirmacoes_acao SET consumido_em = now() - interval '3 minutes' WHERE nonce = e.nonce;
  SELECT * INTO c FROM public.brizu_sofia_consumir_confirmacao_acao(e.nonce, loja, dona, t2);
  IF c.ok OR c.motivo <> 'ja_usada' THEN RAISE EXCEPTION 'cancelado não executa: %', row_to_json(c); END IF;
  IF public.brizu_sofia_registrar_resultado_acao(e.nonce, loja, dona, t2, '{"ok":true}') THEN
    RAISE EXCEPTION 'cancelado não recebe resultado';
  END IF;
END $$;

ROLLBACK;
