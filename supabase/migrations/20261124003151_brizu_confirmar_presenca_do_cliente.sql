-- "Vou comparecer" pela conta do cliente, sem criar link do horário (R63; acompanhamento da
-- frente do cliente final).
--
-- Até aqui a conta logada confirmava presença pelo servidor: criava um link descartável em
-- private.brizu_links_do_horario (token aleatório que nunca saía do servidor) e chamava
-- brizu_link_confirmar_presenca com o hash dele, com service_role. Funcionava, mas deixava
-- um registro sem uso por confirmação e, se o token vazasse, ele serviria para ver, confirmar,
-- cancelar e remarcar o horário até o fim do atendimento.
--
-- Esta migração:
--   1. cria public.brizu_confirmar_presenca_do_cliente(_appointment_id): a conta logada
--      confirma SEM link (loja em modo somente leitura recusa: 'somente_leitura'). A posse é o predicado único do banco (eh_agendamento_do_usuario:
--      ficha da conta OU agendamento feito logado); a RLS sozinha não prova posse, porque a
--      equipe da loja também lê. A linha é travada (FOR UPDATE): toque duplo e duas abas
--      dão uma só confirmação. Devolve 'confirmada', 'ja_confirmada', 'encerrado' (horário
--      passado, cancelado, falta ou concluído) ou 'nao_encontrado' (não existe OU não é da
--      conta: a mesma resposta). Só authenticated e service_role executam;
--   2. descarta os links órfãos já criados pelo caminho antigo: private.brizu_descartar_links_
--      orfaos_de_presenca() REVOGA (revogado_em = now(), nada é apagado) o link ainda vivo
--      cuja criação foi seguida, em até 2 segundos, da própria confirmação do horário
--      (client_confirmed_at). Link de lembrete é criado muito antes da confirmação do cliente;
--      por isso a janela de 2 segundos os separa. Rodada uma vez aqui; só private a executa.
-- Desfazer: docs/deploy/rollback/20261124003151-desfaz-confirmar-presenca-do-cliente.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

CREATE OR REPLACE FUNCTION public.brizu_confirmar_presenca_do_cliente(_appointment_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  a record;
  v record;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN 'nao_encontrado';
  END IF;
  -- 1) posse SEM travar: quem não é dono não segura a linha de ninguém (nem pela espera)
  SELECT x.shop_id, x.client_id, x.agendado_por
    INTO a
    FROM public.appointments x
   WHERE x.id = _appointment_id;
  IF NOT FOUND OR NOT public.eh_agendamento_do_usuario(a.client_id, a.agendado_por) THEN
    RETURN 'nao_encontrado';
  END IF;
  -- 2) provada a posse, trava a linha e lê o estado de verdade: toque duplo e duas abas dão uma
  --    só confirmação
  SELECT x.status, x.starts_at, x.client_confirmed_at
    INTO v
    FROM public.appointments x
   WHERE x.id = _appointment_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'nao_encontrado';
  END IF;
  IF v.status NOT IN ('pending', 'confirmed') OR v.starts_at <= now() THEN
    RETURN 'encerrado';
  END IF;
  IF v.client_confirmed_at IS NOT NULL THEN
    RETURN 'ja_confirmada';
  END IF;
  -- loja em modo somente leitura (plano vencido): não grava, como as demais ações do cliente. Pelo
  -- plano da loja (private.brizu_loja_aceita_escrita, como a remarcação da 20261124002570), NÃO por
  -- dz23_can_write: aquela lê dz23_plan_state, que não devolve linha para o cliente, e barraria
  -- todo cliente mesmo na loja ativa
  IF private.brizu_loja_aceita_escrita(a.shop_id) IS NOT TRUE THEN
    RETURN 'somente_leitura';
  END IF;
  UPDATE public.appointments SET client_confirmed_at = now() WHERE id = _appointment_id;
  RETURN 'confirmada';
END $$;

COMMENT ON FUNCTION public.brizu_confirmar_presenca_do_cliente(uuid) IS
  'A conta logada confirma presença sem link (posse por eh_agendamento_do_usuario ANTES de travar a linha). confirmada | ja_confirmada | encerrado | somente_leitura | nao_encontrado (inexistente e de outra pessoa dão a mesma resposta). 20261124003151.';
REVOKE ALL ON FUNCTION public.brizu_confirmar_presenca_do_cliente(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.brizu_confirmar_presenca_do_cliente(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION private.brizu_descartar_links_orfaos_de_presenca()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_n integer;
BEGIN
  UPDATE private.brizu_links_do_horario l
     SET revogado_em = now()
    FROM public.appointments a
   WHERE a.id = l.appointment_id
     AND l.revogado_em IS NULL
     AND a.client_confirmed_at IS NOT NULL
     AND l.criado_em <= a.client_confirmed_at
     AND a.client_confirmed_at - l.criado_em <= interval '2 seconds';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION private.brizu_descartar_links_orfaos_de_presenca() FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  v_n integer := private.brizu_descartar_links_orfaos_de_presenca();
BEGIN
  RAISE NOTICE 'links órfãos de presença revogados: %', v_n;
  -- falha fechada: a função nova não pode estar aberta ao navegador anônimo
  IF has_function_privilege('anon', 'public.brizu_confirmar_presenca_do_cliente(uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.brizu_confirmar_presenca_do_cliente(uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'private.brizu_descartar_links_orfaos_de_presenca()', 'EXECUTE') THEN
    RAISE EXCEPTION 'permissões erradas em brizu_confirmar_presenca_do_cliente / descarte de órfãos';
  END IF;
END $$;

COMMIT;
