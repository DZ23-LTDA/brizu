-- Verificação: só a ÚLTIMA tentativa de conectar o Google grava; retorno
-- antigo (fora de ordem) não sobrescreve a conexão nova; sem refresh token só
-- a mesma conta reaproveita o anterior. Roda em transação e desfaz tudo.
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
DECLARE v_prof uuid; r text; v_email text; v_ref text;
BEGIN
  SELECT p.id INTO v_prof FROM public.shops s JOIN public.professionals p ON p.shop_id=s.id AND p.user_id=s.owner_id LIMIT 1;
  DELETE FROM public.professional_calendar_tokens WHERE professional_id=v_prof;
  DELETE FROM public.google_oauth_tentativas WHERE professional_id=v_prof;

  -- aba 1 inicia (conta A), aba 2 inicia depois (conta B)
  PERFORM public.brizu_registrar_tentativa_google(v_prof, 'nonce-A');
  PERFORM public.brizu_registrar_tentativa_google(v_prof, 'nonce-B');
  -- B termina primeiro
  r := public.brizu_gravar_conexao_google(v_prof,'nonce-B','acc-B','ref-B',now()+interval '1 hour','openid','b@gmail.com');
  IF r <> 'ok' THEN RAISE EXCEPTION 'FALHOU: ultima tentativa devolveu %', r; END IF;
  -- A (antiga) termina depois: recusada, B continua
  r := public.brizu_gravar_conexao_google(v_prof,'nonce-A','acc-A','ref-A',now()+interval '1 hour','openid','a@gmail.com');
  SELECT email, refresh_token_enc INTO v_email, v_ref FROM public.professional_calendar_tokens WHERE professional_id=v_prof;
  IF r <> 'obsoleta' OR v_email <> 'b@gmail.com' OR v_ref <> 'ref-B' THEN
    RAISE EXCEPTION 'FALHOU: retorno antigo devolveu % e a conexao ficou % / %', r, v_email, v_ref;
  END IF;
  RAISE NOTICE 'fora de ordem: antiga %, conexao continua %', r, v_email;

  -- o mesmo retorno não grava duas vezes
  r := public.brizu_gravar_conexao_google(v_prof,'nonce-B','acc-B2','ref-B2',now()+interval '1 hour','openid','b@gmail.com');
  IF r <> 'obsoleta' THEN RAISE EXCEPTION 'FALHOU: reuso da tentativa devolveu %', r; END IF;

  -- sem refresh token, outra conta: recusa e não muda nada
  PERFORM public.brizu_registrar_tentativa_google(v_prof, 'nonce-C');
  r := public.brizu_gravar_conexao_google(v_prof,'nonce-C','acc-C',NULL,now()+interval '1 hour','openid','c@gmail.com');
  SELECT email, refresh_token_enc INTO v_email, v_ref FROM public.professional_calendar_tokens WHERE professional_id=v_prof;
  IF r <> 'sem_refresh_token' OR v_email <> 'b@gmail.com' OR v_ref <> 'ref-B' THEN
    RAISE EXCEPTION 'FALHOU: outra conta sem refresh devolveu % e ficou % / %', r, v_email, v_ref;
  END IF;

  -- sem refresh token, mesma conta: reaproveita o anterior
  PERFORM public.brizu_registrar_tentativa_google(v_prof, 'nonce-D');
  r := public.brizu_gravar_conexao_google(v_prof,'nonce-D','acc-D',NULL,now()+interval '1 hour','openid',' B@Gmail.com ');
  SELECT refresh_token_enc INTO v_ref FROM public.professional_calendar_tokens WHERE professional_id=v_prof;
  IF r <> 'ok' OR v_ref <> 'ref-B' THEN
    RAISE EXCEPTION 'FALHOU: mesma conta sem refresh devolveu % e ficou %', r, v_ref;
  END IF;

  -- tentativa vencida (mais de 1 hora) não grava
  PERFORM public.brizu_registrar_tentativa_google(v_prof, 'nonce-E');
  UPDATE public.google_oauth_tentativas SET criada_em = now() - interval '2 hours' WHERE professional_id=v_prof;
  r := public.brizu_gravar_conexao_google(v_prof,'nonce-E','acc-E','ref-E',now()+interval '1 hour','openid','b@gmail.com');
  IF r <> 'obsoleta' THEN RAISE EXCEPTION 'FALHOU: tentativa vencida devolveu %', r; END IF;
  RAISE NOTICE 'reuso, outra conta sem refresh, mesma conta e tentativa vencida: OK';

  -- conexão nova gravada: períodos do Google (conta anterior) saem; outras origens ficam
  INSERT INTO public.calendar_busy_blocks(professional_id,start_time,end_time,source) VALUES
    (v_prof, now(), now()+interval '1 hour', 'GOOGLE'),
    (v_prof, now(), now()+interval '2 hours', 'google_sync'),
    (v_prof, now(), now()+interval '3 hours', 'OUTRA');
  PERFORM public.brizu_registrar_tentativa_google(v_prof, 'nonce-F');
  r := public.brizu_gravar_conexao_google(v_prof,'nonce-F','acc-F','ref-F',now()+interval '1 hour','openid','c@gmail.com');
  IF r <> 'ok'
     OR EXISTS (SELECT 1 FROM public.calendar_busy_blocks WHERE professional_id=v_prof AND source IN ('GOOGLE','google_sync'))
     OR NOT EXISTS (SELECT 1 FROM public.calendar_busy_blocks WHERE professional_id=v_prof AND source='OUTRA') THEN
    RAISE EXCEPTION 'FALHOU: conexao nova nao limpou os periodos do Google da conta anterior';
  END IF;
  RAISE NOTICE 'conexao nova: periodos do Google da conta anterior limpos, outras origens mantidas';

  -- reconectar a MESMA conta (c@gmail.com): os períodos atuais ficam
  INSERT INTO public.calendar_busy_blocks(professional_id,start_time,end_time,source)
    VALUES (v_prof, now(), now()+interval '4 hours', 'google_sync');
  PERFORM public.brizu_registrar_tentativa_google(v_prof, 'nonce-G');
  r := public.brizu_gravar_conexao_google(v_prof,'nonce-G','acc-G','ref-G',now()+interval '1 hour','openid','C@Gmail.com');
  IF r <> 'ok' OR NOT EXISTS (SELECT 1 FROM public.calendar_busy_blocks WHERE professional_id=v_prof AND source='google_sync') THEN
    RAISE EXCEPTION 'FALHOU: reconectar a mesma conta apagou os periodos atuais';
  END IF;
  RAISE NOTICE 'mesma conta reconectada: periodos atuais mantidos';

  -- retorno sem e-mail: recusado, a conexão atual (e o e-mail dela) fica intacta
  PERFORM public.brizu_registrar_tentativa_google(v_prof, 'nonce-H');
  r := public.brizu_gravar_conexao_google(v_prof,'nonce-H','acc-H','ref-H',now()+interval '1 hour','openid',NULL);
  SELECT email INTO v_email FROM public.professional_calendar_tokens WHERE professional_id=v_prof;
  IF r <> 'sem_email' OR v_email IS NULL THEN
    RAISE EXCEPTION 'FALHOU: retorno sem e-mail devolveu % e o e-mail ficou %', r, v_email;
  END IF;
  RAISE NOTICE 'retorno sem e-mail: recusado, conexao atual intacta';
END $t$;
ROLLBACK;
