-- Verificação do registro de envios ao Google:
--  * envio registra só com CONNECTED + mesma chave;
--  * depois de DISCONNECTING, nenhum envio novo registra;
--  * a contagem vê o envio em andamento até ele terminar.
-- Termina com ERRO se falhar. Desfaz tudo.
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
DECLARE v_prof uuid; e1 uuid; e2 uuid; n int;
BEGIN
  SELECT p.id INTO v_prof FROM public.shops s JOIN public.professionals p ON p.shop_id=s.id AND p.user_id=s.owner_id LIMIT 1;
  DELETE FROM public.professional_calendar_tokens WHERE professional_id=v_prof;
  DELETE FROM public.google_envios_em_voo WHERE professional_id=v_prof;
  INSERT INTO public.professional_calendar_tokens(professional_id,provider,state,refresh_token_enc,email)
    VALUES (v_prof,'google','CONNECTED','chave-1','a@gmail.com');

  IF public.brizu_iniciar_envio_google(v_prof, 'outra-chave') IS NOT NULL THEN
    RAISE EXCEPTION 'FALHOU: registrou envio com outra chave';
  END IF;
  e1 := public.brizu_iniciar_envio_google(v_prof, 'chave-1');
  IF e1 IS NULL THEN RAISE EXCEPTION 'FALHOU: nao registrou envio da conexao certa'; END IF;

  PERFORM public.brizu_marcar_desconectando_google(v_prof, 'chave-1');
  e2 := public.brizu_iniciar_envio_google(v_prof, 'chave-1');
  IF e2 IS NOT NULL THEN RAISE EXCEPTION 'FALHOU: registrou envio depois de DISCONNECTING'; END IF;

  n := public.brizu_envios_google_em_voo(v_prof);
  IF n <> 1 THEN RAISE EXCEPTION 'FALHOU: em voo deveria ser 1, veio %', n; END IF;
  PERFORM public.brizu_terminar_envio_google(e1);
  n := public.brizu_envios_google_em_voo(v_prof);
  IF n <> 0 THEN RAISE EXCEPTION 'FALHOU: em voo deveria ser 0, veio %', n; END IF;

  -- envio de processo que caiu (mais de 600 s) não prende a desconexão
  INSERT INTO public.google_envios_em_voo(professional_id, iniciado_em) VALUES (v_prof, now() - interval '15 minutes');
  n := public.brizu_envios_google_em_voo(v_prof);
  IF n <> 0 THEN RAISE EXCEPTION 'FALHOU: envio velho prendeu a desconexao (%)', n; END IF;
  RAISE NOTICE 'envios em voo: registra so conectado; nada novo apos DISCONNECTING; contagem certa';
END $t$;
ROLLBACK;
