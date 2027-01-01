-- Desfaz 20261124003760. Antes, voltar o app. Perde-se quem indicou quem, as recusas e os códigos já compartilhados: guarde antes,
-- com o comando do roteiro (item 1.234).
BEGIN;
SET LOCAL lock_timeout = '10s';

-- com história a perder, só segue quem disser que já guardou: SET brizu.historico_guardado = 'sim'; na mesma sessão
DO $$
BEGIN
  IF coalesce(current_setting('brizu.historico_guardado', true), '') <> 'sim'
     AND (EXISTS (SELECT 1 FROM private.brizu_codigos_de_indicacao)
          OR EXISTS (SELECT 1 FROM private.brizu_indicacoes_entre_estabelecimentos)
          OR EXISTS (SELECT 1 FROM private.brizu_indicacoes_recusadas)
          OR EXISTS (SELECT 1 FROM private.brizu_indicacao_config WHERE recompensa_cents IS NOT NULL)) THEN
    RAISE EXCEPTION '3760: há códigos, indicações, recusas ou recompensa definida. Guarde-os (roteiro, item 1.234) e rode antes: SET brizu.historico_guardado = ''sim'';';
  END IF;
END $$;

DROP FUNCTION public.brizu_plataforma_indicacoes(uuid);
DROP FUNCTION public.brizu_indicacoes_do_estabelecimento(uuid);
DROP FUNCTION public.brizu_tirar_indicacao(uuid);
DROP FUNCTION public.brizu_informar_indicacao(uuid, text);
DROP FUNCTION public.brizu_gerar_codigo_de_indicacao(uuid);
DROP FUNCTION private.brizu_motivo_da_autoindicacao(uuid, uuid);
DROP FUNCTION private.brizu_donas_do_estabelecimento(uuid);
DROP FUNCTION private.brizu_tem_dona_desde(uuid);
DROP FUNCTION private.brizu_exige_dona_na_indicacao(uuid);
DROP TABLE private.brizu_indicacao_config;
DROP TABLE private.brizu_indicacoes_recusadas;
DROP TABLE private.brizu_indicacoes_entre_estabelecimentos;
DROP TABLE private.brizu_codigos_de_indicacao;
NOTIFY pgrst, 'reload schema';
COMMIT;
