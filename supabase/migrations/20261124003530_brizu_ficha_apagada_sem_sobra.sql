-- =============================================================================
-- BRIZU: a ficha apagada ao desfazer uma importação não deixa sobra (completa a 20261124003325)
--
-- 1) o contato que o Brizu criou no Google sai pela fila da 20261124003391: ela passa a aceitar o motivo da importação;
-- 2) as sete tabelas de análise da Sofia guardam o id da ficha sem chave estrangeira. Uma análise gravada no instante do
--    desfazer ficava apontando para ninguém. Agora a gravação trava a ficha: ou chega antes, e a ficha fica por estar em uso,
--    ou espera e é recusada. Recusar em vez de pular a linha: o servidor não pode dar por gravado o que não foi.
--
-- Não é chave estrangeira porque a limpeza da LGPD decide tabela por tabela o que acontece com estas linhas.
-- public.customer_payments também não tem chave e fica como está: pagamento nasce de um atendimento, que já trava a ficha, e
-- recusar o registro de um dinheiro recebido seria pior.
-- Voltar atrás: docs/deploy/rollback/20261124003530-desfaz-ficha-apagada-sem-sobra.sql
-- =============================================================================
BEGIN;

SET LOCAL lock_timeout = '10s';

ALTER TABLE private.brizu_fora_a_apagar DROP CONSTRAINT brizu_fora_a_apagar_motivo_check;
ALTER TABLE private.brizu_fora_a_apagar ADD CONSTRAINT brizu_fora_a_apagar_motivo_check
  CHECK (motivo IN ('anonimizada', 'conta_excluida', 'nao_gravado', 'saida_da_equipe', 'importacao_desfeita'));

CREATE FUNCTION private.brizu_analise_exige_ficha() RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
BEGIN
  IF NEW.customer_id IS NULL THEN RETURN NEW; END IF;
  -- a mesma trava de uma chave estrangeira: espera quem está apagando a ficha, e não atrapalha quem só a edita
  PERFORM 1 FROM public.clients c WHERE c.id = NEW.customer_id FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ficha_nao_existe' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END
$$;
COMMENT ON FUNCTION private.brizu_analise_exige_ficha() IS
  'Análise da Sofia só entra para ficha que existe, com a ficha travada até o fim da gravação.';
REVOKE ALL ON FUNCTION private.brizu_analise_exige_ficha() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER exige_ficha_que_existe
  BEFORE INSERT OR UPDATE OF customer_id ON public.sales_hint_events
  FOR EACH ROW EXECUTE FUNCTION private.brizu_analise_exige_ficha();
CREATE TRIGGER exige_ficha_que_existe
  BEFORE INSERT OR UPDATE OF customer_id ON public.sofia_action_recommendations
  FOR EACH ROW EXECUTE FUNCTION private.brizu_analise_exige_ficha();
CREATE TRIGGER exige_ficha_que_existe
  BEFORE INSERT OR UPDATE OF customer_id ON public.sofia_customer_profiles
  FOR EACH ROW EXECUTE FUNCTION private.brizu_analise_exige_ficha();
CREATE TRIGGER exige_ficha_que_existe
  BEFORE INSERT OR UPDATE OF customer_id ON public.sofia_opportunities
  FOR EACH ROW EXECUTE FUNCTION private.brizu_analise_exige_ficha();
CREATE TRIGGER exige_ficha_que_existe
  BEFORE INSERT OR UPDATE OF customer_id ON public.sofia_relationship_health
  FOR EACH ROW EXECUTE FUNCTION private.brizu_analise_exige_ficha();
CREATE TRIGGER exige_ficha_que_existe
  BEFORE INSERT OR UPDATE OF customer_id ON public.sofia_relationship_hint_events
  FOR EACH ROW EXECUTE FUNCTION private.brizu_analise_exige_ficha();
CREATE TRIGGER exige_ficha_que_existe
  BEFORE INSERT OR UPDATE OF customer_id ON public.sofia_return_predictions
  FOR EACH ROW EXECUTE FUNCTION private.brizu_analise_exige_ficha();

COMMIT;
