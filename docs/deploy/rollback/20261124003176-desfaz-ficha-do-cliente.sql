-- Desfaz 20261124003176 (ficha do cliente, bancos A e B).
--
-- COM DADO GRAVADO ESTE ROLLBACK PARA SEM MUDAR NADA. Ele destruiria: as CORREÇÕES de registro do atendimento
-- (procedure_records.corrige_id; o índice de um registro por atendimento não volta com elas), o registro de quem leu
-- ou gravou a ficha (ficha_acessos, prova do art. 37 da LGPD), as marcas de origem e de versão da ficha e a liberação
-- da dona sobre a recepção por loja. As versões da ficha (answers) e os registros originais ficam.
-- Para desfazer mesmo assim: primeiro faça o backup do banco (ou exporte as tabelas acima) e depois rode, na MESMA
-- sessão, dizendo que aceita a perda:
--   psql ... -v ON_ERROR_STOP=1 -c "SET brizu.rollback_apagar_ficha = 'sim'" -f <este arquivo>
BEGIN;
SET LOCAL lock_timeout = '10s';

-- a conferência vem antes de qualquer mudança, com as tabelas travadas para nada chegar entre ela e o DROP (travadas
-- também com a confirmação). Cada tabela e coluna é conferida por si: numa segunda execução ou num estado pela metade
-- o que sobrou ainda é contado. Se uma gravação concorrente causar deadlock
-- ou o lock_timeout vencer, a transação inteira cai sem mudar nada: rode de novo.
DO $$
DECLARE
  v_tabela text;
  v_correcoes bigint := 0;
  v_acessos bigint := 0;
  v_fichas bigint := 0;
  v_config bigint := 0;
BEGIN
  FOREACH v_tabela IN ARRAY ARRAY['ficha_acessos', 'ficha_config_loja', 'aesthetic_anamnesis', 'procedure_records'] LOOP
    IF to_regclass('public.' || v_tabela) IS NOT NULL THEN
      EXECUTE format('LOCK TABLE public.%I IN ACCESS EXCLUSIVE MODE', v_tabela);
    END IF;
  END LOOP;
  IF current_setting('brizu.rollback_apagar_ficha', true) = 'sim' THEN
    RETURN;
  END IF;

  -- lê a linha como jsonb: conta cada coluna que existir, mesmo que a outra do par já tenha saído
  SELECT count(*) INTO v_correcoes FROM public.procedure_records AS p
   WHERE to_jsonb(p) ->> 'corrige_id' IS NOT NULL OR to_jsonb(p) ->> 'motivo_correcao' IS NOT NULL;
  IF to_regclass('public.ficha_acessos') IS NOT NULL THEN
    EXECUTE 'SELECT count(*) FROM public.ficha_acessos' INTO v_acessos;
  END IF;
  SELECT count(*) INTO v_fichas FROM public.aesthetic_anamnesis AS a
   WHERE to_jsonb(a) ->> 'origem' <> 'equipe' OR to_jsonb(a) ->> 'versao_formulario' <> '1';
  -- toda linha conta, mesmo com a leitura desligada: guarda quem decidiu e quando
  IF to_regclass('public.ficha_config_loja') IS NOT NULL THEN
    EXECUTE 'SELECT count(*) FROM public.ficha_config_loja' INTO v_config;
  END IF;

  IF v_correcoes + v_acessos + v_fichas + v_config > 0 THEN
    RAISE EXCEPTION 'ROLLBACK_PERDERIA_DADOS: % correções de registro, % acessos à ficha, % fichas com origem ou versão própria e % decisões sobre a recepção. Nada foi mudado; veja o cabeçalho deste arquivo.',
      v_correcoes, v_acessos, v_fichas, v_config;
  END IF;
END $$;

-- devolve o grant direto SÓ se authenticated o tinha antes desta migração (se a fatia 0, 20261124003142, já o
-- tinha tirado, ele continua tirado: voltar a abrir escrita e leitura direta de dado de saúde não é desfazer)
-- (um privilégio por vez, só os que existiam; sem a tabela de guarda - rollback repetido - nada é concedido)
DO $$
DECLARE v_p text;
BEGIN
  IF to_regclass('private.brizu_ficha_grant_antes') IS NOT NULL THEN
    FOR v_p IN SELECT format('GRANT %s ON TABLE public.%I TO authenticated', privilegio, tabela)
                 FROM private.brizu_ficha_grant_antes LOOP
      EXECUTE v_p;
    END LOOP;
  END IF;
END $$;
DROP TABLE IF EXISTS private.brizu_ficha_grant_antes;

-- banco B: registro do atendimento
DROP FUNCTION IF EXISTS public.brizu_registro_ler(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.brizu_registro_gravar(uuid, text, jsonb, text, text, text, date, text, uuid, text);
DROP FUNCTION IF EXISTS private.brizu_registro_validar(text, jsonb, text, text, text);
DROP TRIGGER IF EXISTS immutable_guard_procedure_records ON public.procedure_records;
DROP TRIGGER IF EXISTS procedure_records_mesma_loja ON public.procedure_records;
DROP TRIGGER IF EXISTS recommended_returns_mesma_loja ON public.recommended_returns;
-- sem a guarda, as correções (que apontam para o original) saem e o índice de um por atendimento volta
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'procedure_records' AND column_name = 'corrige_id') THEN
    DELETE FROM public.procedure_records WHERE corrige_id IS NOT NULL;
  END IF;
END $$;
DROP INDEX IF EXISTS public.procedure_records_cliente_idx;
DROP INDEX IF EXISTS public.procedure_records_one_per_appointment;
CREATE UNIQUE INDEX procedure_records_one_per_appointment
  ON public.procedure_records USING btree (shop_id, appointment_id) WHERE (appointment_id IS NOT NULL);
ALTER TABLE public.procedure_records
  DROP CONSTRAINT IF EXISTS procedure_records_correcao_com_motivo,
  DROP COLUMN IF EXISTS corrige_id,
  DROP COLUMN IF EXISTS motivo_correcao;

-- banco A
DROP FUNCTION IF EXISTS public.brizu_ficha_ler(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS public.brizu_ficha_gravar(uuid, jsonb);
DROP FUNCTION IF EXISTS public.brizu_ficha_sinais(uuid[]);
DROP FUNCTION IF EXISTS public.brizu_ficha_config_ler(uuid);
DROP FUNCTION IF EXISTS public.brizu_ficha_config_gravar(uuid, boolean);
DROP FUNCTION IF EXISTS private.brizu_ficha_papel(uuid, uuid, uuid);
DROP FUNCTION IF EXISTS private.brizu_ficha_tem_alerta(jsonb);
DROP FUNCTION IF EXISTS private.brizu_ficha_legada(jsonb);
DROP FUNCTION IF EXISTS private.brizu_ficha_alertas(jsonb);
DROP FUNCTION IF EXISTS private.brizu_ficha_validar(uuid, jsonb);
DROP FUNCTION IF EXISTS private.brizu_ficha_blocos_por_ramo();
DROP FUNCTION IF EXISTS private.brizu_ficha_campos();

DROP TABLE IF EXISTS public.ficha_acessos;
DROP TABLE IF EXISTS public.ficha_config_loja;

DROP TRIGGER IF EXISTS aesthetic_anamnesis_mesma_loja ON public.aesthetic_anamnesis;
DROP FUNCTION IF EXISTS private.brizu_ficha_mesma_loja();
ALTER TABLE public.aesthetic_anamnesis
  DROP COLUMN IF EXISTS origem,
  DROP COLUMN IF EXISTS versao_formulario;

-- tira só a linha desta migração da decisão LGPD (a lista vigente é lida e mantida, com o que outras migrações
-- acrescentaram, e conferida: a nova é a antiga menos essa linha). Rodar de novo não faz nada.
DO $$
BEGIN
  IF pg_catalog.to_regprocedure('private.brizu_lgpd_decisao_ajusta(text, text, text, text, boolean)') IS NOT NULL THEN
    PERFORM private.brizu_lgpd_decisao_ajusta('public.ficha_acessos', 'client_id', 'manter', '', true);
  END IF;
END $$;
DROP FUNCTION IF EXISTS private.brizu_lgpd_decisao_ajusta(text, text, text, text, boolean);

NOTIFY pgrst, 'reload schema';
COMMIT;
