FROM node:22.23.2-bookworm-slim@sha256:48e4b67d85f87bd551df43704e24d252f56cc5f8e9718841aace50f19948f0f9 AS build
WORKDIR /app
RUN npm install --global npm@12.0.2 --ignore-scripts --no-audit --no-fund
COPY package.json package-lock.json .npmrc ./
COPY scripts/verify-lock.mjs ./scripts/verify-lock.mjs
RUN node scripts/verify-lock.mjs && npm ci --ignore-scripts --no-audit --no-fund
COPY . .
ENV NODE_ENV=production NITRO_PRESET=node-server NODE_OPTIONS=--max-old-space-size=4096
ARG VITE_SUPABASE_URL
ARG VITE_SUPABASE_PUBLISHABLE_KEY
ARG VITE_PAYMENTS_CLIENT_TOKEN
ARG VITE_MEDICAO_DO_SITE=false
ENV VITE_SUPABASE_URL=$VITE_SUPABASE_URL
ENV VITE_SUPABASE_PUBLISHABLE_KEY=$VITE_SUPABASE_PUBLISHABLE_KEY
ENV VITE_PAYMENTS_CLIENT_TOKEN=$VITE_PAYMENTS_CLIENT_TOKEN
ENV VITE_MEDICAO_DO_SITE=$VITE_MEDICAO_DO_SITE
RUN npm run build:container

FROM node:22.23.2-bookworm-slim@sha256:48e4b67d85f87bd551df43704e24d252f56cc5f8e9718841aace50f19948f0f9 AS release
WORKDIR /app
ARG SOURCE_COMMIT
LABEL org.opencontainers.image.revision=${SOURCE_COMMIT} \
      org.opencontainers.image.version=${SOURCE_COMMIT}
COPY --from=build --chown=node:node /app/.output ./.output

# ---------------------------------------------------------------------------
# PROVENIÊNCIA.
#
# O script de deploy sempre passou `--build-arg BUILD_REVISION=<sha>`, mas este
# Dockerfile ** não declarava o ARG ** — então o valor era descartado em silêncio
# e a imagem em produção não tinha registro de qual commit a gerou.
#
# Medido em produção: `docker image inspect dz23-barber:candidate-95af5ee-pg`
#   env com revision .... ** nenhuma **
#   labels .............. ** null **
# ou seja: a única ligação entre "a imagem que está no ar" e "o código que a
# gerou" era o NOME DA TAG, que eu digitei à mão. é exatamente o que o §5.3
# (cadeia de proveniência) proíbe.
#
# Agora a revisão fica gravada DENTRO da imagem, em dois lugares legíveis:
#   `docker image inspect --format '{{.Config.Labels}}'`  -> OCI revision
#   `docker inspect <container> --format '{{.Config.Env}}'` -> BUILD_REVISION
# ---------------------------------------------------------------------------
ARG BUILD_REVISION=unknown
ENV BUILD_REVISION=$BUILD_REVISION
LABEL org.opencontainers.image.revision=$BUILD_REVISION

ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=12s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/public/live',{signal:AbortSignal.timeout(11000)}).then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", ".output/server/index.mjs"]
