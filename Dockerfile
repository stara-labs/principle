FROM node:24-alpine AS workspace
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY deploy/database/package.json deploy/database/package.json

FROM workspace AS database-files
COPY apps/api/src/database-connection.ts apps/api/src/
COPY deploy/database/src/ deploy/database/src/
COPY deploy/database/migrations/001-synthetic-records.sql deploy/database/migrations/002-readiness-bridge.sql deploy/database/migrations/
RUN chmod -R a+rX deploy/database apps/api

FROM database-files AS database-tools
COPY deploy/database/migrations/004-initial-delivery.sql \
    deploy/database/migrations/005-initial-confirmation.sql \
    deploy/database/migrations/006-organization-entry.sql \
    deploy/database/migrations/007-return.sql \
    deploy/database/migrations/008-invitation-rollout.sql \
    deploy/database/migrations/009-members.sql \
    deploy/database/migrations/010-membership-lifecycle.sql \
    deploy/database/migrations/011-firm-features.sql \
    deploy/database/migrations/012-firm-restoration.sql \
    deploy/database/migrations/
COPY deploy/database/migrations/003-staff-invitations/activation-audit.sql \
    deploy/database/migrations/003-staff-invitations/activation.sql \
    deploy/database/migrations/003-staff-invitations/audit.sql \
    deploy/database/migrations/003-staff-invitations/firm-access.sql \
    deploy/database/migrations/003-staff-invitations/identity.sql \
    deploy/database/migrations/003-staff-invitations/install.sql \
    deploy/database/migrations/003-staff-invitations/request-guard.sql \
    deploy/database/migrations/003-staff-invitations/retention.sql \
    deploy/database/migrations/003-staff-invitations/staff-issue-audit.sql \
    deploy/database/migrations/003-staff-invitations/staff-issue.sql \
    deploy/database/migrations/003-staff-invitations/
# Set directory traversal separately. Some builders propagate COPY --chmod
# to the destination directory as well as to the input files.
RUN chmod 0444 deploy/database/migrations/*.sql && \
    chmod 0755 deploy/database/migrations/003-staff-invitations && \
    chmod 0444 deploy/database/migrations/003-staff-invitations/*.sql
ENV NODE_ENV=production
RUN npm ci --ignore-scripts --omit=dev --workspace deploy/database
WORKDIR /app/deploy/database
USER node
CMD ["node", "src/migrate.ts", "migrate"]

# The read-only job has a separate dependency tree and no migration CLI.
FROM workspace AS baseline-packages
COPY scripts/database/staging/package.json scripts/database/staging/package.json
RUN npm ci --ignore-scripts --omit=dev --workspace scripts/database/staging

FROM node:24-alpine AS staging-baseline
WORKDIR /app
ENV NODE_ENV=production
COPY --from=baseline-packages /app/node_modules/ node_modules/
COPY scripts/database/staging/package.json \
    scripts/database/staging/job.ts \
    scripts/database/staging/cloud.ts \
    scripts/database/staging/checker.ts \
    scripts/database/staging/passfile.ts \
    scripts/database/staging/access.sql \
    scripts/database/staging/roles.sql \
    scripts/database/staging/
COPY deploy/database/migrations/001-synthetic-records.sql \
    deploy/database/migrations/002-readiness-bridge.sql \
    deploy/database/migrations/
RUN chmod -R a+rX scripts deploy
USER node
ENTRYPOINT ["node", "/app/scripts/database/staging/job.ts"]

FROM database-files AS api
ENV NODE_ENV=production
RUN npm ci --ignore-scripts --omit=dev --workspace apps/api --workspace deploy/database
COPY apps/api/src/ apps/api/src/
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
