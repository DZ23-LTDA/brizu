-- R64-C (A): o profissional deixa de ler as conversas do WhatsApp e platform_notifications fica fechada à escrita do navegador.
--
-- FALHA 1: whatsapp_conversations e whatsapp_messages eram lidas por QUALQUER membro da loja (is_shop_member), inclusive o
-- profissional, que via nome, telefone e o texto de todas as conversas pela API e pelo realtime.
-- CORREÇÃO: a leitura passa a ser só da equipe de atendimento (is_shop_staff: dona, admin, gerente e recepção). Nenhuma tela do
-- profissional as usa: todas as leituras pela sessão estão nas telas de /admin (atendimento, central humana do cabeçalho, sino,
-- busca), que a matriz de papéis do app já nega ao profissional. A escrita continua só por funções do banco e pelo servidor.
--
-- FALHA 2: platform_notifications (o texto traz telefone, nome e prévia de mensagem) era lida e ALTERADA por qualquer membro da
-- loja, em qualquer coluna.
-- CORREÇÃO: saem as duas políticas de membro; o navegador não escreve mais (REVOKE INSERT, UPDATE e DELETE de authenticated, nada
-- para anon e PUBLIC); só o super_admin (com segundo fator, pela has_role) lê; a tela da plataforma "resolver" passa a gravar pelo
-- servidor (commit de aplicativo anterior). Nenhuma tela de loja lê esta tabela.
--
-- CONFERIDO: whatsapp_campaign_recipients (telefone de cliente) já não é legível pelo profissional: desde a 001890 a leitura é
-- só da gestão (is_shop_manager). Nada muda aqui; a matriz passa a provar.
-- MÍDIA (bucket whatsapp-media, áudio e foto do cliente): bucket privado sem NENHUMA política em storage.objects e sem
-- função que assine endereço para o navegador (só o servidor assina, para o provedor); o profissional já não lê. A matriz passa
-- a provar isso.
--
-- O realtime aplica estas mesmas políticas. Desfazer: docs/deploy/rollback/20261124003360-desfaz-conversas-so-da-equipe.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

DROP POLICY "whatsapp conversations members read" ON public.whatsapp_conversations;
CREATE POLICY "whatsapp conversations staff read" ON public.whatsapp_conversations
  FOR SELECT TO authenticated
  USING (public.is_shop_staff(shop_id, (SELECT auth.uid())));

DROP POLICY "whatsapp messages members read" ON public.whatsapp_messages;
CREATE POLICY "whatsapp messages staff read" ON public.whatsapp_messages
  FOR SELECT TO authenticated
  USING (public.is_shop_staff(shop_id, (SELECT auth.uid())));

DROP POLICY "shop members read source platform notifications" ON public.platform_notifications;
DROP POLICY "shop members update source platform notifications" ON public.platform_notifications;
DROP POLICY "super_admin manage platform notifications" ON public.platform_notifications;
CREATE POLICY "super_admin read platform notifications" ON public.platform_notifications
  FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'super_admin'::public.app_role));

REVOKE ALL ON TABLE public.platform_notifications FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.platform_notifications TO authenticated;

DO $prova$
DECLARE
  _t text;
  _pol record;
  _n integer;
BEGIN
  -- conversas: uma política cada, só de leitura, pela equipe de atendimento (nunca is_shop_member, nunca aberta)
  FOREACH _t IN ARRAY ARRAY['whatsapp_conversations', 'whatsapp_messages'] LOOP
    SELECT count(*) INTO _n FROM pg_policies WHERE schemaname = 'public' AND tablename = _t;
    IF _n <> 1 THEN
      RAISE EXCEPTION 'public.%: esperada 1 política, achadas %', _t, _n;
    END IF;
    SELECT * INTO _pol FROM pg_policies WHERE schemaname = 'public' AND tablename = _t;
    IF _pol.cmd <> 'SELECT' OR _pol.roles <> ARRAY['authenticated']::name[] OR coalesce(_pol.qual, '') !~* 'is_shop_staff'
       OR _pol.qual ~* 'is_shop_member|\m(or|true)\M' THEN
      RAISE EXCEPTION 'public.%: política inesperada (% / % / % / %)', _t, _pol.policyname, _pol.cmd, _pol.roles, _pol.qual;
    END IF;
    IF has_any_column_privilege('authenticated', 'public.' || _t, 'INSERT, UPDATE, REFERENCES')
       OR has_table_privilege('authenticated', 'public.' || _t, 'DELETE, TRUNCATE, TRIGGER')
       OR has_any_column_privilege('anon', 'public.' || _t, 'SELECT, INSERT, UPDATE, REFERENCES')
       OR has_table_privilege('anon', 'public.' || _t, 'DELETE, TRUNCATE, TRIGGER') THEN
      RAISE EXCEPTION 'public.%: privilégio de navegador além da leitura', _t;
    END IF;
    IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = to_regclass('public.' || _t)) THEN
      RAISE EXCEPTION 'public.%: RLS desligada', _t;
    END IF;
  END LOOP;

  -- mídia: nenhuma política de storage cita o bucket de mídia do WhatsApp
  IF EXISTS (SELECT 1 FROM pg_policy pl JOIN pg_class c ON c.oid = pl.polrelid JOIN pg_namespace ns ON ns.oid = c.relnamespace
              WHERE ns.nspname = 'storage' AND c.relname = 'objects'
                AND (coalesce(pg_get_expr(pl.polqual, pl.polrelid), '') LIKE '%whatsapp-media%'
                  OR coalesce(pg_get_expr(pl.polwithcheck, pl.polrelid), '') LIKE '%whatsapp-media%')) THEN
    RAISE EXCEPTION 'há política de storage que cita o bucket whatsapp-media; revise';
  END IF;

  -- e o bucket é privado: público, o arquivo abriria pelo endereço, sem passar por política
  IF NOT EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'whatsapp-media' AND NOT public) THEN
    RAISE EXCEPTION 'o bucket whatsapp-media precisa existir e ser privado';
  END IF;

  -- avisos da plataforma: só SELECT para authenticated, uma política (super_admin, só leitura), nada para anon/PUBLIC
  SELECT count(*) INTO _n FROM pg_policies WHERE schemaname = 'public' AND tablename = 'platform_notifications';
  IF _n <> 1 THEN
    RAISE EXCEPTION 'platform_notifications: esperada 1 política, achadas %', _n;
  END IF;
  SELECT * INTO _pol FROM pg_policies WHERE schemaname = 'public' AND tablename = 'platform_notifications';
  IF _pol.cmd <> 'SELECT' OR coalesce(_pol.qual, '') !~* 'super_admin' OR _pol.qual ~* 'is_shop|\m(or|true)\M' THEN
    RAISE EXCEPTION 'platform_notifications: política inesperada (% / % / %)', _pol.policyname, _pol.cmd, _pol.qual;
  END IF;
  IF NOT (SELECT c.relrowsecurity FROM pg_class c WHERE c.oid = 'public.platform_notifications'::regclass) THEN
    RAISE EXCEPTION 'platform_notifications: RLS desligada';
  END IF;
  IF has_any_column_privilege('authenticated', 'public.platform_notifications', 'INSERT, UPDATE, REFERENCES')
     OR has_table_privilege('authenticated', 'public.platform_notifications', 'DELETE, TRUNCATE, TRIGGER')
     OR has_any_column_privilege('anon', 'public.platform_notifications', 'SELECT, INSERT, UPDATE, REFERENCES')
     OR has_table_privilege('anon', 'public.platform_notifications', 'DELETE, TRUNCATE, TRIGGER') THEN
    RAISE EXCEPTION 'platform_notifications: o navegador ainda escreve (ou anon lê)';
  END IF;
  IF NOT (has_table_privilege('service_role', 'public.platform_notifications', 'SELECT')
          AND has_table_privilege('service_role', 'public.platform_notifications', 'INSERT')
          AND has_table_privilege('service_role', 'public.platform_notifications', 'UPDATE')
          AND has_table_privilege('service_role', 'public.platform_notifications', 'DELETE')) THEN
    RAISE EXCEPTION 'platform_notifications: o service_role perdeu acesso';
  END IF;
END $prova$;

COMMIT;
