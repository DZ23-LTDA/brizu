-- Item 1.314: o dado interno do estabelecimento sai da API; a equipe lê só o que as telas mostram.
--
-- Antes: public.shops era legível inteira por qualquer pessoa da equipe (e pelo suporte). Recepção e profissional liam pela API o
-- CNPJ, a razão social (no MEI, o nome da pessoa) e o e-mail do estabelecimento, além de controle interno da cobrança, da
-- plataforma e da importação.
--
-- Agora: a leitura é por coluna, e as 17 abaixo ficam só no servidor. Nenhuma tela as pede pela sessão:
--   . dado fiscal e e-mail: a tela de Configurações lê por get_shop_sensitive_settings, e o recibo pela função dele;
--   . suspensão e ocultação: o aviso lê por brizu_fora_do_ar;
--   . origem do cadastro, cobrança e controle: só o servidor usa.
-- Quem lê cada linha e quem grava cada coluna não mudam (20261124003331 cuida da gravação).
--
-- NÚMERO ALTO DE PROPÓSITO: roda depois das migrações da fila que somam coluna a shops, para que elas entrem na lista aberta.
-- Depois desta, COLUNA NOVA em shops nasce SEM leitura pela API: a migração dela dá GRANT SELECT (coluna) se alguma tela a ler.
-- tests/sql/dados-internos-do-estabelecimento.sql reprova coluna sem decisão escrita.
-- O app desta mesma entrega vai ANTES: o anterior pede seis destas colunas junto com as outras, e a leitura inteira falharia.
-- Desfazer: docs/deploy/rollback/20261124003595-desfaz-dados-internos-do-estabelecimento.sql
BEGIN;
SET LOCAL lock_timeout = '10s';

REVOKE SELECT ON public.shops FROM PUBLIC, anon, authenticated;
DO $$
DECLARE
  v_fechadas constant text[] := ARRAY[
    'cnpj', 'legal_name', 'email',                                                                -- dado fiscal e contato da conta
    'mp_preapproval_id', 'plan_origem', 'plan_estado_versao', 'excesso_avisado_em',               -- controle da cobrança
    'suspensa_em', 'oculta_em', 'needs_owner_review',                                             -- decisão da plataforma
    'import_id', 'source', 'source_platform', 'source_url', 'claim_status', 'claimed_at',         -- origem do cadastro
    'whatsapp_instance'];                                                                         -- sem uso desde a 20261124003331
  v_abertas text;
BEGIN
  SELECT string_agg(format('%I', a.attname), ', ' ORDER BY a.attnum)
    INTO v_abertas
    FROM pg_catalog.pg_attribute a
   WHERE a.attrelid = 'public.shops'::regclass AND a.attnum > 0 AND NOT a.attisdropped AND a.attname <> ALL (v_fechadas);
  EXECUTE format('GRANT SELECT (%s) ON public.shops TO authenticated', v_abertas);
END $$;

COMMIT;
