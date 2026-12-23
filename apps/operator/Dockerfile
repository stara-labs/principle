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
COPY apps/operator/server/service.ts /server/service.ts

COPY apps/operator/server/database/operator.repository.ts /server/database/operator.repository.ts
COPY apps/operator/server/database/principal.sql \
    apps/operator/server/database/observer.sql \
    apps/operator/server/database/binding.sql \
    apps/operator/server/database/queue.sql \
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
