-- R64: as portas que a 20261124003395 deixou de fora também param com o plano vencido, com a mesma função
-- (private.brizu_exige_plano): consumo do serviço, prêmio, mensagem escrita pela equipe e foto do estabelecimento.
-- E o que é honrar o combinado passa: com o plano só VENCIDO, a equipe responde ao cliente que tem horário marcado e entrega o
-- prêmio já conquistado. Suspenso ou bloqueado pela plataforma fecha os dois.
-- Prova: tests/sql/plano-na-gravacao.sql. Rollback: docs/deploy/rollback/20261124003409-desfaz-plano-na-gravacao.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

-- o que encerra ou honra o que já existe, entre as gravações que a trava do plano barraria
CREATE FUNCTION private.brizu_honra_o_combinado(_tabela text, _antes jsonb, _depois jsonb) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path TO ''
  AS $$
DECLARE
  v_loja uuid;
BEGIN
  IF _tabela = 'loyalty_rewards' AND _depois -> 'service_id' = 'null'::jsonb
     AND _depois - 'service_id' - 'updated_at' = _antes - 'service_id' - 'updated_at' THEN
    -- apagar um serviço esvazia a coluna no prêmio (ON DELETE SET NULL). Só vale se ele já não existe: esvaziar à mão muda o prêmio
    RETURN NOT EXISTS (SELECT 1 FROM public.services s WHERE s.id = (_antes ->> 'service_id')::uuid);
  END IF;
  IF _tabela NOT IN ('loyalty_rewards', 'loyalty_redemptions', 'whatsapp_messages', 'outbox_events') THEN
    RETURN false;
  END IF;
  v_loja := CASE _tabela WHEN 'outbox_events' THEN _depois ->> 'tenant_id' ELSE _depois ->> 'shop_id' END;
  IF private.brizu_so_vencido(v_loja) IS NOT TRUE THEN
    RETURN false;
  END IF;
  CASE _tabela
    -- entregar o prêmio já conquistado
    WHEN 'loyalty_redemptions' THEN
      RETURN true;
    -- só texto, escrito por uma pessoa da equipe, na conversa de quem tem horário marcado. Resposta automática não entra
    WHEN 'whatsapp_messages', 'outbox_events' THEN
      RETURN EXISTS (
        SELECT 1
          FROM public.whatsapp_messages m
          JOIN public.whatsapp_conversations c ON c.id = m.conversation_id AND c.shop_id = v_loja
          JOIN public.clients f ON f.shop_id = v_loja
               AND (f.id = c.client_id OR private.brizu_cadastro_fone_nacional(f.phone) = private.brizu_cadastro_fone_nacional(c.phone))
          JOIN public.appointments a ON a.shop_id = v_loja AND a.client_id = f.id
         WHERE m.id = (CASE _tabela WHEN 'outbox_events' THEN _depois ->> 'aggregate_id' ELSE _depois ->> 'id' END)::uuid
           AND m.shop_id = v_loja AND m.direction = 'outbound' AND m.sent_by IS NOT NULL AND m.media_type IS NULL
           AND a.status IN ('pending', 'confirmed') AND a.ends_at > now());
    -- prêmio: só desativar
    ELSE
      RETURN _antes -> 'active' = 'true'::jsonb AND _depois -> 'active' = 'false'::jsonb
         AND _depois - 'active' - 'updated_at' = _antes - 'active' - 'updated_at';
  END CASE;
END;
$$;
REVOKE ALL ON FUNCTION private.brizu_honra_o_combinado(text, jsonb, jsonb) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION pg_temp.trocar(_funcao regprocedure, _de text, _para text) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE
  v_def text := pg_get_functiondef(_funcao);
BEGIN
  IF (length(v_def) - length(replace(v_def, _de, ''))) / length(_de) <> 1 THEN
    RAISE EXCEPTION '3409: trecho não encontrado uma única vez em %', _funcao;
  END IF;
  EXECUTE replace(v_def, _de, _para);
END $$;
SELECT pg_temp.trocar(
  'private.brizu_exige_plano()',
  'OR private.brizu_loja_aceita_escrita(v_loja)',
  'OR private.brizu_loja_aceita_escrita(v_loja)
     OR private.brizu_honra_o_combinado(TG_TABLE_NAME, CASE WHEN TG_OP = ''UPDATE'' THEN to_jsonb(OLD) END, v_linha)');
DROP FUNCTION pg_temp.trocar(regprocedure, text, text);

-- 'todos': o servidor grava estas com a chave de serviço
CREATE TRIGGER a0_exige_plano BEFORE INSERT OR UPDATE ON public.service_consumption_templates
  FOR EACH ROW EXECUTE FUNCTION private.brizu_exige_plano('todos');
CREATE TRIGGER a0_exige_plano BEFORE INSERT OR UPDATE ON public.loyalty_rewards
  FOR EACH ROW EXECUTE FUNCTION private.brizu_exige_plano('todos');
CREATE TRIGGER a0_exige_plano BEFORE INSERT ON public.loyalty_redemptions
  FOR EACH ROW EXECUTE FUNCTION private.brizu_exige_plano('todos');
-- AFTER: repetir um pedido que já entrou não grava linha e não é recusado, e a exceção lê a mensagem já gravada. Lembrete, Sofia e
-- resposta automática não têm autor e têm a conferência delas
CREATE TRIGGER a0_exige_plano AFTER INSERT ON public.whatsapp_messages
  FOR EACH ROW WHEN (NEW.direction = 'outbound' AND NEW.sent_by IS NOT NULL)
  EXECUTE FUNCTION private.brizu_exige_plano('todos');

-- fotos do estabelecimento (galeria, serviços, equipe): enviar e trocar exigem plano, ver e apagar seguem livres. O antes e depois já é
-- fechado ao navegador (20261124003142)
CREATE POLICY "Brizu plano em dia para enviar arquivo" ON storage.objects AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (bucket_id <> 'shop-assets'
              OR public.dz23_can_write(private.storage_shop_id(bucket_id, name)));
CREATE POLICY "Brizu plano em dia para trocar arquivo" ON storage.objects AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (true)
  WITH CHECK (bucket_id <> 'shop-assets'
              OR public.dz23_can_write(private.storage_shop_id(bucket_id, name)));

DO $prova$
BEGIN
  IF (SELECT count(*) FROM pg_trigger WHERE tgname = 'a0_exige_plano' AND tgenabled = 'O'
        AND tgrelid IN ('public.service_consumption_templates'::regclass, 'public.loyalty_rewards'::regclass,
                        'public.loyalty_redemptions'::regclass, 'public.whatsapp_messages'::regclass)) <> 4 THEN
    RAISE EXCEPTION '3409: faltou gatilho';
  END IF;
  IF (SELECT count(*) FROM pg_policies WHERE schemaname = 'storage' AND policyname LIKE 'Brizu plano em dia para %'
        AND permissive = 'RESTRICTIVE') <> 2 THEN
    RAISE EXCEPTION '3409: faltou a trava dos arquivos';
  END IF;
END $prova$;
COMMIT;
