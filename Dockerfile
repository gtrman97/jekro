FROM node:24-alpine AS build
WORKDIR /app
COPY . .
RUN --mount=type=secret,id=npm_ca,target=/run/secrets/npm_ca \
    if [ -f /run/secrets/npm_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/npm_ca; fi; \
    npm ci && npm run build -w @jekro/shared && npm run build -w @jekro/ledger \
    && npm run build -w @jekro/web && node deploy/render-nginx.mjs \
    && mkdir /runtime \
    && cp -r --parents package*.json apps/*/package.json packages/*/package.json \
       apps/api/src apps/api/scripts/migrate.mjs apps/worker/src db/migrations \
       packages/shared/dist packages/ledger/dist /runtime \
    && npm ci --prefix /runtime --omit=dev --workspace @jekro/api --workspace @jekro/worker \
    && rm -rf node_modules apps/*/node_modules packages/*/node_modules /root/.npm

# Restrictive checkout modes must still allow the unprivileged worker and API to read the bundle.
RUN chmod -R a+rX /runtime

FROM node:24-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /runtime/ ./
USER node
CMD ["node", "apps/api/src/index.ts"]

FROM nginxinc/nginx-unprivileged:1.31-alpine AS web
COPY --from=build /app/apps/web/dist /usr/share/nginx/html
COPY --from=build /app/deploy/nginx.generated.conf /etc/nginx/conf.d/default.conf
