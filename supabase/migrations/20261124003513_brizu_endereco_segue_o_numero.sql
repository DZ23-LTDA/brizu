-- Brizu 3513 (R64, item 1.251): o número que saiu da conta não abre mais a conta.
--
-- A conta só de WhatsApp tem um endereço interno com o número (wa_<número>@dz23.local), e a entrada pelo WhatsApp a acha por ele. A troca
-- de telefone mudava o telefone e deixava o endereço: quem recebia o número antigo entrava na conta, e a entrada ainda devolvia o telefone
-- da conta para o número antigo. Agora, em qualquer porta (Perfil, Auth com chave de serviço, SQL):
--   1. o endereço passa a ser o do número novo, na mesma gravação. O antigo fica livre e abre uma conta nova;
--   2. saem as sessões e os aparelhos que só provaram o número antigo, e o link de entrada ainda não usado. Aparelho provado continua;
--   3. entrada e troca no mesmo instante: a entrada confere de novo depois de prender a conta;
--   4. número novo que já é de outra conta: a troca não acontece. A tela pergunta antes de pedir o SMS, e responde como já respondia.
-- Conta com e-mail de verdade: o e-mail não muda, e a entrada pelo WhatsApp passa a valer no número novo.
-- Conta que já tinha trocado de número é consertada aqui. Depois da 20261124003497.
BEGIN;
SET LOCAL lock_timeout = '10s';

-- BEFORE, e não um segundo UPDATE: a guarda das credenciais (20261124003445) recusa o e-mail desta conta mudado por fora
CREATE FUNCTION private.brizu_endereco_segue_o_numero()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_fone constant text := pg_catalog.regexp_replace(coalesce(NEW.phone, ''), '[^0-9]', '', 'g');
  v_novo constant text := 'wa_' || v_fone || '@dz23.local';
  v_antigo constant text := pg_catalog.regexp_replace(coalesce(OLD.phone, ''), '[^0-9]', '', 'g');
  v_do_whatsapp constant boolean := NEW.email ~ '^wa_[0-9]+@dz23\.local$';
  v_ocupado boolean;
BEGIN
  IF v_fone <> '' AND NEW.phone_confirmed_at IS NOT NULL AND NEW.email IS DISTINCT FROM v_novo THEN
    -- lido sem esperar ninguém: duas pessoas trocando os números entre si não se prendem uma à outra
    v_ocupado := EXISTS (SELECT 1 FROM auth.users o WHERE o.id <> NEW.id AND (o.email = v_novo OR o.phone = v_fone));
    -- vale também para a conta com e-mail de verdade: o WhatsApp do número novo continuaria abrindo a outra
    IF v_ocupado AND (v_antigo <> v_fone OR (v_do_whatsapp AND OLD.phone_confirmed_at IS NULL)) THEN
      RAISE EXCEPTION USING ERRCODE = 'insufficient_privilege', MESSAGE = 'numero_indisponivel';
    END IF;
  END IF;
  IF v_do_whatsapp AND v_fone <> '' AND NEW.phone_confirmed_at IS NOT NULL AND NEW.email <> v_novo THEN
    -- só o conserto desta migração chega aqui com o número ocupado: a troca já aconteceu, e as duas contas continuam separadas
    NEW.email := CASE WHEN v_ocupado THEN 'wa_guardada_' || NEW.id || '@dz23.local' ELSE v_novo END;
  END IF;
  IF v_fone <> '' AND v_antigo NOT IN ('', v_fone)
     AND (OLD.email ~* '^wa_.*@dz23\.local$' OR EXISTS (SELECT 1 FROM private.brizu_contas_por_aparelho c WHERE c.user_id = NEW.id)) THEN
    NEW.recovery_token := '';
  END IF;
  RETURN NEW;
END;
$$;
COMMENT ON FUNCTION private.brizu_endereco_segue_o_numero() IS
  'Brizu 3513: o endereço interno da conta só de WhatsApp é sempre o do telefone dela.';
REVOKE ALL ON FUNCTION private.brizu_endereco_segue_o_numero() FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.brizu_troca_solta_o_numero_antigo()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_antigo constant text := pg_catalog.regexp_replace(coalesce(OLD.phone, ''), '[^0-9]', '', 'g');
  v_novo constant text := pg_catalog.regexp_replace(coalesce(NEW.phone, ''), '[^0-9]', '', 'g');
  v_sessoes uuid[];
BEGIN
  -- o Auth procura o e-mail também na identidade: com o antigo ali, a conta nova daquele número não nasceria
  IF NEW.email IS DISTINCT FROM OLD.email AND OLD.email ~ '^wa_[0-9]+@dz23\.local$' AND NEW.email ~ '^wa_' THEN
    UPDATE auth.identities i
       SET identity_data = pg_catalog.jsonb_set(i.identity_data, '{email}', pg_catalog.to_jsonb(NEW.email::text))
     WHERE i.user_id = NEW.id AND i.identity_data ->> 'email' = OLD.email;
  END IF;

  -- número que só sai ("não fui eu", "este e-mail não é meu") tem a sua regra na 20261124003447, e quem respondeu continua dentro
  IF v_novo = '' OR v_antigo IN ('', v_novo)
     OR NOT (private.brizu_conta_so_de_whatsapp(NEW.id) OR EXISTS (SELECT 1 FROM private.brizu_contas_por_aparelho c WHERE c.user_id = NEW.id)) THEN
    RETURN NULL;
  END IF;
  -- a troca regrava a prova do telefone como se a conta não fosse do WhatsApp: com e-mail de verdade, ela não abriria pelo número novo
  UPDATE private.brizu_cadastro_prova_canal p SET origem = 'whatsapp'
   WHERE p.user_id = NEW.id AND p.canal = 'phone' AND p.valor = private.brizu_cadastro_fone_da_conta(NEW.phone);
  -- lido antes de apagar os aparelhos: é por eles que a sessão se prova
  SELECT coalesce(pg_catalog.array_agg(s.id), '{}') INTO v_sessoes
    FROM auth.sessions s
   WHERE s.user_id = NEW.id AND private.brizu_sessao_da_conta_ve_desde(NEW.id, s.id::text) <> '-infinity';
  DELETE FROM auth.refresh_tokens t WHERE t.session_id = ANY (v_sessoes);
  DELETE FROM auth.sessions s WHERE s.id = ANY (v_sessoes);
  DELETE FROM private.brizu_pedidos_do_numero p
   WHERE p.user_id = NEW.id
     AND NOT EXISTS (SELECT 1 FROM private.brizu_aparelhos a
                      WHERE a.user_id = NEW.id AND a.segredo_hash = p.aparelho_hash AND a.provado_em IS NOT NULL);
  DELETE FROM private.brizu_aparelhos a WHERE a.user_id = NEW.id AND a.provado_em IS NULL;
  -- entradas começadas com o número antigo e ainda não terminadas
  DELETE FROM auth.one_time_tokens o WHERE o.user_id = NEW.id AND o.token_type = 'recovery_token';
  DELETE FROM private.brizu_entradas_a_confirmar WHERE user_id = NEW.id;
  DELETE FROM private.brizu_email_a_confirmar WHERE user_id = NEW.id;
  INSERT INTO public.platform_audit_log (action, target_user_id, metadata)
  VALUES ('conta.telefone_trocado', NEW.id, pg_catalog.jsonb_build_object('sessoes_encerradas', pg_catalog.cardinality(v_sessoes)));
  RETURN NULL;
END;
$$;
COMMENT ON FUNCTION private.brizu_troca_solta_o_numero_antigo() IS
  'Brizu 3513: na troca de telefone, o que só provou o número antigo sai da conta. Aparelho provado continua.';
REVOKE ALL ON FUNCTION private.brizu_troca_solta_o_numero_antigo() FROM PUBLIC, anon, authenticated, service_role;

-- a tela pergunta antes de gastar o SMS, e de novo se a confirmação falhar: alguém pode ter ficado com o número no meio.
-- "nao_serve" não diz por quê: número de outra conta e número inválido respondem igual, e no mesmo tempo, porque tudo é feito sempre e só
-- no fim se decide. "muitas_tentativas" vem antes e não fala do número. Quem segura a procura por números é o limite da conta; o do
-- endereço de internet é só contra muitas contas criadas em massa, porque a operadora de celular põe muita gente no mesmo. Sem endereço
-- (o proxy não informou), só vale o da conta: juntar todo mundo num só barraria quem não fez nada
CREATE FUNCTION public.brizu_numero_serve_para_troca(_conta uuid, _fone text, _internet text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_pela_conta boolean;
  v_pela_internet boolean := true;
  v_ocupado boolean;
BEGIN
  IF _conta IS NULL THEN RAISE EXCEPTION 'pergunta sem conta' USING ERRCODE = '22023'; END IF;
  SELECT l.allowed INTO v_pela_conta FROM public.rate_limit_check('numero-da-troca:conta:' || _conta, 10, 3600) l;
  IF coalesce(_internet, '') <> '' THEN
    SELECT l.allowed INTO v_pela_internet FROM public.rate_limit_check('numero-da-troca:ip:' || _internet, 200, 3600) l;
  END IF;
  -- is_sso_user = false: sem isso a busca por e-mail não usa o índice do Auth, e varre a tabela até achar
  v_ocupado := (SELECT count(*) FROM auth.users o WHERE o.email = 'wa_' || _fone || '@dz23.local' AND o.is_sso_user = false AND o.id <> _conta)
             + (SELECT count(*) FROM auth.users o WHERE o.phone = _fone AND o.id <> _conta) > 0;
  RETURN CASE
    WHEN NOT coalesce(v_pela_conta AND v_pela_internet, false) THEN 'muitas_tentativas'
    WHEN _fone ~ '^55[1-9][0-9]{9,10}$' AND NOT v_ocupado THEN 'serve'
    ELSE 'nao_serve' END;
END;
$$;
COMMENT ON FUNCTION public.brizu_numero_serve_para_troca(uuid, text, text) IS
  'Brizu 3513: serve, nao_serve (sem dizer por quê) ou muitas_tentativas. Por hora, até 10 perguntas por conta e 200 por endereço de internet.';
REVOKE ALL ON FUNCTION public.brizu_numero_serve_para_troca(uuid, text, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.brizu_numero_serve_para_troca(uuid, text, text) TO service_role;

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3513: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

-- ── entrada e troca no mesmo instante ───────────────────────────────────────────────────
-- quem esperou a troca terminar achou a conta antes dela: confere de novo com a conta presa
SELECT pg_temp.trocar(
  'public.brizu_conta_do_whatsapp(text)',
  '    -- papel: não se guarda nem se abre;',
  '    IF v_conta IS DISTINCT FROM private.brizu_conta_da_entrada_whatsapp(_fone) THEN CONTINUE; END IF;
    -- papel: não se guarda nem se abre;');
SELECT pg_temp.trocar(
  'public.brizu_entrada_whatsapp(text,text,uuid,text)',
  'WHERE u.id = v_conta FOR UPDATE OF u;',
  'WHERE u.id = v_conta FOR UPDATE OF u;
  IF v_conta IS DISTINCT FROM private.brizu_conta_da_entrada_whatsapp(_fone) THEN v_email := NULL; END IF;');
SELECT pg_temp.trocar(
  'public.brizu_confirmar_telefone_whatsapp(uuid,text)',
  '  IF NOT FOUND THEN
    RAISE EXCEPTION ''conta não é a do WhatsApp deste número''',
  '  IF NOT FOUND OR _user_id IS DISTINCT FROM private.brizu_conta_da_entrada_whatsapp(_fone) THEN
    RAISE EXCEPTION ''conta não é a do WhatsApp deste número''');
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

-- sem permissão para o gatilho a migração para aqui, e nada muda: um aviso deixaria a brecha aberta em silêncio
CREATE TRIGGER zz_brizu_endereco_segue_o_numero
  BEFORE UPDATE OF phone, phone_confirmed_at ON auth.users
  FOR EACH ROW EXECUTE FUNCTION private.brizu_endereco_segue_o_numero();
CREATE TRIGGER zz_brizu_troca_solta_o_numero_antigo
  AFTER UPDATE OF phone, phone_confirmed_at ON auth.users
  FOR EACH ROW EXECUTE FUNCTION private.brizu_troca_solta_o_numero_antigo();
-- quem já tinha trocado: gravar o mesmo telefone basta. O endereço muda, e nenhuma sessão cai, porque o telefone é o mesmo
UPDATE auth.users u SET phone = u.phone
 WHERE u.email ~ '^wa_[0-9]+@dz23\.local$' AND coalesce(u.phone, '') <> '' AND u.phone_confirmed_at IS NOT NULL
   AND u.email <> 'wa_' || pg_catalog.regexp_replace(u.phone, '[^0-9]', '', 'g') || '@dz23.local';

COMMIT;
NOTIFY pgrst, 'reload schema';
