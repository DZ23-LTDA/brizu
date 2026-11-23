#!/bin/sh
# Roda a verificacao completa (instalacao, tipos, lint, testes) na mesma
# imagem Node do Dockerfile, para o PC e o servidor darem o mesmo resultado.
#
# O codigo e copiado para dentro do container antes de testar: ler milhares de
# arquivos atraves da pasta compartilhada do Windows e lento e faz testes que
# varrem o codigo estourarem o tempo limite (falso negativo).
#
# Uso (na raiz do repo):
#   docker run --rm -v "$PWD":/src -v brizu_node_modules:/work/node_modules \
#     node:22.23.2-bookworm-slim sh /src/scripts/ci-docker.sh
set -u
mkdir -p /work && cd /src
tar --exclude=./node_modules --exclude=./.git --exclude=./.ci --exclude=./dist --exclude=./.output -cf - . | (cd /work && tar -xf -)
cd /work
npm install --global npm@12.0.2 --ignore-scripts --no-audit --no-fund >/dev/null 2>&1
mkdir -p /src/.ci
npm ci --ignore-scripts --no-audit --no-fund > /src/.ci/npm-ci.log 2>&1; echo "npm_ci=$?"
npx tsc --noEmit > /src/.ci/tsc.log 2>&1; echo "typecheck=$?"
npx eslint . > /src/.ci/lint.log 2>&1; echo "lint=$?"
npx vitest run --reporter=json --outputFile=/src/.ci/tests.json > /src/.ci/tests.log 2>&1; echo "tests=$?"
