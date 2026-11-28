-- =============================================================================
-- SÓ APLICAR COM APROVAÇÃO DA DONA.
--
-- Apaga de forma IRREVERSÍVEL as colunas da Woovi da conta de recebimento da
-- loja (public.tenant_payment_accounts). Os metadados vão antes para uma tabela
-- de arquivo (private.arquivo_woovi_conta_loja).
--
-- Duas barreiras contra aplicar sem aprovação:
--   1. o arquivo fica em supabase/migracoes-pendentes/, que nada aplica sozinho,
--      e não está na lista do pré-voo;
--   2. a própria SQL falha fechada: sem a linha abaixo na MESMA sessão, ela
--      aborta antes de tocar em qualquer coisa. Um `supabase db push` comum não
--      a define, então mover o arquivo para supabase/migrations/ sem o roteiro
--      também não apaga nada (a migração falha).
--
--        SET brizu.aprovacao_limpeza_woovi = 'aprovado-pela-dona';
--
-- Atenção: essa variável é proteção contra ACIDENTE, não prova de aprovação.
-- Quem abre a conexão pode defini-la (inclusive por PGOPTIONS), e quem tem
-- acesso de dono ao banco de produção poderia rodar o DROP direto. A aprovação
-- de verdade é a da dona, registrada fora do banco (plano e vault), antes de
-- alguém com acesso à produção executar este roteiro.
--
-- Roteiro, quando a dona aprovar: janela de manutenção; conferir o volume
-- (linhas com dado da Woovi) NO BANCO DE PRODUÇÃO; mover este arquivo para
-- supabase/migrations/ (mantendo a trava) e incluí-lo no pré-voo
-- (docs/deploy/pre-voo-migracoes.sql); aplicá-lo numa sessão psql com a
-- variável definida, para a versão entrar no histórico; atualizar os retratos
-- de produção dos testes (tests/unit/db-columns.json e o woovi_status de
-- tests/unit/db-enum-values.test.ts) e regenerar o types.ts.
-- =============================================================================
--
-- Contexto: decisão de 2026-11-27, "só Stripe". A loja recebe só pela subconta
-- Stripe; a Woovi saiu dos recebimentos. Conferido em 2026-11-28 que nada lê
-- estas colunas: grep no repositório (só types.ts, gerado, e os dois retratos
-- de teste) e banco local (nenhuma função, view, policy ou gatilho; só o índice
-- único de woovi_subaccount_id e os dois CHECKs próprios). Como o banco de
-- produção pode divergir, a SQL refaz essas conferências e aborta se achar
-- qualquer outra dependência.
--
-- Fora do escopo (continuam valendo): a Woovi da ASSINATURA da plataforma
-- (pix_charges, webhook, plan_origem 'woovi') e os valores 'WOOVI'/'woovi' dos
-- CHECKs de provider, que guardam o histórico já gravado.
--
-- O que vai para o arquivo: woovi_subaccount_id, woovi_status e
-- woovi_pix_key_last4, só das lojas com algum dado da Woovi. A chave Pix
-- cifrada (woovi_pix_key_encrypted) NÃO é arquivada: é dado pessoal sem uso
-- desde a saída da Woovi, e guardá-la num arquivo sem prazo criaria uma segunda
-- cópia durável sem rotina de expurgo. A tabela fica no schema private, com RLS
-- ligado e sem policy, sem acesso para anon, authenticated ou service_role, e
-- apaga em cascata com a loja.
--
-- Nota: DROP COLUMN só altera o catálogo; os bytes antigos somem do disco com a
-- reescrita das linhas (atualizações normais ou VACUUM FULL) e dos backups
-- conforme a retenção deles.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15min';

DO $$
DECLARE
  _esperadas constant text[] := ARRAY['woovi_subaccount_id', 'woovi_status',
                                      'woovi_pix_key_encrypted', 'woovi_pix_key_last4'];
  _tem_colunas int;
  _a_arquivar int;
  _arquivadas int;
  _sem_copia int;
  _estranho text;
BEGIN
  IF coalesce(current_setting('brizu.aprovacao_limpeza_woovi', true), '') <> 'aprovado-pela-dona' THEN
    RAISE EXCEPTION 'limpeza da Woovi: falta a aprovação da dona (SET brizu.aprovacao_limpeza_woovi = ''aprovado-pela-dona''); nada foi feito';
  END IF;

  SELECT count(*) INTO _tem_colunas
    FROM information_schema.columns
   WHERE table_schema = 'public'
     AND table_name = 'tenant_payment_accounts'
     AND column_name = ANY (_esperadas);

  IF _tem_colunas = 0 THEN
    RAISE NOTICE 'limpeza da Woovi: colunas já não existem, nada a fazer';
    RETURN;
  END IF;
  IF _tem_colunas <> 4 THEN
    RAISE EXCEPTION 'limpeza da Woovi: esperava 4 colunas woovi_*, achei %; conferir à mão', _tem_colunas;
  END IF;

  -- O arquivo nasce aqui. Se já existir (tentativa anterior, restauração), não
  -- é reaproveitado nem sobrescrito: conferir à mão.
  IF to_regclass('private.arquivo_woovi_conta_loja') IS NOT NULL THEN
    RAISE EXCEPTION 'limpeza da Woovi: private.arquivo_woovi_conta_loja já existe; conferir à mão antes de seguir';
  END IF;

  -- Trava a tabela: ninguém grava nela entre a cópia e o DROP.
  LOCK TABLE public.tenant_payment_accounts IN ACCESS EXCLUSIVE MODE;

  -- Antes: nenhuma dependência além das conhecidas.
  SELECT string_agg(c.conname, ', ') INTO _estranho
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
   WHERE c.conrelid = 'public.tenant_payment_accounts'::regclass
     AND a.attname = ANY (_esperadas)
     AND c.conname NOT IN ('tenant_payment_accounts_woovi_subaccount_id_key',
                           'tenant_payment_accounts_woovi_last4_check',
                           'tenant_payment_accounts_woovi_status_check');
  IF _estranho IS NOT NULL THEN
    RAISE EXCEPTION 'limpeza da Woovi: restrições inesperadas usam as colunas: %', _estranho;
  END IF;

  SELECT string_agg(i.indexrelid::regclass::text, ', ') INTO _estranho
    FROM pg_index i
    JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey::int2[])
   WHERE i.indrelid = 'public.tenant_payment_accounts'::regclass
     AND a.attname = ANY (_esperadas)
     AND i.indexrelid::regclass::text <> 'tenant_payment_accounts_woovi_subaccount_id_key';
  IF _estranho IS NOT NULL THEN
    RAISE EXCEPTION 'limpeza da Woovi: índices inesperados usam as colunas: %', _estranho;
  END IF;

  -- Corpo de função não entra no pg_depend: procura pelo nome da coluna.
  SELECT string_agg(n.nspname || '.' || p.proname, ', ') INTO _estranho
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
     AND p.prosrc ~ 'woovi_(subaccount_id|status|pix_key_encrypted|pix_key_last4)';
  IF _estranho IS NOT NULL THEN
    RAISE EXCEPTION 'limpeza da Woovi: funções citam as colunas: %', _estranho;
  END IF;

  SELECT string_agg(v.schemaname || '.' || v.viewname, ', ') INTO _estranho
    FROM pg_views v
   WHERE v.schemaname NOT IN ('pg_catalog', 'information_schema')
     AND v.definition ~ 'woovi_(subaccount_id|status|pix_key_encrypted|pix_key_last4)';
  IF _estranho IS NOT NULL THEN
    RAISE EXCEPTION 'limpeza da Woovi: views citam as colunas: %', _estranho;
  END IF;

  SELECT string_agg(m.schemaname || '.' || m.matviewname, ', ') INTO _estranho
    FROM pg_matviews m
   WHERE m.definition ~ 'woovi_(subaccount_id|status|pix_key_encrypted|pix_key_last4)';
  IF _estranho IS NOT NULL THEN
    RAISE EXCEPTION 'limpeza da Woovi: materialized views citam as colunas: %', _estranho;
  END IF;

  SELECT string_agg(pl.schemaname || '.' || pl.tablename || '.' || pl.policyname, ', ') INTO _estranho
    FROM pg_policies pl
   WHERE coalesce(pl.qual, '') || coalesce(pl.with_check, '')
         ~ 'woovi_(subaccount_id|status|pix_key_encrypted|pix_key_last4)';
  IF _estranho IS NOT NULL THEN
    RAISE EXCEPTION 'limpeza da Woovi: policies citam as colunas: %', _estranho;
  END IF;

  -- Arquivo (sem a chave Pix cifrada; ver cabeçalho).
  CREATE SCHEMA IF NOT EXISTS private;
  CREATE TABLE private.arquivo_woovi_conta_loja (
    shop_id uuid PRIMARY KEY REFERENCES public.shops(id) ON DELETE CASCADE,
    woovi_subaccount_id text,
    woovi_status text,
    woovi_pix_key_last4 text,
    tinha_chave_pix boolean NOT NULL,
    arquivado_em timestamptz NOT NULL DEFAULT now()
  );
  COMMENT ON TABLE private.arquivo_woovi_conta_loja IS
    'Metadados das colunas woovi_* de tenant_payment_accounts, apagadas na limpeza da Woovi. Sem a chave Pix cifrada. Nenhum código lê.';
  ALTER TABLE private.arquivo_woovi_conta_loja ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON TABLE private.arquivo_woovi_conta_loja FROM PUBLIC, anon, authenticated, service_role;

  EXECUTE $q$
    INSERT INTO private.arquivo_woovi_conta_loja
           (shop_id, woovi_subaccount_id, woovi_status, woovi_pix_key_last4, tinha_chave_pix)
    SELECT shop_id, woovi_subaccount_id, woovi_status, woovi_pix_key_last4,
           woovi_pix_key_encrypted IS NOT NULL
      FROM public.tenant_payment_accounts
     WHERE woovi_subaccount_id IS NOT NULL
        OR woovi_status IS DISTINCT FROM 'NOT_CONFIGURED'
        OR woovi_pix_key_encrypted IS NOT NULL
        OR woovi_pix_key_last4 IS NOT NULL
  $q$;

  -- Prova antes de apagar, linha a linha: toda linha com dado da Woovi tem
  -- cópia idêntica, e o arquivo não tem nada além delas.
  EXECUTE $q$
    SELECT count(*) FROM public.tenant_payment_accounts
     WHERE woovi_subaccount_id IS NOT NULL
        OR woovi_status IS DISTINCT FROM 'NOT_CONFIGURED'
        OR woovi_pix_key_encrypted IS NOT NULL
        OR woovi_pix_key_last4 IS NOT NULL
  $q$ INTO _a_arquivar;

  EXECUTE $q$
    SELECT count(*) FROM public.tenant_payment_accounts t
     WHERE (t.woovi_subaccount_id IS NOT NULL
            OR t.woovi_status IS DISTINCT FROM 'NOT_CONFIGURED'
            OR t.woovi_pix_key_encrypted IS NOT NULL
            OR t.woovi_pix_key_last4 IS NOT NULL)
       AND NOT EXISTS (
             SELECT 1 FROM private.arquivo_woovi_conta_loja a
              WHERE a.shop_id = t.shop_id
                AND a.woovi_subaccount_id IS NOT DISTINCT FROM t.woovi_subaccount_id
                AND a.woovi_status IS NOT DISTINCT FROM t.woovi_status
                AND a.woovi_pix_key_last4 IS NOT DISTINCT FROM t.woovi_pix_key_last4
                AND a.tinha_chave_pix = (t.woovi_pix_key_encrypted IS NOT NULL))
  $q$ INTO _sem_copia;

  SELECT count(*) INTO _arquivadas FROM private.arquivo_woovi_conta_loja;

  IF _sem_copia <> 0 OR _arquivadas <> _a_arquivar THEN
    RAISE EXCEPTION 'limpeza da Woovi: % linha(s) com dado, % no arquivo, % sem cópia idêntica; nada foi apagado',
      _a_arquivar, _arquivadas, _sem_copia;
  END IF;

  RAISE NOTICE 'limpeza da Woovi: % linha(s) arquivada(s) em private.arquivo_woovi_conta_loja', _arquivadas;

  -- O índice único e os dois CHECKs dessas colunas caem junto com elas
  -- (conferido acima que não há outros).
  ALTER TABLE public.tenant_payment_accounts
    DROP COLUMN woovi_subaccount_id,
    DROP COLUMN woovi_status,
    DROP COLUMN woovi_pix_key_encrypted,
    DROP COLUMN woovi_pix_key_last4;
END
$$;

COMMIT;
