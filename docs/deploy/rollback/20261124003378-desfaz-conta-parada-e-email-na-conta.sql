-- Rollback da 20261124003378 (conta parada e e-mail na conta do WhatsApp). REABRE a falha: quem herda um número parado volta
-- a entrar na conta de quem o tinha. Só use junto com o login por WhatsApp desligado (OTP_WA_INSTANCE vazia).
-- Volte o app ANTES: o novo chama brizu_conta_do_whatsapp em todo login por código.
-- As contas guardadas recebem de volta as fichas que continuam sem dono; o número não volta para elas.
-- Quem já pôs e-mail na conta do WhatsApp continua entrando por e-mail e senha, mas o código deixa de abrir a conta.
-- Fora do banco local só roda com a confirmação, dada por quem conferiu que OTP_WA_INSTANCE está vazia no servidor:
--   PGOPTIONS="-c brizu.login_whatsapp_desligado=sim" psql ... -f este-arquivo
BEGIN;

DO $$
BEGIN
  IF to_regclass('private.ambiente_local') IS NULL
     AND coalesce(current_setting('brizu.login_whatsapp_desligado', true), '') <> 'sim' THEN
    RAISE EXCEPTION 'recusado: esta reversão reabre a falha do número herdado; desligue o login por WhatsApp e confirme com brizu.login_whatsapp_desligado=sim';
  END IF;
END $$;
SET LOCAL lock_timeout = '10s';

-- sem confirmar nada: o que a ligação só por telefone escondia continua escondido
UPDATE public.clients c
   SET auth_user_id = g.user_id, updated_at = now()
  FROM private.brizu_conta_guardada g
 WHERE c.id = ANY (g.fichas) AND c.auth_user_id IS NULL AND c.user_id IS NULL AND c.anonimizada_em IS NULL
   AND NOT EXISTS (SELECT 1 FROM public.clients ja WHERE ja.shop_id = c.shop_id AND ja.auth_user_id = g.user_id);

CREATE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION 'reversão da 3378: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;

SELECT pg_temp.trocar(
  'public.brizu_confirmar_telefone_whatsapp(uuid,text)',
  'WHERE u.id = _user_id AND u.id = private.brizu_conta_da_entrada_whatsapp(_fone)',
  'WHERE u.id = _user_id AND u.email = ''wa_'' || _fone || ''@dz23.local''');
SELECT pg_temp.trocar(
  'public.exportar_dados_do_titular(uuid,text,text)',
  '''telefone'', u.phone,
           ''telefone_guardado'', (SELECT g.telefone FROM private.brizu_conta_guardada AS g WHERE g.user_id = u.id),
           ''email_a_confirmar'', (SELECT e.email FROM private.brizu_email_a_confirmar AS e WHERE e.user_id = u.id),',
  '''telefone'', u.phone,');
CREATE OR REPLACE FUNCTION public.brizu_whatsapp_de_quem_administra(_fone text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (SELECT 1 FROM auth.users u
                  WHERE u.email = 'wa_' || _fone || '@dz23.local'
                    AND private.brizu_conta_tem_papel(u.id));
$$;

CREATE OR REPLACE FUNCTION private.brizu_ficha_liga_sozinha(_client uuid, _uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
  -- 20261124002930 (decisão Q3 do orquestrador): a regra do número reciclado
  -- vale para toda prova de telefone, por SMS ou por WhatsApp
  SELECT NOT EXISTS (SELECT 1 FROM private.brizu_cadastro_prova_canal AS p
                      WHERE p.user_id = _uid AND p.canal = 'phone')
      OR NOT EXISTS (SELECT 1 FROM public.clients AS c WHERE c.id = _client)
      OR EXISTS (SELECT 1 FROM private.brizu_ficha_criada AS f
                  WHERE f.client_id = _client AND f.criado_em > now() - interval '12 months')
      OR EXISTS (SELECT 1 FROM public.appointments AS a
                  WHERE a.client_id = _client AND a.status = 'completed'
                    AND a.starts_at > now() - interval '12 months')
      OR EXISTS (SELECT 1 FROM public.comandas AS k
                  WHERE k.client_id = _client AND k.status = 'closed'
                    AND k.closed_at > now() - interval '12 months')
$$;

DROP TRIGGER zz_brizu_conta_guardada_sem_anonimizada ON public.clients;
DROP FUNCTION private.brizu_conta_guardada_sem_anonimizada();
DROP FUNCTION private.brizu_devolver_conta_guardada(uuid, text);
DROP FUNCTION public.brizu_conta_do_whatsapp(text);
DROP FUNCTION public.brizu_pedir_email_da_conta(uuid, text, text);
DROP FUNCTION public.brizu_conferir_email_da_conta(uuid, text);
DROP FUNCTION private.brizu_conta_da_entrada_whatsapp(text);
DROP FUNCTION private.brizu_ultimo_uso_da_conta(uuid);
DROP TABLE private.brizu_email_a_confirmar;
DROP TABLE private.brizu_conta_guardada;

COMMIT;

NOTIFY pgrst, 'reload schema';
