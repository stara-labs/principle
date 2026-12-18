FROM node:24-alpine AS workspace
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY deploy/database/package.json deploy/database/package.json

FROM workspace AS database-files
COPY apps/api/src/database-connection.ts apps/api/src/
COPY deploy/database/ deploy/database/
COPY apps/api/private/*.sql apps/api/private/
RUN chmod -R a+rX deploy/database apps/api

FROM database-files AS database-tools
ENV NODE_ENV=production
RUN npm ci --ignore-scripts --omit=dev --workspace deploy/database
WORKDIR /app/deploy/database
USER node
CMD ["node", "src/migrate.ts", "migrate"]

FROM database-files AS api
ENV NODE_ENV=production
RUN npm ci --ignore-scripts --omit=dev --workspace apps/api --workspace deploy/database
COPY apps/api/src/ apps/api/src/
COPY apps/api/private/staff-issue.ts apps/api/private/request-guard.ts apps/api/private/
# The deployed job overrides CMD on the same digest. Keep its relative path
# available only inside the image until the release contract changes.
RUN chmod -R a+rX apps/api && ln -s /app/deploy/database/src/migrate.ts apps/api/src/migrate.ts
WORKDIR /app/apps/api
USER node
EXPOSE 3000
CMD ["sh", "-c", "node /app/deploy/database/src/migrate.ts migrate && node /app/deploy/database/src/migrate.ts seed && exec node src/server.ts"]

FROM workspace AS web-build
RUN npm ci --ignore-scripts
COPY apps/web/index.html apps/web/index.html
COPY apps/web/src/ apps/web/src/
COPY apps/web/private/Theme.module.css apps/web/private/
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
CMD ["node", "src/server.ts"]
