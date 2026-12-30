# Separate build context and export. No login, serving command or customer runtime.
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/operator/package.json apps/operator/package.json
COPY apps/web/package.json apps/web/package.json
RUN npm ci --ignore-scripts
COPY apps/web/src/Theme.module.css apps/web/src/Theme.module.css
COPY apps/operator/web/index.html apps/operator/web/index.html
COPY apps/operator/web/src/ apps/operator/web/src/
RUN npm run build:operator

FROM scratch AS operator-artifacts
COPY --from=build /app/apps/operator/web/dist/ /web/
COPY apps/web/public/Inter-OFL.txt /web/Inter-OFL.txt
COPY apps/operator/server/operator-panel.ts /server/operator-panel.ts
COPY apps/operator/server/iap.ts /server/iap.ts
COPY apps/operator/server/service.ts /server/service.ts

COPY apps/operator/server/database/operator.repository.ts /server/database/operator.repository.ts
COPY apps/operator/server/database/directory.sql \
    apps/operator/server/database/principal.sql \
    apps/operator/server/database/observer.sql \
    apps/operator/server/database/binding.sql \
    apps/operator/server/database/queue.sql \
    apps/operator/server/database/confirm-recipient.sql \
    apps/operator/server/database/test-firm-access.sql \
    apps/operator/server/database/prepare-test-firm.sql \
    apps/operator/server/database/issue.sql \
    apps/operator/server/database/features.sql \
    apps/operator/server/database/set-feature.sql \
    apps/operator/server/database/receive.sql \
    apps/operator/server/database/observe.sql \
    /server/database/

FROM node:24-alpine AS packages
WORKDIR /operator
COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/apps/operator/package.json apps/operator/package.json
COPY --from=build /app/apps/web/package.json apps/web/package.json
RUN npm ci --ignore-scripts --omit=dev --workspace apps/operator

# The identity target has its own credentials and cannot serve the panel.
FROM build AS identity-build
COPY apps/operator/sign-in/index.html apps/operator/sign-in/index.html
COPY apps/operator/sign-in/src/ apps/operator/sign-in/src/
RUN npm run build:operator-identity

FROM node:24-alpine AS operator-identity
WORKDIR /operator
COPY --from=packages /operator/node_modules/ node_modules/
RUN echo '{"type":"module","private":true}' > package.json
COPY --from=identity-build /app/apps/operator/sign-in/dist/ sign-in/
COPY apps/web/public/Inter-OFL.txt sign-in/Inter-OFL.txt
COPY --from=identity-build /app/node_modules/uqr/LICENSE sign-in/uqr-LICENSE.txt
COPY apps/operator/server/iap.ts server/iap.ts
COPY apps/operator/identity/ identity/
RUN chmod -R a+rX server identity sign-in
ENV NODE_ENV=production
USER node
EXPOSE 8080
ENTRYPOINT ["node", "identity/service.ts"]

FROM build AS directory-build
COPY apps/operator/accounts/index.html apps/operator/accounts/main.tsx apps/operator/accounts/Directory.module.css apps/operator/accounts/
RUN npm run build:operator-accounts

FROM node:24-alpine AS operator-accounts
WORKDIR /operator
COPY --from=packages /operator/node_modules/ node_modules/
RUN echo '{"type":"module","private":true}' > package.json
COPY --from=directory-build /app/apps/operator/accounts/dist/ directory/
COPY apps/web/public/Inter-OFL.txt directory/Inter-OFL.txt
COPY apps/operator/server/iap.ts server/iap.ts
COPY apps/operator/accounts/*.ts apps/operator/accounts/account.sql apps/operator/accounts/verify.sql accounts/
RUN chmod -R a+rX server accounts directory
ENV NODE_ENV=production
USER node
EXPOSE 8080
ENTRYPOINT ["node", "accounts/service.ts"]

# Keep the panel as the default target for the existing release workflow.
FROM node:24-alpine AS runtime
WORKDIR /operator
COPY --from=packages /operator/node_modules/ node_modules/
RUN echo '{"type":"module","private":true}' > package.json
COPY --from=operator-artifacts / /operator/
RUN chmod -R a+rX server web
ENV NODE_ENV=production
USER node
EXPOSE 8080
ENTRYPOINT ["node", "server/service.ts"]
