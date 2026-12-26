-- Fotos do estabelecimento só entram pelo servidor, que tira localização e aparelho antes de guardar.
--
-- A gestão gravava logotipo, capa e galeria direto no balde shop-assets com a própria sessão. O navegador podia mandar a
-- foto original, com o lugar onde ela foi tirada, e a página pública a entregava a qualquer pessoa. Agora quem grava
-- e apaga é o app (src/lib/loja/foto-da-loja.functions.ts); a API do Storage não aceita gravação de sessão nenhuma ali.
-- A leitura não muda, e nenhum arquivo é tocado: as fotos antigas são limpas pelo script do item 1.178 do roteiro.
--
-- Com o app antigo no ar, o envio de foto falha até ele ser trocado. Rollback: docs/deploy/rollback/20261124003438-desfaz-fotos-so-pelo-servidor.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP POLICY "Brizu shop-assets gestao insere" ON storage.objects;
DROP POLICY "Brizu shop-assets gestao altera" ON storage.objects;
DROP POLICY "Brizu shop-assets gestao apaga" ON storage.objects;

COMMIT;
