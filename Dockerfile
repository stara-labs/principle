FROM node:24-alpine AS workspace
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json

# Installing the tools workspace here would pull the optional Prisma CLI peer
# into the serving dependency tree. Only the generated client crosses stages.
FROM workspace AS api-packages
RUN npm ci --ignore-scripts --omit=dev --workspace apps/api

FROM workspace AS prisma-client
ENV CHECKPOINT_DISABLE=1
RUN apk add --no-cache openssl
COPY deploy/database/package.json deploy/database/package.json
RUN npm ci --ignore-scripts --omit=dev --workspace deploy/database
COPY deploy/database/prisma/schema.prisma deploy/database/prisma/
RUN node_modules/.bin/prisma generate --schema deploy/database/prisma && \
    test -x node_modules/@prisma/engines/schema-engine-* && \
    chmod -R a+rX node_modules/.prisma

FROM prisma-client AS database-tools
ENV NODE_ENV=production
COPY apps/api/src/database-connection.ts apps/api/src/
COPY apps/api/src/database/customer-access.sql apps/api/src/database/
COPY deploy/database/prisma.config.ts deploy/database/
COPY deploy/database/prisma/migrations/ deploy/database/prisma/migrations/
COPY deploy/database/checks/ deploy/database/checks/
COPY deploy/database/src/ deploy/database/src/
RUN chmod -R a+rX deploy/database apps/api
WORKDIR /app/deploy/database
USER node
CMD ["node", "src/migrate.ts", "migrate"]

FROM node:24-alpine AS api
WORKDIR /app
ENV NODE_ENV=production
COPY --from=api-packages /app/node_modules/ node_modules/
COPY --from=api-packages /app/apps/api/ apps/api/
COPY --from=prisma-client /app/node_modules/.prisma/ node_modules/.prisma/
COPY apps/api/src/ apps/api/src/
RUN chmod -R a+rX apps/api
WORKDIR /app/apps/api
USER node
EXPOSE 3000
CMD ["node", "src/server.ts"]

FROM workspace AS web-build
RUN npm ci --ignore-scripts
COPY apps/web/index.html apps/web/index.html
COPY apps/web/src/ apps/web/src/
COPY apps/web/public/Inter-OFL.txt apps/web/public/Inter-OFL.txt
RUN npm run build --workspace apps/web

FROM nginx:alpine AS web
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=web-build /app/apps/web/dist/ /usr/share/nginx/html/

FROM api AS app
# Cloud Run overrides CMD on this image. A regular file preserves the CLI main guard.
COPY --chmod=0444 deploy/staging-smoke/staging-smoke.mjs /app/apps/api/src/staging-smoke.mjs
COPY --from=web-build /app/apps/web/dist/ /app/apps/web/dist/
ENV API_HOST=0.0.0.0 \
    WEB_ROOT=/app/apps/web/dist
