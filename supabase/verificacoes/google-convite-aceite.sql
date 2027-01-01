-- Verificação do convite do Google (uso único):
--  * o clique só abre a tentativa; o convite é gasto quando a conexão grava;
--  * cancelar / falhar no meio: o mesmo link continua valendo;
--  * dois cliques: vale o último; só uma conexão grava e o convite é gasto;
--  * convite revogado no meio: o retorno não grava;
--  * vencido ou de outro profissional: recusado.
-- Termina com ERRO se algo falhar. Roda em transação e desfaz tudo.
BEGIN;
-- SÓ NO BANCO LOCAL: este roteiro grava dados de teste (desfeitos no fim) e
-- pode criar gatilhos temporários; nunca rode em produção. O banco local é
-- marcado só no PC com: CREATE TABLE private.ambiente_local ();
DO $guarda$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL THEN
    RAISE EXCEPTION 'verificacao so roda no banco local (sem private.ambiente_local); nunca em producao';
  END IF;
END $guarda$;
DO $t$
DECLARE v_shop uuid; v_prof uuid; r uuid; g text; v_st text;
BEGIN
  SELECT s.id, p.id INTO v_shop, v_prof FROM public.shops s JOIN public.professionals p ON p.shop_id=s.id AND p.user_id=s.owner_id LIMIT 1;
  DELETE FROM public.google_oauth_tentativas WHERE professional_id=v_prof;
  INSERT INTO public.google_connect_invites(shop_id,professional_id,token_hash,status,expires_at)
    VALUES (v_shop,v_prof,'hash-teste-1','PENDING',now()+interval '1 day');

  -- clique 1 e a pessoa cancela no Google (nenhum retorno grava): link vale
  r := public.brizu_aceitar_convite_google('hash-teste-1', v_prof, 'nonce-1');
  SELECT status INTO v_st FROM public.google_connect_invites WHERE token_hash='hash-teste-1';
  IF r IS DISTINCT FROM v_prof OR v_st <> 'PENDING' THEN
    RAISE EXCEPTION 'FALHOU: clique gastou o convite antes da conexao (% / %)', r, v_st;
  END IF;
  -- clique 2 (de novo, mesmo link) e clique 3 quase junto: vale o último
  r := public.brizu_aceitar_convite_google('hash-teste-1', v_prof, 'nonce-2');
  r := public.brizu_aceitar_convite_google('hash-teste-1', v_prof, 'nonce-3');
  IF r IS DISTINCT FROM v_prof THEN RAISE EXCEPTION 'FALHOU: reabrir o link devolveu %', r; END IF;
  g := public.brizu_gravar_conexao_google(v_prof,'nonce-2','acc','ref-2',now()+interval '1 hour','openid','a@gmail.com');
  IF g <> 'obsoleta' THEN RAISE EXCEPTION 'FALHOU: clique antigo gravou (%)', g; END IF;
  g := public.brizu_gravar_conexao_google(v_prof,'nonce-3','acc','ref-3',now()+interval '1 hour','openid','a@gmail.com');
  SELECT status INTO v_st FROM public.google_connect_invites WHERE token_hash='hash-teste-1';
  IF g <> 'ok' OR v_st <> 'USED' THEN
    RAISE EXCEPTION 'FALHOU: ultimo clique devolveu % e o convite ficou %', g, v_st;
  END IF;
  -- depois de conectado, o link não abre de novo
  r := public.brizu_aceitar_convite_google('hash-teste-1', v_prof, 'nonce-4');
  IF r IS NOT NULL THEN RAISE EXCEPTION 'FALHOU: convite usado reabriu'; END IF;
  RAISE NOTICE 'cancelar mantem o link; ultimo clique conecta; so entao o convite e gasto';

  -- Google sem refresh token novo e outra conta: recusa e o convite CONTINUA
  -- valendo (o mesmo link abre de novo)
  INSERT INTO public.google_connect_invites(shop_id,professional_id,token_hash,status,expires_at)
    VALUES (v_shop,v_prof,'hash-teste-5','PENDING',now()+interval '1 day');
  r := public.brizu_aceitar_convite_google('hash-teste-5', v_prof, 'nonce-s');
  g := public.brizu_gravar_conexao_google(v_prof,'nonce-s','acc',NULL,now()+interval '1 hour','openid','outra@gmail.com');
  SELECT status INTO v_st FROM public.google_connect_invites WHERE token_hash='hash-teste-5';
  IF g <> 'sem_refresh_token' OR v_st <> 'PENDING' THEN
    RAISE EXCEPTION 'FALHOU: sem refresh token devolveu % e o convite ficou %', g, v_st;
  END IF;
  r := public.brizu_aceitar_convite_google('hash-teste-5', v_prof, 'nonce-s2');
  IF r IS DISTINCT FROM v_prof THEN RAISE EXCEPTION 'FALHOU: link nao reabriu depois da recusa'; END IF;
  RAISE NOTICE 'sem refresh token: recusado e o link continua valendo';

  -- venceu entre o clique e o retorno: não grava e o convite fica EXPIRED
  INSERT INTO public.google_connect_invites(shop_id,professional_id,token_hash,status,expires_at)
    VALUES (v_shop,v_prof,'hash-teste-6','PENDING',now()+interval '1 day');
  r := public.brizu_aceitar_convite_google('hash-teste-6', v_prof, 'nonce-v');
  UPDATE public.google_connect_invites SET expires_at = now() - interval '1 second' WHERE token_hash='hash-teste-6';
  g := public.brizu_gravar_conexao_google(v_prof,'nonce-v','acc','ref-v',now()+interval '1 hour','openid','a@gmail.com');
  SELECT status INTO v_st FROM public.google_connect_invites WHERE token_hash='hash-teste-6';
  IF g <> 'obsoleta' OR v_st <> 'EXPIRED' THEN
    RAISE EXCEPTION 'FALHOU: vencido no meio devolveu % e ficou %', g, v_st;
  END IF;
  RAISE NOTICE 'vencido entre o clique e o retorno: nao grava';

  -- revogado entre o clique e o retorno: não grava
  INSERT INTO public.google_connect_invites(shop_id,professional_id,token_hash,status,expires_at)
    VALUES (v_shop,v_prof,'hash-teste-4','PENDING',now()+interval '1 day');
  r := public.brizu_aceitar_convite_google('hash-teste-4', v_prof, 'nonce-r');
  UPDATE public.google_connect_invites SET status='REVOKED' WHERE token_hash='hash-teste-4';
  g := public.brizu_gravar_conexao_google(v_prof,'nonce-r','acc','ref-r',now()+interval '1 hour','openid','a@gmail.com');
  IF g <> 'obsoleta' THEN RAISE EXCEPTION 'FALHOU: convite revogado gravou (%)', g; END IF;

  -- vencido e de outro profissional: recusados, convite intacto
  INSERT INTO public.google_connect_invites(shop_id,professional_id,token_hash,status,expires_at)
    VALUES (v_shop,v_prof,'hash-teste-2','PENDING',now()-interval '1 minute');
  r := public.brizu_aceitar_convite_google('hash-teste-2', v_prof, 'nonce-x');
  SELECT status INTO v_st FROM public.google_connect_invites WHERE token_hash='hash-teste-2';
  IF r IS NOT NULL OR v_st <> 'EXPIRED' THEN RAISE EXCEPTION 'FALHOU: vencido devolveu % (%)', r, v_st; END IF;
  INSERT INTO public.google_connect_invites(shop_id,professional_id,token_hash,status,expires_at)
    VALUES (v_shop,v_prof,'hash-teste-3','PENDING',now()+interval '1 day');
  r := public.brizu_aceitar_convite_google('hash-teste-3', gen_random_uuid(), 'nonce-y');
  SELECT status INTO v_st FROM public.google_connect_invites WHERE token_hash='hash-teste-3';
  IF r IS NOT NULL OR v_st <> 'PENDING' THEN RAISE EXCEPTION 'FALHOU: outro profissional devolveu % (%)', r, v_st; END IF;

  -- conectar pelo painel (sem convite) não gasta convite nenhum
  PERFORM public.brizu_registrar_tentativa_google(v_prof, 'nonce-painel');
  g := public.brizu_gravar_conexao_google(v_prof,'nonce-painel','acc','ref-p',now()+interval '1 hour','openid','a@gmail.com');
  SELECT status INTO v_st FROM public.google_connect_invites WHERE token_hash='hash-teste-3';
  IF g <> 'ok' OR v_st <> 'PENDING' THEN RAISE EXCEPTION 'FALHOU: painel % / convite %', g, v_st; END IF;
  RAISE NOTICE 'revogado, vencido, outro profissional e conexao pelo painel: OK';
END $t$;
ROLLBACK;
