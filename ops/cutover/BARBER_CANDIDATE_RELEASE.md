# Candidato Barber: verificação, ensaio e reversão

Este procedimento sobe somente um canário isolado no 150. Não altera domínio, proxy, aplicação produtiva, migrações ou o 137. Não executar publicação enquanto catálogo/blog/identidade/reserva e gates globais estiverem pendentes.

## CI necessária

Configure `release-gate` como verificação obrigatória da branch quando a configuração for publicada. O job falha se `quality-gate` ou `arm64-package` falhar, for cancelado ou ignorado. A configuração da proteção da branch não foi alterada nesta sessão.

1. `quality-gate`: Node 22.23.2/npm 12.0.2, lock aprovado, typecheck, lint, testes unit/dom/integration, execução **real** das migrations aditivas de prontidão e duração exata em PostgreSQL 17 descartável, build Node, smoke do artefato e regressão de cache privado/SW.
2. `arm64-package`: executa somente depois do anterior, em runner nativo `ubuntu-24.04-arm`; constrói Dockerfile sem credenciais, registra commit na imagem e verifica arquitetura, usuário não root, runtime sem rede, live 200, ready/health 503 e ativos PWA. Não envia imagem a registry.
3. `release-gate`: agrega os dois resultados. Não equivale a autorização de produção nem prova Auth/RLS/reserva Cloud. A imagem de CI sem configuração pública não pode substituir a imagem QA/produtiva configurada no build.

O GitHub disponibiliza o runner ARM64 padrão para repositórios privados desde 29/01/2026: [anúncio oficial](https://github.blog/changelog/2026-01-29-arm64-standard-runners-are-now-available-in-private-repositories/). Nenhum workflow foi disparado ou runner instalado nesta etapa.

## Ensaiar a imagem já verificada no 150

Os comandos a seguir são Bash **dentro do 150**, no checkout que contém estes arquivos. A variável `BARBER_ENV_FILE` deve apontar para um arquivo privado já provisionado, com permissões restritas e valores QA. Nunca use `docker compose config` sem `--quiet`, `cat` do arquivo ou `docker inspect` integral em logs. A URL de runtime deve ser a mesma URL pública embutida na imagem.

Primeiro confira imagem, label/commit e contrato Cloud aprovado. O candidato atual de 30/09 é:

```bash
export BARBER_IMAGE='sha256:bf1fa1f4e4b43ce7c05af90c5939e288ff7e41a41cc41f097d92b23b5b6c6073'
# Defina BARBER_ENV_FILE por canal privado antes do comando abaixo.
test -f "$BARBER_ENV_FILE"
docker image inspect "$BARBER_IMAGE" --format 'ID={{.Id}} architecture={{.Architecture}} revision={{index .Config.Labels "org.opencontainers.image.revision"}}'
docker compose -p dz23-barber-candidate -f ops/cutover/compose.candidate.yml config --quiet
docker compose -p dz23-barber-candidate -f ops/cutover/compose.candidate.yml up -d --no-build --pull never --wait --wait-timeout 60
docker compose -p dz23-barber-candidate -f ops/cutover/compose.candidate.yml exec -T barber node --input-type=module - < scripts/check-candidate-http.mjs
```

O último comando segue redirects apenas dentro do canário e exige 200 em live, ready, home, login, planos, catálogo e blog. **Hoje o destino do catálogo e o blog retornam 500 no Cloud QA**, portanto o comando deve falhar até os contratos serem corrigidos após backup/restore. Readiness 200 isoladamente não libera promoção. Nenhum endpoint altera dados.

Após esse gate HTTP, ainda é obrigatório provar login real, autorização entre tenants, configuração da oferta, reserva/conflito/idempotência e checkout; verificar navegador desktop/390×844, console e prints. O SQL testado pela CI cobre as migrations aditivas de prontidão e duração exata em fixture mínimo, não replay integral, mutação da reserva ou backup/restore Cloud.

## Rollback/encerramento do canário

Se o gate falhar, encerre apenas o projeto Compose isolado:

```bash
docker compose -p dz23-barber-candidate -f ops/cutover/compose.candidate.yml down
docker ps --filter label=com.docker.compose.project=dz23-barber-candidate --format '{{.Names}}'
```

Se um canário anterior aprovado precisar ser restaurado, mantenha seu ID imutável registrado antes de trocar `BARBER_IMAGE`, defina `BARBER_IMAGE` novamente para esse ID e execute o mesmo `up --no-build --pull never --wait` e o checker HTTP. Nunca recupere usando `latest`, apague imagem/volume antigo ou altere schema como parte desse rollback.

Não existe CD de produção ativado por este arquivo. O corte público futuro exige mapeamento do serviço Coolify, backup da configuração real de roteamento, imagem anterior por ID e ensaio da reversão antes de mudar o proxy. O 137 continua sendo a origem produtiva até esses gates.
