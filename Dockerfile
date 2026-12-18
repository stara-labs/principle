FROM node:24-alpine AS workspace
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json

FROM workspace AS api
ENV NODE_ENV=production
RUN npm ci --ignore-scripts --omit=dev --workspace apps/api
COPY apps/api/src/ apps/api/src/
COPY apps/api/migrations/ apps/api/migrations/
RUN chmod -R a+r apps/api/package.json apps/api/src apps/api/migrations \
    && find apps/api/src apps/api/migrations -type d -exec chmod a+x {} +
WORKDIR /app/apps/api
USER node
EXPOSE 3000
CMD ["sh", "-c", "node src/migrate.ts migrate && node src/migrate.ts seed && exec node src/server.ts"]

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
CMD ["node", "src/server.ts"]
