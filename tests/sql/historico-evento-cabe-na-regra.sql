-- Todo evento que alguma função do banco grava no histórico do atendimento cabe na regra da tabela.
-- Existe porque a 20261124003411 reescreveu a lista sem o 'preco' da 3200, e fixar o preço passaria a falhar.
-- Lê o catálogo: nas funções, o evento é sempre o terceiro valor e um texto fixo. INSERT escrito de outro jeito reprova:
-- escreva-o igual aos outros ou ensine esta prova a lê-lo.
-- Roda numa transação e DESFAZ tudo (ROLLBACK): npm run test:db-local
BEGIN;

-- o que está errado agora, uma linha por problema
CREATE FUNCTION pg_temp.problemas() RETURNS TABLE (funcao text, problema text) LANGUAGE sql AS $f$
  WITH regra AS (
    SELECT coalesce(array_agg(m[1]), '{}') AS aceitos
      FROM pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''::text', 'g') m
     WHERE c.conrelid = 'public.appointment_status_history'::regclass AND c.conname = 'appointment_status_history_evento_check'
  ), funcoes AS (
    SELECT n.nspname || '.' || p.proname AS nome, p.prosrc AS corpo
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE p.prosrc ~* 'insert\s+into\s+(public\.)?appointment_status_history'
  ), lidos AS (
    SELECT f.nome, m[1] AS evento
      FROM funcoes f, regexp_matches(f.corpo,
        'insert\s+into\s+(?:public\.)?appointment_status_history\s*\(\s*appointment_id\s*,\s*shop_id\s*,\s*evento\s*,[^)]*\)\s*(?:values\s*\(|select\s)\s*[a-z0-9_.]+\s*,\s*[a-z0-9_.]+\s*,\s*''([^'']+)''\s*,',
        'gi') m
  )
  SELECT l.nome, 'grava ''' || l.evento || ''', que a regra recusa' FROM lidos l, regra r WHERE l.evento <> ALL (r.aceitos)
  UNION ALL
  SELECT f.nome, 'tem INSERT que esta prova não sabe ler' FROM funcoes f
   WHERE (SELECT count(*) FROM regexp_matches(f.corpo, 'insert\s+into\s+(?:public\.)?appointment_status_history', 'gi'))
      <> (SELECT count(*) FROM lidos l WHERE l.nome = f.nome)
$f$;

DO $$
DECLARE v text;
BEGIN
  SELECT string_agg(funcao || ' ' || problema, '; ') INTO v FROM pg_temp.problemas();
  IF v IS NOT NULL THEN RAISE EXCEPTION 'FALHOU: %', v; END IF;

  -- a prova enxerga: evento fora da regra, INSERT ilegível e regra que perdeu um evento em uso
  CREATE FUNCTION public.prova_evento_inventado() RETURNS void LANGUAGE sql AS $f$
    INSERT INTO public.appointment_status_history (appointment_id, shop_id, evento, origem)
    SELECT a.id, a.shop_id, 'inventado', 'sistema' FROM public.appointments a WHERE false $f$;
  ALTER TABLE public.appointment_status_history DROP CONSTRAINT appointment_status_history_evento_check;
  IF (SELECT count(*) FROM pg_temp.problemas() WHERE funcao = 'public.prova_evento_inventado' AND problema LIKE 'grava ''inventado''%') <> 1
     OR NOT EXISTS (SELECT 1 FROM pg_temp.problemas() WHERE funcao = 'public.brizu_confirmar_preco_do_atendimento' AND problema LIKE 'grava ''preco''%') THEN
    RAISE EXCEPTION 'FALHOU: a prova não viu evento fora da regra';
  END IF;
  CREATE OR REPLACE FUNCTION public.prova_evento_inventado() RETURNS void LANGUAGE sql AS $f$
    INSERT INTO public.appointment_status_history (appointment_id, shop_id, evento, origem)
    SELECT a.id, a.shop_id, lower('PRECO'), 'sistema' FROM public.appointments a WHERE false $f$;
  IF NOT EXISTS (SELECT 1 FROM pg_temp.problemas() WHERE funcao = 'public.prova_evento_inventado' AND problema LIKE 'tem INSERT%') THEN
    RAISE EXCEPTION 'FALHOU: a prova não viu o INSERT que não sabe ler';
  END IF;
  RAISE NOTICE 'ok: todo evento gravado por função cabe na regra do histórico';
END $$;

ROLLBACK;
