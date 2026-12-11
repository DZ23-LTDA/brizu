-- Ensaio dos payloads da agenda contra a base MIGRADA (20261124002320 e
-- 20261124002370 mudaram as assinaturas): cada RPC tem de resolver, sem
-- ambiguidade, com os argumentos nomeados de cada geração do app que pode
-- chamá-la, e com a chamada posicional das funções do banco.
--   antes da 2320: sem confirmação nenhuma (o app em produção antes do corte);
--   2320: só _confirmar_google;
--   2370: _confirmar_google e _confirmar_expediente (o app novo manda sempre).
-- Só RESOLVE as funções (EXPLAIN sem ANALYZE): nada é executado nem gravado, então
-- também roda em produção, logo depois das migrações e da ACL do corte (roteiro de
-- deploy, etapa 4.1). Termina com ERRO listando o que não resolveu.
BEGIN;
DO $ensaio$
DECLARE
  -- argumentos comuns, tipados, sem valor (EXPLAIN não executa)
  u text := 'NULL::uuid';
  t text := 'NULL::timestamptz';
  ensaios text[][] := ARRAY[
    -- painel e agendamento rápido sem pacote (servidor: book_appointment_admin_authorized)
    ARRAY['painel, antes da 2320', format(
      'public.book_appointment_admin_authorized(_actor_id => %1$s, _shop_id => %1$s, _professional_id => %1$s, _service_id => %1$s, _client_id => %1$s, _starts_at => %2$s, _ends_at => %2$s, _price => NULL::numeric, _notes => NULL::text)', u, t)],
    ARRAY['painel, 2320', format(
      'public.book_appointment_admin_authorized(_actor_id => %1$s, _shop_id => %1$s, _professional_id => %1$s, _service_id => %1$s, _client_id => %1$s, _starts_at => %2$s, _ends_at => %2$s, _price => NULL::numeric, _notes => NULL::text, _confirmar_google => false)', u, t)],
    ARRAY['painel, 2370', format(
      'public.book_appointment_admin_authorized(_actor_id => %1$s, _shop_id => %1$s, _professional_id => %1$s, _service_id => %1$s, _client_id => %1$s, _starts_at => %2$s, _ends_at => %2$s, _price => NULL::numeric, _notes => NULL::text, _confirmar_google => false, _confirmar_expediente => false)', u, t)],
    -- agendamento rápido com pacote (navegador)
    ARRAY['pacote, antes da 2320', format(
      'public.brizu_agendar_com_pacote(_shop_id => %1$s, _professional_id => %1$s, _service_id => %1$s, _client_id => %1$s, _starts_at => %2$s, _ends_at => %2$s, _client_package_id => %1$s)', u, t)],
    ARRAY['pacote, 2320', format(
      'public.brizu_agendar_com_pacote(_shop_id => %1$s, _professional_id => %1$s, _service_id => %1$s, _client_id => %1$s, _starts_at => %2$s, _ends_at => %2$s, _client_package_id => %1$s, _confirmar_google => false)', u, t)],
    ARRAY['pacote, 2370', format(
      'public.brizu_agendar_com_pacote(_shop_id => %1$s, _professional_id => %1$s, _service_id => %1$s, _client_id => %1$s, _starts_at => %2$s, _ends_at => %2$s, _client_package_id => %1$s, _confirmar_google => false, _confirmar_expediente => false)', u, t)],
    -- arrastar no Dia e na Semana (navegador) e a Sofia (sem confirmação)
    ARRAY['mover, antes da 2320 e Sofia', format(
      'public.brizu_mover_atendimento(_appointment_id => %1$s, _professional_id => %1$s, _starts_at => %2$s)', u, t)],
    ARRAY['mover, 2320', format(
      'public.brizu_mover_atendimento(_appointment_id => %1$s, _professional_id => %1$s, _starts_at => %2$s, _confirmar_google => false)', u, t)],
    ARRAY['mover, 2370', format(
      'public.brizu_mover_atendimento(_appointment_id => %1$s, _professional_id => %1$s, _starts_at => %2$s, _confirmar_google => false, _confirmar_expediente => false)', u, t)],
    -- funções do banco que chamam por posição (reserva da Sofia, "qualquer
    -- profissional", recorrência): os 8 argumentos de antes
    ARRAY['painel por posição (funções do banco)', format(
      'public.book_appointment_admin(%1$s, %1$s, %1$s, %1$s, %2$s, %2$s, NULL::numeric, NULL::text)', u, t)]
  ];
  i int;
  falhas text := '';
BEGIN
  FOR i IN 1 .. array_length(ensaios, 1) LOOP
    BEGIN
      EXECUTE 'EXPLAIN SELECT ' || ensaios[i][2];
    EXCEPTION WHEN undefined_function OR ambiguous_function THEN
      falhas := falhas || E'\n  - ' || ensaios[i][1] || ': ' || SQLERRM;
    END;
  END LOOP;
  IF falhas <> '' THEN
    RAISE EXCEPTION 'ensaio dos payloads da agenda: não resolveu%', falhas;
  END IF;
  RAISE NOTICE 'ensaio dos payloads da agenda: % chamadas resolvidas', array_length(ensaios, 1);
END
$ensaio$;
-- resultado também como linha (o NOTICE some com client_min_messages acima de notice);
-- só chega aqui se nenhuma chamada falhou
SELECT 'ensaio dos payloads da agenda: ok' AS resultado;
ROLLBACK;
